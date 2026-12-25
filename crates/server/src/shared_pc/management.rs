use super::*;
use link_protocol::management::{Context as Launcher, Permit, LEASE_MS, VERSION};
use sha2::{Digest, Sha256};

const PC_CONFIRMATION: &str = "pc_confirmation";

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
enum Policy {
    StrictAccountMatch,
    ApprovedOwner,
}

impl Policy {
    fn parse(setting: Option<&str>) -> Self {
        match setting {
            Some("ApprovedOwner") => Self::ApprovedOwner,
            // VerifiedOwner has no issuer yet. A PC confirmation can never stand in for OTP.
            _ => Self::StrictAccountMatch,
        }
    }

    fn configured() -> Self {
        Self::parse(env::var("LINK_MANAGEMENT_POLICY").ok().as_deref())
    }

    fn authorize(
        self,
        db: &store::Store,
        device: &str,
        owner: &str,
        tag: &str,
    ) -> ApiResult<Option<String>> {
        if !db.owns(owner, device)? {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
        }
        if account_tag(device, owner) == tag {
            return Ok(None);
        }
        if self == Self::StrictAccountMatch {
            return Err(mismatch());
        }
        db.management_grant(device, owner, tag, PC_CONFIRMATION)?
            .map(Some)
            .ok_or(ApiError::new(
                StatusCode::FORBIDDEN,
                "management_approval_required",
            ))
    }
}

fn mismatch() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "account_mismatch")
}

fn account_tag(device: &str, account: &str) -> String {
    format!("{:x}", Sha256::digest(format!("{device}\n{account}")))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Support {
    #[default]
    Legacy,
    V1,
    Unsupported,
}

impl Support {
    pub fn negotiate(headers: &HeaderMap) -> Self {
        let mut versions = headers.get_all(link_protocol::management::HEADER).iter();
        match (versions.next(), versions.next()) {
            (None, _) => Self::Legacy,
            (Some(v), None) if v == VERSION => Self::V1,
            _ => Self::Unsupported,
        }
    }
}

// Kept outside LauncherStatus. The phone cannot submit a launcher identity or a permit.
#[derive(Default)]
pub(crate) struct Channel {
    support: Support,
    current: Option<Launcher>,
    pub(crate) transfer: Option<Uuid>,
    pub revision: Uuid,
}

#[derive(Clone, PartialEq, Eq, Default)]
pub(crate) struct Access {
    pub permit: Option<Permit>,
    pub grant: Option<String>,
}

impl Channel {
    pub fn new(support: Support, version: u8) -> Self {
        Self {
            support: if version < SOFTWARE_VERSION && support == Support::V1 {
                Support::Unsupported
            } else {
                support
            },
            current: None,
            transfer: None,
            revision: Uuid::new_v4(),
        }
    }

    pub fn has_login_report(&self) -> bool {
        self.current.is_some()
    }

    pub fn check_game_account(&self, device: &str, actor: &str, action: Action) -> ApiResult<()> {
        if (action == Action::SoftwareStatus || action.start_product().is_some())
            && self.current.as_ref().is_some_and(|c| {
                c.account_tag.as_deref() != Some(account_tag(device, actor).as_str())
            })
        {
            return Err(mismatch());
        }
        Ok(())
    }

    pub fn observe(
        &mut self,
        db: &store::Store,
        device: &str,
        context: Option<Launcher>,
    ) -> ApiResult<bool> {
        if self.support != Support::V1
            || context.as_ref().is_some_and(|c| {
                c.instance.is_nil()
                    || c.login.is_nil()
                    || c.account_tag
                        .as_ref()
                        .is_some_and(|s| s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
            })
        {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "unsupported_frame"));
        }
        if self.current == context {
            return Ok(false);
        }
        if let Some(c) = &context {
            db.remember_launcher(device, c.account_tag.as_deref())?;
        }
        self.revision = Uuid::new_v4();
        self.current = context;
        Ok(true)
    }
}

