use super::*;
use crate::store::reports::{self, mapping};
use axum::{extract::Path, routing::get};
use link_protocol::{
    chats::{
        Decision, Device, Inbox, Receiving, Request, RequestStatus, Resolve, TrialCreation,
        REQUEST_TTL_MS,
    },
    now_ms,
};
use serde_json::{json, Value};

pub(super) fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route(
            "/v1/report-devices",
            limits.route(Group::Chat, post(receiving)),
        )
        .route(
            "/v1/report-requests",
            limits.route(Group::Chat, get(list).post(create)),
        )
        .route(
            "/v1/report-requests/{id}",
            limits.route(Group::Chat, post(resolve)),
        )
}

async fn identity(app: &App, h: &HeaderMap) -> ApiResult<(String, String)> {
    let (owner, login) = app.chat_login(h).await?;
    Ok((owner, login.client_id))
}

// Client-Id is bound to the token by accounts/info. Never use a sender ID supplied in the JSON.
fn phone(db: &Connection, owner: &str, client: &str) -> ApiResult<String> {
    db.execute(
        "INSERT OR IGNORE INTO report_phones VALUES(?,?,?,0)",
        (owner, client, Uuid::new_v4().to_string()),
    )?;
    Ok(db.query_row(
        "SELECT id FROM report_phones WHERE owner=? AND client=?",
        (owner, client),
        |r| r.get(0),
    )?)
}

async fn receiving(State(app): State<App>, h: HeaderMap, body: Bytes) -> ApiResult<Response> {
    let (owner, client) = identity(&app, &h).await?;
    let Receiving { receiving } = parse(&body)?;
    app.with_hub(move |hub| {
        let tx = hub.store.0.unchecked_transaction()?;
        let id = phone(&tx, &owner, &client)?;
        tx.execute(
            "UPDATE report_phones SET receiving=? WHERE owner=? AND id=?",
            (receiving, &owner, &id),
        )?;
        if !receiving {
            tx.execute(
                "UPDATE report_requests SET state='declined'
                 WHERE owner=? AND target=? AND state='pending'",
                (&owner, &id),
            )?;
        }
        tx.commit()?;
        Ok(reply(Device {
            device_id: id.parse()?,
            receiving,
        }))
    })
    .await
}

async fn list(State(app): State<App>, h: HeaderMap) -> ApiResult<Response> {
    let (owner, client) = identity(&app, &h).await?;
    let dev = app.chat_accounts.is_some();
    let trial = app.trial_owner.is_some();
    app.clone()
        .with_hub(move |hub| {
            let relay = app.report_relay().is_some();
            let db = &hub.store.0;
            let mut page = inbox(db, &owner, &client)?;
            page.report_media = Some(relay);
            page.trial_creation = match (dev, trial, relay) {
                (false, false, _) => None,
                (_, true, _) if reports::trial_used(db)? => Some(TrialCreation::Used),
                (_, _, true) => Some(TrialCreation::Available),
                _ => Some(TrialCreation::Disabled),
            };
            Ok(reply(page))
        })
        .await
}

