use anyhow::{ensure, Context, Result};
use link_protocol::{
    Action, AgentMode, AgentResult, Command, CommandState, Device, Outcome, Snapshot, DEV_DEVICE,
    OBSERVATION_TIMEOUT_MS, START_TTL_MS,
};
use rusqlite::{params, Connection, OptionalExtension};
use uuid::Uuid;
mod account_reset;
pub(crate) mod chats;
mod controllers;
pub(crate) mod deployments;
pub(crate) mod dev_reset;
pub(crate) mod game_download;
mod management;
mod member_reset;
pub mod otp;
mod permissions;
mod phone_reset;
pub(crate) mod reports;
mod shared;
mod trial_reset;
mod updates;
pub use account_reset::AccountTarget;
pub use controllers::Phone;
pub use member_reset::MemberTarget;
pub use phone_reset::PhoneTarget;
pub use shared::{
    AccountPc, ResetAudit, ResetHistory, ResetTarget, SharedPc, UnlinkMember, UnlinkPreview,
    UnlinkResult,
};
pub use trial_reset::TrialTarget;

pub const DEV_OWNER: &str = "local-dev";
const ACTIVE: &str = "json_extract(data, '$.state') IN ('accepted','delivered','running')";

pub struct Store(Connection, bool, crate::admin::Log);

#[derive(serde::Serialize)]
pub struct CommandPage {
    pub commands: Vec<Command>,
    pub next_cursor: Option<String>,
}

fn device_mode(is_launcher: bool) -> AgentMode {
    if is_launcher {
        AgentMode::Launcher
    } else {
        AgentMode::Simulator
    }
}

impl Store {
    pub fn init_assistant(&self, chat_sync: bool, report_jobs: bool) -> Result<()> {
        if chat_sync {
            chats::init(&self.0)?;
        }
        if report_jobs {
            reports::init(&self.0)?;
        }
        Ok(())
    }

    pub fn set_log(&mut self, log: crate::admin::Log) {
        self.2 = log;
    }

    pub fn log(&self) -> &crate::admin::Log {
        &self.2
    }

    pub fn diagnostic_target(
        &self,
        account: &str,
        token: &[u8],
        client: &str,
        device: &str,
    ) -> Result<(Option<String>, Option<String>)> {
        Ok(self.0.query_row(
            "SELECT (SELECT id FROM controllers WHERE owner=?1 AND token_hash=?2
                     AND (client_hash IS NULL OR client_hash=?3)),
                    (SELECT device_id FROM registrations WHERE device_id=?4)",
            params![account, token, crate::pairing::digest(client), device],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    pub fn open(db: Connection, dev_mode: Option<AgentMode>) -> Result<Self> {
        ensure!(
            !db.table_exists(None, "controllers")?,
            "use a separate LINK_SERVER_DB for first-pc mode"
        );
        Self::initialize(db, dev_mode)
    }

    pub fn open_first_pc(db: Connection) -> Result<Self> {
        ensure!(
            !db.table_exists(None, "pc_installations")?
                && !db.table_exists(None, "shared_installations")?,
            "shared-pc requires its own database"
        );
        // The test pairing flow authorizes by account alone. Never mix its grants with QR grants.
        if !db.table_exists(None, "controllers")? {
            ensure!(
                !db.table_exists(None, "devices")?,
                "first-pc mode requires a new LINK_SERVER_DB"
            );
            db.execute_batch(
                "CREATE TABLE controllers (
                    id TEXT PRIMARY KEY, owner TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE,
                    default_device_id TEXT NOT NULL REFERENCES devices(id)
                 );
                 CREATE INDEX controller_owner ON controllers(owner);",
            )?;
        }
        Self::initialize(db, None)
    }

    fn initialize(db: Connection, dev_mode: Option<AgentMode>) -> Result<Self> {
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
             PRAGMA journal_mode=WAL;
             CREATE TABLE IF NOT EXISTS devices (
               id TEXT PRIMARY KEY, owner TEXT NOT NULL, last_seen_ms INTEGER,
               is_launcher INTEGER NOT NULL DEFAULT 0 CHECK(is_launcher IN (0,1))
             );
             CREATE INDEX IF NOT EXISTS device_owner ON devices(owner);
             CREATE TABLE IF NOT EXISTS registrations (
               device_id TEXT PRIMARY KEY REFERENCES devices(id),
               name TEXT NOT NULL, token_hash BLOB NOT NULL UNIQUE
             );
             CREATE TABLE IF NOT EXISTS selected_devices (
               account TEXT PRIMARY KEY NOT NULL, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE
             );
             CREATE INDEX IF NOT EXISTS selection_by_device ON selected_devices(device_id);
             CREATE TRIGGER IF NOT EXISTS clear_unregistered_selection AFTER DELETE ON registrations
             BEGIN
               DELETE FROM selected_devices WHERE device_id=OLD.device_id;
             END;
             CREATE TABLE IF NOT EXISTS commands (
               id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
               data TEXT NOT NULL CHECK(json_valid(data)), granted_ms INTEGER
             );
             CREATE INDEX IF NOT EXISTS commands_device ON commands(device_id);
             CREATE TABLE IF NOT EXISTS request_keys (
               owner TEXT NOT NULL, key TEXT NOT NULL, command_id TEXT NOT NULL REFERENCES commands(id),
               PRIMARY KEY(owner, key)
             );
             CREATE INDEX IF NOT EXISTS requester ON request_keys(command_id,owner);",
        )?;
        // Existing registrations and their pending reports belong to the simulator.
        if !db
            .prepare("SELECT * FROM devices")?
            .column_names()
            .contains(&"is_launcher")
        {
            db.execute(
                "ALTER TABLE devices ADD COLUMN is_launcher INTEGER NOT NULL DEFAULT 0
                 CHECK(is_launcher IN (0,1))",
                [],
            )?;
        }
        if let Some(mode) = dev_mode {
            db.execute(
                "INSERT OR IGNORE INTO devices(id, owner, is_launcher) VALUES(?1,?2,?3)",
                params![DEV_DEVICE, DEV_OWNER, mode == AgentMode::Launcher],
            )?;
        }
        db.execute_batch(&format!(
            "CREATE INDEX IF NOT EXISTS active_commands ON commands(device_id) WHERE {ACTIVE}"
        ))?;
        let store = Self(db, false, Default::default());
        if let Some(mode) = dev_mode {
            ensure!(
                store.mode(DEV_DEVICE)? == mode,
                "choose a separate LINK_SERVER_DB for each LINK_DEV_MODE"
            );
        }
        Ok(store)
    }

