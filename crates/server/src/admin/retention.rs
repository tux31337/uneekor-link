//! Maintenance runs only on the private diagnostics writer. Never open the command DB here.
use super::*;
use std::path::Path;

const WEEK_MS: i64 = 7 * 86_400_000;
const MIB: u64 = 1024 * 1024;
const MAX_BYTES: u64 = 256 * MIB;
const HEADROOM: u64 = 32 * MIB;
const FREE_RESERVE: u64 = 512 * MIB;

#[cfg(windows)]
fn available(dir: &Path) -> std::io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let path: Vec<u16> = dir.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0;
    // The directory is NUL-terminated and the only requested output is a live u64.
    if unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut free,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error());
    }
    Ok(free)
}

#[cfg(unix)]
fn available(dir: &Path) -> std::io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes())?;
    let mut stat = std::mem::MaybeUninit::uninit();
    // statvfs initializes the output only on success. Count blocks available to this user.
    if unsafe { libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let stat = unsafe { stat.assume_init() };
    Ok((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

pub(super) fn check_space(path: &Path) -> anyhow::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    ensure!(available(parent)? >= FREE_RESERVE, "storage reserve");
    Ok(())
}

fn usage(path: &Path) -> std::io::Result<u64> {
    let mut bytes = fs::metadata(path)?.len();
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut file = path.as_os_str().to_owned();
        file.push(suffix);
        match fs::metadata(file) {
            Ok(meta) => bytes = bytes.saturating_add(meta.len()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
            Err(err) => return Err(err),
        }
    }
    Ok(bytes)
}

fn prune(db: &mut Connection, cutoff: i64, boot: &str) -> anyhow::Result<bool> {
    let tx = db.transaction()?;
    let count = tx.execute("DELETE FROM events WHERE at_ms < ?1", [cutoff])?
        + tx.execute(
            "DELETE FROM connections WHERE last_ms < ?1 AND coalesce(closed_ms,last_ms) < ?1
                      AND (closed_ms IS NOT NULL OR boot<>?2)",
            rusqlite::params![cutoff, boot],
        )?;
    if count > 0 {
        Event::new("pruned").insert(&tx)?;
    }
    tx.commit()?;
    Ok(count > 0)
}

pub(super) fn maintain(db: &mut Connection, path: &Path, boot: Uuid) -> anyhow::Result<()> {
    check_space(path)?;
    trim(db, path, boot, MAX_BYTES - HEADROOM)
}

fn trim(db: &mut Connection, path: &Path, boot: Uuid, threshold: u64) -> anyhow::Result<()> {
    let boot = boot.to_string();
    let cutoff = now_ms() - WEEK_MS;
    prune(db, cutoff, &boot)?;
    if usage(path)? < threshold {
        return Ok(());
    }
    // A long-lived reader can pin WAL pages. Stop writing if checkpointing
    // cannot reclaim them, instead of repeatedly deleting live history.
    let busy: i64 = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
    ensure!(busy == 0, "checkpoint busy");
    if usage(path)? >= threshold {
        let cutoff: i64 = db.query_row(
            "SELECT max(t) FROM (SELECT at_ms AS t FROM events UNION ALL
                 SELECT coalesce(closed_ms,last_ms) FROM connections WHERE closed_ms IS NOT NULL OR boot<>?1
                 ORDER BY t LIMIT 8192)", [&boot],|r|r.get(0))?;
        ensure!(
            prune(db, cutoff.saturating_add(1), &boot)?,
            "no reclaimable history"
        );
        db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")?;
    }
    ensure!(usage(path)? < threshold + HEADROOM / 2, "diagnostics full");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn storage_pressure_trims_old_records_and_counts_wal() -> anyhow::Result<()> {
        let path = env::temp_dir().join(format!("link-{}.sqlite3", Uuid::new_v4()));
        let mut db = initialize(&path)?;
        let now = now_ms();
        db.execute(
            "WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<8400)
                    INSERT INTO events(at_ms,stage) SELECT ?1 - i,'http_request' FROM n",
            [now],
        )?;
        assert!(usage(&path)? > fs::metadata(&path)?.len());
        trim(&mut db, &path, Uuid::new_v4(), 64 * 1024)?;
        let oldest: i64 = db.query_row("SELECT min(at_ms) FROM events", [], |r| r.get(0))?;
        assert!(oldest > now - 8400);
        assert!(db
            .prepare("SELECT 1 FROM events WHERE stage='http_request'")?
            .exists([])?);
        drop(db);
        fs::remove_file(path)?;
        Ok(())
    }

    #[test]
    fn cutoff_keeps_boundary_and_open_sessions_only_for_this_boot() -> anyhow::Result<()> {
        let mut db = initialize(&PathBuf::from(":memory:"))?;
        db.execute_batch(
            "INSERT INTO events(at_ms,stage) VALUES (9,'expired'),(10,'saved');
            INSERT INTO connections(session,boot,version,opened_ms,last_ms,closed_ms) VALUES
            ('old','previous',7,1,9,NULL),('live','now',7,2,9,NULL),
            ('closed','now',7,3,5,9),('boundary','previous',7,4,6,10);",
        )?;
        assert!(prune(&mut db, 10, "now")?);
        assert!(!prune(&mut db, 10, "now")?);
        let sessions: String = db.query_row(
            "SELECT group_concat(session,',' ORDER BY session) FROM connections",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(sessions, "boundary,live");
        assert!(!db
            .prepare("SELECT 1 FROM events WHERE at_ms < 10")?
            .exists([])?);
        assert!(db
            .prepare("SELECT 1 FROM events WHERE stage='pruned'")?
            .exists([])?);
        Ok(())
    }
}
