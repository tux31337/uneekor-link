use super::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use link_protocol::{
    supported_actions, AppHello, FromAgent, DEV_DEVICE, MONITOR_VERSION, WINDOW_STATUS_VERSION,
};
use serde::de::DeserializeOwned;
use tokio::time::timeout;

const IO_TIMEOUT: Duration = Duration::from_secs(5);

async fn first<T: DeserializeOwned>(ws: &mut WebSocket) -> Option<T> {
    let Message::Text(data) = timeout(IO_TIMEOUT, ws.recv()).await.ok()??.ok()? else {
        return None;
    };
    serde_json::from_str(&data).ok()
}

async fn send(ws: &mut WebSocket, value: &impl serde::Serialize) -> anyhow::Result<()> {
    timeout(
        IO_TIMEOUT,
        ws.send(Message::Text(serde_json::to_string(value)?.into())),
    )
    .await??;
    Ok(())
}

pub(super) async fn app_events(
    State(app): State<App>,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    let slot = app
        .app_sockets
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::busy())?;
    Ok(ws
        .max_frame_size(4096)
        .max_message_size(4096)
        .on_upgrade(move |socket| async move {
            let _slot = slot;
            app_session(app, socket).await;
        }))
}

async fn app_session(app: App, mut socket: WebSocket) {
    let Some(AppHello::Subscribe {
        access_token,
        client_id,
    }) = first(&mut socket).await
    else {
        return;
    };
    let verify = || app.auth.verify(&access_token, client_id.as_deref());
    let Ok(owner) = verify().await else { return };
    let mut verified = Instant::now();
    // Subscribe first. A commit during the snapshot read will trigger another full snapshot.
    let key = owner.clone();
    let Ok(mut updates) = app
        .with_hub(move |hub| {
            Ok(hub
                .updates
                .entry(key)
                .or_insert_with(|| watch::channel(()).0)
                .subscribe())
        })
        .await
    else {
        return;
    };
    loop {
        if verified.elapsed() >= Duration::from_secs(30) {
            if verify().await.ok().as_ref() != Some(&owner) {
                return;
            }
            verified = Instant::now();
        }
        let Ok(snapshot) = app.snapshot(owner.clone()).await else {
            return;
        };
        if send(&mut socket, &snapshot).await.is_err() {
            return;
        }
        loop {
            tokio::select! {
                _ = tokio::time::sleep_until((verified + Duration::from_secs(30)).into()) => break,
                changed = updates.changed() => { if changed.is_err() { return; } break; }
                frame = socket.recv() => match frame {
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return,
                }
            }
        }
    }
}

pub(super) async fn agent(
    State(app): State<App>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    let token = auth::bearer(&headers)?;
    let mut launcher = None;
    let hash = match &*app.auth {
        auth::Auth::Development { agent, .. } if token == agent => None,
        auth::Auth::Development { .. } => return Err(auth::unauthorized()),
        auth::Auth::Account { .. } => {
            let hash = pairing::digest(token);
            let (_, owner) = app
                .with_hub(move |hub| Ok(hub.store.identify(&hash)?))
                .await?
                .ok_or_else(auth::unauthorized)?;
            if app.auth.first_pc() {
                let access = headers
                    .get("link-account-token")
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(auth::unauthorized)?;
                let login = auth::Login::from_headers(&headers, access)?;
                if login.owner(&app.auth).await? != owner {
                    return Err(auth::unauthorized());
                }
                launcher = Some((login, owner));
            }
            Some(hash)
        }
    };
    Ok(ws
        .max_frame_size(4096)
        .max_message_size(4096)
        .on_upgrade(move |socket| agent_session(app, socket, hash, launcher)))
}

