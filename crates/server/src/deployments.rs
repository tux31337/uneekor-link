//! Opt-in internal release catalog. Operators can select an approved build, never a URL or command.
use super::*;
mod installers;
use axum::{extract::Query, http::header, Extension};
pub(crate) use link_protocol::updates::Package;
use link_protocol::updates::{Build, Policy, Report, ReportOptions};
use ring::signature;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use store::deployments::Change;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    public_key: String,
    builds: Vec<Build>,
}

pub struct Catalog {
    root: PathBuf,
    key: signature::UnparsedPublicKey<[u8; 65]>,
    web: bool,
    upload: Semaphore,
    transfers: Arc<Semaphore>,
    builds: Vec<Build>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    name: String,
    role: String,
    token_file: PathBuf,
}

#[derive(Clone, Serialize)]
pub struct Operator {
    name: String,
    role: String,
}

impl Operator {
    pub fn web(name: &str) -> Self {
        Self {
            name: name.into(),
            role: "web".into(),
        }
    }
}

pub async fn script() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("admin/deployments.js"),
    )
}

pub type Operators = HashMap<String, Operator>;

fn label(s: &str) -> bool {
    (1..=48).contains(&s.len())
        && s.starts_with(|ch: char| ch.is_ascii_alphanumeric())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

pub fn operators() -> anyhow::Result<Operators> {
    let mut users = HashMap::new();
    let mut names = std::collections::HashSet::new();
    let path =
        PathBuf::from(env::var_os("LINK_AGENT_OPERATORS").context("missing agent operators")?);
    for entry in serde_json::from_slice::<Vec<Credential>>(&fs::read(&path)?)? {
        ensure!(
            label(&entry.name)
                && names.insert(entry.name.clone())
                && matches!(entry.role.as_str(), "dev" | "qa" | "recovery"),
            "invalid deployment operator"
        );
        let key = fs::read_to_string(path.parent().unwrap().join(entry.token_file))?
            .trim()
            .to_owned();
        ensure!(
            key.len() == 64
                && key.bytes().all(|c| c.is_ascii_hexdigit())
                && users
                    .insert(
                        format!("LinkAdmin {key}"),
                        Operator {
                            name: entry.name,
                            role: entry.role
                        }
                    )
                    .is_none(),
            "invalid or reused operator key"
        );
    }
    ensure!(!users.is_empty(), "empty agent operators");
    Ok(users)
}

fn decode<const N: usize>(value: &str) -> anyhow::Result<[u8; N]> {
    ensure!(
        value.len() == 2 * N && value.is_ascii(),
        "invalid hex length"
    );
    let mut bytes = [0; N];
    for (i, b) in bytes.iter_mut().enumerate() {
        *b = u8::from_str_radix(&value[2 * i..2 * i + 2], 16)?;
    }
    Ok(bytes)
}

impl Catalog {
    pub fn load(store: &store::Store) -> anyhow::Result<Option<Arc<Self>>> {
        let Some(path) = env::var_os("LINK_AGENT_CATALOG").map(PathBuf::from) else {
            return Ok(None);
        };
        ensure!(
            store.shared() && env::var_os("LINK_ADMIN_PORT").is_some(),
            "updates require internal shared PC admin"
        );
        let root = path.parent().context("invalid catalog")?.canonicalize()?;
        let manifest: Manifest = serde_json::from_slice(&fs::read(&path)?)?;
        let key = signature::UnparsedPublicKey::new(
            &signature::ECDSA_P256_SHA256_FIXED,
            decode::<65>(&manifest.public_key)?,
        );
        let web = env::var("LINK_ADMIN_MODE").as_deref() == Ok("seoul-web");
        // The web service is provisioned with a read-only trust anchor. Only
        // explicitly imported packages have a signed audience and release notes.
        ensure!(
            if web {
                manifest.builds.is_empty()
            } else {
                (1..=64).contains(&manifest.builds.len())
            },
            "invalid build count"
        );
        let catalog = Self {
            root,
            key,
            web,
            builds: manifest.builds,
            upload: Semaphore::new(1),
            transfers: Arc::new(Semaphore::new(4)),
        };
        store.enable_deployments()?;
        let mut ids = std::collections::HashSet::new();
        for b in &catalog.builds {
            ensure!(ids.insert(b.id.to_ascii_lowercase()), "duplicate build");
            catalog.verify(b)?;
            catalog.open_verified(b)?;
            store.pin_build(&b.id, &b.sha256)?;
        }
        if web {
            for package in store.packages()? {
                catalog.verify_package(&package)?;
                store.pin_build(&package.build.id, &package.build.sha256)?;
            }
        }
        Ok(Some(Arc::new(catalog)))
    }

    fn verify(&self, b: &Build) -> anyhow::Result<()> {
        ensure!(
            label(&b.id)
                && (1..=268435456).contains(&b.size)
                && b.sha256.len() == 64
                && b.sha256
                    .bytes()
                    .all(|v| v.is_ascii_hexdigit() && !v.is_ascii_lowercase()),
            "invalid release"
        );
        let msg = format!(
            "UneekorLinkAgent/win-x64\n{}\n{}\n{}\n{}",
            b.id, b.size, b.sha256, b.expires
        );
        self.key
            .verify(msg.as_bytes(), &decode::<64>(&b.signature)?)
            .map_err(|_| anyhow::anyhow!("invalid release signature"))
    }

    fn list(&self, store: &store::Store) -> anyhow::Result<Vec<Build>> {
        if !self.web {
            return Ok(self.builds.clone());
        }
        Ok(store.packages()?.into_iter().map(|p| p.build).collect())
    }

    pub fn current(&self, store: &store::Store, id: &str) -> ApiResult<Build> {
        self.list(store)?
            .into_iter()
            .find(|b| b.id == id && b.expires > now_ms())
            .ok_or_else(ApiError::not_found)
    }
}

pub fn pc_routes(limits: &Arc<limits::Limits>, catalog: Arc<Catalog>) -> Router<App> {
    Router::new()
        .route(
            "/v1/pc/updates",
            limits.route(Group::Update, get(preview).post(report)),
        )
        .route(
            "/v1/pc/updates/{id}",
            limits.route(Group::Update, get(download)),
        )
        .route(
            "/v1/pc/transition",
            limits.route(Group::Update, post(shared_pc::update_trial::managed)),
        )
        .merge(installers::routes(limits))
        .layer(Extension(catalog))
}

fn channel(s: &str) -> bool {
    matches!(s, "DEV" | "QA")
}

fn policy(p: store::deployments::Policy, online: bool, builds: Vec<Build>) -> Policy {
    let target = p
        .release
        .as_deref()
        .and_then(|id| builds.iter().find(|b| b.id == id && b.expires > now_ms()))
        .cloned();
    Policy {
        revision: p.revision,
        required: target.is_some() && p.required,
        target,
        online,
        builds,
        package: None,
    }
}

// Reading the tray must not enroll a channel, acknowledge a revision or refresh health.
async fn preview(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let hash = pairing::digest(auth::bearer(&headers)?);
    app.with_hub(move |hub| {
        let (id, _) = hub.store.identify(&hash)?.ok_or_else(auth::unauthorized)?;
        let p = hub.store.policy(&id)?;
        let mut result = policy(p, hub.online(&id), catalog.list(&hub.store)?);
        if let (true, Some(target)) = (catalog.web, &result.target) {
            result.package = hub
                .store
                .packages()?
                .into_iter()
                .find(|package| package.build.id == target.id);
        }
        Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)).into_response())
    })
    .await
}

