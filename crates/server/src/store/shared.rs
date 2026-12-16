use super::*;
use link_protocol::AccessRequest;

pub struct SharedPc {
    pub id: String,
    pub name: String,
    pub owner: String,
    pub hint: String,
}

impl Store {
    pub fn open_shared(db: Connection) -> Result<Self> {
        ensure!(
            db.table_exists(None, "pc_installations")?
                || (!db.table_exists(None, "devices")? && !db.table_exists(None, "controllers")?),
            "shared-pc mode requires a separate database"
        );
        let mut store = Self::initialize(db, None)?;
        store.0.execute_batch(
            "BEGIN IMMEDIATE;
             CREATE TABLE IF NOT EXISTS pc_installations (
                 token_hash BLOB PRIMARY KEY NOT NULL,
                 device_id TEXT UNIQUE REFERENCES devices(id),
                 owner_hint TEXT
             );
             CREATE TABLE IF NOT EXISTS controllers (
                 owner TEXT PRIMARY KEY, token_hash BLOB NOT NULL UNIQUE
             );
             CREATE TABLE IF NOT EXISTS members (
                 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
                 account TEXT NOT NULL REFERENCES controllers(owner),
                 hint TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
                 UNIQUE(device_id, account)
             );
             CREATE INDEX IF NOT EXISTS member_account ON members(account);
             CREATE INDEX IF NOT EXISTS requester ON request_keys(command_id,owner);
             COMMIT;",
        )?;
        store.1 = true;
        Ok(store)
    }

    pub fn shared(&self) -> bool {
        self.1
    }

    pub fn enroll(&self, hash: &[u8]) -> Result<()> {
        self.0.execute(
            "INSERT INTO pc_installations(token_hash) VALUES(?1)",
            [hash],
        )?;
        Ok(())
    }

    // Unknown credentials must not be mistaken for a valid installation waiting for its owner.
    pub fn installation(&self, hash: &[u8]) -> Result<Option<Option<SharedPc>>> {
        Ok(self
            .0
            .query_row(
                "SELECT i.device_id,r.name,d.owner,i.owner_hint FROM pc_installations i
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

    pub fn controller_hash(&self, account: &str) -> Result<Option<Vec<u8>>> {
        Ok(self
            .0
            .query_row(
                "SELECT token_hash FROM controllers WHERE owner=?1",
                [account],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn has_controller(&self, account: &str, hash: &[u8]) -> Result<bool> {
        Ok(self.controller_hash(account)?.as_deref() == Some(hash))
    }

    fn bind_controller(tx: &Connection, account: &str, hash: &[u8]) -> Result<bool> {
        tx.execute(
            "INSERT OR IGNORE INTO controllers(owner, token_hash) VALUES(?1,?2)",
            params![account, hash],
        )?;
        Ok(tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM controllers WHERE owner=?1 AND token_hash=?2)",
            params![account, hash],
            |r| r.get(0),
        )?)
    }

    pub fn claim_pc(
        &mut self,
        agent: &[u8],
        name: &str,
        account: &str,
        hint: &str,
        phone: &[u8],
    ) -> Result<bool> {
        let tx = self.0.transaction()?;
        if !Self::bind_controller(&tx, account, phone)? {
            return Ok(false);
        }
        let free: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pc_installations WHERE token_hash=?1 AND device_id IS NULL)",
            [agent],
            |r| r.get(0),
        )?;
        if !free {
            return Ok(false);
        }
        let id = Self::insert_device(&tx, account, name, agent, AgentMode::Launcher)?;
        tx.execute(
            "UPDATE pc_installations SET device_id=?1,owner_hint=?2 WHERE token_hash=?3",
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
        phone: &[u8],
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
             JOIN pc_installations i ON i.device_id=d.id JOIN registrations r ON r.device_id=d.id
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

    pub fn decide(
        &self,
        owner: &str,
        id: &str,
        decision: crate::shared_pc::Decision,
    ) -> Result<Option<String>> {
        use crate::shared_pc::Decision::*;
        let sql = match decision {
            Approve => "UPDATE members SET approved=1 WHERE id=?1 AND device_id IN (SELECT id FROM devices WHERE owner=?2) AND approved=?3",
            Reject | Revoke => "DELETE FROM members WHERE id=?1 AND device_id IN (SELECT id FROM devices WHERE owner=?2) AND approved=?3",
        };
        Ok(self
            .0
            .query_row(
                &format!("{sql} RETURNING account"),
                params![id, owner, matches!(decision, Revoke)],
                |r| r.get(0),
            )
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_pc::Decision::*;

    #[test]
    fn shared_pc_cannot_be_opened_as_legacy_or_claimed_twice() -> Result<()> {
        let legacy = Store::open_first_pc(Connection::open_in_memory()?)?;
        assert!(Store::open_shared(legacy.0).is_err());
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.installation(b"unknown")?.is_none());
        store.enroll(b"agent")?;
        assert!(store.installation(b"agent")?.unwrap().is_none());
        assert!(store.claim_pc(b"agent", "Home", "A", "A***", b"phone-a")?);
        assert!(!store.claim_pc(b"agent", "Other", "B", "B***", b"phone-b")?);
        assert!(store.controller_hash("B")?.is_none());
        let store = Store::open_shared(store.0)?;
        assert_eq!(store.installation(b"agent")?.unwrap().unwrap().owner, "A");
        assert!(Store::open_first_pc(store.0).is_err());
        Ok(())
    }

    #[test]
    fn roles_belong_to_one_pc_and_requests_cannot_be_replayed() -> Result<()> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        for (pc, account, phone) in [("Home", "A", b"phone-a"), ("Work", "B", b"phone-b")] {
            store.enroll(pc.as_bytes())?;
            assert!(store.claim_pc(pc.as_bytes(), pc, account, "masked", phone)?);
        }
        let home = store.identify(b"Home")?.unwrap().0;
        let work = store.identify(b"Work")?.unwrap().0;
        assert!(!store.request_member(&home, "B", "B***", b"wrong")?);
        assert!(!store.request_member(&home, "A", "A***", b"phone-a")?);
        assert!(store.request_member(&home, "B", "B***", b"phone-b")?);
        assert!(!store.request_member(&home, "B", "B***", b"phone-b")?);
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
        assert!(store.request_member(&home, "B", "B***", b"phone-b")?);
        assert!(store.decide("A", id, Approve)?.is_none());
        Ok(())
    }
}
