pub(super) mod mapping;
mod media;
#[cfg(test)]
mod tests;
use crate::{auth, limits, ApiError, ApiResult, App, Group};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use link_protocol::chats::ReportFiles;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::{
    collections::HashMap,
    env, fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use uuid::Uuid;

pub(crate) struct Relay {
    revoked: AtomicBool,
    requests: bool,
    client: reqwest::Client,
    base: String,
    key: String,
}

impl Relay {
    pub fn revoke(&self) {
        self.revoked.store(true, Ordering::Release);
    }

    pub fn load(
        auth: &auth::Auth,
        restricted: bool,
        requests: bool,
    ) -> anyhow::Result<Option<Arc<Self>>> {
        let Some(path) = env::var_os("LINK_REPORT_KEY_FILE") else {
            anyhow::ensure!(!requests || restricted, "requests require report relay");
            return Ok(None);
        };
        let auth::Auth::Account { endpoint, .. } = auth else {
            anyhow::bail!("reports require account authentication")
        };
        let local = endpoint.host_str() == Some("127.0.0.1");
        anyhow::ensure!(
            local
                || (restricted
                    && endpoint.as_str() == auth::COMPANY_ACCOUNT_URL
                    && env::var("LINK_REPORT_LIVE").as_deref() == Ok("1")),
            "unexpected report origin or live relay disabled"
        );
        let key = fs::read_to_string(path)?.trim().to_owned();
        anyhow::ensure!(
            !key.is_empty() && axum::http::HeaderValue::from_str(&key).is_ok(),
            "invalid report key"
        );
        let mut builder = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(20));
        if local {
            builder = builder
                .no_proxy()
                .add_root_certificate(reqwest::Certificate::from_pem(&fs::read(env::var(
                    "LINK_ACCOUNT_CA",
                )?)?)?);
        }
        let base = format!(
            "{}/v2/oldmyuneekor",
            endpoint.origin().ascii_serialization()
        );
        Ok(Some(Arc::new(Self {
            revoked: AtomicBool::new(false),
            requests,
            client: builder.build()?,
            base,
            key,
        })))
    }
}

impl App {
    pub(crate) fn report_relay(&self) -> Option<&Arc<Relay>> {
        self.reports
            .as_ref()
            .filter(|relay| !relay.revoked.load(Ordering::Acquire))
    }
}

impl super::Store {
    // A fresh or restored read-only DB must not start sending just because the
    // service still has its credential. Approval belongs to the exact DEV list.
    pub fn dev_report_relay_approved(&self, accounts: &[[u8; 32]]) -> anyhow::Result<bool> {
        self.0.execute(
            "CREATE TABLE IF NOT EXISTS dev_report_relay(
                id INTEGER PRIMARY KEY CHECK(id=1),
                accounts_sha256 BLOB NOT NULL CHECK(length(accounts_sha256)=32))",
            [],
        )?;
        let digest = Sha256::digest(accounts.as_flattened());
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM dev_report_relay WHERE accounts_sha256=?1)",
            [&digest[..]],
            |row| row.get(0),
        )?)
    }
}

pub(super) fn init(db: &Connection) -> anyhow::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS report_jobs(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, request_key TEXT NOT NULL, digest BLOB NOT NULL,
 status TEXT NOT NULL, progress TEXT NOT NULL, payload TEXT,
 UNIQUE(owner,request_key));
 UPDATE report_jobs SET progress=CASE
 WHEN status IN ('sending','stopping') AND json_type(progress,'$.user_info') IS NOT NULL
 THEN json_set(progress,'$.user_info',json('{}')) ELSE progress END,
 status=CASE
 WHEN json_extract(progress,'$.files.next') IS NOT NULL
 AND json_extract(progress,'$.sent')=json_extract(progress,'$.total') THEN 'paused'
 WHEN status IN ('sending','stopping') THEN 'unknown' ELSE 'auth_required' END
 WHERE status IN ('queued','sending','stopping');",
    )?;
    media::init(db)?;
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
struct Progress {
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    upload: Option<Value>,
    // An empty map retains the failed report phase without keeping player details.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    user_info: Option<BTreeMap<String, String>>,
    total: usize,
    sent: usize,
    group: usize,
    offset: usize,
    result: Option<Report>,
    sessions: Vec<String>,
    shots: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    files: Option<ReportFiles>,
    #[serde(default)]
    videos: bool,
}
#[derive(Serialize, Deserialize)]
struct Report {
    report_id: String,
    url_key: String,
    url: String,
    report_cnt: u64,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_digit())
}
impl Report {
    fn valid(&self) -> bool {
        valid_id(&self.report_id)
            && (12..=16).contains(&self.url_key.len())
            && reqwest::Url::parse(&self.url).is_ok_and(|u| {
                u.origin().ascii_serialization() == "https://my.uneekor.com"
                    && u.username().is_empty()
                    && u.password().is_none()
                    && u.path() == "/power-u-report"
                    && u.fragment().is_none()
                    && u.query_pairs().count() == 2
                    && u.query_pairs()
                        .any(|(k, v)| k == "id" && v == self.report_id)
                    && u.query_pairs()
                        .any(|(k, v)| k == "key" && v == self.url_key)
            })
    }
}

