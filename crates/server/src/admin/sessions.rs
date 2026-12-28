use super::*;
use rusqlite::params;

impl Event {
    // Heartbeats update one row per session. They do not inflate the command timeline.
    pub(super) fn update_session(&self, db: &Connection) -> rusqlite::Result<bool> {
        let count = match self.stage {
            "connected" => db.prepare_cached(
                "INSERT INTO connections(session,boot,device_id,account,version,opened_ms,last_ms)
                 VALUES(?1,?2,?3,?4,?5,?6,?6)")?.execute(params![
                self.session, self.boot.map(|id|id.to_string()), self.device_id, self.account, self.version, self.at_ms])?,
            "seen" => db.prepare_cached(
                "UPDATE connections SET last_ms=?2 WHERE session=?1 AND closed_ms IS NULL"
            )?.execute(params![self.session,self.at_ms])?,
            "closed" => db.prepare_cached(
                "UPDATE connections SET closed_ms=?2, reason=?3 WHERE session=?1 AND closed_ms IS NULL"
            )?.execute(params![self.session,self.at_ms,self.error])?,
            _ => return Ok(false),
        };
        // A subscription may finish after its connection history was reset.
        if count == 0 && self.stage != "closed" {
            return Err(rusqlite::Error::QueryReturnedNoRows);
        }
        Ok(true)
    }
}

impl Log {
    pub(super) fn boot(&self) -> Option<Uuid> {
        self.0.as_ref()?.boot
    }

    pub(super) fn session_alias(&self, id: Uuid) -> Option<String> {
        self.boot().map(|_| self.alias("S", &id.to_string()))
    }

    pub fn connected(&self, id: Uuid, device: &str, version: u8) {
        if let Some(session) = self.session_alias(id) {
            self.emit(Event {
                session: Some(session),
                device_id: Some(device.into()),
                version: Some(version),
                ..Event::new("connected")
            });
        }
    }

    pub fn seen(&self, id: Uuid, at_ms: i64) {
        if let Some(session) = self.session_alias(id) {
            self.emit(Event {
                session: Some(session),
                at_ms,
                ..Event::new("seen")
            });
        }
    }

    pub fn closed(&self, id: Uuid, reason: &'static str) {
        if let Some(session) = self.session_alias(id) {
            self.emit(Event {
                session: Some(session),
                error: Some(reason),
                ..Event::new("closed")
            });
        }
    }

    pub fn subscribe(&self, account: &str, version: u8) -> Option<Subscription> {
        self.boot()?;
        let id = Uuid::new_v4();
        let account = self.alias("A", account);
        self.emit(Event {
            session: self.session_alias(id),
            account: Some(account.clone()),
            version: Some(version),
            ..Event::new("connected")
        });
        Some(Subscription {
            id,
            account,
            log: self.clone(),
            previous: Default::default(),
        })
    }
}

pub struct Subscription {
    id: Uuid,
    account: String,
    log: Log,
    previous: HashMap<String, (CommandState, i64)>,
}

impl Subscription {
    pub fn sent(&mut self, snapshot: &Snapshot, sent: bool) {
        if sent {
            self.log.seen(self.id, now_ms());
        }
        // An unchanged command can be included in every subsequent snapshot.
        // Keep the first send of each revision per subscription, and all failures.
        let mut next = HashMap::new();
        for cmd in &snapshot.recent_commands {
            let revision = (cmd.state, cmd.updated_at_ms);
            next.insert(cmd.id.clone(), revision);
            if !sent || self.previous.get(&cmd.id) != Some(&revision) {
                self.log.emit(Event {
                    session: self.log.session_alias(self.id),
                    account: Some(self.account.clone()),
                    command_id: Some(cmd.id.clone()),
                    device_id: Some(cmd.device_id.clone()),
                    ..Event::new(if sent {
                        "snapshot_sent"
                    } else {
                        "snapshot_failed"
                    })
                });
            }
        }
        self.previous = next;
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.log.closed(self.id, "subscription_ended");
    }
}
