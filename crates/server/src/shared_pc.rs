use super::*;
use auth::{Identity, Login};
use pairing::{digest, secret};
use serde::Deserialize;
use serde_json::{json, Value};

pub mod game_download;
#[cfg(debug_assertions)]
pub mod game_trial;
pub mod management;
pub mod policy;
pub mod update_trial;

type Hash = [u8; 32];
const TTL: Duration = Duration::from_secs(300);

// Only an explicitly pending installation can start without a database row.
// A rejected Bearer credential must never turn into an empty PC.
#[derive(Clone, Copy)]
struct PcKey {
    hash: Hash,
    setup: bool,
}

impl PcKey {
    fn parse(headers: &HeaderMap) -> ApiResult<Self> {
        if let Some(value) = headers
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("LinkSetup "))
        {
            if value.len() != 64
                || !value
                    .bytes()
                    .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
            {
                return Err(auth::unauthorized());
            }
            return Ok(Self {
                hash: digest(value),
                setup: true,
            });
        }
        Ok(Self {
            hash: digest(auth::bearer(headers)?),
            setup: false,
        })
    }

    fn current(self, store: &store::Store) -> ApiResult<Option<store::SharedPc>> {
        match store.installation(&self.hash)? {
            Some(None) if self.setup => Err(auth::unauthorized()),
            Some(pc) => Ok(pc),
            None if self.setup => Ok(None),
            None => Err(auth::unauthorized()),
        }
    }
}

struct Preview {
    identity: Identity,
    login: Login,
    phone: Hash,
    name: String,
}

impl Preview {
    fn registration(&self) -> store::Phone<'_> {
        store::Phone {
            token: &self.phone,
            client_id: &self.login.client_id,
            name: &self.name,
        }
    }
}

struct Ticket {
    agent: PcKey,
    name: String,
    target: Option<String>,
    expires: Instant,
    preview: Option<Preview>,
    claim: Option<Uuid>,
}

#[derive(Clone, PartialEq)]
struct ControllerActor {
    account: String,
    phone: Hash,
    client_id: String,
}

struct UnlinkConfirmation {
    id: Uuid,
    actor: ControllerActor,
    preview: store::UnlinkPreview,
    expires: Instant,
}

#[derive(Default)]
pub struct Registrations {
    pub transitions: update_trial::Reservations,
    tickets: HashMap<Hash, Ticket>,
    unlinks: HashMap<String, UnlinkConfirmation>,
    pub resets: HashMap<String, admin::Confirmation>,
    pub phone_resets: HashMap<String, admin::PhoneConfirmation>,
    pub member_resets: HashMap<(Uuid, Uuid), admin::MemberConfirmation>,
    pub account_resets: HashMap<String, admin::AccountConfirmation>,
    pub trial_reset: Option<admin::TrialConfirmation>,
}

#[derive(Default, PartialEq)]
pub struct TrialActivity {
    pub qrs: usize,
    pub claims: usize,
    pub unlinks: usize,
}

impl TrialActivity {
    pub fn has_tickets(&self) -> bool {
        self.qrs + self.claims > 0
    }
}

impl Registrations {
    pub fn trial_activity(&self) -> TrialActivity {
        let now = Instant::now();
        let mut activity = TrialActivity {
            unlinks: self.unlinks.values().filter(|c| c.expires > now).count(),
            ..Default::default()
        };
        // Include first-time setup tickets and frozen claims, which have no device ID.
        for ticket in self.tickets.values().filter(|t| t.expires > now) {
            if ticket.claim.is_some() {
                activity.claims += 1;
            } else {
                activity.qrs += 1;
            }
        }
        activity
    }

    fn invalidate_trial(&mut self) {
        if let Some(c) = &mut self.trial_reset {
            c.invalidated = true;
        }
    }

    pub fn membership_changed(&mut self, device: &str) {
        self.unlinks.remove(device);
        self.invalidate_reset(device);
    }

