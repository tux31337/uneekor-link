use super::*;
use link_protocol::game_download::{
    release_product, trial_target, InstallTarget, Job, OfferState, Phase, QueueItem, Reply,
    Request, AIMY_SETUP, AIMY_SETUP_CAPABILITY, AIMY_SETUP_TOTAL, AIMY_UPDATE,
    AIMY_UPDATE_CAPABILITY, AIMY_UPDATE_TOTAL, AIMY_VERSION, CALL_MS, CAPABILITY,
    DETAILS_CAPABILITY, FIXTURE_SETUP, FIXTURE_TOTAL, FIXTURE_UPDATE, GAMEDAY_SETUP,
    GAMEDAY_SETUP_CAPABILITY, GAMEDAY_SETUP_TOTAL, MAX_QUEUE, MAX_TOTAL, PRODUCT_CAPABILITY,
    QUEUE_CAPABILITY, REFINE_CAPABILITY, REFINE_PLUS_SETUP, REFINE_SETUP, REFINE_SETUP_CAPABILITY,
    REFINE_SETUP_TOTAL, REFINE_TOTAL, REFINE_UPDATE, RELEASE, TOTAL, UPDATE_DISABLED, VERSION,
    VIEW_CAPABILITY, VIEW_SETUP, VIEW_TOTAL,
};
#[cfg(debug_assertions)]
use link_protocol::game_download::{INSTALL_CAPABILITY, TRIAL_CAPABILITY};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

fn supports(headers: &HeaderMap, capability: &str) -> bool {
    headers.get(capability).is_some_and(|v| v == "1")
}

#[derive(Clone, Copy, Default)]
struct Aimy {
    setup: bool,
    update: bool,
}

impl Aimy {
    fn negotiate(self, headers: &HeaderMap, products: bool) -> Self {
        Self {
            setup: products && self.setup && supports(headers, AIMY_SETUP_CAPABILITY),
            update: products && self.update && supports(headers, AIMY_UPDATE_CAPABILITY),
        }
    }
}

// Routes and Agent sessions must use the same settings for the lifetime of the server.
#[derive(Clone, Copy, Default)]
pub struct Settings {
    pub catalog: bool,
    aimy: Aimy,
    refine: bool,
    refine_setup: bool,
    view: bool,
    gameday: bool,
    #[cfg(debug_assertions)]
    pub game_trial: bool,
    #[cfg(debug_assertions)]
    pub installer: bool,
    #[cfg(debug_assertions)]
    product_trial: bool,
}

impl Settings {
    pub fn load(auth: &auth::Auth, window_controls_only: bool) -> Self {
        let enabled = |name| env::var(name).as_deref() == Ok("1");
        let catalog = auth.shared_pc() && !window_controls_only && enabled("LINK_GAME_DOWNLOAD");
        #[cfg(debug_assertions)]
        let game_trial = game_trial::enabled(auth);
        Self {
            catalog,
            aimy: Aimy {
                setup: catalog && enabled("LINK_AIMY_SETUP"),
                update: catalog && enabled("LINK_AIMY_UPDATE"),
            },
            refine: catalog && enabled("LINK_REFINE_UPDATE"),
            refine_setup: catalog && enabled("LINK_REFINE_SETUP"),
            view: catalog && enabled("LINK_VIEW_SETUP"),
            gameday: catalog && enabled("LINK_GAMEDAY_SETUP"),
            #[cfg(debug_assertions)]
            game_trial,
            #[cfg(debug_assertions)]
            installer: game_trial && !window_controls_only && enabled("LINK_TEST_LAUNCHER_INSTALL"),
            #[cfg(debug_assertions)]
            product_trial: game_trial && enabled("LINK_TEST_PRODUCT_INSTALL"),
        }
    }

    pub fn negotiate(&self, headers: &HeaderMap) -> Option<Pending> {
        if !headers.get(CAPABILITY).is_some_and(|v| v == VERSION) {
            return None;
        }
        let has = |name| supports(headers, name);
        // Test installers must never advertise normal product installs on the same session.
        #[cfg(debug_assertions)]
        if self.installer {
            return Some(Pending {
                installer: has(INSTALL_CAPABILITY),
                ..Pending::default()
            });
        }
        let products = self.catalog && has(PRODUCT_CAPABILITY);
        #[cfg(debug_assertions)]
        if products && self.product_trial && has(TRIAL_CAPABILITY) {
            return Some(Pending {
                products,
                queue: has(QUEUE_CAPABILITY),
                details: has(DETAILS_CAPABILITY),
                trial: true,
                ..Pending::default()
            });
        }
        Some(Pending {
            products,
            aimy: self.aimy.negotiate(headers, products),
            queue: products && has(QUEUE_CAPABILITY),
            details: products && has(DETAILS_CAPABILITY),
            refine: self.refine && has(REFINE_CAPABILITY),
            refine_setup: self.refine_setup && has(REFINE_SETUP_CAPABILITY),
            view: self.view && has(VIEW_CAPABILITY),
            gameday: self.gameday && has(GAMEDAY_SETUP_CAPABILITY),
            ..Pending::default()
        })
    }
}

#[derive(Default)]
pub struct Pending {
    aimy: Aimy,
    pub calls: HashMap<Uuid, oneshot::Sender<Reply>>,
    pub installer: bool,
    refine: bool,
    refine_setup: bool,
    view: bool,
    gameday: bool,
    products: bool,
    details: bool,
    trial: bool,
    pub(crate) queue: bool,
    // Set only by a negotiated snapshot of the native owner's local file queue.
    // It confers no install permission and vanishes on Agent disconnect.
    pc_files: Vec<Uuid>,
    intents: HashMap<Uuid, (InstallTarget, ControllerActor, management::Access)>,
}

impl Pending {
    fn remember(
        &mut self,
        target: InstallTarget,
        actor: ControllerActor,
        access: management::Access,
    ) {
        // A PC can have at most one live intent per logical product.
        self.intents.retain(|_, (previous, _, _)| {
            release_product(&previous.release_id) != release_product(&target.release_id)
        });
        self.intents.insert(target.job_id, (target, actor, access));
    }

    pub fn can_install(&self) -> bool {
        self.installer
            || self.aimy.setup
            || self.aimy.update
            || self.refine
            || self.refine_setup
            || self.view
            || self.gameday
            || self.trial
    }

    pub fn decide(
        &mut self,
        db: &store::Store,
        device: &str,
        owner: &str,
        target: &InstallTarget,
        now: i64,
        access: Option<&management::Access>,
    ) -> ApiResult<bool> {
        let enabled = if self.trial {
            trial_target(&target.release_id).is_some()
        } else {
            match target.release_id.as_str() {
                AIMY_SETUP => self.aimy.setup,
                AIMY_UPDATE => self.aimy.update,
                REFINE_UPDATE => self.refine,
                REFINE_SETUP | REFINE_PLUS_SETUP => self.refine_setup,
                VIEW_SETUP => self.view,
                GAMEDAY_SETUP => self.gameday,
                FIXTURE_UPDATE | FIXTURE_SETUP => self.installer,
                _ => false,
            }
        };
        if !enabled || self.intents.get(&target.job_id).map(|x| &x.0) != Some(target) {
            return Ok(false);
        }
        let (_, actor, issued) = self.intents.remove(&target.job_id).unwrap();
        if access != Some(&issued) {
            return Ok(false);
        }
        if actor.authorize(db).is_err()
            || !db.owns(owner, device)?
            || !db.can_control(&actor.account, device)?
        {
            return Ok(false);
        }
        let (phone, _) =
            db.diagnostic_target(&actor.account, &actor.phone, &actor.client_id, device)?;
        let Some(phone) = phone else {
            return Ok(false);
        };
        Ok(db.permit_game_install(device, &phone, target, now)?)
    }
}

