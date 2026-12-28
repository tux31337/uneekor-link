//! The admin connection attaches the running shared-pc DB as "link" for this transaction only.
use super::*;
use std::collections::BTreeMap;

// Child rows first. Keep installation keys, service policy and signed Agent releases.
// Some tables exist only if a feature was enabled on this DB, possibly on a prior boot.
const TEST_DATA: &[&str] = &[
    "report_files",
    "report_jobs",
    "report_requests",
    "report_phones",
    "chat_events",
    "dev_report_relay",
    "admin_resets",
    "admin_phone_resets",
    "admin_account_resets",
    "admin_trial_resets",
    "admin_member_resets",
    "agent_fences",
    "agent_reports",
    "game_downloads",
    "interrupted_read_receipts",
    "request_keys",
    "commands",
    "denied_requests",
    "selected_devices",
    "controller_devices",
    "member_permissions",
    "members",
    "controller_challenges",
    "controllers",
    "controller_accounts",
    "management_grants",
    "launcher_accounts",
    "registrations",
    "devices",
];

#[derive(PartialEq)]
pub(crate) struct Preview {
    pub counts: BTreeMap<&'static str, usize>,
    pub blocked: Option<&'static str>,
    // A new registration can replace an old one without changing the count.
    registrations: Vec<String>,
}