async fn agent_session(
    app: App,
    mut socket: WebSocket,
    hash: Option<[u8; 32]>,
    launcher: Option<(auth::Login, String)>,
) {
    let Some(FromAgent::Hello { version, mode }) = first(&mut socket).await else {
        return;
    };
    let Some(actions) = supported_actions(version, mode) else {
        return;
    };
    if app.auth.shared_pc() && version != WINDOW_STATUS_VERSION {
        return;
    }
    if app.window_controls_only && actions.contains(&Action::GamedayStart) {
        return;
    }
    let id = Uuid::new_v4();
    let (outbound, mut inbox) = mpsc::channel(8);
    let (cancel, mut cancelled) = tokio::sync::oneshot::channel();
    let login = launcher.as_ref().map(|(login, _)| login.clone());
    let connected = app
        .with_hub(move |hub| {
            hub.maintain(now_ms())?;
            // Revocation may have raced with the WebSocket handshake.
            let (device, owner) = match hash {
                Some(hash) => hub.store.identify(&hash)?.ok_or_else(auth::unauthorized)?,
                None => (DEV_DEVICE.to_owned(), store::DEV_OWNER.to_owned()),
            };
            if hub.store.mode(&device)? != mode {
                return Err(ApiError::new(StatusCode::CONFLICT, "wrong_device_mode"));
            }
            if hub.sessions.contains_key(&device) {
                return Err(ApiError::new(StatusCode::CONFLICT, "already_connected"));
            }
            hub.store.seen(&device, now_ms())?;
            hub.device_changed(&device, &owner)?;
            hub.sessions.insert(
                device.clone(),
                Session {
                    owner,
                    version,
                    monitor: None,
                    window: None,
                    actions,
                    _cancel: cancel,
                    id,
                    outbound,
                    last_seen: Instant::now(),
                    launcher: login,
                    pending_start: None,
                },
            );
            Ok(device)
        })
        .await;
    let Ok(device) = connected else {
        return;
    };
    loop {
        tokio::select! {
            biased;
            _ = &mut cancelled => break,
            value = inbox.recv() => match value {
                Some(value) => { if send(&mut socket, &value).await.is_err() { break; } }
                None => break,
            },
            frame = socket.recv() => {
                let data = match frame {
                    Some(Ok(Message::Text(data))) => data,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => break,
                };
                let Ok(frame) = serde_json::from_str(&data) else { break };
                let mut controller = None;
                if app.auth.shared_pc() || launcher.is_some() {
                    if let FromAgent::Received { command_id } = &frame {
                        let Ok(phone) = first_pc::verify_start(&app, device.clone(), id, command_id.clone()).await else { break };
                        controller = Some(phone);
                    } else if let Some((login, owner)) = &launcher {
                        if matches!(frame, FromAgent::Heartbeat) && login.owner(&app.auth).await.as_ref().ok() != Some(owner) {
                            break;
                        }
                    }
                }
                let target = device.clone();
                let response = app.with_hub(move |hub| {
                    if let Some(phone) = controller {
                        let session = hub.sessions.get(&target).ok_or_else(auth::unauthorized)?;
                        phone.authorize(&hub.store, &target)?;
                        if !hub.store.owns(&session.owner, &target)? {
                            return Err(auth::unauthorized());
                        }
                    }
                    process(hub, &target, id, frame)
                }).await;
                let Ok(response) = response else { break };
                if let Some(response) = response {
                    tokio::select! {
                        biased;
                        _ = &mut cancelled => break,
                        result = send(&mut socket, &response) => if result.is_err() { break; }
                    }
                }
            }
        }
    }
    let _ = app
        .with_hub(move |hub| {
            if hub.sessions.get(&device).is_some_and(|s| s.id == id) {
                if let Some(old) = hub.sessions.remove(&device) {
                    hub.device_changed(&device, &old.owner)?;
                }
                hub.maintain(now_ms())?;
            }
            Ok(())
        })
        .await;
}

