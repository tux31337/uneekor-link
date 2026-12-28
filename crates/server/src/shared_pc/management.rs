use super::*;
use link_protocol::management::{Context as Launcher, GamePermit, Permit, LEASE_MS, VERSION};
use sha2::{Digest, Sha256};

use link_protocol::permissions::{AccountPolicy as Policy, Feature, Rule};

pub(crate) const MEMBER_SCOPES: [(Feature, &str); 3] = [
    (Feature::Download, "member_download"),
    (Feature::Install, "member_install"),
    (Feature::LauncherExit, "member_exit"),
];
const MEMBER_MANAGEMENT: &str = "member_management_v1";
const GAME_CONFIRMATION: &str = "game_control_v1";
const PC_CONFIRMATION: &str = "pc_confirmation";

trait ManagementPolicy {
    fn authorize(
        self,
        db: &store::Store,
        device: &str,
        owner: &str,
        tag: &str,
    ) -> ApiResult<Option<String>>;
}
impl ManagementPolicy for Policy {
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

fn owner_required() -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, "owner_required")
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
    Games,
    Unsupported,
}

impl Support {
    pub fn enabled(self) -> bool {
        matches!(self, Self::V1 | Self::Games)
    }

    pub fn for_agent(headers: &HeaderMap, version: u8) -> Self {
        use link_protocol::management::{GAME_HEADER, GAME_VERSION};
        let support = Self::negotiate(headers);
        let mut values = headers.get_all(GAME_HEADER).iter();
        if support == Self::V1
            && version == GAME_STOP_VERSION
            && values.next().is_some_and(|v| v == GAME_VERSION)
            && values.next().is_none()
        {
            Self::Games
        } else {
            support
        }
    }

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
    pub(crate) transfers: Vec<Uuid>,
    pub revision: Uuid,
}

#[derive(Clone, PartialEq, Eq, Default)]
pub(crate) struct Access {
    pub game: Option<GamePermit>,
    pub permit: Option<Permit>,
    pub grant: Option<String>,
}

impl Channel {
    pub fn new(support: Support, version: u8) -> Self {
        Self {
            support: if version < SOFTWARE_VERSION && support.enabled() {
                Support::Unsupported
            } else {
                support
            },
            current: None,
            transfers: Vec::new(),
            revision: Uuid::new_v4(),
        }
    }

    pub fn has_login_report(&self) -> bool {
        self.current.is_some()
    }

