use super::*;

pub struct TrialConfirmation {
    target: store::TrialTarget,
    audit: store::ResetAudit,
    activity: shared_pc::TrialActivity,
    sessions: usize,
    pub expires: Instant,
    pub invalidated: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TrialPrepare {
    trial: String,
    reason: Reason,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TrialExecute {
    trial: String,
    confirmation_id: Uuid,
}

pub(super) async fn prepare(
    State(app): State<App>,
    Extension(actor): Extension<String>,
    input: Result<Json<TrialPrepare>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let TrialPrepare { trial, reason } = input.map_err(invalid)?.0;
    let reason = match reason {
        Reason::TestCleanup => "test_cleanup",
        Reason::Reregister => "reregister",
        Reason::OwnerChange => return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_reset")),
    };
    app.with_hub(move |hub| hub.prepare_trial_reset(trial, actor, reason))
        .await
}

pub(super) async fn execute(
    State(app): State<App>,
    Extension(actor): Extension<String>,
    input: Result<Json<TrialExecute>, JsonRejection>,
) -> ApiResult<Json<Value>> {
    let input = input.map_err(invalid)?.0;
    app.with_hub(move |hub| hub.execute_trial_reset(&input.trial, &actor, input.confirmation_id))
        .await
}

impl Hub {
    fn prepare_trial_reset(
        &mut self,
        trial: String,
        actor: String,
        reason: &'static str,
    ) -> ApiResult<Json<Value>> {
        if trial != self.store.log().alias("Trial", "shared-pc") {
            return Err(changed());
        }
        self.shared.expire();
        self.shared.trial_reset = None;
        let target = self.store.prepare_trial_reset().map_err(reset_failed)?;
        let live = read::LiveRegistrations::snapshot(self);
        if let Some(code) = target.blocked(live.activity.has_tickets()) {
            return Err(ApiError::new(StatusCode::CONFLICT, code));
        }
        let preview = read::trial_impact(self.store.log(), &trial, &target, &live);
        let audit = store::ResetAudit {
            operation_id: Uuid::new_v4(),
            actor,
            name: trial,
            reason,
        };
        let response = prepared(preview, &audit);
        self.shared.trial_reset = Some(TrialConfirmation {
            target,
            audit,
            activity: live.activity,
            sessions: self.sessions.len(),
            expires: Instant::now() + TTL,
            invalidated: false,
        });
        Ok(response)
    }

    fn execute_trial_reset(
        &mut self,
        trial: &str,
        actor: &str,
        id: Uuid,
    ) -> ApiResult<Json<Value>> {
        let c = self
            .shared
            .trial_reset
            .take_if(|c| {
                c.audit.operation_id == id && c.audit.actor == actor && c.audit.name == trial
            })
            .ok_or_else(changed)?;
        let removed = self
            .store
            .admin_trial_reset(&c.target, &c.audit, c.activity.has_tickets(), || {
                // New sessions, QR applicants and unlink confirmations invalidate even
                // same-size replacements. Counts also catch expiry and disconnection.
                !c.invalidated
                    && c.sessions == self.sessions.len()
                    && c.activity == self.shared.trial_activity()
                    && Instant::now() < c.expires
            })
            .map_err(reset_failed)?;
        if !removed {
            return Err(changed());
        }
        // The Hub belongs only to this disposable DB. Drop live state after COMMIT,
        // including tickets without a registered PC and confirmations awaiting login.
        self.shared = Default::default();
        self.sessions.clear();
        for account in &c.target.accounts {
            self.changed(&account.owner);
        }
        Ok(Json(
            json!({"operation_id":id, "trial":trial, "result":"removed"}),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{trial, two_phones};
    use super::*;
    use crate::store::Phone;
    use link_protocol::AgentResult;

    fn prepare(hub: &mut Hub) -> ApiResult<Uuid> {
        let alias = hub.store.log().alias("Trial", "shared-pc");
        let result = hub.prepare_trial_reset(alias, "admin".into(), "test_cleanup")?;
        Ok(serde_json::from_value(result.0["confirmation_id"].clone()).unwrap())
    }

    #[test]
    fn trial_requires_all_accounts_verified_and_one_current_confirmation() -> anyhow::Result<()> {
        let (mut unverified, _) = trial()?;
        assert_eq!(prepare(&mut unverified).unwrap_err().code, "otp_required");
        let (mut hub, pc, _, _) = two_phones()?;
        let alias = hub.store.log().alias("Trial", "shared-pc");
        let old = prepare(&mut hub).unwrap();
        let id = prepare(&mut hub).unwrap();
        assert!(hub.execute_trial_reset(&alias, "admin", old).is_err());
        assert!(hub.execute_trial_reset("other", "admin", id).is_err());
        assert!(hub.execute_trial_reset(&alias, "other", id).is_err());
        hub.shared.trial_reset.as_mut().unwrap().expires = Instant::now();
        assert!(hub.execute_trial_reset(&alias, "admin", id).is_err());
        let id = prepare(&mut hub).unwrap();
        hub.shared.invalidate_reset(&pc);
        assert!(hub.execute_trial_reset(&alias, "admin", id).is_err());
        let id = prepare(&mut hub).unwrap();
        assert!(hub
            .store
            .request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        assert!(hub.execute_trial_reset(&alias, "admin", id).is_err());
        assert_eq!(prepare(&mut hub).unwrap_err().code, "otp_required");
        assert_eq!(hub.store.member("B", &pc)?, Some(false));
        Ok(())
    }

    #[test]
    fn trial_retains_joined_keys_and_blocks_unresolved_commands() -> anyhow::Result<()> {
        let (mut hub, pc, _, _) = two_phones()?;
        let alias = hub.store.log().alias("Trial", "shared-pc");
        let keys = [Uuid::new_v4(), Uuid::new_v4()];
        let (cmd, _) = hub
            .store
            .accept("A", &pc, keys[0], Action::LauncherOpen, 1)?
            .unwrap();
        hub.store
            .accept("A", &pc, keys[1], Action::LauncherOpen, 1)?
            .unwrap();
        assert_eq!(prepare(&mut hub).unwrap_err().code, "review_commands");
        hub.store.grant(&pc, &cmd.id, 2)?;
        hub.store.recover(3, |_| false)?;
        assert_eq!(prepare(&mut hub).unwrap_err().code, "review_commands");
        hub.store.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            5,
        )?;
        let stale = prepare(&mut hub).unwrap();
        let (next, _) = hub
            .store
            .accept("A", &pc, Uuid::new_v4(), Action::LauncherOpen, 10)?
            .unwrap();
        hub.store.grant(&pc, &next.id, 11)?;
        hub.store.finish(
            &pc,
            &next.id,
            AgentResult::WindowVisible { observed_at_ms: 12 },
            13,
        )?;
        assert!(hub.execute_trial_reset(&alias, "admin", stale).is_err());
        let id = prepare(&mut hub).unwrap();
        assert!(hub.execute_trial_reset(&alias, "admin", id).is_ok());
        assert!(hub.execute_trial_reset(&alias, "admin", id).is_err());
        assert_eq!(prepare(&mut hub).unwrap_err().code, "empty_trial");
        assert!(hub.store.has_controller_account("A")? && hub.store.was_unlinked(b"pc")?);
        assert!(!hub.store.use_controller("A", b"a", "mobile")?);
        for key in keys {
            assert_eq!(hub.store.prior_request("A", key)?.unwrap().id, cmd.id);
        }
        Ok(())
    }
}
