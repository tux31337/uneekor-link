use super::*;
use link_protocol::AccessRequest;

pub struct SharedPc {
    pub id: String,
    pub name: String,
    pub owner: String,
    pub hint: String,
}

#[derive(PartialEq)]
pub struct UnlinkMember {
    pub id: String,
    pub account: String,
    pub approved: bool,
}

#[derive(PartialEq)]
pub struct AccountPc {
    pub device_id: String,
    pub name: String,
    pub owner: String,
    // A withdrawn and resubmitted application may have the same role.
    pub application: Option<String>,
    pub role: &'static str,
}

#[derive(PartialEq)]
pub struct UnlinkPreview {
    pub device_id: String,
    pub owner: String,
    installation: Vec<u8>,
    pub name: String,
    pub members: Vec<UnlinkMember>,
}

#[derive(Default)]
pub struct ResetHistory {
    pub commands: u64,
    pub request_keys: u64,
    pub review: Vec<Command>,
}

impl ResetHistory {
    pub(super) fn unchanged_and_idle(&self, expected: &Self) -> bool {
        self.review.is_empty()
            && expected.review.is_empty()
            && self.commands == expected.commands
            && self.request_keys == expected.request_keys
    }
}

pub struct ResetTarget {
    pub registration: UnlinkPreview,
    pub history: ResetHistory,
}

pub struct ResetAudit {
    pub operation_id: Uuid,
    pub actor: String,
    pub name: String,
    pub reason: &'static str,
}

pub enum UnlinkResult {
    Missing,
    Changed,
    Removed,
}

impl Store {
    pub fn open_shared(db: Connection) -> Result<Self> {
        ensure!(
            db.table_exists(None, "shared_installations")?
                || db.table_exists(None, "pc_installations")?
                || (!db.table_exists(None, "devices")? && !db.table_exists(None, "controllers")?),
            "shared-pc mode requires a separate database"
        );
        let mut store = Self::initialize(db, None)?;
        let tx = store
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        // Older shared servers require pc_installations on a populated database.
        // Retire that marker in the same commit as the account/phone split.
        if tx.table_exists(None, "pc_installations")? {
            ensure!(
                tx.table_exists(None, "controllers")?
                    && !tx.column_exists(None, "controllers", "id")?
                    && tx.table_exists(None, "members")?,
                "incomplete legacy shared database"
            );
            tx.execute(
                "ALTER TABLE pc_installations RENAME TO shared_installations",
                [],
            )?;
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS shared_installations (
                 token_hash BLOB PRIMARY KEY NOT NULL,
                 device_id TEXT UNIQUE REFERENCES devices(id),
                 owner_hint TEXT
             );
             CREATE TABLE IF NOT EXISTS interrupted_read_receipts (
                 command_id TEXT PRIMARY KEY NOT NULL REFERENCES commands(id) ON DELETE CASCADE,
                 recorded_ms INTEGER NOT NULL
             );",
        )?;
        Self::prepare_controllers(&tx)?;
        Self::prepare_game_downloads(&tx)?;
        Self::prepare_management(&tx)?;
        Self::prepare_permissions(&tx)?;
        // Leave, revoke and administrative resets all delete the membership in their transaction.
        tx.execute_batch(
            "CREATE TRIGGER IF NOT EXISTS clear_member_selection AFTER DELETE ON members
             BEGIN
               DELETE FROM selected_devices WHERE account=OLD.account AND device_id=OLD.device_id;
             END;",
        )?;
        // Only a first claim made with LinkSetup proves the origin of a pending key.
        // Pre-provisioned installations and old rows have no such proof.
        if !tx.column_exists(None, "shared_installations", "setup_key")? {
            tx.execute(
                "ALTER TABLE shared_installations ADD COLUMN setup_key INTEGER NOT NULL DEFAULT 0
                 CHECK(setup_key IN (0,1))",
                [],
            )?;
        }
        // Older Agents don't bind their command journal to the WebSocket handshake.
        // Keep them usable on the original registration, never across an unlink.
        if !tx.column_exists(None, "shared_installations", "was_unlinked")? {
            tx.execute(
                "ALTER TABLE shared_installations ADD COLUMN was_unlinked INTEGER NOT NULL DEFAULT 0
                 CHECK(was_unlinked IN (0,1))",
                [],
            )?;
        }
        tx.commit()?;
        store.1 = true;
        Ok(store)
    }

    pub fn shared(&self) -> bool {
        self.1
    }

    pub fn enroll(&self, hash: &[u8]) -> Result<()> {
        self.0.execute(
            "INSERT INTO shared_installations(token_hash) VALUES(?1)",
            [hash],
        )?;
        Ok(())
    }

