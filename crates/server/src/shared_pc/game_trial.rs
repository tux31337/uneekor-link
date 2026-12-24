use super::*;
use link_protocol::game_trial::{Error, InstallTarget, Phase, Reply, Request};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Pending {
    calls: HashMap<Uuid, Call>,
    install: Option<(InstallTarget, ControllerActor)>,
}

struct Call {
    sender: oneshot::Sender<Reply>,
    start: Option<(Uuid, ControllerActor)>,
}

impl Pending {
    pub fn complete(&mut self, call_id: Uuid, result: Reply) {
        let Some(call) = self.calls.remove(&call_id) else {
            return;
        };
        if let (Some((instance, actor)), Some(job)) = (call.start, &result.job) {
            // WPF accepts just one installation at a time. A replay returns its
            // snapshot without check_install, even if sent from a new phone.
            if result.check_install
                && result.error.is_none()
                && matches!(job.phase, Phase::Downloading)
                && job.starts == 0
            {
                let target = InstallTarget {
                    call_id,
                    instance,
                    job_id: job.job_id,
                    release_id: job.release_id.clone(),
                };
                self.install = Some((target, actor));
            }
        }
        let _ = call.sender.send(result);
    }

    pub fn approve(
        &mut self,
        target: &InstallTarget,
        store: &store::Store,
        device: &str,
        owner: &str,
        instance: Option<Uuid>,
    ) -> bool {
        let Some((expected, actor)) = self.install.take() else {
            return false;
        };
        expected == *target
            && instance == Some(target.instance)
            && owner == actor.account
            && matches!(store.owns(owner, device), Ok(true))
            && actor.authorize(store).is_ok()
    }
}

pub fn enabled(auth: &auth::Auth) -> bool {
    env::var("LINK_TEST_GAME_UPDATE").as_deref() == Ok("1")
        && env::var("LINK_BIND").as_deref() == Ok("127.0.0.1")
        && env::var_os("LINK_ACCOUNT_CA").is_some()
        && matches!(auth, auth::Auth::Account { shared_pc: true, endpoint, .. }
            if endpoint.host_str() == Some("127.0.0.1") && endpoint.path() == "/accounts/info")
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new().route(
        "/v1/dev/devices/{device}/gameday-update",
        limits
            .route(Group::Read, get(status))
            .merge(limits.route(Group::Submit, post(control))),
    )
}

async fn status(
    State(app): State<App>,
    Path(device): Path<String>,
    headers: HeaderMap,
) -> ApiResult<Json<Value>> {
    forward(app, device, headers, None).await
}

async fn control(
    State(app): State<App>,
    Path(device): Path<String>,
    headers: HeaderMap,
    Json(request): Json<Request>,
) -> ApiResult<Json<Value>> {
    forward(app, device, headers, Some(request)).await
}

