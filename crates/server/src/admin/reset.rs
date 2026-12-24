//! Scoped changes in a disposable local trial. Never mounted on the app listener.
use super::read::Access;
use super::*;
use axum::{extract::rejection::JsonRejection, middleware::from_fn, Extension};
use serde::Deserialize;
use serde_json::{json, Value};

mod account;
pub(super) mod member;
mod trial;
pub use account::AccountConfirmation;
pub use member::MemberConfirmation;
pub use trial::TrialConfirmation;

const TTL: Duration = Duration::from_secs(60);

pub struct Confirmation {
    target: store::ResetTarget,
    audit: store::ResetAudit,
    qr_active: bool,
    session: Option<Uuid>,
    pub expires: Instant,
    pub invalidated: bool,
}

pub struct PhoneConfirmation {
    target: store::PhoneTarget,
    audit: store::ResetAudit,
    pub expires: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reason {
    Reregister,
    OwnerChange,
    TestCleanup,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prepare {
    reason: Reason,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Execute {
    confirmation_id: Uuid,
}

pub(super) fn routes(app: App, actor: String, access: Access) -> Router {
    let routes = match access {
        Access::Pc => Router::new()
            .route("/devices/{id}/reset/prepare", post(prepare))
            .route("/devices/{id}/reset", post(execute)),
        Access::Phone => Router::new()
            .route("/phones/{phone}/reset/prepare", post(prepare_phone))
            .route("/phones/{phone}/reset", post(execute_phone)),
        Access::Member => Router::new()
            .route(
                "/devices/{id}/members/{application_id}/reset/prepare",
                post(member::prepare),
            )
            .route(
                "/devices/{id}/members/{application_id}/reset",
                post(member::execute),
            ),
        Access::Account => Router::new()
            .route("/accounts/{account}/reset/prepare", post(account::prepare))
            .route("/accounts/{account}/reset", post(account::execute)),
        Access::Trial => Router::new()
            .route("/trial/reset/prepare", post(trial::prepare))
            .route("/trial/reset", post(trial::execute)),
        Access::Read | Access::VirtualPc => return Router::new(),
    };
    routes
        .route_layer(from_fn(move |req: Request, next: Next| async move {
            if req.extensions().get::<Access>() != Some(&access) {
                return StatusCode::FORBIDDEN.into_response();
            }
            next.run(req).await
        }))
        .layer(axum::extract::DefaultBodyLimit::max(1024))
        .layer(Extension(actor))
        .with_state(app)
}

fn invalid(_: JsonRejection) -> ApiError {
    // Do not echo user-supplied values in deserialization errors.
    ApiError::new(StatusCode::BAD_REQUEST, "invalid_reset")
}

fn changed() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "registration_changed")
}

fn reset_failed(_: anyhow::Error) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "reset_failed")
}

fn prepared(preview: Value, audit: &store::ResetAudit) -> Json<Value> {
    Json(json!({
        "preview":preview, "reason":audit.reason, "actor":audit.actor,
        "confirmation_id":audit.operation_id, "expires_in":TTL.as_secs()
    }))
}

async fn prepare_phone(
    State(app): State<App>,
    Path(phone): Path<String>,
    Extension(actor): Extension<String>,
    input: Result<Json<Prepare>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    read::validate_phone(&phone)?;
    let reason = match input.map_err(invalid)?.0.reason {
        Reason::Reregister => "reregister",
        Reason::TestCleanup => "test_cleanup",
        Reason::OwnerChange => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_reset")),
    };
    app.with_hub(move |hub| hub.prepare_phone_reset(phone, actor, reason))
        .await
}

async fn execute_phone(
    State(app): State<App>,
    Path(phone): Path<String>,
    Extension(actor): Extension<String>,
    input: Result<Json<Execute>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    read::validate_phone(&phone)?;
    let confirmation = input.map_err(invalid)?.0.confirmation_id;
    app.with_hub(move |hub| hub.execute_phone_reset(&phone, &actor, confirmation))
        .await
}

