use super::*;

impl Store {
    pub fn update_fences(&self, now: i64) -> Result<Vec<(String, Uuid, Uuid, i64)>> {
        let mut rows = Vec::new();
        if !self.0.table_exists(None, "agent_fences")? {
            return Ok(rows);
        }
        self.0
            .execute("DELETE FROM agent_fences WHERE until_ms<=?1", [now])?;
        let mut query = self
            .0
            .prepare("SELECT device,session,attempt,until_ms FROM agent_fences")?;
        let mut result = query.query([])?;
        while let Some(row) = result.next()? {
            rows.push((
                row.get(0)?,
                row.get::<_, String>(1)?.parse()?,
                row.get::<_, String>(2)?.parse()?,
                row.get(3)?,
            ));
        }
        Ok(rows)
    }

    pub fn save_fence(&self, device: &str, session: Uuid, attempt: Uuid, until: i64) -> Result<()> {
        self.0.execute_batch("CREATE TABLE IF NOT EXISTS agent_fences(
            device TEXT PRIMARY KEY, session TEXT NOT NULL, attempt TEXT NOT NULL, until_ms INTEGER NOT NULL)")?;
        self.0.execute(
            "INSERT OR REPLACE INTO agent_fences VALUES(?1,?2,?3,?4)",
            params![device, session.to_string(), attempt.to_string(), until],
        )?;
        Ok(())
    }

    pub fn clear_fence(&self, device: &str, attempt: Uuid) -> Result<()> {
        if self.0.table_exists(None, "agent_fences")? {
            self.0.execute(
                "DELETE FROM agent_fences WHERE device=?1 AND attempt=?2",
                params![device, attempt.to_string()],
            )?;
        }
        Ok(())
    }
}