impl Session {
    pub(crate) fn management_access(
        &self,
        db: &store::Store,
        device: &str,
        now: i64,
    ) -> ApiResult<Access> {
        let window = self.current_window(now);
        if self.management.support == Support::Unsupported {
            return Err(mismatch());
        }
        let (instance, login, tag) = if self.management.support == Support::V1
            && self.management.current.is_none()
            && window.is_some_and(|w| w.state == LauncherState::Stopped)
        {
            (
                None,
                None,
                db.last_launcher(device)?
                    .filter(|s| !s.is_empty())
                    .ok_or_else(mismatch)?,
            )
        } else if let Some(ctx) = &self.management.current {
            if window.and_then(|w| w.control?.instance) != Some(ctx.instance) {
                return Err(mismatch());
            }
            (
                Some(ctx.instance),
                Some(ctx.login),
                ctx.account_tag.clone().ok_or_else(mismatch)?,
            )
        } else {
            // A missing sample after an upgrade must not remove the lease
            // requirement while the previous launcher_status is still fresh.
            if db.last_launcher(device)?.is_some() {
                return Err(mismatch());
            }
            // Old agents and WPFs get the original requester_tag only. No delegation.
            return Ok(Access::default());
        };
        let grant = Policy::configured().authorize(db, device, &self.owner, &tag)?;
        let permit = Permit {
            version: 1,
            device_id: device.to_owned(),
            instance,
            login,
            account_tag: tag,
            delegated: grant.is_some(),
        };
        Ok(Access {
            permit: Some(permit),
            grant,
        })
    }

    pub(crate) fn window_access(
        &self,
        db: &store::Store,
        device: &str,
        owner: &str,
        action: Action,
        now: i64,
    ) -> ApiResult<Access> {
        if !db.shared() || !matches!(action, Action::LauncherOpen | Action::LauncherExit) {
            return Ok(Access::default());
        }
        // Pre-v1 window control is an existing shared action. It confers no
        // download, exit, login or installation rights on a Member.
        // An older WPF can respond to a new Agent's live sample without a
        // login context. Unknown / missing samples must not select this path.
        let legacy_wpf = self.management.current.is_none()
            && self.current_window(now).is_some_and(|w| {
                !matches!(w.state, LauncherState::Unknown | LauncherState::Stopped)
            });
        // An explicitly unknown protocol must not opt a new peer into
        // legacy window actions, which have no requester_tag to verify.
        if self.management.support == Support::Unsupported {
            return Err(mismatch());
        }
        if self.management.support == Support::Legacy || legacy_wpf {
            // Downgrading an already upgraded PC must not bypass a revocation.
            if db.last_launcher(device)?.is_some() {
                return Err(mismatch());
            }
            return Ok(Access::default());
        }
        if self.owner != owner {
            return Err(ApiError::new(StatusCode::FORBIDDEN, "owner_required"));
        }
        let access = self.management_access(db, device, now)?;
        if access.permit.is_none() {
            return Err(mismatch());
        }
        if action == Action::LauncherOpen
            && self.current_window(now).is_some_and(|w| {
                w.state == LauncherState::Stopped
                    && !w.control.is_some_and(|c| c.allow_launch && c.installed)
            })
        {
            return Err(ApiError::new(StatusCode::CONFLICT, "launcher_unavailable"));
        }
        Ok(access)
    }

    pub(crate) fn renewal(
        &self,
        db: &store::Store,
        device: &str,
        job: Uuid,
        now: i64,
    ) -> ApiResult<Option<FromServer>> {
        let Some(ctx) = &self.management.current else {
            return Ok(None);
        };
        let approved = match self.management_access(db, device, now) {
            Ok(access) if access.permit.as_ref().and_then(|p| p.login) == Some(ctx.login) => {
                db.transfer_authorized(device, job, access.grant.as_deref())?
            }
            _ => false,
        };
        Ok(Some(FromServer::ManagementRenewal {
            instance: ctx.instance,
            job,
            approved,
            expires_at_ms: now + LEASE_MS,
        }))
    }
}

fn current<'a>(hub: &'a Hub, pc: &store::SharedPc, login: Uuid) -> Option<&'a str> {
    let session = hub.sessions.get(&pc.id)?;
    let ctx = session.management.current.as_ref()?;
    (hub.online(&pc.id)
        && session.owner == pc.owner
        && ctx.login == login
        && session
            .current_window(now_ms())
            .and_then(|w| w.control?.instance)
            == Some(ctx.instance))
    .then_some(ctx.account_tag.as_deref())?
}

