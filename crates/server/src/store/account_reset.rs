use super::*;
use crate::admin::Log;

pub struct AccountTarget {
    pub owner: String,
    pub phones: Vec<String>,
    pub owned: Vec<UnlinkPreview>,
    pub memberships: Vec<AccountPc>,
    pub requested: ResetHistory,
    pub others: ResetHistory,
    pub otp_pending: bool,
    pub otp_verified: bool,
    pub can_restart_test: bool,
}

impl AccountTarget {
    pub fn blocked(&self) -> Option<&'static str> {
        self.reset_blocker(false)
    }

    pub fn reset_blocker(&self, restart_test: bool) -> Option<&'static str> {
        if self.phones.is_empty() && self.owned.is_empty() && self.memberships.is_empty() {
            Some("empty_account")
        } else if self.otp_pending {
            Some("otp_pending")
        } else if restart_test && !self.can_restart_test {
            Some("protected_account")
        } else if !restart_test && !self.otp_verified {
            Some("otp_required")
        } else if !self.requested.review.is_empty() || !self.others.review.is_empty() {
            Some("review_commands")
        } else {
            None
        }
    }
}

impl Store {
    pub fn test_history(&self, actor: &str) -> Result<Vec<serde_json::Value>> {
        let mut query = self.0.prepare(
            "SELECT * FROM (
              SELECT operation_id,at_ms,result,'pc' AS kind FROM admin_resets WHERE actor=?1
              UNION ALL SELECT operation_id,at_ms,result,'member' FROM admin_member_resets WHERE actor=?1
              UNION ALL SELECT operation_id,at_ms,result,'phone' FROM admin_phone_resets WHERE actor=?1
              UNION ALL SELECT operation_id,at_ms,result,'account' FROM admin_account_resets WHERE actor=?1
            ) ORDER BY at_ms DESC LIMIT 10"
        )?;
        let rows = query.query_map([actor], |r| {
            Ok(serde_json::json!({
                "operation_id": r.get::<_,String>(0)?, "at_ms": r.get::<_,i64>(1)?,
                "result": r.get::<_,String>(2)?, "kind": r.get::<_,String>(3)?
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn account_target(
        db: &Connection,
        log: &Log,
        alias: &str,
    ) -> Result<Option<AccountTarget>> {
        // An account can outlive its last phone. Reject ambiguous short aliases.
        let mut target = None;
        let mut owners = db.prepare("SELECT owner FROM controller_accounts")?;
        for owner in owners.query_map([], |row| row.get::<_, String>(0))? {
            let owner = owner?;
            if log.alias("A", &owner) == alias && target.replace(owner).is_some() {
                return Ok(None);
            }
        }
        let Some(owner) = target else { return Ok(None) };
        let phones = Self::account_phone_ids(db, &owner)?;
        let mut memberships = Self::account_pcs(db, &owner)?;
        let (requested, others) = Self::preview_account_reset_history(db, &owner, &memberships)?;
        let mut owned = Vec::new();
        for pc in memberships.iter().filter(|pc| pc.role == "owner") {
            owned.push(
                Self::unlink_target(db, Some(&owner), &pc.device_id)?
                    .context("missing owned registration")?,
            );
        }
        memberships.retain(|pc| pc.role != "owner");
        // Only a completed mock registration proves this fixture can receive codes.
        // Include delivery in flight even before the provider acknowledges it.
        let (otp_pending, otp_verified) = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM controller_challenges WHERE owner=?1
                            AND confirmed_ms IS NULL AND expires_ms>?2),
                    EXISTS(SELECT 1 FROM controller_challenges WHERE owner=?1
                            AND confirmed_ms IS NOT NULL AND new_id IS NOT NULL)",
            params![owner, link_protocol::now_ms()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        // Only QR-only accounts can return to first registration in development.
        // Never erase an OTP receipt, a lockout or the last-phone protection after OTP.
        let can_restart_test = !phones.is_empty()
            && db.query_row(
                "SELECT failures=0 AND blocked_until_ms=0 AND resend_at_ms=0
                AND NOT EXISTS(SELECT 1 FROM controller_challenges WHERE owner=?1)
             FROM controller_accounts WHERE owner=?1",
                [&owner],
                |r| r.get(0),
            )?;
        Ok(Some(AccountTarget {
            owner,
            phones,
            owned,
            memberships,
            requested,
            others,
            otp_pending,
            otp_verified,
            can_restart_test,
        }))
    }

    pub fn prepare_account_reset(&mut self, alias: &str) -> Result<Option<AccountTarget>> {
        let tx = self.0.transaction()?;
        Self::account_target(&tx, &self.2, alias)
    }

    pub fn admin_account_reset(
        &mut self,
        expected: &AccountTarget,
        audit: &ResetAudit,
        restart_test: bool,
        still_valid: impl FnOnce() -> bool,
    ) -> Result<bool> {
        let log = self.log().clone();
        let record = |db: &Connection, result: &str| -> Result<()> {
            ensure!(
                db.execute(
                    "INSERT INTO admin_account_resets
                 (operation_id,at_ms,actor,account,phones,owned,memberships,reason,result)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
                    params![
                        audit.operation_id.to_string(),
                        link_protocol::now_ms(),
                        audit.actor,
                        audit.name,
                        expected.phones.len(),
                        expected.owned.len(),
                        expected.memberships.len(),
                        audit.reason,
                        result
                    ],
                )? == 1
            );
            Ok(())
        };
        self.audited_reset(record, |tx| {
            let Some(current) = Self::account_target(tx, &log, &audit.name)? else {
                return Ok(None);
            };
            if current.reset_blocker(restart_test).is_some()
                || current.owner != expected.owner
                || current.phones != expected.phones
                || current.owned != expected.owned
                || current.memberships != expected.memberships
                || !current.requested.unchanged_and_idle(&expected.requested)
                || !current.others.unchanged_and_idle(&expected.others)
                || !still_valid()
            {
                return Ok(None);
            }
            for pc in &current.owned {
                Self::remove_registration(tx, pc)?;
            }
            for pc in &current.memberships {
                ensure!(
                    tx.execute(
                        "DELETE FROM members WHERE account=?1 AND device_id=?2 AND id=?3",
                        params![current.owner, pc.device_id, pc.application],
                    )? == 1
                );
            }
            ensure!(
                tx.execute("DELETE FROM controllers WHERE owner=?1", [&current.owner])?
                    == current.phones.len()
            );
            if restart_test {
                // Remove the QR marker only after every grant has been retired.
                ensure!(tx.execute(
                    "DELETE FROM controller_accounts WHERE owner=?1 AND NOT EXISTS(
                       SELECT 1 FROM devices d JOIN registrations r ON r.device_id=d.id WHERE d.owner=?1
                     )", [&current.owner],
                )? == 1);
            }
            Ok(Some(()))
        })
        .map(|result| result.is_some())
    }
}