    pub fn mode(&self, device: &str) -> Result<AgentMode> {
        let flag = self.0.query_row(
            "SELECT is_launcher FROM devices WHERE id=?1",
            [device],
            |row| row.get(0),
        )?;
        Ok(device_mode(flag))
    }

    pub fn register(
        &mut self,
        owner: &str,
        name: &str,
        digest: &[u8],
        mode: AgentMode,
    ) -> Result<String> {
        let tx = self.0.transaction()?;
        let id = Self::insert_device(&tx, owner, name, digest, mode)?;
        tx.commit()?;
        Ok(id)
    }

    fn insert_device(
        tx: &rusqlite::Transaction<'_>,
        owner: &str,
        name: &str,
        digest: &[u8],
        mode: AgentMode,
    ) -> Result<String> {
        let id = Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO devices(id, owner, is_launcher) VALUES(?1,?2,?3)",
            params![id, owner, mode == AgentMode::Launcher],
        )?;
        tx.execute(
            "INSERT INTO registrations(device_id,name,token_hash) VALUES(?1,?2,?3)",
            params![id, name, digest],
        )?;
        Ok(id)
    }

    pub fn has_devices(&self, owner: &str) -> Result<bool> {
        Self::has_registrations(&self.0, owner)
    }

    fn has_registrations(db: &Connection, owner: &str) -> Result<bool> {
        Ok(db.query_row(
            "SELECT EXISTS(SELECT 1 FROM devices WHERE owner=?1)
                 OR EXISTS(SELECT 1 FROM controllers WHERE owner=?1)",
            [owner],
            |row| row.get(0),
        )?)
    }

    pub fn register_first(
        &mut self,
        owner: &str,
        name: &str,
        agent: &[u8],
        controller: &[u8],
    ) -> Result<Option<String>> {
        // Even after a PC is removed, a new phone must follow the OTP flow.
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if Self::has_registrations(&tx, owner)? {
            return Ok(None);
        }
        let id = Self::insert_device(&tx, owner, name, agent, AgentMode::Launcher)?;
        tx.execute(
            "INSERT INTO controllers(id,owner,token_hash,default_device_id) VALUES(?1,?2,?3,?4)",
            params![Uuid::new_v4().to_string(), owner, controller, id],
        )?;
        tx.commit()?;
        Ok(Some(id))
    }

    pub fn default_device(&self, owner: &str, controller: &[u8]) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT default_device_id FROM controllers WHERE owner=?1 AND token_hash=?2",
                params![owner, controller],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn identify(&self, digest: &[u8]) -> Result<Option<(String, String)>> {
        Ok(self
            .0
            .query_row(
                "SELECT d.id,d.owner FROM devices d JOIN registrations r ON d.id=r.device_id WHERE token_hash=?1",
                [digest],
                |row| Ok((row.get(0)?,row.get(1)?)),
            )
            .optional()?)
    }

    pub fn revoke(&self, owner: &str, device: &str) -> Result<bool> {
        Ok(self.0.execute(
            "DELETE FROM registrations WHERE device_id=?1 AND EXISTS
             (SELECT 1 FROM devices WHERE id=?1 AND owner=?2)",
            params![device, owner],
        )? == 1)
    }

    pub fn owns(&self, owner: &str, device: &str) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM devices d
            LEFT JOIN registrations r ON d.id=r.device_id
            WHERE d.id=?1 AND d.owner=?2 AND (r.device_id IS NOT NULL OR d.id=?3))",
            params![device, owner, DEV_DEVICE],
            |row| row.get(0),
        )?)
    }

    pub fn seen(&self, device: &str, now: i64) -> Result<()> {
        self.0.execute(
            "UPDATE devices SET last_seen_ms=?1 WHERE id=?2",
            params![now, device],
        )?;
        Ok(())
    }

    fn visible_devices_sql(&self) -> &'static str {
        if self.shared() {
            "SELECT d.id,r.name,d.last_seen_ms,d.is_launcher,d.owner=?1,i.owner_hint
             FROM devices d JOIN registrations r ON d.id=r.device_id JOIN shared_installations i ON i.device_id=d.id
             WHERE d.id<>?2 AND (d.owner=?1 OR EXISTS (SELECT 1 FROM members m WHERE m.device_id=d.id AND m.account=?1 AND m.approved=1))"
        } else {
            "SELECT d.id,r.name,d.last_seen_ms,d.is_launcher FROM devices d LEFT JOIN registrations r ON d.id=r.device_id
             WHERE d.owner=?1 AND (r.device_id IS NOT NULL OR d.id=?2)"
        }
    }

    pub fn selected_device(&self, account: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                &format!(
                    "SELECT device_id FROM selected_devices WHERE account=?1
                      AND EXISTS ({} AND d.id=selected_devices.device_id)",
                    self.visible_devices_sql()
                ),
                params![account, DEV_DEVICE],
                |row| row.get(0),
            )
            .optional()?)
    }

    pub fn select_device(&self, account: &str, device: &str) -> Result<bool> {
        // Check the same visibility as the list in the write itself, including offline PCs.
        Ok(self.0.execute(
            &format!(
                "INSERT INTO selected_devices(account,device_id)
                      SELECT ?1,?3 WHERE EXISTS ({} AND d.id=?3)
                      ON CONFLICT(account) DO UPDATE SET device_id=excluded.device_id",
                self.visible_devices_sql()
            ),
            params![account, DEV_DEVICE, device],
        )? == 1)
    }

    pub fn clear_selection(&self, account: &str) -> Result<bool> {
        Ok(self
            .0
            .execute("DELETE FROM selected_devices WHERE account=?1", [account])?
            == 1)
    }

    pub fn snapshot(&self, owner: &str, online: impl Fn(&str) -> bool) -> Result<Snapshot> {
        let mut devices_stmt = self
            .0
            .prepare(&format!("{} ORDER BY d.rowid", self.visible_devices_sql()))?;
        let devices = devices_stmt
            .query_map(params![owner, DEV_DEVICE], |row| {
                let id: String = row.get(0)?;
                let mode = device_mode(row.get(3)?);
                Ok(Device {
                    role: if self.shared() {
                        Some(if row.get(4)? {
                            link_protocol::PcRole::Owner
                        } else {
                            link_protocol::PcRole::Member
                        })
                    } else {
                        None
                    },
                    owner_hint: if self.shared() { row.get(5)? } else { None },
                    online: online(&id),
                    id,
                    name: row
                        .get::<_, Option<String>>(1)?
                        .unwrap_or_else(|| match mode {
                            AgentMode::Simulator => "개발용 모의 PC".into(),
                            AgentMode::Launcher => "개발용 런처".into(),
                        }),
                    last_seen_ms: row.get(2)?,
                    mode,
                    supported_actions: vec![Action::LauncherOpen],
                    game_install: None,
                    install_allowed: None,
                    status_hidden: None,
                    permission_revision: None,
                    game_download: None,
                    management: None,
                    game_control: None,
                    monitor: None,
                    launcher: None,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut stmt = self.history_statement()?;
        let mut recent_commands = Vec::new();
        for data in stmt
            .query_map(params![owner, None::<&str>], |row| row.get::<_, String>(0))?
            .take(20)
        {
            recent_commands.push(serde_json::from_str(&data?)?);
        }
        Ok(Snapshot {
            selected_device_id: self.selected_device(owner)?,
            devices,
            recent_commands,
            access: self.shared().then(|| self.access_list(owner)).transpose()?,
        })
    }

    fn history_statement(&self) -> Result<rusqlite::Statement<'_>> {
        let access = if self.shared() {
            "EXISTS (SELECT 1 FROM registrations r WHERE r.device_id=d.id)
             AND (d.owner=?1 OR EXISTS (SELECT 1 FROM members m
                 WHERE m.device_id=d.id AND m.account=?1 AND m.approved=1))"
        } else {
            "d.owner=?1"
        };
        Ok(self.0.prepare(&format!(
            "SELECT c.data FROM commands c JOIN devices d ON d.id=c.device_id
             WHERE c.rowid <= CASE WHEN ?2 IS NULL THEN (SELECT max(rowid) FROM commands)
                 ELSE (SELECT rowid-1 FROM commands WHERE id=?2) END
             AND EXISTS (SELECT 1 FROM request_keys k WHERE k.owner=?1 AND k.command_id=c.id)
             AND {access} ORDER BY c.rowid DESC"
        ))?)
    }

    pub fn command_history(
        &self,
        owner: &str,
        before: Option<&str>,
        limit: usize,
        version: u8,
    ) -> Result<CommandPage> {
        let shared = self.shared();
        let mut stmt = self.history_statement()?;
        let mut rows = stmt.query(params![owner, before])?;
        let mut commands = Vec::with_capacity(limit);
        let mut next_cursor = None;
        while let Some(row) = rows.next()? {
            let mut cmd: Command = serde_json::from_str(&row.get::<_, String>(0)?)?;
            // Count only commands understood by this app version, including the lookahead.
            if !crate::app_command(&mut cmd, version, shared) {
                continue;
            }
            if commands.len() == limit {
                next_cursor = commands.last().map(|c: &Command| c.id.clone());
                break;
            }
            commands.push(cmd);
        }
        Ok(CommandPage {
            commands,
            next_cursor,
        })
    }

    pub fn command(&self, owner: &str, id: &str) -> Result<Option<Command>> {
        let data: Option<String> = self
            .0
            .query_row(
                if self.shared() {
                    "SELECT c.data FROM commands c JOIN devices d ON d.id=c.device_id
                     JOIN registrations r ON r.device_id=d.id
                     WHERE c.id=?1 AND EXISTS(SELECT 1 FROM request_keys k WHERE k.owner=?2 AND k.command_id=c.id)
                     AND (d.owner=?2 OR EXISTS(SELECT 1 FROM members m WHERE m.device_id=d.id AND m.account=?2 AND m.approved=1))"
                } else {
                    "SELECT c.data FROM commands c JOIN devices d ON d.id=c.device_id WHERE c.id=?1 AND d.owner=?2"
                },
                params![id, owner],
                |row| row.get(0),
            )
            .optional()?;
        Ok(data.map(|json| serde_json::from_str(&json)).transpose()?)
    }

    pub fn prior_request(&self, owner: &str, key: Uuid) -> Result<Option<Command>> {
        // Keep a request key reserved after revocation. Hub checks current access and
        // matches the device/action before returning a previous command to the caller.
        let data: Option<String> = self
            .0
            .query_row(
                "SELECT c.data FROM request_keys k JOIN commands c ON c.id=k.command_id
                 WHERE k.owner=?1 AND k.key=?2",
                params![owner, key.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(data.map(|json| serde_json::from_str(&json)).transpose()?)
    }

    // Admission runs under the Hub lock. An in-flight retry must reach accept() even
    // when the first submission has already consumed its software observation.
    pub fn active_command_id(&self, device: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                &format!("SELECT id FROM commands WHERE device_id=?1 AND {ACTIVE} LIMIT 1"),
                [device],
                |row| row.get(0),
            )
            .optional()?)
    }

    // Caller serializes submission, device admission and dispatch under the same lock.
    pub fn accept(
        &mut self,
        owner: &str,
        device: &str,
        key: Uuid,
        action: Action,
        now: i64,
    ) -> Result<Option<(Command, bool)>> {
        let tx = self.0.transaction()?;
        let active: Option<String> = tx
            .query_row(
                &format!("SELECT data FROM commands WHERE device_id=?1 AND {ACTIVE} LIMIT 1"),
                [device],
                |row| row.get(0),
            )
            .optional()?;
        let is_new = active.is_none();
        let command: Command = match active {
            Some(json) => {
                let existing: Command = serde_json::from_str(&json)?;
                // The agent holds only one outstanding offer. A different action must not
                // replace it or consume the caller's request key.
                if existing.action != action || (self.1 && !tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM request_keys WHERE owner=?1 AND command_id=?2)",
                    params![owner, existing.id], |row| row.get::<_, bool>(0))?) {
                    return Ok(None);
                }
                existing
            }
            None => {
                let command = Command {
                    id: Uuid::new_v4().to_string(),
                    device_id: device.into(),
                    action,
                    state: CommandState::Accepted,
                    outcome: None,
                    observed_at_ms: None,
                    created_at_ms: now,
                    start_by_ms: now + START_TTL_MS,
                    updated_at_ms: now,
                };
                tx.execute(
                    "INSERT INTO commands(id,device_id,data) VALUES(?1,?2,?3)",
                    params![command.id, device, serde_json::to_string(&command)?],
                )?;
                command
            }
        };
        tx.execute(
            "INSERT INTO request_keys(owner,key,command_id) VALUES(?1,?2,?3)",
            params![owner, key.to_string(), command.id],
        )?;
        tx.commit()?;
        Ok(Some((command, is_new)))
    }

    fn record(
        db: &Connection,
        cmd: &mut Command,
        state: CommandState,
        outcome: Option<Outcome>,
        now: i64,
        grant: Option<i64>,
    ) -> Result<()> {
        cmd.state = state;
        cmd.outcome = outcome;
        cmd.updated_at_ms = now;
        db.execute(
            "UPDATE commands SET data=?1, granted_ms=COALESCE(granted_ms,?2)
             WHERE id=?3 AND device_id=?4",
            params![serde_json::to_string(cmd)?, grant, cmd.id, cmd.device_id],
        )?;
        Ok(())
    }

    fn device_command(&self, device: &str, id: &str) -> Result<Option<Command>> {
        let data: Option<String> = self
            .0
            .query_row(
                "SELECT data FROM commands WHERE id=?1 AND device_id=?2",
                params![id, device],
                |row| row.get(0),
            )
            .optional()?;
        Ok(data.map(|json| serde_json::from_str(&json)).transpose()?)
    }

    pub fn grant(&self, device: &str, id: &str, now: i64) -> Result<Option<i64>> {
        let Some(mut cmd) = self.device_command(device, id)? else {
            return Ok(None);
        };
        if cmd.state != CommandState::Accepted {
            return Ok(None);
        }
        if now >= cmd.start_by_ms {
            Self::record(
                &self.0,
                &mut cmd,
                CommandState::Expired,
                Some(Outcome::StartDeadlineElapsed),
                now,
                None,
            )?;
            self.log().transition(&cmd, "expired");
            return Ok(None);
        }
        // Commit the permission before it can reach the wire. Disconnect is now ambiguous.
        Self::record(
            &self.0,
            &mut cmd,
            CommandState::Delivered,
            None,
            now,
            Some(now),
        )?;
        self.log().transition(&cmd, "granted");
        Ok(Some(cmd.start_by_ms))
    }

    pub fn started(&self, device: &str, id: &str, now: i64) -> Result<()> {
        if let Some(mut cmd) = self.device_command(device, id)? {
            self.log().stage(id, "started");
            if cmd.state == CommandState::Delivered {
                Self::record(&self.0, &mut cmd, CommandState::Running, None, now, None)?;
                self.log().transition(&cmd, "running");
            }
        }
        Ok(())
    }

    pub fn finish(&self, device: &str, id: &str, result: AgentResult, now: i64) -> Result<()> {
        let mut cmd = self
            .device_command(device, id)?
            .context("unknown result id")?;
        self.log().stage(id, "finished");
        let (state, outcome, observed_at_ms) = result
            .resolve(self.mode(device)?, cmd.action)
            .context("invalid result for device mode or action")?;
        // Recovery writes the same unknown/interrupted pair on timeout. Only the
        // Agent's own report is a receipt, including a retry after that timeout.
        let duplicate = cmd.outcome == Some(outcome) && cmd.observed_at_ms == observed_at_ms;
        ensure!(
            duplicate
                || matches!(
                    cmd.state,
                    CommandState::Delivered | CommandState::Running | CommandState::Unknown
                ),
            "command has no outstanding execution permission"
        );
        let late = cmd.state == CommandState::Unknown;
        let receipt = self.shared()
            && cmd.action == Action::SoftwareStatus
            && outcome == Outcome::Interrupted;
        let tx = receipt
            .then(|| self.0.unchecked_transaction())
            .transpose()?;
        if !duplicate {
            cmd.observed_at_ms = observed_at_ms;
            Self::record(&self.0, &mut cmd, state, Some(outcome), now, None)?;
        }
        if let Some(tx) = tx {
            tx.execute(
                "INSERT INTO interrupted_read_receipts(command_id,recorded_ms)
                 VALUES(?1,?2) ON CONFLICT(command_id) DO NOTHING",
                params![id, now],
            )?;
            tx.commit()?;
        }
        if duplicate {
            self.log().stage(id, "duplicate");
            return Ok(());
        }
        self.log()
            .transition(&cmd, if late { "recovered" } else { "saved" });
        Ok(())
    }

    // A crash can interrupt recovery; each persisted transition is independently retryable.
    pub fn recover(&self, now: i64, connected: impl Fn(&str) -> bool) -> Result<bool> {
        Self::recover_commands(&self.0, now, None, connected, |cmd, stage| {
            self.log().transition(cmd, stage)
        })
    }

    fn recover_commands(
        db: &Connection,
        now: i64,
        device: Option<&str>,
        connected: impl Fn(&str) -> bool,
        mut recorded: impl FnMut(&Command, &'static str),
    ) -> Result<bool> {
        let mut stmt = db.prepare(&format!(
            "SELECT data,granted_ms FROM commands WHERE {ACTIVE} AND (?1 IS NULL OR device_id=?1)"
        ))?;
        let rows = stmt
            .query_map([device], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut changed = false;
        for (json, grant) in rows {
            let mut cmd: Command = serde_json::from_str(&json)?;
            let disconnected = !connected(&cmd.device_id);
            let (state, outcome) = match grant {
                Some(grant) if disconnected || now >= grant + OBSERVATION_TIMEOUT_MS => {
                    (CommandState::Unknown, Outcome::Interrupted)
                }
                None if now >= cmd.start_by_ms => {
                    (CommandState::Expired, Outcome::StartDeadlineElapsed)
                }
                None if disconnected => (CommandState::Failed, Outcome::DisconnectedBeforeStart),
                _ => continue,
            };
            Self::record(db, &mut cmd, state, Some(outcome), now, None)?;
            recorded(
                &cmd,
                if state == CommandState::Expired {
                    "expired"
                } else if disconnected {
                    "disconnected"
                } else {
                    "observation_timeout"
                },
            );
            changed = true;
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn store() -> Store {
        Store::open(
            Connection::open_in_memory().unwrap(),
            Some(AgentMode::Simulator),
        )
        .unwrap()
    }

    #[test]
    fn first_pc_requires_separate_storage_and_commits_both_credentials_together() -> Result<()> {
        let legacy = Store::open(Connection::open_in_memory()?, None)?;
        assert!(Store::open_first_pc(legacy.0).is_err());
        let mut db = Store::open_first_pc(Connection::open_in_memory()?)?;
        let id = db.register_first("A", "PC", b"pc-a", b"phone-a")?.unwrap();
        assert!(db
            .register_first("A", "Other", b"pc-b", b"phone-b")?
            .is_none());
        // A conflict on the last insert must roll back the PC and its credential.
        assert!(db.register_first("B", "PC", b"pc-b", b"phone-a").is_err());
        assert!(!db.has_devices("B")?);
        assert!(db.identify(b"pc-b")?.is_none());
        let db = Store::open_first_pc(db.0)?;
        assert_eq!(db.default_device("A", b"phone-a")?, Some(id.clone()));
        assert_eq!(db.identify(b"pc-a")?, Some((id, "A".into())));
        assert!(db.default_device("B", b"phone-a")?.is_none());
        assert!(db.identify(b"phone-a")?.is_none());
        assert!(Store::open(db.0, None).is_err());
        Ok(())
    }

    #[test]
    fn legacy_database_and_reconnected_launcher_keep_distinct_modes() -> Result<()> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE TABLE devices(id TEXT PRIMARY KEY, owner TEXT NOT NULL, last_seen_ms INTEGER);
             INSERT INTO devices VALUES('dev-pc','local-dev',123);",
        )?;
        let mut db = Store::open(conn, Some(AgentMode::Simulator))?;
        let launcher = db.register(DEV_OWNER, "Home", b"hash", AgentMode::Launcher)?;
        let (cmd, _) = db
            .accept(
                DEV_OWNER,
                &launcher,
                Uuid::new_v4(),
                Action::LauncherOpen,
                10,
            )?
            .unwrap();
        db.grant(&launcher, &cmd.id, 11)?;
        let db = Store::open(db.0, Some(AgentMode::Simulator))?;
        let devices = db.snapshot(DEV_OWNER, |_| false)?.devices;
        assert_eq!(devices[0].mode, AgentMode::Simulator);
        assert_eq!(devices[0].last_seen_ms, Some(123));
        assert_eq!(devices[1].mode, AgentMode::Launcher);
        db.recover(12, |_| false)?;
        let simulated = AgentResult::SimulatedWindowVisible { observed_at_ms: 13 };
        assert!(db.finish(&launcher, &cmd.id, simulated, 14).is_err());
        let proof = AgentResult::WindowVisible { observed_at_ms: 13 };
        assert!(proof
            .resolve(AgentMode::Simulator, Action::LauncherOpen)
            .is_none());
        assert!(AgentResult::WindowVisible { observed_at_ms: 0 }
            .resolve(AgentMode::Launcher, Action::LauncherOpen)
            .is_none());
        db.finish(&launcher, &cmd.id, proof, 15)?;
        db.finish(&launcher, &cmd.id, proof, 16)?;
        let stored = db.command(DEV_OWNER, &cmd.id)?.unwrap();
        assert_eq!(stored.state, CommandState::Succeeded);
        assert_eq!(stored.outcome, Some(Outcome::WindowVisible));
        assert_eq!(stored.observed_at_ms, Some(13));
        assert_eq!(stored.updated_at_ms, 15);
        assert!(Store::open(db.0, Some(AgentMode::Launcher)).is_err());
        Ok(())
    }

    #[test]
    fn launcher_results_match_the_requested_action_and_busy_keys_are_reusable() -> Result<()> {
        let mut db = Store::open(Connection::open_in_memory()?, Some(AgentMode::Launcher))?;
        let mut key = Uuid::new_v4();
        for (action, kind, state) in [
            (
                Action::LauncherMinimize,
                "window_minimized",
                CommandState::Succeeded,
            ),
            (
                Action::LauncherMaximize,
                "window_maximized",
                CommandState::Succeeded,
            ),
            (
                Action::DeviceStatus,
                "device_unreachable",
                CommandState::Succeeded,
            ),
            (
                Action::DeviceStatus,
                "device_connected",
                CommandState::Succeeded,
            ),
            (
                Action::DeviceStatus,
                "device_disconnected",
                CommandState::Succeeded,
            ),
            (
                Action::GamedayStart,
                "device_unreachable",
                CommandState::Failed,
            ),
            (
                Action::GamedayStatus,
                "gameday_stopped",
                CommandState::Succeeded,
            ),
            (
                Action::GamedayStart,
                "gameday_running",
                CommandState::Succeeded,
            ),
        ] {
            let (cmd, fresh) = db.accept(DEV_OWNER, DEV_DEVICE, key, action, 10)?.unwrap();
            assert!(fresh);
            key = Uuid::new_v4();
            assert!(db
                .accept(DEV_OWNER, DEV_DEVICE, key, Action::LauncherOpen, 11)?
                .is_none());
            assert!(db.prior_request(DEV_OWNER, key)?.is_none());
            db.grant(DEV_DEVICE, &cmd.id, 12)?;
            let wrong = AgentResult::WindowVisible { observed_at_ms: 13 };
            assert!(db.finish(DEV_DEVICE, &cmd.id, wrong, 14).is_err());
            let result =
                serde_json::from_value(serde_json::json!({"kind": kind, "observed_at_ms": 13}))?;
            db.finish(DEV_DEVICE, &cmd.id, result, 14)?;
            db.finish(DEV_DEVICE, &cmd.id, result, 15)?;
            let saved = db.command(DEV_OWNER, &cmd.id)?.unwrap();
            assert_eq!(saved.state, state);
            assert_eq!(saved.observed_at_ms, Some(13));
            assert_eq!(saved.updated_at_ms, 14);
        }
        Ok(())
    }

    #[test]
    fn launcher_failures_are_explicit_and_have_no_visibility_timestamp() -> Result<()> {
        let mut db = Store::open(Connection::open_in_memory()?, Some(AgentMode::Launcher))?;
        for outcome in [
            "session_locked",
            "simulator_busy",
            "occupancy_unknown",
            "window_not_visible",
        ] {
            let result: AgentResult = serde_json::from_value(serde_json::json!({"kind": outcome}))?;
            assert!(result
                .resolve(AgentMode::Simulator, Action::LauncherOpen)
                .is_none());
            let (cmd, _) = db
                .accept(
                    DEV_OWNER,
                    DEV_DEVICE,
                    Uuid::new_v4(),
                    Action::LauncherOpen,
                    10,
                )?
                .unwrap();
            db.grant(DEV_DEVICE, &cmd.id, 11)?;
            db.finish(DEV_DEVICE, &cmd.id, result, 12)?;
            let stored = serde_json::to_value(db.command(DEV_OWNER, &cmd.id)?.unwrap())?;
            assert_eq!(stored["state"], "failed");
            assert_eq!(stored["outcome"], outcome);
            assert!(stored["observed_at_ms"].is_null());
        }
        Ok(())
    }

    #[test]
    fn credentials_and_execution_reports_are_scoped_to_one_device() -> Result<()> {
        let mut db = Store::open(Connection::open_in_memory()?, None)?;
        let first = db.register("a", "first", b"first-hash", AgentMode::Simulator)?;
        let second = db.register("a", "second", b"second-hash", AgentMode::Simulator)?;
        let third = db.register("b", "third", b"third-hash", AgentMode::Simulator)?;
        let key = Uuid::new_v4();
        let (cmd, _) = db
            .accept("a", &first, key, Action::LauncherOpen, 0)?
            .unwrap();
        let (other, _) = db
            .accept("b", &third, key, Action::LauncherOpen, 0)?
            .unwrap();
        assert_ne!(cmd.id, other.id);
        assert!(db.grant(&second, &cmd.id, 1)?.is_none());
        assert!(db.grant(&first, &cmd.id, 1)?.is_some());
        assert!(db
            .finish(&second, &cmd.id, AgentResult::Interrupted, 2)
            .is_err());
        assert!(db.command("b", &cmd.id)?.is_none());
        assert!(!db.revoke("b", &first)?);
        assert!(db.revoke("a", &first)?);
        assert!(db.identify(b"first-hash")?.is_none());
        assert!(!db.owns("a", &first)?);
        db.recover(3, |id| id != first)?;
        assert_eq!(
            db.command("a", &cmd.id)?.unwrap().state,
            CommandState::Unknown
        );
        assert_eq!(
            db.command("b", &other.id)?.unwrap().state,
            CommandState::Accepted
        );
        assert_eq!(db.snapshot("a", |_| false)?.devices.len(), 1);
        Ok(())
    }

    #[test]
    fn two_taps_share_the_active_command_and_both_keys_survive_completion() -> Result<()> {
        let mut db = store();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let (cmd, fresh) = db
            .accept(DEV_OWNER, DEV_DEVICE, first, Action::LauncherOpen, 0)?
            .unwrap();
        assert!(fresh);
        let (same, fresh) = db
            .accept(DEV_OWNER, DEV_DEVICE, second, Action::LauncherOpen, 1)?
            .unwrap();
        assert!(!fresh);
        assert_eq!(cmd.id, same.id);
        db.grant(DEV_DEVICE, &cmd.id, 2)?;
        db.started(DEV_DEVICE, &cmd.id, 3)?;
        db.finish(
            DEV_DEVICE,
            &cmd.id,
            AgentResult::SimulatedWindowVisible { observed_at_ms: 4 },
            5,
        )?;
        for key in [first, second] {
            let prior = db.prior_request(DEV_OWNER, key)?.unwrap();
            assert_eq!(prior.id, cmd.id);
            assert_eq!(prior.state, CommandState::Succeeded);
        }
        assert!(
            db.accept(
                DEV_OWNER,
                DEV_DEVICE,
                Uuid::new_v4(),
                Action::LauncherOpen,
                6
            )?
            .unwrap()
            .1
        );
        Ok(())
    }

    #[test]
    fn history_pages_survive_new_commands_and_skip_unsupported_actions() -> Result<()> {
        let mut db = store();
        let insert = |db: &mut Store, action| -> Result<String> {
            let (cmd, _) = db
                .accept(DEV_OWNER, DEV_DEVICE, Uuid::new_v4(), action, 0)?
                .unwrap();
            assert!(db.grant(DEV_DEVICE, &cmd.id, START_TTL_MS)?.is_none());
            Ok(cmd.id)
        };
        let mut ids = Vec::new();
        for i in 0..23 {
            if i == 3 {
                insert(&mut db, Action::SoftwareStatus)?;
            }
            ids.push(insert(&mut db, Action::LauncherOpen)?);
        }
        ids.reverse();
        assert_eq!(db.snapshot(DEV_OWNER, |_| false)?.recent_commands.len(), 20);
        let first = db.command_history(DEV_OWNER, None, 20, 4)?;
        assert_eq!(first.next_cursor.as_ref(), Some(&ids[19]));
        insert(&mut db, Action::LauncherOpen)?;
        let last = db.command_history(DEV_OWNER, first.next_cursor.as_deref(), 3, 4)?;
        assert!(last.next_cursor.is_none());
        assert_eq!(
            first
                .commands
                .into_iter()
                .chain(last.commands)
                .map(|cmd| cmd.id)
                .collect::<Vec<_>>(),
            ids
        );
        Ok(())
    }

    #[test]
    fn expiry_prevents_start_but_does_not_cancel_a_granted_command() -> Result<()> {
        let mut db = store();
        let (first, _) = db
            .accept(
                DEV_OWNER,
                DEV_DEVICE,
                Uuid::new_v4(),
                Action::LauncherOpen,
                0,
            )?
            .unwrap();
        assert!(db.grant(DEV_DEVICE, &first.id, START_TTL_MS)?.is_none());
        assert_eq!(
            db.command(DEV_OWNER, &first.id)?.unwrap().state,
            CommandState::Expired
        );
        let (next, _) = db
            .accept(
                DEV_OWNER,
                DEV_DEVICE,
                Uuid::new_v4(),
                Action::LauncherOpen,
                START_TTL_MS,
            )?
            .unwrap();
        assert!(db
            .grant(DEV_DEVICE, &next.id, next.start_by_ms - 1)?
            .is_some());
        db.recover(next.start_by_ms + 1, |_| true)?;
        assert_eq!(
            db.command(DEV_OWNER, &next.id)?.unwrap().state,
            CommandState::Delivered
        );
        db.recover(next.start_by_ms + OBSERVATION_TIMEOUT_MS, |_| true)?;
        assert_eq!(
            db.command(DEV_OWNER, &next.id)?.unwrap().state,
            CommandState::Unknown
        );
        Ok(())
    }

    #[test]
    fn disconnect_reconciles_only_with_evidence_from_the_original_command() -> Result<()> {
        let mut db = store();
        let (before, _) = db
            .accept(
                DEV_OWNER,
                DEV_DEVICE,
                Uuid::new_v4(),
                Action::LauncherOpen,
                0,
            )?
            .unwrap();
        db.recover(5, |_| false)?;
        assert_eq!(
            db.command(DEV_OWNER, &before.id)?.unwrap().outcome,
            Some(Outcome::DisconnectedBeforeStart)
        );
        let (after, _) = db
            .accept(
                DEV_OWNER,
                DEV_DEVICE,
                Uuid::new_v4(),
                Action::LauncherOpen,
                10,
            )?
            .unwrap();
        let proof = AgentResult::SimulatedWindowVisible { observed_at_ms: 14 };
        assert!(db.finish(DEV_DEVICE, &after.id, proof, 11).is_err());
        db.grant(DEV_DEVICE, &after.id, 12)?;
        // Even without a "started" acknowledgement the permission may have reached the PC.
        db.recover(15, |_| false)?;
        assert_eq!(
            db.command(DEV_OWNER, &after.id)?.unwrap().state,
            CommandState::Unknown
        );
        db.finish(DEV_DEVICE, &after.id, proof, 100)?;
        db.finish(DEV_DEVICE, &after.id, proof, 200)?;
        let restored = db.command(DEV_OWNER, &after.id)?.unwrap();
        assert_eq!(restored.state, CommandState::Succeeded);
        assert_eq!(restored.observed_at_ms, Some(14));
        assert_eq!(restored.updated_at_ms, 100);
        assert!(db
            .finish(DEV_DEVICE, &after.id, AgentResult::Interrupted, 201)
            .is_err());
        Ok(())
    }
}
