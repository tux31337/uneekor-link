use super::*;

pub struct AccountConfirmation {
    target: store::AccountTarget,
    audit: store::ResetAudit,
    live: read::LiveRegistrations,
    pub expires: Instant,
    invalidated: bool,
    restart_test: bool,
}

impl AccountConfirmation {
    pub fn invalidate(&mut self, device: &str) {
        // A short-lived QR or replacement Agent may disappear before execute.
        self.invalidated |= self.target.owned.iter().any(|pc| pc.device_id == device);
    }
}

pub(super) async fn prepare(
    State(app): State<App>,
    Path(account): Path<String>,
    Extension(actor): Extension<String>,
    input: Result<Json<Prepare>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    read::validate_account(&account)?;
    let reason = match input.map_err(invalid)?.0.reason {
        Reason::Reregister => "reregister",
        Reason::TestCleanup => "test_cleanup",
        Reason::OwnerChange => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_reset")),
    };
    app.with_hub(move |hub| hub.prepare_account_reset(account, actor, reason))
        .await
}

pub(super) async fn execute(
    State(app): State<App>,
    Path(account): Path<String>,
    Extension(actor): Extension<String>,
    input: Result<Json<Execute>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    read::validate_account(&account)?;
    let id = input.map_err(invalid)?.0.confirmation_id;
    app.with_hub(move |hub| hub.execute_account_reset(&account, &actor, id))
        .await
}

impl Hub {
    fn prepare_account_reset(
        &mut self,
        account: String,
        actor: String,
        reason: &'static str,
    ) -> ApiResult<Json<Value>> {
        self.prepare_scoped_account_reset(account, actor, reason, None)
    }

    pub(in crate::admin) fn prepare_scoped_account_reset(
        &mut self,
        account: String,
        actor: String,
        reason: &'static str,
        test_owner: Option<&str>,
    ) -> ApiResult<Json<Value>> {
        self.shared.expire();
        self.shared.account_resets.remove(&account);
        if self.shared.account_resets.len() >= 256 {
            return Err(ApiError::busy());
        }
        let target = self
            .store
            .prepare_account_reset(&account)
            .map_err(reset_failed)?
            .ok_or_else(ApiError::not_found)?;
        if test_owner.is_some_and(|owner| owner != target.owner) {
            return Err(ApiError::not_found());
        }
        for pc in &target.owned {
            self.shared.transitions.allow_command(&pc.device_id)?;
        }
        let restart_test = test_owner.is_some();
        if let Some(code) = target.reset_blocker(restart_test) {
            return Err(ApiError::new(StatusCode::CONFLICT, code));
        }
        let live = read::LiveRegistrations::snapshot(self);
        let audit = store::ResetAudit {
            operation_id: Uuid::new_v4(),
            actor,
            name: account.clone(),
            reason,
        };
        let preview = read::account_impact(
            self.store.log(),
            &target,
            &live,
            if restart_test {
                Access::Read
            } else {
                Access::Account
            },
        );
        let response = prepared(preview, &audit);
        self.shared.account_resets.insert(
            account,
            AccountConfirmation {
                target,
                audit,
                live,
                expires: Instant::now() + TTL,
                invalidated: false,
                restart_test,
            },
        );
        Ok(response)
    }

    pub(in crate::admin) fn execute_account_reset(
        &mut self,
        account: &str,
        actor: &str,
        id: Uuid,
    ) -> ApiResult<Json<Value>> {
        let resets = &mut self.shared.account_resets;
        if !resets
            .get(account)
            .is_some_and(|c| c.audit.operation_id == id && c.audit.actor == actor)
        {
            return Err(changed());
        }
        let c = resets.remove(account).unwrap();
        for pc in &c.target.owned {
            self.shared.transitions.allow_command(&pc.device_id)?;
        }
        let unchanged = !c.invalidated
            && c.target
                .owned
                .iter()
                .all(|pc| c.live.unchanged(self, &pc.device_id));
        let removed = self
            .store
            .admin_account_reset(&c.target, &c.audit, c.restart_test, || {
                unchanged && Instant::now() < c.expires
            })
            .map_err(reset_failed)?;
        if !removed {
            return Err(changed());
        }
        // External confirmation may still be awaiting its login check. Remove
        // the frozen claim only after both the reset and its audit committed.
        self.shared.forget_previews(&c.target.owner, None);
        for pc in &c.target.owned {
            self.registration_removed(pc);
        }
        for pc in &c.target.memberships {
            self.shared.membership_changed(&pc.device_id);
            self.changed(&pc.owner);
        }
        self.changed(&c.target.owner);
        Ok(Json(
            json!({"operation_id":id,"account":account,"result":"removed"}),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{trial, two_phones};
    use super::*;
    use crate::{shared_pc::Decision, store::Phone};

    fn prepare(hub: &mut Hub) -> ApiResult<Uuid> {
        let alias = hub.store.log().alias("A", "A");
        let data = hub.prepare_account_reset(alias, "admin".into(), "test_cleanup")?;
        Ok(serde_json::from_value(data.0["confirmation_id"].clone()).unwrap())
    }

    #[test]
    fn test_restart_requires_assignment_and_never_erases_otp_history() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let alias = hub.store.log().alias("A", "A");
        let request = |hub: &mut Hub, owner: &str| {
            hub.prepare_scoped_account_reset(alias.clone(), "dev".into(), "reregister", Some(owner))
        };
        assert!(request(&mut hub, "B").is_err());
        assert!(hub.store.can_control("A", &pc)?);
        let id =
            serde_json::from_value(request(&mut hub, "A").unwrap().0["confirmation_id"].clone())?;
        assert!(hub.execute_account_reset(&alias, "other", id).is_err());
        assert!(hub.execute_account_reset(&alias, "dev", id).is_ok());
        assert!(!hub.store.has_controller_account("A")?);
        assert!(hub
            .store
            .claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"fresh"), false)?);
        assert_ne!(hub.store.identify(b"pc")?.unwrap().0, pc);

        let (mut protected, home, _, _) = two_phones()?;
        assert_eq!(
            request(&mut protected, "A").unwrap_err().code,
            "protected_account"
        );
        assert!(protected.store.can_control("A", &home)?);
        assert!(protected.store.has_controller_account("A")?);
        Ok(())
    }

