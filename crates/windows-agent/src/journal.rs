use anyhow::Result;
use link_protocol::AgentResult;
use rusqlite::{params, Connection};

pub struct Journal(Connection);

impl Journal {
    pub fn open(db: Connection) -> Result<Self> {
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS receipts (
                id TEXT PRIMARY KEY, result TEXT, acknowledged INTEGER NOT NULL DEFAULT 0
            );",
        )?;
        Ok(Self(db))
    }

    pub fn begin(&self, id: &str) -> Result<Option<AgentResult>> {
        if self
            .0
            .execute("INSERT OR IGNORE INTO receipts(id) VALUES(?1)", [id])?
            == 1
        {
            return Ok(None);
        }
        let result: Option<String> =
            self.0
                .query_row("SELECT result FROM receipts WHERE id=?1", [id], |row| {
                    row.get(0)
                })?;
        Ok(Some(match result {
            Some(result) => serde_json::from_str(&result)?,
            None => AgentResult::Interrupted,
        }))
    }

    pub fn finish(&self, id: &str, outcome: AgentResult) -> Result<()> {
        self.0.execute(
            "UPDATE receipts SET result=?1 WHERE id=?2",
            params![serde_json::to_string(&outcome)?, id],
        )?;
        Ok(())
    }

    pub fn pending(&self) -> Result<Vec<(String, AgentResult)>> {
        // Called at the start of a session. Work with no durable proof must never run again.
        self.0.execute(
            "UPDATE receipts SET result=?1 WHERE result IS NULL",
            [serde_json::to_string(&AgentResult::Interrupted)?],
        )?;
        let mut stmt = self.0.prepare(
            "SELECT id,result FROM receipts WHERE acknowledged=0 AND result IS NOT NULL ORDER BY rowid",
        )?;
        let mut pending = Vec::new();
        for row in stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
            let (id, result) = row?;
            pending.push((id, serde_json::from_str(&result)?));
        }
        Ok(pending)
    }

    pub fn acknowledge(&self, id: &str) -> Result<()> {
        self.0.execute(
            "UPDATE receipts SET acknowledged=1 WHERE id=?1 AND result IS NOT NULL",
            [id],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_keeps_evidence_and_never_repeats_an_interrupted_action() -> Result<()> {
        let first = Journal::open(Connection::open_in_memory()?)?;
        assert_eq!(first.begin("observed")?, None);
        let proof = AgentResult::SimulatedWindowVisible { observed_at_ms: 10 };
        first.finish("observed", proof)?;
        assert_eq!(first.begin("interrupted")?, None);
        let reopened = Journal::open(first.0)?;
        assert_eq!(reopened.begin("observed")?, Some(proof));
        assert_eq!(
            reopened.begin("interrupted")?,
            Some(AgentResult::Interrupted)
        );
        assert_eq!(reopened.pending()?.len(), 2);
        reopened.acknowledge("observed")?;
        assert_eq!(
            reopened.pending()?,
            vec![("interrupted".into(), AgentResult::Interrupted)]
        );
        assert_eq!(reopened.begin("observed")?, Some(proof));
        Ok(())
    }
}
