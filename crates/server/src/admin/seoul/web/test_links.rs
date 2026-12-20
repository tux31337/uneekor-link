//! Explicit assignments are server configuration. A browser never chooses an account.
use super::*;
use crate::admin::reset::member::MemberPrepare;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Assignment {
    admin_id: Uuid,
    account_uid: String,
}

pub(super) fn validate(assignments: &[Assignment], policy: Policy) -> Result<()> {
    let mut admins = HashSet::new();
    let mut owners = HashSet::new();
    for a in assignments {
        ensure!(
            policy == Policy::Development
                && !a.admin_id.is_nil()
                && !a.account_uid.is_empty()
                && a.account_uid.trim() == a.account_uid
                && admins.insert(a.admin_id)
                && owners.insert(&a.account_uid),
            "invalid or duplicate test account assignment"
        );
    }
    Ok(())
}

impl Web {
    pub(in crate::admin) fn has_test_accounts(&self) -> bool {
        !self.config.test_accounts.is_empty()
    }

    pub(super) fn test_owner(&self, id: &str, role: &str) -> Option<String> {
        if self.policy != Policy::Development || !matches!(role, "admin" | "super") {
            return None;
        }
        let id = Uuid::parse_str(id).ok()?;
        self.config
            .test_accounts
            .iter()
            .find(|a| a.admin_id == id)
            .map(|a| format!("account:{}", a.account_uid))
    }
}

pub(super) fn routes(web: &Arc<Web>, app: App) -> Router {
    if !web.has_test_accounts() {
        return Router::new();
    }
    Router::new()
        .route("/my-test", get(handle))
        .route("/my-test/prepare", post(handle))
        .route("/my-test/reset", post(handle))
        .layer(DefaultBodyLimit::max(1024))
        .with_state((web.clone(), app))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Target {
    Pc {
        device_id: Uuid,
    },
    Member {
        device_id: Uuid,
        application_id: Uuid,
        approved: bool,
    },
    Phone {
        phone: String,
    },
    Account {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    target: Target,
    confirmation_id: Option<Uuid>,
    confirm: Option<String>,
}

async fn handle(
    State((web, app)): State<(Arc<Web>, App)>,
    Extension(source): Extension<Source>,
    route: MatchedPath,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let credential = session::credential(&web, &source, &headers, false);
    let result = tokio::task::spawn_blocking(move || -> Result<Response> {
        let mut db = web.open()?;
        // Serialize authorization with session revocation until the change is durable.
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !web.allowed(&tx, &source)? {
            return Ok(DENIED.into_response());
        }
        let mut event = Event::new(format!("authorize {}", route.as_str()));
        let Some(actor) = resolve(&tx, credential.as_deref(), web.policy)? else {
            event.record(&tx, INVALID)?;
            tx.commit()?;
            return Ok(INVALID.into_response());
        };
        event.actor = Some(actor.name);
        let Some(owner) = web.test_owner(&actor.id, &actor.role) else {
            event.record(&tx, DENIED)?;
            tx.commit()?;
            return Ok(DENIED.into_response());
        };
        let change = if route.as_str() == "/my-test" {
            None
        } else {
            let Ok(input) = serde_json::from_slice::<Change>(&body) else {
                return Ok(BAD.into_response());
            };
            if !matches!(
                (route.as_str(), input.confirmation_id, &input.confirm),
                ("/my-test/prepare", None, None) | ("/my-test/reset", Some(_), Some(_))
            ) {
                return Ok(BAD.into_response());
            }
            if let Some(id) = input.confirmation_id {
                event.request_id = id;
            }
            Some(input)
        };
        let mut hub = app
            .hub
            .lock()
            .map_err(|_| anyhow::anyhow!("hub unavailable"))?;
        if actor.until_ms <= now_ms() {
            return Ok(INVALID.into_response());
        }
        event.target = Some(hub.store.log().alias("A", &owner));
        // This record covers authorization. The mutation and its outcome share the app DB transaction.
        event.record(&tx, StatusCode::OK)?;
        let response = run(&mut hub, &owner, &actor.id, change);
        tx.commit()?;
        Ok(response.into_response())
    })
    .await;
    match result {
        Ok(Ok(response)) => response,
        _ => UNAVAILABLE.into_response(),
    }
}

fn unavailable(_: anyhow::Error) -> ApiError {
    ApiError::new(UNAVAILABLE, "reset_failed")
}

fn run(hub: &mut Hub, owner: &str, actor: &str, change: Option<Change>) -> ApiResult<Json<Value>> {
    let alias = hub.store.log().alias("A", owner);
    let target = hub
        .store
        .prepare_account_reset(&alias)
        .map_err(unavailable)?
        .filter(|t| t.owner == owner);
    let Some(input) = change else {
        let mut result = match target {
            Some(t) => {
                let live = read::LiveRegistrations::snapshot(hub);
                let mut value =
                    read::account_impact(hub.store.log(), &t, &live, read::Access::Read);
                value["blocked"] = json!(t.reset_blocker(true));
                value
            }
            None => {
                json!({"account":alias, "phones":[], "owned":[], "shared":[], "pending":[], "blocked":"empty_account"})
            }
        };
        result["history"] = json!(hub.store.test_history(actor).map_err(unavailable)?);
        return Ok(Json(result));
    };
    let target = target.ok_or_else(ApiError::not_found)?;
    let owned = |id: Uuid| {
        target
            .owned
            .iter()
            .find(|pc| pc.device_id == id.to_string())
            .ok_or_else(ApiError::not_found)
    };
    let confirm = |expected: &str| -> ApiResult<()> {
        if input
            .confirm
            .as_deref()
            .is_some_and(|value| value != expected)
        {
            return Err(ApiError::new(BAD, "invalid_confirmation"));
        }
        Ok(())
    };
    let id = input.confirmation_id;
    match input.target {
        Target::Pc { device_id } => {
            let pc = owned(device_id)?;
            confirm(&pc.device_id[28..])?;
            match id {
                Some(id) => hub.execute_reset(&pc.device_id, actor, id),
                None => hub.prepare_reset(pc.device_id.clone(), actor.into(), "test_cleanup"),
            }
        }
        Target::Member {
            device_id,
            application_id,
            approved,
        } => {
            let pc = owned(device_id)?;
            let key = (device_id, application_id);
            let member = pc
                .members
                .iter()
                .find(|m| m.id == application_id.to_string())
                .ok_or_else(ApiError::not_found)?;
            if approved != member.approved {
                return Err(ApiError::new(CONFLICT, "registration_changed"));
            }
            confirm(&member.id[28..])?;
            match id {
                Some(id) => hub.execute_member_reset(key, actor, id),
                None => {
                    hub.prepare_member_reset(key, actor.into(), MemberPrepare::cleanup(approved))
                }
            }
        }
        Target::Phone { phone } => {
            let found = hub
                .store
                .prepare_phone_reset(&phone)
                .map_err(unavailable)?
                .ok_or_else(ApiError::not_found)?;
            if found.registration.account != owner {
                return Err(ApiError::not_found());
            }
            confirm(&phone)?;
            match id {
                Some(id) => hub.execute_phone_reset(&phone, actor, id),
                None => hub.prepare_phone_reset(phone, actor.into(), "test_cleanup"),
            }
        }
        Target::Account {} => {
            confirm(&alias)?;
            match id {
                Some(id) => hub.execute_account_reset(&alias, actor, id),
                None => {
                    hub.prepare_scoped_account_reset(alias, actor.into(), "reregister", Some(owner))
                }
            }
        }
    }
}
