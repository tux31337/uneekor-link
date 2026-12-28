use super::*;

impl Store {
    pub(super) fn prepare_management(db: &Connection) -> Result<()> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS management_grants (
                device TEXT NOT NULL REFERENCES registrations(device_id) ON DELETE CASCADE,
                owner TEXT NOT NULL, account_tag TEXT NOT NULL, method TEXT NOT NULL,
                grant_id TEXT NOT NULL UNIQUE, approved_ms INTEGER NOT NULL,
                PRIMARY KEY(device,owner,account_tag,method)
             );
             CREATE TABLE IF NOT EXISTS launcher_accounts (
                device TEXT PRIMARY KEY REFERENCES registrations(device_id) ON DELETE CASCADE,
                account_tag TEXT NOT NULL
             );",
        )?;
        Ok(())
    }

    pub(crate) fn management_grant(
        &self,
        device: &str,
        owner: &str,
        tag: &str,
        method: &str,
    ) -> Result<Option<String>> {
        Ok(self.0.query_row(
            "SELECT grant_id FROM management_grants WHERE device=?1 AND owner=?2 AND account_tag=?3 AND method=?4",
            params![device, owner, tag, method], |row| row.get(0)
        ).optional()?)
    }

    pub(crate) fn change_management(
        &self,
        device: &str,
        owner: &str,
        tag: &str,
        method: &str,
        approve: bool,
    ) -> Result<()> {
        ensure!(self.owns(owner, device)?);
        let tx = self.0.unchecked_transaction()?;
        if !approve && method == "member_management_v1" {
            tx.execute("DELETE FROM management_grants WHERE device=? AND owner=? AND account_tag=? AND method IN ('member_download','member_install','member_exit')",
                params![device,owner,tag])?;
        }
        if approve {
            // A repeated confirmation cannot rotate the identity of an in-flight grant.
            tx.execute("INSERT INTO management_grants(device,owner,account_tag,method,grant_id,approved_ms)
                VALUES (?1,?2,?3,?4,?5,?6) ON CONFLICT(device,owner,account_tag,method) DO NOTHING",
                params![device,owner,tag,method,Uuid::new_v4().to_string(),link_protocol::now_ms()])?;
        } else {
            tx.execute(
                "DELETE FROM management_grants WHERE device=?1 AND owner=?2 AND account_tag=?3 AND method=?4",
                params![device, owner, tag, method],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(crate) fn install_intent(&self, device: &str, job: Uuid) -> Result<bool> {
        Ok(self
            .recorded_install_intent(device, job)?
            .unwrap_or_default())
    }

    // Jobs from older WPF versions may have no row. Don't label those as file-only.
    pub(crate) fn recorded_install_intent(&self, device: &str, job: Uuid) -> Result<Option<bool>> {
        Ok(self
            .0
            .query_row(
                "SELECT install_intent FROM game_downloads WHERE device=? AND job=?",
                params![device, job.to_string()],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub(crate) fn mark_install(&self, device: &str, job: Uuid) -> Result<()> {
        self.0.execute(
            "UPDATE game_downloads SET install_intent=1 WHERE device=? AND job=?",
            params![device, job.to_string()],
        )?;
        Ok(())
    }

    // Cold start may use only the last observed login, never any grant on this PC.
    pub(crate) fn remember_launcher(&self, device: &str, tag: Option<&str>) -> Result<()> {
        // An explicit sign-out invalidates cold start while retaining the
        // upgrade marker. Missing context must never re-enable legacy control.
        self.0.execute(
            "INSERT INTO launcher_accounts VALUES (?1,?2)
             ON CONFLICT(device) DO UPDATE SET account_tag=excluded.account_tag",
            params![device, tag.unwrap_or_default()],
        )?;
        Ok(())
    }

    pub(crate) fn last_launcher(&self, device: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT account_tag FROM launcher_accounts WHERE device=?1",
                [device],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub(crate) fn transfer_actor(&self, device: &str, job: Uuid) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT c.owner FROM game_downloads g JOIN controllers c ON c.id=g.controller
             WHERE g.device=?1 AND g.job=?2",
                params![device, job.to_string()],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub(crate) fn transfer_authorized(
        &self,
        device: &str,
        job: Uuid,
        grant: Option<&str>,
    ) -> Result<bool> {
        Ok(self
            .0
            .prepare(
                "SELECT 1 FROM game_downloads g JOIN controllers c ON c.id=g.controller
            WHERE g.device=?1 AND g.job=?2 AND g.management_grant IS ?3 AND g.cancel_key IS NULL
            AND g.permit_ms IS NULL AND g.denial IS NULL AND g.permission_revoked=0",
            )?
            .exists(params![device, job.to_string(), grant])?)
    }
}
