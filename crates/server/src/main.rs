mod auth;
mod limits;
mod pairing;
mod sockets;
mod store;

use anyhow::{ensure, Context};
use axum::{
    extract::{Path, State},
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use limits::Group;
use link_protocol::{
    now_ms, AgentMode, Command, FromServer, Snapshot, SubmitCommand, DEFAULT_PORT, OFFLINE_SECS,
};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, watch, Semaphore};
use uuid::Uuid;

struct Session {
    id: Uuid,
    owner: String,
    outbound: mpsc::Sender<FromServer>,
    last_seen: Instant,
    _cancel: tokio::sync::oneshot::Sender<()>,
}

struct Hub {
    store: store::Store,
    sessions: HashMap<String, Session>,
    pairings: pairing::Pairings,
    updates: HashMap<String, watch::Sender<()>>,
}

impl Hub {
    fn changed(&self, owner: &str) {
        if let Some(updates) = self.updates.get(owner) {
            updates.send_replace(());
        }
    }

    fn online(&self, device: &str) -> bool {
        self.sessions
            .get(device)
            .is_some_and(|s| s.last_seen.elapsed() < Duration::from_secs(OFFLINE_SECS))
    }

    fn maintain(&mut self, now: i64) -> anyhow::Result<()> {
        let count = self.sessions.len();
        self.sessions
            .retain(|_, s| s.last_seen.elapsed() < Duration::from_secs(OFFLINE_SECS));
        self.pairings.expire();
        self.updates.retain(|_, tx| tx.receiver_count() > 0);
        if self.store.recover(now, |device| self.online(device))? || count != self.sessions.len() {
            // Recovery may affect several owners. Each subscriber reads only their own rows.
            for updates in self.updates.values() {
                updates.send_replace(());
            }
        }
        Ok(())
    }

    fn submit(&mut self, owner: &str, req: SubmitCommand) -> ApiResult<Command> {
        let now = now_ms();
        if let Some(prior) = self.store.prior_request(owner, req.request_key)? {
            if prior.device_id != req.device_id || prior.action != req.action {
                return Err(ApiError::new(StatusCode::CONFLICT, "request_key_conflict"));
            }
            return Ok(prior);
        }
        if !self.store.owns(owner, &req.device_id)? {
            return Err(ApiError::not_found());
        }
        self.maintain(now)?;
        let session = self
            .sessions
            .get(&req.device_id)
            .ok_or(ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
        let (command, fresh) =
            self.store
                .accept(owner, &req.device_id, req.request_key, req.action, now)?;
        self.changed(owner);
        if fresh
            && session
                .outbound
                .try_send(FromServer::Offer {
                    command_id: command.id.clone(),
                    action: command.action,
                })
                .is_err()
        {
            self.sessions.remove(&req.device_id);
            self.maintain(now)?;
            return self
                .store
                .command(owner, &command.id)?
                .ok_or_else(ApiError::not_found);
        }
        Ok(command)
    }
}

#[derive(Clone)]
struct App {
    hub: Arc<Mutex<Hub>>,
    auth: Arc<auth::Auth>,
    app_sockets: Arc<Semaphore>,
}

impl App {
    // SQLite operations and the local admission decision are serialized off the async runtime.
    async fn with_hub<R, F>(&self, f: F) -> ApiResult<R>
    where
        R: Send + 'static,
        F: FnOnce(&mut Hub) -> ApiResult<R> + Send + 'static,
    {
        let hub = self.hub.clone();
        tokio::task::spawn_blocking(move || {
            let mut hub = hub.lock().map_err(|_| ApiError::internal())?;
            f(&mut hub)
        })
        .await
        .map_err(|_| ApiError::internal())?
    }

    async fn snapshot(&self, owner: String) -> ApiResult<Snapshot> {
        self.with_hub(move |hub| Ok(hub.store.snapshot(&owner, |id| hub.online(id))?))
            .await
    }
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: &'static str,
    retry_after: Option<u64>,
}
type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    fn new(status: StatusCode, code: &'static str) -> Self {
        Self {
            status,
            code,
            retry_after: None,
        }
    }

    fn retry_after(mut self, delay: Duration) -> Self {
        self.retry_after = Some(delay.as_secs() + u64::from(delay.subsec_nanos() != 0));
        self
    }

