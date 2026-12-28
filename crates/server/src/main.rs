mod admin;
mod auth;
mod controllers;
mod deployments;
mod first_pc;
mod limits;
mod pairing;
mod shared_pc;
mod sockets;
mod software;
mod store;

use anyhow::{ensure, Context};
use axum::{
    extract::{Path, State},
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Json, Router,
};
use limits::Group;
use link_protocol::{
    now_ms, Action, AgentMode, Command, CommandArgs, FromServer, LauncherState, LauncherStatus,
    MonitorStatus, Outcome, Snapshot, SubmitCommand, DEFAULT_PORT, GAME_START_VERSION,
    GAME_STOP_HEADER, GAME_STOP_VERSION, LAUNCHER_EXIT_VERSION, MONITOR_TTL_MS, OFFLINE_SECS,
    PROTOCOL_HEADER, SOFTWARE_VERSION, WINDOW_STATUS_VERSION,
};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    net::Ipv4Addr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, watch, Semaphore};
use uuid::Uuid;

struct Session {
    management: shared_pc::management::Channel,
    downloads: Option<shared_pc::game_download::Pending>,
    #[cfg(debug_assertions)]
    game_trial: Option<shared_pc::game_trial::Pending>,
    id: Uuid,
    owner: String,
    version: u8,
    monitor: Option<MonitorStatus>,
    window: Option<LauncherStatus>,
    actions: &'static [Action],
    outbound: mpsc::Sender<FromServer>,
    policy_changes: Option<deployments::Notifications>,
    last_seen: Instant,
    launcher: Option<auth::Login>,
    pending_start: Option<first_pc::PendingStart>,
    software: HashMap<String, software::Query>,
    _cancel: tokio::sync::oneshot::Sender<()>,
}

impl Session {
    fn exit_target(&self, now: i64) -> ApiResult<Option<Uuid>> {
        if self.actions.contains(&Action::LauncherExit) {
            if let Some(status) = self.current_window(now) {
                if status.state == LauncherState::Stopped {
                    return Ok(None);
                }
                if let Some(id) = status.control.and_then(|c| c.instance) {
                    return Ok(Some(id));
                }
            }
        }
        Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))
    }

    fn current_monitor(&self, now: i64) -> Option<MonitorStatus> {
        self.monitor
            .filter(|m| now.saturating_sub(m.observed_at_ms) < MONITOR_TTL_MS)
    }

    fn current_window(&self, now: i64) -> Option<LauncherStatus> {
        self.window
            .filter(|w| now.saturating_sub(w.observed_at_ms) < MONITOR_TTL_MS)
    }
}

struct Hub {
    store: store::Store,
    sessions: HashMap<String, Session>,
    pairings: pairing::Pairings,
    registrations: first_pc::Registrations,
    shared: shared_pc::Registrations,
    updates: HashMap<String, watch::Sender<()>>,
}

impl Hub {
    fn changed(&self, owner: &str) {
        if let Some(updates) = self.updates.get(owner) {
            updates.send_replace(());
        }
    }

    fn device_changed(&self, device: &str, owner: &str) -> anyhow::Result<()> {
        self.changed(owner);
        if self.store.shared() {
            for account in self.store.approved_members(device)? {
                self.changed(&account);
            }
        }
        Ok(())
    }

    fn online(&self, device: &str) -> bool {
        self.sessions
            .get(device)
            .is_some_and(|s| s.last_seen.elapsed() < Duration::from_secs(OFFLINE_SECS))
    }

    fn maintain(&mut self, now: i64) -> anyhow::Result<()> {
        let count = self.sessions.len();
        let mut expired = Vec::new();
        self.sessions.retain(|device, s| {
            s.expire_software(now);
            let monitor = s.current_monitor(now);
            let window = s.current_window(now);
            if s.monitor != monitor || s.window != window {
                s.monitor = monitor;
                s.window = window;
                expired.push((device.clone(), s.owner.clone()));
            }
            if s.pending_start
                .as_ref()
                .is_some_and(|p| now >= p.start_by_ms)
            {
                s.pending_start = None;
            }
            let online = s.last_seen.elapsed() < Duration::from_secs(OFFLINE_SECS);
            if !online {
                self.store.log().closed(s.id, "timeout");
            }
            online
        });
        self.pairings.expire();
        self.registrations.expire(Instant::now());
        self.shared.expire();
        if self.store.shared() {
            self.store.clean_challenges(now)?;
        }
        self.updates.retain(|_, tx| tx.receiver_count() > 0);
        for (device, owner) in expired {
            self.device_changed(&device, &owner)?;
        }
        if self.store.recover(now, |device| self.online(device))? || count != self.sessions.len() {
            // Recovery may affect several owners. Each subscriber reads only their own rows.
            for updates in self.updates.values() {
                updates.send_replace(());
            }
        }
        Ok(())
    }

