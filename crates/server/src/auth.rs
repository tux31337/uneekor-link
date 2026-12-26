use super::*;
use reqwest::{Client, Url};
use serde::Deserialize;

pub const COMPANY_ACCOUNT_URL: &str = "https://api-v2.golfsvc.com/v2/accounts/info";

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
        controller_key: Option<Arc<ring::hmac::Key>>,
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
    // The launcher's /accounts/info uses login_id. Older test providers return email.
    #[serde(default)]
    login_id: Option<String>,
    #[serde(default)]
    email: Option<String>,
    // Dedicated contract of the isolated mail provider. Display fields prove nothing.
    #[serde(default)]
    link_verified_email: Option<String>,
}

pub struct Identity {
    pub account: String,
    pub hint: String,
    pub recipient: Option<Recipient>,
}

pub struct Recipient {
    pub hint: String,
    pub hash: [u8; 32],
}

fn accepts_login(endpoint: &Url, token: &str) -> bool {
    // The 014 trial and PC installation secrets must never be forwarded to the account API.
    let local_secret = token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit());
    !token.is_empty()
        && token.len() <= 3500
        && !(endpoint.as_str() == COMPANY_ACCOUNT_URL && local_secret)
}

impl Info {
    fn identity(self, client_id: &str) -> ApiResult<Identity> {
        let account = self.data;
        if self.result != "ok"
            || account.client_id != client_id
            || account.account_uid.trim().is_empty()
        {
            return Err(unauthorized());
        }
        let login = account.login_id.as_deref().or(account.email.as_deref());
        Ok(Identity {
            hint: account_hint(&account.account_uid, login),
            recipient: account.link_verified_email.and_then(|email| {
                let hint = account_hint(&account.account_uid, Some(&email));
                (hint.contains('@') && email.len() <= 254 && email.matches('@').count() == 1).then(
                    || Recipient {
                        hint,
                        hash: pairing::digest(&email),
                    },
                )
            }),
            account: format!("account:{}", account.account_uid),
        })
    }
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

fn client_id(headers: &HeaderMap) -> Option<&str> {
    headers.get("client-id").and_then(|v| v.to_str().ok())
}

// Keep only the two fields needed for revalidation. Never serialize a login.
#[derive(Clone)]
pub struct Login {
    pub client_id: String,
    token: String,
}

impl Login {
    pub fn from_bearer(headers: &HeaderMap) -> ApiResult<Self> {
        Self::from_headers(headers, bearer(headers)?)
    }

    pub fn from_headers(headers: &HeaderMap, token: &str) -> ApiResult<Self> {
        Ok(Self {
            client_id: client_id(headers).ok_or_else(unauthorized)?.into(),
            token: token.into(),
        })
    }

