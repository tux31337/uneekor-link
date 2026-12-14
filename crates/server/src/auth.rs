use super::*;
use reqwest::{Client, Url};
use serde::Deserialize;

pub enum Auth {
    Development {
        app: String,
        agent: String,
    },
    Account {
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

impl Auth {
    pub fn load() -> anyhow::Result<Self> {
        match env::var("LINK_MODE").as_deref() {
            Ok("account") => {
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

    pub async fn owner(&self, headers: &HeaderMap) -> ApiResult<String> {
        let token = bearer(headers)?;
        // Each app socket already reserves its own verification capacity until disconnect.
        let _slot = match self {
            Self::Account { http_slots, .. } => {
                Some(http_slots.try_acquire().map_err(|_| ApiError::busy())?)
            }
            Self::Development { .. } => None,
        };
        self.verify(
            token,
            headers.get("client-id").and_then(|h| h.to_str().ok()),
        )
        .await
    }

    pub async fn verify(&self, token: &str, client_id: Option<&str>) -> ApiResult<String> {
        match self {
            Self::Development { app, .. } if token == app => Ok(store::DEV_OWNER.into()),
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
                Ok(format!("account:{}", info.data.account_uid))
            }
        }
    }
}