#[cfg(debug_assertions)]
pub fn install_routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new().route(
        "/v1/devices/{device}/gameday-install",
        limits
            .route(
                Group::Read,
                get(|State(app), Path(device), headers: HeaderMap| {
                    forward(app, device, headers, None, true, false)
                }),
            )
            .merge(limits.route(
                Group::Submit,
                post(
                    |State(app), Path(device), headers: HeaderMap, Json(request)| {
                        forward(app, device, headers, Some(request), true, false)
                    },
                ),
            )),
    )
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new().route(
        "/v1/devices/{device}/gameday-update",
        limits
            .route(Group::Read, get(status))
            .merge(limits.route(Group::Submit, post(control))),
    )
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Options {
    catalog: Option<bool>,
}

async fn status(
    State(app): State<App>,
    Path(device): Path<String>,
    headers: HeaderMap,
    axum::extract::Query(options): axum::extract::Query<Options>,
) -> ApiResult<Json<Value>> {
    forward(
        app,
        device,
        headers,
        None,
        false,
        options.catalog.unwrap_or_default(),
    )
    .await
}

async fn control(
    State(app): State<App>,
    Path(device): Path<String>,
    headers: HeaderMap,
    axum::extract::Query(options): axum::extract::Query<Options>,
    Json(request): Json<Request>,
) -> ApiResult<Json<Value>> {
    forward(
        app,
        device,
        headers,
        Some(request),
        false,
        options.catalog.unwrap_or_default(),
    )
    .await
}

fn valid(job: &Job) -> bool {
    !job.job_id.is_nil()
        && release_product(&job.release_id).is_some()
        && (1..=MAX_TOTAL).contains(&job.total)
        && (job.release_id != RELEASE || job.total == TOTAL)
        && job.received <= job.total
        && (1..=i64::MAX as u64).contains(&job.seq)
        && job.starts == 0
        && job.version.is_none()
        && match job.phase {
            Phase::Downloaded => {
                job.received == job.total && job.reason.as_deref() == Some("hash_unverified")
            }
            Phase::Verifying => job.received == job.total && job.reason.is_none(),
            Phase::Stopped => matches!(
                job.reason.as_deref(),
                Some(
                    "canceled"
                        | "file_corrupt"
                        | "check_failed"
                        | "release_changed"
                        | "not_installed"
                        | "license_required"
                        | "disk_full"
                        | "session_ended"
                        | "occupancy_unknown"
                        | "session_locked"
                        | "simulator_busy"
                        | "update_in_progress"
                        | "state_changed"
                )
            ),
            Phase::Queued | Phase::Downloading | Phase::Interrupted | Phase::Paused => {
                job.received < job.total && job.reason.is_none()
            }
            _ => false,
        }
}

fn valid_install(job: &Job, catalog: bool) -> bool {
    let (total, version) = if catalog {
        match job.release_id.as_str() {
            AIMY_SETUP => (AIMY_SETUP_TOTAL, AIMY_VERSION),
            AIMY_UPDATE => (AIMY_UPDATE_TOTAL, AIMY_VERSION),
            REFINE_UPDATE => (REFINE_TOTAL, "2.4.3"),
            REFINE_SETUP | REFINE_PLUS_SETUP => (REFINE_SETUP_TOTAL, "2.4.3"),
            VIEW_SETUP => (VIEW_TOTAL, "2026.7.30"),
            GAMEDAY_SETUP => (GAMEDAY_SETUP_TOTAL, "2026.11.9"),
            _ => return false,
        }
    } else {
        if !matches!(job.release_id.as_str(), FIXTURE_UPDATE | FIXTURE_SETUP) {
            return false;
        }
        (FIXTURE_TOTAL, "2026.11.9")
    };
    valid_installed_target(job, total, version)
}

fn valid_installed_target(job: &Job, total: u64, version: &str) -> bool {
    let full = job.received == total;
    !job.job_id.is_nil()
        && job.total == total
        && job.received <= job.total
        && (1..=i64::MAX as u64).contains(&job.seq)
        && job.starts <= 1
        && (job.starts == 0 || full)
        && match job.phase {
            Phase::Completed => {
                job.starts == 1 && job.version.as_deref() == Some(version) && job.reason.is_none()
            }
            _ if job.version.is_some() => false,
            Phase::Installing | Phase::Checking => job.starts == 1 && job.reason.is_none(),
            Phase::Verifying => full && job.starts == 0 && job.reason.is_none(),
            Phase::InstallWait => full && job.starts == 0 && job.reason.is_none(),
            Phase::Queued | Phase::Downloading | Phase::Paused | Phase::Interrupted => {
                (!full || job.phase != Phase::Downloading)
                    && job.starts == 0
                    && job.reason.is_none()
            }
            Phase::Stopped | Phase::Failed | Phase::RepairRequired => {
                if job.reason.as_deref() == Some(UPDATE_DISABLED) {
                    return job.release_id == FIXTURE_UPDATE
                        && matches!(
                            (&job.phase, job.starts),
                            (Phase::Stopped, 0) | (Phase::Failed, 1)
                        );
                }
                (job.phase != Phase::Stopped || job.starts == 0)
                    && (job.phase != Phase::Failed || job.starts == 1)
                    && matches!(
                        job.reason.as_deref(),
                        Some(
                            "canceled"
                                | "permit_denied"
                                | "interrupted"
                                | "file_corrupt"
                                | "permission_denied"
                                | "check_failed"
                                | "state_changed"
                                | "update_in_progress"
                                | "repair_required"
                                | "not_installed"
                                | "already_installed"
                                | "terms_required"
                                | "prerequisites_required"
                                | "firewall_required"
                                | "session_ended"
                                | "license_required"
                                | "session_locked"
                                | "occupancy_unknown"
                                | "simulator_busy"
                                | "disk_full"
                                | "release_changed"
                                | "file_in_use"
                                | "user_registration"
                                | "installed_files"
                                | "publisher_missing"
                                | "installer_failed"
                                | "reboot_required"
                                | "permit_unconfirmed"
                        )
                    )
            }
            Phase::Downloaded => false,
        }
}

async fn receive(rx: oneshot::Receiver<Reply>) -> ApiResult<Reply> {
    tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| ApiError::new(StatusCode::GATEWAY_TIMEOUT, "download_timeout"))?
        .map_err(|_| ApiError::new(StatusCode::CONFLICT, "device_offline"))
}

fn valid_batch(items: &[QueueItem]) -> bool {
    let mut keys = std::collections::HashSet::new();
    let mut products = std::collections::HashSet::new();
    (1..=MAX_QUEUE).contains(&items.len())
        && items.iter().all(|i| {
            (i.action == "start") == (items[0].action == "start")
                && !i.request_key.is_nil()
                && keys.insert(i.request_key)
                && release_product(&i.release_id).is_some_and(|p| products.insert(p))
                && (i.action == "start"
                    || (matches!(i.action.as_str(), "setup" | "update")
                        && i.release_id.contains(&format!("-release-{}-", i.action))))
        })
}

fn valid_queue_job(job: &Job, install: bool, trial: bool) -> bool {
    if trial {
        trial_target(&job.release_id).is_some_and(|(total, version)| {
            job.total == total
                && if install {
                    valid_installed_target(job, total, version)
                } else {
                    valid(job)
                }
        })
    } else if install {
        valid_install(job, true)
    } else {
        valid(job)
    }
}

