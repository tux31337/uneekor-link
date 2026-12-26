use super::*;
use axum::extract::{
    ws::{Message, WebSocket, WebSocketUpgrade},
    RawQuery,
};
use link_protocol::{supported_actions, AppHello, FromAgent, DEV_DEVICE, MONITOR_VERSION};
use serde::de::DeserializeOwned;
use shared_pc::management::Support as ManagementSupport;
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
    RawQuery(query): RawQuery,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    // Old servers ignore this query and still accept the original subscribe frame.
    let version = match query.as_deref() {
        Some("version=8") => GAME_STOP_VERSION,
        Some("version=7") => GAME_START_VERSION,
        Some("version=6") => SOFTWARE_VERSION,
        Some("version=5") => LAUNCHER_EXIT_VERSION,
        _ => WINDOW_STATUS_VERSION,
    };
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
            app_session(app, socket, version).await;
        }))
}

async fn app_session(app: App, mut socket: WebSocket, version: u8) {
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
    let mut subscription = app.log.subscribe(&owner, version);
    loop {
        if verified.elapsed() >= Duration::from_secs(30) {
            if verify().await.ok().as_ref() != Some(&owner) {
                return;
            }
            verified = Instant::now();
        }
        let Ok(snapshot) = app
            .snapshot(owner.clone(), version, client_id.clone())
            .await
        else {
            return;
        };
        let sent = send(&mut socket, &snapshot).await.is_ok();
        if let Some(sub) = &mut subscription {
            sub.sent(&snapshot, sent);
        }
        if !sent {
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

fn policy_notifications(headers: &HeaderMap) -> bool {
    headers
        .get(link_protocol::updates::NOTIFICATIONS_HEADER)
        .is_some_and(|v| v == "1")
}

pub(super) async fn agent(
    State(app): State<App>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    let token = auth::bearer(&headers)?;
    let mut launcher = None;
    let registration = match &*app.auth {
        auth::Auth::Development { agent, .. } if token == agent => None,
        auth::Auth::Development { .. } => return Err(auth::unauthorized()),
        auth::Auth::Account { .. } => {
            let hash = pairing::digest(token);
            let expected = headers.get("link-device-id").cloned();
            let (device, owner) = app
                .with_hub(move |hub| {
                    let (device, owner) =
                        hub.store.identify(&hash)?.ok_or_else(auth::unauthorized)?;
                    if hub.store.shared() {
                        let valid = match expected {
                            Some(id) => id == device.as_str(),
                            None => !hub.store.was_unlinked(&hash)?,
                        };
                        if !valid {
                            return Err(auth::unauthorized());
                        }
                    }
                    Ok((device, owner))
                })
                .await?;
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
            Some((hash, device))
        }
    };
    let extended = app.auth.shared_pc() && !app.window_controls_only;
    let notify = app.deployments_enabled && app.auth.shared_pc() && policy_notifications(&headers);
    // Existing Agents look for an exact "5" and would silently drop back to v4.
    // The extra capability header keeps v6 support on a pre-v7 server.
    let wants_games = app_version(&headers) == GAME_START_VERSION
        || (app_version(&headers) == SOFTWARE_VERSION
            && headers.get("link-game-start").is_some_and(|v| v == "7"));
    let wants_stop = app_version(&headers) == GAME_STOP_VERSION
        || (wants_games && headers.get(GAME_STOP_HEADER).is_some_and(|v| v == "8"));
    let negotiated = if app.game_start && extended && wants_stop {
        GAME_STOP_VERSION
    } else if app.game_start && wants_games {
        GAME_START_VERSION
    } else if app_version(&headers) >= SOFTWARE_VERSION {
        SOFTWARE_VERSION
    } else {
        LAUNCHER_EXIT_VERSION
    };
    #[cfg(debug_assertions)]
    let install = shared_pc::game_trial::enabled(&app.auth)
        && std::env::var("LINK_TEST_LAUNCHER_INSTALL").as_deref() == Ok("1");
    #[cfg(not(debug_assertions))]
    let install = false;
    let management = if extended {
        ManagementSupport::for_agent(&headers, negotiated)
    } else {
        ManagementSupport::Legacy
    };
    let downloads = (extended
        && headers
            .get(link_protocol::game_download::CAPABILITY)
            .is_some_and(|v| v == link_protocol::game_download::VERSION))
    .then(|| {
        let mut pending = shared_pc::game_download::Pending::new(
            install
                && headers
                    .get(link_protocol::game_download::INSTALL_CAPABILITY)
                    .is_some_and(|v| v == "1"),
            !install
                && app.game_download_enabled()
                && std::env::var("LINK_REFINE_UPDATE").as_deref() == Ok("1")
                && headers
                    .get(link_protocol::game_download::REFINE_CAPABILITY)
                    .is_some_and(|v| v == "1"),
            !install
                && app.game_download_enabled()
                && std::env::var("LINK_VIEW_SETUP").as_deref() == Ok("1")
                && headers
                    .get(link_protocol::game_download::VIEW_CAPABILITY)
                    .is_some_and(|v| v == "1"),
            !install
                && app.game_download_enabled()
                && std::env::var("LINK_GAMEDAY_SETUP").as_deref() == Ok("1")
                && headers
                    .get(link_protocol::game_download::GAMEDAY_SETUP_CAPABILITY)
                    .is_some_and(|v| v == "1"),
        );
        pending.refine_setup = !install
            && app.game_download_enabled()
            && std::env::var("LINK_REFINE_SETUP").as_deref() == Ok("1")
            && headers
                .get(link_protocol::game_download::REFINE_SETUP_CAPABILITY)
                .is_some_and(|v| v == "1");
        pending.products = !install
            && app.game_download_enabled()
            && headers
                .get(link_protocol::game_download::PRODUCT_CAPABILITY)
                .is_some_and(|v| v == "1");
        #[cfg(debug_assertions)]
        if pending.products
            && shared_pc::game_trial::enabled(&app.auth)
            && std::env::var("LINK_TEST_PRODUCT_INSTALL").as_deref() == Ok("1")
            && headers
                .get(link_protocol::game_download::TRIAL_CAPABILITY)
                .is_some_and(|v| v == "1")
        {
            pending.trial = true;
            pending.refine = false;
            pending.view = false;
            pending.gameday = false;
            pending.refine_setup = false;
        }
        pending
    });
    #[cfg(debug_assertions)]
    let trial = extended
        && shared_pc::game_trial::enabled(&app.auth)
        && headers
            .get(link_protocol::game_trial::CAPABILITY)
            .is_some_and(|v| v == link_protocol::game_trial::VERSION);
    let mut response = ws
        .max_frame_size(4096)
        .max_message_size(4096)
        .on_upgrade(move |socket| {
            agent_session(
                app,
                socket,
                registration,
                launcher,
                negotiated,
                notify,
                management,
                downloads,
                #[cfg(debug_assertions)]
                trial,
            )
        });
    if management == ManagementSupport::Games {
        response.headers_mut().insert(
            link_protocol::management::GAME_HEADER,
            link_protocol::management::GAME_VERSION.parse().unwrap(),
        );
    }
    if management.enabled() && negotiated >= SOFTWARE_VERSION {
        response.headers_mut().insert(
            link_protocol::management::HEADER,
            link_protocol::management::VERSION.parse().unwrap(),
        );
    }
    if extended {
        response
            .headers_mut()
            .insert(PROTOCOL_HEADER, u16::from(negotiated).into());
    }
    Ok(response)
}

async fn agent_session(
    app: App,
    mut socket: WebSocket,
    registration: Option<([u8; 32], String)>,
    launcher: Option<(auth::Login, String)>,
    negotiated: u8,
    notify: bool,
    management: ManagementSupport,
    downloads: Option<shared_pc::game_download::Pending>,
    #[cfg(debug_assertions)] trial: bool,
) {
    let Some(FromAgent::Hello { version, mode }) = first(&mut socket).await else {
        return;
    };
    let Some(actions) = supported_actions(version, mode) else {
        return;
    };
    if version >= GAME_START_VERSION && negotiated != version {
        return;
    }
    if matches!(
        version,
        LAUNCHER_EXIT_VERSION | SOFTWARE_VERSION | GAME_START_VERSION | GAME_STOP_VERSION
    ) {
        if !app.auth.shared_pc() || app.window_controls_only {
            return;
        }
    } else if app.auth.shared_pc() && version != WINDOW_STATUS_VERSION {
        return;
    }
    if app.window_controls_only && actions.contains(&Action::GamedayStart) {
        return;
    }
    let id = Uuid::new_v4();
    let (outbound, mut inbox) = mpsc::channel(8);
    // A burst of committed revisions must not consume the command offer slots.
    let (changes, mut revisions) = mpsc::unbounded_channel();
    let (cancel, mut cancelled) = tokio::sync::oneshot::channel();
    let login = launcher.as_ref().map(|(login, _)| login.clone());
    let connected = app
        .with_hub(move |hub| {
            hub.maintain(now_ms())?;
            // A re-registration between upgrade and Hello may reuse the installation key.
            let (device, owner) = match registration {
                Some((hash, expected)) => hub
                    .store
                    .identify(&hash)?
                    .filter(|(device, _)| *device == expected)
                    .ok_or_else(auth::unauthorized)?,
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
            // A connection opened and closed between two checks still changes the target.
            hub.shared.invalidate_reset(&device);
            hub.shared.transitions.connected(&device);
            hub.store.log().connected(id, &device, version);
            // Register under the same Hub lock as the read so a commit cannot fall between them.
            let policy_changes = notify.then(|| {
                let mut notifications = deployments::Notifications::new(changes);
                notifications.catch_up(&hub.store, &device);
                notifications
            });
            hub.sessions.insert(
                device.clone(),
                Session {
                    management: shared_pc::management::Channel::new(management, version),
                    downloads: downloads.filter(|_| version >= SOFTWARE_VERSION),
                    #[cfg(debug_assertions)]
                    game_trial: (trial && version >= SOFTWARE_VERSION).then(Default::default),
                    owner,
                    version,
                    monitor: None,
                    window: None,
                    actions,
                    _cancel: cancel,
                    id,
                    outbound,
                    policy_changes,
                    last_seen: Instant::now(),
                    launcher: login,
                    pending_start: None,
                    software: Default::default(),
                },
            );
            Ok(device)
        })
        .await;
    let Ok(device) = connected else {
        return;
    };
    let reason = loop {
        tokio::select! {
            biased;
            _ = &mut cancelled => break "cancelled",
            value = inbox.recv() => match value {
                Some(value) => {
                    let sent = send(&mut socket, &value).await.is_ok();
                    app.log.sent(id, &value, sent);
                    if !sent { break "send_failed"; }
                }
                None => break "cancelled",
            },
            Some(revision) = revisions.recv(), if notify => {
                if send(&mut socket, &FromServer::PolicyChanged { revision }).await.is_err() {
                    break "send_failed";
                }
            }
            frame = socket.recv() => {
                let data = match frame {
                    Some(Ok(Message::Text(data))) => data,
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    Some(Ok(Message::Close(_))) => break "close_frame",
                    Some(Ok(Message::Binary(_))) => break "invalid_frame",
                    _ => break "transport_lost",
                };
                let Ok(frame) = serde_json::from_str(&data) else { break "invalid_frame" };
                let mut controller = None;
                if app.auth.shared_pc() || launcher.is_some() {
                    if let FromAgent::Received { command_id } = &frame {
                        let Ok(phone) = first_pc::verify_start(&app, device.clone(), id, command_id.clone()).await else { break "reauth_failed" };
                        controller = Some(phone);
                    } else if let Some((login, owner)) = &launcher {
                        if matches!(frame, FromAgent::Heartbeat) && login.owner(&app.auth).await.as_ref().ok() != Some(owner) {
                            break "reauth_failed";
                        }
                    }
                }
                let target = device.clone();
                let response = app.with_hub(move |hub| {
                    if let Some(pending) = controller {
                        authorize_start(hub, &target, &pending)
                            .inspect_err(|err| hub.store.log().authorization_failed(&pending.id, err))?;
                        hub.store.log().stage(&pending.id, "authorized");
                    }
                    process(hub, &target, id, frame)
                }).await;
                let response = match response {
                    Ok(response) => response,
                    Err(err) => break match err.code {
                        "stale_session" => "timeout",
                        "unauthorized" => "reauth_failed",
                        "unsupported_frame" | "duplicate_hello" => "invalid_frame",
                        _ => "processing_failed",
                    },
                };
                if let Some(response) = response {
                    let sent = tokio::select! {
                        biased;
                        _ = &mut cancelled => false,
                        result = send(&mut socket, &response) => result.is_ok(),
                    };
                    app.log.sent(id, &response, sent);
                    if !sent { break "send_failed"; }
                }
            }
        }
    };
    let _ = app
        .with_hub(move |hub| {
            if hub.sessions.get(&device).is_some_and(|s| s.id == id) {
                if let Some(old) = hub.sessions.remove(&device) {
                    hub.store.log().closed(id, reason);
                    hub.device_changed(&device, &old.owner)?;
                }
                hub.maintain(now_ms())?;
            }
            Ok(())
        })
        .await;
}

fn authorize_start(hub: &Hub, target: &str, pending: &first_pc::PendingStart) -> ApiResult<()> {
    let session = hub.sessions.get(target).ok_or_else(auth::unauthorized)?;
    pending
        .phone
        .authorize_action(&hub.store, target, pending.action)?;
    // A quick revoke and re-approval may yield the same effective access.
    // The PC must still receive a new offer under the new login/consent.
    if hub.store.shared() && pending.management_revision != session.management.revision {
        return Err(auth::unauthorized());
    }
    let game = hub.store.shared() && pending.action.game_product().is_some();
    let now = now_ms();
    if (game || pending.action == Action::SoftwareStatus)
        && !session.ready_to_query(&pending.id, now)
    {
        return Err(auth::unauthorized());
    }
    if game
        && (pending.launcher_instance.is_none()
            || session.game_target(now, pending.action.stop_product().is_some())
                != pending.launcher_instance)
    {
        return Err(auth::unauthorized());
    }
    if session.command_access(
        &hub.store,
        target,
        pending.phone.account(),
        pending.action,
        pending.phone.version,
        now,
    )? != pending.access
    {
        return Err(auth::unauthorized());
    }
    if pending.action == Action::LauncherExit {
        if let Some(current) = session.exit_target(now_ms())? {
            if Some(current) != pending.launcher_instance {
                return Err(auth::unauthorized());
            }
        }
    }
    if !hub.store.owns(&session.owner, target)? {
        return Err(auth::unauthorized());
    }
    Ok(())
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
        FromAgent::ManagementContext { context, job } => {
            let changed = session.management.observe(&hub.store, device, context)?;
            let response = if let Some(job) = job {
                session.renewal(&hub.store, device, job, now)?
            } else {
                None
            };
            session.management.transfer = match &response {
                Some(FromServer::ManagementRenewal {
                    job,
                    approved: true,
                    ..
                }) => Some(*job),
                _ => None,
            };
            if changed {
                session.software.clear();
                hub.device_changed(device, &owner)?;
            }
            return Ok(response);
        }
        FromAgent::GameDownloadReply { call_id, result } => {
            let pending = session
                .downloads
                .as_mut()
                .ok_or(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"))?;
            if let Some(sender) = pending.calls.remove(&call_id) {
                let _ = sender.send(result);
            }
            return Ok(None);
        }
        FromAgent::GameInstallCheck { target } => {
            let access = session
                .job_access(&hub.store, device, target.job_id, now)
                .ok();
            let current = session
                .current_window(now)
                .and_then(|w| w.control?.instance);
            let pending = session
                .downloads
                .as_mut()
                .filter(|p| {
                    p.installer || p.refine || p.refine_setup || p.view || p.gameday || p.trial
                })
                .ok_or(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"))?;
            let approved = target.session == session_id
                && current == Some(target.instance)
                && hub.shared.transitions.allow_command(device).is_ok()
                && pending.decide(&hub.store, device, &owner, &target, now, access.as_ref())?;
            return Ok(Some(FromServer::GameInstallDecision {
                target,
                approved,
                expires_at_ms: now + link_protocol::game_download::CALL_MS,
            }));
        }
        #[cfg(debug_assertions)]
        FromAgent::GameUpdateTrialReply { call_id, result } => {
            let pending = session
                .game_trial
                .as_mut()
                .ok_or(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"))?;
            pending.complete(call_id, result);
            return Ok(None);
        }
        #[cfg(debug_assertions)]
        FromAgent::GameUpdateTrialCheck { target } => {
            let instance = session
                .current_window(now)
                .and_then(|w| w.control?.instance);
            let pending = session
                .game_trial
                .as_mut()
                .ok_or(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"))?;
            // Serialize the one-shot decision with controller replacement. Loss of
            // the socket also drops any pending start, never rebind it on a GET.
            let approved = pending.approve(&target, &hub.store, device, &owner, instance)
                && hub.shared.transitions.allow_command(device).is_ok();
            return Ok(Some(FromServer::GameUpdateTrialDecision {
                target,
                approved,
                expires_at_ms: now + 4000,
            }));
        }
        FromAgent::Hello { .. } => {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "duplicate_hello"))
        }
        FromAgent::Heartbeat => {
            if let Some(notifications) = &mut session.policy_changes {
                notifications.catch_up(&hub.store, device);
            }
            Some(FromServer::HeartbeatAck)
        }
        FromAgent::MonitorStatus(status) => {
            if !matches!(
                session.version,
                MONITOR_VERSION
                    | WINDOW_STATUS_VERSION
                    | LAUNCHER_EXIT_VERSION
                    | SOFTWARE_VERSION
                    | GAME_START_VERSION
                    | GAME_STOP_VERSION
            ) {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
            }
            // Delayed observations must not renew a newer one or keep a stale login online.
            if session.version >= LAUNCHER_EXIT_VERSION
                && session.current_window(now).is_none_or(|s| {
                    matches!(s.state, LauncherState::Stopped | LauncherState::Unknown)
                })
            {
                return Ok(None);
            }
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
            let valid = match (session.version, status.control) {
                (WINDOW_STATUS_VERSION, None) => status.state != LauncherState::Stopped,
                (
                    LAUNCHER_EXIT_VERSION
                    | SOFTWARE_VERSION
                    | GAME_START_VERSION
                    | GAME_STOP_VERSION,
                    Some(control),
                ) => {
                    (!control.game_stop
                        || (session.version == GAME_STOP_VERSION && control.game_start))
                        && (!control.game_start
                            || (session.version >= GAME_START_VERSION
                                && control.software_revision.is_some()))
                        && control
                            .instance
                            .is_none_or(|id| !id.is_nil() && status.state != LauncherState::Stopped)
                        && control.software_revision.is_none_or(|id| {
                            session.version >= SOFTWARE_VERSION
                                && !id.is_nil()
                                && control.instance.is_some()
                        })
                }
                _ => false,
            };
            if !valid {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
            }
            if fresh_sample(
                now,
                status.observed_at_ms,
                session.window.map(|w| w.observed_at_ms),
            ) {
                if session.version >= LAUNCHER_EXIT_VERSION
                    && (matches!(
                        status.state,
                        LauncherState::Stopped | LauncherState::Unknown
                    ) || session.window.and_then(|s| s.control?.instance)
                        != status.control.and_then(|c| c.instance))
                {
                    session.monitor = None;
                }
                if session.window.and_then(|s| s.control?.instance)
                    != status.control.and_then(|c| c.instance)
                {
                    session.software.clear();
                }
                session.window = Some(status);
                session.expire_software(now);
                hub.device_changed(device, &owner)?;
            }
            return Ok(None);
        }
        FromAgent::Received { command_id } => {
            hub.shared.transitions.allow_command(device)?;
            let deadline = session.query_deadline(&command_id);
            if deadline.is_some_and(|at| now >= at) {
                return Err(ApiError::new(StatusCode::CONFLICT, "conditions_changed"));
            }
            hub.store
                .grant(device, &command_id, now)?
                .map(|start_by| deadline.map_or(start_by, |at| start_by.min(at)))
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
        FromAgent::Finished {
            command_id,
            result,
            occupancy,
        } => {
            if occupancy.as_ref().is_some_and(|o| {
                session.version < GAME_STOP_VERSION
                    || !o.valid()
                    || !matches!(
                        result,
                        link_protocol::AgentResult::SoftwareChecked {
                            products: Some(_),
                            ..
                        }
                    )
            }) {
                return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
            }
            hub.store.finish(device, &command_id, result, now)?;
            session.observe_software(&command_id, result, occupancy, now);
            Some(FromServer::ResultAck { command_id })
        }
    };
    session.last_seen = Instant::now();
    hub.store.log().seen(session_id, now);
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
    fn policy_notifications_need_explicit_support_and_only_carry_a_revision() {
        let mut headers = HeaderMap::new();
        assert!(!policy_notifications(&headers));
        headers.insert("link-policy-notifications", "2".parse().unwrap());
        assert!(!policy_notifications(&headers));
        headers.insert("link-policy-notifications", "1".parse().unwrap());
        assert!(policy_notifications(&headers));
        assert_eq!(
            serde_json::to_value(FromServer::PolicyChanged { revision: 42 }).unwrap(),
            serde_json::json!({"type":"policy_changed","revision":42})
        );
    }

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

    fn test_session(id: Uuid) -> Session {
        Session {
            management: Default::default(),
            downloads: None,
            id,
            owner: store::DEV_OWNER.into(),
            version: MONITOR_VERSION,
            actions: supported_actions(MONITOR_VERSION, AgentMode::Launcher).unwrap(),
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
        }
    }

    #[test]
    fn heartbeat_recovers_a_missed_commit_once_without_acknowledging_it() -> anyhow::Result<()> {
        use link_protocol::updates::Report;
        use store::deployments::Change;

        let mut store = store::Store::open_shared(Connection::open_in_memory()?)?;
        store.enable_deployments()?;
        let hash = pairing::digest("pc");
        assert!(store.claim_pc(
            &hash,
            "pc",
            "pc",
            store::DEV_OWNER,
            store::Phone::test(&hash),
            true
        )?);
        let device = store.identify(&hash)?.unwrap().0;
        let mut report = Report {
            device_id: device.clone(),
            channel: "DEV".into(),
            counter: 1,
            revision: 0,
            running: Some("A".into()),
            state: "ready".into(),
        };
        assert!(store.report(&report)?);
        let id = Uuid::new_v4();
        let mut session = test_session(id);
        let (tx, mut rx) = mpsc::unbounded_channel();
        session.policy_changes = Some(deployments::Notifications::new(tx));
        let mut hub = Hub {
            store,
            sessions: HashMap::from([(device.clone(), session)]),
            updates: Default::default(),
            pairings: Default::default(),
            registrations: Default::default(),
            shared: Default::default(),
        };
        // Commit directly to simulate missing the live notification on an open socket.
        let mut change = Change {
            request_id: Uuid::new_v4(),
            channel: "DEV".into(),
            action: "deploy".into(),
            release: Some("B".into()),
            revision: 0,
            devices: vec![device.clone()],
            reason: "test".into(),
            required: false,
        };
        change.revision = hub.store.change_deployment("dev", &change).unwrap().0;
        change.request_id = Uuid::new_v4();
        change.action = "stop".into();
        change.release = None;
        let latest = hub.store.change_deployment("ops", &change).unwrap().0;
        report.counter += 1;
        assert!(hub.store.refresh_report(&report)?);
        assert!(process(&mut hub, &device, Uuid::new_v4(), FromAgent::Heartbeat).is_err());
        assert!(rx.is_empty());
        for _ in 0..2 {
            assert!(matches!(
                process(&mut hub, &device, id, FromAgent::Heartbeat).unwrap(),
                Some(FromServer::HeartbeatAck)
            ));
        }
        assert_eq!(rx.try_recv(), Ok(latest));
        assert!(rx.is_empty());

        // A new socket can recover a lost notice until the PC reports the revision.
        let (tx, mut rx) = mpsc::unbounded_channel();
        deployments::Notifications::new(tx).catch_up(&hub.store, &device);
        assert_eq!(rx.try_recv(), Ok(latest));
        report.counter += 1;
        report.revision = latest;
        report.state = "stopped".into();
        assert!(hub.store.report(&report)?);
        let (tx, rx) = mpsc::unbounded_channel();
        deployments::Notifications::new(tx).catch_up(&hub.store, &device);
        assert!(rx.is_empty());
        Ok(())
    }

    #[test]
    fn monitor_is_scoped_to_the_live_session_and_expires_without_a_command() {
        let (tx, mut updates) = watch::channel(());
        let (other_tx, other) = watch::channel(());
        let id = Uuid::new_v4();
        let session = test_session(id);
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
                control: None,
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
    fn exit_needs_a_process_observation_and_is_not_part_of_v4() {
        use link_protocol::CommandState;
        let mode = AgentMode::Launcher;
        let v5 = supported_actions(LAUNCHER_EXIT_VERSION, mode).unwrap();
        let v4 = supported_actions(WINDOW_STATUS_VERSION, mode).unwrap();
        assert_eq!(&v5[..5], v4);
        assert_eq!(&v5[5..], &[Action::LauncherExit]);
        assert!(supported_actions(LAUNCHER_EXIT_VERSION, AgentMode::Simulator).is_none());
        let exit = |r: AgentResult| r.resolve(mode, Action::LauncherExit);
        assert!(exit(AgentResult::WindowTray { observed_at_ms: 1 }).is_none());
        assert!(exit(AgentResult::LauncherExited { observed_at_ms: 0 }).is_none());
        assert!(exit(AgentResult::LauncherStopped { observed_at_ms: 1 }).is_none());
        assert!(exit(AgentResult::LaunchDisabled {}).is_none());
        assert_eq!(
            exit(AgentResult::LauncherExitUnconfirmed {}),
            Some((
                CommandState::Unknown,
                Outcome::LauncherExitUnconfirmed,
                None
            ))
        );
        for r in [
            AgentResult::SessionLocked {},
            AgentResult::SimulatorBusy {},
            AgentResult::UpdateInProgress {},
            AgentResult::OccupancyUnknown {},
        ] {
            let (state, _, observed) = exit(r).unwrap();
            assert_eq!((state, observed), (CommandState::Failed, None));
        }
        let observed = AgentResult::LauncherExited { observed_at_ms: 42 };
        assert_eq!(
            exit(observed),
            Some((CommandState::Succeeded, Outcome::LauncherExited, Some(42)))
        );
        for action in v4 {
            assert!(observed.resolve(mode, *action).is_none());
        }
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