async fn report(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    Query(options): Query<ReportOptions>,
    headers: HeaderMap,
    Json(r): Json<Report>,
) -> ApiResult<Response> {
    let hash = pairing::digest(auth::bearer(&headers)?);
    if !channel(&r.channel)
        || r.counter <= 0
        || r.revision < 0
        || !matches!(
            r.state.as_str(),
            "ready"
                | "downloading"
                | "applying"
                | "verified"
                | "reverted"
                | "failed"
                | "stopped"
                | "launcher"
                | "game"
                | "storage"
                | "session"
                | "busy"
                | "waiting"
                | "manual"
                | "blocked"
        )
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_report"));
    }
    app.with_hub(move |hub| {
        let (id, _) = hub
            .store
            .identify(&hash)?
            .filter(|(id, _)| *id == r.device_id)
            .ok_or_else(auth::unauthorized)?;
        if options.status_only {
            if !hub.store.refresh_report(&r)? {
                return Err(ApiError::new(StatusCode::CONFLICT, "stale_report"));
            }
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
        let builds = catalog.list(&hub.store)?;
        if r.running
            .as_ref()
            .is_some_and(|id| !builds.iter().any(|b| &b.id == id))
        {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_report"));
        }
        let p = hub.store.policy(&id)?;
        let online = hub.online(&id);
        if r.revision > p.revision || !hub.store.report(&r)? {
            return Err(ApiError::new(StatusCode::CONFLICT, "stale_report"));
        }
        if online
            && r.revision == p.revision
            && ((r.state == "verified" && r.running.is_some() && r.running == p.release)
                || (r.state == "ready" && r.revision == 0))
        {
            if let Some(id) = &r.running {
                hub.store.confirm_build(&r.channel, id)?;
            }
        }
        Ok(Json(policy(p, online, builds)).into_response())
    })
    .await
}

