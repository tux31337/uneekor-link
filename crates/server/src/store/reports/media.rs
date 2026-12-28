use super::*;
use axum::body::Bytes;
use axum::extract::{FromRequest, Request};
use reqwest::multipart::{Form, Part};
use std::collections::HashSet;

pub(super) const MAX_BYTES: usize = 5000 * 1024;

pub(super) struct File {
    shot: String,
    pub endpoint: &'static str,
    field: String,
    digest: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    model_id: Option<u16>,
    files: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    kind: String,
    sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PowerUMedia {
    files: Vec<PartSpec>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PartSpec {
    endpoint: String,
    field: String,
    sha256: String,
}

fn frame(field: &str, prefix: &str) -> bool {
    field
        .strip_prefix(prefix)
        .is_some_and(|n| n.len() == 2 && n.bytes().all(|b| b.is_ascii_digit()) && n <= "34")
}

// Accept only the fixed routes and multipart names from the upload API.
// The actual URL and shot ID always come from the relay.
pub(super) fn power_u(shot: &str, value: Value, out: &mut Vec<File>) -> Option<()> {
    let media: PowerUMedia = serde_json::from_value(value).ok()?;
    if !(1..=38).contains(&media.files.len()) {
        return None;
    }
    let mut camera = None;
    let mut seen = HashSet::new();
    for part in media.files {
        let field = part.field;
        let endpoint = match part.endpoint.as_str() {
            "images" if field == "ballimpact" || frame(&field, "topview") => "images",
            "images/mini" if field == "ballimpact" || frame(&field, "sideview") => "images/mini",
            "videos" if matches!(field.as_str(), "left" | "right") => "videos",
            _ => return None,
        };
        if endpoint != "videos" && *camera.get_or_insert(endpoint) != endpoint {
            return None;
        }
        let digest = data_encoding::HEXLOWER
            .decode(part.sha256.as_bytes())
            .ok()?;
        if digest.len() != 32 || !seen.insert(field.clone()) {
            return None;
        }
        out.push(File {
            shot: shot.to_owned(),
            endpoint,
            field,
            digest,
        });
    }
    Some(())
}

// The mobile player uses the same model groups. A left-handed player or a
// display flip does not change which camera recorded the shot.
pub(super) fn plan(shot: u64, value: &Value, out: &mut Vec<File>) -> Option<Option<u16>> {
    let media: Manifest = serde_json::from_value(value.clone()).ok()?;
    let camera = match media.model_id {
        Some(5010 | 4221 | 4222 | 4211 | 4212 | 4251) => Some(("images/mini", "sideview")),
        Some(3 | 15 | 4110 | 4410 | 4520) => Some(("images", "topview")),
        None => None,
        _ => return None,
    };
    if !(1..=38).contains(&media.files.len()) {
        return None;
    }
    let mut seen = HashSet::new();
    for entry in media.files {
        let (endpoint, field) = match entry.kind.as_str() {
            "left" | "right" => ("videos", entry.kind),
            "impact" => (camera?.0, "ballimpact".into()),
            kind => {
                let (path, prefix) = camera?;
                let index = kind.strip_prefix("club")?;
                if index.len() != 2 || !index.bytes().all(|b| b.is_ascii_digit()) || index > "34" {
                    return None;
                }
                (path, format!("{prefix}{index}"))
            }
        };
        let digest = data_encoding::HEXLOWER
            .decode(entry.sha256.as_bytes())
            .ok()?;
        if digest.len() != 32 || !seen.insert(field.clone()) {
            return None;
        }
        out.push(File {
            shot: shot.to_string(),
            endpoint,
            field,
            digest,
        });
    }
    Some(media.model_id)
}

pub(super) fn init(db: &Connection) -> anyhow::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS report_files(
        job_id TEXT NOT NULL REFERENCES report_jobs(id) ON DELETE CASCADE,
        file_id INTEGER NOT NULL, shot TEXT NOT NULL, endpoint TEXT NOT NULL, field TEXT NOT NULL,
        digest BLOB NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
        PRIMARY KEY(job_id,file_id));
        CREATE INDEX IF NOT EXISTS report_pending ON report_files(job_id,state,file_id);",
    )?;
    Ok(())
}

