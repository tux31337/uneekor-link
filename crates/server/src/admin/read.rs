use super::*;
use axum::{extract::Query, http::header, middleware::from_fn, response::Html};
use rusqlite::{params, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashSet;

mod history;
mod system;

#[derive(Clone)]
struct Reader {
    app: App,
    trial: Option<String>,
    virtual_pc: bool,
    deployments: bool,
    seoul: bool,
    path: PathBuf,
    primary: PathBuf,
    system: system::Monitor,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Access {
    Read,
    Pc,
    Phone,
    Member,
    Account,
    Trial,
    VirtualPc,
}

impl Admin {
    pub fn serve(
        self,
        app: App,
        primary: PathBuf,
        server_port: u16,
        catalog: Option<Arc<deployments::Catalog>>,
    ) -> anyhow::Result<()> {
        let host = self.listener.local_addr()?.to_string();
        let auth = self.token.map(|key| format!("LinkAdmin {key}"));
        let seoul = self.readers.is_some();
        let web = self.readers.as_ref().and_then(|r| r.web.clone());
        let passwords = self
            .readers
            .as_ref()
            .is_some_and(seoul::Readers::uses_passwords);
        let reset_auth = self.reset_token.map(|key| format!("LinkAdmin {key}"));
        let phone_auth = self.phone_reset_token.map(|key| format!("LinkAdmin {key}"));
        let member_auth = self
            .member_reset_token
            .map(|key| format!("LinkAdmin {key}"));
        let account_auth = self
            .account_reset_token
            .map(|key| format!("LinkAdmin {key}"));
        let trial_auth = self.trial_reset_token.map(|key| format!("LinkAdmin {key}"));
        let virtual_auth = self.virtual_pc_token.map(|key| format!("LinkAdmin {key}"));
        let trial = trial_auth
            .as_ref()
            .map(|_| self.log.alias("Trial", "shared-pc"));
        let mut changes = Router::new();
        let managed = catalog.is_some();
        ensure!(
            !seoul || web.is_some() || !managed,
            "read-only admin cannot serve deployments"
        );
        if let Some(catalog) = catalog {
            changes = changes.merge(deployments::admin_routes(app.clone(), catalog));
        }
        let operators = self.operators;
        for (access, key) in [
            (Access::Pc, &reset_auth),
            (Access::Phone, &phone_auth),
            (Access::Member, &member_auth),
            (Access::Account, &account_auth),
            (Access::Trial, &trial_auth),
        ] {
            if let Some(key) = key {
                changes = changes.merge(reset::routes(
                    app.clone(),
                    self.log.alias("Admin", key),
                    access,
                ));
            }
        }
        let mut data = Router::new()
            .route("/system", get(system::report))
            .route("/attempts/{id}", get(attempt))
            .route("/commands/{id}/events", get(command))
            .route("/devices", get(devices))
            .route("/accounts", get(accounts));
        if trial.is_some() {
            data = data.route("/trial/reset-preview", get(trial_preview));
        }
        if virtual_auth.is_some() {
            changes = changes.merge(virtual_pc::routes(app.auth.clone()));
        }
        if seoul {
            data = data
                .route("/attempts", get(history::search))
                .route("/attempts/{id}/summary", get(history::summary))
                .route("/devices/{id}/connections", get(history::connections))
                .route(
                    "/accounts/{account}/subscriptions",
                    get(history::subscriptions),
                );
        } else {
            data = data
                .route("/attempts", get(attempts))
                .route("/devices/{id}/reset-preview", get(reset_preview))
                .route(
                    "/devices/{id}/members/{application_id}/reset-preview",
                    get(member_preview),
                )
                .route("/accounts/{account}/reset-preview", get(account_preview))
                .route("/phones/{phone}/reset-preview", get(phone_preview))
                .route("/resets", get(resets));
        }
        let data = data
            .with_state(Reader {
                app: app.clone(),
                seoul,
                trial,
                virtual_pc: virtual_auth.is_some(),
                deployments: managed,
                path: self.path,
                primary,
                system: system::Monitor::new(server_port)?,
            })
            .merge(changes);
        let data = if let Some(web) = &web {
            seoul::web::routes(data, web.clone(), app)
        } else if let Some(readers) = self.readers {
            let state = (Arc::new(readers), self.log);
            let protected = data.layer(axum::middleware::from_fn_with_state(
                state.clone(),
                seoul::gate,
            ));
            if passwords {
                protected.merge(seoul::routes(state))
            } else {
                protected
            }
        } else {
            data.route_layer(from_fn(move |mut req: Request, next: Next| {
                let key = req
                    .headers()
                    .get(AUTHORIZATION)
                    .and_then(|v| v.to_str().ok());
                let operator = key.and_then(|key| operators.get(key)).cloned();
                let access = match key {
                    _ if operator.is_some() => Some(Access::Read),
                    Some(k) if Some(k) == auth.as_deref() => Some(Access::Read),
                    Some(k) if Some(k) == reset_auth.as_deref() => Some(Access::Pc),
                    Some(k) if Some(k) == phone_auth.as_deref() => Some(Access::Phone),
                    Some(k) if Some(k) == member_auth.as_deref() => Some(Access::Member),
                    Some(k) if Some(k) == account_auth.as_deref() => Some(Access::Account),
                    Some(k) if Some(k) == trial_auth.as_deref() => Some(Access::Trial),
                    Some(k) if Some(k) == virtual_auth.as_deref() => Some(Access::VirtualPc),
                    _ => None,
                };
                async move {
                    let Some(access) = access else {
                        return StatusCode::UNAUTHORIZED.into_response();
                    };
                    req.extensions_mut().insert(access);
                    if let Some(operator) = operator {
                        req.extensions_mut().insert(operator);
                    }
                    next.run(req).await
                }
            }))
        };
        println!("Link admin listening on http://{host}");
        let index = include_str!("index.html");
        let (data, index) = if seoul {
            let html = index
                .replace(
                    "<html lang=\"ko\">",
                    "<html lang=\"ko\" data-environment=\"seoul-dev\">",
                )
                .replace("로컬 시험", "서울 개발")
                .replace(
                    "이 환경에 발급된 관리자 키를 입력하세요.",
                    "허용된 네트워크에서 개인 조회 키로 접속하세요. 키 발급과 회수는 서버 관리자에게 요청하세요.",
                )
                .replace("<script src=\"/virtual-pc.js\" defer></script>", "");
            let (data, html) = if managed {
                (
                    data.route("/deployments.js", get(deployments::script)),
                    html,
                )
            } else {
                (
                    data,
                    html.replace("<script src=\"/deployments.js\" defer></script>", ""),
                )
            };
            let html = if passwords || web.is_some() {
                let start = html.find("<form id=\"login\">").context("login form")?;
                let end = html.find("</form>").context("login form end")? + "</form>".len();
                let mut html = html;
                html.replace_range(
                    start..end,
                    if web.is_some() {
                        include_str!("seoul/web/login.html")
                    } else {
                        include_str!("login.html")
                    },
                );
                if let Some(web) = &web {
                    html = html.replace("{{password_min}}", &web.password_min().to_string());
                }
                html
            } else {
                html
            };
            (data, html)
        } else {
            (
                data.route("/deployments.js", get(deployments::script))
                    .route(
                        "/virtual-pc.js",
                        get(|| async {
                            (
                                [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
                                include_str!("virtual-pc.js"),
                            )
                        }),
                    ),
                index.to_owned(),
            )
        };
        let index = index
            .replace("href=\"/", "href=\"")
            .replace("src=\"/", "src=\"");
        let router = data
            .route("/", get(move || async move { Html(index) }))
            .route("/admin.css", get(|| async { ([(header::CONTENT_TYPE,"text/css; charset=utf-8")],include_str!("admin.css")) }))
            .route("/admin.js", get(|| async { ([(header::CONTENT_TYPE,"text/javascript; charset=utf-8")],include_str!("admin.js")) }))
            .route("/system.js", get(|| async { ([(header::CONTENT_TYPE,"text/javascript; charset=utf-8")],include_str!("system.js")) }))
            .layer(from_fn(move |mut req: Request, next: Next| {
                let local = req.headers().get(header::HOST).is_some_and(|value| value == host.as_str());
                let web = web.clone();
                let origin = format!("http://{host}");
                async move {
                    let mut res = if !local {
                        StatusCode::FORBIDDEN.into_response()
                    } else if let Some(web) = web {
                        match web.check_source(&mut req, &origin).await {
                            Ok(()) => next.run(req).await,
                            Err(status) => status.into_response(),
                        }
                    } else if req.headers().contains_key("x-link-admin-ip") {
                        StatusCode::FORBIDDEN.into_response()
                    } else { next.run(req).await };
                    let headers = res.headers_mut();
                    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
                    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
                    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
                    headers.insert(header::CONTENT_SECURITY_POLICY,
                        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'".parse().unwrap());
                    res
                }
            }));
        tokio::spawn(async move {
            if axum::serve(self.listener, router).await.is_err() {
                eprintln!("Local admin listener stopped");
            }
        });
        Ok(())
    }
}

// Read only the named columns below. Neither SQLite connection belongs to Hub.
fn rows(db: &Connection, sql: &str, params: impl rusqlite::Params) -> anyhow::Result<Vec<Value>> {
    let mut stmt = db.prepare(sql)?;
    let mut result = Vec::new();
    let mut query = stmt.query(params)?;
    while let Some(row) = query.next()? {
        let mut item = serde_json::Map::new();
        for (i, name) in row.as_ref().column_names().iter().enumerate() {
            let value = match row.get_ref(i)? {
                rusqlite::types::ValueRef::Null => Value::Null,
                rusqlite::types::ValueRef::Integer(n) => json!(n),
                rusqlite::types::ValueRef::Text(text) => json!(std::str::from_utf8(text)?),
                _ => anyhow::bail!("unexpected diagnostic column"),
            };
            item.insert(name.to_string(), value);
        }
        result.push(Value::Object(item));
    }
    Ok(result)
}

fn unavailable<E>(_: E) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "collection_unavailable")
}

async fn blocking_read<T: Send + 'static>(
    f: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> ApiResult<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| ApiError::internal())?
        .map_err(unavailable)
}

