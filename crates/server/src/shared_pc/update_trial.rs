//! Reserve before stopping the Agent. Only the post-stop admission fence survives a restart.
use super::*;

use link_protocol::updates::{Managed, Operation, Permit, Request, Ticket, CONFIRM_MS, LEASE_MS};
const LEASE: Duration = Duration::from_millis(LEASE_MS);

struct Reservation {
    ticket: Ticket,
    expires: Instant,
    reconnected: bool,
}

#[derive(Default)]
pub struct Reservations(HashMap<String, Reservation>);

impl Reservations {
    pub fn restore(store: &store::Store) -> anyhow::Result<Self> {
        // Time spent reading SQLite is part of the remaining confirmation window.
        Self::restore_at(store, Instant::now(), now_ms())
    }

    fn restore_at(store: &store::Store, start: Instant, now: i64) -> anyhow::Result<Self> {
        let mut entries = Self::default();
        for (device, session_id, attempt_id, until) in store.update_fences(now)? {
            // Restoring must never grant a second permission to replace the executable.
            entries.0.insert(
                device,
                Reservation {
                    ticket: Ticket {
                        session_id,
                        attempt_id,
                    },
                    expires: start + Duration::from_millis((until - now).min(CONFIRM_MS) as u64),
                    reconnected: true,
                },
            );
        }
        Ok(entries)
    }

    pub fn expire(&mut self, now: Instant) {
        self.0.retain(|_, entry| entry.expires > now);
    }

    pub fn in_progress(&self) -> bool {
        let now = Instant::now();
        self.0.values().any(|entry| entry.expires > now)
    }

    pub fn allow_command(&self, device: &str) -> ApiResult<()> {
        if self
            .0
            .get(device)
            .is_some_and(|r| r.expires > Instant::now())
        {
            return Err(ApiError::new(StatusCode::CONFLICT, "update_in_progress"));
        }
        Ok(())
    }

    pub fn connected(&mut self, device: &str) {
        // Even a short-lived reconnect invalidates permission to stop or replace A.
        // Keep admission closed until the updater checks the new Agent or the lease expires.
        if let Some(entry) = self.0.get_mut(device) {
            entry.reconnected = true;
        }
    }
}

fn changed() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "transition_changed")
}

// Called under the same Hub lock as submit and grant. No HTTP or socket I/O inside.
fn transition(hub: &mut Hub, hash: Hash, request: Request) -> ApiResult<Ticket> {
    let Request {
        device_id,
        operation,
        ticket,
    } = request;
    let (device, _) = hub
        .store
        .identify(&hash)?
        .filter(|(id, _)| *id == device_id)
        .ok_or_else(auth::unauthorized)?;
    hub.maintain(now_ms())?;
    let session = hub.sessions.get(&device).map(|s| s.id);
    if let Some(ticket) = ticket {
        let entry = hub
            .shared
            .transitions
            .0
            .get(&device)
            .filter(|r| r.ticket == ticket && r.expires > Instant::now())
            .ok_or_else(changed)?;
        match operation {
            Operation::Release => {
                hub.store.clear_fence(&device, ticket.attempt_id)?;
                hub.shared.transitions.0.remove(&device);
                return Ok(ticket);
            }
            Operation::Check if !entry.reconnected && session == Some(ticket.session_id) => {}
            Operation::Stopped if !entry.reconnected && session.is_none() => {}
            _ => return Err(changed()),
        }
    } else if !matches!(operation, Operation::Reserve) {
        return Err(changed());
    }

    if hub.shared.active(&hash).is_some() {
        return Err(conflict());
    }
    if hub.store.blocks_agent_update(&device)? {
        return Err(ApiError::new(StatusCode::CONFLICT, "command_in_progress"));
    }
    if let Some(ticket) = ticket {
        if matches!(operation, Operation::Stopped) {
            // Commit before replying. B may connect before the updater confirms its health.
            let expires = Instant::now() + Duration::from_millis(CONFIRM_MS as u64);
            hub.store.save_fence(
                &device,
                ticket.session_id,
                ticket.attempt_id,
                now_ms() + CONFIRM_MS,
            )?;
            let entry = hub.shared.transitions.0.get_mut(&device).unwrap();
            entry.expires = expires;
            entry.reconnected = true;
        }
        return Ok(ticket);
    }
    hub.shared.transitions.allow_command(&device)?;
    let ticket = Ticket {
        session_id: session.ok_or_else(changed)?,
        attempt_id: Uuid::new_v4(),
    };
    hub.shared.transitions.0.insert(
        device,
        Reservation {
            ticket,
            expires: Instant::now() + LEASE,
            reconnected: false,
        },
    );
    Ok(ticket)
}

