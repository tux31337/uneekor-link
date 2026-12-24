use super::*;
use link_protocol::game_download::{release_product, MAX_TOTAL, REFINE_TOTAL, REFINE_UPDATE};
use link_protocol::game_download::{InstallTarget, FIXTURE_SETUP, FIXTURE_TOTAL, FIXTURE_UPDATE};
use link_protocol::game_download::{Job, Phase, Reply, Request, CALL_MS, RELEASE, TOTAL};
use link_protocol::game_download::{OfferState, VIEW_CAPABILITY, VIEW_SETUP, VIEW_TOTAL};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Pending {
    pub calls: HashMap<Uuid, oneshot::Sender<Reply>>,
    pub installer: bool,
    pub refine: bool,
    pub view: bool,
    intent: Option<(InstallTarget, ControllerActor)>,
}

impl Pending {
    pub fn new(installer: bool, refine: bool, view: bool) -> Self {
        Self {
            installer,
            refine,
            view,
            ..Self::default()
        }
    }
}

impl Pending {
    pub fn decide(
        &mut self,
        db: &store::Store,
        device: &str,
        owner: &str,
        target: &InstallTarget,
        now: i64,
    ) -> ApiResult<bool> {
        let enabled = match target.release_id.as_str() {
            REFINE_UPDATE => self.refine,
            VIEW_SETUP => self.view,
            FIXTURE_UPDATE | FIXTURE_SETUP => self.installer,
            _ => false,
        };
        if !enabled || self.intent.as_ref().map(|x| &x.0) != Some(target) {
            return Ok(false);
        }
        let (_, actor) = self.intent.take().unwrap();
        if owner != actor.account || actor.authorize(db).is_err() || !db.owns(owner, device)? {
            return Ok(false);
        }
        let (phone, _) = db.diagnostic_target(owner, &actor.phone, &actor.client_id, device)?;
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
            Phase::Downloading | Phase::Interrupted | Phase::Paused => {
                job.received < job.total && job.reason.is_none()
            }
            _ => false,
        }
}

