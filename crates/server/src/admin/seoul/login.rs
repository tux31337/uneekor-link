//! Only the root-owned registry grants access. A password or session is valid
//! only for the exact grant that was current when the user enrolled.
use super::*;
use axum::extract::DefaultBodyLimit;
use ring::pbkdf2;
use rusqlite::OptionalExtension;
use std::num::NonZeroU32;

const LIFETIME: Duration = Duration::from_secs(3600);
pub(super) const ROUNDS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();
pub(super) const ALGORITHM: pbkdf2::Algorithm = pbkdf2::PBKDF2_HMAC_SHA256;
type LoginState = (Arc<Readers>, Log);

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Grant {
    name: String,
    scope: String,
    grant_id: Uuid,
    invite_sha256: String,
    expires_ms: i64,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Credentials {
    name: String,
    password: String,
    invitation: Option<String>,
}

struct Session {
    name: String,
    grant: Uuid,
    until: Instant,
}

pub(super) struct Sessions {
    active: std::sync::Mutex<HashMap<String, Session>>,
    hashing: Arc<Semaphore>,
}

impl Default for Sessions {
    fn default() -> Self {
        Self {
            active: Default::default(),
            hashing: Arc::new(Semaphore::new(1)),
        }
    }
}

impl Readers {
    fn grants(&self) -> anyhow::Result<Vec<Grant>> {
        let grants: Vec<Grant> = serde_json::from_slice(&fs::read(&self.file)?)?;
        let mut names = HashSet::new();
        let mut ids = HashSet::new();
        let mut keys = self.reserved.clone();
        for grant in &grants {
            ensure!(
                grant.scope == "link-shared"
                    && (1..=48).contains(&grant.name.len())
                    && grant.name.bytes().all(|b| b.is_ascii_lowercase()
                        || b.is_ascii_digit()
                        || b"._-".contains(&b))
                    && names.insert(&grant.name)
                    && !grant.grant_id.is_nil()
                    && ids.insert(grant.grant_id)
                    && is_hex_key(&grant.invite_sha256)
                    && keys.insert(grant.invite_sha256.to_ascii_lowercase()),
                "invalid login grant"
            );
        }
        Ok(grants)
    }

    fn authenticate(&self, input: Credentials, log: Log) -> anyhow::Result<Response> {
        retention::check_space(&self.audit)?;
        let mut db = Connection::open(&self.audit)?;
        db.busy_timeout(Duration::from_millis(500))?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS admin_passwords (
            grant_id TEXT PRIMARY KEY NOT NULL, salt BLOB NOT NULL, verifier BLOB NOT NULL,
            failures INTEGER NOT NULL DEFAULT 0, blocked_until_ms INTEGER NOT NULL DEFAULT 0
        )",
        )?;
        let grant = self.grants()?.into_iter().find(|g| g.name == input.name);
        let id = grant.as_ref().map(|g| g.grant_id.to_string());
        let row = db.query_row(
            "SELECT salt,verifier,failures,blocked_until_ms FROM admin_passwords WHERE grant_id=?1",
            [&id],
            |r| Ok((r.get::<_, Vec<u8>>(0)?, r.get::<_, Vec<u8>>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)),
        ).optional()?;
        let password = input.password.as_bytes();
        let setup = input.invitation.is_some();
        let action = if setup { "activate" } else { "login" };
        let valid_length = (12..=128).contains(&input.password.chars().count())
            && !input.password.trim().is_empty();
        let now = now_ms();
        let salt = rand::random::<[u8; 16]>();
        let mut verifier = [0; 32];
        // Keep password hashing outside the SQLite write transaction. Unknown
        // IDs and invalid invitations also take a full password derivation.
        let mut valid = if let (Some((s, hash, _, until)), None) = (&row, &input.invitation) {
            pbkdf2::verify(ALGORITHM, ROUNDS, s, password, hash).is_ok() && *until <= now
        } else {
            pbkdf2::derive(ALGORITHM, ROUNDS, &salt, password, &mut verifier);
            grant
                .as_ref()
                .zip(input.invitation.as_ref())
                .is_some_and(|(g, code)| {
                    row.is_none()
                        && is_hex_key(code)
                        && fingerprint(code) == g.invite_sha256
                        && g.expires_ms > now_ms()
                        && input.password != *code
                })
        };
        valid &= valid_length;
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // A reset/revocation during a slow hash invalidates this entire attempt.
        let grants = self.grants()?;
        valid &= grants
            .iter()
            .any(|g| g.name == input.name && Some(g.grant_id.to_string()) == id);
        if valid && setup {
            ensure!(
                tx.execute(
                    "INSERT INTO admin_passwords(grant_id,salt,verifier) VALUES(?1,?2,?3)",
                    params![id, salt.as_slice(), verifier.as_slice()],
                )? == 1,
                "activation failed"
            );
        } else if valid {
            tx.execute(
                "UPDATE admin_passwords SET failures=0,blocked_until_ms=0 WHERE grant_id=?1",
                [&id],
            )?;
        } else if !setup {
            if let Some((_, _, failures, until)) = row {
                if until <= now {
                    let blocked = failures >= 4;
                    tx.execute("UPDATE admin_passwords SET failures=?2,blocked_until_ms=?3 WHERE grant_id=?1",
                        params![id, if blocked {0} else {failures+1}, if blocked {now+300_000} else {0}])?;
                }
            }
        }
        let actor = valid.then(|| log.alias("Admin", &input.name));
        Self::audit_event(&tx, actor, action, None, if valid { 200 } else { 401 })?;
        tx.commit()?;
        if !valid {
            return Ok(StatusCode::UNAUTHORIZED.into_response());
        }
        let session = Session {
            name: input.name,
            grant: grant.context("missing login grant")?.grant_id,
            until: Instant::now() + LIFETIME,
        };
        let key = pairing::secret();
        let mut active = self.sessions.as_ref().unwrap().active.lock().unwrap();
        active.retain(|_, s| s.until > Instant::now() && s.grant != session.grant);
        active.insert(fingerprint(&key), session);
        Ok(
            Json(serde_json::json!({"session":key,"expires_in":LIFETIME.as_secs()}))
                .into_response(),
        )
    }
}