    fn submit(
        &mut self,
        owner: &str,
        req: SubmitCommand,
        controller: Option<first_pc::Controller>,
        attempt: admin::Attempt,
    ) -> ApiResult<Command> {
        if let Some(phone) = &controller {
            if let Err(e) = phone.authorize_action(&self.store, &req.device_id, req.action) {
                return shared_pc::policy::check_request(
                    &self.store,
                    &req.device_id,
                    owner,
                    Some(req.request_key),
                    Err(e),
                );
            }
        } else if matches!(req.action, Action::LauncherExit | Action::SoftwareStatus)
            || req.action.stop_product().is_some()
        {
            return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
        }
        let now = now_ms();
        if let Some(prior) = self.store.prior_request(owner, req.request_key)? {
            if prior.device_id != req.device_id || prior.action != req.action {
                return Err(ApiError::new(StatusCode::CONFLICT, "request_key_conflict"));
            }
            attempt.link(&prior, "retry", None);
            return Ok(prior);
        }
        if !self.store.can_control(owner, &req.device_id)? {
            return Err(ApiError::not_found());
        }
        self.maintain(now)?;
        // Keep same-key recovery available even while the Agent is restarting.
        self.shared.transitions.allow_command(&req.device_id)?;
        let session = self
            .sessions
            .get_mut(&req.device_id)
            .ok_or(ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
        if controller
            .as_ref()
            .is_some_and(|c| c.session_id != Some(session.id))
        {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "launcher_session_changed",
            ));
        }
        if !session.actions.contains(&req.action) {
            return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
        }
        let version = controller.as_ref().map_or(0, |c| c.version);
        let mut decision =
            session.command_access(&self.store, &req.device_id, owner, req.action, version, now);
        if let Some(expected) = controller.as_ref().and_then(|c| c.expected) {
            if self.store.shared()
                && shared_pc::policy::rights(&self.store, &req.device_id, owner)?.stamp(session)
                    != expected
            {
                decision = Err(shared_pc::policy::stale());
            }
        }
        let access = shared_pc::policy::check_request(
            &self.store,
            &req.device_id,
            owner,
            Some(req.request_key),
            decision,
        )?;
        let exit_instance = if req.action == Action::LauncherExit {
            session.exit_target(now)?
        } else {
            None
        };
        let game = req.action.game_product().filter(|_| self.store.shared());
        let mut game_instance = None;
        let query = if let Some(product) = game {
            if self.store.active_command_id(&req.device_id)?.is_some() {
                None
            } else {
                game_instance = Some(
                    session
                        .game_target(now, req.action.stop_product().is_some())
                        .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?,
                );
                Some(session.game_query(
                    controller.as_ref().ok_or_else(auth::unauthorized)?,
                    product,
                    req.action.stop_product().is_some(),
                    &req.args,
                    access.game.as_ref(),
                    now,
                )?)
            }
        } else if req.action == Action::SoftwareStatus {
            let query = software::Query::new(
                session,
                controller.as_ref().ok_or_else(auth::unauthorized)?,
                access.game.as_ref(),
                now,
            )?;
            // Even two phones signed in to the same account cannot share a private result.
            if let Some(id) = self.store.active_command_id(&req.device_id)? {
                if !session
                    .software
                    .get(&id)
                    .is_some_and(|active| active.same_reader(&query))
                {
                    return Err(ApiError::new(StatusCode::CONFLICT, "command_in_progress"));
                }
            }
            Some(query)
        } else {
            None
        };
        let (command, fresh) = self
            .store
            .accept(owner, &req.device_id, req.request_key, req.action, now)?
            .ok_or(ApiError::new(StatusCode::CONFLICT, "command_in_progress"))?;
        attempt.link(
            &command,
            if fresh { "new" } else { "joined" },
            Some(session.id),
        );
        if fresh {
            let software = query.map(|q| {
                let mut offer = q.offer(&command.id, owner);
                offer.instance = game_instance;
                offer.game_control = access.game.clone();
                if game.is_some() {
                    // No other phone may use an earlier observation after a start or stop.
                    session.software.clear();
                }
                session.track_query(command.id.clone(), q);
                offer
            });
            let sent = session
                .outbound
                .try_reserve()
                .map(|slot| {
                    self.store.log().stage(&command.id, "offer_queued");
                    slot.send(FromServer::Offer {
                        management: access.permit.clone(),
                        command_id: command.id.clone(),
                        action: command.action,
                        exit_instance,
                        software,
                    });
                })
                .is_ok();
            if !sent {
                self.store.log().stage(&command.id, "queue_failed");
                self.store.log().closed(session.id, "queue_failed");
                self.sessions.remove(&req.device_id);
                self.maintain(now)?;
                return self
                    .store
                    .command(owner, &command.id)?
                    .ok_or_else(ApiError::not_found);
            }
            if let Some(phone) = controller {
                session.pending_start = Some(first_pc::PendingStart {
                    management_revision: session.management.revision,
                    access,
                    id: command.id.clone(),
                    start_by_ms: command.start_by_ms,
                    action: command.action,
                    launcher_instance: exit_instance.or(game_instance),
                    phone,
                });
            }
        }
        self.changed(owner);
        Ok(command)
    }
}