struct Job {
    id: String,
    state: String,
    progress: Progress,
}

impl Job {
    fn from_row(row: &rusqlite::Row<'_>) -> ApiResult<Self> {
        Ok(Self {
            id: row.get(0)?,
            state: row.get(1)?,
            progress: serde_json::from_str(&row.get::<_, String>(2)?)?,
        })
    }

    fn read(db: &Connection, owner: &str, id: &str) -> ApiResult<Self> {
        let mut query =
            db.prepare_cached("SELECT id,status,progress FROM report_jobs WHERE owner=? AND id=?")?;
        let mut rows = query.query((owner, id))?;
        Self::from_row(rows.next()?.ok_or_else(ApiError::not_found)?)
    }

    fn by_key(
        db: &Connection,
        owner: &str,
        key: &str,
        expected: Option<&[u8]>,
    ) -> ApiResult<Option<Self>> {
        let mut query = db.prepare_cached(
            "SELECT id,status,progress,digest FROM report_jobs WHERE owner=? AND request_key=?",
        )?;
        let mut rows = query.query((owner, key))?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        if let Some(digest) = expected {
            if row.get::<_, Vec<u8>>(3)? != digest {
                return Err(ApiError::new(StatusCode::CONFLICT, "request_key_conflict"));
            }
        }
        Self::from_row(row).map(Some)
    }

    fn view(&self) -> Value {
        let p = &self.progress;
        let state = &self.state;
        let phase = if state == "done" {
            "done"
        } else if p.sent == p.total && p.files.is_some() {
            "files"
        } else if p.result.is_none() || p.user_info.is_some() {
            "report"
        } else if p.sessions.len() == p.group {
            "session"
        } else {
            "shots"
        };
        let mut v = json!({
            "job_id": self.id, "state": state, "sent": p.sent, "total": p.total, "phase": phase
        });
        if let Some(files) = &p.files {
            v["files"] = json!(files);
        }
        if state == "done" {
            v["result"] = json!(p.result);
        }
        v
    }
}

pub(super) fn trial_used(db: &Connection) -> ApiResult<bool> {
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM report_jobs)", [], |r| r.get(0))?)
}

fn admit(
    db: &Connection,
    owner: &str,
    plan: &mapping::Plan,
    digest: &[u8],
    single_job: bool,
) -> ApiResult<(Job, bool)> {
    if let Some(job) = Job::by_key(db, owner, &plan.key, Some(digest))? {
        return Ok((job, false));
    }
    // The trial allowance survives a restart, chat deletion and an ambiguous external response.
    if single_job && trial_used(db)? {
        return Err(ApiError::new(StatusCode::CONFLICT, "report_trial_limit"));
    }
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM report_jobs WHERE owner=?
         AND status IN ('queued','sending','stopping','paused','auth_required','files','partial'))",
        [owner],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(ApiError::new(StatusCode::CONFLICT, "report_active"));
    }
    let job = Job {
        id: Uuid::new_v4().to_string(),
        state: "queued".into(),
        progress: Progress {
            name: plan.report["name"].as_str().unwrap_or_default().to_owned(),
            upload: Some(plan.report.clone()),
            user_info: (!plan.user_info.is_empty()).then(|| plan.user_info.clone()),
            total: plan.total,
            files: (!plan.files.is_empty()).then_some(ReportFiles {
                total: plan.files.len(),
                sent: 0,
                failed: 0,
                next: Some(0),
            }),
            ..Progress::default()
        },
    };
    db.execute(
        "INSERT INTO report_jobs VALUES(?,?,?,?,?,?,?)",
        params![
            job.id,
            owner,
            plan.key,
            digest,
            job.state,
            serde_json::to_string(&job.progress)?,
            serde_json::to_string(&plan.groups)?
        ],
    )?;
    media::reserve(db, &job.id, &plan.files)?;
    Ok((job, true))
}

