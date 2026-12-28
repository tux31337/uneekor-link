//! Optional local diagnostics. No logging I/O, waits or error propagation on the command path.
use super::*;
use axum::{extract::Request, middleware::Next};
use link_protocol::CommandState;
use ring::hmac;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc::{sync_channel, SyncSender},
};

mod read;
mod reset;
mod retention;
mod seoul;
mod sessions;
mod virtual_pc;
pub use reset::{
    AccountConfirmation, Confirmation, MemberConfirmation, PhoneConfirmation, TrialConfirmation,
};
#[cfg(test)]
mod tests;

#[derive(Clone, Default)]
pub struct Log(Option<Arc<Writer>>);

struct Writer {
    tx: SyncSender<Event>,
    reset_at: Mutex<Option<Instant>>,
    dropped: AtomicU64,
    paused: AtomicBool,
    aliases: hmac::Key,
    boot: Option<Uuid>,
}

#[derive(Default)]
struct Event {
    queued: Option<Instant>,
    stage: &'static str,
    at_ms: i64,
    attempt_id: Option<Uuid>,
    command_id: Option<String>,
    device_id: Option<String>,
    account: Option<String>,
    phone: Option<String>,
    action: Option<Action>,
    version: Option<u8>,
    http: Option<u16>,
    state: Option<CommandState>,
    error: Option<&'static str>,
    outcome: Option<Outcome>,
    observed_at_ms: Option<i64>,
    session: Option<String>,
    boot: Option<Uuid>,
}

impl Event {
    fn new(stage: &'static str) -> Self {
        Self {
            stage,
            at_ms: now_ms(),
            ..Self::default()
        }
    }

    fn insert(&self, db: &Connection) -> rusqlite::Result<()> {
        if self.session.is_some() && self.update_session(db)? {
            return Ok(());
        }
        db.prepare_cached(
            "INSERT INTO events(at_ms,stage,attempt_id,command_id,device_id,account,phone,action,
                                version,http,state,code,observed_at_ms,session,boot)
             VALUES(?1,?2,?3,?4,?5,?6,?7,json_extract(?8,'$'),?9,?10,json_extract(?11,'$'),
                    coalesce(?12,json_extract(?13,'$')),?14,?15,?16)",
        )?
        .execute(rusqlite::params![
            self.at_ms,
            self.stage,
            self.attempt_id.map(|id| id.to_string()),
            self.command_id,
            self.device_id,
            self.account,
            self.phone,
            serde_json::json!(self.action).to_string(),
            self.version,
            self.http,
            serde_json::json!(self.state).to_string(),
            self.error,
            serde_json::json!(self.outcome).to_string(),
            self.observed_at_ms,
            self.session,
            self.boot.map(|id| id.to_string()),
        ])?;
        Ok(())
    }
}

fn initialize(path: &PathBuf) -> anyhow::Result<Connection> {
    let db = Connection::open(path)?;
    db.execute_batch(
        "PRAGMA auto_vacuum=FULL;
         PRAGMA journal_mode=WAL;
         PRAGMA synchronous=NORMAL;
         CREATE TABLE IF NOT EXISTS events (
           seq INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, stage TEXT NOT NULL,
           attempt_id TEXT, command_id TEXT, device_id TEXT, account TEXT, phone TEXT,
           action TEXT, version INTEGER, http INTEGER, state TEXT, code TEXT, observed_at_ms INTEGER
         );
         CREATE INDEX IF NOT EXISTS attempt_events ON events(attempt_id,seq);
         CREATE INDEX IF NOT EXISTS event_time ON events(at_ms);
         CREATE INDEX IF NOT EXISTS collection_markers ON events(stage,seq);
         CREATE INDEX IF NOT EXISTS requests_time ON events(at_ms) WHERE stage='http_request';
         CREATE INDEX IF NOT EXISTS command_events ON events(command_id,seq);
         CREATE TABLE IF NOT EXISTS connections (
           session TEXT PRIMARY KEY, boot TEXT NOT NULL, device_id TEXT, account TEXT,
           version INTEGER NOT NULL, opened_ms INTEGER NOT NULL, last_ms INTEGER NOT NULL,
           closed_ms INTEGER, reason TEXT
         );
         CREATE INDEX IF NOT EXISTS device_sessions ON connections(device_id,opened_ms);
         CREATE INDEX IF NOT EXISTS account_sessions ON connections(account,opened_ms);
         CREATE INDEX IF NOT EXISTS last_contact ON connections(last_ms);",
    )?;
    if !db
        .prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='session'")?
        .exists([])?
    {
        db.execute_batch(
            "BEGIN; ALTER TABLE events ADD COLUMN session TEXT;
                          ALTER TABLE events ADD COLUMN boot TEXT; COMMIT;",
        )?;
    }
    Event::new("collection_started").insert(&db)?;
    Ok(db)
}

