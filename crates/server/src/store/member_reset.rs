use super::*;

pub struct MemberTarget {
    pub registration: UnlinkPreview,
    selected: usize,
    pub phones: Vec<String>,
    pub pcs: Vec<AccountPc>,
    pub history: ResetHistory,
}

impl MemberTarget {
    pub fn member(&self) -> &UnlinkMember {
        &self.registration.members[self.selected]
    }

    pub fn role(&self) -> &'static str {
        if self.member().approved {
            "member"
        } else {
            "pending"
        }
    }
}

impl Store {
    pub fn member_target(
        db: &Connection,
        device: &str,
        application: &str,
    ) -> Result<Option<MemberTarget>> {
        let Some(registration) = Self::unlink_target(db, None, device)? else {
            return Ok(None);
        };
        let Some(selected) = registration
            .members
            .iter()
            .position(|m| m.id == application && m.account != registration.owner)
        else {
            return Ok(None);
        };
        let account = &registration.members[selected].account;
        let mut pcs = Self::account_pcs(db, account)?;
        pcs.retain(|pc| pc.device_id != device);
        let phones = Self::account_phone_ids(db, account)?;
        // Even a pending applicant may have an unresolved grant from an earlier membership.
        let history = Self::preview_account_history(db, account, Some(device))?;
        Ok(Some(MemberTarget {
            registration,
            selected,
            phones,
            pcs,
            history,
        }))
    }

    pub fn prepare_member_reset(
        &mut self,
        device: &str,
        application: &str,
    ) -> Result<Option<MemberTarget>> {
        let tx = self.0.transaction()?;
        Self::member_target(&tx, device, application)
    }

    pub fn admin_member_reset(
        &mut self,
        expected: &MemberTarget,
        audit: &ResetAudit,
        still_valid: impl FnOnce() -> bool,
    ) -> Result<bool> {
        let device = &expected.registration.device_id;
        let member = expected.member();
        let account = self.log().alias("A", &member.account);
        let record = |db: &Connection, result: &str| -> Result<()> {
            ensure!(
                db.execute(
                    "INSERT INTO admin_member_resets
                 (operation_id,at_ms,actor,device_id,name,application_id,account,role,reason,result)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                    params![
                        audit.operation_id.to_string(),
                        link_protocol::now_ms(),
                        audit.actor,
                        device,
                        audit.name,
                        member.id,
                        account,
                        expected.role(),
                        audit.reason,
                        result
                    ],
                )? == 1
            );
            Ok(())
        };
        self.audited_reset(record, |tx| {
            let Some(current) = Self::member_target(tx, device, &member.id)? else {
                return Ok(None);
            };
            if current.registration != expected.registration
                || current.phones != expected.phones
                || current.pcs != expected.pcs
                || !current.history.unchanged_and_idle(&expected.history)
                || !still_valid()
            {
                return Ok(None);
            }
            ensure!(tx.execute(
                "DELETE FROM members WHERE device_id=?1 AND id=?2 AND account=?3 AND approved=?4",
                params![device, member.id, member.account, member.approved],
            )? == 1);
            Ok(Some(()))
        })
        .map(|removed| removed.is_some())
    }
}