fn process(
    hub: &mut Hub,
    device: &str,
    session_id: Uuid,
    frame: FromAgent,
) -> ApiResult<Option<FromServer>> {
    if !hub.online(device) {
        return Err(ApiError::new(StatusCode::CONFLICT, "stale_session"));
    }
    let session = hub
        .sessions
        .get_mut(device)
        .filter(|s| s.id == session_id)
        .ok_or(ApiError::new(StatusCode::CONFLICT, "stale_session"))?;
    let owner = session.owner.clone();
    let now = now_ms();
    let response = match frame {
        FromAgent::Hello { .. } => {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "duplicate_hello"))
        }
        FromAgent::Heartbeat => Some(FromServer::HeartbeatAck),
        FromAgent::MonitorStatus(status) => {
            if !matches!(session.version, MONITOR_VERSION | WINDOW_STATUS_VERSION) {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
            }
            // Delayed observations must not renew a newer one or keep a stale login online.
            if fresh_sample(
                now,
                status.observed_at_ms,
                session.monitor.map(|m| m.observed_at_ms),
            ) {
                session.monitor = Some(status);
                hub.device_changed(device, &owner)?;
            }
            return Ok(None);
        }
        FromAgent::LauncherStatus(status) => {
            if session.version != WINDOW_STATUS_VERSION {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
            }
            if fresh_sample(
                now,
                status.observed_at_ms,
                session.window.map(|w| w.observed_at_ms),
            ) {
                session.window = Some(status);
                hub.device_changed(device, &owner)?;
            }
            return Ok(None);
        }
        FromAgent::Received { command_id } => {
            hub.store
                .grant(device, &command_id, now)?
                .map(|deadline| FromServer::Start {
                    command_id,
                    start_by_ms: deadline,
                    remaining_ms: (deadline - now) as u64,
                })
        }
        FromAgent::Started { command_id } => {
            hub.store.started(device, &command_id, now)?;
            None
        }
        FromAgent::Finished { command_id, result } => {
            hub.store.finish(device, &command_id, result, now)?;
            Some(FromServer::ResultAck { command_id })
        }
    };
    session.last_seen = Instant::now();
    hub.store.seen(device, now)?;
    hub.device_changed(device, &owner)?;
    Ok(response)
}