    pub fn invalidate_reset(&mut self, device: &str) {
        self.invalidate_trial();
        for confirmation in self.account_resets.values_mut() {
            confirmation.invalidate(device);
        }
        if let Some(reset) = self.resets.get_mut(device) {
            reset.invalidated = true;
        }
    }

    pub fn has_active_qr(&self, device: &str) -> bool {
        self.active_qr_devices().any(|target| target == device)
    }

    pub fn active_qr_devices(&self) -> impl Iterator<Item = &str> {
        let now = Instant::now();
        self.tickets
            .values()
            .filter(move |ticket| ticket.claim.is_none() && ticket.expires > now)
            .filter_map(|ticket| ticket.target.as_deref())
    }

    pub fn forget_controller(&mut self, account: &str, hash: &[u8]) {
        self.forget_previews(account, Some(hash));
    }

    pub fn forget_previews(&mut self, account: &str, phone: Option<&[u8]>) {
        self.unlinks.retain(|_, c| {
            c.actor.account != account || phone.is_some_and(|hash| c.actor.phone != hash)
        });
        self.tickets.retain(|_, ticket| {
            if ticket.preview.as_ref().is_some_and(|p| {
                p.identity.account == account && phone.is_none_or(|hash| p.phone == hash)
            }) {
                // A frozen claim must disappear from the PC before another applicant can scan.
                ticket.preview = None;
                return ticket.claim.is_none();
            }
            true
        });
    }