#[derive(Clone)]
struct App {
    software_interpreter: Option<Arc<dyn link_server::assistant::software::SoftwareInterpreter>>,
    reports: Option<Arc<store::reports::Relay>>,
    trial_owner: Option<[u8; 32]>,
    chat_accounts: Option<Arc<[[u8; 32]]>>,
    chat_sync: bool,
    report_requests: bool,
    log: admin::Log,
    hub: Arc<Mutex<Hub>>,
    auth: Arc<auth::Auth>,
    app_sockets: Arc<Semaphore>,
    deployments_enabled: bool,
    window_controls_only: bool,
    game_start: bool,
    downloads: shared_pc::game_download::Settings,
}

impl App {
    async fn assistant_login(&self, headers: &HeaderMap) -> ApiResult<(String, auth::Login)> {
        let login = auth::Login::from_bearer(headers)?;
        let owner = login.owner(&self.auth).await?;
        if self
            .trial_owner
            .is_some_and(|expected| pairing::digest(&owner) != expected)
        {
            return Err(ApiError::not_found());
        }
        Ok((owner, login))
    }

    async fn chat_login(&self, headers: &HeaderMap) -> ApiResult<(String, auth::Login)> {
        let (owner, login) = self.assistant_login(headers).await?;
        if self
            .chat_accounts
            .as_ref()
            .is_some_and(|allowed| !allowed.contains(&pairing::digest(&owner)))
        {
            return Err(ApiError::not_found());
        }
        Ok((owner, login))
    }

    // SQLite operations and the local admission decision are serialized off the async runtime.
    async fn with_hub<R, F>(&self, f: F) -> ApiResult<R>
    where
        R: Send + 'static,
        F: FnOnce(&mut Hub) -> ApiResult<R> + Send + 'static,
    {
        let hub = self.hub.clone();
        tokio::task::spawn_blocking(move || {
            let mut hub = hub.lock().map_err(|_| ApiError::internal())?;
            f(&mut hub)
        })
        .await
        .map_err(|_| ApiError::internal())?
    }