impl Sessions {
    pub(super) fn resolve(
        &self,
        readers: &Readers,
        digest: Option<&str>,
    ) -> anyhow::Result<Option<String>> {
        let grants = readers.grants()?;
        let mut active = self.active.lock().unwrap();
        active.retain(|_, s| {
            s.until > Instant::now()
                && grants
                    .iter()
                    .any(|g| g.grant_id == s.grant && g.name == s.name)
        });
        Ok(digest
            .and_then(|key| active.get(key))
            .map(|entry| entry.name.clone()))
    }
}

async fn login(
    State((readers, log)): State<LoginState>,
    Json(input): Json<Credentials>,
) -> Response {
    let Ok(permit) = readers
        .sessions
        .as_ref()
        .unwrap()
        .hashing
        .clone()
        .try_acquire_owned()
    else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        readers.authenticate(input, log)
    })
    .await
    {
        Ok(Ok(res)) => res,
        _ => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn logout(State((readers, _)): State<LoginState>, headers: HeaderMap) -> StatusCode {
    if let Some(token) = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("LinkAdmin "))
    {
        readers
            .sessions
            .as_ref()
            .unwrap()
            .active
            .lock()
            .unwrap()
            .remove(&fingerprint(token));
    }
    StatusCode::NO_CONTENT
}

pub(in crate::admin) fn routes(state: LoginState) -> Router {
    Router::new()
        .route("/logout", post(logout))
        .route_layer(axum::middleware::from_fn_with_state(state.clone(), gate))
        .route("/login", post(login))
        .layer(DefaultBodyLimit::max(2048))
        .with_state(state)
}