pub(super) fn reserve(db: &Connection, job: &str, files: &[File]) -> ApiResult<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut insert = db.prepare(
        "INSERT INTO report_files(job_id,file_id,shot,endpoint,field,digest) VALUES(?,?,?,?,?,?)",
    )?;
    for (i, file) in files.iter().enumerate() {
        insert.execute(params![
            job,
            i,
            file.shot,
            file.endpoint,
            file.field,
            file.digest
        ])?;
    }
    Ok(())
}

fn next_pending(db: &Connection, id: &str) -> ApiResult<Option<usize>> {
    Ok(db.query_row(
        "SELECT min(file_id) FROM report_files WHERE job_id=? AND state='pending'",
        [id],
        |r| r.get(0),
    )?)
}

pub(super) fn control(
    db: &Connection,
    owner: &str,
    mut job: Job,
    action: &str,
) -> ApiResult<Response> {
    let tx = db.unchecked_transaction()?;
    let files = job.progress.files.as_mut().ok_or_else(ApiError::internal)?;
    let next = match (action, job.state.as_str()) {
        ("stop", "files") => "paused",
        ("stop", "sending") => "stopping",
        ("resume", "paused" | "auth_required") => "files",
        ("resume", "partial") => {
            tx.execute(
                "UPDATE report_files SET state='pending' WHERE job_id=? AND state='failed'",
                [&job.id],
            )?;
            files.failed = 0;
            files.next = next_pending(&tx, &job.id)?;
            "files"
        }
        ("finish", "partial" | "paused" | "auth_required" | "files") => {
            files.next = None;
            "done"
        }
        ("stop" | "resume" | "finish", _) => return Ok(response(StatusCode::OK, job.view())),
        _ => return Err(ApiError::not_found()),
    };
    job.state = next.into();
    save_progress(&tx, owner, &job.id, next, &job.progress)?;
    tx.commit()?;
    Ok(response(StatusCode::OK, job.view()))
}

struct Target {
    shot: String,
    endpoint: String,
    field: String,
    digest: Vec<u8>,
}

enum Admission {
    Send(Target),
    Existing(Value),
}

fn begin(db: &Connection, owner: &str, id: &str, index: usize) -> ApiResult<Admission> {
    let job = Job::read(db, owner, id)?;
    let files = job
        .progress
        .files
        .as_ref()
        .filter(|f| index < f.total)
        .ok_or_else(ApiError::not_found)?;
    if job.state == "done" {
        return Ok(Admission::Existing(job.view()));
    }
    if job.progress.sent != job.progress.total {
        return Err(ApiError::new(StatusCode::CONFLICT, "files_not_ready"));
    }
    let (source, endpoint, field, digest, state): (String, String, String, Vec<u8>, String) = db
        .query_row(
        "SELECT shot,endpoint,field,digest,state FROM report_files WHERE job_id=? AND file_id=?",
        (id, index),
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    )?;
    if state != "pending"
        || (files.next == Some(index) && matches!(job.state.as_str(), "sending" | "stopping"))
    {
        return Ok(Admission::Existing(job.view()));
    }
    if job.state != "files" || files.next != Some(index) {
        return Err(ApiError::new(StatusCode::CONFLICT, "files_not_ready"));
    }
    let shot = job
        .progress
        .shots
        .get(&source)
        .ok_or_else(ApiError::internal)?
        .clone();
    db.execute("UPDATE report_jobs SET status='sending' WHERE id=?", [id])?;
    Ok(Admission::Send(Target {
        shot,
        endpoint,
        field,
        digest,
    }))
}

fn format(video: bool, data: &[u8]) -> Option<(&'static str, &'static str)> {
    if video {
        // HEIC and QuickTime files also start with an ISO BMFF file type box.
        let size = u32::from_be_bytes(data.get(..4)?.try_into().ok()?) as usize;
        if size < 16 || size >= data.len() || data.get(4..8)? != b"ftyp" {
            return None;
        }
        let mp4 = |brand: &[u8]| {
            matches!(
                brand,
                b"isom" | b"mp41" | b"mp42" | b"avc1" | b"M4V " | [b'i', b's', b'o', b'2'..=b'9']
            )
        };
        return (mp4(&data[8..12]) || data[16..size].chunks_exact(4).any(mp4))
            .then_some(("mp4", "video/mp4"));
    }
    if data.len() > 5 && data.starts_with(b"\xff\xd8\xff") && data.ends_with(b"\xff\xd9") {
        Some(("jpg", "image/jpeg"))
    } else if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("png", "image/png"))
    } else if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else {
        None
    }
}