    async fn snapshot(
        &self,
        owner: String,
        version: u8,
        client_id: Option<String>,
    ) -> ApiResult<Snapshot> {
        let download = self.downloads.catalog;
        self.with_hub(move |hub| {
            let mut snapshot = hub.store.snapshot(&owner, |id| hub.online(id))?;
            let now = now_ms();
            let registered = version >= LAUNCHER_EXIT_VERSION
                && hub.store.shared()
                && hub
                    .store
                    .registered_client(&owner, client_id.as_deref().unwrap_or_default())?;
            if registered && version >= GAME_STOP_VERSION {
                let policy = hub.store.permission_policy()?;
                for row in snapshot.access.iter_mut().flatten().filter(|r| r.approved) {
                    row.permissions = Some(hub.store.permissions(&row.id, &policy)?);
                }
            }
            for device in &mut snapshot.devices {
                let rights = hub
                    .store
                    .shared()
                    .then(|| shared_pc::policy::rights(&hub.store, &device.id, &owner))
                    .transpose()?;
                if device.online {
                    let session = &hub.sessions[&device.id];
                    device.supported_actions = session.actions.to_vec();
                    if !registered
                        || session
                            .command_access(
                                &hub.store,
                                &device.id,
                                &owner,
                                Action::LauncherExit,
                                version,
                                now,
                            )
                            .is_err()
                        || session.exit_target(now).ok().flatten().is_none()
                    {
                        device
                            .supported_actions
                            .retain(|a| *a != Action::LauncherExit);
                    }
                    let open = session.command_access(
                        &hub.store,
                        &device.id,
                        &owner,
                        Action::LauncherOpen,
                        version,
                        now,
                    );
                    if open.is_err()
                        || (!registered && open.as_ref().is_ok_and(|a| a.permit.is_some()))
                    {
                        device
                            .supported_actions
                            .retain(|a| *a != Action::LauncherOpen);
                    }
                    let access =
                        session.download_access(&hub.store, &device.id, &owner, version, now);
                    if registered && version >= GAME_STOP_VERSION {
                        device.permission_revision = rights.as_ref().map(|r| r.stamp(session));
                        device.install_allowed = Some(
                            session
                                .transfer_access(&hub.store, &device.id, &owner, version, now, true)
                                .is_ok(),
                        );
                        device.game_control =
                            session.game_status(&hub.store, &device.id, &owner, now)?;
                    }
                    if registered && version >= SOFTWARE_VERSION && session.owner == owner {
                        use link_protocol::management::{State, Status};
                        let state = match session.management_access(&hub.store, &device.id, now) {
                            Err(e) if e.code == "management_approval_required" => {
                                Some(State::ApprovalRequired)
                            }
                            Err(e)
                                if e.code == "account_mismatch"
                                    && (session.management.has_login_report()
                                        || session.current_window(now).is_some_and(|w| {
                                            w.state == LauncherState::Stopped
                                        })) =>
                            {
                                Some(State::AccountMismatch)
                            }
                            Ok(a) if a.grant.is_some() => Some(State::Approved),
                            _ => None,
                        };
                        device.management = state.map(|state| Status {
                            state,
                            revision: session.management.revision,
                        });
                    }
                    if registered
                        && version >= GAME_STOP_VERSION
                        && session.owner != owner
                        && (access.is_ok()
                            || device.supported_actions.contains(&Action::LauncherExit))
                    {
                        device.management = Some(link_protocol::management::Status {
                            state: link_protocol::management::State::Approved,
                            revision: session.management.revision,
                        });
                    }
                    device.monitor = session.current_monitor(now);
                    device.launcher = session.current_window(now);
                    if registered
                        && version >= SOFTWARE_VERSION
                        && access.is_ok()
                        && session.downloads.is_some()
                        && device
                            .launcher
                            .as_ref()
                            .and_then(|s| s.control.as_ref())
                            .and_then(|c| c.instance)
                            .is_some()
                    {
                        if session.downloads.as_ref().is_some_and(|p| p.installer) {
                            if session.owner == owner {
                                device.game_install = Some(true);
                            }
                        } else if download {
                            device.game_download = Some(true);
                        }
                    }
                    let read = session.command_access(
                        &hub.store,
                        &device.id,
                        &owner,
                        Action::SoftwareStatus,
                        version,
                        now,
                    );
                    let software = registered
                        && version >= SOFTWARE_VERSION
                        && read.is_ok()
                        && session.software_revision(now).is_some();
                    if hub.store.shared() {
                        let can_start = software
                            && session
                                .command_access(
                                    &hub.store,
                                    &device.id,
                                    &owner,
                                    Action::ViewStart,
                                    version,
                                    now,
                                )
                                .is_ok()
                            && version >= GAME_START_VERSION
                            && session.game_target(now, false).is_some();
                        let can_stop = software
                            && session
                                .command_access(
                                    &hub.store,
                                    &device.id,
                                    &owner,
                                    Action::ViewStop,
                                    version,
                                    now,
                                )
                                .is_ok()
                            && version >= GAME_STOP_VERSION
                            && session.game_target(now, true).is_some();
                        device.supported_actions.retain(|a| {
                            (can_start || a.start_product().is_none())
                                && (can_stop || a.stop_product().is_none())
                        });
                    }
                    if !software {
                        device
                            .supported_actions
                            .retain(|a| *a != Action::SoftwareStatus);
                    }
                    if let Some(status) = &mut device.launcher {
                        if version >= LAUNCHER_EXIT_VERSION {
                            if let Some(control) = &mut status.control {
                                control.instance = None;
                                control.game_start = false;
                                control.game_stop = false;
                                if !software {
                                    control.software_revision = None;
                                } else if let Some(proof) = read.ok().and_then(|a| a.game) {
                                    let membership = hub.store.membership_id(&owner, &device.id)?;
                                    control.software_revision =
                                        control.software_revision.map(|revision| {
                                            software::app_revision(
                                                revision,
                                                Some(&software::grant_key(&proof)),
                                                membership.as_deref(),
                                            )
                                        });
                                }
                            }
                        } else {
                            status.control = None;
                            if status.state == LauncherState::Stopped {
                                status.state = LauncherState::Unknown;
                            }
                        }
                    }
                }
                if let Some(r) = rights {
                    device.supported_actions.retain(|a| r.action(*a, version));
                    if !r.action(Action::DeviceStatus, version) {
                        // No last observation or online indicator. Independent controls keep
                        // their advertised capabilities, but only for a live v8 session.
                        if registered && version >= GAME_STOP_VERSION {
                            device.status_hidden = Some(true);
                        }
                        if !device.online {
                            device.supported_actions.clear();
                        }
                        device.monitor = None;
                        device.launcher = None;
                        device.last_seen_ms = None;
                        device.online = false;
                        device.game_control = None;
                    }
                }
            }
            snapshot
                .recent_commands
                .retain_mut(|cmd| app_command(cmd, version, hub.store.shared()));
            Ok(snapshot)
        })
        .await
    }
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: &'static str,
    retry_after: Option<u64>,
}
type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    fn new(status: StatusCode, code: &'static str) -> Self {
        Self {
            status,
            code,
            retry_after: None,
        }
    }

    fn retry_after(mut self, delay: Duration) -> Self {
        self.retry_after = Some(delay.as_secs() + u64::from(delay.subsec_nanos() != 0));
        self
    }

    fn busy() -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, "server_busy")
    }

    fn not_found() -> Self {
        Self::new(StatusCode::NOT_FOUND, "not_found")
    }
    fn internal() -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal_error")
    }
}