fn inbox(db: &Connection, owner: &str, client: &str) -> ApiResult<Inbox> {
    let id = phone(db, owner, client)?;
    let receiving = db.query_row(
        "SELECT receiving FROM report_phones WHERE owner=? AND id=?",
        (owner, &id),
        |r| r.get(0),
    )?;
    let device = Device {
        device_id: id.parse()?,
        receiving,
    };
    let mut stmt = db.prepare(
        "SELECT id FROM report_phones WHERE owner=? AND receiving=1 AND id<>? ORDER BY id",
    )?;
    let mut targets = Vec::new();
    for row in stmt.query_map((owner, &id), |r| r.get::<_, String>(0))? {
        targets.push(row?.parse()?);
    }
    // The report progress also holds a share key. Only read counts for the inbox.
    let mut stmt = db.prepare(
        "SELECT spec,expires,job,
                CASE WHEN q.state='pending' AND expires<=?1 THEN 'expired'
                     ELSE coalesce(j.status,q.state) END,
                json_extract(j.progress,'$.sent'),json_extract(j.progress,'$.total'),
                json_extract(j.progress,'$.files')
         FROM report_requests q LEFT JOIN report_jobs j ON j.owner=q.owner AND j.id=q.job
         WHERE q.owner=?2 AND (sender=?3 OR target=?3) AND NOT EXISTS
             (SELECT 1 FROM chat_events WHERE owner=q.owner AND chat=q.chat AND kind='delete')
         ORDER BY (q.state='pending' AND expires>?1) DESC,expires DESC,q.rowid DESC LIMIT 100",
    )?;
    let mut rows = stmt.query((now_ms(), owner, &id))?;
    let mut requests = Vec::new();
    while let Some(row) = rows.next()? {
        let spec: String = row.get(0)?;
        let job: Option<String> = row.get(2)?;
        requests.push(RequestStatus {
            request: serde_json::from_str(&spec)?,
            expires_at_ms: row.get(1)?,
            job_id: job.map(|j| j.parse()).transpose()?,
            state: row.get(3)?,
            sent: row.get(4)?,
            total: row.get(5)?,
            files: row
                .get::<_, Option<String>>(6)?
                .as_deref()
                .map(serde_json::from_str)
                .transpose()?,
        });
    }
    Ok(Inbox {
        report_media: None,
        trial_creation: None,
        device,
        targets,
        requests,
    })
}

async fn create(State(app): State<App>, h: HeaderMap, body: Bytes) -> ApiResult<Response> {
    let (owner, client) = identity(&app, &h).await?;
    let spec: Request = parse(&body)?;
    if spec.request_id.is_nil()
        || !mapping::date(&spec.date)
        || spec
            .club
            .as_ref()
            .is_some_and(|c| c == "PUTTER" || mapping::club(c).is_none())
    {
        return Err(invalid());
    }
    app.with_hub(move |hub| {
        register(&hub.store.0, &owner, &client, &spec)?;
        Ok(reply(json!({"request_id":spec.request_id})))
    })
    .await
}

fn register(db: &Connection, owner: &str, client: &str, spec: &Request) -> ApiResult<()> {
    let sender = phone(db, owner, client)?;
    let target = spec.target_id.to_string();
    let input = serde_json::to_string(spec)?;
    let id = spec.request_id.to_string();
    if !has_turn(db, owner, spec.chat_id, spec.turn_id)? {
        return Err(ApiError::not_found());
    }
    let previous = db
        .query_row(
            "SELECT sender,spec FROM report_requests WHERE owner=? AND id=?",
            (owner, &id),
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some(old) = previous {
        return if old == (sender, input) {
            Ok(())
        } else {
            Err(conflict())
        };
    }
    let available: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM report_phones WHERE owner=? AND id=? AND receiving=1)",
        (owner, &target),
        |r| r.get(0),
    )?;
    if target == sender || !available {
        return Err(ApiError::not_found());
    }
    let count = db.execute(
        "INSERT OR IGNORE INTO report_requests(owner,id,sender,target,chat,turn,spec,expires,state)
         VALUES(?,?,?,?,?,?,?,?,'pending')",
        params![
            owner,
            id,
            sender,
            target,
            spec.chat_id.to_string(),
            spec.turn_id.to_string(),
            input,
            now_ms() + REQUEST_TTL_MS
        ],
    )?;
    if count != 1 {
        return Err(conflict());
    }
    Ok(())
}