async fn send(session: &ReportSession, target: &Target, bytes: Bytes) -> Reply {
    let Some((ext, mime)) = format(target.endpoint == "videos", &bytes) else {
        return Reply::Halt("failed");
    };
    if Sha256::digest(&bytes)[..] != target.digest {
        return Reply::Halt("failed");
    }
    let len = bytes.len() as u64;
    let part = Part::stream_with_length(bytes, len).file_name(format!("{}.{ext}", target.field));
    let Ok(part) = part.mime_str(mime) else {
        return Reply::Halt("failed");
    };
    let relay = &session.relay;
    let request = relay
        .client
        .post(format!(
            "{}/shot/{}/{}",
            relay.base, target.shot, target.endpoint
        ))
        .multipart(Form::new().part(target.field.clone(), part));
    relay.execute(request, &session.login, 200).await
}

fn finish_file(
    db: &Connection,
    owner: &str,
    id: &str,
    index: usize,
    field: &str,
    reply: Reply,
) -> ApiResult<Response> {
    let tx = db.unchecked_transaction()?;
    let mut job = Job::read(&tx, owner, id)?;
    let files = job.progress.files.as_mut().ok_or_else(ApiError::internal)?;
    let next = if matches!(reply, Reply::Halt("auth_required")) {
        "auth_required"
    } else {
        // A 200 may contain only failed fields. Only acknowledge this exact part.
        let success = matches!(reply, Reply::Success(v) if v["uploaded"] == json!([field]) && v["failed"] == json!([]));
        let state = if success {
            files.sent += 1;
            "sent"
        } else {
            files.failed += 1;
            "failed"
        };
        tx.execute(
            "UPDATE report_files SET state=? WHERE job_id=? AND file_id=?",
            (state, id, index),
        )?;
        files.next = next_pending(&tx, id)?;
        if files.next.is_none() {
            if files.failed > 0 {
                "partial"
            } else {
                "done"
            }
        } else if job.state == "stopping" {
            "paused"
        } else {
            "files"
        }
    };
    job.state = next.into();
    save_progress(&tx, owner, id, next, &job.progress)?;
    tx.commit()?;
    Ok(response(StatusCode::OK, job.view()))
}