async fn prepare(
    State(app): State<App>,
    Path(id): Path<Uuid>,
    Extension(actor): Extension<String>,
    input: Result<Json<Prepare>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let reason = match input.map_err(invalid)?.0.reason {
        Reason::Reregister => "reregister",
        Reason::OwnerChange => "owner_change",
        Reason::TestCleanup => "test_cleanup",
    };
    app.with_hub(move |hub| hub.prepare_reset(id.to_string(), actor, reason))
        .await
}

async fn execute(
    State(app): State<App>,
    Path(id): Path<Uuid>,
    Extension(actor): Extension<String>,
    input: Result<Json<Execute>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let confirmation = input.map_err(invalid)?.0.confirmation_id;
    app.with_hub(move |hub| hub.execute_reset(&id.to_string(), &actor, confirmation))
        .await
}

impl Hub {
    pub(super) fn prepare_phone_reset(
        &mut self,
        phone: String,
        actor: String,
        reason: &'static str,
    ) -> ApiResult<Json<Value>> {
        self.shared.expire();
        let resets = &mut self.shared.phone_resets;
        resets.remove(&phone);
        if resets.len() >= 256 {
            return Err(ApiError::busy());
        }
        let target = self
            .store
            .prepare_phone_reset(&phone)
            .map_err(reset_failed)?
            .ok_or_else(ApiError::not_found)?;
        if target.registration.remaining.is_empty() {
            return Err(ApiError::new(StatusCode::CONFLICT, "last_phone"));
        }
        if !target.history.review.is_empty() {
            return Err(ApiError::new(StatusCode::CONFLICT, "review_commands"));
        }
        let audit = store::ResetAudit {
            operation_id: Uuid::new_v4(),
            actor,
            name: phone.clone(),
            reason,
        };
        // The phone routes require the local OTP provider at startup.
        let preview = read::phone_impact(self.store.log(), &phone, &target, true, now_ms());
        let response = prepared(preview, &audit);
        resets.insert(
            phone,
            PhoneConfirmation {
                target,
                audit,
                expires: Instant::now() + TTL,
            },
        );
        Ok(response)
    }

    pub(super) fn execute_phone_reset(
        &mut self,
        phone: &str,
        actor: &str,
        id: Uuid,
    ) -> ApiResult<Json<Value>> {
        let resets = &mut self.shared.phone_resets;
        if !resets
            .get(phone)
            .is_some_and(|c| c.audit.operation_id == id && c.audit.actor == actor)
        {
            return Err(changed());
        }
        let c = resets.remove(phone).unwrap();
        let hash = self
            .store
            .admin_phone_reset(&c.target, &c.audit, || Instant::now() < c.expires)
            .map_err(reset_failed)?
            .ok_or_else(changed)?;
        let account = &c.target.registration.account;
        self.shared.forget_controller(account, &hash);
        self.changed(account);
        Ok(Json(
            json!({"operation_id":id, "phone":phone, "result":"removed"}),
        ))
    }

