use super::*;
use auth::{Identity, Login};
use pairing::{digest, secret};
use serde::Deserialize;
use serde_json::{json, Value};

type Hash = [u8; 32];
const TTL: Duration = Duration::from_secs(300);

struct Preview {
    identity: Identity,
    login: Login,
    phone: Hash,
}

struct Ticket {
    agent: Hash,
    name: String,
    target: Option<String>,
    expires: Instant,
    preview: Option<Preview>,
    claim: Option<Uuid>,
}

#[derive(Default)]
pub struct Registrations(HashMap<Hash, Ticket>);

impl Registrations {
    pub fn expire(&mut self) {
        self.0.retain(|_, v| v.expires > Instant::now());
    }
    fn ticket(&mut self, qr: &Hash) -> ApiResult<&mut Ticket> {
        self.expire();
        self.0
            .get_mut(qr)
            .filter(|t| t.claim.is_none())
            .ok_or_else(ApiError::not_found)
    }
    fn active(&mut self, agent: &Hash) -> Option<&Ticket> {
        self.expire();
        self.0.values().find(|t| t.agent == *agent)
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
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approve,
    Reject,
    Revoke,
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

fn pc(store: &store::Store, agent: &Hash) -> ApiResult<Option<store::SharedPc>> {
    store.installation(agent)?.ok_or_else(auth::unauthorized)
}

fn status(hub: &mut Hub, agent: &Hash) -> ApiResult<Json<Value>> {
    let current = pc(&hub.store, agent)?;
    let active = hub.shared.active(agent);
    let claim_id = active.and_then(|t| t.claim);
    let applicant = active
        .filter(|t| t.claim.is_some())
        .and_then(|t| t.preview.as_ref());
    Ok(Json(json!({
        "device_id":current.as_ref().map(|p| &p.id),
        "name":current.as_ref().map(|p| &p.name).or_else(||active.map(|t| &t.name)),
        "owner_hint":current.as_ref().map(|p| &p.hint),
        "qr_active":active.is_some() && claim_id.is_none(),
        "claim_id":claim_id,"applicant_hint":applicant.map(|p| &p.identity.hint)
    })))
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
    let agent = digest(auth::bearer(&headers)?);
    app.with_hub(move |hub| status(hub, &agent)).await
}

async fn issue(
    State(app): State<App>,
    headers: HeaderMap,
    Json(target): Json<Target>,
) -> ApiResult<Json<Value>> {
    let agent = digest(auth::bearer(&headers)?);
    pairing::validate_name(&target.name)?;
    app.with_hub(move |hub| {
        let current = pc(&hub.store, &agent)?;
        if current.as_ref().map(|p| &p.id) != target.device_id.as_ref()
            || current.is_some_and(|p| p.name != target.name)
        {
            return Err(conflict());
        }
        hub.shared.expire();
        let tickets = &mut hub.shared.0;
        tickets.retain(|_, t| t.agent != agent);
        if tickets.len() >= 256 {
            return Err(ApiError::busy());
        }
        let qr = format!("uneekor-link:register:v2:{}", secret());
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
        Ok(Json(json!({"qr":qr,"expires_in":TTL.as_secs()})))
    })
    .await
}

async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Scan>,
) -> ApiResult<StatusCode> {
    let agent = digest(auth::bearer(&headers)?);
    let qr = digest(&input.qr);
    app.with_hub(move |hub| {
        pc(&hub.store, &agent)?;
        if !hub.shared.0.get(&qr).is_some_and(|t| t.agent == agent) {
            return Err(ApiError::not_found());
        }
        hub.shared.0.remove(&qr);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Scan>,
) -> ApiResult<Json<Value>> {
    let login = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let identity = app.auth.identity(&headers).await?;
    let qr = digest(&input.qr);
    let known = controller(&headers);
    app.with_hub(move |hub| {
        let t = hub.shared.ticket(&qr)?;
        let current = pc(&hub.store, &t.agent)?;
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
        let phone = match hub.store.controller_hash(account)? {
            Some(stored) => known
                .filter(|h| h.as_slice() == stored)
                .ok_or_else(denied)?,
            None => {
                let token = secret();
                let hash = digest(&token);
                issued = Some(token);
                hash
            }
        };
        if matches!(intent, "claim" | "request") {
            t.preview = Some(Preview {
                identity,
                login,
                phone,
            });
        }
        Ok(Json(
            json!({"name":t.name,"intent":intent,"device_id":t.target,
            "owner_hint":current.map(|p|p.hint),"controller_token":issued}),
        ))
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
            let owner = pc(&hub.store, &t.agent)?.ok_or_else(conflict)?.owner;
            if !hub
                .store
                .request_member(device, &account, &p.identity.hint, &phone)?
            {
                return Err(conflict());
            }
            hub.shared.0.remove(&qr);
            hub.changed(&owner);
            hub.changed(&account);
            "pending"
        } else {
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
    let agent = digest(auth::bearer(&headers)?);
    let id = input.claim_id;
    let login = app
        .with_hub(move |hub| {
            pc(&hub.store, &agent)?;
            hub.shared
                .active(&agent)
                .filter(|t| t.claim == Some(id))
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
            .active(&agent)
            .filter(|t| t.claim == Some(id))
            .ok_or_else(ApiError::not_found)?;
        let p = t
            .preview
            .as_ref()
            .filter(|p| p.identity.account == account)
            .ok_or_else(auth::unauthorized)?;
        if !hub
            .store
            .claim_pc(&agent, &t.name, &account, &p.identity.hint, &p.phone)?
        {
            return Err(conflict());
        }
        hub.shared.0.retain(|_, t| t.agent != agent);
        hub.changed(&account);
        status(hub, &agent)
    })
    .await
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Change>,
) -> ApiResult<StatusCode> {
    let account = app.auth.owner(&headers).await?;
    let token = controller(&headers).ok_or_else(denied)?;
    app.with_hub(move |hub| {
        if !hub.store.has_controller(&account, &token)? {
            return Err(denied());
        }
        let applicant = hub
            .store
            .decide(&account, &id.to_string(), input.decision)?
            .ok_or_else(ApiError::not_found)?;
        hub.changed(&applicant);
        hub.changed(&account);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route("/v1/pc/enroll", limits.route(Group::Create, post(enroll)))
        .route("/v1/pc", limits.route(Group::Exchange, get(read)))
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_claim_is_neither_confirmable_nor_scannable() {
        let agent = digest("PC");
        let qr = digest("QR");
        let mut pending = Registrations::default();
        pending.0.insert(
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
        assert!(pending.active(&agent).is_none());
        assert!(pending.ticket(&qr).is_err());
        assert!(pending.0.is_empty());
    }
}