pub(super) async fn upload(
    State(app): State<App>,
    Path((id, index)): Path<(String, usize)>,
    request: Request,
) -> ApiResult<Response> {
    let session = ReportSession::open(&app, request.headers()).await?;
    if request
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        != Some("application/octet-stream")
    {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_file_type",
        ));
    }
    let bytes = Bytes::from_request(request, &app)
        .await
        .map_err(|e| ApiError::new(e.status(), "invalid_file_body"))?;
    // A dropped phone connection must not strand the reservation in 'sending'.
    tokio::spawn(async move {
        let (o, i) = (session.owner.clone(), id.clone());
        let target = match app
            .with_hub(move |h| begin(&h.store.0, &o, &i, index))
            .await?
        {
            Admission::Existing(view) => return Ok(response(StatusCode::OK, view)),
            Admission::Send(target) => target,
        };
        let reply = send(&session, &target, bytes).await;
        app.with_hub(move |h| {
            finish_file(&h.store.0, &session.owner, &id, index, &target.field, reply)
        })
        .await
    })
    .await
    .map_err(|_| ApiError::internal())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::reports::init;

    fn manifest(model: u16, kinds: &[&str]) -> Value {
        let files = kinds
            .iter()
            .map(|kind| json!({"kind":kind,"sha256":"ab".repeat(32)}))
            .collect::<Vec<_>>();
        json!({"model_id":model,"files":files})
    }

    #[test]
    fn camera_determines_both_impact_and_sequence_fields() {
        for model in [3, 15, 4110, 4410, 4520, 5010, 4221, 4222, 4211, 4212, 4251] {
            let mut files = vec![];
            let mini = matches!(model, 5010 | 4221 | 4222 | 4211 | 4212 | 4251);
            let m = manifest(model, &["impact", "club00", "club34", "left", "right"]);
            assert_eq!(plan(93, &m, &mut files), Some(Some(model)));
            assert!(files.iter().all(|f| f.shot == "93"));
            assert_eq!(files[0].field, "ballimpact");
            assert!(files[..3]
                .iter()
                .all(|f| f.endpoint == if mini { "images/mini" } else { "images" }));
            assert_eq!(
                files[1].field,
                if mini { "sideview00" } else { "topview00" }
            );
            assert_eq!(
                files[2].field,
                if mini { "sideview34" } else { "topview34" }
            );
            assert!(files[3..].iter().all(|f| f.endpoint == "videos"));
        }
    }

    #[test]
    fn invalid_files_are_refused_before_creating_a_report() {
        let mut invalid = vec![
            manifest(0, &["impact"]),
            manifest(3, &[]),
            manifest(3, &["impact", "impact"]),
        ];
        for kind in [
            "club35",
            "club1",
            "club-1",
            "club+1",
            "sideview01",
            "ballimpact",
            "front",
            "left.mp4",
            "../right",
        ] {
            invalid.push(manifest(5010, &[kind]));
        }
        for field in ["url", "field", "shot_id", "path"] {
            let mut m = manifest(3, &["impact"]);
            m["files"][0][field] = json!("other");
            invalid.push(m);
        }
        let mut m = manifest(3, &["impact"]);
        m["files"][0]["sha256"] = json!("ab");
        invalid.push(m);
        for value in invalid {
            assert!(plan(1, &value, &mut vec![]).is_none());
        }
        assert!(format(false, b"not an image").is_none());
        assert!(format(true, b"\xff\xd8\xff\xd9").is_none());
        assert!(format(false, b"\xff\xd8\xff\xd9").is_none());
        assert!(format(true, b"\0\0\0\x10ftypheic\0\0\0\0data").is_none());
        assert!(format(true, b"\0\0\0\x10ftypqt  \0\0\0\0data").is_none());
        assert!(format(true, b"\0\0\0\x20ftypisom\0\0\0\0data").is_none());
        assert!(format(true, b"\0\0\0\x10ftypmp42\0\0\0\0data").is_some());
    }

    #[test]
    fn a_crash_in_a_file_never_restarts_metric_posts() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        let mut files = vec![];
        plan(1, &manifest(3, &["impact", "club00"]), &mut files).unwrap();
        let payload = mapping::Plan {
            key: "k".into(),
            report: json!({"name":"n"}),
            user_info: Default::default(),
            total: 1,
            groups: vec![],
            files,
        };
        let (mut job, _) = admit(&db, "a", &payload, &[1], false).unwrap();
        let id = &job.id;
        db.execute("UPDATE report_jobs SET status='sending'", [])
            .unwrap();
        init(&db).unwrap();
        assert_eq!(Job::read(&db, "a", id).unwrap().state, "unknown");
        job.progress.sent = 1;
        job.progress.shots.insert("1".into(), "77".into());
        save_progress(&db, "a", id, "files", &job.progress).unwrap();
        assert!(matches!(begin(&db,"a",id,0).unwrap(),Admission::Send(t) if t.shot=="77"));
        let _ = control(&db, "a", Job::read(&db, "a", id).unwrap(), "stop").unwrap();
        let _ = finish_file(
            &db,
            "a",
            id,
            0,
            "ballimpact",
            Reply::Success(json!({"uploaded":["ballimpact"],"failed":[]})),
        )
        .unwrap();
        assert_eq!(Job::read(&db, "a", id).unwrap().state, "paused");
        let _ = control(&db, "a", Job::read(&db, "a", id).unwrap(), "resume").unwrap();
        assert!(matches!(
            begin(&db, "a", id, 1).unwrap(),
            Admission::Send(_)
        ));
        init(&db).unwrap();
        let paused = Job::read(&db, "a", id).unwrap();
        assert_eq!(paused.state, "paused");
        assert_eq!(paused.view()["files"]["next"], 1);
        let _ = control(&db, "a", paused, "resume").unwrap();
        assert!(prepare(&db, "a", id).unwrap().is_none());
        assert!(matches!(
            begin(&db, "a", id, 0).unwrap(),
            Admission::Existing(_)
        ));
        assert!(matches!(begin(&db,"a",id,1).unwrap(),Admission::Send(t) if t.field=="topview00"));
        let _ = finish_file(
            &db,
            "a",
            id,
            1,
            "topview00",
            Reply::Success(json!({"uploaded":["topview01"],"failed":[]})),
        )
        .unwrap();
        assert_eq!(Job::read(&db, "a", id).unwrap().state, "partial");
    }
}