pub(super) fn describe(
    hub: &Hub,
    pc: &store::SharedPc,
    login: Uuid,
) -> ApiResult<Option<&'static str>> {
    let Some(tag) = current(hub, pc, login) else {
        return Ok(None);
    };
    if tag == account_tag(&pc.id, &pc.owner) {
        return Ok(None);
    }
    let approved = hub
        .store
        .management_grant(&pc.id, &pc.owner, tag, PC_CONFIRMATION)?
        .is_some();
    Ok(match (Policy::configured(), approved) {
        (Policy::StrictAccountMatch, true) => Some("inactive"),
        (Policy::ApprovedOwner, true) => Some("approved"),
        (Policy::ApprovedOwner, false) => Some("required"),
        _ => None,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Confirmation {
    device_id: String,
    login: Uuid,
    approve: bool,
}

// This issuer is reachable only with the installed PC credential and the current
// native login. A future verified-email issuer must create a distinct evidence type.
pub(super) async fn confirm(
    State(app): State<App>,
    headers: HeaderMap,
    Json(req): Json<Confirmation>,
) -> ApiResult<Json<Value>> {
    let agent = PcKey::parse(&headers)?;
    if agent.setup || Support::negotiate(&headers) != Support::V1 {
        return Err(auth::unauthorized());
    }
    app.with_hub(move |hub| {
        let pc = agent
            .current(&hub.store)?
            .filter(|pc| pc.id == req.device_id)
            .ok_or_else(conflict)?;
        let tag = current(hub, &pc, req.login).ok_or_else(conflict)?;
        if tag == account_tag(&pc.id, &pc.owner)
            || (req.approve && Policy::configured() != Policy::ApprovedOwner)
        {
            return Err(mismatch());
        }
        hub.store
            .change_management(&pc.id, &pc.owner, tag, PC_CONFIRMATION, req.approve)?;
        if let Some(session) = hub.sessions.get_mut(&pc.id) {
            session.management.revision = Uuid::new_v4();
            // Wake the current transfer immediately. A full outbound queue or a
            // lost frame still leaves the short, independently expiring lease.
            if !req.approve {
                if let (Some(ctx), Some(job)) = (
                    &session.management.current,
                    session.management.transfer.take(),
                ) {
                    let _ = session.outbound.try_send(FromServer::ManagementRenewal {
                        instance: ctx.instance,
                        job,
                        approved: false,
                        expires_at_ms: now_ms() + LEASE_MS,
                    });
                }
            }
        }
        hub.device_changed(&pc.id, &pc.owner)?;
        Ok(Json(json!({"approved":req.approve})))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use store::Phone;

    #[test]
    fn one_registered_controller_can_manage_twelve_isolated_bays() -> anyhow::Result<()> {
        let mut db = store::Store::open_shared(Connection::open_in_memory()?)?;
        let owner = "account:shop";
        let phone = digest("phone");
        let mut bays = Vec::new();
        for n in 0..12 {
            let token = digest(&format!("pc{n}"));
            assert!(db.claim_pc(&token, "Bay", owner, "***", Phone::test(&phone), true)?);
            let device = db.identify(&token)?.unwrap().0;
            let tag = account_tag(&device, &format!("account:player{n}"));
            assert!(Policy::ApprovedOwner
                .authorize(&db, &device, owner, &tag)
                .is_err());
            db.change_management(&device, owner, &tag, PC_CONFIRMATION, true)?;
            db.remember_launcher(&device, Some(&tag))?;
            bays.push((device, tag));
        }
        for (device, tag) in &bays {
            let authorized = Policy::ApprovedOwner
                .authorize(&db, device, owner, tag)
                .unwrap()
                .unwrap();
            assert_eq!(db.last_launcher(device)?.as_ref(), Some(tag));
            assert!(Policy::ApprovedOwner
                .authorize(&db, device, "account:member", tag)
                .is_err());
            for (other, _) in &bays {
                assert_eq!(
                    Policy::ApprovedOwner
                        .authorize(&db, other, owner, tag)
                        .is_ok(),
                    other == device
                );
            }
            for policy in [
                None,
                Some(""),
                Some("VerifiedOwner"),
                Some("ApprovedOwner-v2"),
                Some("StrictAccountMatch"),
            ] {
                assert!(Policy::parse(policy)
                    .authorize(&db, device, owner, tag)
                    .is_err());
                assert_eq!(
                    Policy::parse(policy)
                        .authorize(&db, device, owner, &account_tag(device, owner))
                        .unwrap(),
                    None
                );
            }
            assert_eq!(
                db.management_grant(device, owner, tag, PC_CONFIRMATION)?,
                Some(authorized)
            );
        }
        let (device, tag) = &bays[0];
        let preview = db.unlink_preview(owner, device)?.unwrap();
        db.unlink_pc(owner, device, &preview, 0)?;
        assert_eq!(
            db.management_grant(device, owner, tag, PC_CONFIRMATION)?,
            None
        );
        assert_eq!(db.last_launcher(device)?, None);
        assert!(Policy::ApprovedOwner
            .authorize(&db, &bays[1].0, owner, &bays[1].1)
            .is_ok());
        Ok(())
    }
}