    #[test]
    fn account_requires_mock_receipt_and_current_confirmation() -> anyhow::Result<()> {
        let (mut unverified, _) = trial()?;
        assert_eq!(prepare(&mut unverified).unwrap_err().code, "otp_required");
        let (mut hub, pc, _, _) = two_phones()?;
        let alias = hub.store.log().alias("A", "A");
        let id = prepare(&mut hub).unwrap();
        assert!(hub.execute_account_reset(&alias, "other", id).is_err());
        hub.shared.account_resets.get_mut(&alias).unwrap().expires = Instant::now();
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        let id = prepare(&mut hub).unwrap();
        hub.shared.invalidate_reset(&pc);
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        let id = prepare(&mut hub).unwrap();
        assert!(hub
            .store
            .request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        assert!(hub.store.can_control("A", &pc)?);
        Ok(())
    }

    #[test]
    fn account_removes_only_its_links_and_preserves_other_owners() -> anyhow::Result<()> {
        let (mut hub, home, _, _) = two_phones()?;
        let alias = hub.store.log().alias("A", "A");
        let db = &mut hub.store;
        assert!(db.request_member(&home, "B", "B***", Phone::test(b"b"))?);
        for key in [b"work1", b"work2"] {
            assert!(db.claim_pc(key, "PC", "B", "B***", Phone::test(b"b"), true)?);
            let pc = db.identify(key)?.unwrap().0;
            assert!(db.request_member(&pc, "A", "A***", Phone::test(b"a"))?);
            assert!(db.request_member(&pc, "C", "C***", Phone::test(b"c"))?);
        }
        let id = prepare(&mut hub).unwrap();
        let app = hub
            .store
            .prepare_account_reset(&alias)?
            .unwrap()
            .memberships[0]
            .application
            .clone()
            .unwrap();
        hub.store.decide("B", &app, Decision::Approve)?;
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        let id = prepare(&mut hub).unwrap();
        assert!(hub.execute_account_reset(&alias, "admin", id).is_ok());
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        assert!(hub.store.has_controller_account("A")?);
        assert!(hub.store.identify(b"pc")?.is_none());
        for key in [b"work1", b"work2"] {
            let pc = hub.store.identify(key)?.unwrap().0;
            assert!(hub.store.can_control("B", &pc)?);
            assert_eq!(hub.store.member("A", &pc)?, None);
            assert_eq!(hub.store.member("C", &pc)?, Some(false));
        }
        assert_eq!(prepare(&mut hub).unwrap_err().code, "empty_account");
        Ok(())
    }

    #[test]
    fn account_blocks_other_requesters_unresolved_grants() -> anyhow::Result<()> {
        let (mut hub, pc, _, _) = two_phones()?;
        let alias = hub.store.log().alias("A", "A");
        let id = prepare(&mut hub).unwrap();
        let key = Uuid::new_v4();
        let (cmd, _) = hub
            .store
            .accept("B", &pc, key, Action::LauncherOpen, 1)?
            .unwrap();
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.recover(3, |_| false)?;
        assert!(hub.execute_account_reset(&alias, "admin", id).is_err());
        assert_eq!(prepare(&mut hub).unwrap_err().code, "review_commands");
        assert_eq!(hub.store.prior_request("B", key)?.unwrap().id, cmd.id);
        Ok(())
    }
}