// Keep stored values and serialized payloads out of responses and error logs.
impl From<rusqlite::Error> for ApiError {
    fn from(_: rusqlite::Error) -> Self {
        Self::internal()
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(_: serde_json::Error) -> Self {
        Self::internal()
    }
}

impl From<uuid::Error> for ApiError {
    fn from(_: uuid::Error) -> Self {
        Self::internal()
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(err: anyhow::Error) -> Self {
        eprintln!("Storage or protocol error: {err}");
        Self::internal()
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response =
            (self.status, Json(serde_json::json!({ "error": self.code }))).into_response();
        response
            .extensions_mut()
            .insert(admin::ErrorCode(self.code));
        if let Some(seconds) = self.retry_after {
            response
                .headers_mut()
                .insert(axum::http::header::RETRY_AFTER, seconds.into());
        }
        response
    }
}

fn app_version(headers: &HeaderMap) -> u8 {
    match headers
        .get(PROTOCOL_HEADER)
        .and_then(|value| value.to_str().ok())
    {
        Some("8") => GAME_STOP_VERSION,
        Some("7") => GAME_START_VERSION,
        Some("6") => SOFTWARE_VERSION,
        Some("5") => LAUNCHER_EXIT_VERSION,
        _ => WINDOW_STATUS_VERSION,
    }
}

// Project only the response. The journal and idempotent retries retain the precise result.
fn app_command(cmd: &mut Command, version: u8, shared: bool) -> bool {
    if cmd.action.stop_product().is_some() && version < GAME_STOP_VERSION {
        return false;
    }
    if shared && cmd.action.start_product().is_some() && version < GAME_START_VERSION {
        return false;
    }
    if cmd.action == Action::SoftwareStatus && version < SOFTWARE_VERSION {
        return false;
    }
    if version < LAUNCHER_EXIT_VERSION {
        if cmd.action == Action::LauncherExit {
            return false;
        }
        if cmd.outcome == Some(Outcome::LauncherStopped) {
            cmd.state = link_protocol::CommandState::Unknown;
            cmd.outcome = Some(Outcome::WindowStateUnconfirmed);
            cmd.observed_at_ms = None;
        }
        if matches!(
            cmd.outcome,
            Some(
                Outcome::LaunchDisabled | Outcome::LauncherNotInstalled | Outcome::UpdateInProgress
            )
        ) {
            cmd.outcome = Some(Outcome::OccupancyUnknown);
        }
    }
    true
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectDevice {
    device_id: String,
}

#[derive(serde::Serialize)]
struct Selection {
    selected_device_id: Option<String>,
}

impl IntoResponse for Selection {
    fn into_response(self) -> Response {
        (
            [(axum::http::header::CACHE_CONTROL, "no-store")],
            Json(self),
        )
            .into_response()
    }
}

async fn interpret(
    State(app): State<App>,
    headers: HeaderMap,
    body: Result<
        Json<link_protocol::assistant::InterpretRequest>,
        axum::extract::rejection::JsonRejection,
    >,
) -> ApiResult<impl IntoResponse> {
    app.assistant_login(&headers).await?;
    let invalid = || ApiError::new(StatusCode::BAD_REQUEST, "invalid_assistant_request");
    let Json(request) = body.map_err(|_| invalid())?;
    // Calendar boundaries are calculated on the phone. Never log or echo an invalid body.
    if request.time_zone.is_empty()
        || request.time_zone.len() > 64
        || !request
            .time_zone
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_+-".contains(&b))
    {
        return Err(invalid());
    }
    use link_protocol::assistant::{shots, SOFTWARE_HEADER, SOFTWARE_VERSION};
    use link_server::assistant;
    let mut software = headers.get_all(SOFTWARE_HEADER).iter();
    let extended = match (software.next(), software.next()) {
        (None, None) => false,
        (Some(v), None) if v == SOFTWARE_VERSION => true,
        _ => return Err(invalid()),
    };
    let mut versions = headers.get_all(shots::HEADER).iter();
    let legacy: fn(&str) -> _ = match (versions.next(), versions.next()) {
        (None, None) => assistant::interpret,
        (Some(v), None) if v == shots::VERSION => assistant::interpret_with_aggregates,
        (Some(v), None) if v == shots::EXTENDED_VERSION => assistant::interpret_with_shots,
        _ => return Err(invalid()),
    };
    let reply = if extended {
        assistant::software::interpret(
            &request.message,
            app.software_interpreter.as_deref(),
            legacy,
        )
        .await
    } else {
        legacy(&request.message)
    };
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(reply),
    ))
}

async fn selected_device(State(app): State<App>, headers: HeaderMap) -> ApiResult<Selection> {
    let account = app.auth.owner(&headers).await?;
    app.with_hub(move |hub| {
        Ok(Selection {
            selected_device_id: hub.store.selected_device(&account)?,
        })
    })
    .await
}

async fn select_device(
    State(app): State<App>,
    headers: HeaderMap,
    body: Result<Json<SelectDevice>, axum::extract::rejection::JsonRejection>,
) -> ApiResult<Selection> {
    let account = app.auth.owner(&headers).await?;
    let Json(SelectDevice { device_id }) =
        body.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_device"))?;
    app.with_hub(move |hub| {
        if !hub.store.select_device(&account, &device_id)? {
            return Err(ApiError::not_found());
        }
        hub.changed(&account);
        Ok(Selection {
            selected_device_id: Some(device_id),
        })
    })
    .await
}

async fn clear_selection(State(app): State<App>, headers: HeaderMap) -> ApiResult<Selection> {
    let account = app.auth.owner(&headers).await?;
    app.with_hub(move |hub| {
        if hub.store.clear_selection(&account)? {
            hub.changed(&account);
        }
        Ok(Selection {
            selected_device_id: None,
        })
    })
    .await
}

async fn devices(State(app): State<App>, headers: HeaderMap) -> ApiResult<Response> {
    let owner = app.auth.owner(&headers).await?;
    let client_id = headers
        .get("client-id")
        .and_then(|id| id.to_str().ok())
        .map(str::to_owned);
    let mut response = Json(
        app.snapshot(owner, app_version(&headers), client_id)
            .await?,
    )
    .into_response();
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-store"),
    );
    if app.game_start && app.auth.shared_pc() && !app.window_controls_only {
        let advertised = if app_version(&headers) == GAME_STOP_VERSION
            || headers.get(GAME_STOP_HEADER).is_some_and(|v| v == "8")
        {
            GAME_STOP_VERSION
        } else {
            GAME_START_VERSION
        };
        response
            .headers_mut()
            .insert(PROTOCOL_HEADER, u16::from(advertised).into());
    }
    Ok(response)
}

