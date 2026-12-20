use super::*;
use crate::admin::Log;

#[derive(PartialEq)]
pub struct PhoneRegistration {
    id: String,
    pub account: String,
    pub remaining: Vec<String>,
    pub pcs: Vec<AccountPc>,
}

pub struct PhoneTarget {
    pub registration: PhoneRegistration,
    pub history: ResetHistory,
}

impl Store {
    pub fn phone_target(db: &Connection, log: &Log, phone: &str) -> Result<Option<PhoneTarget>> {
        // Resolve the alias again inside each snapshot. A collision is never a unique target.
        let mut target = None;
        let mut phones = db.prepare("SELECT id,owner FROM controllers")?;
        let mut rows = phones.query([])?;
        while let Some(row) = rows.next()? {
            let id = row.get::<_, String>(0)?;
            if log.alias("P", &id) == phone {
                if target.is_some() {
                    return Ok(None);
                }
                target = Some((id, row.get::<_, String>(1)?));
            }
        }
        let Some((id, account)) = target else {
            return Ok(None);
        };
        let mut remaining = Self::account_phone_ids(db, &account)?;
        remaining.retain(|other| other != &id);
        let pcs = Self::account_pcs(db, &account)?;
        let history = Self::preview_account_history(db, &account, None)?;
        Ok(Some(PhoneTarget {
            registration: PhoneRegistration {
                id,
                account,
                remaining,
                pcs,
            },
            history,
        }))
    }

    pub fn prepare_phone_reset(&mut self, phone: &str) -> Result<Option<PhoneTarget>> {
        let tx = self.0.transaction()?;
        Self::phone_target(&tx, &self.2, phone)
    }

    pub fn admin_phone_reset(
        &mut self,
        expected: &PhoneTarget,
        audit: &ResetAudit,
        still_valid: impl FnOnce() -> bool,
    ) -> Result<Option<Vec<u8>>> {
        let log = self.log().clone();
        let account = log.alias("A", &expected.registration.account);
        let record = |db: &Connection, result: &str| -> Result<()> {
            ensure!(db.execute(
                "INSERT INTO admin_phone_resets(operation_id,at_ms,actor,phone,account,reason,result)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![audit.operation_id.to_string(), link_protocol::now_ms(), audit.actor,
                    audit.name, account, audit.reason, result],
            )? == 1);
            Ok(())
        };
        self.audited_reset(record, |tx| {
            let Some(current) = Self::phone_target(tx, &log, &audit.name)? else {
                return Ok(None);
            };
            let registration = &current.registration;
            if registration.remaining.is_empty()
                || registration != &expected.registration
                || !current.history.unchanged_and_idle(&expected.history)
                || !still_valid()
            {
                return Ok(None);
            }
            // OTP replacement always creates a new ID. Return the old hash only after commit.
            let hash = tx.query_row(
                "DELETE FROM controllers WHERE owner=?1 AND id=?2 RETURNING token_hash",
                params![registration.account, registration.id],
                |row| row.get(0),
            )?;
            Ok(Some(hash))
        })
    }
}