async fn resolve(
    State(app): State<App>,
    Path(id): Path<String>,
    h: HeaderMap,
    body: Bytes,
) -> ApiResult<Response> {
    let (owner, client) = identity(&app, &h).await?;
    let Resolve { decision } = parse(&body)?;
    let state = match decision {
        Decision::Cancel => "cancelled",
        Decision::Decline => "declined",
        Decision::NoRecords => "no_records",
    };
    app.with_hub(move |hub| {
        let db = &hub.store.0;
        let device = phone(db, &owner, &client)?;
        let count = db.execute(
            "UPDATE report_requests SET state=?1 WHERE owner=?2 AND id=?3 AND
            (CASE WHEN ?1='cancelled' THEN sender ELSE target END)=?4 AND
            ((state='pending' AND expires>?5) OR state=?1)",
            params![state, owner, id, device, now_ms()],
        )?;
        if count != 1 {
            return Err(ApiError::not_found());
        }
        Ok(reply(json!({"state":state})))
    })
    .await
}

// Called in the same transaction that admits the job. A retry with a new key cannot start a second job.
pub(crate) fn attach(
    db: &Connection,
    owner: &str,
    client: &str,
    body: &Value,
    groups: &[Value],
    job: &str,
) -> ApiResult<()> {
    let id = body["report_request_id"].as_str().ok_or_else(invalid)?;
    let record = db
        .query_row(
            "SELECT q.spec,q.job,q.state='pending' AND q.expires>? AND p.receiving=1
        FROM report_requests q JOIN report_phones p ON p.owner=q.owner AND p.id=q.target
        WHERE q.owner=? AND q.id=? AND p.client=?",
            params![now_ms(), owner, id, client],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(ApiError::not_found)?;
    if let Some(old) = record.1 {
        return if old == job { Ok(()) } else { Err(conflict()) };
    }
    if !record.2 {
        return Err(conflict());
    }
    if !body["name"].as_str().is_some_and(|s| display(s, 256)) {
        return Err(invalid());
    }
    let spec: Request = serde_json::from_str(&record.0)?;
    let sessions = body["sessions"].as_array().ok_or_else(invalid)?;
    if sessions.iter().any(|s| s["ended_date"] != spec.date) {
        return Err(conflict());
    }
    // Check the actual outgoing groups for both old and new clients. A request
    // for a particular club must match the code, type and name together.
    let expected = spec
        .club
        .as_deref()
        .map(|c| mapping::club(c).ok_or_else(invalid))
        .transpose()?;
    for group in groups {
        let s = &group["session"];
        if s["club_type"] == "5"
            || s["club"] == "40"
            || s["club_name"] == "PUTTER"
            || expected.as_ref().is_some_and(|(kind, code, name)| {
                s["club_type"] != kind.to_string()
                    || s["club"] != code.to_string()
                    || s["club_name"] != *name
            })
            || group["shots"]
                .as_array()
                .ok_or_else(invalid)?
                .iter()
                .any(|shot| !matches!(shot["shot_type"].as_str(), None | Some("" | "normal")))
        {
            return Err(conflict());
        }
    }
    db.execute(
        "UPDATE report_requests SET state='accepted',job=?,sessions=? WHERE owner=? AND id=?",
        (job, sessions.len(), owner, id),
    )?;
    Ok(())
}

pub(crate) fn completed(
    db: &Connection,
    owner: &str,
    job: &str,
    name: &str,
    total: usize,
) -> ApiResult<()> {
    if !db.table_exists(None, "report_requests")? {
        return Ok(());
    }
    if let Some((spec, sessions)) = db
        .query_row(
            "SELECT spec,sessions FROM report_requests WHERE owner=? AND job=?",
            (owner, job),
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?)),
        )
        .optional()?
    {
        let req: Request = serde_json::from_str(&spec)?;
        let outcome = Outcome::Report {
            job_id: job.parse()?,
            name: name.into(),
            sessions,
            shots: total as u32,
        };
        apply(
            db,
            owner,
            &Change::Answer {
                id: Uuid::new_v4(),
                chat_id: req.chat_id,
                turn_id: req.turn_id,
                outcome,
            },
        )?;
    }
    Ok(())
}