async fn submit(
    State(app): State<App>,
    axum::Extension(attempt): axum::Extension<admin::Attempt>,
    headers: HeaderMap,
    Json(req): Json<SubmitCommand>,
) -> ApiResult<(StatusCode, Json<Command>)> {
    let owner = app.auth.owner(&headers).await?;
    let version = app_version(&headers);
    attempt.identity(&owner, &req, version);
    let stop = req.action.stop_product().is_some();
    if stop
        && (!app.auth.shared_pc()
            || !app.game_start
            || app.window_controls_only
            || version < GAME_STOP_VERSION)
    {
        return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
    }
    let confirmed = matches!(req.args, CommandArgs::Confirmed { .. });
    let start = version >= GAME_STOP_VERSION
        && app.auth.shared_pc()
        && req.action.start_product().is_some();
    if (stop && !confirmed) || (confirmed && !stop && !start) {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_args",
        ));
    }
    if req.action.start_product().is_some()
        && app.auth.shared_pc()
        && (!app.game_start || app.window_controls_only || version < GAME_START_VERSION)
    {
        return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
    }
    if matches!(req.action, Action::LauncherExit | Action::SoftwareStatus)
        && (!app.auth.shared_pc()
            || app.window_controls_only
            || version < LAUNCHER_EXIT_VERSION
            || (req.action == Action::SoftwareStatus && version < SOFTWARE_VERSION))
    {
        return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
    }
    let controller = if app.auth.first_pc() || app.auth.shared_pc() {
        Some(first_pc::Controller::verify(&app, &headers, &owner, &req, &attempt).await?)
    } else {
        None
    };
    let result = app
        .with_hub(move |hub| hub.submit(&owner, req, controller, attempt))
        .await;
    let mut cmd = result?;
    app_command(&mut cmd, version, app.auth.shared_pc());
    Ok((StatusCode::ACCEPTED, Json(cmd)))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct HistoryQuery {
    cursor: Option<String>,
    limit: Option<usize>,
}

async fn command_history(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<axum::extract::Query<HistoryQuery>, axum::extract::rejection::QueryRejection>,
) -> ApiResult<impl IntoResponse> {
    let owner = app.auth.owner(&headers).await?;
    let invalid = || ApiError::new(StatusCode::BAD_REQUEST, "invalid_page");
    let axum::extract::Query(HistoryQuery { cursor, limit }) = query.map_err(|_| invalid())?;
    let limit = limit.unwrap_or(20);
    if !(1..=100).contains(&limit) {
        return Err(invalid());
    }
    let version = app_version(&headers);
    let page = app
        .with_hub(move |hub| {
            if let Some(id) = &cursor {
                let mut cmd = hub.store.command(&owner, id)?.ok_or_else(invalid)?;
                if !app_command(&mut cmd, version, hub.store.shared()) {
                    return Err(invalid());
                }
            }
            Ok(hub
                .store
                .command_history(&owner, cursor.as_deref(), limit, version)?)
        })
        .await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(page),
    ))
}