fn valid_install(job: &Job, catalog: bool) -> bool {
    let (total, version) = if catalog {
        match job.release_id.as_str() {
            REFINE_UPDATE => (REFINE_TOTAL, "2.4.3"),
            VIEW_SETUP => (VIEW_TOTAL, "2026.7.30"),
            _ => return false,
        }
    } else {
        if !matches!(job.release_id.as_str(), FIXTURE_UPDATE | FIXTURE_SETUP) {
            return false;
        }
        (FIXTURE_TOTAL, "2026.11.9")
    };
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
            Phase::Paused | Phase::Downloading | Phase::Interrupted => {
                !full && job.starts == 0 && job.reason.is_none()
            }
            Phase::Stopped | Phase::Failed | Phase::RepairRequired => {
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

async fn forward(
    app: App,
    device: String,
    headers: HeaderMap,
    request: Option<Request>,
    install: bool,
    catalog: bool,
) -> ApiResult<Json<Value>> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    let client_updates = catalog
        && headers
            .get(link_protocol::game_download::REFINE_CAPABILITY)
            .is_some_and(|v| v == "1");
    let client_setup = catalog && headers.get(VIEW_CAPABILITY).is_some_and(|v| v == "1");
    let setup = matches!(request, Some(Request::Setup { .. }));
    let control = request.is_some();
    let update = matches!(request, Some(Request::Update { .. }));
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
    let (id, instance, replay, refine, view, rx) = app.with_hub({
        let device = device.clone();
        let actor = actor.clone();
        move |hub| {
            actor.authorize(&hub.store)?;
            if !hub.store.owns(&actor.account, &device)? {
                return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
            }
            if matches!(&request, Some(Request::Setup { release_id, request_key })
                if !catalog || install || request_key.is_nil() || release_id != VIEW_SETUP) {
                return Err(ApiError::new(StatusCode::CONFLICT, "release_changed"));
            }
            if matches!(&request, Some(Request::Update { release_id, request_key })
                if !catalog || install || request_key.is_nil() || release_id != REFINE_UPDATE) {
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
            let now = now_ms();
            hub.maintain(now)?;
            hub.shared.transitions.allow_command(&device)?;
            let session = hub.sessions.get_mut(&device)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
            if session.owner != actor.account { return Err(conflict()); }
            let instance = session.current_window(now).and_then(|w| w.control?.instance)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "launcher_unavailable"))?;
            let pending = session.downloads.as_mut().filter(|p| (!install || p.installer) && (!update || (client_updates && p.refine)) && (!setup || (client_setup && p.view)))
                .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?;
            let refine = pending.refine && client_updates;
            let view = pending.view && client_setup;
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
                if request_key.is_nil() || job_id.is_nil() {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
                if !hub.store.record_game_cancel(&device, *job_id, *request_key, install)? && install {
                    return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
                }
            }
            slot.send(FromServer::GameDownload {
                call_id, device_id: device, instance, requester_tag: format!("{tag:x}"),
                expires_at_ms: now + CALL_MS, request, review_supported: true, catalog: catalog.then_some(true), replay_job_id: replay,
                install_session: install.then_some(session.id),
                update_session: refine.then_some(session.id),
                setup_session: view.then_some(session.id),
            });
            pending.insert(call_id, tx);
            Ok((session.id, instance, replay, refine, view, rx))
        }
    }).await?;

    // Only the short control RPC is in flight. A disconnect never enqueues a new download.
    let result = tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| ApiError::new(StatusCode::GATEWAY_TIMEOUT, "download_timeout"))?
        .map_err(|_| ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
    app.with_hub(move |hub| {
        actor.authorize(&hub.store)?;
        if !hub.store.owns(&actor.account, &device)?
            || !hub.sessions.get(&device).is_some_and(|s| {
                s.id == id
                    && s.owner == actor.account
                    && s.current_window(now_ms()).and_then(|w| w.control?.instance)
                        == Some(instance)
            })
        {
            return Err(conflict());
        }
        if let Some(error) = result.error {
            let code = match error.as_str() {
                "account_mismatch" => "account_mismatch",
                "request_key_conflict" => "request_key_conflict",
                "state_changed" => "state_changed",
                "session_locked" => "session_locked",
                "simulator_busy" => "simulator_busy",
                "occupancy_unknown" => "occupancy_unknown",
                "update_in_progress" => "update_in_progress",
                "unsupported_action" => "unsupported_action",
                _ => "launcher_unavailable",
            };
            return Err(ApiError::new(StatusCode::CONFLICT, code));
        }
        if result
            .catalog
            .as_ref()
            .is_some_and(|c| !catalog || !c.valid())
            || result.update_release.as_deref().is_some_and(|r| {
                !refine
                    || r != REFINE_UPDATE
                    || !result.catalog.as_ref().is_some_and(|c| {
                        c.products.iter().any(|p| {
                            p.product == "refine_plus"
                                && p.state == OfferState::Update
                                && p.release_id.as_deref() == Some(r)
                        })
                    })
            })
            || result.setup_release.as_deref().is_some_and(|r| {
                !view
                    || r != VIEW_SETUP
                    || !result.catalog.as_ref().is_some_and(|c| {
                        c.products.iter().any(|p| {
                            p.product == "view"
                                && p.state == OfferState::Setup
                                && p.release_id.as_deref() == Some(r)
                        })
                    })
            })
            || (control && result.job.is_none())
            || (install
                && !matches!(
                    result.install_release.as_deref(),
                    Some(FIXTURE_UPDATE | FIXTURE_SETUP)
                ))
            || (!install && result.install_release.is_some())
            || (result.new_job && (key.is_none() || replay.is_some()))
            || replay.is_some_and(|id| result.job.as_ref().map(|job| job.job_id) != Some(id))
            || result.job.as_ref().is_some_and(|job| {
                release.as_ref().is_some_and(|id| *id != job.release_id)
                    || if install {
                        !valid_install(job, false)
                            || result.install_release.as_deref() != Some(&job.release_id)
                    } else if update
                        || setup
                        || (catalog
                            && matches!(job.release_id.as_str(), REFINE_UPDATE | VIEW_SETUP)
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
                device: &device,
                controller: &controller,
                session: id,
                instance,
            };
            if !hub.store.observe_game_download(
                origin,
                key.filter(|_| result.new_job),
                job,
                result.install_review.as_ref(),
            )? {
                return Err(ApiError::new(StatusCode::CONFLICT, "state_changed"));
            }
            if (install || update || setup) && result.new_job {
                let pending = hub
                    .sessions
                    .get_mut(&device)
                    .and_then(|s| s.downloads.as_mut())
                    .ok_or_else(conflict)?;
                pending.intent = Some((
                    InstallTarget {
                        session: id,
                        instance,
                        request_key: key.ok_or_else(conflict)?,
                        job_id: job.job_id,
                        release_id: job.release_id.clone(),
                    },
                    actor,
                ));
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
        if let Some(offers) = result.catalog {
            response["catalog"] = json!(offers);
            response["release_id"] = json!(result.job.as_ref().map(|j| &j.release_id));
            response["total"] = json!(result.job.as_ref().map(|j| j.total));
        }
        if let Some(release) = result.update_release {
            response["update_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        if let Some(release) = result.setup_release {
            response["setup_release"] = json!(release);
            response["install_supported"] = json!(true);
        }
        let understands_job =
            result
                .job
                .as_ref()
                .is_some_and(|job| match job.release_id.as_str() {
                    VIEW_SETUP => client_setup,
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
        if let Some(review) = result.install_review {
            response["install_review"] = json!(review);
        }
        Ok(Json(response))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn view_setup_requires_exact_package_and_verified_version() {
        let mut job = Job {
            job_id: Uuid::new_v4(),
            release_id: VIEW_SETUP.into(),
            seq: 4,
            received: VIEW_TOTAL,
            total: VIEW_TOTAL,
            phase: Phase::Completed,
            starts: 1,
            version: Some("2026.7.30".into()),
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
        job.version = Some("2026.7.30".into());
        job.total += 1;
        assert!(!valid_install(&job, true));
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
        job.release_id = "refine_plus-release-setup-2.4.3".into();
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
        catalog.products[2].release_id = catalog.products[3].release_id.clone();
        assert!(catalog.valid());
        catalog.products[2].release_id = Some("refine_plus-release-setup-2.3.9".into());
        assert!(!catalog.valid());
        catalog.products[2].release_id = Some("refine-release-setup-2.4.0".into());
        for id in PRODUCTS {
            for operation in ["setup", "update"] {
                let release = format!("{id}-release-{operation}-2.4.0");
                assert_eq!(release_product(&release), Some(id));
            }
        }
        for bad in [
            "aimy-release-update-2.4.0",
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