const BATCH: usize = 100;
enum Call {
    Report(Value),
    UserInfo {
        report_id: String,
        fields: BTreeMap<String, String>,
    },
    Session(Value),
    Shots {
        body: Value,
        end_group: bool,
    },
}

fn prepare(db: &Connection, owner: &str, id: &str) -> ApiResult<Option<Call>> {
    let Job {
        state, progress: p, ..
    } = Job::read(db, owner, id)?;
    if state != "queued" {
        return Ok(None);
    }
    let call = match (p.result, p.user_info) {
        // Only the validated creation response may select the player update target.
        (Some(result), Some(fields)) => Call::UserInfo {
            report_id: result.report_id,
            fields,
        },
        (Some(result), None) => {
            let data: String = db.query_row(
                "SELECT json_extract(payload,?) FROM report_jobs WHERE id=?",
                params![format!("$[{}]", p.group), id],
                |r| r.get(0),
            )?;
            let mut group: Value = serde_json::from_str(&data)?;
            if let Some(session) = p.sessions.get(p.group) {
                let shots = group["shots"].as_array().ok_or_else(ApiError::internal)?;
                let offset = p.offset;
                Call::Shots {
                    end_group: offset + BATCH >= shots.len(),
                    body: json!({"session_id":session,"shots":&shots[offset..shots.len().min(offset+BATCH)]}),
                }
            } else {
                group["session"]["report_id"] = json!(result.report_id);
                Call::Session(group["session"].take())
            }
        }
        (None, _) => Call::Report(
            // Jobs admitted before Power-U input was supported stored only name/videos.
            if let Some(upload) = p.upload {
                upload
            } else if p.videos {
                json!({"name":p.name, "swingoptix":"O"})
            } else {
                json!({"name":p.name})
            },
        ),
    };
    // A crash from this commit until the response commit must never replay a request.
    db.execute("UPDATE report_jobs SET status='sending' WHERE id=?", [id])?;
    Ok(Some(call))
}

enum Reply {
    Success(Value),
    Halt(&'static str),
}
impl Relay {
    async fn send(&self, call: &Call, login: &auth::Login) -> Reply {
        let base = format!("{}/report", self.base);
        let request = match call {
            Call::UserInfo { report_id, fields } => {
                let mut form = reqwest::multipart::Form::new();
                for (field, value) in fields {
                    form = form.text(field.clone(), value.clone());
                }
                let request = self
                    .client
                    .put(format!("{base}/{report_id}/user-info"))
                    .multipart(form);
                return self.execute(request, login, 200).await;
            }
            Call::Report(body) => self.client.post(base).json(body),
            Call::Session(body) => self.client.post(format!("{base}/session")).json(body),
            Call::Shots { body, .. } => {
                self.client.post(format!("{base}/session/shots")).json(body)
            }
        };
        self.execute(request, login, 201).await
    }

    async fn execute(
        &self,
        request: reqwest::RequestBuilder,
        login: &auth::Login,
        expected: u16,
    ) -> Reply {
        let Ok(mut response) = login
            .authorize(request)
            .header("api-key", &self.key)
            .send()
            .await
        else {
            return Reply::Halt("unknown");
        };
        let status = response.status().as_u16();
        if status == 401 {
            return Reply::Halt("auth_required");
        }
        let mut bytes = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(part)) if bytes.len() + part.len() <= 65536 => {
                    bytes.extend_from_slice(&part)
                }
                Ok(None) => break,
                _ => return Reply::Halt("unknown"),
            }
        }
        let value = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
        match status {
            code if code == expected => Reply::Success(value),
            404 if value
                .pointer("/data/errors/key")
                .or_else(|| value.get("key"))
                .and_then(Value::as_str)
                == Some("error-oldmyuneekor-member-not-found") =>
            {
                Reply::Halt("profile_missing")
            }
            400 | 403 | 404 | 413 | 422 => Reply::Halt("failed"),
            _ => Reply::Halt("unknown"),
        }
    }
}