fn fresh_sample(now: i64, at: i64, previous: Option<i64>) -> bool {
    at > 0
        && (-5_000..MONITOR_TTL_MS).contains(&now.saturating_sub(at))
        && previous.is_none_or(|last| at > last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use link_protocol::{AgentResult, MonitorState, LAUNCHER_CONTROLS_VERSION};

    #[test]
    fn monitor_frames_only_carry_the_state_and_observation_time() {
        assert!(supported_actions(MONITOR_VERSION, AgentMode::Simulator).is_none());
        assert_eq!(
            supported_actions(MONITOR_VERSION, AgentMode::Launcher),
            supported_actions(LAUNCHER_CONTROLS_VERSION, AgentMode::Launcher)
        );
        let frame = serde_json::json!({
            "type": "monitor_status", "state": "connected", "observed_at_ms": 123
        });
        let message: FromAgent = serde_json::from_value(frame.clone()).unwrap();
        assert_eq!(serde_json::to_value(message).unwrap(), frame);
        for field in ["serial_number", "ip", "device_id", "owner"] {
            let mut unexpected = frame.clone();
            unexpected[field] = "private".into();
            assert!(serde_json::from_value::<FromAgent>(unexpected).is_err());
        }
        for result in [
            AgentResult::DeviceConnected { observed_at_ms: 1 },
            AgentResult::DeviceDisconnected { observed_at_ms: 1 },
        ] {
            assert!(result
                .resolve(AgentMode::Launcher, Action::GamedayStart)
                .is_none());
            assert!(result
                .resolve(AgentMode::Simulator, Action::DeviceStatus)
                .is_none());
        }
    }

    #[test]
    fn monitor_is_scoped_to_the_live_session_and_expires_without_a_command() {
        let (tx, mut updates) = watch::channel(());
        let (other_tx, other) = watch::channel(());
        let id = Uuid::new_v4();
        let session = Session {
            id,
            owner: store::DEV_OWNER.into(),
            version: MONITOR_VERSION,
            actions: supported_actions(MONITOR_VERSION, AgentMode::Launcher).unwrap(),
            monitor: None,
            window: None,
            last_seen: Instant::now(),
            launcher: None,
            pending_start: None,
            outbound: mpsc::channel(1).0,
            _cancel: tokio::sync::oneshot::channel().0,
        };
        let mut hub = Hub {
            store: store::Store::open(
                Connection::open_in_memory().unwrap(),
                Some(AgentMode::Launcher),
            )
            .unwrap(),
            sessions: HashMap::from([(DEV_DEVICE.into(), session)]),
            updates: HashMap::from([(store::DEV_OWNER.into(), tx), ("other".into(), other_tx)]),
            pairings: Default::default(),
            registrations: Default::default(),
            shared: Default::default(),
        };
        let now = now_ms();
        let sample = |observed_at_ms| {
            FromAgent::MonitorStatus(MonitorStatus {
                state: MonitorState::Connected,
                observed_at_ms,
            })
        };
        let seen = hub.sessions[DEV_DEVICE].last_seen;
        assert!(process(&mut hub, DEV_DEVICE, Uuid::new_v4(), sample(now)).is_err());
        for at in [0, now - MONITOR_TTL_MS, i64::MAX] {
            process(&mut hub, DEV_DEVICE, id, sample(at)).unwrap();
        }
        assert!(!updates.has_changed().unwrap());
        process(&mut hub, DEV_DEVICE, id, sample(now)).unwrap();
        assert!(updates.has_changed().unwrap());
        updates.borrow_and_update();
        for at in [now, now - 1] {
            process(&mut hub, DEV_DEVICE, id, sample(at)).unwrap();
        }
        assert_eq!(seen, hub.sessions[DEV_DEVICE].last_seen);
        let deadline = now + MONITOR_TTL_MS;
        assert!(hub.sessions[DEV_DEVICE]
            .current_monitor(deadline - 1)
            .is_some());
        assert!(hub.sessions[DEV_DEVICE].current_monitor(deadline).is_none());
        assert!(!updates.has_changed().unwrap());
        hub.maintain(deadline).unwrap();
        assert!(updates.has_changed().unwrap());
        assert!(!other.has_changed().unwrap());
        assert!(hub.sessions[DEV_DEVICE].monitor.is_none());
        hub.sessions.get_mut(DEV_DEVICE).unwrap().version = LAUNCHER_CONTROLS_VERSION;
        assert!(process(&mut hub, DEV_DEVICE, id, sample(now)).is_err());

        let window = |observed_at_ms| {
            FromAgent::LauncherStatus(LauncherStatus {
                state: link_protocol::LauncherState::Tray,
                observed_at_ms,
            })
        };
        hub.sessions.get_mut(DEV_DEVICE).unwrap().version = MONITOR_VERSION;
        assert!(process(&mut hub, DEV_DEVICE, id, window(now)).is_err());
        hub.sessions.get_mut(DEV_DEVICE).unwrap().version = WINDOW_STATUS_VERSION;
        updates.borrow_and_update();
        process(&mut hub, DEV_DEVICE, id, window(now)).unwrap();
        assert!(updates.has_changed().unwrap());
        updates.borrow_and_update();
        process(&mut hub, DEV_DEVICE, id, window(now - 1)).unwrap();
        assert!(!updates.has_changed().unwrap());
        process(&mut hub, DEV_DEVICE, id, sample(now + 1)).unwrap();
        assert_eq!(hub.sessions[DEV_DEVICE].last_seen, seen);
        hub.maintain(deadline).unwrap();
        assert!(hub.sessions[DEV_DEVICE].window.is_none());
        assert!(hub.sessions[DEV_DEVICE].monitor.is_some());
        assert!(!other.has_changed().unwrap());
    }

    #[test]
    fn window_status_is_read_only_and_does_not_enable_game_commands() {
        let actions = supported_actions(WINDOW_STATUS_VERSION, AgentMode::Launcher).unwrap();
        assert_eq!(
            actions,
            [
                Action::LauncherOpen,
                Action::LauncherMinimize,
                Action::LauncherMaximize,
                Action::LauncherStatus,
                Action::DeviceStatus
            ]
        );
        assert!(supported_actions(WINDOW_STATUS_VERSION, AgentMode::Simulator).is_none());
        for state in ["normal", "minimized", "maximized", "tray"] {
            let result: AgentResult = serde_json::from_value(serde_json::json!({
                "kind": format!("window_{state}"), "observed_at_ms": 12
            }))
            .unwrap();
            assert!(result
                .resolve(AgentMode::Launcher, Action::LauncherStatus)
                .is_some());
            assert!(result
                .resolve(AgentMode::Launcher, Action::LauncherOpen)
                .is_none());
        }
        assert!(serde_json::from_value::<FromAgent>(serde_json::json!({
            "type": "launcher_status", "state": "tray", "observed_at_ms": 12, "title": "private"
        }))
        .is_err());
    }
}