async fn forward(
    app: App,
    device: String,
    headers: HeaderMap,
    request: Option<Request>,
    install: bool,
    catalog: bool,
) -> ApiResult<Json<Value>> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    let version = app_version(&headers);
    let expected = policy::expected(&headers)?;
    let client_supports = |name| catalog && supports(&headers, name);
    let client_products = client_supports(PRODUCT_CAPABILITY);
    let client_queue =
        client_products && version >= GAME_START_VERSION && client_supports(QUEUE_CAPABILITY);
    let batch = match &request {
        Some(Request::Enqueue { items }) if client_queue && valid_batch(items) => items.clone(),
        Some(Request::Enqueue { .. }) => return Err(conflict()),
        _ => Vec::new(),
    };
    let resume = matches!(request, Some(Request::Resume { .. }));
    let client_aimy = Aimy {
        setup: client_products && client_supports(AIMY_SETUP_CAPABILITY),
        update: client_products && client_supports(AIMY_UPDATE_CAPABILITY),
    };
    let client_details = client_products && client_supports(DETAILS_CAPABILITY);
    let client_updates = client_supports(REFINE_CAPABILITY);
    let client_setup = client_supports(VIEW_CAPABILITY);
    let client_refine_setup = client_supports(REFINE_SETUP_CAPABILITY);
    let client_gameday = client_supports(GAMEDAY_SETUP_CAPABILITY);
    let setup = matches!(request, Some(Request::Setup { .. }));
    let control = request.is_some();
    let update = matches!(request, Some(Request::Update { .. }));
    let control_job = match &request {
        Some(
            Request::Pause { job_id, .. }
            | Request::Resume { job_id, .. }
            | Request::Cancel { job_id, .. },
        ) => Some(*job_id),
        _ => None,
    };
    let (key, release) = match &request {
        Some(
            Request::Setup {
                request_key,
                release_id,
            }
            | Request::Update {
                request_key,
                release_id,
            }
            | Request::Start {
                request_key,
                release_id,
            },
        ) => (Some(*request_key), Some(release_id.clone())),
        _ => (None, None),
    };
    let dispatch = |request: Option<Request>, retry: Option<(Uuid, Uuid, Uuid)>| {
        let device = device.clone();
        let actor = actor.clone();
        let batch = batch.clone();
        app.with_hub(move |hub| {
            actor.authorize(&hub.store)?;
            if !hub.store.owns(&actor.account, &device)? &&
                (install || version < GAME_STOP_VERSION ||
                 !hub.store.can_control(&actor.account, &device)?) {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
            }
            if matches!(&request, Some(Request::Setup { request_key, .. } | Request::Update { request_key, .. })
                if !catalog || install || request_key.is_nil()) {
                return Err(ApiError::new(StatusCode::CONFLICT, "release_changed"));
            }
            if matches!(&request, Some(Request::Start { release_id, request_key }) if request_key.is_nil() ||
                if install { !matches!(release_id.as_str(), FIXTURE_SETUP | FIXTURE_UPDATE) } else if catalog { release_product(release_id).is_none() } else { release_id != RELEASE }) {
                return Err(ApiError::new(StatusCode::CONFLICT, "release_changed"));
            }
            let replay = key.map(|key| hub.store.game_replay(&device, key)).transpose()?.flatten();
            if let Some(Request::Pause { seq, .. } | Request::Resume { seq, .. }) = &request {
                if !(1..=i64::MAX as u64).contains(seq) {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
            }
            let mut replayed = Vec::new();
            for item in &batch {
                if let Some(job) = hub.store.game_replay(&device,item.request_key)? {
                    replayed.push(job);
                }
            }
            if !replayed.is_empty() && replayed.len()!=batch.len() { return Err(conflict()); }
            let now = now_ms();
            hub.maintain(now)?;
            hub.shared.transitions.allow_command(&device)?;
            let session = hub.sessions.get_mut(&device)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
            if !hub.store.owns(&session.owner, &device)? { return Err(conflict()); }
            let instance = session.current_window(now).and_then(|w| w.control?.instance)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "launcher_unavailable"))?;
            let stamp = policy::rights(&hub.store, &device, &actor.account)?.stamp(session);
            let needs_install = install || setup || update || batch.iter().any(|item|item.action != "start") || control_job
                .map(|job| hub.store.install_intent(&device, job)).transpose()?.unwrap_or(false);
            let decision = if expected.is_some_and(|v| v != stamp) {
                Err(policy::stale())
            } else {
                session.transfer_access(&hub.store, &device, &actor.account, version, now, needs_install)
            };
            if replayed.is_empty() {
                let mut denied = None;
                for i in &batch {
                    let item_access = if expected.is_some_and(|v|v!=stamp) { Err(policy::stale()) }
                        else { session.transfer_access(&hub.store,&device,&actor.account,version,now,i.action!="start") };
                    if let Err(error) = policy::check_request(&hub.store,&device,&actor.account,Some(i.request_key),item_access) {
                        denied = Some(error);
                    }
                }
                if let Some(error) = denied { return Err(error); }
            }
            let access = policy::check_request(
                &hub.store, &device, &actor.account, key.filter(|_| replay.is_none()), decision,
            )?;
            if let Some(job) = control_job {
                if actor.account != session.owner
                    && hub.store.transfer_actor(&device, job)?.as_deref() != Some(&actor.account) {
                    return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
                }
            }
            if install && access.grant.is_some() {
                return Err(ApiError::new(StatusCode::CONFLICT, "account_mismatch"));
            }
            // A committed grant wins even while the phone still sees verifying.
            // Older downloads without a server row remain controllable on the PC.
            if let Some(job) = control_job {
                if job.is_nil() || hub.store.game_install_permitted(&device, job)? {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
            }
            if let Some(Request::Resume { job_id, .. }) = &request {
                let pc_file = client_queue && actor.account == session.owner && access.grant.is_none() &&
                    session.downloads.as_ref().is_some_and(|p| p.queue && p.pc_files.contains(job_id)) &&
                    !hub.store.queue_job(&device,*job_id)?;
                if !pc_file && access.permit.is_some() && !hub.store.transfer_authorized(&device, *job_id, access.grant.as_deref())? {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
            }
            let pending = session.downloads.as_mut().filter(|p| !install || p.installer)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?;
            let refine = pending.refine && client_updates;
            let view = pending.view && client_setup;
            let gameday = pending.gameday && client_gameday;
            let refine_setup = pending.refine_setup && client_refine_setup;
            let products = pending.products && client_products;
            let aimy = Aimy {
                setup: pending.aimy.setup && client_aimy.setup,
                update: pending.aimy.update && client_aimy.update,
            };
            let details = pending.details && client_details;
            let trial = pending.trial && products;
            if (pending.trial && !trial) || (!products &&
                matches!(&request, Some(Request::Start {release_id, ..}) if release_id.starts_with("aimy-"))) {
                return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
            }
            let queue = pending.queue && client_queue && products && session.version >= GAME_START_VERSION;
            if let Some(job) = control_job {
                if hub.store.queue_job(&device,job)? {
                    if !queue || hub.store.transfer_actor(&device,job)?.as_deref() != Some(&actor.account) { return Err(conflict()); }
                    if resume && needs_install {
                        let (phone,_) = hub.store.diagnostic_target(&actor.account,&actor.phone,&actor.client_id,&device)?;
                        if !hub.store.queue_controller(&device,job,&phone.ok_or_else(denied)?,access.grant.as_deref())? {
                            return Err(conflict());
                        }
                    }
                }
            }
            let supported = match &request {
                Some(Request::Enqueue{items}) => queue && items.iter().all(|item| {
                    if trial { return trial_target(&item.release_id).is_some(); }
                    item.action == "start" || match item.release_id.as_str() {
                        VIEW_SETUP=>view, GAMEDAY_SETUP=>gameday, REFINE_SETUP | REFINE_PLUS_SETUP=>refine_setup,
                        REFINE_UPDATE=>refine, AIMY_SETUP=>aimy.setup, AIMY_UPDATE=>aimy.update, _=>false
                    }
                }),
                Some(Request::Setup { release_id, .. } | Request::Update { release_id, .. }) if trial => {
                    trial_target(release_id).is_some() && setup == release_id.contains("-setup-")
                }
                Some(Request::Setup { release_id, .. }) => match release_id.as_str() {
                    AIMY_SETUP => aimy.setup,
                    VIEW_SETUP => view,
                    GAMEDAY_SETUP => gameday,
                    REFINE_SETUP | REFINE_PLUS_SETUP => refine_setup,
                    _ => return Err(ApiError::new(StatusCode::CONFLICT, "release_changed")),
                },
                Some(Request::Update { release_id, .. }) if release_id == REFINE_UPDATE => refine,
                Some(Request::Update { release_id, .. }) if release_id == AIMY_UPDATE => aimy.update,
                Some(Request::Update { .. }) => return Err(ApiError::new(StatusCode::CONFLICT, "release_changed")),
                _ => true,
            };
            if !supported {
                return Err(ApiError::new(StatusCode::CONFLICT, "unsupported_action"));
            }
            let setup_job = pending.intents.values().find_map(|(target, owner, _)| {
                (!queue && gameday && !control && owner == &actor && target.release_id == GAMEDAY_SETUP
                    && target.instance == instance && target.session == session.id).then_some(target.job_id)
            });
            if let Some((agent, launcher, job)) = retry {
                if agent != session.id || launcher != instance || setup_job != Some(job)
                    || !hub.store.verifying_game_setup(&device, job)? {
                    return Err(ApiError::new(StatusCode::CONFLICT, "launcher_unavailable"));
                }
            }
            let pending = &mut pending.calls;
            pending.retain(|_, tx| !tx.is_closed());
            if pending.len() >= 8 { return Err(ApiError::busy()); }
            let call_id = Uuid::new_v4();
            let tag = Sha256::digest(format!("{call_id}\n{}", actor.account));
            let (tx, rx) = oneshot::channel();
            // Reserve space first so a full queue cannot record a cancellation
            // we already know cannot be sent. Commit before the PC sees it.
            let slot = session.outbound.try_reserve().map_err(|_| ApiError::busy())?;
            if let Some(Request::Cancel { request_key, job_id }) = &request {
                if request_key.is_nil() {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
                if !hub.store.record_game_cancel(&device, *job_id, *request_key, install)? && install {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
            }
            slot.send(FromServer::GameDownload {
                management: access.permit.clone(),
                call_id, device_id: device.clone(), instance, requester_tag: format!("{tag:x}"),
                expires_at_ms: now + CALL_MS, request, review_supported: true, catalog: catalog.then_some(true), replay_job_id: replay.or_else(||replayed.first().copied()),
                queue_owner: queue.then(||format!("{:x}",Sha256::digest(format!("queue:{device}\n{}",actor.account)))),
                queue_session: queue.then_some(session.id),
                install_session: install.then_some(session.id),
                product_catalog: products.then_some(true),
                download_details: details.then_some(true),
                trial_session: trial.then_some(session.id),
                update_session: refine.then_some(session.id),
                setup_session: view.then_some(session.id),
                gameday_setup_session: gameday.then_some(session.id),
                refine_setup_session: refine_setup.then_some(session.id),
                aimy_setup_session: aimy.setup.then_some(session.id),
                aimy_update_session: aimy.update.then_some(session.id),
            });
            pending.insert(call_id, tx);
            Ok((session.id, instance, replay, refine, view, gameday, refine_setup, aimy, products, trial, setup_job, access, needs_install, stamp, queue, replayed, rx))
        })
    };

    let (
        id,
        instance,
        replay,
        refine,
        view,
        gameday,
        refine_setup,
        aimy,
        products,
        trial,
        setup_job,
        access,
        needs_install,
        stamp,
        negotiated,
        replayed,
        rx,
    ) = dispatch(request, None).await?;
    let mut result = receive(rx).await?;
    // The single WPF pipe can be busy while the worker verifies the retained files.
    // Only repeat a read from the same phone before the grant. Never replay a control.
    if let Some(job) = setup_job.filter(|_| {
        result.error.as_deref() == Some("unavailable") && result.job.is_none() && !result.new_job
    }) {
        let (.., rx) = dispatch(None, Some((id, instance, job))).await?;
        result = receive(rx).await?;
        if result.error.is_none() && result.job.as_ref().map(|j| j.job_id) != Some(job) {
            return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
        }
    }
    app.with_hub(move |hub| {
        actor.authorize(&hub.store)?;
        if !hub.store.can_control(&actor.account, &device)?
            || !hub.sessions.get(&device).is_some_and(|s| {
                s.id == id
                    && s.current_window(now_ms()).and_then(|w| w.control?.instance)
                        == Some(instance)
            })
        {
            return Err(conflict());
        }
        if (control
            && policy::rights(&hub.store, &device, &actor.account)?.stamp(&hub.sessions[&device])
                != stamp)
            || hub.sessions[&device].transfer_access(
                &hub.store,
                &device,
                &actor.account,
                version,
                now_ms(),
                needs_install,
            )? != access
        {
            return Err(conflict());
        }
        if let Some(error) = result.error {
            let code = match error.as_str() {
                "account_mismatch" => "account_mismatch",
                "request_key_conflict" => "request_key_conflict",
                "state_changed" => "state_changed",
                "disk_full" => "disk_full",
                "session_locked" => "session_locked",
                "simulator_busy" => "simulator_busy",
                "occupancy_unknown" => "occupancy_unknown",
                "update_in_progress" => "update_in_progress",
                "unsupported_action" => "unsupported_action",
                _ => "launcher_unavailable",
            };
            return Err(ApiError::new(StatusCode::CONFLICT, code));
        }
        // The first downloading snapshot can also be returned to a different key.
        // Only a new installation can arm install-and-play on the requesting screen.
        if control_job.is_some_and(|id| result.job.as_ref().is_some_and(|job| job.job_id != id))
            || ((setup || update) && !result.new_job && replay.is_none())
        {
            return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
        }
        let queue = negotiated && result.queue.is_some();
        if (!queue && !result.pc_files.is_empty())
            || (!negotiated && result.queue.is_some())
            || (!batch.is_empty() && !queue)
            || (!queue
                && result
                    .job
                    .as_ref()
                    .is_some_and(|j| matches!(j.phase, Phase::Queued | Phase::InstallWait)))
            || (!batch.is_empty() && result.new_job != replayed.is_empty())
        {
            return Err(conflict());
        }
        let offered = |product: &str, state: OfferState, release: &str| {
            result.catalog.as_ref().is_some_and(|c| {
                c.products.iter().any(|p| {
                    p.product == product
                        && p.state == state
                        && p.release_id.as_deref() == Some(release)
                        && p.storage.as_ref().is_none_or(|storage| match release {
                            AIMY_SETUP => storage.total == AIMY_SETUP_TOTAL,
                            AIMY_UPDATE => storage.total == AIMY_UPDATE_TOTAL,
                            _ => true,
                        })
                })
            })
        };
        let invalid_trial = trial
            && (result.catalog.as_ref().is_none_or(|c| {
                c.products.len() != link_protocol::game_download::PRODUCTS.len()
                    || c.products
                        .iter()
                        .filter_map(|o| o.release_id.as_deref())
                        .any(|r| trial_target(r).is_none())
                    || (result.new_job
                        && batch.is_empty()
                        && !c
                            .products
                            .iter()
                            .any(|o| o.release_id.is_some() && o.release_id == release))
            }) || result.setup_release.is_some()
                || result.gameday_setup_release.is_some()
                || result.refine_setup_release.is_some()
                || result.refine_setup_blocked.is_some()
                || result.update_release.is_some());
        if invalid_trial
            || result.catalog.as_ref().is_some_and(|c| {
                !catalog
                    || !c.valid()
                    || (!products && c.products.iter().any(|o| o.product == "aimy"))
            })
            || result.aimy_setup_release.as_deref().is_some_and(|r| {
                !aimy.setup || r != AIMY_SETUP || !offered("aimy", OfferState::Setup, r)
            })
            || result.aimy_update_release.as_deref().is_some_and(|r| {
                !aimy.update || r != AIMY_UPDATE || !offered("aimy", OfferState::Update, r)
            })
            // Never create an install intent from a staging-only PC reply.
            || (result.new_job && !trial && (setup || update) && match release.as_deref() {
                Some(AIMY_SETUP) => result.aimy_setup_release != release,
                Some(AIMY_UPDATE) => result.aimy_update_release != release,
                _ => false,
            })
            || result.update_release.as_deref().is_some_and(|r| {
                !refine || r != REFINE_UPDATE || !offered("refine_plus", OfferState::Update, r)
            })
            || result
                .setup_release
                .as_deref()
                .is_some_and(|r| !view || r != VIEW_SETUP || !offered("view", OfferState::Setup, r))
            || result.gameday_setup_release.as_deref().is_some_and(|r| {
                !gameday || r != GAMEDAY_SETUP || !offered("gameday", OfferState::Setup, r)
            })
            || result.refine_setup_release.as_deref().is_some_and(|r| {
                !refine_setup
                    || result.update_release.is_some()
                    || match r {
                        REFINE_PLUS_SETUP => !offered("refine_plus", OfferState::Setup, r),
                        REFINE_SETUP => {
                            !offered("refine", OfferState::Setup, r)
                                && !offered("refine", OfferState::Update, r)
                        }
                        _ => true,
                    }
            })
            || (result.refine_setup_blocked.is_some()
                && (!refine_setup
                    || result.refine_setup_release.is_some()
                    || result.update_release.is_some()
                    || !result.catalog.as_ref().is_some_and(|c| {
                        c.products.iter().any(|o| {
                            matches!(o.product.as_str(), "refine" | "refine_plus")
                                && o.version.as_deref() == Some("2.4.3")
                                && (o.state == OfferState::Downloaded
                                    || matches!(
                                        o.release_id.as_deref(),
                                        Some(REFINE_SETUP | REFINE_PLUS_SETUP)
                                    ))
                        })
                    })))
            || (result.new_job
                && setup
                && !trial
                && matches!(release.as_deref(), Some(REFINE_SETUP | REFINE_PLUS_SETUP))
                && result.refine_setup_release != release)
            || (control && batch.is_empty() && result.job.is_none())
            || (install
                && !matches!(
                    result.install_release.as_deref(),
                    Some(FIXTURE_UPDATE | FIXTURE_SETUP)
                ))
            || (!install && result.install_release.is_some())
            || (result.new_job && batch.is_empty() && (key.is_none() || replay.is_some()))
            || replay.is_some_and(|id| result.job.as_ref().map(|job| job.job_id) != Some(id))
            || result.job.as_ref().is_some_and(|job| {
                release.as_ref().is_some_and(|id| *id != job.release_id)
                    || (!products && job.release_id.starts_with("aimy-"))
                    || if install {
                        !valid_install(job, false)
                            || result.install_release.as_deref() != Some(&job.release_id)
                    } else if trial {
                        !trial_target(&job.release_id).is_some_and(|(total, version)| {
                            job.total == total
                                && (valid_installed_target(job, total, version)
                                    || (!setup && !update && valid(job)))
                        })
                    } else if update
                        || setup
                        || (catalog
                            && matches!(
                                job.release_id.as_str(),
                                REFINE_UPDATE
                                    | AIMY_SETUP
                                    | AIMY_UPDATE
                                    | REFINE_SETUP
                                    | REFINE_PLUS_SETUP
                                    | VIEW_SETUP
                                    | GAMEDAY_SETUP
                            )
                            && !valid(job))
                    {
                        !valid_install(job, true)
                    } else {
                        !valid(job) || (!catalog && job.release_id != RELEASE)
                    }
            })
            || (install && result.install_review.is_some())
            || (result.install_review.is_some()
                && !result.job.as_ref().is_some_and(|job| {
                    job.release_id == RELEASE
                        && (job.phase == Phase::Downloaded
                            || (job.phase == Phase::Stopped
                                && job.reason.as_deref() == Some("not_installed")))
                }))
        {
            return Err(ApiError::new(
                StatusCode::BAD_GATEWAY,
                "invalid_download_status",
            ));
        }
        if let Some(job) = &result.job {
            let (phone, _) = hub.store.diagnostic_target(
                &actor.account,
                &actor.phone,
                &actor.client_id,
                &device,
            )?;
            let controller = phone.ok_or_else(denied)?;
            let origin = store::game_download::Origin {
                grant: access.grant.as_deref(),
                device: &device,
                controller: control.then_some(controller.as_str()),
                session: id,
                instance,
            };
            let enrolled = queue && result.new_job && batch.is_empty();
            let mut install_key = key.filter(|_| (install || setup || update) && result.new_job);
            if resume
                && needs_install
                && queue
                && hub.store.queue_job(&device, job.job_id)?
                && matches!(
                    job.phase,
                    Phase::Queued | Phase::Downloading | Phase::Verifying | Phase::InstallWait
                )
            {
                install_key = hub.store.resume_install(origin, job)?;
            }
            if enrolled {
                if !hub
                    .store
                    .admit_queue(origin, &[(key.ok_or_else(conflict)?, job, needs_install)])?
                {
                    return Err(conflict());
                }
            } else if batch.is_empty()
                && !hub.store.observe_game_download(
                    origin,
                    key.filter(|_| result.new_job),
                    job,
                    result.install_review.as_ref(),
                )?
            {
                return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
            }
            if let Some(request_key) = install_key {
                if !queue {
                    hub.store.mark_install(&device, job.job_id)?;
                }
                let pending = hub
                    .sessions
                    .get_mut(&device)
                    .and_then(|s| s.downloads.as_mut())
                    .ok_or_else(conflict)?;
                pending.remember(
                    InstallTarget {
                        session: id,
                        instance,
                        request_key,
                        job_id: job.job_id,
                        release_id: job.release_id.clone(),
                    },
                    actor.clone(),
                    access.clone(),
                );
            }
        }
        let mut entries = Vec::new();
        if let Some(jobs) = &result.queue {
            let mut products_seen = std::collections::HashSet::new();
            let mut ids = std::collections::HashSet::new();
            let local_allowed = hub.store.owns(&actor.account, &device)? && access.grant.is_none();
            if result.pc_files.len() > jobs.len()
                || result
                    .pc_files
                    .iter()
                    .any(|id| !jobs.iter().any(|j| j.job_id == *id))
                || jobs.len() > MAX_QUEUE
                || jobs.iter().any(|job| {
                    !ids.insert(job.job_id)
                        || !release_product(&job.release_id)
                            .is_some_and(|p| products_seen.insert(p))
                })
            {
                return Err(conflict());
            }
            let (phone, _) = hub.store.diagnostic_target(
                &actor.account,
                &actor.phone,
                &actor.client_id,
                &device,
            )?;
            let controller = phone.ok_or_else(denied)?;
            let origin = store::game_download::Origin {
                device: &device,
                controller: Some(&controller),
                session: id,
                instance,
                grant: access.grant.as_deref(),
            };
            let mut admissions = Vec::new();
            for (index, item) in batch.iter().enumerate() {
                let job = jobs
                    .iter()
                    .find(|job| job.release_id == item.release_id)
                    .ok_or_else(conflict)?;
                let apply = item.action != "start";
                if !valid_queue_job(job, apply, trial) {
                    return Err(conflict());
                }
                if !result.new_job {
                    if replayed.get(index) != Some(&job.job_id)
                        || hub.store.install_intent(&device, job.job_id)? != apply
                    {
                        return Err(conflict());
                    }
                    continue;
                }
                if !result.catalog.as_ref().is_some_and(|c| {
                    c.products
                        .iter()
                        .any(|p| p.release_id.as_ref() == Some(&item.release_id))
                }) || (apply
                    && !trial
                    && ![
                        &result.setup_release,
                        &result.update_release,
                        &result.refine_setup_release,
                        &result.gameday_setup_release,
                        &result.aimy_setup_release,
                        &result.aimy_update_release,
                    ]
                    .into_iter()
                    .any(|v| v.as_ref() == Some(&item.release_id)))
                {
                    return Err(conflict());
                }
                admissions.push((item.request_key, job, apply));
            }
            if !admissions.is_empty() {
                if !hub.store.admit_queue(origin, &admissions)? {
                    return Err(conflict());
                }
                for (request_key, job, apply) in admissions {
                    if apply {
                        let pending = hub
                            .sessions
                            .get_mut(&device)
                            .and_then(|s| s.downloads.as_mut())
                            .ok_or_else(conflict)?;
                        pending.remember(
                            InstallTarget {
                                session: id,
                                instance,
                                request_key,
                                job_id: job.job_id,
                                release_id: job.release_id.clone(),
                            },
                            actor.clone(),
                            access.clone(),
                        );
                    }
                }
            }
            let mut local = Vec::new();
            for job in jobs {
                if result.pc_files.contains(&job.job_id) {
                    // File-only PC actions never acquire a controller, grant, or installer lease.
                    if !local_allowed {
                        continue;
                    }
                    if !valid_queue_job(job, false, trial)
                        || hub.store.queue_job(&device, job.job_id)?
                        || hub.store.transfer_actor(&device, job.job_id)?.is_some()
                    {
                        return Err(conflict());
                    }
                    local.push(job.job_id);
                } else if hub.store.transfer_actor(&device, job.job_id)?.as_deref()
                    != Some(&actor.account)
                {
                    continue;
                }
                let apply = hub.store.install_intent(&device, job.job_id)?;
                if !valid_queue_job(job, apply, trial)
                    || !hub.store.observe_game_download(
                        store::game_download::Origin {
                            controller: None,
                            ..origin
                        },
                        None,
                        job,
                        None,
                    )?
                {
                    return Err(conflict());
                }
                let mut entry = json!(job);
                entry["job_action"] = json!(if !apply {
                    "start"
                } else if job.release_id.contains("-setup-") {
                    "setup"
                } else {
                    "update"
                });
                entries.push(entry);
                if matches!(
                    job.phase,
                    Phase::Completed | Phase::RepairRequired | Phase::Failed | Phase::Stopped
                ) {
                    if let Some(p) = hub
                        .sessions
                        .get_mut(&device)
                        .and_then(|s| s.downloads.as_mut())
                    {
                        p.intents.remove(&job.job_id);
                    }
                }
            }
            if local_allowed {
                hub.sessions
                    .get_mut(&device)
                    .and_then(|s| s.downloads.as_mut())
                    .ok_or_else(conflict)?
                    .pc_files = local;
            }
        }
        if install {
            let operation = if result.install_release.as_deref() == Some(FIXTURE_SETUP) {
                "setup"
            } else {
                "update"
            };
            return Ok(Json(
                json!({"device_id":device, "simulated":true, "install_supported":true,
                "operation":operation,"release_id":result.install_release,"job":result.job}),
            ));
        }
        let mut response = json!({"device_id":device, "simulated":false, "install_supported":false,
            "release_id": RELEASE, "total":TOTAL, "job":result.job});
        if queue {
            response["queue"] = json!(entries);
        }
        if let Some(mut offers) = result.catalog {
            let storage_allowed = client_details
                && hub.sessions[&device]
                    .downloads
                    .as_ref()
                    .is_some_and(|p| p.details);
            for offer in &mut offers.products {
                if !storage_allowed {
                    offer.storage = None;
                }
            }
            if trial {
                let mut releases = Vec::new();
                for product in &offers.products {
                    if let Some(r) = &product.release_id {
                        if trial_target(r).is_some() && !releases.contains(&r) {
                            releases.push(r);
                        }
                    }
                }
                response["simulated"] = json!(true);
                response["trial_releases"] = json!(releases);
                response["install_supported"] = json!(!releases.is_empty());
            }
            response["catalog"] = json!(offers);
            response["release_id"] = json!(result.job.as_ref().map(|j| &j.release_id));
            response["total"] = json!(result.job.as_ref().map(|j| j.total));
        }
        if let Some(release) = result.aimy_setup_release {
            response["aimy_setup_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.aimy_update_release {
            response["aimy_update_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.update_release {
            response["update_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.setup_release {
            response["setup_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.gameday_setup_release {
            response["gameday_setup_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.refine_setup_release {
            response["refine_setup_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(reason) = result.refine_setup_blocked {
            response["refine_setup_blocked"] = json!(reason);
        }
        let understands_job = trial
            || result
                .job
                .as_ref()
                .is_some_and(|job| match job.release_id.as_str() {
                    AIMY_SETUP => client_aimy.setup,
                    AIMY_UPDATE => client_aimy.update,
                    VIEW_SETUP => client_setup,
                    GAMEDAY_SETUP => client_gameday,
                    REFINE_SETUP | REFINE_PLUS_SETUP => client_refine_setup,
                    REFINE_UPDATE => client_updates,
                    _ => false,
                });
        if understands_job && result.job.as_ref().is_some_and(|job| job.starts == 1) {
            response["install_supported"] = json!(true);
        }
        // An older client understands staging only. It must not mistake a completed
        // installation for a downloadable update or receive an unsupported phase.
        if !understands_job && result.job.as_ref().is_some_and(|job| !valid(job)) {
            if control {
                return Err(conflict());
            }
            response["job"] = Value::Null;
            response["release_id"] = Value::Null;
            response["total"] = Value::Null;
        }
        if client_details && !response["job"].is_null() {
            // The release name alone does not distinguish staging from installation.
            if let Some(job) = result.job.as_ref() {
                if let Some(apply) = hub.store.recorded_install_intent(&device, job.job_id)? {
                    response["job_action"] = json!(if !apply {
                        "start"
                    } else if job.release_id.contains("-setup-") {
                        "setup"
                    } else {
                        "update"
                    });
                }
            }
        }
        if let Some(review) = result.install_review {
            response["install_review"] = json!(review);
        }
        if hub.sessions[&device]
            .transfer_access(&hub.store, &device, &actor.account, version, now_ms(), true)
            .is_err()
        {
            if let Some(offers) = response
                .get_mut("catalog")
                .and_then(|c| c.get_mut("products"))
                .and_then(Value::as_array_mut)
            {
                for offer in offers {
                    if let Some(storage) = offer.get_mut("storage").and_then(Value::as_object_mut) {
                        storage.remove("install_required");
                        storage.remove("install_free");
                    }
                }
            }
            // Preserve the response shape for a completed job and simulated catalogs.
            // Never advertise a fresh install/update when only staging was granted.
            response["install_supported"] = json!(response["job"]["starts"] == 1);
            if trial && response.get("trial_releases").is_some() {
                response["trial_releases"] = json!([]);
            }
            for key in [
                "aimy_setup_release",
                "aimy_update_release",
                "update_release",
                "setup_release",
                "gameday_setup_release",
                "refine_setup_release",
            ] {
                response.as_object_mut().unwrap().remove(key);
            }
        }
        Ok(Json(response))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn queue_requires_catalog_and_exact_capability_and_unique_compatible_items() {
        let settings = Settings {
            catalog: true,
            ..Default::default()
        };
        let mut headers = HeaderMap::new();
        headers.insert(CAPABILITY, VERSION.parse().unwrap());
        headers.insert(QUEUE_CAPABILITY, "1".parse().unwrap());
        assert!(!settings.negotiate(&headers).unwrap().queue);
        headers.insert(PRODUCT_CAPABILITY, "1".parse().unwrap());
        let pending = settings.negotiate(&headers).unwrap();
        assert!(pending.queue && !pending.can_install());
        headers.insert(QUEUE_CAPABILITY, "2".parse().unwrap());
        assert!(!settings.negotiate(&headers).unwrap().queue);
        let item = |action: &str, id: &str| QueueItem {
            action: action.into(),
            release_id: id.into(),
            request_key: Uuid::new_v4(),
        };
        let mut jobs = vec![item("setup", VIEW_SETUP), item("update", REFINE_UPDATE)];
        assert!(valid_batch(&jobs));
        let key = jobs[0].request_key;
        jobs[1].request_key = key;
        assert!(!valid_batch(&jobs));
        jobs[1] = item("setup", VIEW_SETUP);
        assert!(!valid_batch(&jobs));
        jobs[1] = item("update", AIMY_SETUP);
        assert!(!valid_batch(&jobs));
        jobs[1] = item("start", AIMY_SETUP);
        assert!(!valid_batch(&jobs));
        jobs[0] = item("start", VIEW_SETUP);
        assert!(valid_batch(&jobs));
        assert!(!valid_batch(&[]));
    }

    #[test]
    fn download_details_require_the_catalog_and_do_not_grant_install_permission() {
        let settings = Settings {
            catalog: true,
            ..Settings::default()
        };
        let mut headers = HeaderMap::new();
        headers.insert(CAPABILITY, VERSION.parse().unwrap());
        headers.insert(DETAILS_CAPABILITY, "1".parse().unwrap());
        assert!(!settings.negotiate(&headers).unwrap().details);
        headers.insert(PRODUCT_CAPABILITY, "1".parse().unwrap());
        let pending = settings.negotiate(&headers).unwrap();
        assert!(pending.details && !pending.can_install());
        assert!(!Settings::default().negotiate(&headers).unwrap().details);
        headers.insert(DETAILS_CAPABILITY, "2".parse().unwrap());
        assert!(!settings.negotiate(&headers).unwrap().details);
        headers.remove(DETAILS_CAPABILITY);
        assert!(!settings.negotiate(&headers).unwrap().details);
    }

    #[test]
    fn downloads_need_matching_versions_and_individual_capabilities() {
        let settings = Settings {
            catalog: true,
            refine: true,
            view: true,
            ..Settings::default()
        };
        let mut headers = HeaderMap::new();
        headers.insert(CAPABILITY, "2".parse().unwrap());
        assert!(settings.negotiate(&headers).is_none());
        headers.insert(CAPABILITY, VERSION.parse().unwrap());
        assert!(!settings.negotiate(&headers).unwrap().can_install());
        for key in [
            PRODUCT_CAPABILITY,
            REFINE_CAPABILITY,
            REFINE_SETUP_CAPABILITY,
        ] {
            headers.insert(key, "1".parse().unwrap());
        }
        let pending = settings.negotiate(&headers).unwrap();
        assert!(pending.products && pending.refine && pending.can_install());
        assert!(!pending.view && !pending.refine_setup && !pending.trial && !pending.installer);
        assert!(!Settings::default()
            .negotiate(&headers)
            .unwrap()
            .can_install());
    }

    #[cfg(debug_assertions)]
    #[test]
    fn test_installers_exclude_regular_installs_even_with_all_headers() {
        let mut settings = Settings {
            catalog: true,
            aimy: Aimy {
                setup: true,
                update: true,
            },
            refine: true,
            view: true,
            gameday: true,
            refine_setup: true,
            game_trial: true,
            installer: true,
            product_trial: true,
        };
        let mut headers = HeaderMap::new();
        headers.insert(CAPABILITY, VERSION.parse().unwrap());
        for key in [
            PRODUCT_CAPABILITY,
            TRIAL_CAPABILITY,
            AIMY_SETUP_CAPABILITY,
            AIMY_UPDATE_CAPABILITY,
            REFINE_CAPABILITY,
            REFINE_SETUP_CAPABILITY,
            VIEW_CAPABILITY,
            GAMEDAY_SETUP_CAPABILITY,
        ] {
            headers.insert(key, "1".parse().unwrap());
        }
        assert!(!settings.negotiate(&headers).unwrap().can_install());
        headers.insert(INSTALL_CAPABILITY, "1".parse().unwrap());
        let pending = settings.negotiate(&headers).unwrap();
        assert!(pending.installer && !pending.products && !pending.trial);
        settings.installer = false;
        let pending = settings.negotiate(&headers).unwrap();
        assert!(pending.products && pending.trial && !pending.installer);
        assert!(!pending.aimy.setup && !pending.aimy.update);
        assert!(!pending.refine && !pending.view && !pending.gameday && !pending.refine_setup);
    }

    #[test]
    fn disabled_updater_is_distinct_from_destination_permissions() {
        let mut job = Job {
            job_id: Uuid::new_v4(),
            release_id: FIXTURE_UPDATE.into(),
            seq: 2,
            received: 0,
            total: FIXTURE_TOTAL,
            phase: Phase::Stopped,
            starts: 0,
            version: None,
            reason: Some(UPDATE_DISABLED.into()),
        };
        assert!(valid_install(&job, false));
        assert!(!valid_install(&job, true));
        job.received = job.total;
        assert!(valid_install(&job, false));
        job.release_id = FIXTURE_SETUP.into();
        assert!(!valid_install(&job, false));
        job.reason = Some("permission_denied".into());
        assert!(valid_install(&job, false));
    }

    #[test]
    fn aimy_needs_separate_catalog_grants_on_both_connections() {
        let mut settings = Settings {
            catalog: true,
            ..Default::default()
        };
        let mut headers = HeaderMap::new();
        headers.insert(CAPABILITY, VERSION.parse().unwrap());
        headers.insert(AIMY_SETUP_CAPABILITY, "1".parse().unwrap());
        headers.insert(AIMY_UPDATE_CAPABILITY, "1".parse().unwrap());
        settings.aimy.setup = true;
        assert!(!settings.negotiate(&headers).unwrap().can_install());
        headers.insert(PRODUCT_CAPABILITY, "1".parse().unwrap());
        let pc = settings.negotiate(&headers).unwrap().aimy;
        assert!(pc.setup && !pc.update);
        headers.remove(AIMY_SETUP_CAPABILITY);
        let phone = pc.negotiate(&headers, true);
        assert!(!phone.setup && !phone.update);
        settings.aimy.update = true;
        let pc = settings.negotiate(&headers).unwrap().aimy;
        assert!(pc.update && !pc.setup);
        assert!(!pc.negotiate(&headers, false).update);
        assert!(trial_target(AIMY_SETUP).is_none() && trial_target(AIMY_UPDATE).is_none());
    }

    #[test]
    fn install_requires_exact_package_and_verified_version() {
        for (release, total, version) in [
            (AIMY_SETUP, AIMY_SETUP_TOTAL, AIMY_VERSION),
            (AIMY_UPDATE, AIMY_UPDATE_TOTAL, AIMY_VERSION),
            (VIEW_SETUP, VIEW_TOTAL, "2026.7.30"),
            (GAMEDAY_SETUP, GAMEDAY_SETUP_TOTAL, "2026.11.9"),
        ] {
            let mut job = Job {
                job_id: Uuid::new_v4(),
                release_id: release.into(),
                seq: 4,
                received: total,
                total,
                phase: Phase::Completed,
                starts: 1,
                version: Some(version.into()),
                reason: None,
            };
            assert!(valid_install(&job, true));
            assert!(!valid_install(&job, false));
            assert!(!valid(&job));
            job.starts = 0;
            assert!(!valid_install(&job, true));
            job.starts = 1;
            job.version = Some("2.4.3".into());
            assert!(!valid_install(&job, true));
            job.version = Some(version.into());
            job.total += 1;
            assert!(!valid_install(&job, true));
        }
    }

    #[test]
    fn refine_requires_explicit_request_and_exact_installed_version() {
        let mut body =
            json!({"action":"update","request_key":Uuid::new_v4(),"release_id":REFINE_UPDATE});
        assert!(matches!(
            serde_json::from_value::<Request>(body.clone()),
            Ok(Request::Update { .. })
        ));
        body["path"] = json!("file");
        assert!(serde_json::from_value::<Request>(body).is_err());
        let mut job = Job {
            job_id: Uuid::new_v4(),
            release_id: REFINE_UPDATE.into(),
            phase: Phase::Completed,
            seq: 4,
            received: REFINE_TOTAL,
            total: REFINE_TOTAL,
            reason: None,
            version: Some("2.4.3".into()),
            starts: 1,
        };
        assert!(valid_install(&job, true));
        assert!(!valid(&job) && !valid_install(&job, false));
        job.version = Some("2.4.2".into());
        assert!(!valid_install(&job, true));
        job.version = None;
        job.phase = Phase::Checking;
        assert!(valid_install(&job, true));
        job.received -= 1;
        assert!(!valid_install(&job, true));
        job.received += 1;
        job.starts = 2;
        assert!(!valid_install(&job, true));
        job.starts = 1;
        for release in [REFINE_SETUP, REFINE_PLUS_SETUP] {
            job.release_id = release.into();
            job.total = REFINE_TOTAL;
            job.received = REFINE_TOTAL;
            assert!(!valid_install(&job, true));
            job.total = REFINE_SETUP_TOTAL;
            job.received = REFINE_SETUP_TOTAL;
            assert!(valid_install(&job, true));
            assert!(!valid_install(&job, false));
        }
        job.release_id = "refine_plus-release-setup-2.4.4".into();
        assert!(!valid_install(&job, true));
    }

    #[test]
    fn staging_cannot_claim_an_install_or_incomplete_download() {
        let mut job = Job {
            job_id: Uuid::new_v4(),
            release_id: RELEASE.into(),
            phase: Phase::Downloaded,
            seq: 5,
            received: TOTAL,
            total: TOTAL,
            reason: Some("hash_unverified".into()),
            version: None,
            starts: 0,
        };
        assert!(valid(&job));
        job.starts = 1;
        assert!(!valid(&job));
        job.starts = 0;
        job.version = Some("2026.11.9".into());
        assert!(!valid(&job));
        job.version = None;
        job.received -= 1;
        assert!(!valid(&job));
        job.received = TOTAL;
        job.reason = None;
        assert!(!valid(&job));
        job.phase = Phase::Verifying;
        assert!(valid(&job));
        job.total += 1;
        assert!(!valid(&job));
    }

    #[test]
    #[cfg(debug_assertions)]
    fn loopback_packages_are_never_installed_by_the_normal_route() {
        for (product, target) in [
            ("refine", "2.4.3"),
            ("refine_plus", "2.4.3"),
            ("view", "2026.7.30"),
            ("gameday", "2026.11.10"),
            ("aimy", "1.0.1"),
        ] {
            for operation in ["setup", "update"] {
                let release_id = format!("{product}-release-{operation}-{target}");
                let (total, version) = trial_target(&release_id).unwrap();
                let job = Job {
                    job_id: Uuid::new_v4(),
                    release_id,
                    seq: 7,
                    received: total,
                    total,
                    phase: Phase::Completed,
                    starts: 1,
                    version: Some(version.into()),
                    reason: None,
                };
                assert!(valid_installed_target(&job, total, version));
                assert!(!valid_install(&job, true));
                assert!(!valid_install(&job, false));
            }
        }
    }

    #[test]
    fn product_catalog_rejects_misrouted_or_external_releases() {
        use link_protocol::game_download::{Catalog, PRODUCTS};
        let offers = PRODUCTS.map(|id| {
            json!({
                "product": id, "state": "setup", "release_id": format!("{id}-release-setup-2.4.0"),
                "version":"2.4.0"
            })
        });
        let mut catalog: Catalog = serde_json::from_value(json!({
            "pending": false, "products":offers
        }))
        .unwrap();
        assert!(catalog.valid());
        assert!(json!(&catalog.products[0]).get("storage").is_none());
        let mut aimy = catalog.products.pop().unwrap();
        assert!(catalog.valid());
        aimy.product = "view".into();
        catalog.products.push(aimy);
        assert!(!catalog.valid());
        catalog.products[4].product = "aimy".into();
        assert!(catalog.valid());
        catalog.products[2].release_id = catalog.products[3].release_id.clone();
        assert!(catalog.valid());
        catalog.products[2].state = OfferState::Update;
        assert!(catalog.valid());
        catalog.products[3].state = OfferState::Update;
        assert!(!catalog.valid());
        catalog.products[3].state = OfferState::Setup;
        catalog.products[2].version = Some("2.3.9".into());
        catalog.products[2].release_id = Some("refine-release-setup-2.3.9".into());
        assert!(!catalog.valid());
        catalog.products[2].state = OfferState::Setup;
        assert!(catalog.valid());
        catalog.products[2].release_id = Some("refine_plus-release-setup-2.3.9".into());
        assert!(!catalog.valid());
        catalog.products[2].version = Some("2.4.0".into());
        catalog.products[2].release_id = Some("refine-release-setup-2.4.0".into());
        assert!(catalog.valid());
        for id in PRODUCTS {
            for operation in ["setup", "update"] {
                let release = format!("{id}-release-{operation}-2.4.0");
                assert_eq!(release_product(&release), Some(id));
            }
        }
        for bad in [
            "launcher-release-update-2.4.0",
            "view-release-install-1.2.3",
            "view-release-setup-1.2.3.exe",
            "https://download.uneekor.com/dist/a.exe",
            "../view",
            "refine-release-update-2.4.0?file=a",
            "fixture-gameday-update-2026.11.9",
        ] {
            assert_eq!(release_product(bad), None);
        }
        catalog.products[0].release_id = Some("view-release-setup-2.4.0".into());
        assert!(!catalog.valid());
        assert!(serde_json::from_value::<Catalog>(json!({
            "pending":true,"products":[],"url":"https://example.com"
        }))
        .is_err());
    }

    #[test]
    fn no_install_or_untrusted_source() {
        let key = Uuid::new_v4();
        let mut body = serde_json::json!({"action":"start","request_key":key,"release_id":RELEASE});
        assert!(serde_json::from_value::<Request>(body.clone()).is_ok());
        for field in ["url", "path", "scenario", "args", "install_type", "job_id"] {
            body[field] = "forbidden".into();
            assert!(serde_json::from_value::<Request>(body.clone()).is_err());
            body.as_object_mut().unwrap().remove(field);
        }
        body["action"] = "install".into();
        assert!(serde_json::from_value::<Request>(body).is_err());
    }
}