    pub(super) fn prepare_reset(
        &mut self,
        device: String,
        actor: String,
        reason: &'static str,
    ) -> ApiResult<Json<Value>> {
        self.shared.expire();
        self.shared.transitions.allow_command(device.as_ref())?;
        let resets = &mut self.shared.resets;
        resets.remove(&device);
        if resets.len() >= 256 {
            return Err(ApiError::busy());
        }
        let target = self
            .store
            .prepare_reset(&device)?
            .ok_or_else(ApiError::not_found)?;
        if !target.history.review.is_empty() {
            return Err(ApiError::new(StatusCode::CONFLICT, "review_commands"));
        }
        let log = self.store.log();
        let registration = &target.registration;
        let audit = store::ResetAudit {
            operation_id: Uuid::new_v4(),
            actor,
            name: log.alias("PC", &registration.name),
            reason,
        };
        let qr_active = self.shared.has_active_qr(&device);
        let session = self.sessions.get(&device).map(|s| s.id);
        let members: Vec<_> = registration
            .members
            .iter()
            .map(|m| read::member(log, &m.id, &m.account, m.approved))
            .collect();
        let mut preview = json!({
            "device_id":device, "name":audit.name, "at_ms":now_ms(),
            "owner":log.alias("A",&registration.owner), "members":members,
            "qr_active":qr_active, "agent_session":session.is_some()
        });
        read::add_history(&mut preview, &target.history);
        let response = prepared(preview, &audit);
        self.shared.resets.insert(
            device,
            Confirmation {
                target,
                audit,
                qr_active,
                session,
                expires: Instant::now() + TTL,
                invalidated: false,
            },
        );
        Ok(response)
    }

    pub(super) fn execute_reset(
        &mut self,
        device: &str,
        actor: &str,
        id: Uuid,
    ) -> ApiResult<Json<Value>> {
        self.shared.transitions.allow_command(device.as_ref())?;
        let resets = &mut self.shared.resets;
        if !resets
            .get(device)
            .is_some_and(|c| c.audit.operation_id == id && c.audit.actor == actor)
        {
            return Err(changed());
        }
        // Consume on the first matching attempt, including rollback and stale state.
        let c = resets.remove(device).unwrap();
        let removed = self
            .store
            .admin_reset(&c.target, &c.audit, || {
                !c.invalidated
                    && Instant::now() < c.expires
                    && self.shared.has_active_qr(device) == c.qr_active
                    && self.sessions.get(device).map(|s| s.id) == c.session
            })
            .map_err(reset_failed)?;
        if !removed {
            return Err(changed());
        }
        self.registration_removed(&c.target.registration);
        Ok(Json(
            json!({"operation_id":id, "device_id":device, "result":"removed"}),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{shared_pc::Decision, store::Phone};
    use link_protocol::AgentResult;

    pub(super) fn trial() -> anyhow::Result<(Hub, String)> {
        let mut store = store::Store::open_shared(Connection::open_in_memory()?)?;
        store.set_log(Log::channel("trial", 8, None).0);
        store.enable_admin_resets()?;
        assert!(store.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"a"), true)?);
        let device = store.identify(b"pc")?.unwrap().0;
        Ok((
            Hub {
                store,
                sessions: HashMap::new(),
                updates: HashMap::new(),
                pairings: Default::default(),
                registrations: Default::default(),
                shared: Default::default(),
            },
            device,
        ))
    }

    fn prepare(hub: &mut Hub, device: &str) -> ApiResult<Uuid> {
        let data = hub.prepare_reset(device.into(), "admin".into(), "reregister")?;
        Ok(serde_json::from_value(data.0["confirmation_id"].clone()).unwrap())
    }

    pub(super) fn two_phones() -> anyhow::Result<(Hub, String, String, String)> {
        use store::otp::{Actor, Operation, Verifier};
        let (mut hub, pc) = trial()?;
        let db = &mut hub.store;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &[1; 32]);
        let verifier = || Verifier {
            key: &key,
            recipient: &[2; 32],
        };
        let actor = Actor {
            account: "A".into(),
            client: pairing::digest("second"),
        };
        let op = Operation::Register {
            name: "Phone".into(),
        };
        let issued = db.issue_challenge(&actor, &op, verifier(), 1).unwrap();
        db.finish_delivery(issued.id, true, 1).unwrap();
        db.confirm_challenge(
            &actor,
            issued.id,
            verifier(),
            &issued.code,
            issued.token.as_deref(),
            2,
        )
        .unwrap();
        let phones = db.controllers("A", None, true)?;
        let alias = |n: usize| {
            db.log()
                .alias("P", phones["controllers"][n]["id"].as_str().unwrap())
        };
        let (first, second) = (alias(0), alias(1));
        Ok((hub, pc, first, second))
    }