async fn forward(
    app: App,
    device: String,
    headers: HeaderMap,
    request: Option<Request>,
) -> ApiResult<Json<Value>> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    let (id, rx) = app
        .with_hub({
            let device = device.clone();
            let actor = actor.clone();
            move |hub| {
                actor.authorize(&hub.store)?;
                if !hub.store.owns(&actor.account, &device)? {
                    return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
                }
                let now = now_ms();
                hub.maintain(now)?;
                hub.shared.transitions.allow_command(&device)?;
                let session = hub
                    .sessions
                    .get_mut(&device)
                    .ok_or(ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
                let instance = session
                    .current_window(now)
                    .and_then(|w| w.control?.instance)
                    .ok_or(ApiError::new(StatusCode::CONFLICT, "launcher_unavailable"))?;
                let pending = session
                    .game_trial
                    .as_mut()
                    .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?;
                pending.calls.retain(|_, call| !call.sender.is_closed());
                let call_id = Uuid::new_v4();
                let tag = Sha256::digest(format!("{call_id}\n{}", actor.account));
                let start =
                    matches!(request, Some(Request::Start { .. })).then_some((instance, actor));
                let (tx, rx) = oneshot::channel();
                session
                    .outbound
                    .try_send(FromServer::GameUpdateTrial {
                        call_id,
                        device_id: device,
                        instance,
                        requester_tag: format!("{tag:x}"),
                        expires_at_ms: now + 4000,
                        request,
                    })
                    .map_err(|_| ApiError::busy())?;
                pending.calls.insert(call_id, Call { sender: tx, start });
                Ok((session.id, rx))
            }
        })
        .await?;

    // Neither the database lock nor a socket task waits for a simulated download.
    let result = tokio::time::timeout(Duration::from_secs(5), rx)
        .await
        .map_err(|_| ApiError::new(StatusCode::GATEWAY_TIMEOUT, "trial_timeout"))?
        .map_err(|_| ApiError::new(StatusCode::CONFLICT, "device_offline"))?;
    app.with_hub(move |hub| {
        actor.authorize(&hub.store)?;
        if !hub
            .sessions
            .get(&device)
            .is_some_and(|s| s.id == id && s.owner == actor.account)
        {
            return Err(conflict());
        }
        if let Some(error) = result.error {
            let code = match error {
                Error::Unavailable => "launcher_unavailable",
                Error::AccountMismatch => "account_mismatch",
                Error::RequestKeyConflict => "request_key_conflict",
                Error::StateChanged => "state_changed",
                Error::TrialFull => "trial_full",
            };
            return Err(ApiError::new(StatusCode::CONFLICT, code));
        }
        Ok(Json(
            json!({ "device_id": device, "simulated": true, "job": result.job }),
        ))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use store::{otp, Phone, Store};

    fn bind(actor: ControllerActor) -> (Pending, InstallTarget) {
        let mut pending = Pending::default();
        let target = InstallTarget {
            call_id: Uuid::new_v4(),
            instance: Uuid::new_v4(),
            job_id: Uuid::new_v4(),
            release_id: "signed-test".into(),
        };
        let (sender, _receiver) = oneshot::channel();
        pending.calls.insert(
            target.call_id,
            Call {
                sender,
                start: Some((target.instance, actor)),
            },
        );
        let result = serde_json::from_value(json!({
            "check_install": true,
            "job": { "job_id":target.job_id, "release_id":target.release_id, "phase":"downloading",
                     "received":0, "total":1, "starts":0, "seq":1 }
        }))
        .unwrap();
        pending.complete(target.call_id, result);
        (pending, target)
    }

    fn fixture() -> anyhow::Result<(Store, String, ControllerActor)> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        let actor = ControllerActor {
            account: "owner".into(),
            phone: digest("phone"),
            client_id: "mobile".into(),
        };
        let pc = digest("pc");
        assert!(db.claim_pc(
            &pc,
            "pc",
            &actor.account,
            "***",
            Phone::test(&actor.phone),
            true
        )?);
        let device = db.identify(&pc)?.unwrap().0;
        Ok((db, device, actor))
    }

    #[test]
    fn installation_decision_requires_the_original_job_and_current_session_once(
    ) -> anyhow::Result<()> {
        let (db, device, actor) = fixture()?;
        let approve = |pending: &mut Pending, target: &InstallTarget| {
            pending.approve(target, &db, &device, &actor.account, Some(target.instance))
        };
        let (mut pending, target) = bind(actor.clone());
        assert!(approve(&mut pending, &target));
        assert!(!approve(&mut pending, &target));
        let (mut pending, mut target) = bind(actor.clone());
        target.release_id.push('x');
        assert!(!approve(&mut pending, &target));
        let (mut pending, mut target) = bind(actor.clone());
        target.job_id = Uuid::new_v4();
        assert!(!approve(&mut pending, &target));
        let (mut pending, target) = bind(actor.clone());
        assert!(!pending.approve(&target, &db, &device, &actor.account, Some(Uuid::new_v4())));
        assert!(!approve(&mut Pending::default(), &target));
        Ok(())
    }

    #[test]
    fn replacing_the_phone_before_install_consumes_and_denies_the_pending_start(
    ) -> anyhow::Result<()> {
        let (mut db, device, actor) = fixture()?;
        let (mut pending, target) = bind(actor.clone());
        let id = db.controllers(&actor.account, Some(&actor.phone), true)?["current_id"]
            .as_str()
            .unwrap()
            .parse()?;
        let who = otp::Actor {
            account: actor.account.clone(),
            client: digest("new-client"),
        };
        let op = otp::Operation::Replace {
            target_id: id,
            name: "New phone".into(),
        };
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &[1; 32]);
        let verifier = || otp::Verifier {
            key: &key,
            recipient: &[2; 32],
        };
        let issued = db.issue_challenge(&who, &op, verifier(), 1000).unwrap();
        db.finish_delivery(issued.id, true, 1001).unwrap();
        db.confirm_challenge(
            &who,
            issued.id,
            verifier(),
            &issued.code,
            issued.token.as_deref(),
            1002,
        )
        .unwrap();
        assert!(db.registered_client(&actor.account, "new-client")?);
        assert!(!pending.approve(&target, &db, &device, &actor.account, Some(target.instance)));
        assert!(pending.install.is_none());
        Ok(())
    }
}
