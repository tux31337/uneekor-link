use crate::{limits, ApiError, ApiResult, App, Group};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use link_protocol::chats::{Change, Outcome, Page, Sync, PAGE_SIZE};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Serialize};
use std::sync::Arc;
use uuid::Uuid;

pub(super) mod requests;

pub(super) fn init(db: &Connection) -> anyhow::Result<()> {
    db.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS chat_events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL, id TEXT NOT NULL,
            chat TEXT NOT NULL, turn TEXT, kind TEXT NOT NULL, body TEXT NOT NULL,
            UNIQUE(owner,id));
        CREATE INDEX IF NOT EXISTS chat_seq ON chat_events(owner,seq);
        CREATE INDEX IF NOT EXISTS chat_turns ON chat_events(owner,chat,kind,turn);
        CREATE TABLE IF NOT EXISTS report_phones (
            owner TEXT NOT NULL, client TEXT NOT NULL, id TEXT NOT NULL UNIQUE,
            receiving INTEGER NOT NULL, PRIMARY KEY(owner,client));
        CREATE TABLE IF NOT EXISTS report_requests (
            owner TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL, target TEXT NOT NULL,
            chat TEXT NOT NULL, turn TEXT NOT NULL, spec TEXT NOT NULL, expires INTEGER NOT NULL,
            state TEXT NOT NULL, job TEXT UNIQUE, sessions INTEGER,
            PRIMARY KEY(owner,id), UNIQUE(owner,chat,turn));
    ",
    )?;
    Ok(())
}

pub fn routes(limits: &Arc<limits::Limits>, requests: bool) -> Router<App> {
    let router = Router::new().route("/v1/chats/sync", limits.route(Group::Chat, post(sync)));
    let router = if requests {
        router.merge(requests::routes(limits))
    } else {
        router
    };
    router.layer(DefaultBodyLimit::max(256 * 1024))
}

fn reply(data: impl Serialize) -> Response {
    ([("cache-control", "no-store")], Json(data)).into_response()
}
fn invalid() -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_chat_request")
}
fn conflict() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "chat_conflict")
}
fn parse<T: DeserializeOwned>(bytes: &Bytes) -> ApiResult<T> {
    serde_json::from_slice(bytes).map_err(|_| invalid())
}

fn display(text: &str, limit: usize) -> bool {
    let lower = text.to_ascii_lowercase();
    !text.trim().is_empty()
        && text.len() <= limit
        && ![
            "bearer ",
            "://",
            "access_token",
            "access-token",
            "url_key",
            "power-u-report?",
            "api-key",
            "client-id:",
        ]
        .iter()
        .any(|word| lower.contains(word))
}

fn validate(db: &Connection, owner: &str, value: &Outcome) -> ApiResult<bool> {
    let key_ok = |key: &str| {
        key.len() <= 128
            && ["pc.", "agent.", "common.", "relay."]
                .iter()
                .any(|p| key.starts_with(p))
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    Ok(match value {
        Outcome::Average { text } => display(text, 6144),
        Outcome::Said { key, params } => {
            key_ok(key)
                && params.iter().all(|(key, text)| {
                    matches!(
                        key.as_str(),
                        "name" | "product" | "reason" | "day" | "count" | "time" | "duration"
                    ) && display(text, 512)
                })
        }
        Outcome::Command { key, .. } => key_ok(key),
        Outcome::Report {
            job_id,
            name,
            sessions,
            shots,
        } => {
            if !display(name, 256)
                || !(1..=100).contains(sessions)
                || !(1..=2000).contains(shots)
                || !db.table_exists(None, "report_jobs")?
            {
                return Ok(false);
            }
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM report_jobs WHERE owner=? AND id=? AND status='done'
                 AND json_extract(progress,'$.total')=? AND json_extract(progress,'$.name')=?)",
                params![owner, job_id.to_string(), shots, name],
                |r| r.get(0),
            )?
        }
    })
}

fn has_turn(db: &Connection, owner: &str, chat: Uuid, turn: Uuid) -> ApiResult<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_events WHERE owner=? AND chat=? AND kind='add' AND turn=?)",
        (owner, chat.to_string(), turn.to_string()),
        |r| r.get(0),
    )?)
}

// Keep a tombstone indefinitely during the trial. Older phones cannot put deleted text back.
fn apply(db: &Connection, owner: &str, change: &Change) -> ApiResult<Option<Uuid>> {
    let (id, chat, turn, kind) = match change {
        Change::Add {
            id,
            chat_id,
            turn_id,
            ..
        } => (*id, *chat_id, Some(*turn_id), "add"),
        Change::Answer {
            id,
            chat_id,
            turn_id,
            ..
        } => (*id, *chat_id, Some(*turn_id), "answer"),
        Change::Delete { id, chat_id } => (*id, *chat_id, None, "delete"),
    };
    if id.is_nil() || chat.is_nil() || turn.is_some_and(|t| t.is_nil()) {
        return Err(invalid());
    }
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_events WHERE owner=? AND chat=? AND kind='delete')",
        (owner, chat.to_string()),
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(Some(chat));
    }
    let body = serde_json::to_string(change)?;
    if let Some(old) = db
        .query_row(
            "SELECT body FROM chat_events WHERE owner=? AND id=?",
            (owner, id.to_string()),
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        return if body == old {
            Ok(None)
        } else {
            Err(conflict())
        };
    }
    match change {
        Change::Add {
            turn_id, text, at, ..
        } => {
            if !display(text, 4096) || !(1..=253402300799999).contains(at) {
                return Err(invalid());
            }
            if has_turn(db, owner, chat, *turn_id)? {
                return Err(conflict());
            }
        }
        Change::Answer {
            turn_id, outcome, ..
        } => {
            if !has_turn(db, owner, chat, *turn_id)? {
                return Err(conflict());
            }
            if !validate(db, owner, outcome)? {
                return Err(invalid());
            }
        }
        Change::Delete { .. } => {
            db.execute(
                "DELETE FROM chat_events WHERE owner=? AND chat=?",
                (owner, chat.to_string()),
            )?;
            db.execute(
                "UPDATE report_requests SET state='cancelled'
                 WHERE owner=? AND chat=? AND state='pending'",
                (owner, chat.to_string()),
            )?;
        }
    }
    db.execute(
        "INSERT INTO chat_events(owner,id,chat,turn,kind,body) VALUES(?,?,?,?,?,?)",
        params![
            owner,
            id.to_string(),
            chat.to_string(),
            turn.map(|t| t.to_string()),
            kind,
            body
        ],
    )?;
    Ok((kind == "delete").then_some(chat))
}

