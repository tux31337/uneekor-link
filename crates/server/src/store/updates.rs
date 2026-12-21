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

#[cfg(test)]
mod tests {
    use super::*;

    fn shared_pc() -> Result<(Store, String)> {
        let mut store = Store::open_shared(Connection::open_in_memory()?)?;
        assert!(store.claim_pc(b"pc", "PC", "A", "A***", Phone::test(b"phone"), true)?);
        let device = store.identify(b"pc")?.unwrap().0;
        Ok((store, device))
    }

    #[test]
    fn interrupted_read_requires_an_agent_report_and_stays_unknown() -> Result<()> {
        for timeout in [false, true] {
            let (mut store, device) = shared_pc()?;
            let key = Uuid::new_v4();
            let (cmd, _) = store
                .accept("A", &device, key, Action::SoftwareStatus, 10)?
                .unwrap();
            assert!(store.blocks_agent_update(&device)?);
            store.grant(&device, &cmd.id, 11)?;
            store.started(&device, &cmd.id, 12)?;
            assert!(store.blocks_agent_update(&device)?);
            let now = 11 + OBSERVATION_TIMEOUT_MS;
            if timeout {
                store.recover(now, |_| true)?;
                assert!(store.blocks_agent_update(&device)?);
            }
            assert!(store
                .finish("other", &cmd.id, AgentResult::Interrupted, now + 1)
                .is_err());
            assert!(store.blocks_agent_update(&device)?);
            store.finish(&device, &cmd.id, AgentResult::Interrupted, now + 2)?;
            store.finish(&device, &cmd.id, AgentResult::Interrupted, now + 3)?;
            let store = Store::open_shared(store.0)?;
            assert!(!store.blocks_agent_update(&device)?);
            let history = Store::preview_reset_history(&store.0, &device)?;
            assert_eq!(
                (history.commands, history.request_keys, history.review.len()),
                (1, 1, 1)
            );
            let saved = &history.review[0];
            assert_eq!(saved.id, cmd.id);
            assert_eq!(saved.state, CommandState::Unknown);
            assert_eq!(saved.outcome, Some(Outcome::Interrupted));
            assert_eq!(saved.updated_at_ms, if timeout { now } else { now + 2 });
        }
        Ok(())
    }

    #[test]
    fn interrupted_launcher_action_still_blocks_replacement() -> Result<()> {
        let (mut store, device) = shared_pc()?;
        let (cmd, _) = store
            .accept("A", &device, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        store.grant(&device, &cmd.id, 2)?;
        store.finish(&device, &cmd.id, AgentResult::Interrupted, 3)?;
        assert!(store.blocks_agent_update(&device)?);
        Ok(())
    }

    #[test]
    fn failed_receipt_rolls_back_the_read_result() -> Result<()> {
        let (mut store, device) = shared_pc()?;
        let (cmd, _) = store
            .accept("A", &device, Uuid::new_v4(), Action::SoftwareStatus, 1)?
            .unwrap();
        store.grant(&device, &cmd.id, 2)?;
        store.0.execute_batch(
            "CREATE TRIGGER fail_receipt BEFORE INSERT ON interrupted_read_receipts
             BEGIN SELECT RAISE(ABORT, 'write failed'); END;",
        )?;
        assert!(store
            .finish(&device, &cmd.id, AgentResult::Interrupted, 3)
            .is_err());
        assert_eq!(
            store.command("A", &cmd.id)?.unwrap().state,
            CommandState::Delivered
        );
        assert!(store.blocks_agent_update(&device)?);
        Ok(())
    }
}
