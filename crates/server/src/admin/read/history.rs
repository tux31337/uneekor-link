use super::*;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Search {
    minutes: Option<u32>,
    until: Option<i64>,
    before: Option<i64>,
    q: Option<String>,
    state: Option<String>,
    hide: Option<bool>,
}

pub(super) async fn search(
    State(r): State<Reader>,
    Query(q): Query<Search>,
) -> ApiResult<Json<Value>> {
    let minutes = q.minutes.unwrap_or(30);
    let now = now_ms();
    let until = q.until.unwrap_or(now).min(now);
    if !(1..=10080).contains(&minutes)
        || until < 0
        || q.q.as_ref().is_some_and(|v| v.chars().count() > 100)
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "invalid_range"));
    }
    r.query(r.path.clone(), move |db, log| {
        let (cursor,since,gaps,pruned): (i64,i64,i64,bool) = db.query_row(
            "SELECT (SELECT max(seq) FROM events), (SELECT min(at_ms) FROM events),
              (SELECT count(*) FROM events WHERE stage='gap'),
              EXISTS(SELECT 1 FROM events WHERE stage='pruned')", [],
            |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)))?;
        let from = until - i64::from(minutes) * 60_000;
        let restarted = db.prepare(
            "SELECT 1 FROM events WHERE stage='collection_started' AND at_ms>?1 AND at_ms<=?2"
        )?.exists(params![from.max(since),until])?;
        // Page by the HTTP arrival sequence, even if the linked command changed later.
        let mut requests = rows(db,
            "WITH requests AS (
                SELECT h.seq,h.attempt_id,h.at_ms,max(e.command_id) AS command_id,
                  max(e.device_id) AS device_id,max(e.action) AS action,max(e.account) AS account,
                  max(e.phone) AS phone,max(e.version) AS version,max(e.http) AS http,
                  max(CASE WHEN e.http>=400 THEN e.code END) AS error,
                  max(CASE WHEN e.stage IN ('new','joined','retry') THEN e.stage END) AS kind
                FROM events h JOIN events e ON e.attempt_id=h.attempt_id
                WHERE h.stage='http_request' AND h.at_ms BETWEEN ?1 AND ?2 AND h.seq<?3
                GROUP BY h.seq
             ), results AS (
                SELECT r.seq,r.attempt_id,r.at_ms,r.command_id,r.device_id,r.action,r.account,r.phone,r.version,r.http,
                  coalesce(r.kind,CASE WHEN r.http>=400 THEN 'rejected' ELSE 'pending' END) AS kind,
                  CASE WHEN r.http>=400 THEN 'rejected' ELSE coalesce(s.state,'pending') END AS state,
                  coalesce(r.error,s.code) AS code
                FROM requests r LEFT JOIN events s ON s.seq=(
                  SELECT max(seq) FROM events WHERE command_id=r.command_id AND state IS NOT NULL)
             )
             SELECT * FROM results WHERE (?4='' OR state=?4) AND (?5=0 OR coalesce(action,'') NOT LIKE '%.status')
             AND (?6='' OR instr(lower(concat_ws(' ',attempt_id,command_id,device_id,action,account,phone,code,http)),lower(?6)))
             ORDER BY seq DESC LIMIT 101",
            params![from,until,q.before.unwrap_or(i64::MAX),q.state.unwrap_or_default(),
                q.hide.unwrap_or(false),q.q.unwrap_or_default()])?;
        let more = requests.len()>100;
        requests.truncate(100);
        let writer = log.0.as_ref().unwrap();
        Ok(json!({"cursor":cursor, "since":since, "until":until, "from":from, "more":more,
            "pruned":pruned, "restarted":restarted, "gaps":gaps, "dropped":writer.dropped.load(Ordering::Relaxed),
            "paused":writer.paused.load(Ordering::Relaxed),
            "reset":true, "attempts":requests,"previous":[]}))
    }).await
}

pub(super) async fn connections(
    State(r): State<Reader>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    let device = id.to_string();
    let live = r
        .app
        .with_hub(move |hub| {
            Ok(hub
                .sessions
                .get(&device)
                .and_then(|s| hub.store.log().session_alias(s.id)))
        })
        .await?;
    r.query(r.path.clone(), move |db,log| {
        let sessions = rows(db,
            "SELECT session,boot,version,opened_ms,last_ms,closed_ms,
              coalesce(reason,CASE WHEN boot=?2 AND session=?3 THEN 'online' ELSE 'unknown' END) AS reason
             FROM connections WHERE device_id=?1 ORDER BY opened_ms DESC,rowid DESC LIMIT 100",
             params![id.to_string(), log.boot().map(|id|id.to_string()), live])?;
        Ok(json!({"sessions":sessions}))
    }).await
}

pub(super) async fn subscriptions(
    State(r): State<Reader>,
    Path(account): Path<String>,
) -> ApiResult<Json<Value>> {
    validate_account(&account)?;
    r.query(r.path.clone(), move |db, log| {
        let sessions = rows(
            db,
            "SELECT session,boot,version,opened_ms,last_ms,closed_ms,
              coalesce(reason,CASE WHEN boot=?2 THEN 'no_close' ELSE 'unknown' END) AS reason
             FROM connections WHERE account=?1 ORDER BY opened_ms DESC,rowid DESC LIMIT 100",
            params![account, log.boot().map(|id| id.to_string())],
        )?;
        Ok(json!({"sessions":sessions}))
    })
    .await
}

pub(super) async fn summary(
    State(r): State<Reader>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Value>> {
    r.query(r.path.clone(), move |db, log| {
        let Some((at, command)) = db.query_row(
            "SELECT min(at_ms), max(command_id) FROM events WHERE attempt_id=?1 HAVING count(*)>0",
            [id.to_string()],
            |row| Ok((row.get::<_,i64>(0)?, row.get::<_,Option<String>>(1)?)),
        ).optional()? else { return Ok(None) };
        let history = events(db, Some(id.to_string()), command.clone())?;
        let stages: Vec<_> = history["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|event| {
                json!({
                    "at_ms":event["at_ms"], "stage":event["stage"], "code":event["code"]
                })
            })
            .collect();
        Ok(Some(
            json!({"environment":"seoul-dev","at_ms":at,"command":command.map(|s|log.alias("C",&s)),
            "stages":stages}),
        ))
    })
    .await?
    .0
    .map(Json)
    .ok_or_else(ApiError::not_found)
}
