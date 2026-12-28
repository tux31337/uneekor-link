//! Web authentication never consults the old password registry or the command database.
use super::*;
use axum::{
    extract::{DefaultBodyLimit, Extension},
    http::{header, Method},
    middleware::from_fn_with_state,
    routing::{patch, put},
};
use ring::{aead, pbkdf2};
use rusqlite::{OpenFlags, OptionalExtension, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path as FilePath;

mod auth;
mod database;
mod management;
mod session;
mod test_links;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Policy {
    Standard,
    Development,
}

impl Policy {
    fn load() -> Result<Self> {
        match env::var("LINK_ADMIN_WEB_POLICY").as_deref() {
            Err(env::VarError::NotPresent) | Ok("standard") => Ok(Self::Standard),
            Ok("development") => Ok(Self::Development),
            _ => anyhow::bail!("invalid web admin policy"),
        }
    }

    fn password_only(self, role: &str) -> bool {
        self == Self::Development && matches!(role, "viewer" | "admin")
    }

    fn seconds(self) -> i64 {
        if self == Self::Development {
            12 * 3600
        } else {
            3600
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Config {
    origin: String,
    addresses: Vec<Ipv4Addr>,
    key_file: PathBuf,
}

pub(in crate::admin) struct Web {
    policy: Policy,
    config: Config,
    primary: PathBuf,
    resets: Mutex<HashMap<String, database::Confirmation>>,
    key: aead::LessSafeKey,
    key_hash: String,
    hashing: Arc<Semaphore>,
    boot: String,
}

#[derive(Clone)]
struct Source(String);

type Result<T> = anyhow::Result<T>;
const DENIED: StatusCode = StatusCode::FORBIDDEN;
const INVALID: StatusCode = StatusCode::UNAUTHORIZED;
const BAD: StatusCode = StatusCode::BAD_REQUEST;
const CONFLICT: StatusCode = StatusCode::CONFLICT;
const UNAVAILABLE: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
const LIMITED: StatusCode = StatusCode::TOO_MANY_REQUESTS;

impl Web {
    pub(in crate::admin) fn password_min(&self) -> usize {
        if self.policy == Policy::Development {
            8
        } else {
            12
        }
    }

    pub(super) fn load(primary: &FilePath, api: &str, alias: &str) -> Result<Self> {
        let config: Config = serde_json::from_slice(&fs::read(
            env::var_os("LINK_ADMIN_WEB_CONFIG").context("missing web config")?,
        )?)?;
        let url = reqwest::Url::parse(&config.origin)?;
        ensure!(
            url.scheme() == "https"
                && url.origin().ascii_serialization() == config.origin
                && !config.addresses.is_empty()
                && config.addresses.iter().collect::<HashSet<_>>().len() == config.addresses.len(),
            "invalid admin origin or networks"
        );
        let secret = read_key(config.key_file.clone())?;
        ensure!(
            !secret.eq_ignore_ascii_case(api) && !secret.eq_ignore_ascii_case(alias),
            "separate web key required"
        );
        let bytes = data_encoding::HEXLOWER.decode(secret.as_bytes())?;
        let key = aead::UnboundKey::new(&aead::AES_256_GCM, &bytes)
            .map_err(|_| anyhow::anyhow!("invalid web key"))?;
        let policy = Policy::load()?;
        Ok(Self {
            policy,
            config,
            primary: primary.into(),
            resets: Mutex::default(),
            key: aead::LessSafeKey::new(key),
            key_hash: fingerprint(&secret),
            hashing: Arc::new(Semaphore::new(1)),
            boot: pairing::secret(),
        })
    }

    fn open(&self) -> Result<Connection> {
        let path = self.primary.with_added_extension("admin-web");
        retention::check_space(&path)?;
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(Duration::from_millis(800))?;
        db.pragma_update(None, "foreign_keys", true)?;
        let expected: String = db.query_row("SELECT key_hash FROM meta", [], |r| r.get(0))?;
        ensure!(expected == self.key_hash, "wrong web key");
        Ok(db)
    }

    fn allowed(&self, db: &Connection, source: &Source) -> Result<bool> {
        if source.0 == "tunnel" {
            return Ok(true);
        }
        Ok(db.query_row(
            "SELECT EXISTS(SELECT 1 FROM networks WHERE address=? AND enabled=1)
            AND NOT EXISTS(SELECT 1 FROM admins WHERE designated=1)
            AND EXISTS(SELECT 1 FROM admins WHERE role='super' AND enabled=1 AND factor IS NOT NULL AND invite IS NULL)",
            [&source.0],
            |r| r.get(0),
        )?)
    }

    pub(in crate::admin) async fn check_source(
        self: &Arc<Self>,
        req: &mut Request,
        local: &str,
    ) -> std::result::Result<(), StatusCode> {
        let headers = req.headers();
        let (source, origin) = if headers.contains_key("x-link-admin-ip") {
            let public = unique(headers, "x-link-admin-origin").ok_or(DENIED)?;
            if public != self.config.origin {
                return Err(DENIED);
            }
            let addr = unique(headers, "x-link-admin-ip")
                .and_then(|v| v.parse::<Ipv4Addr>().ok())
                .ok_or(DENIED)?;
            if !self.config.addresses.contains(&addr) {
                return Err(DENIED);
            }
            (Source(addr.to_string()), self.config.origin.as_str())
        } else if headers.contains_key("x-link-admin-origin")
            || headers.contains_key("x-forwarded-for")
        {
            return Err(DENIED);
        } else {
            (Source("tunnel".into()), local)
        };
        let write = !matches!(*req.method(), Method::GET | Method::HEAD);
        if (write || headers.contains_key(header::ORIGIN))
            && unique(headers, "origin") != Some(origin)
        {
            return Err(DENIED);
        }
        let content_type = if req.uri().path() == "/deployments/packages" {
            "application/octet-stream"
        } else {
            "application/json"
        };
        if write
            && unique(headers, "content-type").and_then(|v| v.split(';').next())
                != Some(content_type)
        {
            return Err(BAD);
        }
        let web = self.clone();
        let allowed = tokio::task::spawn_blocking(move || -> Result<_> {
            Ok(web.allowed(&web.open()?, &source)?.then_some(source))
        })
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|_| UNAVAILABLE)?;
        req.extensions_mut().insert(allowed.ok_or(DENIED)?);
        Ok(())
    }

    // A new process invalidates both bearer sessions and unfinished challenges.
    fn digest(&self, value: &str) -> String {
        fingerprint(&format!("{}{value}", self.boot))
    }
}

fn unique<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = h.get_all(name).iter();
    let value = values.next()?;
    values
        .next()
        .is_none()
        .then(|| value.to_str().ok())
        .flatten()
}

struct Actor {
    id: String,
    name: String,
    role: String,
    until_ms: i64,
}

fn resolve(db: &Connection, token: Option<&str>, policy: Policy) -> Result<Option<Actor>> {
    Ok(db
        .query_row(
            "SELECT id,name,role,until_ms FROM admins WHERE session=? AND until_ms>? AND enabled=1
          AND invite IS NULL AND designated=0 AND verifier IS NOT NULL
          AND (factor IS NOT NULL OR (? AND role IN ('viewer','admin')))",
            params![token, now_ms(), policy == Policy::Development],
            |r| {
                Ok(Actor {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    role: r.get(2)?,
                    until_ms: r.get(3)?,
                })
            },
        )
        .optional()?)
}

struct Event {
    actor: Option<String>,
    action: String,
    target: Option<String>,
    reason: Option<String>,
    request_id: Uuid,
}
impl Event {
    fn new(action: String) -> Self {
        Self {
            actor: None,
            action,
            target: None,
            reason: None,
            request_id: Uuid::new_v4(),
        }
    }
    fn record(self, db: &Connection, status: StatusCode) -> Result<()> {
        let now = now_ms();
        db.execute("DELETE FROM audit WHERE at_ms<?", [now - 30 * 86_400_000])?;
        ensure!(
            db.execute(
                "INSERT INTO audit(at_ms,actor,action,target,status,reason,request_id)
            VALUES(?,?,?,?,?,?,?)",
                params![
                    now,
                    self.actor,
                    self.action,
                    self.target,
                    status.as_u16(),
                    self.reason,
                    self.request_id.to_string()
                ]
            )? == 1,
            "audit rejected"
        );
        Ok(())
    }
}

async fn gate(
    State(web): State<Arc<Web>>,
    Extension(source): Extension<Source>,
    mut req: Request,
    next: Next,
) -> Response {
    let token = session::credential(&web, &source, req.headers(), false);
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map_or("unknown", |p| p.as_str());
    let method = req.method().as_str();
    let mut event = Event::new(format!("{method} {route}"));
    if route.contains('{') {
        event.target = Some(format!("{:x}", Sha256::digest(req.uri().path()))[..16].to_owned());
    }
    let check = web.clone();
    let auth = tokio::task::spawn_blocking(move || -> Result<_> {
        let db = check.open()?;
        if !check.allowed(&db, &source)? {
            return Ok(None);
        }
        resolve(&db, token.as_deref(), check.policy)
    })
    .await;
    let response = match auth {
        Ok(Ok(Some(actor))) => {
            req.extensions_mut().insert(read::Access::Read);
            if matches!(actor.role.as_str(), "admin" | "super") {
                req.extensions_mut()
                    .insert(deployments::Operator::web(&actor.name));
            }
            event.actor = Some(actor.name);
            next.run(req).await
        }
        Ok(Ok(None)) => INVALID.into_response(),
        _ => return UNAVAILABLE.into_response(),
    };
    let status = response.status();
    match tokio::task::spawn_blocking(move || event.record(&web.open()?, status)).await {
        Ok(Ok(())) => response,
        _ => UNAVAILABLE.into_response(),
    }
}

struct Operation<'a> {
    app: &'a App,
    web: &'a Web,
    db: &'a Connection,
    source: &'a Source,
    browser: bool,
    event: Event,
}

async fn handle(
    State((web, app)): State<(Arc<Web>, App)>,
    Extension(source): Extension<Source>,
    route: MatchedPath,
    Path(params): Path<HashMap<String, String>>,
    headers: HeaderMap,
    method: Method,
    body: axum::body::Bytes,
) -> Response {
    let path = route.as_str().to_owned();
    let browser = source.0 != "tunnel" && unique(&headers, "x-link-browser") == Some("1");
    let resume = browser && path == "/session";
    let auth = session::credential(&web, &source, &headers, resume);
    if resume && auth.is_none() {
        return StatusCode::NO_CONTENT.into_response();
    }
    let hash = matches!(path.as_str(), "/login" | "/enrollment/start");
    let permit = if hash {
        let Ok(permit) = web.hashing.clone().try_acquire_owned() else {
            return LIMITED.into_response();
        };
        Some(permit)
    } else {
        None
    };
    let result = tokio::task::spawn_blocking(move || -> Result<Response> {
        let _permit = permit;
        let mut db = web.open()?;
        let input = if method == Method::GET {
            Some(json!({}))
        } else {
            serde_json::from_slice::<Value>(&body).ok()
        };
        // Derive outside the writer transaction. The grant/version is checked again before issuing a challenge.
        let proof = if hash {
            auth::derive(
                &db,
                input.as_ref(),
                path == "/enrollment/start",
                web.password_min(),
            )?
        } else {
            None
        };
        let mut reset = None;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let event = Event::new(format!("{method} {path}"));
        let mut op = Operation {
            app: &app,
            web: &web,
            db: &tx,
            source: &source,
            browser,
            event,
        };
        let response = if !web.allowed(&tx, &source)? {
            DENIED.into_response()
        } else if let Some(input) = input.filter(Value::is_object) {
            match path.as_str() {
                "/login" | "/enrollment/start" => op.begin(proof)?,
                "/login/otp" | "/enrollment/finish" => {
                    op.finish(input, path == "/enrollment/finish")?
                }
                _ => match resolve(&tx, auth.as_deref(), web.policy)? {
                    None => INVALID.into_response(),
                    Some(actor) => {
                        op.event.actor = Some(actor.name.clone());
                        if resume {
                            op.resume(&actor, auth.as_deref().context("missing session")?)
                        } else if matches!(path.as_str(), "/database/prepare" | "/database/reset") {
                            let (response, pending) = database::run(
                                &app,
                                &mut op,
                                &actor,
                                auth.context("missing session")?,
                                path == "/database/reset",
                                input,
                            )?;
                            reset = pending;
                            response
                        } else {
                            op.manage(actor, &method, &path, params.get("id"), input)?
                        }
                    }
                },
            }
        } else {
            BAD.into_response()
        };
        op.event.record(&tx, response.status())?;
        tx.commit()?;
        if let Some(reset) = reset {
            reset.committed();
        }
        Ok(response)
    })
    .await;
    match result {
        Ok(Ok(response)) => response,
        _ => UNAVAILABLE.into_response(),
    }
}

pub(in crate::admin) fn routes(data: Router, web: Arc<Web>, app: App) -> Router {
    let tests = test_links::routes(&web, app.clone());
    let mut api = Router::new();
    if web.database_reset_enabled(&app) {
        api = api
            .route("/database/prepare", post(handle))
            .route("/database/reset", post(handle));
    }
    let api = api
        .route("/session", get(handle))
        .route("/login", post(handle))
        .route("/login/otp", post(handle))
        .route("/logout", post(handle))
        .route("/enrollment/start", post(handle))
        .route("/enrollment/finish", post(handle))
        .route("/recovery", post(handle))
        .route("/admins", get(handle))
        .route("/admins/invitations", post(handle))
        .route("/admins/{id}/reset", post(handle))
        .route("/admins/{id}", patch(handle))
        .route("/audit", get(handle))
        .route("/access-rules", get(handle).merge(put(handle)))
        .route("/permission-policy", get(handle).merge(put(handle)))
        .layer(DefaultBodyLimit::max(4096))
        .with_state((web.clone(), app))
        .route(
            "/web.js",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                    include_str!("web/web.js"),
                )
            }),
        )
        .route(
            "/canonical",
            get(|| async { axum::response::Redirect::permanent("/admin/") }),
        );
    data.route_layer(from_fn_with_state(web, gate))
        .merge(api)
        .merge(tests)
}
