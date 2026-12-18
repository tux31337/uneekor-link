use super::*;
use crate::pairing::digest;
use serde_json::{json, Value};

pub(super) const LIMIT: usize = 3;

pub struct Phone<'a> {
    pub token: &'a [u8],
    pub client_id: &'a str,
    pub name: &'a str,
}

#[cfg(test)]
impl<'a> Phone<'a> {
    pub fn test(token: &'a [u8]) -> Self {
        Self {
            token,
            client_id: "mobile",
            name: "Phone",
        }
    }
}

impl Store {
    pub(super) fn prepare_controllers(tx: &Connection) -> Result<()> {
        let legacy = tx.table_exists(None, "controllers")?
            && !tx.column_exists(None, "controllers", "id")?;
        if legacy {
            tx.execute_batch(
                "ALTER TABLE controllers RENAME TO old_controllers;
                 ALTER TABLE members RENAME TO old_members;",
            )?;
        }
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS controller_accounts (
                 owner TEXT PRIMARY KEY NOT NULL, failures INTEGER NOT NULL DEFAULT 0,
                 blocked_until_ms INTEGER NOT NULL DEFAULT 0, resend_at_ms INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS controllers (
                 id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL REFERENCES controller_accounts(owner),
                 token_hash BLOB NOT NULL UNIQUE, client_hash BLOB, name TEXT NOT NULL,
                 last_used_ms INTEGER, UNIQUE(owner,client_hash)
             );
             CREATE TABLE IF NOT EXISTS members (
                 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
                 account TEXT NOT NULL REFERENCES controller_accounts(owner),
                 hint TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
                 UNIQUE(device_id, account)
             );",
        )?;
        if legacy {
            tx.execute_batch(
                "INSERT INTO controller_accounts(owner) SELECT owner FROM old_controllers;
                 INSERT INTO members(rowid,id,device_id,account,hint,approved)
                     SELECT rowid,id,device_id,account,hint,approved FROM old_members;",
            )?;
            {
                let mut rows = tx.prepare("SELECT owner FROM old_controllers")?;
                let mut insert = tx.prepare(
                    "INSERT INTO controllers(id,owner,token_hash,name)
                     SELECT ?1,owner,token_hash,'기존 휴대폰' FROM old_controllers WHERE owner=?2",
                )?;
                for owner in rows.query_map([], |r| r.get::<_, String>(0))? {
                    insert.execute(params![Uuid::new_v4().to_string(), owner?])?;
                }
            }
            tx.execute_batch("DROP TABLE old_members; DROP TABLE old_controllers;")?;
            // devices.owner had no FK. Never treat an existing owner as a first QR registration.
            ensure!(
                !tx.prepare(
                    "SELECT 1 FROM devices d LEFT JOIN controller_accounts a ON a.owner=d.owner
                     WHERE a.owner IS NULL LIMIT 1"
                )?
                .exists([])?,
                "missing controller account for PC owner"
            );
            ensure!(
                !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
                "invalid shared database"
            );
        }
        tx.execute_batch("CREATE INDEX IF NOT EXISTS member_account ON members(account);")?;
        otp::prepare(tx)?;
        Ok(())
    }

    pub fn controllers(
        &self,
        account: &str,
        current: Option<&[u8]>,
        available: bool,
    ) -> Result<Value> {
        let mut stmt = self.0.prepare(
            "SELECT id,name,last_used_ms,token_hash IS ?2 FROM controllers WHERE owner=?1 ORDER BY rowid",
        )?;
        let mut current_id = None;
        let rows = stmt.query_map(params![account, current], |r| {
            let id: String = r.get(0)?;
            if r.get::<_, bool>(3)? {
                current_id = Some(id.clone());
            }
            let name: String = r.get(1)?;
            let last_used_ms: Option<i64> = r.get(2)?;
            Ok(json!({"id":id,"name":name,"last_used_ms":last_used_ms}))
        })?;
        let phones = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({
            "controllers":phones, "current_id":current_id, "limit":LIMIT,
            "registered_before":self.has_controller_account(account)?, "otp_available":available
        }))
    }

    pub fn has_controller_account(&self, account: &str) -> Result<bool> {
        Ok(self
            .0
            .prepare("SELECT 1 FROM controller_accounts WHERE owner=?1")?
            .exists([account])?)
    }

    pub fn use_controller(&self, account: &str, token: &[u8], client_id: &str) -> Result<bool> {
        Self::touch_controller(&self.0, account, token, client_id)
    }

    pub fn registered_client(&self, account: &str, client_id: &str) -> Result<bool> {
        Ok(self
            .0
            .prepare("SELECT 1 FROM controllers WHERE owner=?1 AND client_hash=?2")?
            .exists(params![account, digest(client_id)])?)
    }

    fn touch_controller(
        db: &Connection,
        account: &str,
        token: &[u8],
        client_id: &str,
    ) -> Result<bool> {
        // Legacy grants have no Client-Id. Bind one only after proof of the original credential.
        Ok(db.execute(
            "UPDATE OR IGNORE controllers SET client_hash=?3,last_used_ms=?4
             WHERE owner=?1 AND token_hash=?2 AND (client_hash IS NULL OR client_hash=?3)",
            params![account, token, digest(client_id), link_protocol::now_ms()],
        )? == 1)
    }

    pub(super) fn bind_controller(
        tx: &Connection,
        account: &str,
        phone: Phone<'_>,
    ) -> Result<bool> {
        // An empty list after the last unlink is still an existing account. QR cannot re-enroll it.
        if tx.execute(
            "INSERT INTO controller_accounts(owner) VALUES(?1) ON CONFLICT DO NOTHING",
            [account],
        )? == 0
        {
            return Self::touch_controller(tx, account, phone.token, phone.client_id);
        }
        Ok(tx.execute(
            "INSERT INTO controllers(id,owner,token_hash,client_hash,name,last_used_ms)
             VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT DO NOTHING",
            params![
                Uuid::new_v4().to_string(),
                account,
                phone.token,
                digest(phone.client_id),
                phone.name,
                link_protocol::now_ms()
            ],
        )? == 1)
    }
}