    pub fn expire(&mut self) {
        let now = Instant::now();
        self.transitions.expire(now);
        self.tickets.retain(|_, v| v.expires > now);
        self.unlinks.retain(|_, v| v.expires > now);
        self.resets.retain(|_, v| v.expires > now);
        self.phone_resets.retain(|_, v| v.expires > now);
        self.member_resets.retain(|_, v| v.expires > now);
        self.account_resets.retain(|_, v| v.expires > now);
        if self.trial_reset.as_ref().is_some_and(|c| c.expires <= now) {
            self.trial_reset = None;
        }
    }
    fn ticket(&mut self, qr: &Hash) -> ApiResult<&mut Ticket> {
        self.expire();
        self.tickets
            .get_mut(qr)
            .filter(|t| t.claim.is_none())
            .ok_or_else(ApiError::not_found)
    }
    fn active(&mut self, agent: &Hash) -> Option<&Ticket> {
        self.expire();
        self.tickets.values().find(|t| t.agent.hash == *agent)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    name: String,
    device_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scan {
    qr: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScanAccess {
    qr: String,
    controller_name: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claim {
    claim_id: Uuid,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Application {
    qr: String,
    controller_token: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    decision: Decision,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewUnlink {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Unlink {
    confirmation_id: Uuid,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
    Revoke,
    Withdraw,
    Leave,
}

fn conflict() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "registration_changed")
}
fn denied() -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, "controller_required")
}
fn controller(headers: &HeaderMap) -> Option<Hash> {
    headers
        .get("link-controller-token")
        .and_then(|h| h.to_str().ok())
        .map(digest)
}

fn status(hub: &mut Hub, agent: PcKey) -> ApiResult<Json<Value>> {
    // Approval can commit and be undone before the Agent sees its first success.
    // Only a status read may recover this key. All mutations require Bearer now.
    let recovered = agent.setup && hub.store.recover_setup(&agent.hash)?;
    let current = if recovered {
        None
    } else {
        agent.current(&hub.store)?
    };
    let active = hub.shared.active(&agent.hash);
    let claim_id = active.and_then(|t| t.claim);
    let applicant = active
        .filter(|t| t.claim.is_some())
        .and_then(|t| t.preview.as_ref());
    let mut value = json!({
        "device_id":current.as_ref().map(|p| &p.id),
        "name":current.as_ref().map(|p| &p.name).or_else(||active.map(|t| &t.name)),
        "owner_hint":current.as_ref().map(|p| &p.hint),
        "qr_active":active.is_some() && claim_id.is_none(),
        "claim_id":claim_id,"applicant_hint":applicant.map(|p| &p.identity.hint)
    });
    if recovered {
        value["setup_complete"] = json!(true);
    }
    Ok(Json(value))
}

async fn enroll(State(app): State<App>) -> ApiResult<(StatusCode, Json<Value>)> {
    let token = secret();
    app.with_hub(move |hub| {
        hub.store.enroll(&digest(&token))?;
        Ok((StatusCode::CREATED, Json(json!({"agent_token":token}))))
    })
    .await
}

async fn read(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let agent = PcKey::parse(&headers)?;
    let login = headers
        .get("link-management-login")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| Uuid::parse_str(v).ok());
    app.with_hub(move |hub| {
        let Json(mut result) = status(hub, agent)?;
        if let Some(login) = login.filter(|_| !agent.setup) {
            if let Some(pc) = agent.current(&hub.store)? {
                if let Some(state) = management::describe(hub, &pc, login)? {
                    result["management"] = json!(state);
                }
                if let Some(state) = management::describe_games(hub, &pc, login)? {
                    result["game_control"] = json!(state);
                }
                if management::legacy_member_approval(hub, &pc, login)? {
                    result["member_management"] = json!("approved");
                }
                for (feature, method) in management::MEMBER_SCOPES {
                    if let Some(state) =
                        management::describe_member_scope(hub, &pc, login, feature, method)?
                    {
                        result[method] = json!(state);
                    }
                }
            }
        }
        Ok(Json(result))
    })
    .await
}

async fn issue(
    State(app): State<App>,
    headers: HeaderMap,
    Json(target): Json<Target>,
) -> ApiResult<Json<Value>> {
    let agent = PcKey::parse(&headers)?;
    pairing::validate_name(&target.name)?;
    app.with_hub(move |hub| {
        let current = agent.current(&hub.store)?;
        // A lost confirmation response may leave the PC in setup mode. A status
        // read recovers it, but it must use its regular credential to share access.
        if agent.setup && current.is_some() {
            return Err(conflict());
        }
        if current.as_ref().map(|p| &p.id) != target.device_id.as_ref()
            || current.is_some_and(|p| p.name != target.name)
        {
            return Err(conflict());
        }
        hub.shared.expire();
        if let Some(device) = &target.device_id {
            hub.shared.transitions.allow_command(device)?;
        }
        let tickets = &mut hub.shared.tickets;
        tickets.retain(|_, t| t.agent.hash != agent.hash);
        if tickets.len() >= 256
            || (agent.setup && tickets.values().filter(|t| t.agent.setup).count() >= 128)
        {
            return Err(ApiError::busy());
        }
        let qr = format!("uneekor-link:register:v2:{}", secret());
        let device = target.device_id.clone();
        tickets.insert(
            digest(&qr),
            Ticket {
                agent,
                name: target.name,
                target: target.device_id,
                expires: Instant::now() + TTL,
                preview: None,
                claim: None,
            },
        );
        if let Some(device) = device {
            hub.shared.invalidate_reset(&device);
        } else {
            hub.shared.invalidate_trial();
        }
        Ok(Json(json!({"qr":qr,"expires_in":TTL.as_secs()})))
    })
    .await
}

async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Scan>,
) -> ApiResult<StatusCode> {
    let agent = PcKey::parse(&headers)?;
    let qr = digest(&input.qr);
    app.with_hub(move |hub| {
        agent.current(&hub.store)?;
        if !hub
            .shared
            .tickets
            .get(&qr)
            .is_some_and(|t| t.agent.hash == agent.hash && t.agent.setup == agent.setup)
        {
            return Err(ApiError::not_found());
        }
        hub.shared.tickets.remove(&qr);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<ScanAccess>,
) -> ApiResult<Json<Value>> {
    let name = input.controller_name.unwrap_or_else(|| "휴대폰".into());
    pairing::validate_name(&name)?;
    let login = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let identity = app.auth.identity(&headers).await?;
    let qr = digest(&input.qr);
    let known = controller(&headers);
    app.with_hub(move |hub| {
        let t = hub.shared.ticket(&qr)?;
        let current = t.agent.current(&hub.store)?;
        let account = &identity.account;
        let intent = match &current {
            None => "claim",
            Some(p) if &p.owner == account => "owner",
            Some(p) => match hub.store.member(account, &p.id)? {
                Some(true) => "member",
                Some(false) => "pending",
                None => "request",
            },
        };
        let mut issued = None;
        let phone = if hub.store.has_controller_account(account)? {
            let hash = known.ok_or_else(denied)?;
            if !hub.store.use_controller(account, &hash, &login.client_id)? {
                return Err(denied());
            }
            hash
        } else {
            let token = secret();
            let hash = digest(&token);
            issued = Some(token);
            hash
        };
        let response = json!({"name":t.name,"intent":intent,"device_id":t.target,
            "owner_hint":current.map(|p|p.hint),"controller_token":issued});
        if matches!(intent, "claim" | "request") {
            t.preview = Some(Preview {
                identity,
                login,
                phone,
                name,
            });
            hub.shared.invalidate_trial();
        }
        Ok(Json(response))
    })
    .await
}

async fn request(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Application>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let login = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let account = login.owner(&app.auth).await?;
    let phone = digest(&input.controller_token);
    let qr = digest(&input.qr);
    app.with_hub(move |hub| {
        let t = hub.shared.ticket(&qr)?;
        let p = t
            .preview
            .as_ref()
            .filter(|p| {
                p.identity.account == account
                    && p.phone == phone
                    && p.login.client_id == login.client_id
                    && p.login.fingerprint() == login.fingerprint()
            })
            .ok_or_else(ApiError::not_found)?;
        let state = if let Some(device) = &t.target {
            let owner = t.agent.current(&hub.store)?.ok_or_else(conflict)?.owner;
            if !hub
                .store
                .request_member(device, &account, &p.identity.hint, p.registration())?
            {
                return Err(conflict());
            }
            // Even an application withdrawn before confirmation changed the group.
            let device = device.clone();
            hub.shared.membership_changed(&device);
            hub.shared.tickets.remove(&qr);
            hub.changed(&owner);
            hub.changed(&account);
            "pending"
        } else {
            if hub.store.has_controller_account(&account)?
                && !hub
                    .store
                    .use_controller(&account, &phone, &login.client_id)?
            {
                return Err(denied());
            }
            // Freeze the applicant. A second scan can no longer replace the person shown on the PC.
            t.claim = Some(Uuid::new_v4());
            "awaiting_pc"
        };
        Ok((StatusCode::ACCEPTED, Json(json!({"state":state}))))
    })
    .await
}

async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Claim>,
) -> ApiResult<Json<Value>> {
    let agent = PcKey::parse(&headers)?;
    let id = input.claim_id;
    let login = app
        .with_hub(move |hub| {
            agent.current(&hub.store)?;
            hub.shared
                .active(&agent.hash)
                .filter(|t| t.claim == Some(id) && t.agent.setup == agent.setup)
                .and_then(|t| t.preview.as_ref())
                .map(|p| p.login.clone())
                .ok_or_else(ApiError::not_found)
        })
        .await?;
    let account = login.owner(&app.auth).await?;
    app.with_hub(move |hub| {
        // Recheck cancellation, expiry and applicant after the external account request.
        let t = hub
            .shared
            .active(&agent.hash)
            .filter(|t| t.claim == Some(id) && t.agent.setup == agent.setup)
            .ok_or_else(ApiError::not_found)?;
        let p = t
            .preview
            .as_ref()
            .filter(|p| p.identity.account == account)
            .ok_or_else(auth::unauthorized)?;
        if !hub.store.claim_pc(
            &agent.hash,
            &t.name,
            &account,
            &p.identity.hint,
            p.registration(),
            agent.setup,
        )? {
            return Err(conflict());
        }
        hub.shared.tickets.retain(|_, t| t.agent.hash != agent.hash);
        hub.changed(&account);
        status(hub, agent)
    })
    .await
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Change>,
) -> ApiResult<StatusCode> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    app.with_hub(move |hub| {
        actor.authorize(&hub.store)?;
        let account = actor.account;
        let removed = if matches!(input.decision, Decision::Revoke | Decision::Leave) {
            hub.store
                .access_list(&account)?
                .into_iter()
                .find(|r| r.id == id.to_string())
        } else {
            None
        };
        let other_account = hub
            .store
            .decide(&account, &id.to_string(), input.decision)?
            .ok_or_else(ApiError::not_found)?;
        if let Some(row) = removed {
            hub.member_changed(&row.device_id, &row.id);
        }
        hub.changed(&other_account);
        hub.changed(&account);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

impl ControllerActor {
    async fn verify(app: &App, headers: &HeaderMap) -> ApiResult<Self> {
        let login = Login::from_headers(headers, auth::bearer(headers)?)?;
        Ok(Self {
            account: login.owner(&app.auth).await?,
            phone: controller(headers).ok_or_else(denied)?,
            client_id: login.client_id,
        })
    }

    fn authorize(&self, store: &store::Store) -> ApiResult<()> {
        if !store.use_controller(&self.account, &self.phone, &self.client_id)? {
            return Err(denied());
        }
        Ok(())
    }
}

impl Hub {
    fn preview_unlink(&mut self, actor: ControllerActor, device: &str) -> ApiResult<Json<Value>> {
        actor.authorize(&self.store)?;
        let preview = self
            .store
            .unlink_preview(&actor.account, device)?
            .ok_or_else(ApiError::not_found)?;
        self.shared.expire();
        let confirmations = &mut self.shared.unlinks;
        if confirmations.len() >= 256 && !confirmations.contains_key(device) {
            return Err(ApiError::busy());
        }
        let id = Uuid::new_v4();
        let count = preview.members.iter().filter(|m| m.approved).count();
        let response = json!({
            "device_id": device, "name": preview.name, "member_count": count,
            "pending_count": preview.members.len() - count,
            "confirmation_id": id, "expires_in": TTL.as_secs(),
        });
        confirmations.insert(
            device.into(),
            UnlinkConfirmation {
                id,
                actor,
                preview,
                expires: Instant::now() + TTL,
            },
        );
        self.shared.invalidate_trial();
        Ok(Json(response))
    }

    fn unlink(&mut self, actor: ControllerActor, device: &str, id: Uuid) -> ApiResult<StatusCode> {
        actor.authorize(&self.store)?;
        if !self.store.owns(&actor.account, device)? {
            return Err(ApiError::not_found());
        }
        self.shared.expire();
        let confirmation = self
            .shared
            .unlinks
            .get(device)
            .filter(|c| c.actor == actor && c.id == id)
            .ok_or_else(conflict)?;
        self.shared.transitions.allow_command(device)?;
        match self
            .store
            .unlink_pc(&actor.account, device, &confirmation.preview, now_ms())?
        {
            store::UnlinkResult::Missing => return Err(ApiError::not_found()),
            store::UnlinkResult::Changed => {
                self.shared.unlinks.remove(device);
                return Err(conflict());
            }
            store::UnlinkResult::Removed => {}
        }
        let confirmation = self.shared.unlinks.remove(device).unwrap();
        self.registration_removed(&confirmation.preview);
        Ok(StatusCode::NO_CONTENT)
    }

    // Both Owner unlink and local admin reset must commit before touching live state.
    pub fn registration_removed(&mut self, registration: &store::UnlinkPreview) {
        let device = &registration.device_id;
        if let Some(session) = self.sessions.remove(device) {
            self.store.log().closed(session.id, "registration_removed");
        }
        self.shared
            .tickets
            .retain(|_, t| t.target.as_deref() != Some(device));
        self.changed(&registration.owner);
        for member in &registration.members {
            self.changed(&member.account);
        }
        self.shared.unlinks.remove(device);
        self.shared.resets.remove(device);
    }
}

async fn preview_unlink(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(_): Json<PreviewUnlink>,
) -> ApiResult<Json<Value>> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    app.with_hub(move |hub| hub.preview_unlink(actor, &id.to_string()))
        .await
}

async fn unlink(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Unlink>,
) -> ApiResult<StatusCode> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    app.with_hub(move |hub| hub.unlink(actor, &id.to_string(), input.confirmation_id))
        .await
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .merge(controllers::routes(limits))
        .route("/v1/pc/enroll", limits.route(Group::Create, post(enroll)))
        .route("/v1/pc", limits.route(Group::Exchange, get(read)))
        .route(
            "/v1/pc/management",
            limits.route(Group::Exchange, post(management::confirm)),
        )
        .route("/v1/pc/qr", limits.route(Group::Create, post(issue)))
        .route("/v1/pc/cancel", limits.route(Group::Revoke, post(cancel)))
        .route(
            "/v1/pc/confirm",
            limits.route(Group::Approve, post(confirm)),
        )
        .route(
            "/v1/access/preview",
            limits.route(Group::Approve, post(preview)),
        )
        .route(
            "/v1/access/request",
            limits.route(Group::Approve, post(request)),
        )
        .route("/v1/access/{id}", limits.route(Group::Revoke, post(decide)))
        .route(
            "/v1/access/{id}/permissions",
            limits.route(Group::Revoke, put(policy::edit)),
        )
        .route(
            "/v1/devices/{id}/unlink/preview",
            limits.route(Group::Read, post(preview_unlink)),
        )
        .route(
            "/v1/devices/{id}/unlink",
            limits.route(Group::Revoke, post(unlink)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn active_qr_is_scoped_and_does_not_consume_or_expire_tickets() {
        let mut registrations = Registrations::default();
        let qr = digest("qr");
        registrations.tickets.insert(
            qr,
            Ticket {
                agent: PcKey {
                    hash: digest("agent"),
                    setup: false,
                },
                name: "PC".into(),
                target: Some("home".into()),
                expires: Instant::now() + TTL,
                preview: None,
                claim: None,
            },
        );
        assert!(!registrations.has_active_qr("work"));
        assert!(registrations.has_active_qr("home"));
        registrations.tickets.get_mut(&qr).unwrap().expires = Instant::now();
        assert!(!registrations.has_active_qr("home"));
        assert!(registrations.tickets.contains_key(&qr));
    }

    #[test]
    fn offline_unlink_is_owner_only_scoped_and_expires() -> anyhow::Result<()> {
        let mut hub = Hub {
            store: store::Store::open_shared(Connection::open_in_memory()?)?,
            sessions: HashMap::new(),
            updates: HashMap::new(),
            pairings: Default::default(),
            registrations: Default::default(),
            shared: Default::default(),
        };
        let actor = |name: &str| ControllerActor {
            account: name.into(),
            phone: digest(name),
            client_id: "mobile".into(),
        };
        for pc in [b"home", b"work"] {
            assert!(hub.store.claim_pc(
                pc,
                "PC",
                "A",
                "A***",
                store::Phone::test(&digest("A")),
                true
            )?);
        }
        let home = hub.store.identify(b"home")?.unwrap().0;
        let work = hub.store.identify(b"work")?.unwrap().0;
        assert!(hub
            .store
            .request_member(&home, "B", "B***", store::Phone::test(&digest("B")))?);
        let application = &hub.store.access_list("B")?[0].id;
        hub.store.decide("A", application, Decision::Approve)?;
        assert_eq!(
            hub.preview_unlink(actor("B"), &home).unwrap_err().status,
            StatusCode::NOT_FOUND
        );
        let wrong_phone = ControllerActor {
            phone: digest("B"),
            ..actor("A")
        };
        assert_eq!(
            hub.preview_unlink(wrong_phone, &home).unwrap_err().status,
            StatusCode::FORBIDDEN
        );
        let preview = |hub: &mut Hub| {
            let data = hub.preview_unlink(actor("A"), &home).unwrap().0;
            assert_eq!(data["name"], "PC");
            assert_eq!(data["device_id"], home);
            assert_eq!(data["member_count"], 1);
            assert_eq!(data["pending_count"], 0);
            serde_json::from_value::<Uuid>(data["confirmation_id"].clone()).unwrap()
        };
        let expired = preview(&mut hub);
        hub.shared.unlinks.get_mut(&home).unwrap().expires = Instant::now();
        assert_eq!(
            hub.unlink(actor("A"), &home, expired).unwrap_err().status,
            StatusCode::CONFLICT
        );
        let replace = preview(&mut hub);
        let id = preview(&mut hub);
        assert_eq!(
            hub.unlink(actor("A"), &home, replace).unwrap_err().status,
            StatusCode::CONFLICT
        );
        assert_eq!(
            hub.unlink(actor("B"), &home, id).unwrap_err().status,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            hub.unlink(actor("A"), &work, id).unwrap_err().status,
            StatusCode::CONFLICT
        );
        let other = ControllerActor {
            client_id: "other".into(),
            ..actor("A")
        };
        assert_eq!(
            hub.unlink(other, &home, id).unwrap_err().status,
            StatusCode::FORBIDDEN
        );
        assert!(hub
            .store
            .request_member(&home, "C", "C***", store::Phone::test(&digest("C")))?);
        assert_eq!(
            hub.unlink(actor("A"), &home, id).unwrap_err().status,
            StatusCode::CONFLICT
        );
        assert!(hub.store.owns("A", &home)?);
        let data = hub.preview_unlink(actor("A"), &home).unwrap().0;
        assert_eq!(data["pending_count"], 1);
        let id = serde_json::from_value(data["confirmation_id"].clone())?;
        let receivers = ["A", "B", "C", "D"].map(|name| {
            let (tx, rx) = watch::channel(());
            hub.updates.insert(name.into(), tx);
            rx
        });
        assert_eq!(
            hub.unlink(actor("A"), &home, id).unwrap(),
            StatusCode::NO_CONTENT
        );
        assert_eq!(
            receivers.map(|r| r.has_changed().unwrap()),
            [true, true, true, false]
        );
        assert!(hub.store.owns("A", &work)?);
        assert_eq!(
            hub.unlink(actor("A"), &home, id).unwrap_err().status,
            StatusCode::NOT_FOUND
        );
        Ok(())
    }

    #[test]
    fn setup_is_explicit_and_does_not_create_an_installation() -> anyhow::Result<()> {
        let store = store::Store::open_shared(rusqlite::Connection::open_in_memory()?)?;
        let mut headers = HeaderMap::new();
        let secret = secret();
        for invalid in ["", "garbage", &"F".repeat(64), &"0".repeat(63)] {
            headers.insert(AUTHORIZATION, format!("LinkSetup {invalid}").parse()?);
            assert!(PcKey::parse(&headers).is_err());
        }
        headers.insert(AUTHORIZATION, format!("LinkSetup {secret}").parse()?);
        let pending = PcKey::parse(&headers).unwrap();
        assert!(pending.current(&store).unwrap().is_none());
        assert!(store.installation(&pending.hash)?.is_none());
        headers.insert(AUTHORIZATION, format!("Bearer {secret}").parse()?);
        assert!(PcKey::parse(&headers).unwrap().current(&store).is_err());
        Ok(())
    }

    #[test]
    fn expired_claim_is_neither_confirmable_nor_scannable() {
        let agent = PcKey {
            hash: digest("PC"),
            setup: true,
        };
        let qr = digest("QR");
        let mut pending = Registrations::default();
        pending.tickets.insert(
            qr,
            Ticket {
                agent,
                name: "Home".into(),
                target: None,
                expires: Instant::now(),
                preview: None,
                claim: Some(Uuid::new_v4()),
            },
        );
        assert!(pending.active(&agent.hash).is_none());
        assert!(pending.ticket(&qr).is_err());
        assert!(pending.tickets.is_empty());
    }
}