#[cfg(debug_assertions)]
async fn handle(
    State(app): State<App>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> ApiResult<Json<Permit>> {
    let hash = digest(auth::bearer(&headers)?);
    let ticket = app
        .with_hub(move |hub| transition(hub, hash, request))
        .await?;
    Ok(Json(Permit {
        ticket,
        ttl_ms: LEASE_MS,
    }))
}

#[cfg(debug_assertions)]
pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new().route(
        "/v1/pc/update-trial",
        limits.route(Group::Read, post(handle)),
    )
}

pub(crate) async fn managed(
    State(app): State<App>,
    axum::Extension(catalog): axum::Extension<Arc<deployments::Catalog>>,
    headers: HeaderMap,
    Json(m): Json<Managed>,
) -> ApiResult<Json<Permit>> {
    let hash = digest(auth::bearer(&headers)?);
    let ticket = app
        .with_hub(move |hub| {
            // A stop invalidates new swaps, but must not prevent completion of an earlier recovery.
            if !matches!(m.request.operation, Operation::Release) {
                if !hub
                    .store
                    .identify(&hash)?
                    .is_some_and(|(id, _)| id == m.request.device_id)
                {
                    return Err(auth::unauthorized());
                }
                let p = hub.store.policy(&m.request.device_id)?;
                if p.revision != m.revision || p.release.as_ref() != Some(&m.release) {
                    return Err(changed());
                }
                catalog.current(&hub.store, &m.release)?;
            }
            transition(hub, hash, m.request)
        })
        .await?;
    Ok(Json(Permit {
        ticket,
        ttl_ms: LEASE_MS,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use link_protocol::{supported_actions, AgentResult, CommandState};
    use Operation::*;

    fn pc() -> anyhow::Result<(Hub, String)> {
        let mut store = store::Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.claim_pc(
            &digest("pc"),
            "PC",
            "A",
            "A***",
            store::Phone::test(&digest("phone")),
            true
        )?);
        let device = store.identify(&digest("pc"))?.unwrap().0;
        let session = Session {
            management: Default::default(),
            downloads: None,
            id: Uuid::new_v4(),
            owner: "A".into(),
            version: SOFTWARE_VERSION,
            actions: supported_actions(SOFTWARE_VERSION, AgentMode::Launcher).unwrap(),
            monitor: None,
            window: None,
            last_seen: Instant::now(),
            launcher: None,
            pending_start: None,
            #[cfg(debug_assertions)]
            game_trial: None,
            software: Default::default(),
            outbound: mpsc::channel(1).0,
            policy_changes: None,
            _cancel: tokio::sync::oneshot::channel().0,
        };
        Ok((
            Hub {
                store,
                sessions: HashMap::from([(device.clone(), session)]),
                updates: Default::default(),
                pairings: Default::default(),
                registrations: Default::default(),
                shared: Default::default(),
            },
            device,
        ))
    }

    fn request(device: &str, operation: Operation, ticket: Option<Ticket>) -> Request {
        Request {
            device_id: device.into(),
            operation,
            ticket,
        }
    }

    #[test]
    fn reservation_requires_current_pc_session_and_exact_attempt() -> anyhow::Result<()> {
        let (mut hub, device) = pc()?;
        let key = digest("pc");
        let reserve = || request(&device, Reserve, None);
        assert!(transition(&mut hub, digest("phone"), reserve()).is_err());
        assert!(transition(&mut hub, key, request("other", Reserve, None)).is_err());
        let first = transition(&mut hub, key, reserve()).unwrap();
        assert!(transition(&mut hub, key, reserve()).is_err());
        assert!(transition(&mut hub, key, request(&device, Stopped, Some(first))).is_err());
        assert!(hub.shared.transitions.allow_command("other").is_ok());
        let deadline = hub.shared.transitions.0[&device].expires;
        hub.shared
            .transitions
            .expire(deadline - Duration::from_millis(1));
        assert!(hub.shared.transitions.allow_command(&device).is_err());
        hub.shared.transitions.expire(deadline);
        assert!(hub.shared.transitions.allow_command(&device).is_ok());
        assert!(transition(&mut hub, key, request(&device, Check, Some(first))).is_err());
        let second = transition(&mut hub, key, reserve()).unwrap();
        assert_ne!(first.attempt_id, second.attempt_id);
        for stale in [
            first,
            Ticket {
                session_id: Uuid::new_v4(),
                ..second
            },
        ] {
            assert!(transition(&mut hub, key, request(&device, Release, Some(stale))).is_err());
        }
        let apply = |hub: &mut Hub, op| transition(hub, key, request(&device, op, Some(second)));
        assert!(apply(&mut hub, Check).is_ok());
        hub.sessions.remove(&device);
        assert!(apply(&mut hub, Check).is_err());
        assert!(apply(&mut hub, Stopped).is_ok());
        hub.shared.transitions.connected(&device);
        assert!(apply(&mut hub, Stopped).is_err());
        assert!(hub.shared.transitions.allow_command(&device).is_err());
        assert!(apply(&mut hub, Release).is_ok());
        assert!(hub.shared.transitions.allow_command(&device).is_ok());
        assert!(transition(&mut hub, key, reserve()).is_err());
        Ok(())
    }

    #[test]
    fn restart_keeps_only_the_bounded_post_stop_fence() -> anyhow::Result<()> {
        let (mut hub, device) = pc()?;
        let key = digest("pc");
        let ticket = transition(&mut hub, key, request(&device, Reserve, None)).unwrap();
        hub.sessions.remove(&device);
        transition(&mut hub, key, request(&device, Stopped, Some(ticket))).unwrap();
        hub.shared.transitions = Reservations::restore(&hub.store)?;
        assert!(hub.shared.transitions.allow_command(&device).is_err());
        assert!(transition(&mut hub, key, request(&device, Stopped, Some(ticket))).is_err());
        transition(&mut hub, key, request(&device, Release, Some(ticket))).unwrap();
        assert!(Reservations::restore(&hub.store)?
            .allow_command(&device)
            .is_ok());
        Ok(())
    }

    #[test]
    fn restarts_do_not_extend_abandoned_confirmations() -> anyhow::Result<()> {
        let (mut hub, device) = pc()?;
        let key = digest("pc");
        let ticket = transition(&mut hub, key, request(&device, Reserve, None)).unwrap();
        let mut session = hub.sessions.remove(&device).unwrap();
        transition(&mut hub, key, request(&device, Stopped, Some(ticket))).unwrap();
        let (_, _, _, until) = hub.store.update_fences(0)?.pop().unwrap();
        let deadline = hub.shared.transitions.0[&device].expires;
        for remaining in [CONFIRM_MS, LEASE_MS as i64, 1] {
            let boot = deadline - Duration::from_millis(remaining as u64);
            let mut restored = Reservations::restore_at(&hub.store, boot, until - remaining)?;
            restored.connected(&device);
            assert_eq!(restored.0[&device].expires, deadline);
            restored.expire(deadline - Duration::from_millis(1));
            assert_eq!(
                restored.allow_command(&device).unwrap_err().code,
                "update_in_progress"
            );
            restored.expire(deadline);
            assert!(restored.allow_command(&device).is_ok());
        }

        hub.shared.transitions = Reservations::restore_at(&hub.store, deadline, until)?;
        assert!(hub.shared.transitions.allow_command(&device).is_ok());
        assert!(hub.store.update_fences(0)?.is_empty());
        // The abandoned updater can still send its release after a later replacement.
        session.id = Uuid::new_v4();
        hub.sessions.insert(device.clone(), session);
        let next = transition(&mut hub, key, request(&device, Reserve, None)).unwrap();
        hub.sessions.remove(&device);
        transition(&mut hub, key, request(&device, Stopped, Some(next))).unwrap();
        hub.shared.transitions = Reservations::restore(&hub.store)?;
        assert_eq!(
            transition(&mut hub, key, request(&device, Release, Some(ticket)))
                .unwrap_err()
                .code,
            "transition_changed"
        );
        assert!(Reservations::restore(&hub.store)?
            .allow_command(&device)
            .is_err());
        Ok(())
    }

    #[test]
    fn granted_unknown_blocks_until_the_original_result_arrives() -> anyhow::Result<()> {
        let (mut hub, device) = pc()?;
        let now = now_ms();
        let (cmd, _) = hub
            .store
            .accept("A", &device, Uuid::new_v4(), Action::LauncherOpen, now)?
            .unwrap();
        let reserve =
            |hub: &mut Hub| transition(hub, digest("pc"), request(&device, Reserve, None));
        assert_eq!(reserve(&mut hub).unwrap_err().code, "command_in_progress");
        hub.store.grant(&device, &cmd.id, now)?;
        assert_eq!(reserve(&mut hub).unwrap_err().code, "command_in_progress");
        hub.store.started(&device, &cmd.id, now)?;
        assert_eq!(reserve(&mut hub).unwrap_err().code, "command_in_progress");
        hub.store
            .recover(now + link_protocol::OBSERVATION_TIMEOUT_MS, |_| true)?;
        assert_eq!(
            hub.store.command("A", &cmd.id)?.unwrap().state,
            CommandState::Unknown
        );
        assert_eq!(reserve(&mut hub).unwrap_err().code, "command_in_progress");
        hub.store.finish(
            &device,
            &cmd.id,
            AgentResult::WindowVisible {
                observed_at_ms: now,
            },
            now + 100_000,
        )?;
        assert!(reserve(&mut hub).is_ok());
        Ok(())
    }
}
