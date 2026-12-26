use super::*;
use auth::Login;
use pairing::{digest, secret};
use serde::Deserialize;
use serde_json::{json, Value};

const TTL: Duration = Duration::from_secs(300);
type Hash = [u8; 32];

pub struct Controller {
    login: Login,
    account: String,
    token: Hash,
    membership: Option<String>,
    pub version: u8,
    pub session_id: Option<Uuid>,
    pub expected: Option<Uuid>,
}

pub struct PendingStart {
    pub(crate) access: shared_pc::management::Access,
    pub management_revision: Uuid,
    pub id: String,
    pub start_by_ms: i64,
    pub action: Action,
    pub launcher_instance: Option<Uuid>,
    pub phone: Controller,
}

impl Controller {
    pub fn account(&self) -> &str {
        &self.account
    }

    pub fn software_scope(&self) -> (Hash, Option<String>) {
        (self.token, self.membership.clone())
    }

    pub async fn verify(
        app: &App,
        headers: &HeaderMap,
        owner: &str,
        req: &SubmitCommand,
        attempt: &admin::Attempt,
    ) -> ApiResult<Self> {
        let token = headers
            .get("link-controller-token")
            .and_then(|v| v.to_str().ok())
            .map(digest)
            .ok_or_else(Self::denied)?;
        let key = req.request_key;
        let device = req.device_id.clone();
        let account = owner.to_string();
        let mut phone = Self {
            login: Login::from_headers(headers, auth::bearer(headers)?)?,
            version: app_version(headers),
            account: account.clone(),
            token,
            membership: None,
            session_id: None,
            expected: shared_pc::policy::expected(headers)?,
        };
        if app.auth.shared_pc() {
            let attempt = attempt.clone();
            let client = phone.login.client_id.clone();
            (phone.session_id, phone.membership) = app
                .with_hub(move |hub| {
                    attempt.controller(&hub.store, &account, &token, &client, &device);
                    Ok((
                        hub.sessions.get(&device).map(|s| s.id),
                        hub.store.membership_id(&account, &device)?,
                    ))
                })
                .await?;
            return Ok(phone);
        }
        let session = app
            .with_hub(move |hub| {
                hub.store
                    .default_device(&account, &token)?
                    .ok_or_else(Self::denied)?;
                // A retry must recover the original result even after the launcher signs out.
                if hub.store.prior_request(&account, key)?.is_some() {
                    return Ok(None);
                }
                Ok(hub
                    .sessions
                    .get(&device)
                    .filter(|s| s.owner == account)
                    .and_then(|s| s.launcher.clone().map(|login| (s.id, login))))
            })
            .await?;
        if let Some((id, login)) = session {
            match login.owner(&app.auth).await {
                Ok(account) if account == owner => phone.session_id = Some(id),
                Err(e) if e.status == StatusCode::SERVICE_UNAVAILABLE => return Err(e),
                _ => {
                    return Err(ApiError::new(
                        StatusCode::CONFLICT,
                        "launcher_session_changed",
                    ))
                }
            }
        }
        Ok(phone)
    }

    fn denied() -> ApiError {
        ApiError::new(StatusCode::FORBIDDEN, "controller_required")
    }

    pub fn authorize(&self, store: &store::Store, device: &str) -> ApiResult<()> {
        if store.shared() {
            if !store.use_controller(&self.account, &self.token, &self.login.client_id)? {
                return Err(Self::denied());
            }
            // Re-approval issues a fresh membership. Never let it revive an earlier offer.
            if !store.owns(&self.account, device)?
                && (self.membership.is_none()
                    || self.membership != store.membership_id(&self.account, device)?)
            {
                return Err(ApiError::not_found());
            }
            return Ok(());
        }
        store
            .default_device(&self.account, &self.token)?
            .ok_or_else(Self::denied)?;
        Ok(())
    }

    pub fn authorize_action(
        &self,
        store: &store::Store,
        device: &str,
        action: Action,
    ) -> ApiResult<()> {
        self.authorize(store, device)?;
        if (!store.shared() && action == Action::LauncherExit)
            || (store.shared()
                && !shared_pc::policy::rights(store, device, &self.account)?
                    .action(action, self.version))
        {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
        }
        Ok(())
    }
}