fn apply(p: &mut Progress, call: Call, value: Value) -> Option<()> {
    match call {
        Call::Report(_) => {
            let r: Report = serde_json::from_value(value).ok()?;
            if !r.valid() {
                return None;
            }
            p.upload = None;
            p.result = Some(r)
        }
        Call::UserInfo { report_id, .. } => {
            if value["report_id"] != report_id {
                return None;
            }
            p.user_info = None;
        }
        Call::Session(_) => {
            let sid = value["session_id"].as_str()?;
            if !valid_id(sid) || p.sessions.iter().any(|s| s == sid) {
                return None;
            }
            p.sessions.push(sid.into())
        }
        Call::Shots { body, end_group } => {
            let ids: Vec<String> = serde_json::from_value(value["shot_ids"].clone()).ok()?;
            let mut seen: std::collections::HashSet<_> = p.shots.values().collect();
            let batch = body["shots"].as_array()?;
            if ids.len() != batch.len() || ids.iter().any(|s| !valid_id(s) || !seen.insert(s)) {
                return None;
            }
            p.sent += ids.len();
            p.offset += ids.len();
            for (shot, external) in batch.iter().zip(ids) {
                p.shots
                    .insert(shot["client_shot_id"].as_str()?.into(), external);
            }
            if end_group {
                p.group += 1;
                p.offset = 0;
            }
        }
    }
    Some(())
}

fn finish(db: &Connection, owner: &str, id: &str, call: Call, reply: Reply) -> ApiResult<bool> {
    let Job {
        state,
        progress: mut p,
        ..
    } = Job::read(db, owner, id)?;
    let next = match reply {
        Reply::Halt(reason) => reason,
        Reply::Success(v) => {
            if apply(&mut p, call, v).is_none() {
                "unknown"
            } else if p.sent == p.total && p.files.is_none() {
                "done"
            } else if state == "stopping" {
                "paused"
            } else if p.sent == p.total {
                "files"
            } else {
                "queued"
            }
        }
    };
    if matches!(next, "failed" | "profile_missing" | "unknown") {
        if let Some(fields) = &mut p.user_info {
            fields.clear();
        }
    }
    let tx = db.unchecked_transaction()?;
    save_progress(&tx, owner, id, next, &p)?;
    tx.commit()?;
    Ok(next == "queued")
}

fn save_progress(
    db: &Connection,
    owner: &str,
    id: &str,
    next: &str,
    p: &Progress,
) -> ApiResult<()> {
    db.execute(
        "UPDATE report_jobs SET status=?1,progress=?2,
         payload=CASE WHEN ?1 IN ('done','failed','profile_missing') OR ?4 THEN NULL ELSE payload END
         WHERE id=?3",
        params![next, serde_json::to_string(&p)?, id, p.sent == p.total],
    )?;
    if p.files.is_some() && matches!(next, "done" | "failed" | "profile_missing") {
        db.execute("DELETE FROM report_files WHERE job_id=?", [id])?;
    }
    if next == "done" {
        super::chats::requests::completed(db, owner, id, &p.name, p.total)?;
    }
    Ok(())
}

struct ReportSession {
    relay: Arc<Relay>,
    owner: String,
    login: auth::Login,
}
impl ReportSession {
    async fn open(app: &App, headers: &HeaderMap) -> ApiResult<Self> {
        let relay = app
            .report_relay()
            .cloned()
            .ok_or_else(ApiError::not_found)?;
        let (owner, login) = app.chat_login(headers).await?;
        Ok(Self {
            relay,
            owner,
            login,
        })
    }

    fn start(self, app: App, id: String) {
        tokio::spawn(async move {
            loop {
                let (o, i) = (self.owner.clone(), id.clone());
                let Ok(Some(call)) = app.with_hub(move |h| prepare(&h.store.0, &o, &i)).await
                else {
                    break;
                };
                let reply = self.relay.send(&call, &self.login).await;
                let (o, i) = (self.owner.clone(), id.clone());
                if !matches!(
                    app.with_hub(move |h| finish(&h.store.0, &o, &i, call, reply))
                        .await,
                    Ok(true)
                ) {
                    break;
                }
            }
        });
    }
}