impl Reader {
    async fn query<T: Send + 'static>(
        &self,
        path: PathBuf,
        f: impl FnOnce(&Connection, &Log) -> anyhow::Result<T> + Send + 'static,
    ) -> ApiResult<Json<T>> {
        let log = self.app.log.clone();
        blocking_read(move || {
            let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let snapshot = db.transaction()?;
            f(&snapshot, &log)
        })
        .await
        .map(Json)
    }
}

#[derive(serde::Deserialize)]
struct Cursor {
    #[serde(default)]
    after: u64,
}

async fn attempts(State(r): State<Reader>, Query(q): Query<Cursor>) -> ApiResult<Json<Value>> {
    let primary = r.primary.clone();
    r.query(r.path.clone(), move |db, log| {
        let (cursor, since, gaps): (u64, i64, u64) = db.query_row(
            "SELECT max(seq),min(at_ms),sum(stage='gap') FROM events", [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        let dropped = log.0.as_ref().unwrap().dropped.load(Ordering::Relaxed);
        let reset = q.after > cursor || db.prepare(
            "SELECT 1 FROM events WHERE seq>?1 AND stage IN ('gap','collection_started')"
        )?.exists([q.after])?;
        let after = if reset { 0 } else { q.after };
        // A command transition refreshes every linked HTTP row, including earlier retries.
        let attempts = rows(db,
            "WITH changed AS (
                SELECT attempt_id FROM events WHERE seq>?1 AND attempt_id IS NOT NULL
                UNION SELECT attempt_id FROM events WHERE attempt_id IS NOT NULL AND command_id IN
                    (SELECT command_id FROM events WHERE seq>?1 AND command_id IS NOT NULL)
             ), requests AS (
                SELECT attempt_id, min(seq) AS seq, min(at_ms) AS at_ms,
                   max(command_id) AS command_id, max(device_id) AS device_id, max(action) AS action,
                   max(account) AS account, max(phone) AS phone, max(version) AS version,
                   max(http) AS http, max(CASE WHEN http>=400 THEN code END) AS error,
                   max(CASE WHEN stage IN ('new','joined','retry') THEN stage END) AS kind
                FROM events WHERE attempt_id IN changed GROUP BY attempt_id
             )
             SELECT r.seq,r.attempt_id,r.at_ms,r.command_id,r.device_id,r.action,r.account,r.phone,r.version,r.http,
                    coalesce(r.kind,CASE WHEN r.http>=400 THEN 'rejected' ELSE 'pending' END) AS kind,
                    CASE WHEN r.http>=400 THEN 'rejected' ELSE coalesce(s.state,'pending') END AS state,
                    coalesce(r.error,s.code) AS code
             FROM requests r LEFT JOIN events s ON s.seq=(
                SELECT max(seq) FROM events WHERE command_id=r.command_id AND state IS NOT NULL
             ) ORDER BY r.seq DESC", [after])?;
        // Pre-collection commands have no reliable HTTP attempt or requester.
        let mut previous = Vec::new();
        if after == 0 {
            let main = Connection::open_with_flags(primary, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let mut stmt = main.prepare(
                "SELECT data FROM commands WHERE json_extract(data,'$.created_at_ms')<?1 ORDER BY rowid DESC LIMIT 100"
            )?;
            for data in stmt.query_map([since],|row| row.get::<_,String>(0))? {
                let cmd: Command = serde_json::from_str(&data?)?;
                previous.push(json!({"command_id":cmd.id,"device_id":cmd.device_id,"action":cmd.action,
                    "at_ms":cmd.created_at_ms,"state":cmd.state,"code":cmd.outcome,"kind":"summary"}));
            }
        }
        Ok(json!({"cursor":cursor,"since":since,"reset":reset,"gaps":gaps,"dropped":dropped,
            "attempts":attempts,"previous":previous}))
    }).await
}

fn events(
    db: &Connection,
    attempt: Option<String>,
    command: Option<String>,
) -> anyhow::Result<Value> {
    let mut events = rows(db,
        "SELECT seq,at_ms,attempt_id,command_id,stage,http,state,code,observed_at_ms,session,boot,account
         FROM events WHERE attempt_id=?1 OR command_id=?2
           OR attempt_id IN (SELECT attempt_id FROM events WHERE command_id=?2 AND attempt_id IS NOT NULL)
         ORDER BY seq DESC LIMIT 501", params![attempt, command])?;
    let truncated = events.len() > 500;
    events.truncate(500);
    events.reverse();
    Ok(json!({"events":events, "truncated":truncated}))
}

async fn attempt(State(r): State<Reader>, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    r.query(r.path.clone(), move |db, _| {
        let command = db.query_row(
            "SELECT command_id FROM events WHERE attempt_id=?1 AND command_id IS NOT NULL LIMIT 1",
            [id.to_string()],|row| row.get::<_,String>(0)
        ).optional()?;
        events(db, Some(id.to_string()), command)
    })
    .await
}

async fn command(State(r): State<Reader>, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    r.query(r.path.clone(), move |db, _| {
        events(db, None, Some(id.to_string()))
    })
    .await
}

pub(super) fn member(log: &Log, id: &str, account: &str, approved: bool) -> Value {
    json!({
        "application_id":id, "account":log.alias("A",account),
        "role":if approved { "member" } else { "pending" }
    })
}

fn members(db: &Connection, log: &Log, device: &str) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = db.prepare_cached(
        "SELECT id,account,approved FROM members WHERE device_id=?1 ORDER BY rowid",
    )?;
    let rows = stmt.query_map([device], |row| {
        Ok(member(
            log,
            &row.get::<_, String>(0)?,
            &row.get::<_, String>(1)?,
            row.get(2)?,
        ))
    })?;
    rows.collect()
}

async fn devices(
    State(r): State<Reader>,
    axum::Extension(access): axum::Extension<Access>,
) -> ApiResult<Json<Value>> {
    let virtual_pc = r.virtual_pc;
    let managed = r.deployments;
    let live = r
        .app
        .with_hub(|hub| {
            let now = now_ms();
            let mut sessions = HashMap::new();
            for (id, s) in &hub.sessions {
                if hub.online(id) {
                    sessions.insert(
                        id.clone(),
                        (
                            s.version,
                            s.current_window(now).map(|w| w.state),
                            s.current_monitor(now).map(|m| m.state),
                        ),
                    );
                }
            }
            Ok(sessions)
        })
        .await?;
    r.query(r.primary.clone(), move |db, log| {
        let mut result = Vec::new();
        let mut stmt = db.prepare(
            "SELECT d.id,r.name,d.owner,d.last_seen_ms FROM registrations r JOIN devices d ON d.id=r.device_id ORDER BY r.rowid"
        )?;
        let mut pcs = stmt.query([])?;
        while let Some(row) = pcs.next()? {
            let id: String = row.get(0)?;
            let session = live.get(&id);
            let relations = members(db, log, &id)?;
            result.push(json!({
                "device_id":id,"name":log.alias("PC",&row.get::<_,String>(1)?),
                "owner":log.alias("A",&row.get::<_,String>(2)?),"last_seen_ms":row.get::<_,Option<i64>>(3)?,
                "online":session.is_some(), "version":session.map(|s|s.0),
                "launcher":session.and_then(|s|s.1),"monitor":session.and_then(|s|s.2),"members":relations
            }));
        }
        let mut data = json!({"devices":result, "can_reset":access == Access::Pc, "can_reset_member":access == Access::Member});
        if virtual_pc {
            data["can_run_virtual_pc"] = json!(access == Access::VirtualPc);
        }
        if managed { data["deployments"]=json!(true); }
        Ok(data)
    }).await
}

pub(super) struct LiveRegistrations {
    at_ms: i64,
    pub(super) activity: shared_pc::TrialActivity,
    shared_qrs: HashSet<String>,
    sessions: HashSet<String>,
}

impl LiveRegistrations {
    pub(super) fn snapshot(hub: &Hub) -> Self {
        Self {
            at_ms: now_ms(),
            activity: hub.shared.trial_activity(),
            shared_qrs: hub.shared.active_qr_devices().map(str::to_owned).collect(),
            sessions: hub.sessions.keys().cloned().collect(),
        }
    }

    pub(super) fn unchanged(&self, hub: &Hub, device: &str) -> bool {
        self.shared_qrs.contains(device) == hub.shared.has_active_qr(device)
            && self.sessions.contains(device) == hub.sessions.contains_key(device)
    }
    fn registration(&self, log: &Log, pc: &store::UnlinkPreview) -> Value {
        let mut item = self.pc(log, &pc.device_id, &pc.name);
        item["members"] = Value::Array(
            pc.members
                .iter()
                .map(|m| member(log, &m.id, &m.account, m.approved))
                .collect(),
        );
        item
    }
    fn pc(&self, log: &Log, device: &str, name: &str) -> Value {
        json!({
            "device_id":device, "name":log.alias("PC",name),
            "qr_active":self.shared_qrs.contains(device), "agent_session":self.sessions.contains(device)
        })
    }
}

impl Reader {
    async fn registration_snapshot<T: Send + 'static>(
        &self,
        snapshot: impl FnOnce(&Hub) -> T + Send + 'static,
    ) -> ApiResult<(Connection, T)> {
        let primary = self.primary.clone();
        let db = blocking_read(move || {
            let db = Connection::open_with_flags(primary, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            db.busy_timeout(Duration::ZERO)?;
            db.execute_batch("BEGIN")?;
            Ok(db)
        })
        .await?;
        self.app
            .with_hub(move |hub| {
                // BEGIN alone does not pin a WAL snapshot. Take the first read alongside
                // QR and session state, then resolve aliases and scan history outside Hub.
                db.query_row("SELECT EXISTS(SELECT 1 FROM registrations)", [], |_| Ok(()))
                    .map_err(unavailable)?;
                Ok((db, snapshot(hub)))
            })
            .await
    }

    async fn registration_preview(
        self,
        read: impl FnOnce(&Connection, &Log, LiveRegistrations) -> anyhow::Result<Option<Value>>
            + Send
            + 'static,
    ) -> ApiResult<Json<Value>> {
        let (db, live) = self
            .registration_snapshot(LiveRegistrations::snapshot)
            .await?;
        blocking_read(move || read(&db, &self.app.log, live))
            .await?
            .map(Json)
            .ok_or_else(ApiError::not_found)
    }
}

async fn reset_preview(State(r): State<Reader>, Path(id): Path<Uuid>) -> ApiResult<Json<Value>> {
    r.registration_preview(move |db, log, live| {
        let device = id.to_string();
        let Some((name, owner)) = db
            .query_row(
                "SELECT r.name,d.owner FROM devices d JOIN registrations r ON r.device_id=d.id
             JOIN shared_installations i ON i.device_id=d.id AND i.token_hash=r.token_hash
             WHERE d.id=?1",
                [&device],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        let mut preview = live.pc(log, &device, &name);
        preview["at_ms"] = json!(live.at_ms);
        preview["owner"] = json!(log.alias("A", &owner));
        preview["members"] = Value::Array(members(db, log, &device)?);
        let history = store::Store::preview_reset_history(db, &device)?;
        add_history(&mut preview, &history);
        Ok(Some(preview))
    })
    .await
}

fn review_command(cmd: &Command) -> Value {
    json!({"command_id":cmd.id, "action":cmd.action, "state":cmd.state, "code":cmd.outcome})
}

pub(super) fn add_history(preview: &mut Value, history: &store::ResetHistory) {
    preview["preserved"] = json!({
        "commands":history.commands, "request_keys":history.request_keys
    });
    preview["review_commands"] = Value::Array(history.review.iter().map(review_command).collect());
}

async fn resets(State(r): State<Reader>) -> ApiResult<Json<Value>> {
    r.query(r.primary.clone(), |db, _| {
        let mut resets = if db.table_exists(None, "admin_resets")? {
            rows(
                db,
                "SELECT operation_id,at_ms,actor,device_id,name,reason,result
                      FROM admin_resets ORDER BY rowid DESC LIMIT 100",
                [],
            )?
        } else {
            Vec::new()
        };
        if db.table_exists(None, "admin_phone_resets")? {
            resets.extend(rows(
                db,
                "SELECT operation_id,at_ms,actor,phone,account,reason,result
                 FROM admin_phone_resets ORDER BY rowid DESC LIMIT 100",
                [],
            )?);
        }
        if db.table_exists(None, "admin_member_resets")? {
            resets.extend(rows(
                db,
                "SELECT operation_id,at_ms,actor,device_id,name,application_id,account,role,reason,result
                 FROM admin_member_resets ORDER BY rowid DESC LIMIT 100",
                [],
            )?);
        }
        if db.table_exists(None, "admin_account_resets")? {
            resets.extend(rows(
                db,
                "SELECT operation_id,at_ms,actor,account,phones AS phone_count,owned AS owned_count,
                        memberships AS membership_count,reason,result
                 FROM admin_account_resets ORDER BY rowid DESC LIMIT 100",
                [],
            )?);
        }
        if db.table_exists(None, "admin_trial_resets")? {
            resets.extend(rows(
                db,
                "SELECT operation_id,at_ms,actor,trial,accounts AS account_count,phones AS phone_count,
                        pcs AS pc_count,approved AS member_count,pending AS pending_count,reason,result
                 FROM admin_trial_resets ORDER BY rowid DESC LIMIT 100",
                [],
            )?);
        }
        resets.sort_by_key(|row| std::cmp::Reverse(row["at_ms"].as_i64()));
        resets.truncate(100);
        Ok(json!({"resets":resets}))
    })
    .await
}

async fn accounts(
    State(r): State<Reader>,
    axum::Extension(access): axum::Extension<Access>,
) -> ApiResult<Json<Value>> {
    let trial = r.trial.clone();
    r.query(r.primary.clone(), move |db, log| {
        let mut accounts = Vec::new();
        let mut owners = db.prepare("SELECT owner FROM controller_accounts ORDER BY rowid")?;
        let mut phones = db.prepare("SELECT id,last_used_ms FROM controllers WHERE owner=?1 ORDER BY rowid")?;
        for owner in owners.query_map([], |r| r.get::<_,String>(0))? {
            let owner = owner?;
            let devices = phones.query_map([&owner],|row| Ok(json!({
                "phone":log.alias("P",&row.get::<_,String>(0)?),"last_used_ms":row.get::<_,Option<i64>>(1)?
            })))?.collect::<rusqlite::Result<Vec<_>>>()?;
            accounts.push(json!({"account":log.alias("A",&owner),"phones":devices}));
        }
        let mut data = json!({"accounts":accounts, "can_reset_phone":access == Access::Phone, "can_reset_account":access == Access::Account});
        if let Some(trial) = trial {
            data["trial"] = json!(trial);
            data["can_reset_trial"] = json!(access == Access::Trial);
        }
        Ok(data)
    }).await
}

async fn trial_preview(State(r): State<Reader>) -> ApiResult<Json<Value>> {
    let trial = r.trial.clone().ok_or_else(ApiError::not_found)?;
    r.registration_preview(move |db, log, live| {
        Ok(Some(trial_impact(
            log,
            &trial,
            &store::Store::trial_target(db)?,
            &live,
        )))
    })
    .await
}

pub(super) fn trial_impact(
    log: &Log,
    trial: &str,
    target: &store::TrialTarget,
    live: &LiveRegistrations,
) -> Value {
    let accounts: Vec<_> = target
        .accounts
        .iter()
        .map(|a| {
            json!({
                "account":log.alias("A", &a.owner),
                "phones":a.phones.iter().map(|id| log.alias("P",id)).collect::<Vec<_>>(),
                "otp_verified":a.verified
            })
        })
        .collect();
    let pcs: Vec<_> = target
        .pcs
        .iter()
        .map(|pc| {
            let mut item = live.registration(log, pc);
            item["owner"] = json!(log.alias("A", &pc.owner));
            item
        })
        .collect();
    let activity = &live.activity;
    json!({
        "trial":trial, "at_ms":live.at_ms, "accounts":accounts, "pcs":pcs,
        "qr_count":activity.qrs, "claim_count":activity.claims, "unlink_count":activity.unlinks,
        "session_count":live.sessions.len(),
        "blocked":target.blocked(activity.has_tickets()),
        "history":account_history(&target.history)
    })
}

fn valid_alias(value: &str, prefix: &str) -> bool {
    value.strip_prefix(prefix).is_some_and(|s| {
        s.len() == 10
            && s.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase())
    })
}

pub(super) fn validate_account(account: &str) -> ApiResult<()> {
    if !valid_alias(account, "A-") {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_account"));
    }
    Ok(())
}

async fn account_preview(
    State(r): State<Reader>,
    Path(account): Path<String>,
    axum::Extension(access): axum::Extension<Access>,
) -> ApiResult<Json<Value>> {
    validate_account(&account)?;
    r.registration_preview(move |db, log, live| {
        Ok(store::Store::account_target(db, log, &account)?
            .map(|target| account_impact(log, &target, &live, access)))
    })
    .await
}

pub(super) fn account_impact(
    log: &Log,
    target: &store::AccountTarget,
    live: &LiveRegistrations,
    access: Access,
) -> Value {
    let phones: Vec<_> = target.phones.iter().map(|id| log.alias("P", id)).collect();
    let owned: Vec<_> = target
        .owned
        .iter()
        .map(|pc| live.registration(log, pc))
        .collect();
    let mut shared = Vec::new();
    let mut pending = Vec::new();
    for pc in &target.memberships {
        let item = json!({
            "device_id":pc.device_id, "name":log.alias("PC",&pc.name),
            "owner":log.alias("A",&pc.owner), "application_id":pc.application
        });
        if pc.role == "member" {
            shared.push(item);
        } else {
            pending.push(item);
        }
    }
    let requested = &target.requested;
    let others = &target.others;
    let mut preview = json!({
        "account":log.alias("A",&target.owner), "at_ms":live.at_ms, "phones":phones,
        "owned":owned, "shared":shared, "pending":pending,
        "account_history":account_history(requested), "other_history":account_history(others),
        "preserved":{
            "commands":requested.commands + others.commands,
            "request_keys":requested.request_keys + others.request_keys
        }
    });
    if access == Access::Account {
        preview["blocked"] = json!(target.blocked());
    }
    preview
}

pub(super) fn validate_phone(phone: &str) -> ApiResult<()> {
    if !valid_alias(phone, "P-") {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_phone"));
    }
    Ok(())
}

async fn phone_preview(
    State(r): State<Reader>,
    Path(phone): Path<String>,
) -> ApiResult<Json<Value>> {
    validate_phone(&phone)?;
    // The mail configuration alone cannot establish a verified recipient or delivery.
    let otp_configured = r.app.auth.controller_key().is_some();
    let Json(impact) = r
        .query(r.primary.clone(), move |db, log| {
            let at_ms = now_ms();
            Ok(store::Store::phone_target(db, log, &phone)?
                .map(|target| phone_impact(log, &phone, &target, otp_configured, at_ms)))
        })
        .await?;
    impact.map(Json).ok_or_else(ApiError::not_found)
}

fn account_pcs(log: &Log, pcs: &[store::AccountPc]) -> (Vec<Value>, Vec<Value>) {
    let mut devices = Vec::new();
    let mut pending = Vec::new();
    for item in pcs {
        let mut pc = json!({"device_id":item.device_id, "name":log.alias("PC",&item.name)});
        if item.role == "pending" {
            pending.push(pc);
        } else {
            pc["role"] = json!(item.role);
            devices.push(pc);
        }
    }
    (devices, pending)
}

async fn member_preview(
    State(r): State<Reader>,
    Path((device, application)): Path<(Uuid, Uuid)>,
) -> ApiResult<Json<Value>> {
    let Json(impact) = r
        .query(r.primary.clone(), move |db, log| {
            let at_ms = now_ms();
            Ok(
                store::Store::member_target(db, &device.to_string(), &application.to_string())?
                    .map(|target| member_impact(log, &target, at_ms)),
            )
        })
        .await?;
    impact.map(Json).ok_or_else(ApiError::not_found)
}

pub(super) fn member_impact(log: &Log, target: &store::MemberTarget, at_ms: i64) -> Value {
    let pc = &target.registration;
    let selected = target.member();
    let (devices, pending) = account_pcs(log, &target.pcs);
    let phones: Vec<_> = target.phones.iter().map(|id| log.alias("P", id)).collect();
    let others: Vec<_> = pc
        .members
        .iter()
        .filter(|m| m.id != selected.id)
        .map(|m| member(log, &m.id, &m.account, m.approved))
        .collect();
    let mut preview = json!({
        "at_ms":at_ms, "device_id":pc.device_id, "name":log.alias("PC",&pc.name),
        "owner":log.alias("A",&pc.owner), "application_id":selected.id,
        "role":target.role(), "account":log.alias("A",&selected.account), "remaining_members":others,
        "phones":phones, "devices":devices, "pending":pending
    });
    add_history(&mut preview, &target.history);
    preview
}

pub(super) fn phone_impact(
    log: &Log,
    phone: &str,
    target: &store::PhoneTarget,
    otp_configured: bool,
    at_ms: i64,
) -> Value {
    let registration = &target.registration;
    let remaining: Vec<_> = registration
        .remaining
        .iter()
        .map(|id| log.alias("P", id))
        .collect();
    let (devices, pending) = account_pcs(log, &registration.pcs);
    json!({
        "at_ms":at_ms, "phone":phone, "account":log.alias("A",&registration.account),
        "devices":devices, "pending":pending, "remaining_phones":remaining,
        "otp_configured":otp_configured, "account_history":account_history(&target.history)
    })
}

fn account_history(history: &store::ResetHistory) -> Value {
    let review: Vec<_> = history
        .review
        .iter()
        .map(|cmd| {
            let mut item = review_command(cmd);
            item["device_id"] = json!(cmd.device_id);
            item
        })
        .collect();
    json!({"commands":history.commands, "request_keys":history.request_keys, "review_commands":review})
}