impl Preview {
    pub fn read(db: &Connection) -> Result<Self> {
        let mut counts = BTreeMap::new();
        for &table in TEST_DATA {
            if db.table_exists(Some("link"), table)? {
                let n = db.query_row(&format!("SELECT count(*) FROM link.{table}"), [], |r| {
                    r.get(0)
                })?;
                counts.insert(table, n);
            }
        }
        let registrations = db
            .prepare(
                "SELECT device_id FROM link.registrations
                 UNION ALL SELECT id FROM link.controllers
                 UNION ALL SELECT id || ':' || approved FROM link.members ORDER BY 1",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let exists = |sql: &str| db.prepare(sql)?.exists([]);
        let blocked = if exists(&format!(
            "SELECT 1 FROM link.commands WHERE {}",
            Store::review_filter()
        ))? {
            Some("commands")
        } else if exists(
            "SELECT 1 FROM link.game_downloads WHERE coalesce(json_extract(snapshot,'$.phase'),'')
             NOT IN ('stopped','downloaded','completed','failed','repair_required')",
        )? {
            Some("downloads")
        } else if counts.contains_key("report_jobs")
            && exists(
                "SELECT 1 FROM link.report_jobs WHERE status IN ('queued','sending','stopping')",
            )?
        {
            Some("reports")
        } else if counts.contains_key("agent_fences")
            && db
                .prepare("SELECT 1 FROM link.agent_fences WHERE until_ms>?")?
                .exists([link_protocol::now_ms()])?
        {
            Some("update")
        } else {
            None
        };
        Ok(Self {
            counts,
            blocked,
            registrations,
        })
    }

    pub fn clear(&self, db: &Connection) -> Result<()> {
        ensure!(!db.is_autocommit() && self.blocked.is_none());
        db.execute(
            "UPDATE link.shared_installations SET device_id=NULL,owner_hint=NULL,was_unlinked=1
             WHERE device_id IS NOT NULL",
            [],
        )?;
        for &table in TEST_DATA {
            if let Some(&expected) = self.counts.get(table) {
                ensure!(
                    db.execute(&format!("DELETE FROM link.{table}"), [])? == expected,
                    "incomplete DEV reset"
                );
            }
        }
        // Keep chat sequence numbers monotonic for phones with a pre-reset cursor.
        ensure!(!db.prepare("PRAGMA link.foreign_key_check")?.exists([])?);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Result<(Store, Connection, String)> {
        let path = format!("file:{}?mode=memory&cache=shared", Uuid::new_v4());
        let mut store = Store::open_shared(Connection::open(&path)?)?;
        assert!(store.claim_pc(b"pc", "Test", "A", "A***", Phone::test(b"a"), true)?);
        let device = store.identify(b"pc")?.unwrap().0;
        let admin = Connection::open_in_memory()?;
        admin.pragma_update(None, "foreign_keys", true)?;
        admin.execute("ATTACH DATABASE ? AS link", [&path])?;
        Ok((store, admin, device))
    }

    #[test]
    fn blocks_unresolved_execution_transfers_and_update_fences() -> Result<()> {
        let (mut store, admin, device) = fixture()?;
        let (cmd, _) = store
            .accept("A", &device, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap();
        assert_eq!(Preview::read(&admin)?.blocked, Some("commands"));
        store.grant(&device, &cmd.id, 2)?;
        store.recover(3, |_| false)?;
        assert_eq!(Preview::read(&admin)?.blocked, Some("commands"));
        store.finish(
            &device,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            4,
        )?;
        store.save_fence(&device, Uuid::new_v4(), Uuid::new_v4(), i64::MAX)?;
        assert_eq!(Preview::read(&admin)?.blocked, Some("update"));
        store.0.execute("DELETE FROM agent_fences", [])?;
        store.0.execute(
            "INSERT INTO game_downloads(device,job,request_key,session,instance,seq,snapshot)
             VALUES(?,'job','key','session','instance',1,json_object('phase','installing'))",
            [&device],
        )?;
        assert_eq!(Preview::read(&admin)?.blocked, Some("downloads"));
        store.0.execute(
            "UPDATE game_downloads SET snapshot=json_object('phase','downloaded')",
            [],
        )?;
        assert_eq!(Preview::read(&admin)?.blocked, None);
        Ok(())
    }

    #[test]
    fn rollback_then_clear_user_rows_without_reusing_keys_or_enabling_relay() -> Result<()> {
        let (mut store, mut admin, device) = fixture()?;
        store.enable_admin_resets()?;
        store.enable_deployments()?;
        store.init_assistant(true, true)?;
        let policy = store.policy_history()?;
        assert!(store.request_member(&device, "B", "B***", Phone::test(b"b"))?);
        assert!(store.select_device("A", &device)?);
        let key = Uuid::new_v4();
        let (cmd, _) = store
            .accept("A", &device, key, Action::LauncherOpen, 1)?
            .unwrap();
        store.grant(&device, &cmd.id, 2)?;
        store.finish(
            &device,
            &cmd.id,
            AgentResult::WindowVisible { observed_at_ms: 3 },
            4,
        )?;
        let accounts = [[0; 32]];
        assert!(!store.dev_report_relay_approved(&accounts)?);
        store.0.execute_batch(
            "INSERT INTO dev_report_relay VALUES(1,zeroblob(32));
             INSERT INTO chat_events VALUES(NULL,'A','e','chat',NULL,'delete','{}');
             INSERT INTO report_jobs VALUES('job','A','key',x'00','done','{}',NULL);
             INSERT INTO report_files VALUES('job',1,'s','test','video',x'00','done');
             INSERT INTO agent_builds VALUES('dev','hash');
             CREATE TRIGGER fail_delete BEFORE DELETE ON devices BEGIN SELECT RAISE(ABORT,'stop'); END;"
        )?;
        {
            let tx = admin.transaction()?;
            assert!(Preview::read(&tx)?.clear(&tx).is_err());
        }
        assert_eq!(store.identify(b"pc")?.unwrap().0, device);
        assert_eq!(store.prior_request("A", key)?.unwrap().id, cmd.id);
        let before = Preview::read(&admin)?;
        assert_eq!(before.counts["report_files"], 1);
        assert_eq!(before.counts["chat_events"], 1);
        store.0.execute_batch("DROP TRIGGER fail_delete;")?;
        let pc = store.unlink_preview("A", &device)?.unwrap();
        store.decide("B", &pc.members[0].id, crate::shared_pc::Decision::Withdraw)?;
        assert!(store.request_member(&device, "B", "B***", Phone::test(b"b"))?);
        let replaced = Preview::read(&admin)?;
        assert_eq!(replaced.counts, before.counts);
        assert!(replaced != before);
        let tx = admin.transaction()?;
        Preview::read(&tx)?.clear(&tx)?;
        tx.commit()?;
        assert!(Preview::read(&admin)?.counts.values().all(|n| *n == 0));
        assert!(store.prior_request("A", key)?.is_none());
        assert!(store.recover_setup(b"pc")?);
        assert!(!store.dev_report_relay_approved(&accounts)?);
        assert_eq!(store.policy_history()?, policy);
        assert!(store
            .0
            .prepare("SELECT 1 FROM agent_builds WHERE release='dev'")?
            .exists([])?);
        Ok(())
    }
}