    pub fn was_unlinked(&self, hash: &[u8]) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM shared_installations WHERE token_hash=?1 AND was_unlinked=1)",
            [hash],
            |r| r.get(0),
        )?)
    }

    pub fn recover_setup(&self, hash: &[u8]) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM shared_installations WHERE token_hash=?1
             AND setup_key=1 AND was_unlinked=1 AND device_id IS NULL)",
            [hash],
            |r| r.get(0),
        )?)
    }

    // Unknown credentials must not be mistaken for a valid installation waiting for its owner.
    pub fn installation(&self, hash: &[u8]) -> Result<Option<Option<SharedPc>>> {
        Ok(self
            .0
            .query_row(
                "SELECT i.device_id,r.name,d.owner,i.owner_hint FROM shared_installations i
             LEFT JOIN devices d ON d.id=i.device_id LEFT JOIN registrations r ON r.device_id=d.id
             WHERE i.token_hash=?1",
                [hash],
                |row| {
                    let Some(id) = row.get::<_, Option<String>>(0)? else {
                        return Ok(None);
                    };
                    Ok(Some(SharedPc {
                        id,
                        name: row.get(1)?,
                        owner: row.get(2)?,
                        hint: row.get(3)?,
                    }))
                },
            )
            .optional()?)
    }

    pub fn claim_pc(
        &mut self,
        agent: &[u8],
        name: &str,
        account: &str,
        hint: &str,
        phone: Phone<'_>,
        setup: bool,
    ) -> Result<bool> {
        let tx = self.0.transaction()?;
        // A new PC, its first controller and its owner must commit together.
        // A stale setup can neither replace nor reuse an existing installation.
        if setup
            && tx.execute(
                "INSERT INTO shared_installations(token_hash,setup_key) VALUES(?1,1) ON CONFLICT DO NOTHING",
                [agent],
            )? != 1
        {
            return Ok(false);
        }
        if !Self::bind_controller(&tx, account, phone)? {
            return Ok(false);
        }
        let free: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM shared_installations WHERE token_hash=?1 AND device_id IS NULL)",
            [agent],
            |r| r.get(0),
        )?;
        if !free {
            return Ok(false);
        }
        let id = Self::insert_device(&tx, account, name, agent, AgentMode::Launcher)?;
        tx.execute(
            "UPDATE shared_installations SET device_id=?1,owner_hint=?2 WHERE token_hash=?3",
            params![id, hint, agent],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn member(&self, account: &str, device: &str) -> Result<Option<bool>> {
        Ok(self
            .0
            .query_row(
                "SELECT approved FROM members WHERE device_id=?1 AND account=?2",
                params![device, account],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn can_control(&self, account: &str, device: &str) -> Result<bool> {
        Ok(self.owns(account, device)?
            || (self.shared() && self.member(account, device)? == Some(true)))
    }

    pub fn membership_id(&self, account: &str, device: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT id FROM members WHERE device_id=?1 AND account=?2 AND approved=1",
                params![device, account],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn request_member(
        &mut self,
        device: &str,
        account: &str,
        hint: &str,
        phone: Phone<'_>,
    ) -> Result<bool> {
        let tx = self.0.transaction()?;
        if !Self::bind_controller(&tx, account, phone)? {
            return Ok(false);
        }
        let inserted = tx.execute(
            "INSERT OR IGNORE INTO members(id,device_id,account,hint)
             SELECT ?1,d.id,?3,?4 FROM devices d JOIN registrations r ON d.id=r.device_id
             WHERE d.id=?2 AND d.owner<>?3",
            params![Uuid::new_v4().to_string(), device, account, hint],
        )?;
        if inserted == 0 {
            return Ok(false);
        }
        tx.commit()?;
        Ok(true)
    }

    pub fn access_list(&self, account: &str) -> Result<Vec<AccessRequest>> {
        let mut stmt = self.0.prepare(
            "SELECT m.id,m.device_id,r.name,m.hint,i.owner_hint,m.approved,d.owner=?1
             FROM members m JOIN devices d ON d.id=m.device_id
             JOIN shared_installations i ON i.device_id=d.id JOIN registrations r ON r.device_id=d.id
             WHERE m.account=?1 OR d.owner=?1 ORDER BY m.rowid DESC",
        )?;
        let rows = stmt.query_map([account], |r| {
            Ok(AccessRequest {
                id: r.get(0)?,
                device_id: r.get(1)?,
                name: r.get(2)?,
                applicant_hint: r.get(3)?,
                owner_hint: r.get(4)?,
                approved: r.get(5)?,
                can_manage: r.get(6)?,
                permissions: None,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn approved_members(&self, device: &str) -> Result<Vec<String>> {
        let mut stmt = self
            .0
            .prepare("SELECT account FROM members WHERE device_id=?1 AND approved=1")?;
        let rows = stmt.query_map([device], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn unlink_preview(&self, owner: &str, device: &str) -> Result<Option<UnlinkPreview>> {
        Self::unlink_target(&self.0, Some(owner), device)
    }

    pub fn preview_reset_history(db: &Connection, device: &str) -> Result<ResetHistory> {
        // Several distinct keys may have joined a single command.
        let (commands, request_keys) = db.query_row(
            "SELECT count(DISTINCT c.id), count(k.command_id) FROM commands c
             LEFT JOIN request_keys k ON k.command_id=c.id WHERE c.device_id=?1",
            [device],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let review = Self::review_commands(db, "device_id=?1", [device])?;
        Ok(ResetHistory {
            commands,
            request_keys,
            review,
        })
    }

    pub fn account_phone_ids(db: &Connection, account: &str) -> Result<Vec<String>> {
        let mut stmt = db.prepare("SELECT id FROM controllers WHERE owner=?1 ORDER BY rowid")?;
        let ids = stmt.query_map([account], |row| row.get(0))?;
        Ok(ids.collect::<rusqlite::Result<_>>()?)
    }

    pub fn account_pcs(db: &Connection, account: &str) -> Result<Vec<AccountPc>> {
        let mut stmt = db.prepare(
            "SELECT d.id,r.name,d.owner,m.id,m.approved
             FROM devices d JOIN registrations r ON r.device_id=d.id
             JOIN shared_installations i ON i.device_id=d.id AND i.token_hash=r.token_hash
             LEFT JOIN members m ON m.device_id=d.id AND m.account=?1
             WHERE d.owner=?1 OR m.account IS NOT NULL ORDER BY d.rowid",
        )?;
        let pcs = stmt.query_map([account], |row| {
            let owner: String = row.get(2)?;
            let role = if owner == account {
                "owner"
            } else if row.get::<_, bool>(4)? {
                "member"
            } else {
                "pending"
            };
            Ok(AccountPc {
                device_id: row.get(0)?,
                name: row.get(1)?,
                owner,
                application: row.get(3)?,
                role,
            })
        })?;
        Ok(pcs.collect::<rusqlite::Result<_>>()?)
    }

    pub fn preview_account_history(
        db: &Connection,
        account: &str,
        device: Option<&str>,
    ) -> Result<ResetHistory> {
        // Keys identify the account, not the phone or the membership in effect at submission.
        let (commands, request_keys) = db.query_row(
            "SELECT count(DISTINCT k.command_id), count(*) FROM request_keys k
             JOIN commands c ON c.id=k.command_id WHERE k.owner=?1 AND (?2 IS NULL OR c.device_id=?2)",
            params![account, device],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let review = Self::review_commands(
            db,
            "id IN (SELECT command_id FROM request_keys WHERE owner=?1) AND (?2 IS NULL OR device_id=?2)",
            params![account, device],
        )?;
        Ok(ResetHistory {
            commands,
            request_keys,
            review,
        })
    }

    // Account requests include former registrations. Only current owned PCs extend
    // that scope to other requesters. Group before counting so joined keys and
    // requests that match both scopes never duplicate a command or its warning.
    pub fn preview_account_reset_history(
        db: &Connection,
        account: &str,
        pcs: &[AccountPc],
    ) -> Result<(ResetHistory, ResetHistory)> {
        let owned: Vec<_> = pcs
            .iter()
            .filter(|pc| pc.role == "owner")
            .map(|pc| &pc.device_id)
            .collect();
        let mut stmt = db.prepare(&format!(
            "SELECT count(k.command_id), count(*) FILTER (WHERE k.owner=?1),
                    CASE WHEN {} THEN c.data END
             FROM commands c LEFT JOIN request_keys k ON k.command_id=c.id
             WHERE k.owner=?1 OR c.device_id IN (SELECT value FROM json_each(?2))
             GROUP BY c.rowid ORDER BY c.rowid DESC",
            Self::review_filter()
        ))?;
        let mut rows = stmt.query(params![account, serde_json::to_string(&owned)?])?;
        let mut requested = ResetHistory::default();
        let mut others = ResetHistory::default();
        while let Some(row) = rows.next()? {
            let total_keys: u64 = row.get(0)?;
            let account_keys: u64 = row.get(1)?;
            requested.request_keys += account_keys;
            others.request_keys += total_keys - account_keys;
            let history = if account_keys > 0 {
                &mut requested
            } else {
                &mut others
            };
            history.commands += 1;
            if let Some(data) = row.get::<_, Option<String>>(2)? {
                history.review.push(serde_json::from_str(&data)?);
            }
        }
        Ok((requested, others))
    }

    pub(super) fn review_filter() -> String {
        format!("({ACTIVE} OR (granted_ms IS NOT NULL AND json_extract(data,'$.state')='unknown'))")
    }

    pub fn blocks_agent_update(&self, device: &str) -> Result<bool> {
        // A reported interruption ends a read-only probe but doesn't establish its result.
        // Registration and reset previews must still show the original unknown command.
        Ok(self.0.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM commands WHERE device_id=?1 AND {}
                 AND NOT EXISTS (
                     SELECT 1 FROM interrupted_read_receipts WHERE command_id=commands.id
                     AND json_extract(data,'$.state')='unknown'
                     AND json_extract(data,'$.action')='software.status'
                     AND json_extract(data,'$.outcome')='interrupted'
                 ))",
                Self::review_filter()
            ),
            [device],
            |row| row.get(0),
        )?)
    }

    pub(super) fn review_commands(
        db: &Connection,
        scope: &'static str,
        params: impl rusqlite::Params,
    ) -> Result<Vec<Command>> {
        let mut stmt = db.prepare(&format!(
            "SELECT data FROM commands WHERE {scope} AND {} ORDER BY rowid DESC",
            Self::review_filter()
        ))?;
        let mut review = Vec::new();
        for data in stmt.query_map(params, |row| row.get::<_, String>(0))? {
            review.push(serde_json::from_str(&data?)?);
        }
        Ok(review)
    }

    pub(super) fn unlink_target(
        db: &Connection,
        owner: Option<&str>,
        device: &str,
    ) -> Result<Option<UnlinkPreview>> {
        let Some((name, owner, installation)) = db
            .query_row(
                "SELECT r.name,d.owner,i.token_hash FROM devices d JOIN registrations r ON r.device_id=d.id
             JOIN shared_installations i ON i.device_id=d.id AND i.token_hash=r.token_hash
             WHERE (?1 IS NULL OR d.owner=?1) AND d.id=?2",
                params![owner, device],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        // Equal counts can hide a withdrawal followed by a different application.
        let mut statement = db
            .prepare("SELECT id,account,approved FROM members WHERE device_id=?1 ORDER BY rowid")?;
        let members = statement
            .query_map([device], |r| {
                Ok(UnlinkMember {
                    id: r.get(0)?,
                    account: r.get(1)?,
                    approved: r.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(Some(UnlinkPreview {
            device_id: device.into(),
            owner,
            installation,
            name,
            members,
        }))
    }

    pub fn unlink_pc(
        &mut self,
        owner: &str,
        device: &str,
        expected: &UnlinkPreview,
        now: i64,
    ) -> Result<UnlinkResult> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let Some(current) = Self::unlink_target(&tx, Some(owner), device)? else {
            return Ok(UnlinkResult::Missing);
        };
        if &current != expected {
            return Ok(UnlinkResult::Changed);
        }
        // Unlink can still roll back on a deferred constraint at commit.
        let mut transitions = Vec::new();
        Self::recover_commands(
            &tx,
            now,
            Some(device),
            |_| false,
            |cmd, stage| transitions.push((cmd.clone(), stage)),
        )?;
        Self::remove_registration(&tx, &current)?;
        tx.commit()?;
        for (cmd, stage) in transitions {
            self.log().transition(&cmd, stage);
        }
        Ok(UnlinkResult::Removed)
    }

    pub(super) fn remove_registration(
        tx: &rusqlite::Transaction,
        current: &UnlinkPreview,
    ) -> Result<()> {
        let device = &current.device_id;
        let removed = tx.execute("DELETE FROM members WHERE device_id=?1", [device])?;
        ensure!(removed == current.members.len());
        ensure!(tx.execute(
            "UPDATE shared_installations SET device_id=NULL,owner_hint=NULL,was_unlinked=1 WHERE device_id=?1",
            [device],
        )? == 1);
        ensure!(tx.execute("DELETE FROM registrations WHERE device_id=?1", [device])? == 1);
        Ok(())
    }

    pub fn enable_admin_resets(&self) -> Result<()> {
        ensure!(self.shared());
        self.0.execute_batch(
            "CREATE TABLE IF NOT EXISTS admin_resets (
                operation_id TEXT PRIMARY KEY NOT NULL, at_ms INTEGER NOT NULL,
                actor TEXT NOT NULL, device_id TEXT NOT NULL, name TEXT NOT NULL,
                reason TEXT NOT NULL, result TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS admin_phone_resets (
                operation_id TEXT PRIMARY KEY NOT NULL, at_ms INTEGER NOT NULL,
                actor TEXT NOT NULL, phone TEXT NOT NULL, account TEXT NOT NULL,
                reason TEXT NOT NULL, result TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS admin_account_resets (
                operation_id TEXT PRIMARY KEY NOT NULL, at_ms INTEGER NOT NULL,
                actor TEXT NOT NULL, account TEXT NOT NULL, phones INTEGER NOT NULL,
                owned INTEGER NOT NULL, memberships INTEGER NOT NULL,
                reason TEXT NOT NULL, result TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS admin_trial_resets (
                operation_id TEXT PRIMARY KEY NOT NULL, at_ms INTEGER NOT NULL,
                actor TEXT NOT NULL, trial TEXT NOT NULL, accounts INTEGER NOT NULL,
                phones INTEGER NOT NULL, pcs INTEGER NOT NULL, approved INTEGER NOT NULL,
                pending INTEGER NOT NULL, reason TEXT NOT NULL, result TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS admin_member_resets (
                operation_id TEXT PRIMARY KEY NOT NULL, at_ms INTEGER NOT NULL,
                actor TEXT NOT NULL, device_id TEXT NOT NULL, name TEXT NOT NULL,
                application_id TEXT NOT NULL, account TEXT NOT NULL, role TEXT NOT NULL,
                reason TEXT NOT NULL, result TEXT NOT NULL
            )",
        )?;
        Ok(())
    }

    pub fn prepare_reset(&mut self, device: &str) -> Result<Option<ResetTarget>> {
        let tx = self.0.transaction()?;
        let Some(registration) = Self::unlink_target(&tx, None, device)? else {
            return Ok(None);
        };
        let history = Self::preview_reset_history(&tx, device)?;
        Ok(Some(ResetTarget {
            registration,
            history,
        }))
    }

    pub fn admin_reset(
        &mut self,
        expected: &ResetTarget,
        audit: &ResetAudit,
        still_valid: impl FnOnce() -> bool,
    ) -> Result<bool> {
        let device = &expected.registration.device_id;
        let record = |db: &Connection, result: &str| -> Result<()> {
            ensure!(db.execute(
                "INSERT INTO admin_resets(operation_id,at_ms,actor,device_id,name,reason,result)
                 VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![audit.operation_id.to_string(), link_protocol::now_ms(), audit.actor, device,
                    audit.name, audit.reason, result],
            )? == 1);
            Ok(())
        };
        self.audited_reset(record, |tx| {
            let current = Self::unlink_target(tx, None, device)?;
            let history = Self::preview_reset_history(tx, device)?;
            if current.as_ref() != Some(&expected.registration)
                || !history.unchanged_and_idle(&expected.history)
                || !still_valid()
            {
                return Ok(None);
            }
            Self::remove_registration(tx, &expected.registration)?;
            Ok(Some(()))
        })
        .map(|removed| removed.is_some())
    }

    pub(super) fn audited_reset<T>(
        &mut self,
        record: impl Fn(&Connection, &str) -> Result<()>,
        change: impl FnOnce(&rusqlite::Transaction) -> Result<Option<T>>,
    ) -> Result<Option<T>> {
        let apply = || -> Result<Option<T>> {
            let tx = self
                .0
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let removed = change(&tx)?;
            // A missing success record must roll the registration change back too.
            record(
                &tx,
                if removed.is_some() {
                    "removed"
                } else {
                    "changed"
                },
            )?;
            tx.commit()?;
            Ok(removed)
        };
        let result = apply();
        if result.is_err() {
            // A failed COMMIT already rolled back. The DB itself may still be unavailable.
            let _ = record(&self.0, "failed");
        }
        result
    }

    pub fn decide(
        &mut self,
        actor: &str,
        id: &str,
        decision: crate::shared_pc::Decision,
    ) -> Result<Option<String>> {
        use crate::shared_pc::Decision::*;
        // Return the other subscriber from the same statement, even when the row is deleted.
        let sql = match decision {
            Approve => {
                "UPDATE members SET approved=1 WHERE id=?1
                 AND device_id IN (SELECT id FROM devices WHERE owner=?2) AND approved=?3
                 RETURNING account"
            }
            Reject | Revoke => {
                "DELETE FROM members WHERE id=?1
                 AND device_id IN (SELECT id FROM devices WHERE owner=?2) AND approved=?3
                 RETURNING account"
            }
            Withdraw | Leave => {
                "DELETE FROM members WHERE id=?1 AND account=?2 AND approved=?3
                 RETURNING (SELECT owner FROM devices WHERE id=members.device_id)"
            }
        };
        let tx = self.0.transaction()?;
        if matches!(decision, Revoke | Leave) {
            if let Some((device, account)) = tx
                .query_row(
                    "SELECT device_id,account FROM members WHERE id=? AND approved=1",
                    [id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?
            {
                Self::cancel_offers(&tx, Some(&device), Some(&account))?;
            }
        }
        let other_account = tx
            .query_row(
                sql,
                params![id, actor, matches!(decision, Revoke | Leave)],
                |r| r.get(0),
            )
            .optional()?;
        if other_account.is_none() {
            return Ok(None);
        }
        if matches!(decision, Approve) {
            Self::seed_permissions(&tx, id)?;
        }
        tx.commit()?;
        Ok(other_account)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_pc::Decision::*;

    #[test]
    fn upgrade_keeps_legacy_registrations_and_never_guesses_pending_key_origin() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enroll(b"old")?;
        assert!(db.claim_pc(b"old", "PC", "A", "A***", Phone::test(b"a"), false)?);
        let device = db.identify(b"old")?.unwrap().0;
        assert!(db.request_member(&device, "B", "B***", Phone::test(b"b"))?);
        db.0.execute_batch(
            "ALTER TABLE shared_installations DROP COLUMN setup_key;
             ALTER TABLE shared_installations DROP COLUMN was_unlinked;",
        )?;
        let mut db = Store::open_shared(db.0)?;
        assert!(!db.was_unlinked(b"old")?);
        assert_eq!(db.identify(b"old")?.unwrap().0, device);
        assert_eq!(db.member("B", &device)?, Some(false));
        let preview = db.unlink_preview("A", &device)?.unwrap();
        assert!(matches!(
            db.unlink_pc("A", &device, &preview, 0)?,
            UnlinkResult::Removed
        ));
        assert!(db.was_unlinked(b"old")?);
        assert!(!db.recover_setup(b"old")?);
        assert!(db.claim_pc(b"old", "PC", "B", "B***", Phone::test(b"b"), false)?);
        assert!(db.was_unlinked(b"old")?);
        assert_ne!(db.identify(b"old")?.unwrap().0, device);
        Ok(())
    }

    #[test]
    fn selection_follows_the_account_and_ends_with_access() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for pc in [b"home", b"work"] {
            assert!(db.claim_pc(pc, "PC", "A", "A***", Phone::test(b"a"), true)?);
        }
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        assert_eq!(db.selected_device("A")?, None);
        assert!(db.select_device("A", &home)?);
        assert!(db.select_device("A", &work)?);
        assert!(!db.select_device("A", "missing")?);
        assert!(!db.select_device("B", &work)?);
        let mut db = Store::open_shared(db.0)?;
        let offline = db.snapshot("A", |_| false)?;
        assert_eq!(offline.selected_device_id.as_ref(), Some(&work));
        assert_eq!(offline.devices.len(), 2);
        for (actor, decision) in [("B", Leave), ("A", Revoke)] {
            assert!(db.request_member(&work, "B", "B***", Phone::test(b"b"))?);
            let id = db.access_list("A")?[0].id.clone();
            assert!(!db.select_device("B", &work)?);
            db.decide("A", &id, Approve)?;
            assert_eq!(db.selected_device("B")?, None);
            assert!(db.select_device("B", &work)?);
            db.decide(actor, &id, decision)?;
            assert_eq!(db.selected_device("B")?, None);
            assert_eq!(db.selected_device("A")?.as_ref(), Some(&work));
        }
        assert!(db.request_member(&work, "B", "B***", Phone::test(b"b"))?);
        db.decide("A", &db.access_list("A")?[0].id, Approve)?;
        assert_eq!(db.selected_device("B")?, None);
        assert!(db.select_device("B", &work)?);
        let preview = db.unlink_preview("A", &work)?.unwrap();
        assert!(matches!(
            db.unlink_pc("A", &work, &preview, 10)?,
            UnlinkResult::Removed
        ));
        assert_eq!(db.selected_device("A")?, None);
        assert_eq!(db.selected_device("B")?, None);
        assert_eq!(db.snapshot("A", |_| false)?.devices[0].id, home);
        assert_eq!(
            db.0.query_row("SELECT count(*) FROM selected_devices", [], |r| r
                .get::<_, i64>(0))?,
            0
        );
        Ok(())
    }

    #[test]
    fn unlink_checks_the_exact_applications_and_only_retires_one_registration() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for pc in [b"home", b"work"] {
            assert!(db.claim_pc(pc, "PC", "A", "A***", Phone::test(b"a"), true)?);
        }
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        let empty = db.unlink_preview("A", &home)?.unwrap();
        assert!(matches!(
            db.unlink_pc("A", &work, &empty, 0)?,
            UnlinkResult::Changed
        ));
        for id in [&home, &work] {
            assert!(db.request_member(id, "B", "B***", Phone::test(b"b"))?);
        }
        assert!(db.unlink_preview("B", &home)?.is_none());
        let first = db.unlink_preview("A", &home)?.unwrap();
        let request = &first.members[0].id;
        db.decide("B", request, Withdraw)?;
        assert!(db.request_member(&home, "B", "B***", Phone::test(b"b"))?);
        assert!(matches!(
            db.unlink_pc("A", &home, &first, 5)?,
            UnlinkResult::Changed
        ));
        let next = db.unlink_preview("A", &home)?.unwrap();
        db.decide("A", &next.members[0].id, Approve)?;
        assert!(matches!(
            db.unlink_pc("A", &home, &next, 6)?,
            UnlinkResult::Changed
        ));
        assert!(db.request_member(&home, "C", "C***", Phone::test(b"c"))?);
        let current = db.unlink_preview("A", &home)?.unwrap();
        assert!(matches!(
            db.unlink_pc("B", &home, &current, 7)?,
            UnlinkResult::Missing
        ));
        let key = Uuid::new_v4();
        let (command, _) = db
            .accept("A", &home, key, Action::LauncherOpen, 10)?
            .unwrap();
        db.grant(&home, &command.id, 11)?;
        assert!(db.command("A", &command.id)?.is_some());
        assert!(matches!(
            db.unlink_pc("A", &home, &current, 12)?,
            UnlinkResult::Removed
        ));
        assert!(db.identify(b"home")?.is_none());
        assert!(db.installation(b"home")?.unwrap().is_none());
        assert_eq!(
            db.prior_request("A", key)?.unwrap().state,
            CommandState::Unknown
        );
        assert!(db.command("A", &command.id)?.is_none());
        let snapshot = db.snapshot("A", |_| false)?;
        assert!(snapshot.recent_commands.is_empty());
        assert!(db.command_history("A", None, 20, 7)?.commands.is_empty());
        assert_eq!(snapshot.devices.len(), 1);
        assert_eq!(snapshot.devices[0].id, work);
        assert_eq!(db.member("B", &work)?, Some(false));
        for (who, token) in [("A", b"a"), ("B", b"b"), ("C", b"c")] {
            assert!(!db.can_control(who, &home)?);
            assert_eq!(db.member(who, &home)?, None);
            assert!(db.use_controller(who, token, "mobile")?);
        }
        let mut db = Store::open_shared(db.0)?;
        assert!(db.installation(b"home")?.unwrap().is_none());
        assert!(db.recover_setup(b"home")?);
        assert!(db.claim_pc(b"home", "PC", "B", "B***", Phone::test(b"b"), false)?);
        assert!(!db.recover_setup(b"home")?);
        let fresh = db.identify(b"home")?.unwrap().0;
        assert_ne!(fresh, home);
        assert!(db.can_control("B", &fresh)?);
        assert!(!db.can_control("A", &fresh)?);
        assert!(db.command("A", &command.id)?.is_none());
        Ok(())
    }

    #[test]
    fn success_audit_failure_rolls_back_the_entire_reset() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enable_admin_resets()?;
        assert!(db.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"a"), true)?);
        let pc = db.identify(b"pc")?.unwrap().0;
        assert!(db.request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        let target = db.prepare_reset(&pc)?.unwrap();
        let audit = ResetAudit {
            operation_id: Uuid::new_v4(),
            actor: "admin".into(),
            name: "alias".into(),
            reason: "test_cleanup",
        };
        db.0.execute_batch(
            "CREATE TRIGGER no_success BEFORE INSERT ON admin_resets WHEN NEW.result='removed'
             BEGIN SELECT RAISE(FAIL, 'audit unavailable'); END;",
        )?;
        assert!(db.admin_reset(&target, &audit, || true).is_err());
        assert!(db.unlink_preview("A", &pc)?.unwrap() == target.registration);
        assert!(!db.was_unlinked(b"pc")?);
        let outcome: String =
            db.0.query_row("SELECT result FROM admin_resets", [], |row| row.get(0))?;
        assert_eq!(outcome, "failed");
        Ok(())
    }

    #[test]
    fn account_history_separates_requesters_even_on_the_same_pc() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(db.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"a"), true)?);
        let pc = db.identify(b"pc")?.unwrap().0;
        assert!(db.request_member(&pc, "B", "B***", Phone::test(b"b"))?);
        let request = db.access_list("B")?.remove(0);
        db.decide("A", &request.id, Approve)?;
        let mut submit = |account| db.accept(account, &pc, Uuid::new_v4(), Action::LauncherOpen, 0);
        let (cmd, _) = submit("B")?.unwrap();
        assert!(!submit("B")?.unwrap().1);
        db.grant(&pc, &cmd.id, 1)?;
        db.recover(2, |_| false)?;
        let (next, _) = db
            .accept("A", &pc, Uuid::new_v4(), Action::LauncherOpen, 3)?
            .unwrap();
        let member = Store::preview_account_history(&db.0, "B", None)?;
        for (account, id) in [("B", &cmd.id), ("A", &next.id)] {
            let page = db.command_history(account, None, 1, 7)?;
            assert_eq!(&page.commands[0].id, id);
            assert!(page.next_cursor.is_none());
        }
        assert_eq!((member.commands, member.request_keys), (1, 2));
        assert_eq!(member.review.len(), 1);
        assert_eq!(member.review[0].id, cmd.id);
        assert_eq!(member.review[0].state, CommandState::Unknown);
        let owner = Store::preview_account_history(&db.0, "A", None)?;
        assert_eq!((owner.commands, owner.request_keys), (1, 1));
        assert_eq!(owner.review.len(), 1);
        assert_eq!(owner.review[0].id, next.id);
        db.finish(
            &pc,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 2 },
            4,
        )?;
        assert!(Store::preview_account_history(&db.0, "B", None)?
            .review
            .is_empty());
        Ok(())
    }

    #[test]
    fn account_reset_counts_owned_and_requested_commands_once() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for token in [b"home", b"work"] {
            assert!(db.claim_pc(token, "PC", "A", "A***", Phone::test(b"a"), true)?);
        }
        assert!(db.claim_pc(b"other", "PC", "B", "B***", Phone::test(b"b"), true)?);
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        let other = db.identify(b"other")?.unwrap().0;
        assert!(db.request_member(&home, "B", "B***", Phone::test(b"b"))?);
        let application = db.access_list("B")?.remove(0).id;
        db.decide("A", &application, Approve)?;
        let submit = |db: &mut Store, account: &str, pc: &str, at| {
            db.accept(account, pc, Uuid::new_v4(), Action::LauncherOpen, at)
                .map(|result| result.unwrap().0)
        };
        let member = submit(&mut db, "B", &home, 0)?;
        assert_eq!(submit(&mut db, "B", &home, 1)?.id, member.id);
        db.grant(&home, &member.id, 2)?;
        db.recover(3, |_| false)?;
        db.decide("A", &application, Revoke)?;
        let owner = submit(&mut db, "A", &home, 4)?;
        assert_eq!(submit(&mut db, "A", &home, 5)?.id, owner.id);
        let another = submit(&mut db, "A", &work, 6)?;
        let unrelated = submit(&mut db, "B", &other, 7)?;

        let history = |db: &Store, account: &str| {
            let pcs = Store::account_pcs(&db.0, account)?;
            Store::preview_account_reset_history(&db.0, account, &pcs)
        };
        let (mine, others) = history(&db, "A")?;
        assert_eq!((mine.commands, mine.request_keys), (2, 3));
        assert_eq!(mine.review.len(), 2);
        assert_eq!(mine.review[0].id, another.id);
        assert_eq!(mine.review[1].id, owner.id);
        assert_eq!((others.commands, others.request_keys), (1, 2));
        assert_eq!(others.review.len(), 1);
        assert_eq!(others.review[0].id, member.id);
        assert_eq!(others.review[0].state, CommandState::Unknown);
        let (mine, others) = history(&db, "B")?;
        assert_eq!((mine.commands, mine.request_keys), (2, 3));
        assert_eq!(mine.review[0].id, unrelated.id);
        assert_eq!(mine.review[1].id, member.id);
        assert_eq!((others.commands, others.request_keys), (0, 0));

        let current = db.unlink_preview("A", &home)?.unwrap();
        assert!(matches!(
            db.unlink_pc("A", &home, &current, 8)?,
            UnlinkResult::Removed
        ));
        let (mine, others) = history(&db, "A")?;
        assert_eq!((mine.commands, mine.request_keys), (2, 3));
        assert_eq!(mine.review.len(), 1);
        assert_eq!(mine.review[0].id, another.id);
        assert_eq!((others.commands, others.request_keys), (0, 0));
        assert!(others.review.is_empty());
        assert_eq!(history(&db, "B")?.0.review[1].id, member.id);
        Ok(())
    }

    #[test]
    fn member_history_is_scoped_to_the_account_and_registration() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(db.claim_pc(b"shared", "PC", "A", "A***", Phone::test(b"a"), true)?);
        assert!(db.claim_pc(b"own", "PC", "B", "B***", Phone::test(b"b"), true)?);
        let shared = db.identify(b"shared")?.unwrap().0;
        let own = db.identify(b"own")?.unwrap().0;
        assert!(db.request_member(&shared, "B", "B***", Phone::test(b"b"))?);
        let application = db.access_list("B")?.remove(0).id;
        db.decide("A", &application, Approve)?;
        let submit = |db: &mut Store, account: &str, pc: &str| {
            db.accept(account, pc, Uuid::new_v4(), Action::LauncherOpen, 0)
        };
        let (cmd, _) = submit(&mut db, "B", &shared)?.unwrap();
        assert!(!submit(&mut db, "B", &shared)?.unwrap().1);
        db.grant(&shared, &cmd.id, 1)?;
        db.recover(2, |_| false)?;
        submit(&mut db, "A", &shared)?.unwrap();
        submit(&mut db, "B", &own)?.unwrap();

        let history = Store::preview_account_history(&db.0, "B", Some(&shared))?;
        assert_eq!((history.commands, history.request_keys), (1, 2));
        assert_eq!(history.review.len(), 1);
        assert_eq!(history.review[0].id, cmd.id);
        assert_eq!(history.review[0].state, CommandState::Unknown);
        db.finish(
            &shared,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 2 },
            3,
        )?;
        assert!(Store::preview_account_history(&db.0, "B", Some(&shared))?
            .review
            .is_empty());
        assert_eq!(
            Store::preview_account_history(&db.0, "B", None)?
                .review
                .len(),
            1
        );
        Ok(())
    }

    #[test]
    fn reset_history_counts_joined_keys_and_tracks_unresolved_grants() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for pc in [b"home", b"work"] {
            assert!(db.claim_pc(pc, "PC", "A", "A***", Phone::test(b"a"), true)?);
        }
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        let key = Uuid::new_v4();
        let (cmd, _) = db
            .accept("A", &home, key, Action::LauncherOpen, 0)?
            .unwrap();
        let (_, fresh) = db
            .accept("A", &home, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        assert!(!fresh);
        let (other, _) = db
            .accept("A", &work, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        let history = Store::preview_reset_history(&db.0, &home)?;
        assert_eq!((history.commands, history.request_keys), (1, 2));
        assert_eq!(history.review.len(), 1);
        assert_eq!(history.review[0].id, cmd.id);
        assert_eq!(history.review[0].state, CommandState::Accepted);
        db.grant(&home, &cmd.id, 2)?;
        db.started(&home, &cmd.id, 3)?;
        let running = Store::preview_reset_history(&db.0, &home)?;
        assert_eq!(running.review[0].state, CommandState::Running);
        db.recover(4, |id| id == work)?;
        let (next, _) = db
            .accept("A", &home, Uuid::new_v4(), Action::LauncherOpen, 5)?
            .unwrap();
        db.grant(&home, &next.id, 6)?;
        let history = Store::preview_reset_history(&db.0, &home)?;
        assert_eq!((history.commands, history.request_keys), (2, 3));
        assert_eq!(history.review.len(), 2);
        assert_eq!(history.review[0].state, CommandState::Delivered);
        assert_eq!(history.review[1].state, CommandState::Unknown);
        assert_eq!(history.review[1].id, cmd.id);
        db.finish(
            &home,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            7,
        )?;
        let recovered = Store::preview_reset_history(&db.0, &home)?;
        assert_eq!((recovered.commands, recovered.request_keys), (2, 3));
        assert_eq!(recovered.review.len(), 1);
        assert_eq!(recovered.review[0].id, next.id);
        assert_eq!(
            db.prior_request("A", key)?.unwrap().state,
            CommandState::Succeeded
        );
        assert_eq!(
            Store::preview_reset_history(&db.0, &work)?.review[0].id,
            other.id
        );
        Ok(())
    }

    #[test]
    fn unlink_commit_failure_preserves_registration_and_pending_command() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(db.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"a"), true)?);
        let device = db.identify(b"pc")?.unwrap().0;
        assert!(db.request_member(&device, "B", "B***", Phone::test(b"b"))?);
        let preview = db.unlink_preview("A", &device)?.unwrap();
        let (cmd, _) = db
            .accept("A", &device, Uuid::new_v4(), Action::LauncherOpen, 10)?
            .unwrap();
        db.0.execute_batch(
            "CREATE TABLE held (pc TEXT REFERENCES registrations(device_id) DEFERRABLE INITIALLY DEFERRED);
             INSERT INTO held SELECT device_id FROM registrations;",
        )?;
        assert!(db.select_device("A", &device)?);
        assert!(db.unlink_pc("A", &device, &preview, 11).is_err());
        assert_eq!(db.selected_device("A")?.as_ref(), Some(&device));
        assert_eq!(db.installation(b"pc")?.unwrap().unwrap().id, device);
        assert_eq!(db.member("B", &device)?, Some(false));
        assert_eq!(
            db.command("A", &cmd.id)?.unwrap().state,
            CommandState::Accepted
        );
        db.0.execute("DELETE FROM held", [])?;
        assert!(matches!(
            db.unlink_pc("A", &device, &preview, 12)?,
            UnlinkResult::Removed
        ));
        assert_eq!(
            db.device_command(&device, &cmd.id)?.unwrap().outcome,
            Some(Outcome::DisconnectedBeforeStart)
        );
        assert!(db.grant(&device, &cmd.id, 13)?.is_none());
        Ok(())
    }

    #[test]
    fn shared_pc_cannot_be_opened_as_legacy_or_claimed_twice() -> Result<()> {
        let legacy = Store::open_first_pc(Connection::open_in_memory()?)?;
        assert!(Store::open_shared(legacy.0).is_err());
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.installation(b"unknown")?.is_none());
        store.enroll(b"agent")?;
        assert!(store.installation(b"agent")?.unwrap().is_none());
        assert!(store.claim_pc(
            b"agent",
            "Home",
            "A",
            "A***",
            Phone::test(b"phone-a"),
            false
        )?);
        assert!(!store.claim_pc(
            b"agent",
            "Other",
            "B",
            "B***",
            Phone::test(b"phone-b"),
            false
        )?);
        assert!(!store.has_controller_account("B")?);
        let store = Store::open_shared(store.0)?;
        assert_eq!(store.installation(b"agent")?.unwrap().unwrap().owner, "A");
        assert!(Store::open_first_pc(store.0).is_err());
        Ok(())
    }

    #[test]
    fn pending_installation_is_atomic_and_cannot_replace_an_owner() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(!store.claim_pc(
            b"fresh",
            "Home",
            "A",
            "A***",
            Phone::test(b"phone-a"),
            false
        )?);
        assert!(!store.has_controller_account("A")?);
        assert!(store.claim_pc(b"fresh", "Home", "A", "A***", Phone::test(b"phone-a"), true)?);
        assert!(!store.claim_pc(
            b"fresh",
            "Other",
            "B",
            "B***",
            Phone::test(b"phone-b"),
            true
        )?);
        assert!(!store.has_controller_account("B")?);
        assert!(!store.claim_pc(b"second", "Other", "A", "A***", Phone::test(b"wrong"), true)?);
        assert!(store.installation(b"second")?.is_none());
        assert_eq!(store.installation(b"fresh")?.unwrap().unwrap().owner, "A");
        Ok(())
    }

    #[test]
    fn roles_belong_to_one_pc_and_requests_cannot_be_replayed() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        for (pc, account, phone) in [("Home", "A", b"phone-a"), ("Work", "B", b"phone-b")] {
            store.enroll(pc.as_bytes())?;
            assert!(store.claim_pc(
                pc.as_bytes(),
                pc,
                account,
                "masked",
                Phone::test(phone),
                false
            )?);
        }
        let home = store.identify(b"Home")?.unwrap().0;
        let work = store.identify(b"Work")?.unwrap().0;
        assert!(!store.request_member(&home, "B", "B***", Phone::test(b"wrong"))?);
        assert!(!store.request_member(&home, "A", "A***", Phone::test(b"phone-a"))?);
        assert!(store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        assert!(!store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        let id = &store.access_list("A")?[0].id;
        assert!(!store.can_control("B", &home)?);
        assert!(store.decide("B", id, Approve)?.is_none());
        assert!(store.decide("A", id, Revoke)?.is_none());
        assert!(store.decide("A", id, Approve)?.is_some());
        assert!(store.decide("A", id, Reject)?.is_none());
        assert!(store.can_control("B", &home)?);
        assert!(!store.can_control("A", &work)?);
        assert_eq!(store.snapshot("B", |_| true)?.devices.len(), 2);
        assert!(store.decide("A", id, Revoke)?.is_some());
        assert!(!store.can_control("B", &home)?);
        assert!(store.can_control("B", &work)?);
        assert_eq!(store.snapshot("B", |_| true)?.devices.len(), 1);
        assert!(store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        assert!(store.decide("A", id, Approve)?.is_none());
        Ok(())
    }

    #[test]
    fn withdraw_and_approval_are_mutually_exclusive() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.claim_pc(b"home", "Home", "A", "A***", Phone::test(b"phone-a"), true)?);
        let home = store.identify(b"home")?.unwrap().0;
        assert!(store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        let first = &store.access_list("B")?[0].id;
        assert!(store.decide("A", first, Withdraw)?.is_none());
        assert!(store.decide("C", first, Withdraw)?.is_none());
        assert!(store.decide("B", first, Leave)?.is_none());
        assert_eq!(store.decide("B", first, Withdraw)?.as_deref(), Some("A"));
        assert!(store.decide("A", first, Approve)?.is_none());
        assert!(store.decide("B", first, Withdraw)?.is_none());
        assert!(store.access_list("A")?.is_empty());
        assert!(store.access_list("B")?.is_empty());
        assert!(store.use_controller("B", b"phone-b", "mobile")?);

        assert!(store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        let second = &store.access_list("B")?[0].id;
        assert_ne!(first, second);
        assert!(store.decide("B", first, Withdraw)?.is_none());
        assert_eq!(store.decide("A", second, Approve)?.as_deref(), Some("B"));
        assert!(store.decide("B", second, Withdraw)?.is_none());
        assert!(store.can_control("B", &home)?);
        Ok(())
    }

    #[test]
    fn leave_removes_only_the_applicants_current_grant_on_one_pc() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        for agent in [b"home", b"work"] {
            assert!(store.claim_pc(agent, "PC", "A", "A***", Phone::test(b"phone-a"), true)?);
            let device = store.identify(agent)?.unwrap().0;
            assert!(store.request_member(&device, "B", "B***", Phone::test(b"phone-b"))?);
            let id = &store.access_list("B")?[0].id;
            assert!(store.decide("A", id, Approve)?.is_some());
        }
        let home = store.identify(b"home")?.unwrap().0;
        let work = store.identify(b"work")?.unwrap().0;
        let old = store.membership_id("B", &home)?.unwrap();
        let kept = store.membership_id("B", &work)?.unwrap();
        assert!(store.request_member(&home, "C", "C***", Phone::test(b"phone-c"))?);
        let other = &store.access_list("C")?[0].id;
        assert!(store.decide("A", other, Approve)?.is_some());
        assert!(store.decide("A", &old, Leave)?.is_none());
        assert!(store.decide("C", &old, Leave)?.is_none());
        assert_eq!(store.decide("B", &old, Leave)?.as_deref(), Some("A"));
        assert!(store.decide("B", &old, Leave)?.is_none());
        assert!(!store.can_control("B", &home)?);
        assert!(store.can_control("A", &home)?);
        assert!(store.can_control("C", &home)?);
        assert_eq!(store.membership_id("B", &work)?, Some(kept));
        assert!(store.use_controller("B", b"phone-b", "mobile")?);

        assert!(store.request_member(&home, "B", "B***", Phone::test(b"phone-b"))?);
        let fresh = &store.access_list("B")?[0].id;
        assert!(store.decide("A", fresh, Approve)?.is_some());
        assert!(store.decide("B", &old, Leave)?.is_none());
        assert_eq!(store.membership_id("B", &home)?.as_ref(), Some(fresh));
        Ok(())
    }

    #[test]
    fn failed_commit_keeps_the_request_and_returns_no_notification_target() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"phone-a"), true)?);
        let device = store.identify(b"pc")?.unwrap().0;
        assert!(store.request_member(&device, "B", "B***", Phone::test(b"phone-b"))?);
        let id = &store.access_list("B")?[0].id;
        // Force a failure after DELETE RETURNING has already produced a row.
        store.0.execute_batch(
            "CREATE TABLE held (member TEXT REFERENCES members(id) DEFERRABLE INITIALLY DEFERRED);
             INSERT INTO held SELECT id FROM members;",
        )?;
        assert!(store.decide("B", id, Withdraw).is_err());
        assert_eq!(&store.access_list("A")?[0].id, id);
        assert_eq!(store.member("B", &device)?, Some(false));
        Ok(())
    }
}