async fn command(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult<impl IntoResponse> {
    let owner = app.auth.owner(&headers).await?;
    let detail = app
        .with_hub(move |hub| {
            let mut cmd = hub
                .store
                .command(&owner, &id)?
                .ok_or_else(ApiError::not_found)?;
            if !app_command(&mut cmd, app_version(&headers), hub.store.shared()) {
                return Err(ApiError::not_found());
            }
            hub.command_detail(cmd, &owner, &headers)
        })
        .await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(detail),
    ))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let auth = auth::Auth::load()?;
    let development = matches!(auth, auth::Auth::Development { .. });
    let bind = match env::var("LINK_BIND").as_deref() {
        Err(env::VarError::NotPresent) | Ok("127.0.0.1") => Ipv4Addr::LOCALHOST,
        Ok("0.0.0.0") if !development => Ipv4Addr::UNSPECIFIED,
        _ => anyhow::bail!("invalid bind address for this mode"),
    };
    let limits = Arc::new(limits::Limits::load(bind)?);
    let port: u16 = env::var("LINK_PORT").map_or(Ok(DEFAULT_PORT), |s| s.parse())?;
    let default_db = if auth.shared_pc() {
        "state/shared-pc.sqlite3"
    } else if auth.first_pc() {
        "state/first-pc.sqlite3"
    } else {
        "state/server.sqlite3"
    };
    let db_path = PathBuf::from(env::var_os("LINK_SERVER_DB").unwrap_or_else(|| default_db.into()));
    if let Some(parent) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent)?;
    }
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(db_path.with_added_extension("lock"))?;
    lock.try_lock()
        .context("another server is using this database")?;
    let dev_mode = if development {
        Some(match env::var("LINK_DEV_MODE").as_deref() {
            Err(env::VarError::NotPresent) | Ok("simulator") => AgentMode::Simulator,
            Ok("launcher") => AgentMode::Launcher,
            _ => anyhow::bail!("invalid LINK_DEV_MODE"),
        })
    } else {
        None
    };
    let db = Connection::open(&db_path)?;
    let mut store = if auth.shared_pc() {
        store::Store::open_shared(db)?
    } else if auth.first_pc() {
        store::Store::open_first_pc(db)?
    } else {
        store::Store::open(db, dev_mode)?
    };
    // Reject mixed read-only and deployment settings before pinning any builds.
    let admin = admin::Admin::load(&auth, bind, &db_path).await?;
    let catalog = deployments::Catalog::load(&store)?;
    if admin.as_ref().is_some_and(admin::Admin::resets_enabled) {
        store.enable_admin_resets()?;
    }
    let log = admin.as_ref().map(|a| a.log.clone()).unwrap_or_default();
    store.set_log(log.clone());
    store.recover(now_ms(), |_| false)?;
    let mut shared = shared_pc::Registrations::default();
    if auth.shared_pc() {
        shared.transitions = shared_pc::update_trial::Reservations::restore(&store)?;
    }
    let chat_sync = env::var("LINK_CHAT_SYNC").as_deref() == Ok("1");
    let requests = env::var("LINK_REPORT_REQUESTS").as_deref() == Ok("1");
    let chat_accounts = env::var_os("LINK_CHAT_ACCOUNTS_FILE")
        .map(fs::read)
        .transpose()?
        .map(|bytes| -> anyhow::Result<Arc<[[u8; 32]]>> {
            ensure!(
                chat_sync && requests && env::var_os("LINK_TRIAL_OWNER_FILE").is_none(),
                "DEV chat accounts require requests and exclude single-owner trials"
            );
            ensure!(
                match env::var_os("LINK_REPORT_KEY_FILE") {
                    None => env::var_os("LINK_REPORT_LIVE").is_none(),
                    Some(_) => env::var("LINK_REPORT_LIVE").as_deref() == Ok("1"),
                },
                "DEV relay requires both a key and LINK_REPORT_LIVE=1"
            );
            let (accounts, tail) = bytes.as_chunks::<32>();
            ensure!(
                !accounts.is_empty() && tail.is_empty(),
                "invalid DEV chat accounts"
            );
            Ok(Arc::from(accounts))
        })
        .transpose()?;
    let trial_owner = env::var_os("LINK_TRIAL_OWNER_FILE")
        .map(fs::read)
        .transpose()?
        .map(|bytes| {
            <[u8; 32]>::try_from(bytes).map_err(|_| anyhow::anyhow!("invalid trial owner"))
        })
        .transpose()?;
    ensure!(
        trial_owner.is_none() || chat_sync,
        "trial requires chat sync"
    );
    if chat_sync || requests {
        anyhow::ensure!(
            chat_sync
                && bind.is_loopback()
                && auth.shared_pc()
                && matches!(&auth, auth::Auth::Account { endpoint, .. }
                    if endpoint.host_str() == Some("127.0.0.1")
                    || ((trial_owner.is_some() || chat_accounts.is_some())
                        && endpoint.as_str() == auth::COMPANY_ACCOUNT_URL)),
            "chat trials require loopback shared-pc and local or restricted trial accounts"
        );
    }
    let mut reports = store::reports::Relay::load(
        &auth,
        trial_owner.is_some() || chat_accounts.is_some(),
        requests,
    )?;
    // The request inbox reads job progress even when the external relay is disabled.
    store.init_assistant(chat_sync, requests || reports.is_some())?;
    if let Some(accounts) = &chat_accounts {
        if !store.dev_report_relay_approved(accounts)? {
            reports = None;
        }
    }
    let window_controls_only = match env::var("LINK_WINDOW_CONTROLS_ONLY").as_deref() {
        Ok("1") => true,
        Err(env::VarError::NotPresent) => false,
        _ => anyhow::bail!("LINK_WINDOW_CONTROLS_ONLY must be 1 or unset"),
    };
    let app = App {
        software_interpreter: None,
        downloads: shared_pc::game_download::Settings::load(&auth, window_controls_only),
        reports,
        trial_owner,
        chat_accounts,
        chat_sync,
        report_requests: requests,
        log,
        hub: Arc::new(Mutex::new(Hub {
            store,
            sessions: HashMap::new(),
            pairings: Default::default(),
            registrations: Default::default(),
            shared,
            updates: HashMap::new(),
        })),
        auth: Arc::new(auth),
        app_sockets: Arc::new(Semaphore::new(8)),
        deployments_enabled: catalog.is_some(),
        game_start: env::var("LINK_GAME_START").as_deref() == Ok("1"),
        window_controls_only,
    };
    let router = if development {
        Router::new()
    } else if app.auth.shared_pc() {
        let routes = shared_pc::routes(&limits).route(
            "/v1/assistant",
            limits.route(Group::Assistant, post(interpret)),
        );
        let routes = if chat_sync {
            routes.merge(store::chats::routes(&limits, requests))
        } else {
            routes
        };
        let routes = if app.downloads.catalog {
            routes.merge(shared_pc::game_download::routes(&limits))
        } else {
            routes
        };
        #[cfg(debug_assertions)]
        let routes = if app.downloads.game_trial && bind.is_loopback() {
            let routes = routes.merge(shared_pc::game_trial::routes(&limits));
            if app.downloads.installer {
                routes.merge(shared_pc::game_download::install_routes(&limits))
            } else {
                routes
            }
        } else {
            routes
        };
        let routes = match &catalog {
            Some(catalog) => routes.merge(deployments::pc_routes(&limits, catalog.clone())),
            None => routes,
        };
        #[cfg(debug_assertions)]
        let routes = if bind.is_loopback() && env::var("LINK_TEST_UPDATE").as_deref() == Ok("1") {
            routes.merge(shared_pc::update_trial::routes(&limits))
        } else {
            routes
        };
        routes
    } else if app.auth.first_pc() {
        first_pc::routes(&limits)
    } else {
        Router::new()
            .route(
                "/v1/pairings",
                limits.route(Group::Create, post(pairing::create)),
            )
            .route(
                "/v1/pairings/approve",
                limits.route(Group::Approve, post(pairing::approve)),
            )
            .route(
                "/v1/pairings/exchange",
                limits.route(Group::Exchange, post(pairing::exchange)),
            )
            .route(
                "/v1/devices/{id}",
                limits.route(Group::Revoke, delete(pairing::revoke)),
            )
    }
    .route("/healthz", get(|| async { StatusCode::NO_CONTENT }))
    .route("/v1/devices", limits.route(Group::Read, get(devices)))
    .route(
        "/v1/selected-device",
        limits.route(Group::Read, get(selected_device)),
    )
    .route(
        "/v1/selected-device",
        limits.route(Group::Read, put(select_device)),
    )
    .route(
        "/v1/selected-device",
        limits.route(Group::Read, delete(clear_selection)),
    )
    .route(
        "/v1/commands",
        limits.route(Group::Submit, post(submit)).route_layer(
            axum::middleware::from_fn_with_state(app.log.clone(), admin::trace),
        ),
    )
    .route(
        "/v1/commands",
        limits.route(Group::Read, get(command_history)),
    )
    .route("/v1/commands/{id}", limits.route(Group::Read, get(command)))
    .route(
        "/v1/app/events",
        limits.route(Group::AppSocket, get(sockets::app_events)),
    )
    .route(
        "/v1/agent",
        limits.route(Group::AgentSocket, get(sockets::agent)),
    )
    .layer(axum::extract::DefaultBodyLimit::max(4096))
    .merge(store::reports::routes(&limits))
    .with_state(app.clone());
    let listener = tokio::net::TcpListener::bind((bind, port)).await?;
    println!("Link server listening on http://{}", listener.local_addr()?);
    if let Some(admin) = admin {
        admin.serve(app.clone(), db_path, listener.local_addr()?.port(), catalog)?;
    }
    if app.auth.controller_key().is_some() {
        tokio::spawn(controllers::notify(app.clone()));
    }
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(1));
        loop {
            tick.tick().await;
            limits.expire(Instant::now());
            let _ = app.with_hub(|hub| Ok(hub.maintain(now_ms())?)).await;
        }
    });
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
