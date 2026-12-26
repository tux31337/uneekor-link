//! The same feature decision is applied to discovery, admission and final authorization.
use super::*;
use link_protocol::permissions::{EditPermissions, Feature, Policy, Rule, REVISION_HEADER};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub struct Rights {
    pub features: BTreeSet<Feature>,
    pub revision: Uuid,
    member: bool,
}

impl Rights {
    pub fn action(&self, action: Action, version: u8) -> bool {
        let feature = Feature::action(action);
        self.features.contains(&feature)
            && (!self.member
                || version >= GAME_STOP_VERSION
                || !matches!(
                    feature,
                    Feature::LauncherExit | Feature::GameStart | Feature::GameStop
                ))
            && (action.game_product().is_none() || self.features.contains(&Feature::Status))
    }

    pub fn stamp(&self, session: &Session) -> Uuid {
        stamp(&format!(
            "{}:{}",
            self.revision, session.management.revision
        ))
    }
}

fn stamp(key: &str) -> Uuid {
    Uuid::from_bytes(Sha256::digest(key.as_bytes())[..16].try_into().unwrap())
}

pub fn rights(db: &store::Store, device: &str, actor: &str) -> ApiResult<Rights> {
    let policy = db.permission_policy()?;
    if db.owns(actor, device)? {
        return Ok(Rights {
            member: false,
            features: Feature::ALL
                .into_iter()
                .filter(|f| policy.rules[f] != Rule::Blocked)
                .collect(),
            revision: stamp(&format!("{device}:{}", policy.version)),
        });
    }
    let id = db
        .membership_id(actor, device)?
        .ok_or_else(ApiError::not_found)?;
    let p = db.permissions(&id, &policy)?;
    Ok(Rights {
        member: true,
        features: p.allowed,
        revision: stamp(&format!("{id}:{}:{}", p.revision, policy.version)),
    })
}

pub fn expected(headers: &HeaderMap) -> ApiResult<Option<Uuid>> {
    let mut values = headers.get_all(REVISION_HEADER).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    if values.next().is_some() {
        return Err(stale());
    }
    Ok(Some(
        value
            .to_str()
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(stale)?,
    ))
}

// Older clients omit the revision header. A request rejected before consent
// must not turn into a new command if retried after an expansion or restart.
pub fn check_request<T>(
    db: &store::Store,
    device: &str,
    account: &str,
    key: Option<Uuid>,
    decision: ApiResult<T>,
) -> ApiResult<T> {
    let Some(key) = key.filter(|_| db.shared()) else {
        return decision;
    };
    match &decision {
        Err(e)
            if matches!(
                e.code,
                "owner_required"
                    | "account_mismatch"
                    | "game_control_required"
                    | "management_approval_required"
                    | "conditions_changed"
            ) =>
        {
            db.record_denial(device, account, key)?;
        }
        Ok(_) if db.previously_denied(device, account, key)? => return Err(stale()),
        _ => {}
    }
    decision
}

pub fn stale() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "conditions_changed")
}

impl Hub {
    pub(crate) fn edit_policy(
        &mut self,
        next: Policy,
        actor: &str,
        reason: &str,
        request: Uuid,
    ) -> anyhow::Result<bool> {
        if !self.store.change_policy(next, actor, reason, request)? {
            return Ok(false);
        }
        for (device, session) in &mut self.sessions {
            session.software.clear();
            session.recheck_transfer(&self.store, device);
        }
        for updates in self.updates.values() {
            updates.send_replace(());
        }
        Ok(true)
    }

    pub(super) fn member_changed(&mut self, device: &str, id: &str) {
        if let Some(s) = self.sessions.get_mut(device) {
            s.software.retain(|_, q| !q.belongs_to(id));
            s.recheck_transfer(&self.store, device);
        }
    }
}

pub(super) async fn edit(
    State(app): State<App>,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(edit): Json<EditPermissions>,
) -> ApiResult<StatusCode> {
    let actor = ControllerActor::verify(&app, &headers).await?;
    let id = id.to_string();
    app.with_hub(move |hub| {
        actor.authorize(&hub.store)?;
        let device = &edit.device_id;
        if !hub.store.owns(&actor.account, device)? {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
        }
        let member = hub
            .store
            .approved_account(device, &id)?
            .ok_or_else(ApiError::not_found)?;
        let policy = hub.store.permission_policy()?;
        let current = hub.store.permissions(&id, &policy)?;
        if current.revision != edit.revision || current.policy_version != edit.policy_version {
            return Err(stale());
        }
        if !current.blocked.is_disjoint(&edit.allowed) {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "policy_blocked"));
        }
        if edit.allowed != current.allowed {
            hub.store
                .set_permissions(device, &id, &member, &edit.allowed)?;
            hub.member_changed(device, &id);
            hub.changed(&member);
            hub.changed(&actor.account);
        }
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}