    pub(super) fn phone_id(hub: &mut Hub, phone: &str) -> ApiResult<Uuid> {
        let data = hub.prepare_phone_reset(phone.into(), "admin".into(), "test_cleanup")?;
        Ok(serde_json::from_value(data.0["confirmation_id"].clone()).unwrap())
    }

    #[test]
    fn phone_confirmation_expires_and_competing_resets_preserve_one_controller(
    ) -> anyhow::Result<()> {
        let (mut hub, _, first, second) = two_phones()?;
        let id = phone_id(&mut hub, &first).unwrap();
        assert!(hub.execute_phone_reset(&first, "other", id).is_err());
        hub.shared.phone_resets.get_mut(&first).unwrap().expires = Instant::now();
        assert!(hub.execute_phone_reset(&first, "admin", id).is_err());
        assert!(hub.shared.phone_resets.is_empty());
        let a = phone_id(&mut hub, &first).unwrap();
        let b = phone_id(&mut hub, &second).unwrap();
        assert!(hub.execute_phone_reset(&second, "admin", a).is_err());
        assert!(hub.execute_phone_reset(&second, "admin", b).is_ok());
        assert!(hub.execute_phone_reset(&first, "admin", a).is_err());
        assert_eq!(phone_id(&mut hub, &first).unwrap_err().code, "last_phone");
        assert!(hub.store.use_controller("A", b"a", "mobile")?);
        Ok(())
    }