async fn download(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let hash = pairing::digest(auth::bearer(&headers)?);
    let source = catalog.clone();
    let build = app
        .with_hub(move |hub| {
            let (device, _) = hub.store.identify(&hash)?.ok_or_else(auth::unauthorized)?;
            if hub.store.policy(&device)?.release.as_ref() != Some(&id) {
                return Err(ApiError::not_found());
            }
            source.current(&hub.store, &id)
        })
        .await?;
    catalog.send(build).await
}

pub fn admin_routes(app: App, catalog: Arc<Catalog>) -> Router {
    let router = Router::new().route("/deployments", get(view).post(change));
    let router = if catalog.web {
        router
            .route("/deployments/packages", post(installers::register))
            .route(
                "/deployments/packages/{id}",
                get(installers::admin_download),
            )
    } else {
        router
    };
    router.with_state(app).layer(Extension(catalog))
}

async fn view(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    actor: Option<Extension<Operator>>,
) -> ApiResult<Json<Value>> {
    let log = app.log.clone();
    app.with_hub(move |hub| {
        let mut data = hub.store.deployment_view(hub, &log)?;
        data["operator"] = json!(actor.map(|a| a.0));
        data["builds"] = json!(catalog.list(&hub.store)?);
        if catalog.web {
            data["packages"] = json!(hub.store.packages()?);
        }
        Ok(Json(data))
    })
    .await
}

async fn change(
    State(app): State<App>,
    Extension(catalog): Extension<Arc<Catalog>>,
    actor: Option<Extension<Operator>>,
    Json(c): Json<Change>,
) -> ApiResult<Json<Value>> {
    let publication = matches!(c.channel.as_str(), "download-dev" | "download-user");
    let permitted = match c.action.as_str() {
        "deploy" if c.channel == "DEV" => "dev",
        "deploy" if c.channel == "QA" => "qa",
        "stop" | "rollback" if channel(&c.channel) => "recovery",
        "publish" | "withdraw" if publication && catalog.web => "web",
        _ => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_action")),
    };
    let actor = actor
        .filter(|a| a.role == permitted || a.role == "web")
        .ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "deployment_denied"))?;
    if (publication && !c.devices.is_empty())
        || (c.required && c.action != "deploy")
        || c.request_id.is_nil()
        || c.reason.trim().is_empty()
        || c.reason.chars().count() > 120
        || c.reason.chars().any(char::is_control)
        || c.release.is_none() != matches!(c.action.as_str(), "stop" | "withdraw")
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_change"));
    }
    app.with_hub(move |hub| {
        if let Some(id) = &c.release {
            catalog.current(&hub.store, id)?;
            if catalog.web {
                let p = hub
                    .store
                    .packages()?
                    .into_iter()
                    .find(|p| &p.build.id == id)
                    .ok_or_else(ApiError::not_found)?;
                let eligible = match c.channel.as_str() {
                    "DEV" => true,
                    "QA" => {
                        p.audience == "user" || (p.audience == "qa" && hub.store.internal_qa()?)
                    }
                    "download-dev" => p.audience == "dev",
                    "download-user" => p.audience == "user",
                    _ => false,
                };
                if !eligible {
                    return Err(ApiError::new(StatusCode::CONFLICT, "wrong_audience"));
                }
            }
        }
        let revision = apply_change(hub, &actor.name, &c)?;
        Ok(Json(json!({"revision":revision,"required":c.required})))
    })
    .await
}

fn immediate(channel: &str, action: &str, required: bool) -> bool {
    match action {
        "deploy" => channel == "DEV" || required,
        "stop" | "rollback" => true,
        _ => false,
    }
}

pub(super) struct Notifications {
    changes: mpsc::UnboundedSender<i64>,
    queued: i64,
}

impl Notifications {
    pub(super) fn new(changes: mpsc::UnboundedSender<i64>) -> Self {
        Self { changes, queued: 0 }
    }

    fn queue(&mut self, revision: i64) {
        // A queued notice suppresses repeats only on this socket. Only a PC report
        // can acknowledge the policy across connections.
        if revision > self.queued && self.changes.send(revision).is_ok() {
            self.queued = revision;
        }
    }

    pub(super) fn catch_up(&mut self, store: &store::Store, device: &str) {
        match store.assigned_policy(device, Some(self.queued)) {
            Ok(Some((channel, policy))) => {
                if immediate(
                    &channel,
                    policy.action.as_deref().unwrap_or_default(),
                    policy.required,
                ) {
                    self.queue(policy.revision);
                }
            }
            Ok(None) => {}
            // Keep the command connection alive and retry at the next heartbeat.
            Err(err) => eprintln!("Could not check pending Agent policy: {err}"),
        }
    }
}

