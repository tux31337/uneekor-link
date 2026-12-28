use super::*;
use std::collections::BTreeMap;

#[derive(Clone)]
pub(super) struct Monitor {
    client: reqwest::Client,
    health: String,
    started: Instant,
    certificate_expires_ms: Option<i64>,
}

impl Monitor {
    pub(super) fn new(port: u16) -> anyhow::Result<Self> {
        Ok(Self {
            client: reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(1))
                .build()?,
            health: format!("http://127.0.0.1:{port}/healthz"),
            started: Instant::now(),
            certificate_expires_ms: env::var("LINK_ADMIN_TEST_CERT_EXPIRES_MS")
                .ok()
                .and_then(|s| s.parse().ok())
                .filter(|ms| (1..=253_402_300_799_999).contains(ms)),
        })
    }

    async fn health_status(&self) -> Option<u16> {
        let response = self.client.get(&self.health).send().await.ok()?;
        Some(response.status().as_u16())
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Interval {
    bucket: Option<Bucket>,
}

#[derive(serde::Deserialize)]
enum Bucket {
    #[serde(rename = "10s")]
    Seconds,
    #[serde(rename = "5m")]
    Minutes,
}

async fn connections(reader: &Reader) -> ApiResult<Value> {
    let (db, live) = reader
        .registration_snapshot(|hub| {
            hub.sessions
                .iter()
                .filter(|(id, _)| hub.online(id))
                .map(|(id, session)| (id.clone(), session.version))
                .collect::<HashMap<_, _>>()
        })
        .await?;
    blocking_read(move || {
        let mut registered = 0;
        let mut online = 0;
        let mut protocols = BTreeMap::<u8, usize>::new();
        let mut stmt = db.prepare("SELECT device_id FROM registrations")?;
        for id in stmt.query_map([], |row| row.get::<_, String>(0))? {
            registered += 1;
            if let Some(&version) = live.get(&id?) {
                online += 1;
                *protocols.entry(version).or_default() += 1;
            }
        }
        Ok(json!({"registered":registered, "online":online, "protocols":protocols}))
    })
    .await
}

const BUCKETS: i64 = 12;

fn trend(db: &Connection, at_ms: i64, step: i64) -> anyhow::Result<Value> {
    let start = at_ms - at_ms.rem_euclid(step) - (BUCKETS - 1) * step;
    let since: i64 = db.query_row("SELECT min(at_ms) FROM events", [], |row| row.get(0))?;
    // A retry also carries the current state. Count only committed transitions,
    // preserving both the original unknown and any later recovered result.
    let buckets = rows(
        db,
        "SELECT (at_ms-?1)/?3 AS slot,
                count(http) AS responses,
                count(*) FILTER (WHERE http BETWEEN 400 AND 499) AS rejected,
                count(*) FILTER (WHERE http>=500) AS server_errors,
                count(*) FILTER (WHERE state='failed') AS failed,
                count(*) FILTER (WHERE state='expired') AS expired,
                count(*) FILTER (WHERE state='unknown') AS unknown,
                count(*) FILTER (WHERE stage='recovered') AS recovered,
                count(*) FILTER (WHERE stage='gap') AS gaps,
                count(*) FILTER (WHERE stage='collection_started') AS starts
         FROM events WHERE at_ms BETWEEN ?1 AND ?2 AND
           (http IS NOT NULL OR stage IN ('saved','recovered','expired','disconnected',
                                          'observation_timeout','gap','collection_started'))
         GROUP BY slot ORDER BY slot",
        params![start, at_ms, step],
    )?;
    let recent = rows(
        db,
        "SELECT at_ms,attempt_id,command_id,http,state,code
         FROM events WHERE at_ms BETWEEN ?1 AND ?2 AND
           (http>=400 OR (stage IN ('saved','recovered','expired','disconnected','observation_timeout')
                           AND state IN ('failed','expired','unknown')))
         ORDER BY at_ms DESC, seq DESC LIMIT 5",
        params![start, at_ms],
    )?;
    Ok(json!({
        "since_ms":since, "start_ms":start, "step_ms":step, "slots":BUCKETS,
        "buckets":buckets, "recent":recent
    }))
}

pub(super) async fn report(
    State(reader): State<Reader>,
    Query(interval): Query<Interval>,
) -> Json<Value> {
    let step = match interval.bucket.unwrap_or(Bucket::Seconds) {
        Bucket::Seconds => 10_000,
        Bucket::Minutes => 300_000,
    };
    let at_ms = now_ms();
    // Keep each check independent. An unreadable diagnostics DB must not look
    // like an error-free run or hide a responding application listener.
    let (health, pcs, history) = tokio::join!(
        reader.system.health_status(),
        connections(&reader),
        reader.query(reader.path.clone(), move |db, _| trend(db, at_ms, step))
    );
    Json(json!({
        "environment": if reader.seoul { "seoul-dev" } else { "local-trial" },
        "trial": (!reader.seoul).then(||reader.app.log.alias("Trial", "shared-pc")),
        "at_ms": at_ms, "version": env!("CARGO_PKG_VERSION"),
        "uptime_s":reader.system.started.elapsed().as_secs(),
        "health_http":health,
        "game_start": reader.app.game_start && !reader.app.window_controls_only,
        "game_download": reader.app.downloads.catalog,
        "chat_sync": reader.app.chat_sync,
        "report_requests": reader.app.report_requests,
        "report_relay": reader.app.report_relay().is_some(),
        "report_lookup": reader.app.report_relay().is_some() || reader.app.chat_accounts.is_some(),
        "mock_otp":reader.app.auth.controller_key().is_some(),
        "test_certificate_expires_ms":reader.system.certificate_expires_ms,
        "pcs":pcs.ok(), "trend":history.ok().map(|Json(value)| value),
        "paused":reader.app.log.0.as_ref().unwrap().paused.load(Ordering::Relaxed),
        "dropped":reader.app.log.0.as_ref().unwrap().dropped.load(Ordering::Relaxed)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trend_counts_responses_and_saved_transitions_in_their_own_slots() -> anyhow::Result<()> {
        let db = initialize(&PathBuf::from(":memory:"))?;
        db.execute_batch(
            "UPDATE events SET at_ms=110000;
             INSERT INTO events(at_ms,stage,http,command_id,state) VALUES
             (119999,'auth_rejected',401,NULL,NULL),
             (120000,'http_response',202,NULL,NULL),
             (120001,'admission_rejected',409,NULL,NULL),
             (129999,'auth_rejected',503,NULL,NULL),
             (130000,'observation_timeout',NULL,'one','unknown'),
             (130001,'retry',NULL,'one','unknown'),
             (130002,'http_response',200,NULL,NULL),
             (130003,'joined',NULL,'one','unknown'),
             (130004,'collection_started',NULL,NULL,NULL),
             (130005,'gap',NULL,NULL,NULL),
             (140000,'recovered',NULL,'one','succeeded'),
             (140001,'duplicate',NULL,'one',NULL),
             (140002,'disconnected',NULL,'two','failed'),
             (140003,'expired',NULL,'three','expired'),
             (235000,'saved',NULL,'four','failed'),
             (235001,'saved',NULL,'future','failed');",
        )?;
        let result = trend(&db, 235_000, 10_000)?;
        assert_eq!(result["start_ms"], 120_000);
        assert_eq!(result["since_ms"], 110_000);
        let buckets = result["buckets"].as_array().unwrap();
        assert_eq!(buckets.len(), 4);
        assert_eq!(buckets[0]["responses"], 3);
        assert_eq!(buckets[0]["rejected"], 1);
        assert_eq!(buckets[0]["server_errors"], 1);
        assert_eq!(buckets[1]["unknown"], 1);
        assert_eq!(buckets[1]["responses"], 1);
        assert_eq!(buckets[1]["starts"], 1);
        assert_eq!(buckets[1]["gaps"], 1);
        assert_eq!(buckets[2]["recovered"], 1);
        assert_eq!(buckets[2]["failed"], 1);
        assert_eq!(buckets[2]["expired"], 1);
        assert_eq!(buckets[3]["slot"], 11);
        assert_eq!(buckets[3]["failed"], 1);
        let recent = result["recent"].as_array().unwrap();
        assert_eq!(recent.len(), 5);
        assert_eq!(recent[0]["command_id"], "four");
        assert_eq!(recent[3]["command_id"], "one");
        assert_eq!(recent[4]["http"], 503);
        Ok(())
    }

    #[test]
    fn empty_collection_and_unavailable_history_are_distinct() -> anyhow::Result<()> {
        let db = initialize(&PathBuf::from(":memory:"))?;
        db.execute("UPDATE events SET at_ms=3599999", [])?;
        let result = trend(&db, 3_600_000, 300_000)?;
        assert_eq!(result["recent"], json!([]));
        assert_eq!(result["buckets"][0]["slot"], 10);
        assert_eq!(result["buckets"][0]["responses"], 0);
        db.execute("DROP TABLE events", [])?;
        assert!(trend(&db, 3_600_000, 300_000).is_err());
        Ok(())
    }
}