impl Log {
    fn channel(
        token: &str,
        capacity: usize,
        boot: Option<Uuid>,
    ) -> (Self, std::sync::mpsc::Receiver<Event>) {
        let (tx, rx) = sync_channel(capacity);
        (
            Self(Some(Arc::new(Writer {
                tx,
                reset_at: Mutex::default(),
                dropped: AtomicU64::new(0),
                paused: AtomicBool::new(false),
                aliases: hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes()),
                boot,
            }))),
            rx,
        )
    }

    fn start(path: PathBuf, token: &str, seoul: bool) -> Self {
        let (log, rx) = Self::channel(token, 1024, seoul.then(Uuid::new_v4));
        let weak = Arc::downgrade(log.0.as_ref().unwrap());
        // Keep the writer independent of the Hub, even when SQLite is busy or unavailable.
        let db = initialize(&path);
        if db.is_err() {
            log.0
                .as_ref()
                .unwrap()
                .paused
                .store(true, Ordering::Relaxed);
            log.missed();
        }
        let started = std::thread::Builder::new()
            .name("link-diagnostics".into())
            .spawn(move || {
                let Ok(mut db) = db else { return };
                let mut reported = 0;
                let mut checked = None;
                let mut writes = 0;
                loop {
                    let Some(writer) = weak.upgrade() else { break };
                    if let Some(boot) = writer.boot {
                        if writes >= 256
                            || checked
                                .is_none_or(|t: Instant| t.elapsed() >= Duration::from_secs(5))
                        {
                            let failed = retention::maintain(&mut db, &path, boot).is_err();
                            writer.paused.store(failed, Ordering::Relaxed);
                            checked = Some(Instant::now());
                            writes = 0;
                        }
                    }
                    // Do not keep the final sender alive during an idle wait.
                    drop(writer);
                    let event = match rx.recv_timeout(Duration::from_secs(5)) {
                        Ok(event) => event,
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(_) => break,
                    };
                    let Some(writer) = weak.upgrade() else { break };
                    // The DEV reset holds this gate through commit. Discard events queued
                    // before that commit instead of recreating the cleared request history.
                    let Ok(reset_at) = writer.reset_at.lock() else {
                        break;
                    };
                    if reset_at.is_some() && event.queued <= *reset_at {
                        continue;
                    }
                    if writer.paused.load(Ordering::Relaxed) {
                        writer.dropped.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                    writes += 1;
                    let lost = writer.dropped.load(Ordering::Relaxed);
                    if lost != reported && Event::new("gap").insert(&db).is_ok() {
                        reported = lost;
                    }
                    if event.insert(&db).is_err() {
                        writer.dropped.fetch_add(1, Ordering::Relaxed);
                    }
                }
            });
        if started.is_err() {
            log.0
                .as_ref()
                .unwrap()
                .paused
                .store(true, Ordering::Relaxed);
            log.missed();
        }
        log
    }

    pub fn enabled(&self) -> bool {
        self.0.is_some()
    }

    fn missed(&self) {
        if let Some(writer) = &self.0 {
            writer.dropped.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn emit(&self, mut event: Event) {
        if let Some(writer) = &self.0 {
            event.queued = Some(Instant::now());
            event.boot = writer.boot;
            if writer.tx.try_send(event).is_err() {
                self.missed();
            }
        }
    }

    pub(crate) fn alias(&self, prefix: &str, value: &str) -> String {
        let key = &self.0.as_ref().expect("admin enabled").aliases;
        let tag = hmac::sign(key, format!("{prefix}/{value}").as_bytes());
        let bytes = tag.as_ref();
        format!(
            "{prefix}-{:02X}{:02X}{:02X}{:02X}{:02X}",
            bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]
        )
    }

    pub fn stage(&self, command: &str, stage: &'static str) {
        if self.enabled() {
            self.emit(Event {
                command_id: Some(command.into()),
                ..Event::new(stage)
            });
        }
    }

    pub fn authorization_failed(&self, command: &str, error: &ApiError) {
        if self.enabled() {
            self.emit(Event {
                command_id: Some(command.into()),
                error: Some(error.code),
                ..Event::new("reauth_failed")
            });
        }
    }

    pub fn transition(&self, cmd: &Command, stage: &'static str) {
        if self.enabled() {
            self.emit(Event {
                command_id: Some(cmd.id.clone()),
                device_id: Some(cmd.device_id.clone()),
                action: Some(cmd.action),
                state: Some(cmd.state),
                outcome: cmd.outcome,
                observed_at_ms: cmd.observed_at_ms,
                ..Event::new(stage)
            });
        }
    }

    pub fn sent(&self, session: Uuid, frame: &FromServer, sent: bool) {
        let (id, stage) = match frame {
            FromServer::Offer { command_id, .. } => {
                (command_id, if sent { "offer_sent" } else { "offer_failed" })
            }
            FromServer::Start { command_id, .. } => {
                (command_id, if sent { "start_sent" } else { "start_failed" })
            }
            FromServer::ResultAck { command_id } => {
                (command_id, if sent { "ack_sent" } else { "ack_failed" })
            }
            FromServer::HeartbeatAck
            | FromServer::PolicyChanged { .. }
            | FromServer::ManagementRenewal { .. }
            | FromServer::GameInstallDecision { .. }
            | FromServer::GameDownload { .. } => return,
            #[cfg(debug_assertions)]
            FromServer::GameUpdateTrial { .. } | FromServer::GameUpdateTrialDecision { .. } => {
                return
            }
        };
        if self.enabled() {
            self.emit(Event {
                command_id: Some(id.clone()),
                session: self.session_alias(session),
                ..Event::new(stage)
            });
        }
    }
}

#[derive(Clone)]
pub struct Attempt {
    id: Option<Uuid>,
    log: Log,
}

impl Attempt {
    fn event(&self, stage: &'static str) -> Event {
        Event {
            attempt_id: self.id,
            ..Event::new(stage)
        }
    }

    pub fn identity(&self, owner: &str, req: &SubmitCommand, version: u8) {
        if self.id.is_some() {
            self.log.emit(Event {
                account: Some(self.log.alias("A", owner)),
                action: Some(req.action),
                version: Some(version),
                ..self.event("identity")
            });
        }
    }

    pub fn controller(
        &self,
        store: &store::Store,
        owner: &str,
        token: &[u8],
        client: &str,
        device: &str,
    ) {
        if self.id.is_none() {
            return;
        }
        // Never copy a submitted device ID or infer the phone from the current owner.
        match store.diagnostic_target(owner, token, client, device) {
            Ok((phone, device_id)) => self.log.emit(Event {
                phone: phone.map(|id| self.log.alias("P", &id)),
                device_id,
                ..self.event("controller")
            }),
            Err(_) => self.log.missed(),
        }
    }

    pub fn link(&self, cmd: &Command, kind: &'static str, session: Option<Uuid>) {
        if self.id.is_some() {
            self.log.emit(Event {
                command_id: Some(cmd.id.clone()),
                session: session.and_then(|id| self.log.session_alias(id)),
                device_id: Some(cmd.device_id.clone()),
                state: Some(cmd.state),
                outcome: cmd.outcome,
                observed_at_ms: cmd.observed_at_ms,
                ..self.event(kind)
            });
        }
    }
}

#[derive(Clone)]
pub struct ErrorCode(pub &'static str);

pub async fn trace(State(log): State<Log>, mut req: Request, next: Next) -> Response {
    let attempt = Attempt {
        id: log.enabled().then(Uuid::new_v4),
        log,
    };
    req.extensions_mut().insert(attempt.clone());
    if attempt.id.is_none() {
        return next.run(req).await;
    }
    attempt.log.emit(attempt.event("http_request"));
    let response = next.run(req).await;
    let (stage, error) = match response.extensions().get::<ErrorCode>() {
        Some(ErrorCode(code)) => (
            match *code {
                "invalid_forwarded_for" | "rate_limited" | "server_busy" => "limit_rejected",
                "unauthorized" | "account_unavailable" => "auth_rejected",
                "owner_required" | "controller_required" | "not_found" => "access_rejected",
                _ => "admission_rejected",
            },
            Some(*code),
        ),
        None if response.status().is_success() => ("http_response", None),
        None => (
            "json_rejected",
            Some(match response.status() {
                StatusCode::PAYLOAD_TOO_LARGE => "body_too_large",
                StatusCode::UNSUPPORTED_MEDIA_TYPE => "invalid_content_type",
                StatusCode::UNPROCESSABLE_ENTITY => "invalid_payload",
                _ => "invalid_json",
            }),
        ),
    };
    attempt.log.emit(Event {
        http: Some(response.status().as_u16()),
        error,
        ..attempt.event(stage)
    });
    response
}

pub struct Admin {
    listener: tokio::net::TcpListener,
    path: PathBuf,
    token: Option<String>,
    readers: Option<seoul::Readers>,
    reset_token: Option<String>,
    phone_reset_token: Option<String>,
    member_reset_token: Option<String>,
    account_reset_token: Option<String>,
    trial_reset_token: Option<String>,
    virtual_pc_token: Option<String>,
    operators: deployments::Operators,
    pub log: Log,
}

impl Admin {
    pub fn resets_enabled(&self) -> bool {
        self.reset_token.is_some()
            || self.phone_reset_token.is_some()
            || self.member_reset_token.is_some()
            || self.account_reset_token.is_some()
            || self.trial_reset_token.is_some()
            || self
                .readers
                .as_ref()
                .and_then(|r| r.web.as_ref())
                .is_some_and(|w| w.registration_resets_enabled())
    }

    pub async fn load(
        auth: &auth::Auth,
        bind: Ipv4Addr,
        db: &std::path::Path,
    ) -> anyhow::Result<Option<Self>> {
        let seoul = match env::var("LINK_ADMIN_MODE").as_deref() {
            Ok("seoul-read" | "seoul-login" | "seoul-web") => true,
            Err(env::VarError::NotPresent) => {
                ensure!(
                    env::var_os("LINK_ADMIN_WEB_CONFIG").is_none()
                        && env::var_os("LINK_ADMIN_WEB_POLICY").is_none()
                        && env::var_os("LINK_ADMIN_READERS").is_none()
                        && env::var_os("LINK_ADMIN_ALIAS_KEY_FILE").is_none(),
                    "personal credentials require a Seoul admin mode"
                );
                false
            }
            _ => anyhow::bail!("invalid admin mode"),
        };
        let Some(port) = env::var_os("LINK_ADMIN_PORT") else {
            ensure!(!seoul, "missing admin port");
            return Ok(None);
        };
        let port = port.to_string_lossy().parse::<u16>()?;
        let auth::Auth::Account {
            shared_pc: true,
            endpoint,
            key: api_key,
            ..
        } = auth
        else {
            anyhow::bail!("admin requires shared-pc");
        };
        ensure!(
            bind.is_loopback() && env::var_os("LINK_SERVER_DB").is_some(),
            "admin requires loopback and an explicit database"
        );
        if seoul {
            let (readers, alias_key) = seoul::Readers::load(api_key, db)?;
            return Ok(Some(Self {
                listener: tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?,
                path: db.with_added_extension("seoul-diagnostics"),
                log: Log::start(
                    db.with_added_extension("seoul-diagnostics"),
                    &alias_key,
                    true,
                ),
                readers: Some(readers),
                token: None,
                reset_token: None,
                phone_reset_token: None,
                member_reset_token: None,
                account_reset_token: None,
                trial_reset_token: None,
                virtual_pc_token: None,
                operators: Default::default(),
            }));
        }
        let managed = env::var_os("LINK_AGENT_CATALOG").is_some();
        ensure!(
            (managed || endpoint.host_str() == Some("127.0.0.1"))
                && endpoint.path() == "/accounts/info",
            "admin requires isolated local shared-pc"
        );
        let read_key = |path: std::ffi::OsString| -> anyhow::Result<String> {
            let token = fs::read_to_string(path)?.trim().to_owned();
            ensure!(
                token.len() == 64
                    && token.bytes().all(|b| b.is_ascii_hexdigit())
                    && !matches!(auth, auth::Auth::Account {key,..} if key.eq_ignore_ascii_case(&token)),
                "expected a separate random admin key"
            );
            Ok(token)
        };
        let token = read_key(env::var_os("LINK_ADMIN_TOKEN_FILE").context("missing admin key")?)?;
        let reset_token = env::var_os("LINK_ADMIN_RESET_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        let phone_reset_token = env::var_os("LINK_ADMIN_PHONE_RESET_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        let member_reset_token = env::var_os("LINK_ADMIN_MEMBER_RESET_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        let account_reset_token = env::var_os("LINK_ADMIN_ACCOUNT_RESET_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        let trial_reset_token = env::var_os("LINK_ADMIN_TRIAL_RESET_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        let virtual_pc_token = env::var_os("LINK_ADMIN_VIRTUAL_PC_TOKEN_FILE")
            .map(read_key)
            .transpose()?;
        if phone_reset_token.is_some()
            || account_reset_token.is_some()
            || trial_reset_token.is_some()
            || virtual_pc_token.is_some()
        {
            ensure!(
                auth.controller_key().is_some(),
                "phone, account, trial and virtual PC tests require the local controller mail mock"
            );
        }
        let mut keys = std::collections::HashSet::from([token.to_ascii_lowercase()]);
        for key in [
            &reset_token,
            &phone_reset_token,
            &member_reset_token,
            &account_reset_token,
            &trial_reset_token,
            &virtual_pc_token,
        ]
        .into_iter()
        .flatten()
        {
            ensure!(
                keys.insert(key.to_ascii_lowercase()),
                "expected separate admin keys"
            );
        }
        ensure!(
            virtual_pc_token.is_none() || keys.len() == 2,
            "virtual PC requires a separate trial without admin resets"
        );
        let operators = if managed {
            ensure!(
                keys.len() == 1,
                "deployment service cannot enable trial resets or virtual PCs"
            );
            let users = deployments::operators()?;
            for value in users.keys() {
                let key = value.strip_prefix("LinkAdmin ").unwrap();
                ensure!(
                    !key.eq_ignore_ascii_case(&token)
                        && !matches!(auth,auth::Auth::Account{key:api,..} if api.eq_ignore_ascii_case(key)),
                    "separate deployment key required"
                );
            }
            users
        } else {
            Default::default()
        };
        if keys.len() > 1 {
            // Only the disposable DB created by the local mock-account runner may be changed.
            let path = db.canonicalize()?;
            let dir = path.parent().context("missing trial directory")?;
            ensure!(
                dir.parent() == Some(env::temp_dir().canonicalize()?.as_path())
                    && dir.file_name().is_some_and(|name| name
                        .to_string_lossy()
                        .starts_with("uneekor-link-smoke-"))
                    && path.file_name().is_some_and(|name| name == "link.sqlite3"),
                "admin changes require a disposable trial database"
            );
        }
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await?;
        let path = db.with_added_extension("diagnostics");
        let log = Log::start(path.clone(), &token, false);
        Ok(Some(Self {
            listener,
            path,
            token: Some(token),
            readers: None,
            reset_token,
            phone_reset_token,
            member_reset_token,
            account_reset_token,
            trial_reset_token,
            virtual_pc_token,
            operators,
            log,
        }))
    }
}