    pub fn observe(
        &mut self,
        db: &store::Store,
        device: &str,
        context: Option<Launcher>,
    ) -> ApiResult<bool> {
        if !self.support.enabled()
            || context.as_ref().is_some_and(|c| {
                (c.game_control && self.support != Support::Games)
                    || c.instance.is_nil()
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
        let (instance, login, tag) = if self.management.support.enabled()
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
        let grant = db
            .permission_policy()?
            .account
            .authorize(db, device, &self.owner, &tag)?;
        let permit = Permit {
            version: 1,
            device_id: device.to_owned(),
            instance,
            login,
            account_tag: tag,
            delegated: grant.is_some(),
        };
        Ok(Access {
            game: None,
            permit: Some(permit),
            grant,
        })
    }

    // All three call sites (advertisement, HTTP admission and Received) use
    // this decision. Only the local, authenticated PC channel supplies ctx.
    pub(crate) fn command_access(
        &self,
        db: &store::Store,
        device: &str,
        actor: &str,
        action: Action,
        version: u8,
        now: i64,
    ) -> ApiResult<Access> {
        if !db.shared() {
            return Ok(Access::default());
        }
        let member = actor != self.owner;
        let rights = policy::rights(db, device, actor)?;
        if !rights.action(action, version) {
            return Err(owner_required());
        }
        if action == Action::LauncherOpen || action == Action::LauncherExit {
            if member && action == Action::LauncherExit {
                return self.member_management(db, device, actor, Feature::LauncherExit, now);
            }
            let access = self.window_access(db, device, actor, action, now);
            if action == Action::LauncherOpen
                && access.is_err()
                && version >= GAME_STOP_VERSION
                && self.management.support == Support::Games
            {
                // A game grant also covers opening the launcher. It never
                // supplies a download, install or launcher-exit permit.
                let ctx = self
                    .management
                    .current
                    .as_ref()
                    .filter(|ctx| ctx.game_control);
                let window = self.current_window(now);
                let (tag, instance, login) = match (ctx, window) {
                    (Some(c), Some(w))
                        if w.control.and_then(|k| k.instance) == Some(c.instance) =>
                    {
                        (c.account_tag.clone(), Some(c.instance), Some(c.login))
                    }
                    (None, Some(w))
                        if w.state == LauncherState::Stopped
                            && w.control.is_some_and(|k| k.allow_launch && k.installed) =>
                    {
                        (db.last_launcher(device)?, None, None)
                    }
                    _ => return access,
                };
                if let Some(tag) = tag {
                    if let Some(grant) =
                        db.management_grant(device, &self.owner, &tag, GAME_CONFIRMATION)?
                    {
                        return Ok(Access {
                            permit: Some(Permit {
                                version: 1,
                                device_id: device.into(),
                                instance,
                                login,
                                account_tag: tag,
                                delegated: true,
                            }),
                            grant: Some(grant),
                            game: None,
                        });
                    }
                }
            }
            return access;
        }
        let read = action == Action::SoftwareStatus;
        if !read && action.game_product().is_none() {
            return Ok(Access::default());
        }
        let Some(ctx) = &self.management.current else {
            // Pre-extension WPF checks the one-command requester tag locally.
            if member && !read {
                return Err(owner_required());
            }
            return Ok(Access::default());
        };
        let tag = ctx.account_tag.as_deref().ok_or_else(mismatch)?;
        let same = account_tag(device, actor) == tag;
        if same && !member {
            return Ok(Access::default());
        }
        if version >= GAME_STOP_VERSION && self.game_context(now).is_some() {
            if let Some(grant_id) =
                db.management_grant(device, &self.owner, tag, GAME_CONFIRMATION)?
            {
                return Ok(Access {
                    game: Some(GamePermit {
                        version: 1,
                        device_id: device.into(),
                        instance: ctx.instance,
                        login: ctx.login,
                        account_tag: tag.into(),
                        grant_id: software::app_revision(rights.revision, Some(&grant_id), None)
                            .to_string(),
                        action,
                    }),
                    ..Default::default()
                });
            }
            if !(same && read) {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    "game_control_required",
                ));
            }
        }
        if member && !read {
            return Err(owner_required());
        }
        if !same {
            return Err(mismatch());
        }
        Ok(Access::default())
    }

    fn game_context(&self, now: i64) -> Option<&Launcher> {
        let ctx = self.management.current.as_ref()?;
        (self.management.support == Support::Games
            && ctx.game_control
            && self.version == GAME_STOP_VERSION
            && ctx.account_tag.is_some()
            && self.game_target(now, true) == Some(ctx.instance))
        .then_some(ctx)
    }

    pub(crate) fn game_status(
        &self,
        db: &store::Store,
        device: &str,
        actor: &str,
        now: i64,
    ) -> ApiResult<Option<link_protocol::management::Status>> {
        use link_protocol::management::{State, Status};
        let Some(ctx) = self.game_context(now) else {
            return Ok(None);
        };
        let tag = ctx.account_tag.as_deref().ok_or_else(mismatch)?;
        if actor == self.owner && tag == account_tag(device, actor) {
            return Ok(None);
        }
        let approved = db
            .management_grant(device, &self.owner, tag, GAME_CONFIRMATION)?
            .is_some();
        Ok(Some(Status {
            state: if approved {
                State::Approved
            } else {
                State::ApprovalRequired
            },
            revision: self.management.revision,
        }))
    }