pub async fn verify_start(
    app: &App,
    device: String,
    id: Uuid,
    command_id: String,
) -> ApiResult<PendingStart> {
    // A later connection for this PC must never inherit an earlier session's offer.
    let (launcher, owner, pending) = app
        .with_hub(move |hub| {
            let session = hub
                .sessions
                .get_mut(&device)
                .filter(|s| s.id == id)
                .ok_or_else(auth::unauthorized)?;
            let pending = session
                .pending_start
                .take()
                .filter(|p| p.id == command_id)
                .ok_or_else(auth::unauthorized)?;
            hub.store.log().stage(&pending.id, "received");
            let login = session.launcher.clone();
            Ok((login, session.owner.clone(), pending))
        })
        .await?;
    let phone = &pending.phone;
    if app.auth.shared_pc() {
        let owner = phone.login.owner(&app.auth).await.and_then(|owner| {
            if owner == phone.account {
                Ok(())
            } else {
                Err(auth::unauthorized())
            }
        });
        owner.inspect_err(|err| app.log.authorization_failed(&pending.id, err))?;
        return Ok(pending);
    }
    let launcher = launcher.ok_or_else(auth::unauthorized)?;
    let (pc, mobile) = tokio::try_join!(launcher.owner(&app.auth), phone.login.owner(&app.auth))?;
    if pc != owner || mobile != owner || phone.account != owner {
        return Err(auth::unauthorized());
    }
    Ok(pending)
}

struct Preview {
    client: String,
    session: Hash,
    controller: Hash,
}

struct Pending {
    owner: String,
    launcher: Login,
    name: String,
    agent: Hash,
    expires: Instant,
    preview: Option<Preview>,
}

#[derive(Default)]
pub struct Registrations(HashMap<Hash, Pending>);

impl Registrations {
    pub fn expire(&mut self, now: Instant) {
        self.0.retain(|_, p| p.expires > now);
    }

    fn find(&mut self, qr: &Hash, owner: &str) -> ApiResult<&mut Pending> {
        self.expire(Instant::now());
        self.0
            .get_mut(qr)
            .filter(|p| p.owner == owner)
            .ok_or_else(ApiError::not_found)
    }
}

impl Pending {
    fn check_preview(&self, phone: &Login, token: &Hash) -> ApiResult<()> {
        self.preview
            .as_ref()
            .filter(|p| {
                p.client == phone.client_id
                    && p.session == phone.fingerprint()
                    && p.controller == *token
            })
            .map(|_| ())
            .ok_or_else(ApiError::not_found)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scan {
    qr: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Confirm {
    qr: String,
    controller_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Credential {
    AgentToken(String),
    ControllerToken(String),
}

fn registered() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "already_registered")
}

pub async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Create>,
) -> ApiResult<Json<Value>> {
    pairing::validate_name(&input.name)?;
    let launcher = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let owner = launcher.owner(&app.auth).await?;
    app.with_hub(move |hub| {
        if hub.store.has_devices(&owner)? {
            return Err(registered());
        }
        hub.registrations.expire(Instant::now());
        let pending = &mut hub.registrations.0;
        pending.retain(|_, p| p.owner != owner || p.launcher.client_id != launcher.client_id);
        if pending.len() >= 256 {
            return Err(ApiError::busy());
        }
        let qr = format!("uneekor-link:register:v1:{}", secret());
        let agent = secret();
        pending.insert(
            digest(&qr),
            Pending {
                owner,
                launcher,
                name: input.name,
                agent: digest(&agent),
                expires: Instant::now() + TTL,
                preview: None,
            },
        );
        Ok(Json(
            json!({"qr":qr,"agent_token":agent,"expires_in":TTL.as_secs()}),
        ))
    })
    .await
}

pub async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Scan>,
) -> ApiResult<StatusCode> {
    let launcher = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let owner = launcher.owner(&app.auth).await?;
    let qr = digest(&input.qr);
    app.with_hub(move |hub| {
        let p = hub.registrations.find(&qr, &owner)?;
        if p.launcher.client_id != launcher.client_id
            || p.launcher.fingerprint() != launcher.fingerprint()
        {
            return Err(ApiError::not_found());
        }
        hub.registrations.0.remove(&qr);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Scan>,
) -> ApiResult<Json<Value>> {
    let phone = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let owner = phone.owner(&app.auth).await?;
    let qr = digest(&input.qr);
    app.with_hub(move |hub| {
        let p = hub.registrations.find(&qr, &owner)?;
        if p.launcher.client_id == phone.client_id {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "same_client"));
        }
        let token = secret();
        p.preview = Some(Preview {
            session: phone.fingerprint(),
            client: phone.client_id,
            controller: digest(&token),
        });
        Ok(Json(json!({"name":p.name,"controller_token":token})))
    })
    .await
}

pub async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Confirm>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let phone = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let owner = phone.owner(&app.auth).await?;
    let qr = digest(&input.qr);
    let controller = digest(&input.controller_token);
    let account = owner.clone();
    let login = phone.clone();
    let launcher = app
        .with_hub(move |hub| {
            let p = hub.registrations.find(&qr, &account)?;
            p.check_preview(&login, &controller)?;
            Ok(p.launcher.clone())
        })
        .await?;
    let verified = launcher.owner(&app.auth).await;
    // Cancellation, expiry or a second scan may have won while accounts/info was in flight.
    app.with_hub(move |hub| {
        let p = hub.registrations.find(&qr, &owner)?;
        p.check_preview(&phone, &controller)?;
        match verified {
            Ok(account) if account == owner => {}
            Err(error) if error.status == StatusCode::SERVICE_UNAVAILABLE => return Err(error),
            _ => {
                hub.registrations.0.remove(&qr);
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "launcher_session_changed",
                ));
            }
        }
        let id = hub
            .store
            .register_first(&owner, &p.name, &p.agent, &controller)?
            .ok_or_else(registered)?;
        hub.registrations.0.retain(|_, p| p.owner != owner);
        hub.changed(&owner);
        Ok((StatusCode::CREATED, Json(json!({"default_device_id":id}))))
    })
    .await
}

