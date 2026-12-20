use super::*;

#[derive(PartialEq)]
pub struct TrialAccount {
    pub owner: String,
    pub phones: Vec<String>,
    pub verified: bool,
}

pub struct TrialTarget {
    pub accounts: Vec<TrialAccount>,
    pub pcs: Vec<UnlinkPreview>,
    pub history: ResetHistory,
    otp_pending: bool,
}

impl TrialTarget {
    pub fn blocked(&self, has_tickets: bool) -> Option<&'static str> {
        if self.otp_pending {
            Some("otp_pending")
        } else if !self.history.review.is_empty() {
            Some("review_commands")
        } else if self.accounts.iter().any(|a| !a.verified) {
            Some("otp_required")
        } else if self.accounts.is_empty() && self.pcs.is_empty() && !has_tickets {
            Some("empty_trial")
        } else {
            None
        }
    }

    fn phones(&self) -> usize {
        self.accounts.iter().map(|a| a.phones.len()).sum()
    }
}

impl Store {
    pub fn trial_target(db: &Connection) -> Result<TrialTarget> {
        // A retained account without current links is history, not a reset target.
        let mut owners = db.prepare(
            "SELECT owner, EXISTS(SELECT 1 FROM controller_challenges c WHERE c.owner=a.owner
                    AND c.confirmed_ms IS NOT NULL AND c.new_id IS NOT NULL)
             FROM controller_accounts a WHERE owner IN (
                SELECT owner FROM controllers UNION SELECT account FROM members
                UNION SELECT d.owner FROM devices d JOIN registrations r ON r.device_id=d.id
             ) ORDER BY rowid",
        )?;
        let mut accounts = Vec::new();
        for row in owners.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))? {
            let (owner, verified) = row?;
            accounts.push(TrialAccount {
                phones: Self::account_phone_ids(db, &owner)?,
                owner,
                verified,
            });
        }
        let mut pcs = Vec::new();
        let mut ids = db.prepare("SELECT device_id FROM registrations ORDER BY rowid")?;
        for id in ids.query_map([], |row| row.get::<_, String>(0))? {
            pcs.push(Self::unlink_target(db, None, &id?)?.context("missing installation")?);
        }
        let (commands, request_keys, otp_pending) = db.query_row(
            "SELECT (SELECT count(*) FROM commands), (SELECT count(*) FROM request_keys),
                    EXISTS(SELECT 1 FROM controller_challenges
                           WHERE confirmed_ms IS NULL AND expires_ms>?1)",
            [link_protocol::now_ms()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(TrialTarget {
            accounts,
            pcs,
            history: ResetHistory {
                commands,
                request_keys,
                review: Self::review_commands(db, "1", [])?,
            },
            otp_pending,
        })
    }

    pub fn prepare_trial_reset(&mut self) -> Result<TrialTarget> {
        let tx = self.0.transaction()?;
        Self::trial_target(&tx)
    }

    pub fn admin_trial_reset(
        &mut self,
        expected: &TrialTarget,
        audit: &ResetAudit,
        has_tickets: bool,
        still_valid: impl FnOnce() -> bool,
    ) -> Result<bool> {
        let members = expected.pcs.iter().flat_map(|pc| &pc.members);
        let approved = members.clone().filter(|m| m.approved).count();
        let pending = members.count() - approved;
        let record = |db: &Connection, result: &str| -> Result<()> {
            ensure!(
                db.execute(
                    "INSERT INTO admin_trial_resets
                 (operation_id,at_ms,actor,trial,accounts,phones,pcs,approved,pending,reason,result)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                    params![
                        audit.operation_id.to_string(),
                        link_protocol::now_ms(),
                        audit.actor,
                        audit.name,
                        expected.accounts.len(),
                        expected.phones(),
                        expected.pcs.len(),
                        approved,
                        pending,
                        audit.reason,
                        result
                    ],
                )? == 1
            );
            Ok(())
        };
        self.audited_reset(record, |tx| {
            let current = Self::trial_target(tx)?;
            if current.blocked(has_tickets).is_some()
                || current.accounts != expected.accounts
                || current.pcs != expected.pcs
                || !current.history.unchanged_and_idle(&expected.history)
                || !still_valid()
            {
                return Ok(None);
            }
            // Use the normal unlink path so a reused installation gets a new
            // registration and cannot replay an old Agent journal against it.
            for pc in &current.pcs {
                Self::remove_registration(tx, pc)?;
            }
            ensure!(!tx.prepare("SELECT 1 FROM members")?.exists([])?);
            ensure!(tx.execute("DELETE FROM controllers", [])? == current.phones());
            Ok(Some(()))
        })
        .map(|result| result.is_some())
    }
}
