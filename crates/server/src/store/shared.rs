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
    id: String,
    pub account: String,
    pub approved: bool,
}

#[derive(PartialEq)]
pub struct UnlinkPreview {
    device_id: String,
    pub name: String,
    pub members: Vec<UnlinkMember>,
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
             CREATE INDEX IF NOT EXISTS requester ON request_keys(command_id,owner);",
        )?;
        Self::prepare_controllers(&tx)?;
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
        Self::unlink_target(&self.0, owner, device)
    }

    fn unlink_target(db: &Connection, owner: &str, device: &str) -> Result<Option<UnlinkPreview>> {
        let Some(name) = db
            .query_row(
                "SELECT r.name FROM devices d JOIN registrations r ON r.device_id=d.id
             JOIN shared_installations i ON i.device_id=d.id AND i.token_hash=r.token_hash
             WHERE d.owner=?1 AND d.id=?2",
                params![owner, device],
                |r| r.get(0),
            )
            .optional()?
        else {
            return Ok(None);
        };
        // Equal counts can hide a withdrawal followed by a different application.
        let mut statement =
            db.prepare("SELECT id,account,approved FROM members WHERE device_id=?1 ORDER BY id")?;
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
        let Some(current) = Self::unlink_target(&tx, owner, device)? else {
            return Ok(UnlinkResult::Missing);
        };
        if &current != expected {
            return Ok(UnlinkResult::Changed);
        }
        Self::recover_commands(&tx, now, Some(device), |_| false)?;
        let removed = tx.execute("DELETE FROM members WHERE device_id=?1", [device])?;
        ensure!(removed == current.members.len());
        ensure!(tx.execute(
            "UPDATE shared_installations SET device_id=NULL,owner_hint=NULL,was_unlinked=1 WHERE device_id=?1",
            [device],
        )? == 1);
        ensure!(tx.execute("DELETE FROM registrations WHERE device_id=?1", [device])? == 1);
        tx.commit()?;
        Ok(UnlinkResult::Removed)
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
        let other_account = tx
            .query_row(
                sql,
                params![id, actor, matches!(decision, Revoke | Leave)],
                |r| r.get(0),
            )
            .optional()?;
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
        assert!(db.unlink_pc("A", &device, &preview, 11).is_err());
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