    fn window_access(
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

    fn member_management(
        &self,
        db: &store::Store,
        device: &str,
        actor: &str,
        feature: Feature,
        now: i64,
    ) -> ApiResult<Access> {
        let membership = db
            .membership_id(actor, device)?
            .ok_or_else(owner_required)?;
        let ctx = self.game_context(now).ok_or_else(owner_required)?;
        let tag = ctx.account_tag.as_deref().ok_or_else(mismatch)?;
        let rights = policy::rights(db, device, actor)?;
        let mut approval = String::new();
        for (f, method) in MEMBER_SCOPES {
            if f == feature || (feature == Feature::Install && f == Feature::Download) {
                if !rights.features.contains(&f) {
                    return Err(owner_required());
                }
                let id = db
                    .management_grant(device, &self.owner, tag, method)?
                    .ok_or_else(owner_required)?;
                approval.push_str(&format!("{method}:{id}:"));
            }
        }
        let mut access = self.management_access(db, device, now)?;
        access.permit.as_mut().ok_or_else(mismatch)?.delegated = true;
        // A new login approval or a different membership must never renew this transfer.
        access.grant = Some(format!(
            "{}:{approval}:{membership}",
            access.grant.unwrap_or_default()
        ));
        Ok(access)
    }

    pub(crate) fn download_access(
        &self,
        db: &store::Store,
        device: &str,
        actor: &str,
        version: u8,
        now: i64,
    ) -> ApiResult<Access> {
        self.transfer_access(db, device, actor, version, now, false)
    }

    pub(crate) fn transfer_access(
        &self,
        db: &store::Store,
        device: &str,
        actor: &str,
        version: u8,
        now: i64,
        install: bool,
    ) -> ApiResult<Access> {
        let rights = policy::rights(db, device, actor)?;
        if !rights.features.contains(&Feature::Download)
            || (install && !rights.features.contains(&Feature::Install))
        {
            return Err(owner_required());
        }
        if self.owner == actor {
            return self.management_access(db, device, now);
        }
        if version < GAME_STOP_VERSION {
            return Err(owner_required());
        }
        self.member_management(
            db,
            device,
            actor,
            if install {
                Feature::Install
            } else {
                Feature::Download
            },
            now,
        )
    }

    pub(crate) fn job_access(
        &self,
        db: &store::Store,
        device: &str,
        job: Uuid,
        now: i64,
    ) -> ApiResult<Access> {
        let actor = db.transfer_actor(device, job)?.ok_or_else(owner_required)?;
        let install = db.install_intent(device, job)?;
        self.transfer_access(db, device, &actor, self.version, now, install)
    }

    pub(crate) fn recheck_transfer(&mut self, db: &store::Store, device: &str) {
        for job in self.management.transfers.clone() {
            if let Ok(Some(
                frame @ FromServer::ManagementRenewal {
                    approved: false, ..
                },
            )) = self.renewal(db, device, job, now_ms())
            {
                self.management.transfers.retain(|id| *id != job);
                let _ = self.outbound.try_send(frame);
            }
        }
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
        let approved = match self.job_access(db, device, job, now) {
            Ok(access) if access.permit.as_ref().and_then(|p| p.login) == Some(ctx.login) => {
                db.transfer_authorized(device, job, access.grant.as_deref())?
            }
            _ => false,
        };
        Ok(Some(FromServer::ManagementRenewal {
            queue_session: self.downloads.as_ref().filter(|p| p.queue).map(|_| self.id),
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
    Ok(match (hub.store.permission_policy()?.account, approved) {
        (Policy::StrictAccountMatch, true) => Some("inactive"),
        (Policy::ApprovedOwner, true) => Some("approved"),
        (Policy::ApprovedOwner, false) => Some("required"),
        _ => None,
    })
}

// Old v8 settings can still retract the original bundled consent. New
// settings render the individual scopes and never offer a bundled opt-in.
pub(super) fn legacy_member_approval(
    hub: &Hub,
    pc: &store::SharedPc,
    login: Uuid,
) -> ApiResult<bool> {
    let Some(tag) = current(hub, pc, login) else {
        return Ok(false);
    };
    Ok(hub
        .store
        .management_grant(&pc.id, &pc.owner, tag, MEMBER_MANAGEMENT)?
        .is_some())
}

pub(super) fn describe_member_scope(
    hub: &Hub,
    pc: &store::SharedPc,
    login: Uuid,
    feature: Feature,
    method: &str,
) -> ApiResult<Option<&'static str>> {
    let Some(tag) = current(hub, pc, login) else {
        return Ok(None);
    };
    let session = &hub.sessions[&pc.id];
    if session.game_context(now_ms()).is_none() {
        return Ok(None);
    }
    if hub
        .store
        .management_grant(&pc.id, &pc.owner, tag, method)?
        .is_some()
    {
        return Ok(Some("approved"));
    }
    let policy = hub.store.permission_policy()?;
    Ok((policy.rules[&feature] != Rule::Blocked
        && session
            .management_access(&hub.store, &pc.id, now_ms())
            .is_ok())
    .then_some("required"))
}

pub(super) fn describe_games(
    hub: &Hub,
    pc: &store::SharedPc,
    login: Uuid,
) -> ApiResult<Option<&'static str>> {
    let Some(tag) = current(hub, pc, login) else {
        return Ok(None);
    };
    if hub.sessions[&pc.id].game_context(now_ms()).is_none() {
        return Ok(None);
    }
    let grant = hub
        .store
        .management_grant(&pc.id, &pc.owner, tag, GAME_CONFIRMATION)?;
    Ok(Some(if grant.is_some() {
        "approved"
    } else {
        "required"
    }))
}

#[derive(Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Scope {
    #[default]
    Management,
    GameControl,
    MemberManagement,
    MemberDownload,
    MemberInstall,
    MemberExit,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Confirmation {
    device_id: String,
    login: Uuid,
    approve: bool,
    #[serde(default)]
    scope: Scope,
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
        let games = req.scope == Scope::GameControl;
        let method = if games {
            if describe_games(hub, &pc, req.login)?.is_none() {
                return Err(conflict());
            }
            GAME_CONFIRMATION
        } else if req.scope != Scope::Management {
            if req.scope == Scope::MemberManagement {
                // An older settings page can revoke a migrated grant, never approve a new scope.
                if req.approve
                    || hub
                        .store
                        .management_grant(&pc.id, &pc.owner, tag, MEMBER_MANAGEMENT)?
                        .is_none()
                {
                    return Err(conflict());
                }
                MEMBER_MANAGEMENT
            } else {
                let (feature, method) = match req.scope {
                    Scope::MemberDownload => MEMBER_SCOPES[0],
                    Scope::MemberInstall => MEMBER_SCOPES[1],
                    Scope::MemberExit => MEMBER_SCOPES[2],
                    _ => return Err(conflict()),
                };
                if describe_member_scope(hub, &pc, req.login, feature, method)?
                    != Some(if req.approve { "required" } else { "approved" })
                {
                    return Err(conflict());
                }
                method
            }
        } else {
            if tag == account_tag(&pc.id, &pc.owner)
                || (req.approve && hub.store.permission_policy()?.account != Policy::ApprovedOwner)
            {
                return Err(mismatch());
            }
            PC_CONFIRMATION
        };
        hub.store
            .change_management(&pc.id, &pc.owner, tag, method, req.approve)?;
        if let Some(session) = hub.sessions.get_mut(&pc.id) {
            session.management.revision = Uuid::new_v4();
            // Wake the current transfer immediately. A full outbound queue or a
            // lost frame still leaves the short, independently expiring lease.
            if games {
                session.software.retain(|_, query| !query.shared());
            } else if !req.approve {
                session.recheck_transfer(&hub.store, &pc.id);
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
    fn game_capability_requires_both_unambiguous_headers_and_v8() {
        use link_protocol::management::{GAME_HEADER, HEADER};
        let mut headers = HeaderMap::new();
        headers.insert(GAME_HEADER, "1".parse().unwrap());
        assert_eq!(Support::for_agent(&headers, 8), Support::Legacy);
        headers.insert(HEADER, "1".parse().unwrap());
        assert_eq!(Support::for_agent(&headers, 7), Support::V1);
        assert_eq!(Support::for_agent(&headers, 8), Support::Games);
        headers.append(GAME_HEADER, "1".parse().unwrap());
        assert_eq!(Support::for_agent(&headers, 8), Support::V1);
        headers.insert(GAME_HEADER, "2".parse().unwrap());
        assert_eq!(Support::for_agent(&headers, 8), Support::V1);
    }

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
                assert!(Policy::from_setting(policy)
                    .authorize(&db, device, owner, tag)
                    .is_err());
                assert_eq!(
                    Policy::from_setting(policy)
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
