use super::*;
use auth::{Login, Recipient};
use serde::Deserialize;
use serde_json::{json, Value};
use store::otp::{self, Actor, Operation, Verifier};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    code: String,
    controller_token: Option<String>,
}

async fn actor(app: &App, headers: &HeaderMap) -> ApiResult<(Actor, Option<Recipient>)> {
    let login = Login::from_headers(headers, auth::bearer(headers)?)?;
    let identity = app.auth.identity(headers).await?;
    Ok((
        Actor {
            account: identity.account,
            client: pairing::digest(&login.client_id),
        },
        identity.recipient,
    ))
}

fn unavailable() -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "otp_unavailable")
}

fn verified(recipient: Option<Recipient>) -> ApiResult<Recipient> {
    recipient.ok_or_else(|| ApiError::new(StatusCode::FORBIDDEN, "verified_email_required"))
}

async fn list(State(app): State<App>, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let login = Login::from_headers(&headers, auth::bearer(&headers)?)?;
    let identity = app.auth.identity(&headers).await?;
    let available = identity.recipient.is_some() && app.auth.controller_key().is_some();
    let token = headers
        .get("link-controller-token")
        .and_then(|v| v.to_str().ok())
        .map(pairing::digest);
    app.with_hub(move |hub| {
        let account = &identity.account;
        let current = match &token {
            Some(hash) if hub.store.use_controller(account, hash, &login.client_id)? => {
                Some(hash.as_slice())
            }
            _ => None,
        };
        Ok(Json(hub.store.controllers(account, current, available)?))
    })
    .await
}

async fn issue(
    State(app): State<App>,
    headers: HeaderMap,
    Json(op): Json<Operation>,
) -> ApiResult<Json<Value>> {
    let (actor, recipient) = actor(&app, &headers).await?;
    let key = app.auth.controller_key().ok_or_else(unavailable)?.clone();
    let recipient = verified(recipient)?;
    let (id, token, mail) = app
        .with_hub(move |hub| {
            let verifier = Verifier {
                key: &key,
                recipient: &recipient.hash,
            };
            let issued = hub.store.issue_challenge(&actor, &op, verifier, now_ms())?;
            let uid = actor
                .account
                .strip_prefix("account:")
                .ok_or_else(ApiError::internal)?;
            let mail = json!({
                "type":"otp","challenge_id":issued.id,"operation":op,"code":issued.code,
                "account_uid":uid,
                "recipient_hash":recipient.hash,"expires_in":otp::TTL
            });
            Ok((issued.id, issued.token, mail))
        })
        .await?;
    let sent = app.auth.send_controller_mail(&mail).await;
    app.with_hub(move |hub| hub.store.finish_delivery(id, sent, now_ms()))
        .await?;
    if !sent {
        return Err(unavailable());
    }
    Ok(Json(json!({
        "challenge_id":id,"email_hint":recipient.hint,"controller_token":token,
        "expires_in":otp::TTL,"resend_after":otp::RESEND
    })))
}

async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(input): Json<Confirm>,
) -> ApiResult<StatusCode> {
    let (actor, recipient) = actor(&app, &headers).await?;
    let key = app.auth.controller_key().ok_or_else(unavailable)?.clone();
    let recipient = verified(recipient)?;
    app.with_hub(move |hub| {
        let removed = hub.store.confirm_challenge(
            &actor,
            id,
            Verifier {
                key: &key,
                recipient: &recipient.hash,
            },
            &input.code,
            input.controller_token.as_deref(),
            now_ms(),
        )?;
        if let Some(hash) = removed {
            hub.shared.forget_controller(&actor.account, &hash);
        }
        hub.changed(&actor.account);
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn status(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let (actor, _) = actor(&app, &headers).await?;
    app.with_hub(move |hub| Ok(Json(hub.store.challenge_status(&actor, id, now_ms())?)))
        .await
}

async fn cancel(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let (actor, _) = actor(&app, &headers).await?;
    app.with_hub(move |hub| {
        hub.store.cancel_challenge(&actor, id)?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub async fn notify(app: App) {
    let mut interval = tokio::time::interval(Duration::from_secs(1));
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        interval.tick().await;
        let Ok(Some((id, mail))) = app
            .with_hub(|hub| hub.store.next_notification(now_ms()))
            .await
        else {
            continue;
        };
        if app.auth.send_controller_mail(&mail).await {
            let _ = app
                .with_hub(move |hub| hub.store.notification_sent(&id))
                .await;
        }
    }
}

pub fn routes(limits: &Arc<limits::Limits>) -> Router<App> {
    Router::new()
        .route("/v1/controllers", limits.route(Group::Read, get(list)))
        .route(
            "/v1/controllers/challenges",
            limits.route(Group::Approve, post(issue)),
        )
        .route(
            "/v1/controllers/challenges/{id}",
            limits.route(Group::Read, get(status)),
        )
        .route(
            "/v1/controllers/challenges/{id}",
            limits.route(Group::Revoke, delete(cancel)),
        )
        .route(
            "/v1/controllers/challenges/{id}/confirm",
            limits.route(Group::Approve, post(confirm)),
        )
        .layer(axum::middleware::map_response(
            |mut response: Response| async {
                response.headers_mut().insert(
                    axum::http::header::CACHE_CONTROL,
                    "no-store".parse().unwrap(),
                );
                response
            },
        ))
}
