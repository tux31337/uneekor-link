//! The entire link-shared instance is the only read scope. No trial or deployment keys.
use super::*;
use axum::extract::MatchedPath;
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

mod login;
pub(super) mod web;
pub(super) use login::routes;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    name: String,
    scope: String,
    token_file: Option<PathBuf>,
    token_sha256: Option<String>,
}

pub(super) struct Readers {
    pub(super) web: Option<Arc<web::Web>>,
    file: PathBuf,
    audit: PathBuf,
    reserved: HashSet<String>,
    sessions: Option<login::Sessions>,
}

fn is_hex_key(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn fingerprint(key: &str) -> String {
    format!("{:x}", Sha256::digest(key.to_ascii_lowercase()))
}

fn read_key(path: PathBuf) -> anyhow::Result<String> {
    let key = fs::read_to_string(path)?.trim().to_owned();
    ensure!(is_hex_key(&key), "invalid admin key");
    Ok(key)
}

impl Readers {
    pub(super) fn load(api_key: &str, db: &std::path::Path) -> anyhow::Result<(Self, String)> {
        let web = env::var("LINK_ADMIN_MODE").as_deref() == Ok("seoul-web");
        for (name, _) in env::vars_os() {
            let name = name.to_string_lossy().to_ascii_uppercase();
            if name.starts_with("LINK_ADMIN_") {
                ensure!(
                    matches!(
                        name.as_str(),
                        "LINK_ADMIN_MODE" | "LINK_ADMIN_PORT" | "LINK_ADMIN_ALIAS_KEY_FILE"
                    ) || if web {
                        matches!(
                            name.as_ref(),
                            "LINK_ADMIN_WEB_CONFIG" | "LINK_ADMIN_WEB_POLICY"
                        )
                    } else {
                        name == "LINK_ADMIN_READERS"
                    },
                    "unexpected admin option"
                );
            }
        }
        if !web {
            ensure!(
                env::var_os("LINK_AGENT_CATALOG").is_none(),
                "read-only Seoul admin cannot deploy"
            );
        }
        for setting in [
            "LINK_AGENT_OPERATORS",
            "LINK_TEST_UPDATE",
            "LINK_CONTROLLER_MOCK_KEY_FILE",
        ] {
            ensure!(
                env::var_os(setting).is_none(),
                "Seoul admin conflicts with {setting}"
            );
        }
        let alias = read_key(
            env::var_os("LINK_ADMIN_ALIAS_KEY_FILE")
                .context("missing alias key")?
                .into(),
        )?;
        ensure!(
            !alias.eq_ignore_ascii_case(api_key),
            "separate alias key required"
        );
        let readers = Self {
            web: if web {
                Some(Arc::new(web::Web::load(db, api_key, &alias)?))
            } else {
                None
            },
            file: if web {
                PathBuf::new()
            } else {
                env::var_os("LINK_ADMIN_READERS")
                    .context("missing reader list")?
                    .into()
            },
            audit: db.with_added_extension("admin-access"),
            reserved: HashSet::from([fingerprint(&alias), fingerprint(api_key)]),
            sessions: (env::var("LINK_ADMIN_MODE").as_deref() == Ok("seoul-login"))
                .then(login::Sessions::default),
        };
        if !web {
            readers.authorize(None)?;
        }
        Ok((readers, alias))
    }

    // Reopen the allowlist and credentials for each request so that revocation
    // never needs an application restart or a change to existing aliases.
    fn authorize(&self, header: Option<&str>) -> anyhow::Result<Option<String>> {
        let presented = header
            .and_then(|s| s.strip_prefix("LinkAdmin "))
            .filter(|key| is_hex_key(key))
            .map(fingerprint);
        if let Some(sessions) = &self.sessions {
            return sessions.resolve(self, presented.as_deref());
        }
        let entries: Vec<Credential> = serde_json::from_slice(&fs::read(&self.file)?)?;
        let mut keys = self.reserved.clone();
        let mut names = HashSet::new();
        let mut actor = None;
        for entry in entries {
            ensure!(
                entry.scope == "link-shared"
                    && (1..=48).contains(&entry.name.len())
                    && entry
                        .name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                    && names.insert(entry.name.to_ascii_lowercase()),
                "invalid reader name or scope"
            );
            let digest = match (entry.token_sha256, entry.token_file) {
                (Some(hash), None) if is_hex_key(&hash) => hash.to_ascii_lowercase(),
                (None, Some(path)) => fingerprint(&read_key(
                    self.file
                        .parent()
                        .context("invalid readers path")?
                        .join(path),
                )?),
                _ => anyhow::bail!("expected exactly one reader credential"),
            };
            if presented.as_ref() == Some(&digest) {
                actor = Some(entry.name);
            }
            ensure!(keys.insert(digest), "reused reader key");
        }
        // An explicit [] revokes the last reader without preventing a service restart.
        Ok(actor)
    }

    fn record(
        &self,
        actor: Option<String>,
        action: String,
        target: Option<String>,
        status: u16,
    ) -> anyhow::Result<()> {
        retention::check_space(&self.audit)?;
        let mut db = Connection::open(&self.audit)?;
        db.busy_timeout(Duration::from_millis(500))?;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        Self::audit_event(&tx, actor, &action, target, status)?;
        tx.commit()?;
        Ok(())
    }

    fn audit_event(
        tx: &Connection,
        actor: Option<String>,
        action: &str,
        target: Option<String>,
        status: u16,
    ) -> anyhow::Result<()> {
        tx.execute_batch("CREATE TABLE IF NOT EXISTS access_log (
            at_ms INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT, status INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS access_time ON access_log(at_ms)")?;
        let now = now_ms();
        tx.execute(
            "DELETE FROM access_log WHERE at_ms < ?1",
            [now - 30 * 86_400_000],
        )?;
        ensure!(
            tx.execute(
                "INSERT INTO access_log(at_ms,actor,action,target,status) VALUES(?1,?2,?3,?4,?5)",
                params![now, actor, action, target, status]
            )? == 1,
            "missing access record"
        );
        Ok(())
    }

    pub(super) fn uses_passwords(&self) -> bool {
        self.sessions.is_some()
    }
}

pub(super) async fn gate(
    State((readers, log)): State<(Arc<Readers>, Log)>,
    mut req: Request,
    next: Next,
) -> Response {
    let mut headers = req.headers().get_all(AUTHORIZATION).iter();
    let credential = headers
        .next()
        .filter(|_| headers.next().is_none())
        .and_then(|h| h.to_str().ok())
        .map(str::to_owned);
    let source = readers.clone();
    let actor = tokio::task::spawn_blocking(move || source.authorize(credential.as_deref())).await;
    // Only the router's template and a pseudonym may reach the audit log.
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map_or("unmatched", |p| p.as_str());
    let method = match req.method().as_str() {
        name @ ("GET" | "HEAD" | "POST" | "DELETE" | "PUT" | "PATCH") => name,
        _ => "other",
    };
    let action = format!("{method} {route}");
    let target = route
        .contains('{')
        .then(|| log.alias("Target", req.uri().path()));
    let (actor, response) = match actor {
        Ok(Ok(Some(name))) => {
            req.extensions_mut().insert(read::Access::Read);
            (Some(log.alias("Admin", &name)), next.run(req).await)
        }
        Ok(Ok(None)) => (None, StatusCode::UNAUTHORIZED.into_response()),
        _ => (None, StatusCode::SERVICE_UNAVAILABLE.into_response()),
    };
    let status = response.status().as_u16();
    match tokio::task::spawn_blocking(move || readers.record(actor, action, target, status)).await {
        Ok(Ok(())) => response,
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}
