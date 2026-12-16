use super::*;
use reqwest::{Client, Url};
use serde::Deserialize;

pub enum Auth {
    Development {
        app: String,
        agent: String,
    },
    Account {
        first_pc: bool,
        shared_pc: bool,
        http_slots: Semaphore,
        client: Client,
        endpoint: Url,
        key: String,
    },
}

#[derive(Deserialize)]
struct Info {
    result: String,
    data: Account,
}

#[derive(Deserialize)]
struct Account {
    account_uid: String,
    client_id: String,
    #[serde(default)]
    email: Option<String>,
}

pub struct Identity {
    pub account: String,
    pub hint: String,
}

fn account_hint(uid: &str, email: Option<&str>) -> String {
    if let Some((local, domain)) = email.and_then(|s| s.split_once('@')) {
        if !local.is_empty()
            && !domain.is_empty()
            && domain.len() <= 128
            && domain
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
            && local.chars().all(|c| !c.is_control() && !c.is_whitespace())
        {
            let prefix: String = local
                .chars()
                .take(local.chars().count().saturating_sub(1).min(2))
                .collect();
            return format!("{prefix}****@{domain}");
        }
    }
    let hash = pairing::digest(uid);
    format!("Link · {:02x}{:02x}{:02x}", hash[0], hash[1], hash[2])
}

pub fn unauthorized() -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized")
}

pub fn bearer(headers: &HeaderMap) -> ApiResult<&str> {
    headers
        .get(AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| !s.is_empty())
        .ok_or_else(unauthorized)
}

// Keep only the two fields needed for revalidation. Never serialize a login.
#[derive(Clone)]
pub struct Login {
    pub client_id: String,
    token: String,
}

impl Login {
    pub fn from_headers(headers: &HeaderMap, token: &str) -> ApiResult<Self> {
        let client_id = headers
            .get("client-id")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(unauthorized)?;
        Ok(Self {
            client_id: client_id.into(),
            token: token.into(),
        })
    }

    pub async fn owner(&self, auth: &Auth) -> ApiResult<String> {
        auth.check(&self.token, Some(&self.client_id)).await
    }

    pub fn fingerprint(&self) -> [u8; 32] {
        pairing::digest(&self.token)
    }
}

impl Auth {
    pub fn load() -> anyhow::Result<Self> {
        match env::var("LINK_MODE").as_deref() {
            Ok(mode @ ("account" | "first-pc" | "shared-pc")) => {
                ensure!(
                    env::var_os("LINK_APP_TOKEN").is_none()
                        && env::var_os("LINK_AGENT_TOKEN").is_none(),
                    "remove development tokens in account mode"
                );
                let endpoint = Url::parse(&env::var("LINK_ACCOUNT_URL")?)?;
                ensure!(
                    endpoint.scheme() == "https"
                        && endpoint.username().is_empty()
                        && endpoint.password().is_none()
                        && endpoint.query().is_none()
                        && endpoint.fragment().is_none()
                        && endpoint.path().ends_with("/accounts/info"),
                    "expected HTTPS accounts/info URL"
                );
                let key = fs::read_to_string(env::var("LINK_API_KEY_FILE")?)?
                    .trim()
                    .to_owned();
                ensure!(
                    !key.is_empty() && axum::http::HeaderValue::from_str(&key).is_ok(),
                    "invalid API key"
                );
                let mut builder = Client::builder()
                    .https_only(true)
                    .redirect(reqwest::redirect::Policy::none())
                    .timeout(Duration::from_secs(5));
                if let Some(path) = env::var_os("LINK_ACCOUNT_CA") {
                    builder = builder
                        .add_root_certificate(reqwest::Certificate::from_pem(&fs::read(path)?)?);
                }
                Ok(Self::Account {
                    first_pc: mode == "first-pc",
                    shared_pc: mode == "shared-pc",
                    http_slots: Semaphore::new(6),
                    client: builder.build()?,
                    endpoint,
                    key,
                })
            }
            Err(env::VarError::NotPresent) | Ok("development") => {
                let app = env::var("LINK_APP_TOKEN")
                    .context("set LINK_APP_TOKEN for local development")?;
                let agent = env::var("LINK_AGENT_TOKEN")
                    .context("set LINK_AGENT_TOKEN for local development")?;
                ensure!(
                    app.len() >= 32 && agent.len() >= 32 && app != agent,
                    "use two different random development tokens, at least 32 characters each"
                );
                Ok(Self::Development { app, agent })
            }
            _ => anyhow::bail!("invalid LINK_MODE"),
        }
    }

    pub fn first_pc(&self) -> bool {
        matches!(self, Self::Account { first_pc: true, .. })
    }

    pub fn shared_pc(&self) -> bool {
        matches!(
            self,
            Self::Account {
                shared_pc: true,
                ..
            }
        )
    }

    pub async fn identity(&self, headers: &HeaderMap) -> ApiResult<Identity> {
        let Self::Account { http_slots, .. } = self else {
            return Err(unauthorized());
        };
        let _slot = http_slots.try_acquire().map_err(|_| ApiError::busy())?;
        self.verify_identity(
            bearer(headers)?,
            headers.get("client-id").and_then(|v| v.to_str().ok()),
        )
        .await
    }

    pub async fn owner(&self, headers: &HeaderMap) -> ApiResult<String> {
        self.check(
            bearer(headers)?,
            headers.get("client-id").and_then(|h| h.to_str().ok()),
        )
        .await
    }

    async fn check(&self, token: &str, client_id: Option<&str>) -> ApiResult<String> {
        // Each app socket already reserves its own verification capacity until disconnect.
        let _slot = match self {
            Self::Account { http_slots, .. } => {
                Some(http_slots.try_acquire().map_err(|_| ApiError::busy())?)
            }
            Self::Development { .. } => None,
        };
        self.verify(token, client_id).await
    }

    pub async fn verify(&self, token: &str, client_id: Option<&str>) -> ApiResult<String> {
        Ok(self.verify_identity(token, client_id).await?.account)
    }

    async fn verify_identity(&self, token: &str, client_id: Option<&str>) -> ApiResult<Identity> {
        match self {
            Self::Development { app, .. } if token == app => Ok(Identity {
                account: store::DEV_OWNER.into(),
                hint: String::new(),
            }),
            Self::Development { .. } => Err(unauthorized()),
            Self::Account {
                client,
                endpoint,
                key,
                ..
            } => {
                let id = client_id
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                    .ok_or_else(unauthorized)?;
                if token.is_empty() || token.len() > 3500 {
                    return Err(unauthorized());
                }
                let unavailable =
                    || ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "account_unavailable");
                let response = client
                    .post(endpoint.clone())
                    .header("api-key", key)
                    .header("client-id", id)
                    .header("access-token", token)
                    .json(&serde_json::json!({}))
                    .send()
                    .await
                    .map_err(|_| unavailable())?;
                if response.status().is_client_error() {
                    return Err(unauthorized());
                }
                if !response.status().is_success() {
                    return Err(unavailable());
                }
                let info: Info = response.json().await.map_err(|_| unauthorized())?;
                if info.result != "ok"
                    || info.data.client_id != id
                    || info.data.account_uid.trim().is_empty()
                {
                    return Err(unauthorized());
                }
                Ok(Identity {
                    hint: account_hint(&info.data.account_uid, info.data.email.as_deref()),
                    account: format!("account:{}", info.data.account_uid),
                })
            }
        }
    }
}
