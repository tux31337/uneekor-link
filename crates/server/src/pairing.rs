use super::*;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const TTL: Duration = Duration::from_secs(300);

pub(super) fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

pub fn digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

struct Pending {
    name: String,
    mode: AgentMode,
    code: String,
    owner: Option<String>,
    created: Instant,
}

#[derive(Default)]
pub struct Pairings {
    pending: HashMap<[u8; 32], Pending>,
    attempts: HashMap<String, (Instant, u8)>,
}

impl Pairings {
    pub fn expire(&mut self) {
        self.pending.retain(|_, p| p.created.elapsed() < TTL);
        self.attempts.retain(|_, (start, _)| start.elapsed() < TTL);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    name: String,
    #[serde(default)]
    mode: AgentMode,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Approve {
    name: String,
    code: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Exchange {
    secret: String,
}

fn limited() -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, "pairing_limit")
}

pub(super) fn validate_name(name: &str) -> ApiResult<()> {
    if name.trim() != name
        || name.is_empty()
        || name.chars().count() > 64
        || name.chars().any(char::is_control)
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_name",
        ));
    }
    Ok(())
}

pub async fn create(State(app): State<App>, Json(input): Json<Create>) -> ApiResult<Json<Value>> {
    validate_name(&input.name)?;
    app.with_hub(move |hub| {
        hub.pairings.expire();
        let pending = &mut hub.pairings.pending;
        if pending.len() >= 256 {
            return Err(limited());
        }
        let code = Uuid::new_v4().simple().to_string()[..12].to_ascii_uppercase();
        if pending.values().any(|p| p.code == code) {
            return Err(limited());
        }
        let secret = secret();
        pending.insert(
            digest(&secret),
            Pending {
                name: input.name,
                mode: input.mode,
                code: code.clone(),
                owner: None,
                created: Instant::now(),
            },
        );
        Ok(Json(
            json!({"code":code,"secret":secret,"expires_in":TTL.as_secs()}),
        ))
    })
    .await
}

pub async fn approve(
    State(app): State<App>,
    headers: HeaderMap,
    Json(input): Json<Approve>,
) -> ApiResult<Json<Value>> {
    let owner = app.auth.owner(&headers).await?;
    app.with_hub(move |hub| {
        hub.pairings.expire();
        let accounts = &mut hub.pairings.attempts;
        if accounts.len() >= 4096 && !accounts.contains_key(&owner) {
            return Err(ApiError::busy());
        }
        let (start, attempts) = accounts.entry(owner.clone()).or_insert((Instant::now(), 0));
        if *attempts >= 5 {
            return Err(limited().retry_after(TTL.saturating_sub(start.elapsed())));
        }
        *attempts += 1;
        let pair = hub
            .pairings
            .pending
            .values_mut()
            .find(|p| p.code == input.code && p.name == input.name && p.owner.is_none())
            .ok_or_else(ApiError::not_found)?;
        pair.owner = Some(owner);
        Ok(Json(json!({"approved":true})))
    })
    .await
}

pub async fn exchange(
    State(app): State<App>,
    Json(input): Json<Exchange>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    app.with_hub(move |hub| {
        hub.pairings.expire();
        let key = digest(&input.secret);
        let pair = hub
            .pairings
            .pending
            .get(&key)
            .ok_or_else(ApiError::not_found)?;
        let Some(owner) = &pair.owner else {
            return Ok((StatusCode::ACCEPTED, Json(json!({"pending":true}))));
        };
        let token = secret();
        let id = hub
            .store
            .register(owner, &pair.name, &digest(&token), pair.mode)?;
        hub.changed(owner);
        hub.pairings.pending.remove(&key);
        Ok((
            StatusCode::CREATED,
            Json(json!({"device_id":id,"agent_token":token})),
        ))
    })
    .await
}

pub async fn revoke(
    State(app): State<App>,
    headers: HeaderMap,
    Path(device): Path<String>,
) -> ApiResult<Json<Value>> {
    let owner = app.auth.owner(&headers).await?;
    app.with_hub(move |hub| {
        if !hub.store.revoke(&owner, &device)? {
            return Err(ApiError::not_found());
        }
        hub.sessions.remove(&device);
        hub.changed(&owner);
        hub.maintain(now_ms())?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"revoked":true})))
}