    #[test]
    fn phone_reset_rechecks_account_commands_even_after_recovery() -> anyhow::Result<()> {
        let (mut hub, pc, first, second) = two_phones()?;
        let a = phone_id(&mut hub, &first).unwrap();
        let b = phone_id(&mut hub, &second).unwrap();
        let key = Uuid::new_v4();
        let (cmd, _) = hub
            .store
            .accept("A", &pc, key, Action::LauncherOpen, 1)?
            .unwrap();
        assert!(hub.execute_phone_reset(&first, "admin", a).is_err());
        assert_eq!(
            phone_id(&mut hub, &first).unwrap_err().code,
            "review_commands"
        );
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.started(&pc, &cmd.id, 3)?;
        assert_eq!(
            phone_id(&mut hub, &first).unwrap_err().code,
            "review_commands"
        );
        hub.store.recover(4, |_| false)?;
        assert_eq!(
            phone_id(&mut hub, &first).unwrap_err().code,
            "review_commands"
        );
        hub.store.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            5,
        )?;
        assert!(hub.execute_phone_reset(&second, "admin", b).is_err());
        let id = phone_id(&mut hub, &first).unwrap();
        assert!(hub.execute_phone_reset(&first, "admin", id).is_ok());
        assert_eq!(hub.store.prior_request("A", key)?.unwrap().id, cmd.id);
        assert!(!hub.store.use_controller("A", b"a", "mobile")?);
        Ok(())
    }

    #[test]
    fn phone_reset_detects_resubmitted_membership_and_preserves_grants() -> anyhow::Result<()> {
        let (mut hub, pc, first, _) = two_phones()?;
        let db = &mut hub.store;
        assert!(db.claim_pc(b"work", "PC", "B", "B***", Phone::test(b"b"), true)?);
        let work = db.identify(b"work")?.unwrap().0;
        assert!(db.request_member(&work, "A", "A***", Phone::test(b"a"))?);
        let id = phone_id(&mut hub, &first).unwrap();
        let application = hub.store.access_list("A")?[0].id.clone();
        hub.store.decide("A", &application, Decision::Withdraw)?;
        assert!(hub
            .store
            .request_member(&work, "A", "A***", Phone::test(b"a"))?);
        assert!(hub.execute_phone_reset(&first, "admin", id).is_err());
        let id = phone_id(&mut hub, &first).unwrap();
        let replacement = hub.store.access_list("A")?[0].id.clone();
        hub.store.decide("B", &replacement, Decision::Approve)?;
        assert!(hub.execute_phone_reset(&first, "admin", id).is_err());
        let db = &mut hub.store;
        assert!(db.claim_pc(b"other", "PC", "B", "B***", Phone::test(b"b"), true)?);
        let other = db.identify(b"other")?.unwrap().0;
        assert!(db.request_member(&other, "A", "A***", Phone::test(b"a"))?);
        let pending = db.access_list("A")?[0].id.clone();
        let id = phone_id(&mut hub, &first).unwrap();
        assert!(hub.execute_phone_reset(&first, "admin", id).is_ok());
        assert!(hub.store.can_control("A", &pc)? && hub.store.can_control("A", &work)?);
        assert_eq!(hub.store.access_list("A")?[0].id, pending);
        assert_eq!(hub.store.member("A", &other)?, Some(false));
        assert!(hub.store.use_controller("B", b"b", "mobile")?);
        Ok(())
    }

    #[test]
    fn confirmation_expires_and_cannot_cross_actors_or_applications() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let id = prepare(&mut hub, &pc).unwrap();
        assert!(hub.execute_reset(&pc, "other", id).is_err());
        hub.shared.resets.get_mut(&pc).unwrap().expires = Instant::now();
        assert!(hub.execute_reset(&pc, "admin", id).is_err());
        assert!(hub.shared.resets.is_empty());
        assert!(hub
            .store
            .request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        let id = prepare(&mut hub, &pc).unwrap();
        let application = &hub.store.access_list("B")?[0].id;
        hub.store.decide("B", application, Decision::Withdraw)?;
        assert!(hub
            .store
            .request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        assert!(hub.execute_reset(&pc, "admin", id).is_err());
        let id = prepare(&mut hub, &pc).unwrap();
        let replacement = &hub.store.access_list("B")?[0].id;
        hub.store.decide("A", replacement, Decision::Approve)?;
        assert!(hub.execute_reset(&pc, "admin", id).is_err());
        assert!(hub.store.can_control("B", &pc)?);
        let id = prepare(&mut hub, &pc).unwrap();
        assert!(hub.execute_reset(&pc, "admin", id).is_ok());
        assert!(hub.execute_reset(&pc, "admin", id).is_err());
        assert!(!hub.store.can_control("B", &pc)?);
        Ok(())
    }

    #[test]
    fn new_command_blocks_confirmation_even_if_recovered_before_execution() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let old = prepare(&mut hub, &pc).unwrap();
        let key = Uuid::new_v4();
        let (cmd, _) = hub
            .store
            .accept("A", &pc, key, Action::LauncherOpen, 1)?
            .unwrap();
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.started(&pc, &cmd.id, 3)?;
        hub.store.recover(4, |_| false)?;
        hub.store.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            5,
        )?;
        assert_eq!(
            hub.execute_reset(&pc, "admin", old).unwrap_err().code,
            "registration_changed"
        );
        let new = prepare(&mut hub, &pc).unwrap();
        assert!(hub.execute_reset(&pc, "admin", new).is_ok());
        assert_eq!(hub.store.prior_request("A", key)?.unwrap().id, cmd.id);
        Ok(())
    }

    #[test]
    fn running_and_unresolved_grants_block_reset_until_recovery() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let (cmd, _) = hub
            .store
            .accept("A", &pc, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.started(&pc, &cmd.id, 3)?;
        assert_eq!(prepare(&mut hub, &pc).unwrap_err().code, "review_commands");
        hub.store.recover(4, |_| false)?;
        assert_eq!(prepare(&mut hub, &pc).unwrap_err().code, "review_commands");
        hub.store.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            5,
        )?;
        assert!(prepare(&mut hub, &pc).is_ok());
        Ok(())
    }
}
