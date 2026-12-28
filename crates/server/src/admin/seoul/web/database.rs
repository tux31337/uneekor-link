//! Development-only reset of the shared test data. Authentication and audit survive.
use super::*;
use crate::store::dev_reset::Preview;
use std::sync::MutexGuard;

const TTL: Duration = Duration::from_secs(60);
const CONFIRM: &str = "DEV 전체 삭제";

impl Web {
    pub(super) fn database_reset_enabled(&self, app: &App) -> bool {
        // A single-use trial must never regain its external allowance by losing its job.
        self.policy == Policy::Development
            && app.trial_owner.is_none()
            && (app.reports.is_none() || app.chat_accounts.is_some())
    }

    pub(super) fn can_reset_database(&self, app: &App, role: &str) -> bool {
        self.database_reset_enabled(app) && matches!(role, "admin" | "super")
    }
}

pub(super) struct Confirmation {
    id: Uuid,
    expires: Instant,
    data: Preview,
    sessions: HashSet<Uuid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Execute {
    confirmation_id: Uuid,
    confirm: String,
    code: Option<String>,
}

// Hold both writers until the DELETEs and the administrator's audit entry commit.
pub(super) struct Pending<'a> {
    app: &'a App,
    hub: MutexGuard<'a, Hub>,
    reset_at: MutexGuard<'a, Option<Instant>>,
}

impl Pending<'_> {
    pub(super) fn committed(mut self) {
        if let Some(relay) = self.app.report_relay() {
            relay.revoke();
        }
        self.hub.shared = Default::default();
        self.hub.sessions.clear();
        self.hub.updates.clear();
        *self.reset_at = Some(Instant::now());
    }
}

fn blocked(hub: &Hub, data: &Preview) -> Option<&'static str> {
    if hub.shared.transitions.in_progress() {
        Some("update")
    } else if hub.shared.trial_activity().has_tickets() {
        Some("registration")
    } else if hub.sessions.values().any(|s| {
        s.downloads
            .as_ref()
            .is_some_and(|p| p.calls.values().any(|tx| !tx.is_closed()))
    }) {
        Some("downloads")
    } else {
        data.blocked
    }
}

pub(super) fn run<'a>(
    app: &'a App,
    op: &mut Operation<'_>,
    actor: &Actor,
    session: String,
    execute: bool,
    input: Value,
) -> Result<(Response, Option<Pending<'a>>)> {
    let reject = |status: StatusCode| Ok((status.into_response(), None));
    if !op.web.can_reset_database(app, &actor.role) {
        return reject(DENIED);
    }
    let mut pending = op
        .web
        .resets
        .lock()
        .map_err(|_| anyhow::anyhow!("reset unavailable"))?;
    pending.retain(|_, c| c.expires > Instant::now());
    let confirmation = if execute {
        let Ok(change) = serde_json::from_value::<Execute>(input) else {
            return reject(BAD);
        };
        if change.confirm != CONFIRM {
            return reject(BAD);
        }
        op.event.request_id = change.confirmation_id;
        if !pending
            .get(&session)
            .is_some_and(|c| c.id == change.confirmation_id)
        {
            return reject(CONFLICT);
        }
        match (op.web.policy.password_only(&actor.role), change.code) {
            (true, None) => {}
            (false, Some(code)) => {
                if let Some(error) = op.reauthenticate(&actor.id, &code)? {
                    return Ok((error, None));
                }
            }
            _ => return reject(BAD),
        }
        pending.remove(&session)
    } else {
        if input != json!({}) {
            return reject(BAD);
        }
        pending.remove(&session);
        None
    };
    let hub = app
        .hub
        .lock()
        .map_err(|_| anyhow::anyhow!("hub unavailable"))?;
    if actor.until_ms <= now_ms() {
        return reject(INVALID);
    }
    let db = op.db;
    let primary = &op.web.primary;
    db.execute(
        "ATTACH DATABASE ? AS link",
        [primary.to_str().context("invalid DB path")?],
    )?;
    let data = Preview::read(db)?;
    let blocker = blocked(&hub, &data);
    let sessions: HashSet<_> = hub.sessions.values().map(|s| s.id).collect();
    let Some(expected) = confirmation else {
        let id = op.event.request_id;
        let response = json!({
            "counts": data.counts, "sessions": sessions.len(), "blocked": blocker,
            "confirmation_id": blocker.is_none().then_some(id),
            "confirm": CONFIRM, "expires_in": TTL.as_secs()
        });
        if blocker.is_none() {
            pending.insert(
                session,
                Confirmation {
                    id,
                    expires: Instant::now() + TTL,
                    data,
                    sessions,
                },
            );
        }
        return Ok((Json(response).into_response(), None));
    };
    if blocker.is_some()
        || expected.data != data
        || expected.sessions != sessions
        || expected.expires <= Instant::now()
    {
        return reject(CONFLICT);
    }
    let reset_at = app
        .log
        .0
        .as_ref()
        .context("missing diagnostics")?
        .reset_at
        .lock()
        .map_err(|_| anyhow::anyhow!("diagnostics unavailable"))?;
    let diagnostics = primary.with_added_extension("seoul-diagnostics");
    db.execute(
        "ATTACH DATABASE ? AS diagnostics",
        [diagnostics.to_str().context("invalid diagnostics path")?],
    )?;
    data.clear(db)?;
    db.execute_batch("DELETE FROM diagnostics.connections; DELETE FROM diagnostics.events;")?;
    db.execute(
        "INSERT INTO diagnostics.events(at_ms,stage) VALUES(?, 'collection_started')",
        [now_ms()],
    )?;
    pending.clear();
    op.event.reason = Some("test_cleanup".into());
    Ok((
        StatusCode::NO_CONTENT.into_response(),
        Some(Pending { app, hub, reset_at }),
    ))
}