fn response(status: StatusCode, v: Value) -> Response {
    (status, [("cache-control", "no-store")], Json(v)).into_response()
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> ApiResult<Response> {
    let session = ReportSession::open(&app, &headers).await?;
    let body: Value = serde_json::from_slice(&body)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_json"))?;
    let plan = match mapping::plan(&body) {
        Ok(plan) => plan,
        Err(field) => {
            return Ok(response(
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({"error":"invalid_report","field":field}),
            ))
        }
    };
    let digest = Sha256::digest(serde_json::to_vec(&body)?);
    app.clone()
        .with_hub(move |h| {
            // A DEV reset can commit while authentication is awaiting the account server.
            app.report_relay().ok_or_else(ApiError::not_found)?;
            let tx = h.store.0.unchecked_transaction()?;
            let (job, start) = admit(
                &tx,
                &session.owner,
                &plan,
                &digest,
                app.trial_owner.is_some(),
            )?;
            if body.get("report_request_id").is_some() {
                if !session.relay.requests {
                    return Err(ApiError::not_found());
                }
                super::chats::requests::attach(
                    &tx,
                    &session.owner,
                    &session.login.client_id,
                    &body,
                    &plan.groups,
                    &job.id,
                )?;
            }
            tx.commit()?;
            let view = job.view();
            if start {
                session.start(app, job.id);
            }
            Ok(response(StatusCode::ACCEPTED, view))
        })
        .await
}

async fn result_owner(app: &App, headers: &HeaderMap) -> ApiResult<String> {
    if app.report_relay().is_none() && app.chat_accounts.is_none() {
        return Err(ApiError::not_found());
    }
    Ok(app.chat_login(headers).await?.0)
}

async fn status(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let owner = result_owner(&app, &headers).await?;
    app.with_hub(move |h| {
        Ok(response(
            StatusCode::OK,
            Job::read(&h.store.0, &owner, &id)?.view(),
        ))
    })
    .await
}
async fn lookup(
    State(app): State<App>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let owner = result_owner(&app, &headers).await?;
    app.with_hub(move |h| {
        let job = Job::by_key(&h.store.0, &owner, &key, None)?.ok_or_else(ApiError::not_found)?;
        Ok(response(StatusCode::OK, job.view()))
    })
    .await
}

async fn control(
    State(app): State<App>,
    Path((id, action)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let session = ReportSession::open(&app, &headers).await?;
    app.clone()
        .with_hub(move |h| {
            let db = &h.store.0;
            let mut job = Job::read(db, &session.owner, &id)?;
            if job.progress.files.is_some() && job.progress.sent == job.progress.total {
                return media::control(db, &session.owner, job, &action);
            }
            let next = match (action.as_str(), job.state.as_str()) {
                ("stop", "sending") => "stopping",
                ("stop", "queued") => "paused",
                ("resume", "paused" | "auth_required") => "queued",
                ("stop" | "resume", _) => return Ok(response(StatusCode::OK, job.view())),
                ("finish", _) => {
                    return Err(ApiError::new(StatusCode::CONFLICT, "files_not_ready"))
                }
                _ => return Err(ApiError::not_found()),
            };
            db.execute("UPDATE report_jobs SET status=? WHERE id=?", (next, &id))?;
            job.state = next.into();
            if next == "queued" {
                session.start(app, id);
            }
            Ok(response(StatusCode::OK, job.view()))
        })
        .await
}

pub(crate) fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route("/v1/report-jobs", limits.route(Group::Submit, post(create)))
        .route(
            "/v1/report-jobs/by-key/{key}",
            limits.route(Group::Read, get(lookup)),
        )
        .route(
            "/v1/report-jobs/{id}",
            limits.route(Group::Read, get(status)),
        )
        .route(
            "/v1/report-jobs/{id}/{action}",
            limits.route(Group::Submit, post(control)),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .route(
            "/v1/report-jobs/{id}/files/{file_id}",
            limits.route(
                Group::Media,
                put(media::upload).layer(DefaultBodyLimit::max(media::MAX_BYTES)),
            ),
        )
}
