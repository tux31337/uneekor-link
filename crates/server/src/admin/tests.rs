use super::*;
use link_protocol::{AgentResult, DEV_DEVICE, OBSERVATION_TIMEOUT_MS};
use store::{Store, DEV_OWNER};

fn simulated(log: Log) -> anyhow::Result<Store> {
    let mut db = Store::open(Connection::open_in_memory()?, Some(AgentMode::Simulator))?;
    db.set_log(log);
    Ok(db)
}

fn open(db: &mut Store, key: Uuid) -> anyhow::Result<Command> {
    let (cmd, fresh) = db
        .accept(DEV_OWNER, DEV_DEVICE, key, Action::LauncherOpen, 0)?
        .unwrap();
    assert!(fresh);
    Ok(cmd)
}

#[test]
fn diagnosis_distinguishes_expiry_timeout_and_late_duplicate() -> anyhow::Result<()> {
    let (log, events) = Log::channel("test", 16, None);
    let mut db = simulated(log)?;
    let first = open(&mut db, Uuid::new_v4())?;
    assert!(db
        .grant(DEV_DEVICE, &first.id, first.start_by_ms)?
        .is_none());
    let cmd = open(&mut db, Uuid::new_v4())?;
    db.grant(DEV_DEVICE, &cmd.id, 1)?;
    db.recover(1 + OBSERVATION_TIMEOUT_MS, |_| true)?;
    let report = AgentResult::SimulatedWindowVisible { observed_at_ms: 3 };
    for offset in [2, 3] {
        db.finish(DEV_DEVICE, &cmd.id, report, OBSERVATION_TIMEOUT_MS + offset)?;
    }
    let events: Vec<_> = events.try_iter().collect();
    assert_eq!(
        events.iter().map(|e| e.stage).collect::<Vec<_>>(),
        [
            "expired",
            "granted",
            "observation_timeout",
            "finished",
            "recovered",
            "finished",
            "duplicate"
        ]
    );
    assert_eq!(events[0].state, Some(CommandState::Expired));
    assert_eq!(events[2].state, Some(CommandState::Unknown));
    assert_eq!(events[4].observed_at_ms, Some(3));
    assert_eq!(events[4].state, Some(CommandState::Succeeded));
    Ok(())
}

#[test]
fn full_or_closed_queue_cannot_undo_permissions_or_results() -> anyhow::Result<()> {
    for closed in [false, true] {
        let (log, rx) = Log::channel("test", 1, None);
        let _reader = (!closed).then_some(rx);
        let mut db = simulated(log.clone())?;
        let key = Uuid::new_v4();
        let cmd = open(&mut db, key)?;
        assert!(db.grant(DEV_DEVICE, &cmd.id, 1)?.is_some());
        assert!(db.grant(DEV_DEVICE, &cmd.id, 2)?.is_none());
        db.started(DEV_DEVICE, &cmd.id, 3)?;
        let proof = AgentResult::SimulatedWindowVisible { observed_at_ms: 4 };
        db.finish(DEV_DEVICE, &cmd.id, proof, 5)?;
        db.finish(DEV_DEVICE, &cmd.id, proof, 6)?;
        let stored = db.prior_request(DEV_OWNER, key)?.unwrap();
        assert_eq!(stored.id, cmd.id);
        assert_eq!(stored.state, CommandState::Succeeded);
        assert_eq!(stored.updated_at_ms, 5);
        assert!(log.0.unwrap().dropped.load(Ordering::Relaxed) > 0);
    }
    Ok(())
}

#[test]
fn idle_timeout_removes_one_session_and_records_one_reason() -> anyhow::Result<()> {
    let (log, events) = Log::channel("test", 8, Some(Uuid::new_v4()));
    let id = Uuid::new_v4();
    let session = Session {
        management: Default::default(),
        downloads: None,
        id,
        owner: DEV_OWNER.into(),
        version: WINDOW_STATUS_VERSION,
        actions: &[],
        monitor: None,
        window: None,
        last_seen: Instant::now() - Duration::from_secs(OFFLINE_SECS),
        launcher: None,
        pending_start: None,
        #[cfg(debug_assertions)]
        game_trial: None,
        software: Default::default(),
        outbound: mpsc::channel(1).0,
        policy_changes: None,
        _cancel: tokio::sync::oneshot::channel().0,
    };
    log.connected(id, DEV_DEVICE, session.version);
    let mut hub = Hub {
        store: simulated(log)?,
        sessions: HashMap::from([(DEV_DEVICE.into(), session)]),
        updates: Default::default(),
        pairings: Default::default(),
        registrations: Default::default(),
        shared: Default::default(),
    };
    hub.maintain(now_ms())?;
    hub.maintain(now_ms())?;
    assert!(hub.sessions.is_empty());
    let records: Vec<_> = events.try_iter().collect();
    assert_eq!(records.len(), 2);
    assert_eq!(records[0].session, records[1].session);
    assert_eq!(records[1].error, Some("timeout"));
    Ok(())
}
