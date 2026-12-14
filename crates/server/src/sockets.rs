use super::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use link_protocol::{AppHello, FromAgent, DEV_DEVICE, VERSION};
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
    let hash = match &*app.auth {
        auth::Auth::Development { agent, .. } if token == agent => None,
        auth::Auth::Development { .. } => return Err(auth::unauthorized()),
        auth::Auth::Account { .. } => {
            let hash = pairing::digest(token);
            if app
                .with_hub(move |hub| Ok(hub.store.identify(&hash)?))
                .await?
                .is_none()
            {
                return Err(auth::unauthorized());
            }
            Some(hash)
        }
    };
    Ok(ws
        .max_frame_size(4096)
        .max_message_size(4096)
        .on_upgrade(move |socket| agent_session(app, socket, hash)))
}

async fn agent_session(app: App, mut socket: WebSocket, hash: Option<[u8; 32]>) {
    let Some(FromAgent::Hello {
        version: VERSION,
        mode,
    }) = first(&mut socket).await
    else {
        return;
    };
    let id = Uuid::new_v4();
    let (outbound, mut inbox) = mpsc::channel(8);
    let (cancel, mut cancelled) = tokio::sync::oneshot::channel();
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
            hub.changed(&owner);
            hub.sessions.insert(
                device.clone(),
                Session {
                    owner,
                    _cancel: cancel,
                    id,
                    outbound,
                    last_seen: Instant::now(),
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
                let target = device.clone();
                let response = app.with_hub(move |hub| process(hub, &target, id, frame)).await;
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
                    hub.changed(&old.owner);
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
    session.last_seen = Instant::now();
    let owner = session.owner.clone();
    let now = now_ms();
    hub.store.seen(device, now)?;
    hub.changed(&owner);
    Ok(match frame {
        FromAgent::Hello { .. } => {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "duplicate_hello"))
        }
        FromAgent::Heartbeat => Some(FromServer::HeartbeatAck),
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
    })
}