fn exchange(db: &Connection, owner: &str, input: Sync) -> ApiResult<Page> {
    if input.cursor < 0 || input.changes.len() > PAGE_SIZE {
        return Err(invalid());
    }
    let tx = db.unchecked_transaction()?;
    let head: i64 = tx.query_row(
        "SELECT coalesce(max(seq),0) FROM chat_events WHERE owner=?",
        [owner],
        |r| r.get(0),
    )?;
    let reset = input.cursor > head;
    let mut cursor = if reset { 0 } else { input.cursor };
    let mut deleted = vec![];
    for change in &input.changes {
        if let Some(id) = apply(&tx, owner, change)? {
            deleted.push(id);
        }
    }
    let mut changes = Vec::new();
    let mut more = false;
    {
        let mut stmt = tx.prepare(
            "SELECT seq,body FROM chat_events WHERE owner=? AND seq>? ORDER BY seq LIMIT ?",
        )?;
        let mut rows = stmt.query((owner, cursor, PAGE_SIZE + 1))?;
        while let Some(row) = rows.next()? {
            if changes.len() == PAGE_SIZE {
                more = true;
                break;
            }
            cursor = row.get(0)?;
            changes.push(serde_json::from_str(&row.get::<_, String>(1)?)?);
        }
    }
    tx.commit()?;
    Ok(Page {
        cursor,
        changes,
        more,
        deleted,
        reset,
    })
}

async fn sync(State(app): State<App>, headers: HeaderMap, body: Bytes) -> ApiResult<Response> {
    let (owner, _) = app.assistant_login(&headers).await?;
    let input = parse(&body)?;
    app.with_hub(move |h| Ok(reply(exchange(&h.store.0, &owner, input)?)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add(chat_id: Uuid) -> Change {
        Change::Add {
            id: Uuid::new_v4(),
            chat_id,
            turn_id: Uuid::new_v4(),
            at: 1,
            text: "text".into(),
        }
    }

    #[test]
    fn invalid_requests_and_corrupt_stored_events_have_distinct_errors() {
        let error = parse::<Sync>(&Bytes::from_static(b"{")).unwrap_err();
        assert_eq!(error.status, StatusCode::BAD_REQUEST);
        assert_eq!(error.code, "invalid_chat_request");

        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        let sync = |changes| exchange(&db, "A", Sync { cursor: 0, changes });
        sync(vec![add(Uuid::new_v4())]).unwrap();
        db.execute("UPDATE chat_events SET body = 'broken'", [])
            .unwrap();
        let error = sync(vec![add(Uuid::new_v4())]).unwrap_err();
        assert_eq!(error.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(error.code, "internal_error");
        let count: i64 = db
            .query_row("SELECT count(*) FROM chat_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn sync_pages_roll_back_invalid_batches_and_retain_only_the_delete_marker() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        let id = Uuid::new_v4();
        let sync = |cursor, changes| exchange(&db, "A", Sync { cursor, changes });
        let bad = Change::Answer {
            id: Uuid::new_v4(),
            chat_id: id,
            turn_id: Uuid::new_v4(),
            outcome: Outcome::Average {
                text: "150 m".into(),
            },
        };
        assert!(sync(0, vec![add(id), bad]).is_err());
        assert_eq!(sync(0, vec![]).unwrap().cursor, 0);
        assert!(sync(0, (0..=PAGE_SIZE).map(|_| add(id)).collect()).is_err());
        let first = sync(0, (0..PAGE_SIZE).map(|_| add(id)).collect()).unwrap();
        assert!(!first.more);
        assert_eq!(first.changes.len(), PAGE_SIZE);
        let again = sync(0, vec![add(id)]).unwrap();
        assert!(again.more);
        assert_eq!(again.cursor, first.cursor);
        let last = sync(first.cursor, vec![]).unwrap();
        assert_eq!(last.changes.len(), 1);
        assert!(!last.more);
        let removed = sync(
            last.cursor,
            vec![Change::Delete {
                id: Uuid::new_v4(),
                chat_id: id,
            }],
        )
        .unwrap();
        let late = sync(removed.cursor, vec![add(id)]).unwrap();
        assert!(late.changes.is_empty());
        assert_eq!(late.deleted, [id]);
        assert!(matches!(
            sync(0, vec![]).unwrap().changes.as_slice(),
            [Change::Delete { .. }]
        ));
        assert_eq!(
            exchange(
                &db,
                "B",
                Sync {
                    cursor: 0,
                    changes: vec![add(id)]
                }
            )
            .unwrap()
            .changes
            .len(),
            1
        );
    }
}