    fn busy() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "server_busy")
    }

    fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found")
    }
    fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
    }
}
impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        eprintln!("Storage or protocol error: {err}");
        Self::internal()
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response =
            (self.status, Json(serde_json::json!({ "error": self.code }))).into_response();
        if let Some(seconds) = self.retry_after {
            response
                .headers_mut()
                .insert(axum::http::header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

async fn devices(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Snapshot>> {
    let owner = app.auth.owner(&headers).await?;
    Ok(Json(app.snapshot(owner).await?))
}

async fn submit(
    State(app): State<App>,
    headers: HeaderMap,
    Json(req): Json<SubmitCommand>,
) -> ApiResult<(StatusCode, Json<Command>)> {
    let owner = app.auth.owner(&headers).await?;
    let result = app.with_hub(move |hub| hub.submit(&owner, req)).await;
    Ok((StatusCode::ACCEPTED, Json(result?)))
}

async fn command(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<Json<Command>> {
    let owner = app.auth.owner(&headers).await?;
    Ok(Json(
        app.with_hub(move |hub| {
            hub.store
                .command(&owner, &id)?
                .ok_or_else(ApiError::not_found)
        })
        .await?,
    ))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let auth = auth::Auth::load()?;
    let development = matches!(auth, auth::Auth::Development { .. });
    let bind = match env::var("LINK_BIND").as_deref() {
        Err(env::VarError::NotPresent) | Ok("127.0.0.1") => Ipv4Addr::LOCALHOST,
        Ok("0.0.0.0") if !development => Ipv4Addr::UNSPECIFIED,
        _ => anyhow::bail!("invalid bind address for this mode"),
    };
    let limits = Arc::new(limits::Limits::load(bind)?);
    let port: u16 = env::var("LINK_PORT").map_or(Ok(DEFAULT_PORT), |s| s.parse())?;
    let db_path = PathBuf::from(
        env::var_os("LINK_SERVER_DB").unwrap_or_else(|| "state/server.sqlite3".into()),
    );
    if let Some(parent) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(db_path.with_added_extension("lock"))?;
    lock.try_lock()
        .context("another server is using this database")?;
    let dev_mode = if development {
        Some(match env::var("LINK_DEV_MODE").as_deref() {
            Err(env::VarError::NotPresent) | Ok("simulator") => AgentMode::Simulator,
            Ok("launcher") => AgentMode::Launcher,
            _ => anyhow::bail!("invalid LINK_DEV_MODE"),
        })
    } else {
        None
    };
    let store = store::Store::open(Connection::open(db_path)?, dev_mode)?;
    store.recover(now_ms(), |_| false)?;
    let app = App {
        hub: Arc::new(Mutex::new(Hub {
            store,
            sessions: HashMap::new(),
            pairings: Default::default(),
            updates: HashMap::new(),
        })),
        auth: Arc::new(auth),
        app_sockets: Arc::new(Semaphore::new(8)),
    };
    let router = if development {
        Router::new()
    } else {
        Router::new()
            .route(
                "/v1/pairings",
                limits.route(Group::Create, post(pairing::create)),
            )
            .route(
                "/v1/pairings/approve",
                limits.route(Group::Approve, post(pairing::approve)),
            )
            .route(
                "/v1/pairings/exchange",
                limits.route(Group::Exchange, post(pairing::exchange)),
            )
            .route(
                "/v1/devices/{id}",
                limits.route(Group::Revoke, delete(pairing::revoke)),
            )
    }
    .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
    .route("/v1/devices", limits.route(Group::Read, get(devices)))
    .route("/v1/commands", limits.route(Group::Submit, post(submit)))
    .route("/v1/commands/{id}", limits.route(Group::Read, get(command)))
    .route(
        "/v1/app/events",
        limits.route(Group::AppSocket, get(sockets::app_events)),
    )
    .route(
        "/v1/agent",
        limits.route(Group::AgentSocket, get(sockets::agent)),
    )
    .layer(axum::extract::DefaultBodyLimit::max(4096))
    .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind((bind, port)).await?;
    println!("Link server listening on http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tick.tick().await;
            limits.expire(Instant::now());
            let _ = app.with_hub(|hub| Ok(hub.maintain(now_ms())?)).await;
        }
    });
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
