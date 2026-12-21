use super::*;
use crate::deployments::Package;
use crate::{admin::Log, now_ms, ApiError, ApiResult, Hub, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

fn conflict() -> ApiError {
    ApiError::new(StatusCode::CONFLICT, "deployment_changed")
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub request_id: Uuid,
    pub channel: String,
    pub action: String,
    pub release: Option<String>,
    pub revision: i64,
    pub devices: Vec<String>,
    pub reason: String,
    #[serde(default)]
    pub required: bool,
}

use link_protocol::updates::Report;

#[derive(Default)]
pub struct Policy {
    pub revision: i64,
    pub release: Option<String>,
    pub action: Option<String>,
    pub required: bool,
}

impl Policy {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            revision: row.get(0)?,
            release: row.get(1)?,
            action: row.get(2)?,
            required: row.get::<_, Option<bool>>(3)?.unwrap_or_default(),
        })
    }
}

impl Store {
    pub fn enable_deployments(&self) -> Result<()> {
        self.0.execute_batch(
            "CREATE TABLE IF NOT EXISTS agent_reports (
              device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
              channel TEXT NOT NULL, counter INTEGER NOT NULL, revision INTEGER NOT NULL,
              running TEXT, state TEXT NOT NULL, at_ms INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS agent_changes (
              revision INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE,
              actor TEXT NOT NULL, channel TEXT NOT NULL, release TEXT, at_ms INTEGER NOT NULL,
              change_json TEXT NOT NULL);
             CREATE INDEX IF NOT EXISTS agent_changes_by_channel ON agent_changes(channel,revision);
             CREATE TABLE IF NOT EXISTS agent_success (channel TEXT, release TEXT, PRIMARY KEY(channel,release));
             CREATE TABLE IF NOT EXISTS agent_packages (
              release TEXT PRIMARY KEY COLLATE NOCASE, metadata TEXT NOT NULL,
              actor TEXT NOT NULL, at_ms INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS agent_builds (
              release TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE);"
        )?;
        Ok(())
    }

    pub fn packages(&self) -> Result<Vec<Package>> {
        let mut stmt = self
            .0
            .prepare("SELECT metadata FROM agent_packages ORDER BY rowid DESC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn register_package(&mut self, actor: &str, package: &Package) -> ApiResult<()> {
        let id = &package.build.id;
        let metadata = serde_json::to_string(package).map_err(anyhow::Error::from)?;
        let mut insert = || -> Result<bool> {
            let tx = self.0.transaction()?;
            if let Some(previous) = tx
                .query_row(
                    "SELECT metadata FROM agent_packages WHERE release=?1",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .optional()?
            {
                return Ok(previous == metadata);
            }
            if tx.query_row("SELECT count(*) FROM agent_packages", [], |r| {
                r.get::<_, i64>(0)
            })? >= 64
                || tx.execute(
                    "INSERT OR IGNORE INTO agent_builds VALUES(?1,?2)",
                    [id, &package.build.sha256],
                )? != 1
            {
                return Ok(false);
            }
            tx.execute(
                "INSERT INTO agent_packages VALUES(?1,?2,?3,?4)",
                params![id, metadata, actor, now_ms()],
            )?;
            tx.commit()?;
            Ok(true)
        };
        if insert()? {
            Ok(())
        } else {
            Err(conflict())
        }
    }

    // After the first general release, a stop or withdrawal must never reopen
    // the QA channel to internal-only executables.
    pub fn internal_qa(&self) -> Result<bool> {
        Ok(self.0.query_row("SELECT NOT EXISTS(
            SELECT 1 FROM agent_changes WHERE channel IN ('download-user','QA') AND release LIKE '%-user'
            UNION ALL SELECT 1 FROM agent_success WHERE channel='QA' AND release LIKE '%-user'
        )",[],|r|r.get(0))?)
    }

    pub fn latest(&self, channel: &str) -> Result<Policy> {
        Ok(self.0.query_row(
            "SELECT revision,release,json_extract(change_json,'$.action'),json_extract(change_json,'$.required')
             FROM agent_changes WHERE channel=?1 ORDER BY revision DESC LIMIT 1",
            [channel], Policy::from_row,
        ).optional()?.unwrap_or_default())
    }

    pub fn pin_build(&self, id: &str, hash: &str) -> Result<()> {
        self.0.execute(
            "INSERT OR IGNORE INTO agent_builds VALUES(?1,?2)",
            [id, hash],
        )?;
        ensure!(
            self.0.query_row(
                "SELECT digest FROM agent_builds WHERE release=?1",
                [id],
                |r| r.get::<_, String>(0)
            )? == hash,
            "release id already assigned"
        );
        Ok(())
    }

    pub fn report(&self, r: &Report) -> Result<bool> {
        // The first report enrolls this registration in one channel. A delayed report
        // or a copied configuration cannot move the same PC to another channel.
        Ok(self.0.execute("INSERT INTO agent_reports VALUES(?1,?2,?3,?4,?5,?6,?7)
            ON CONFLICT(device) DO UPDATE SET counter=excluded.counter, revision=excluded.revision,
            running=excluded.running,state=excluded.state,at_ms=excluded.at_ms
            WHERE channel=excluded.channel AND counter<excluded.counter AND revision<=excluded.revision",
            params![r.device_id,r.channel,r.counter,r.revision,r.running,r.state,now_ms()])? == 1)
    }

    // Liveness may refresh a completed report, never enroll a PC, acknowledge
    // a later deployment or change the build that was actually confirmed.
    pub fn refresh_report(&self, r: &Report) -> Result<bool> {
        Ok(self.0.execute(
            "UPDATE agent_reports SET counter=?3, at_ms=?7
             WHERE device=?1 AND channel=?2 AND counter<?3 AND revision=?4
             AND running=?5 AND state=?6 AND state IN ('ready','verified','stopped')",
            params![
                r.device_id,
                r.channel,
                r.counter,
                r.revision,
                r.running,
                r.state,
                now_ms()
            ],
        )? == 1)
    }

    pub fn policy(&self, device: &str) -> Result<Policy> {
        Ok(self
            .assigned_policy(device, None)?
            .map(|(_, policy)| policy)
            .unwrap_or_default())
    }

    // Select the channel head before checking membership or notification eligibility.
    // An ordinary QA deployment can supersede a missed required deployment.
    pub fn assigned_policy(
        &self,
        device: &str,
        notified: Option<i64>,
    ) -> Result<Option<(String, Policy)>> {
        Ok(self
            .0
            .query_row(
                "SELECT c.revision,c.release,json_extract(c.change_json,'$.action'),
                        json_extract(c.change_json,'$.required'),r.channel
                 FROM agent_reports r JOIN agent_changes c ON c.revision=(
                     SELECT max(revision) FROM agent_changes WHERE channel=r.channel)
                 WHERE r.device=?1 AND (?2 IS NULL OR (c.revision>r.revision AND c.revision>?2))
                 AND EXISTS (SELECT 1 FROM json_each(c.change_json,'$.devices') WHERE value=?1)",
                params![device, notified],
                |row| Ok((row.get(4)?, Policy::from_row(row)?)),
            )
            .optional()?)
    }

    pub fn change_deployment(&mut self, actor: &str, c: &Change) -> ApiResult<(i64, bool)> {
        self.commit_change(actor, c)
            .map_err(ApiError::from)?
            .ok_or_else(conflict)
    }

    fn commit_change(&mut self, actor: &str, c: &Change) -> Result<Option<(i64, bool)>> {
        let tx = self.0.transaction()?;
        let request = c.request_id.to_string();
        if let Some((id, user, prior)) = tx
            .query_row(
                "SELECT revision,actor,change_json FROM agent_changes WHERE request_id=?1",
                [&request],
                |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
            )
            .optional()?
        {
            // Older changes omitted required. Compare the decoded request so that
            // an explicit false can replay it, but a required deployment cannot.
            return Ok(
                (actor == user && serde_json::from_str::<Change>(&prior)? == *c)
                    .then_some((id, false)),
            );
        }
        let revision: i64 = tx.query_row(
            "SELECT coalesce(max(revision),0) FROM agent_changes WHERE channel=?1",
            [&c.channel],
            |r| r.get(0),
        )?;
        let devices = tx
            .prepare(
                "SELECT device FROM agent_reports a JOIN registrations r ON r.device_id=a.device
                WHERE channel=?1 ORDER BY device",
            )?
            .query_map([&c.channel], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let publication = matches!(c.channel.as_str(), "download-dev" | "download-user");
        if revision != c.revision || devices != c.devices || (!publication && devices.is_empty()) {
            return Ok(None);
        }
        if matches!(c.action.as_str(), "stop" | "withdraw")
            && tx
                .query_row(
                    "SELECT release FROM agent_changes WHERE revision=?1",
                    [revision],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten()
                .is_none()
        {
            return Ok(None);
        }
        if let Some(id) = &c.release {
            let gate = if c.action == "rollback" {
                Some(c.channel.as_str())
            } else if matches!(c.channel.as_str(), "QA" | "download-user") {
                Some("DEV")
            } else {
                None
            };
            if let Some(channel) = gate {
                // Promote a build that a real PC has verified, not just a published target.
                let ok: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM agent_success WHERE channel=?1 AND release=?2)",
                    [channel, id],
                    |r| r.get(0),
                )?;
                if !ok {
                    return Ok(None);
                }
            }
        }
        let body = serde_json::to_string(c)?;
        tx.execute(
            "INSERT INTO agent_changes(request_id,actor,channel,release,at_ms,change_json)
             VALUES(?1,?2,?3,?4,?5,?6)",
            params![request, actor, c.channel, c.release, now_ms(), body],
        )?;
        let id = tx.last_insert_rowid();
        tx.commit()?;
        Ok(Some((id, true)))
    }

    pub fn confirm_build(&self, channel: &str, release: &str) -> Result<()> {
        self.0.execute(
            "INSERT OR IGNORE INTO agent_success VALUES(?1,?2)",
            [channel, release],
        )?;
        Ok(())
    }

    fn deployment_history(&self) -> Result<Vec<Value>> {
        let mut history = Vec::new();
        let mut query = self.0.prepare(
            "SELECT revision,actor,at_ms,change_json FROM agent_changes ORDER BY revision DESC LIMIT 50",
        )?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let change: Change = serde_json::from_str(&row.get::<_, String>(3)?)?;
            history.push(
                json!({"revision":row.get::<_,i64>(0)?,"actor":row.get::<_,String>(1)?,
                "at_ms":row.get::<_,i64>(2)?,"change":change}),
            );
        }
        Ok(history)
    }

    pub fn deployment_view(&self, hub: &Hub, log: &Log) -> Result<Value> {
        let mut pcs = Vec::new();
        let mut query=self.0.prepare("SELECT r.device_id,r.name,a.channel,a.counter,a.revision,a.running,a.state,a.at_ms
          FROM registrations r LEFT JOIN agent_reports a ON a.device=r.device_id ORDER BY r.device_id")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let device: String = row.get(0)?;
            let policy = self.policy(&device)?;
            pcs.push(
                json!({"device_id":device,"name":log.alias("PC",&row.get::<_,String>(1)?),
                "online":hub.online(&device),"channel":row.get::<_,Option<String>>(2)?,
                "revision":row.get::<_,Option<i64>>(4)?,"running":row.get::<_,Option<String>>(5)?,
                "state":row.get::<_,Option<String>>(6)?,"at_ms":row.get::<_,Option<i64>>(7)?,
                "target":policy.release,"target_revision":policy.revision,
                "target_action":policy.action,"required":policy.required}),
            );
        }
        let history = self.deployment_history()?;
        let mut channels = Vec::new();
        for channel in ["DEV", "QA"] {
            let policy = self.latest(channel)?;
            let confirmed = self
                .0
                .prepare("SELECT release FROM agent_success WHERE channel=?1 ORDER BY release")?
                .query_map([channel], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            channels.push(
                json!({"channel":channel,"revision":policy.revision,"release":policy.release,
                "action":policy.action,"required":policy.required,"confirmed":confirmed}),
            );
        }
        let mut downloads = Vec::new();
        for channel in ["download-user", "download-dev"] {
            let policy = self.latest(channel)?;
            downloads.push(
                json!({"channel":channel,"revision":policy.revision,"release":policy.release}),
            );
        }
        let mut stmt = self
            .0
            .prepare("SELECT release,actor,at_ms FROM agent_packages ORDER BY rowid DESC")?;
        let imports = stmt.query_map([], |r| Ok(json!({"release":r.get::<_,String>(0)?,"actor":r.get::<_,String>(1)?,"at_ms":r.get::<_,i64>(2)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(
            json!({"devices":pcs,"internal_qa":self.internal_qa()?,"channels":channels,"history":history,"downloads":downloads,"imports":imports,"now_ms":now_ms()}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enrollment(db: &Store, pc: &str, channel: &str) -> Result<Report> {
        db.0.execute("INSERT INTO devices(id,owner) VALUES(?1,'test')", [pc])?;
        db.0.execute(
            "INSERT INTO registrations(device_id,name,token_hash) VALUES(?1,?1,randomblob(32))",
            [pc],
        )?;
        let report = Report {
            device_id: pc.into(),
            channel: channel.into(),
            counter: 1,
            revision: 0,
            running: Some("A".into()),
            state: "ready".into(),
        };
        assert!(db.report(&report)?);
        Ok(report)
    }

    fn deploy(channel: &str, pc: &str) -> Change {
        Change {
            request_id: Uuid::new_v4(),
            channel: channel.into(),
            action: "deploy".into(),
            release: Some("B".into()),
            revision: 0,
            devices: vec![pc.into()],
            reason: "test".into(),
            required: false,
        }
    }

    #[test]
    fn legacy_changes_are_ordinary_and_retries_cannot_change_the_requirement() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enable_deployments()?;
        enrollment(&db, "alpha", "DEV")?;
        let old = r#"{"request_id":"3ef82e64-61ec-45ce-adb0-313af7540fd5","channel":"DEV","action":"deploy","release":"B","revision":0,"devices":["alpha"],"reason":"old"}"#;
        let mut change: Change = serde_json::from_str(old)?;
        db.0.execute(
            "INSERT INTO agent_changes(request_id,actor,channel,release,at_ms,change_json)
             VALUES(?1,'dev','DEV','B',0,?2)",
            params![change.request_id.to_string(), old],
        )?;
        assert!(!change.required);
        assert!(!db.policy("alpha")?.required);
        assert_eq!(db.commit_change("dev", &change)?, Some((1, false)));
        change.required = true;
        assert_eq!(db.commit_change("dev", &change)?, None);
        assert_eq!(db.policy("alpha")?.revision, 1);

        change.request_id = Uuid::new_v4();
        change.revision = 1;
        assert_eq!(db.commit_change("dev", &change)?, Some((2, true)));
        assert_eq!(db.commit_change("dev", &change)?, Some((2, false)));
        change.required = false;
        assert_eq!(db.commit_change("dev", &change)?, None);
        assert!(db.policy("alpha")?.required);
        enrollment(&db, "late", "DEV")?;
        assert!(!db.policy("late")?.required);

        let history = db.deployment_history()?;
        assert_eq!(history.len(), 2);
        assert_eq!(history[0]["change"]["required"], true);
        assert_eq!(history[1]["change"]["required"], false);
        assert!(db.latest("DEV")?.required);
        assert!(!db.latest("QA")?.required);
        Ok(())
    }

    #[test]
    fn status_only_refresh_keeps_the_last_acknowledged_policy() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enable_deployments()?;
        let mut report = enrollment(&db, "alpha", "DEV")?;
        let (next, _) = db.commit_change("dev", &deploy("DEV", "alpha"))?.unwrap();
        db.0.execute("UPDATE agent_reports SET at_ms=0", [])?;
        report.counter += 1;
        assert!(db.refresh_report(&report)?);
        assert!(!db.refresh_report(&report)?);
        report.counter += 1;
        report.revision = next;
        assert!(!db.refresh_report(&report)?);
        report.revision = 0;
        report.channel = "QA".into();
        assert!(!db.refresh_report(&report)?);
        report.channel = "DEV".into();
        report.running = Some("B".into());
        assert!(!db.refresh_report(&report)?);
        report.running = Some("A".into());
        report.state = "verified".into();
        assert!(!db.refresh_report(&report)?);
        assert!(db.0.query_row(
            "SELECT counter=2 AND revision=0 AND at_ms>0 AND running='A' AND state='ready'
             FROM agent_reports WHERE device='alpha'",
            [],
            |r| r.get::<_, bool>(0),
        )?);
        assert_eq!(db.policy("alpha")?.revision, next);
        report.state = "busy".into();
        assert!(db.report(&report)?);
        report.counter += 1;
        assert!(!db.refresh_report(&report)?);
        report.device_id = "unregistered".into();
        report.state = "ready".into();
        assert!(!db.refresh_report(&report)?);
        Ok(())
    }

    #[test]
    fn promotion_is_gated_and_new_pcs_need_a_new_preview() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enable_deployments()?;
        let mut report = enrollment(&db, "alpha", "DEV")?;
        enrollment(&db, "beta", "QA")?;
        let qa = deploy("QA", "beta");
        let dev = deploy("DEV", "alpha");
        assert_eq!(db.commit_change("qa", &qa)?, None);
        let (first, _) = db.commit_change("dev", &dev)?.unwrap();
        assert_eq!(db.policy("alpha")?.release.as_deref(), Some("B"));
        assert_eq!(db.policy("beta")?.revision, 0);
        assert_eq!(db.commit_change("dev", &dev)?, Some((first, false)));
        assert_eq!(db.commit_change("other", &dev)?, None);
        assert_eq!(db.commit_change("qa", &qa)?, None);
        db.confirm_build("DEV", "B")?;
        assert!(db.commit_change("qa", &qa)?.is_some());
        assert_eq!(db.policy("beta")?.release.as_deref(), Some("B"));
        report.counter = 3;
        report.revision = first;
        assert!(db.report(&report)?);
        report.counter = 2;
        assert!(!db.report(&report)?);
        report.counter = 4;
        report.channel = "QA".into();
        assert!(!db.report(&report)?);
        enrollment(&db, "gamma", "DEV")?;
        assert_eq!(db.policy("gamma")?.release, None);
        let mut stop = Change {
            request_id: Uuid::new_v4(),
            action: "stop".into(),
            release: None,
            revision: first,
            ..dev
        };
        assert_eq!(db.commit_change("ops", &stop)?, None);
        stop.devices.push("gamma".into());
        assert!(db.commit_change("ops", &stop)?.is_some());
        assert_eq!(db.policy("alpha")?.release, None);
        assert_eq!(db.policy("beta")?.release.as_deref(), Some("B"));
        Ok(())
    }

    #[test]
    fn failed_audit_cannot_change_policy_or_reuse_a_build_id() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        db.enable_deployments()?;
        enrollment(&db, "alpha", "DEV")?;
        db.pin_build("A", "one")?;
        assert!(db.pin_build("A", "two").is_err());
        db.0.execute_batch(
            "CREATE TRIGGER failed_audit BEFORE INSERT ON agent_changes
            BEGIN SELECT RAISE(ABORT, 'storage failure'); END;",
        )?;
        assert!(db.commit_change("dev", &deploy("DEV", "alpha")).is_err());
        assert_eq!(db.policy("alpha")?.revision, 0);
        Ok(())
    }
}