fn apply_change(hub: &mut Hub, actor: &str, change: &Change) -> ApiResult<i64> {
    // Queue only after commit, still under the Hub lock so concurrent changes stay ordered.
    let (revision, created) = hub.store.change_deployment(actor, change)?;
    if created && immediate(&change.channel, &change.action, change.required) {
        for device in &change.devices {
            if !hub.online(device) {
                continue;
            }
            if let Some(notifications) = hub
                .sessions
                .get_mut(device)
                .and_then(|s| s.policy_changes.as_mut())
            {
                notifications.queue(revision);
            }
        }
    }
    Ok(revision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use store::Store;

    #[test]
    fn only_new_committed_changes_notify_eligible_online_targets() -> anyhow::Result<()> {
        let db = Connection::open_in_memory()?;
        let mut store = Store::open_shared(db)?;
        store.enable_deployments()?;
        let mut sessions = HashMap::new();
        let mut receivers = HashMap::new();
        let mut devices = Vec::new();
        let mut qa_devices = Vec::new();
        for name in ["dev", "legacy", "offline", "qa"] {
            let hash = pairing::digest(name);
            assert!(store.claim_pc(&hash, name, name, "user", store::Phone::test(&hash), true)?);
            let id = store.identify(&hash)?.unwrap().0;
            let channel = if name == "qa" { "QA" } else { "DEV" };
            if channel == "DEV" {
                devices.push(id.clone());
            } else {
                qa_devices.push(id.clone());
            }
            assert!(store.report(&Report {
                device_id: id.clone(),
                channel: channel.into(),
                counter: 1,
                revision: 0,
                running: Some("A".into()),
                state: "ready".into(),
            })?);
            let (tx, rx) = mpsc::unbounded_channel();
            receivers.insert(name, rx);
            sessions.insert(
                id,
                Session {
                    management: Default::default(),
                    downloads: None,
                    id: Uuid::new_v4(),
                    owner: name.into(),
                    version: GAME_START_VERSION,
                    actions: &[],
                    monitor: None,
                    window: None,
                    launcher: None,
                    pending_start: None,
                    last_seen: Instant::now()
                        - Duration::from_secs(if name == "offline" { OFFLINE_SECS } else { 0 }),
                    #[cfg(debug_assertions)]
                    game_trial: None,
                    software: Default::default(),
                    policy_changes: (name != "legacy").then(|| Notifications::new(tx)),
                    outbound: mpsc::channel(1).0,
                    _cancel: tokio::sync::oneshot::channel().0,
                },
            );
        }
        let mut hub = Hub {
            store,
            sessions,
            updates: Default::default(),
            pairings: Default::default(),
            registrations: Default::default(),
            shared: Default::default(),
        };
        devices.sort();
        hub.store.confirm_build("DEV", "A")?;
        let mut c = Change {
            request_id: Uuid::new_v4(),
            channel: "DEV".into(),
            action: "deploy".into(),
            release: Some("B".into()),
            revision: 0,
            devices,
            reason: "test".into(),
            required: false,
        };
        for (action, release, required) in [
            ("deploy", Some("B"), false),
            ("deploy", Some("B"), true),
            ("stop", None, false),
            ("rollback", Some("A"), false),
        ] {
            c.request_id = Uuid::new_v4();
            c.action = action.into();
            c.release = release.map(String::from);
            c.required = required;
            let revision = apply_change(&mut hub, "admin", &c).unwrap();
            assert_eq!(receivers.get_mut("dev").unwrap().try_recv(), Ok(revision));
            assert_eq!(apply_change(&mut hub, "admin", &c).unwrap(), revision);
            assert!(apply_change(&mut hub, "other", &c).is_err());
            assert!(receivers.values().all(|rx| rx.is_empty()));
            c.revision = revision;
        }
        let publish = Change {
            request_id: Uuid::new_v4(),
            channel: "download-dev".into(),
            action: "publish".into(),
            devices: vec![],
            revision: 0,
            ..c
        };
        apply_change(&mut hub, "admin", &publish).unwrap();
        assert!(receivers.values().all(|rx| rx.is_empty()));

        let mut qa = Change {
            request_id: Uuid::new_v4(),
            channel: "QA".into(),
            action: "deploy".into(),
            devices: qa_devices,
            ..publish
        };
        qa.revision = apply_change(&mut hub, "admin", &qa).unwrap();
        assert!(receivers.values().all(|rx| rx.is_empty()));
        qa.request_id = Uuid::new_v4();
        qa.required = true;
        let required = apply_change(&mut hub, "admin", &qa).unwrap();
        assert_eq!(receivers.get_mut("qa").unwrap().try_recv(), Ok(required));
        assert!(receivers.values().all(|rx| rx.is_empty()));
        Ok(())
    }
}