    pub fn authorize(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        request
            .header("client-id", &self.client_id)
            .header("access-token", &self.token)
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
                // No production recipient or delivery contract has been agreed yet.
                let controller_key = match env::var_os("LINK_CONTROLLER_MOCK_KEY_FILE") {
                    Some(path) => {
                        ensure!(
                            mode == "shared-pc"
                                && endpoint.host_str() == Some("127.0.0.1")
                                && endpoint.path() == "/accounts/info"
                                && env::var_os("LINK_ACCOUNT_CA").is_some(),
                            "controller mail mock requires a local shared-pc account provider"
                        );
                        let bytes = fs::read(path)?;
                        ensure!(
                            bytes.len() == 32,
                            "expected a separate 32-byte controller mock key"
                        );
                        Some(Arc::new(ring::hmac::Key::new(
                            ring::hmac::HMAC_SHA256,
                            &bytes,
                        )))
                    }
                    None => None,
                };
                Ok(Self::Account {
                    first_pc: mode == "first-pc",
                    shared_pc: mode == "shared-pc",
                    http_slots: Semaphore::new(6),
                    client: builder.build()?,
                    endpoint,
                    key,
                    controller_key,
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

    pub fn controller_key(&self) -> Option<&Arc<ring::hmac::Key>> {
        match self {
            Self::Account { controller_key, .. } => controller_key.as_ref(),
            _ => None,
        }
    }

    pub async fn send_controller_mail(&self, message: &serde_json::Value) -> bool {
        let Self::Account {
            client,
            endpoint,
            key,
            controller_key: Some(_),
            ..
        } = self
        else {
            return false;
        };
        let mut url = endpoint.clone();
        url.set_path("/accounts/link/mail");
        client
            .post(url)
            .header("api-key", key)
            .json(message)
            .send()
            .await
            .is_ok_and(|r| r.status() == StatusCode::NO_CONTENT)
    }

    pub async fn identity(&self, headers: &HeaderMap) -> ApiResult<Identity> {
        let Self::Account { http_slots, .. } = self else {
            return Err(unauthorized());
        };
        let _slot = http_slots.try_acquire().map_err(|_| ApiError::busy())?;
        self.verify_identity(bearer(headers)?, client_id(headers))
            .await
    }

    pub async fn owner(&self, headers: &HeaderMap) -> ApiResult<String> {
        self.check(bearer(headers)?, client_id(headers)).await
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
                recipient: None,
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
                if !accepts_login(endpoint, token) {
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
                info.identity(id)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn bearer_login_requires_both_headers_and_only_forwards_the_account_pair() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, "Bearer test-token".parse().unwrap());
        assert!(Login::from_bearer(&headers).is_err());
        headers.insert("client-id", "test-client".parse().unwrap());
        let login = Login::from_bearer(&headers).unwrap();
        let request = login
            .authorize(Client::new().post("https://localhost/report"))
            .build()
            .unwrap();
        assert_eq!(request.headers()["client-id"], "test-client");
        assert_eq!(request.headers()["access-token"], "test-token");
        assert!(!request.headers().contains_key(AUTHORIZATION));
        headers.remove(AUTHORIZATION);
        assert!(Login::from_bearer(&headers).is_err());
    }

    #[test]
    fn trial_and_pc_tokens_stay_out_of_the_company_api() {
        let company = Url::parse("https://api-v2.golfsvc.com/v2/accounts/info").unwrap();
        let trial = Url::parse("https://localhost:9445/accounts/info").unwrap();
        let secret = pairing::secret();
        assert!(!accepts_login(&company, &secret));
        assert!(accepts_login(&trial, &secret));
        assert!(accepts_login(&company, "header.payload.signature"));
        assert!(!accepts_login(&company, ""));
        assert!(!accepts_login(&company, &"a".repeat(3501)));
    }

    #[test]
    fn launcher_login_is_only_a_masked_hint() {
        for field in ["login_id", "email"] {
            let info: Info = serde_json::from_value(json!({
                "result":"ok", "data":{"account_uid":"stable", "client_id":"phone", (field):"owner@example.org"}
            })).unwrap();
            let identity = info.identity("phone").ok().unwrap();
            assert_eq!(identity.account, "account:stable");
            assert_eq!(identity.hint, "ow****@example.org");
            assert!(identity.recipient.is_none());
        }
        let info: Info = serde_json::from_value(json!({
            "result":"ok", "data":{"account_uid":"stable", "client_id":"phone", "login_id":"private"}
        })).unwrap();
        assert_eq!(
            info.identity("phone").ok().unwrap().hint,
            account_hint("stable", None)
        );
    }

    #[test]
    fn otp_recipient_requires_a_separate_verified_address() {
        let recipient = |value: &str| {
            let info: Info = serde_json::from_value(json!({
                "result":"ok", "data":{"account_uid":"stable", "client_id":"phone",
                    "login_id":"shown@example.org", "link_verified_email":value}
            }))
            .unwrap();
            info.identity("phone").unwrap().recipient
        };
        for invalid in [
            "",
            "bad",
            "@example.org",
            "one@two@three",
            "a\nb@example.org",
            "a@b c",
        ] {
            assert!(recipient(invalid).is_none());
        }
        let address = recipient("a@example.org").unwrap();
        assert_eq!(address.hint, "****@example.org");
        assert_eq!(address.hash, pairing::digest("a@example.org"));
    }

    #[test]
    fn login_id_cannot_replace_a_valid_account_and_matching_client() {
        for (result, uid, client) in [
            ("error", "uid", "phone"),
            ("ok", " ", "phone"),
            ("ok", "uid", "other"),
        ] {
            let info: Info = serde_json::from_value(json!({
                "result":result, "data":{"account_uid":uid, "client_id":client, "login_id":"owner@example.org"}
            })).unwrap();
            assert!(
                matches!(info.identity("phone"), Err(e) if e.status == StatusCode::UNAUTHORIZED)
            );
        }
    }
}