pub async fn status(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Credential>,
) -> ApiResult<Json<Value>> {
    let owner = app.auth.owner(&headers).await?;
    app.with_hub(move |hub| {
        let id = match input {
            Credential::AgentToken(token) => hub
                .store
                .identify(&digest(&token))?
                .filter(|(_, account)| account == &owner)
                .map(|(id, _)| id),
            Credential::ControllerToken(token) => {
                hub.store.default_device(&owner, &digest(&token))?
            }
        };
        Ok(Json(json!({"device_id":id})))
    })
    .await
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route("/v1/first-pc", limits.route(Group::Create, post(create)))
        .route(
            "/v1/first-pc/preview",
            limits.route(Group::Approve, post(preview)),
        )
        .route(
            "/v1/first-pc/confirm",
            limits.route(Group::Approve, post(confirm)),
        )
        .route(
            "/v1/first-pc/cancel",
            limits.route(Group::Revoke, post(cancel)),
        )
        .route(
            "/v1/first-pc/status",
            limits.route(Group::Exchange, post(status)),
        )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reapproving_a_member_does_not_restore_an_old_start_permission() -> anyhow::Result<()> {
        use shared_pc::Decision::{Approve, Reject, Revoke};

        let mut db = store::Store::open_shared(Connection::open_in_memory()?)?;
        db.enroll(b"pc")?;
        assert!(db.claim_pc(
            b"pc",
            "Office",
            "A",
            "A***",
            store::Phone::test(&digest("a")),
            false
        )?);
        let device = db.identify(b"pc")?.unwrap().0;
        let mut headers = HeaderMap::new();
        headers.insert("client-id", "mobile".parse().unwrap());
        let mut member = Controller {
            login: Login::from_headers(&headers, "session").unwrap(),
            version: GAME_START_VERSION,
            account: "B".into(),
            token: digest("b"),
            session_id: Some(Uuid::new_v4()),
            expected: None,
            membership: None,
        };
        let apply = |db: &mut store::Store| -> anyhow::Result<String> {
            assert!(db.request_member(&device, "B", "B***", store::Phone::test(&digest("b")))?);
            Ok(db.access_list("A")?[0].id.clone())
        };
        let rejected = apply(&mut db)?;
        assert!(member.authorize(&db, &device).is_err());
        assert!(db.decide("A", &rejected, Reject)?.is_some());
        let first = apply(&mut db)?;
        assert!(db.decide("A", &rejected, Approve)?.is_none());
        assert!(db.decide("A", &first, Approve)?.is_some());
        member.membership = db.membership_id("B", &device)?;
        assert!(member.authorize(&db, &device).is_ok());
        for action in [
            Action::LauncherExit,
            Action::GamedayStart,
            Action::ViewStart,
            Action::RefinePlusStart,
            Action::AimyStart,
        ] {
            assert_eq!(
                member
                    .authorize_action(&db, &device, action)
                    .unwrap_err()
                    .code,
                "owner_required"
            );
        }
        assert!(db.decide("A", &first, Revoke)?.is_some());
        assert!(member.authorize(&db, &device).is_err());
        let second = apply(&mut db)?;
        assert!(db.decide("A", &second, Approve)?.is_some());
        // A command offered before revocation still carries the old membership.
        assert!(member.authorize(&db, &device).is_err());
        member.membership = db.membership_id("B", &device)?;
        assert!(member.authorize(&db, &device).is_ok());
        Ok(())
    }

    #[test]
    fn qr_expires_at_deadline_even_after_preview() {
        let mut headers = HeaderMap::new();
        headers.insert("client-id", "launcher".parse().unwrap());
        let expires = Instant::now() + TTL;
        let mut pending = Registrations::default();
        let qr = digest("qr");
        pending.0.insert(
            qr,
            Pending {
                owner: "A".into(),
                launcher: Login::from_headers(&headers, "session").unwrap(),
                name: "PC".into(),
                agent: digest("agent"),
                expires,
                preview: Some(Preview {
                    client: "app".into(),
                    session: digest("login"),
                    controller: digest("controller"),
                }),
            },
        );
        pending.expire(expires - Duration::from_millis(1));
        assert!(pending.find(&qr, "A").is_ok());
        pending.expire(expires);
        assert!(pending.find(&qr, "A").is_err());
    }
}
