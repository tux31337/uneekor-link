use super::*;

pub struct MemberConfirmation {
    target: store::MemberTarget,
    audit: store::ResetAudit,
    pub expires: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum MemberReason {
    Reapply,
    TestCleanup,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Role {
    Pending,
    Member,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::admin) struct MemberPrepare {
    reason: MemberReason,
    role: Role,
}

impl MemberPrepare {
    pub(in crate::admin) fn cleanup(approved: bool) -> Self {
        Self {
            reason: MemberReason::TestCleanup,
            role: if approved {
                Role::Member
            } else {
                Role::Pending
            },
        }
    }
}

pub(super) async fn prepare(
    State(app): State<App>,
    Path(key): Path<(Uuid, Uuid)>,
    Extension(actor): Extension<String>,
    input: Result<Json<MemberPrepare>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let input = input.map_err(invalid)?.0;
    app.with_hub(move |hub| hub.prepare_member_reset(key, actor, input))
        .await
}

pub(super) async fn execute(
    State(app): State<App>,
    Path(key): Path<(Uuid, Uuid)>,
    Extension(actor): Extension<String>,
    input: Result<Json<Execute>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let id = input.map_err(invalid)?.0.confirmation_id;
    app.with_hub(move |hub| hub.execute_member_reset(key, &actor, id))
        .await
}

impl Hub {
    pub(in crate::admin) fn prepare_member_reset(
        &mut self,
        key: (Uuid, Uuid),
        actor: String,
        input: MemberPrepare,
    ) -> ApiResult<Json<Value>> {
        self.shared.expire();
        let resets = &mut self.shared.member_resets;
        resets.remove(&key);
        if resets.len() >= 256 {
            return Err(ApiError::busy());
        }
        let target = self
            .store
            .prepare_member_reset(&key.0.to_string(), &key.1.to_string())
            .map_err(reset_failed)?
            .ok_or_else(ApiError::not_found)?;
        // Approval keeps the application ID. Never turn a cancellation into a revocation.
        if target.member().approved != matches!(input.role, Role::Member) {
            return Err(changed());
        }
        if !target.history.review.is_empty() {
            return Err(ApiError::new(StatusCode::CONFLICT, "review_commands"));
        }
        let log = self.store.log();
        let audit = store::ResetAudit {
            operation_id: Uuid::new_v4(),
            actor,
            name: log.alias("PC", &target.registration.name),
            reason: match input.reason {
                MemberReason::Reapply => "reapply",
                MemberReason::TestCleanup => "test_cleanup",
            },
        };
        let response = prepared(read::member_impact(log, &target, now_ms()), &audit);
        resets.insert(
            key,
            MemberConfirmation {
                target,
                audit,
                expires: Instant::now() + TTL,
            },
        );
        Ok(response)
    }

    pub(in crate::admin) fn execute_member_reset(
        &mut self,
        key: (Uuid, Uuid),
        actor: &str,
        id: Uuid,
    ) -> ApiResult<Json<Value>> {
        let resets = &mut self.shared.member_resets;
        if !resets
            .get(&key)
            .is_some_and(|c| c.audit.operation_id == id && c.audit.actor == actor)
        {
            return Err(changed());
        }
        let c = resets.remove(&key).unwrap();
        let removed = self
            .store
            .admin_member_reset(&c.target, &c.audit, || Instant::now() < c.expires)
            .map_err(reset_failed)?;
        if !removed {
            return Err(changed());
        }
        let pc = &c.target.registration;
        let member = c.target.member();
        self.shared.membership_changed(&pc.device_id);
        self.changed(&pc.owner);
        self.changed(&member.account);
        Ok(Json(json!({
            "operation_id":id, "device_id":pc.device_id, "application_id":member.id,
            "role":c.target.role(), "result":"removed"
        })))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{phone_id, trial, two_phones};
    use super::*;
    use crate::{shared_pc::Decision, store::Phone};
    use link_protocol::AgentResult;

    fn apply(hub: &mut Hub, pc: &str) -> anyhow::Result<(Uuid, Uuid)> {
        assert!(hub
            .store
            .request_member(pc, "B", "B***", Phone::test(b"b"))?);
        Ok((pc.parse()?, hub.store.access_list("B")?[0].id.parse()?))
    }

    fn prepare(hub: &mut Hub, key: (Uuid, Uuid), role: Role) -> ApiResult<Uuid> {
        let input = MemberPrepare {
            role,
            reason: MemberReason::Reapply,
        };
        let response = hub.prepare_member_reset(key, "admin".into(), input)?;
        Ok(serde_json::from_value(response.0["confirmation_id"].clone()).unwrap())
    }

    #[test]
    fn cancellation_cannot_revoke_an_approval_or_remove_a_new_application() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let key = apply(&mut hub, &pc)?;
        let id = prepare(&mut hub, key, Role::Pending).unwrap();
        hub.store
            .decide("A", &key.1.to_string(), Decision::Approve)?;
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert_eq!(
            prepare(&mut hub, key, Role::Pending).unwrap_err().code,
            "registration_changed"
        );
        assert!(hub.store.can_control("B", &pc)?);
        let id = prepare(&mut hub, key, Role::Member).unwrap();
        hub.store.decide("B", &key.1.to_string(), Decision::Leave)?;
        let new = apply(&mut hub, &pc)?;
        hub.store
            .decide("A", &new.1.to_string(), Decision::Approve)?;
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(hub.execute_member_reset(new, "admin", id).is_err());
        assert_eq!(hub.store.membership_id("B", &pc)?, Some(new.1.to_string()));
        Ok(())
    }

    #[test]
    fn member_confirmation_is_scoped_and_only_notifies_both_parties_after_commit(
    ) -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let key = apply(&mut hub, &pc)?;
        let id = prepare(&mut hub, key, Role::Pending).unwrap();
        assert!(hub.execute_member_reset(key, "other", id).is_err());
        hub.shared.member_resets.get_mut(&key).unwrap().expires = Instant::now();
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(hub.shared.member_resets.is_empty());
        let id = prepare(&mut hub, key, Role::Pending).unwrap();
        assert!(hub
            .store
            .request_member(&pc, "C", "C***", Phone::test(b"c"))?);
        let [owner, applicant, peer] = ["A", "B", "C"].map(|account| {
            let (tx, rx) = watch::channel(());
            hub.updates.insert(account.into(), tx);
            rx
        });
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(!owner.has_changed()? && !applicant.has_changed()?);
        let id = prepare(&mut hub, key, Role::Pending).unwrap();
        assert!(hub.execute_member_reset(key, "admin", id).is_ok());
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(owner.has_changed()? && applicant.has_changed()? && !peer.has_changed()?);
        assert_eq!(hub.store.member("C", &pc)?, Some(false));
        assert_eq!(hub.store.member("B", &pc)?, None);
        Ok(())
    }

    #[test]
    fn pending_reset_checks_previous_grants_on_this_pc_only() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let key = apply(&mut hub, &pc)?;
        hub.store
            .decide("A", &key.1.to_string(), Decision::Approve)?;
        let id = prepare(&mut hub, key, Role::Member).unwrap();
        let request = Uuid::new_v4();
        let (cmd, _) = hub
            .store
            .accept("B", &pc, request, Action::LauncherOpen, 1)?
            .unwrap();
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert_eq!(
            prepare(&mut hub, key, Role::Member).unwrap_err().code,
            "review_commands"
        );
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.recover(3, |_| false)?;
        hub.store
            .decide("A", &key.1.to_string(), Decision::Revoke)?;
        let pending = apply(&mut hub, &pc)?;
        assert_eq!(
            prepare(&mut hub, pending, Role::Pending).unwrap_err().code,
            "review_commands"
        );
        hub.store.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 2 },
            4,
        )?;
        assert!(hub
            .store
            .claim_pc(b"other", "PC", "B", "B***", Phone::test(b"b"), true)?);
        let other = hub.store.identify(b"other")?.unwrap().0;
        let id = prepare(&mut hub, pending, Role::Pending).unwrap();
        for (account, device) in [("A", &pc), ("B", &other)] {
            hub.store
                .accept(account, device, Uuid::new_v4(), Action::LauncherOpen, 5)?
                .unwrap();
        }
        assert!(hub.execute_member_reset(pending, "admin", id).is_ok());
        assert_eq!(hub.store.prior_request("B", request)?.unwrap().id, cmd.id);
        assert!(hub.store.can_control("B", &other)?);
        Ok(())
    }

    #[test]
    fn changed_history_or_other_pc_application_requires_reconfirmation() -> anyhow::Result<()> {
        let (mut hub, pc) = trial()?;
        let key = apply(&mut hub, &pc)?;
        hub.store
            .decide("A", &key.1.to_string(), Decision::Approve)?;
        let id = prepare(&mut hub, key, Role::Member).unwrap();
        hub.store
            .accept("B", &pc, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        hub.store.recover(2, |_| false)?;
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(hub
            .store
            .claim_pc(b"work", "PC", "A", "A***", Phone::test(b"a"), true)?);
        let work = hub.store.identify(b"work")?.unwrap().0;
        let pending = apply(&mut hub, &work)?;
        let id = prepare(&mut hub, key, Role::Member).unwrap();
        hub.store
            .decide("B", &pending.1.to_string(), Decision::Withdraw)?;
        apply(&mut hub, &work)?;
        assert!(hub.execute_member_reset(key, "admin", id).is_err());
        assert!(hub.store.can_control("B", &pc)?);
        Ok(())
    }

    #[test]
    fn phone_and_member_resets_invalidate_each_other() -> anyhow::Result<()> {
        for phone_first in [true, false] {
            let (mut hub, _, _, phone) = two_phones()?;
            assert!(hub
                .store
                .claim_pc(b"work", "PC", "B", "B***", Phone::test(b"b"), true)?);
            let pc = hub.store.identify(b"work")?.unwrap().0;
            assert!(hub
                .store
                .request_member(&pc, "A", "A***", Phone::test(b"a"))?);
            let key = (pc.parse()?, hub.store.access_list("A")?[0].id.parse()?);
            let id = prepare(&mut hub, key, Role::Pending).unwrap();
            let other = phone_id(&mut hub, &phone).unwrap();
            if phone_first {
                assert!(hub.execute_phone_reset(&phone, "admin", other).is_ok());
                assert!(hub.execute_member_reset(key, "admin", id).is_err());
                assert_eq!(hub.store.member("A", &pc)?, Some(false));
            } else {
                assert!(hub.execute_member_reset(key, "admin", id).is_ok());
                assert!(hub.execute_phone_reset(&phone, "admin", other).is_err());
                assert!(hub.store.prepare_phone_reset(&phone)?.is_some());
            }
        }
        Ok(())
    }
}
