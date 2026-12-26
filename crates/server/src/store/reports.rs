pub(super) mod mapping;
#[cfg(test)]
mod tests;
use crate::{auth, limits, ApiError, ApiResult, App, Group};
use axum::{
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, env, fs, sync::Arc, time::Duration};
use uuid::Uuid;

pub(crate) struct Relay {
    requests: bool,
    client: reqwest::Client,
    base: String,
    key: String,
}

impl Relay {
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
            "{}/v2/oldmyuneekor/report",
            endpoint.origin().ascii_serialization()
        );
        Ok(Some(Arc::new(Self {
            requests,
            client: builder.build()?,
            base,
            key,
        })))
    }
}

pub(super) fn init(db: &Connection) -> anyhow::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS report_jobs(
 id TEXT PRIMARY KEY, owner TEXT NOT NULL, request_key TEXT NOT NULL, digest BLOB NOT NULL,
 status TEXT NOT NULL, progress TEXT NOT NULL, payload TEXT,
 UNIQUE(owner,request_key));
 UPDATE report_jobs SET status=CASE WHEN status IN ('sending','stopping') THEN 'unknown' ELSE 'auth_required' END
 WHERE status IN ('queued','sending','stopping');")?;
    Ok(())
}

#[derive(Default, Serialize, Deserialize)]
struct Progress {
    name: String,
    total: usize,
    sent: usize,
    group: usize,
    offset: usize,
    result: Option<Report>,
    sessions: Vec<String>,
    shots: HashMap<String, String>,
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
        } else if p.result.is_none() {
            "report"
        } else if p.sessions.len() == p.group {
            "session"
        } else {
            "shots"
        };
        let mut v = json!({
            "job_id": self.id, "state": state, "sent": p.sent, "total": p.total, "phase": phase
        });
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
    plan: mapping::Plan,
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
         AND status IN ('queued','sending','stopping','paused','auth_required'))",
        [owner],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(ApiError::new(StatusCode::CONFLICT, "report_active"));
    }
    let job = Job {
        id: Uuid::new_v4().to_string(),
        state: "queued".into(),
        progress: Progress {
            name: plan.name,
            total: plan.total,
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
    Ok((job, true))
}

const BATCH: usize = 100;
struct Call {
    end_group: bool,
    path: &'static str,
    body: Value,
}

fn prepare(db: &Connection, owner: &str, id: &str) -> ApiResult<Option<Call>> {
    let Job {
        state, progress: p, ..
    } = Job::read(db, owner, id)?;
    if state != "queued" {
        return Ok(None);
    }
    let call = if let Some(result) = p.result {
        let data: String = db.query_row(
            "SELECT json_extract(payload,?) FROM report_jobs WHERE id=?",
            params![format!("$[{}]", p.group), id],
            |r| r.get(0),
        )?;
        let mut group: Value = serde_json::from_str(&data)?;
        if let Some(session) = p.sessions.get(p.group) {
            let shots = group["shots"].as_array().ok_or_else(ApiError::internal)?;
            let offset = p.offset;
            Call {
                end_group: offset + BATCH >= shots.len(),
                path: "/session/shots",
                body: json!({"session_id":session,"shots":&shots[offset..shots.len().min(offset+BATCH)]}),
            }
        } else {
            group["session"]["report_id"] = json!(result.report_id);
            Call {
                end_group: false,
                path: "/session",
                body: group["session"].take(),
            }
        }
    } else {
        Call {
            end_group: false,
            path: "",
            body: json!({"name":p.name}),
        }
    };
    // A crash from this commit until the response commit must never replay a POST.
    db.execute("UPDATE report_jobs SET status='sending' WHERE id=?", [id])?;
    Ok(Some(call))
}

enum Reply {
    Success(Value),
    Halt(&'static str),
}
impl Relay {
    async fn send(&self, call: &Call, login: &auth::Login) -> Reply {
        let request = self.client.post(format!("{}{}", self.base, call.path));
        let Ok(mut response) = login
            .authorize(request)
            .header("api-key", &self.key)
            .json(&call.body)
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
            201 => Reply::Success(value),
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
    match call.path {
        "" => {
            let r: Report = serde_json::from_value(value).ok()?;
            if !r.valid() {
                return None;
            }
            p.result = Some(r)
        }
        "/session" => {
            let sid = value["session_id"].as_str()?;
            if !valid_id(sid) || p.sessions.iter().any(|s| s == sid) {
                return None;
            }
            p.sessions.push(sid.into())
        }
        _ => {
            let ids: Vec<String> = serde_json::from_value(value["shot_ids"].clone()).ok()?;
            let mut seen: std::collections::HashSet<_> = p.shots.values().collect();
            let batch = call.body["shots"].as_array()?;
            if ids.len() != batch.len() || ids.iter().any(|s| !valid_id(s) || !seen.insert(s)) {
                return None;
            }
            p.sent += ids.len();
            p.offset += ids.len();
            for (shot, external) in batch.iter().zip(ids) {
                p.shots
                    .insert(shot["client_shot_id"].as_str()?.into(), external);
            }
            if call.end_group {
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
            } else if p.sent == p.total {
                "done"
            } else if state == "stopping" {
                "paused"
            } else {
                "queued"
            }
        }
    };
    let tx = db.unchecked_transaction()?;
    tx.execute(
        "UPDATE report_jobs SET status=?1,progress=?2,
         payload=CASE WHEN ?1 IN ('done','failed','profile_missing') THEN NULL ELSE payload END
         WHERE id=?3",
        params![next, serde_json::to_string(&p)?, id],
    )?;
    if next == "done" {
        super::chats::requests::completed(&tx, owner, id, &p.name, p.total)?;
    }
    tx.commit()?;
    Ok(next == "queued")
}

struct ReportSession {
    relay: Arc<Relay>,
    owner: String,
    login: auth::Login,
}
impl ReportSession {
    async fn open(app: &App, headers: &HeaderMap) -> ApiResult<Self> {
        let relay = app.reports.clone().ok_or_else(ApiError::not_found)?;
        let (owner, login) = app.assistant_login(headers).await?;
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
            let tx = h.store.0.unchecked_transaction()?;
            let (job, start) = admit(
                &tx,
                &session.owner,
                plan,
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

async fn status(
    State(app): State<App>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Response> {
    let owner = ReportSession::open(&app, &headers).await?.owner;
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
    let owner = ReportSession::open(&app, &headers).await?.owner;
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
            let next = match (action.as_str(), job.state.as_str()) {
                ("stop", "sending") => "stopping",
                ("stop", "queued") => "paused",
                ("resume", "paused" | "auth_required") => "queued",
                ("stop" | "resume", _) => return Ok(response(StatusCode::OK, job.view())),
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
}
