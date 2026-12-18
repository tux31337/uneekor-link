use super::*;
use Operation::*;

fn actor(client: &str) -> Actor {
    Actor {
        account: "A".into(),
        client: pairing::digest(client),
    }
}

fn register() -> Operation {
    Register {
        name: "Tablet".into(),
    }
}

fn fixture() -> Result<Store> {
    let mut db = Store::open_shared(Connection::open_in_memory()?)?;
    assert!(db.claim_pc(b"pc", "Home", "A", "A***", Phone::test(b"a"), true)?);
    Ok(db)
}

fn ids(db: &Store) -> Vec<Uuid> {
    db.controllers("A", None, true).unwrap()["controllers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["id"].as_str().unwrap().parse().unwrap())
        .collect()
}

fn verifier() -> Verifier<'static> {
    static KEY: std::sync::LazyLock<hmac::Key> =
        std::sync::LazyLock::new(|| hmac::Key::new(hmac::HMAC_SHA256, &[1; 32]));
    Verifier {
        key: &KEY,
        recipient: &[2; 32],
    }
}

fn issue(db: &mut Store, who: &Actor, op: Operation, now: i64) -> Issued {
    let issued = db.issue_challenge(who, &op, verifier(), now).unwrap();
    assert!(issued.code.len() == 6 && issued.code.bytes().all(|b| b.is_ascii_digit()));
    db.finish_delivery(issued.id, true, now).unwrap();
    issued
}

fn confirm(db: &mut Store, who: &Actor, issued: &Issued, now: i64) -> ApiResult<()> {
    db.confirm_challenge(
        who,
        issued.id,
        verifier(),
        &issued.code,
        issued.token.as_deref(),
        now,
    )
    .map(|_| ())
}

#[test]
fn migrate_copies_of_017_and_018_preserves_every_grant_and_installation() -> Result<()> {
    for legacy_017 in [true, false] {
        // Construct the old schema independently, then upgrade only an offline copy.
        let original = Store::initialize(Connection::open_in_memory()?, None)?.0;
        original.execute_batch(
            "CREATE TABLE pc_installations (
                    token_hash BLOB PRIMARY KEY NOT NULL,
                    device_id TEXT UNIQUE REFERENCES devices(id), owner_hint TEXT);
                 CREATE TABLE controllers (owner TEXT PRIMARY KEY, token_hash BLOB NOT NULL UNIQUE);
                 CREATE TABLE members (
                    id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
                    account TEXT NOT NULL REFERENCES controllers(owner), hint TEXT NOT NULL,
                    approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
                    UNIQUE(device_id, account));
                 CREATE INDEX member_account ON members(account);
                 INSERT INTO controllers VALUES ('A',x'61'), ('B',x'62'), ('C',x'63');
                 INSERT INTO devices(id,owner,is_launcher) VALUES ('home','A',1),('work','B',1);
                 INSERT INTO registrations VALUES ('home','PC',x'68'), ('work','PC',x'77');
                 INSERT INTO pc_installations VALUES (x'68','home','A***'), (x'77','work','B***'),
                                                     (x'70',NULL,NULL);
                 INSERT INTO members VALUES ('approved','work','A','A***',1),
                                            ('pending','home','B','B***',0);",
        )?;
        if !legacy_017 {
            original.execute_batch(
                    "ALTER TABLE pc_installations ADD COLUMN setup_key INTEGER NOT NULL DEFAULT 0;
                     ALTER TABLE pc_installations ADD COLUMN was_unlinked INTEGER NOT NULL DEFAULT 0;
                     UPDATE pc_installations SET setup_key=1, was_unlinked=1 WHERE token_hash<>x'68';",
                )?;
        }
        let path = std::env::temp_dir().join(format!("link-{}.sqlite3", Uuid::new_v4()));
        original.execute("VACUUM INTO ?1", [path.to_str().unwrap()])?;
        // The old schema allowed orphaned owners. A failed upgrade must be wholly reversible.
        Connection::open(&path)?
            .execute("UPDATE devices SET owner='orphan' WHERE id='home'", [])?;
        assert!(Store::open_shared(Connection::open(&path)?).is_err());
        {
            let db = Connection::open(&path)?;
            assert!(db.table_exists(None, "pc_installations")?);
            assert!(!db.table_exists(None, "controller_accounts")?);
            assert!(!db.column_exists(None, "controllers", "id")?);
            assert!(db
                .prepare("SELECT 1 FROM controllers WHERE owner='A' AND token_hash=x'61'")?
                .exists([])?);
            db.execute("UPDATE devices SET owner='A' WHERE id='home'", [])?;
        }
        for _ in 0..2 {
            let db = Store::open_shared(Connection::open(&path)?)?;
            assert!(db.0.table_exists(None, "controller_accounts")?);
            assert!(!db.0.table_exists(None, "pc_installations")?);
            assert!(!db.0.prepare("PRAGMA foreign_key_check")?.exists([])?);
            for (who, token) in [("A", b"a"), ("B", b"b"), ("C", b"c")] {
                assert!(db.use_controller(who, token, "mobile")?);
                assert_eq!(
                    db.0.query_row(
                        "SELECT count(*) FROM controllers WHERE owner=?1",
                        [who],
                        |r| r.get::<_, i64>(0)
                    )?,
                    1
                );
            }
            assert_eq!(db.installation(b"h")?.unwrap().unwrap().hint, "A***");
            assert_eq!(db.identify(b"w")?.unwrap().0, "work");
            assert!(!db.was_unlinked(b"h")?);
            assert_eq!(db.was_unlinked(b"w")?, !legacy_017);
            assert!(db.installation(b"p")?.unwrap().is_none());
            assert_eq!(db.recover_setup(b"p")?, !legacy_017);
            assert!(db.owns("A", "home")? && db.owns("B", "work")?);
            assert_eq!(db.membership_id("A", "work")?.as_deref(), Some("approved"));
            assert_eq!(db.member("B", "home")?, Some(false));
            assert_eq!(db.access_list("B")?[0].id, "pending");
        }
        exercise_migrated_db(&path)?;
        std::fs::remove_file(path)?;
        assert!(original.table_exists(None, "pc_installations")?);
    }
    Ok(())
}

fn exercise_migrated_db(path: &std::path::Path) -> Result<()> {
    let mut db = Store::open_shared(Connection::open(path)?)?;
    let first = ids(&db)[0];
    let mut kept = Vec::new();
    for (client, now) in [("tablet", 0), ("spare", 60_000)] {
        let phone = actor(client);
        let add = issue(&mut db, &phone, register(), now);
        confirm(&mut db, &phone, &add, now + 1).unwrap();
        kept.push((client, pairing::digest(add.token.as_ref().unwrap())));
    }
    assert_eq!(ids(&db).len(), 3);
    let lost = actor("replacement");
    assert!(
        matches!(db.issue_challenge(&lost,&register(),verifier(),120_000),
        Err(e) if e.code=="controller_limit")
    );
    let swap = issue(
        &mut db,
        &lost,
        Replace {
            target_id: first,
            name: "Phone".into(),
        },
        120_000,
    );
    confirm(&mut db, &lost, &swap, 120_001).unwrap();
    assert!(!db.use_controller("A", b"a", "mobile")?);
    assert!(db.use_controller(
        "A",
        &pairing::digest(swap.token.as_ref().unwrap()),
        "replacement"
    )?);
    for (client, token) in kept {
        assert!(db.use_controller("A", &token, client)?);
    }
    assert_eq!(ids(&db).len(), 3);
    for (step, target_id) in ids(&db).into_iter().enumerate() {
        let now = 180_000 + step as i64 * 60_000;
        let unlink = issue(&mut db, &lost, Unlink { target_id }, now);
        assert!(unlink.token.is_none());
        confirm(&mut db, &lost, &unlink, now + 1).unwrap();
        assert_eq!(ids(&db).len(), 2 - step);
    }
    drop(db);
    let mut db = Store::open_shared(Connection::open(path)?)?;
    assert!(db.has_controller_account("A")? && ids(&db).is_empty());
    assert!(!db.claim_pc(b"p", "New", "A", "A***", Phone::test(b"a"), false)?);
    assert!(!db.request_member("home", "C", "C***", Phone::test(b"wrong"))?);
    assert!(db.owns("A", "home")?);
    assert_eq!(db.membership_id("A", "work")?.as_deref(), Some("approved"));
    assert_eq!(db.member("B", "home")?, Some(false));
    assert!(db.use_controller("B", b"b", "mobile")?);
    let back = issue(&mut db, &lost, register(), 360_000);
    confirm(&mut db, &lost, &back, 360_001).unwrap();
    assert!(db.use_controller(
        "A",
        &pairing::digest(back.token.as_ref().unwrap()),
        "replacement"
    )?);
    assert!(!db.use_controller(
        "A",
        &pairing::digest(swap.token.as_ref().unwrap()),
        "replacement"
    )?);
    assert_eq!(ids(&db).len(), 1);
    assert_eq!(db.snapshot("A", |_| false)?.devices.len(), 2);
    Ok(())
}

#[test]
fn resend_and_fifth_failure_are_account_wide_and_persistent() -> Result<()> {
    let mut db = fixture()?;
    let a = actor("new");
    let b = actor("second");
    let first = issue(&mut db, &a, register(), 0);
    for now in 1..=3 {
        let err = db
            .confirm_challenge(
                &a,
                first.id,
                verifier(),
                "wrong",
                first.token.as_deref(),
                now,
            )
            .unwrap_err();
        assert_eq!(err.code, "invalid_code");
    }
    let mut db = Store::open_shared(db.0)?;
    assert!(
        matches!(db.issue_challenge(&b,&register(),verifier(),59_999),
        Err(e) if e.code=="otp_resend_wait" && e.retry_after==Some(1))
    );
    let second = issue(&mut db, &b, register(), 60_000);
    assert_ne!(first.code, second.code);
    assert_eq!(
        confirm(&mut db, &a, &first, 60_001).unwrap_err().status,
        StatusCode::NOT_FOUND
    );
    for now in [60_002, 60_003] {
        let err = db
            .confirm_challenge(
                &b,
                second.id,
                verifier(),
                &first.code,
                second.token.as_deref(),
                now,
            )
            .unwrap_err();
        assert_eq!(
            err.code,
            if now == 60_002 {
                "invalid_code"
            } else {
                "otp_locked"
            }
        );
    }
    let mut db = Store::open_shared(db.0)?;
    let after = 60_003 + LOCK_MS;
    assert!(
        matches!(db.issue_challenge(&a,&register(),verifier(),after-1),
        Err(e) if e.code=="otp_locked" && e.retry_after==Some(1))
    );
    assert_eq!(
        confirm(&mut db, &b, &second, after - 1).unwrap_err().code,
        "otp_locked"
    );
    assert_eq!(
        confirm(&mut db, &b, &second, after).unwrap_err().code,
        "not_found"
    );
    let third = issue(&mut db, &b, register(), after);
    confirm(&mut db, &b, &third, after + 1).unwrap();
    assert_eq!(ids(&db).len(), 2);
    Ok(())
}

#[test]
fn delivery_expiry_cancellation_and_binding_never_revoke_a_phone() -> Result<()> {
    let mut db = fixture()?;
    let phone = actor("new");
    let first = ids(&db)[0];
    let replace = || Replace {
        target_id: first,
        name: "New".into(),
    };
    let failed = db
        .issue_challenge(&phone, &replace(), verifier(), 0)
        .unwrap();
    assert!(confirm(&mut db, &phone, &failed, 1).is_err());
    db.finish_delivery(failed.id, false, 2).unwrap();
    assert!(confirm(&mut db, &phone, &failed, 3).is_err());
    let cancelled = issue(&mut db, &phone, replace(), 60_000);
    assert!(db.cancel_challenge(&actor("other"), cancelled.id).is_err());
    db.cancel_challenge(&phone, cancelled.id).unwrap();
    assert!(confirm(&mut db, &phone, &cancelled, 60_001).is_err());
    let expired = issue(&mut db, &phone, replace(), 120_000);
    assert!(db.challenge_status(&phone, expired.id, 419_999).is_ok());
    assert!(confirm(&mut db, &phone, &expired, 420_000).is_err());
    let valid = issue(&mut db, &phone, replace(), 420_000);
    assert!(confirm(&mut db, &actor("wrong"), &valid, 420_001).is_err());
    assert!(db
        .confirm_challenge(&phone, valid.id, verifier(), &valid.code, None, 420_002)
        .is_err());
    assert!(db
        .confirm_challenge(
            &phone,
            valid.id,
            Verifier {
                recipient: &[3; 32],
                ..verifier()
            },
            &valid.code,
            valid.token.as_deref(),
            420_003
        )
        .is_err());
    assert!(db.use_controller("A", b"a", "mobile")?);
    assert_eq!(ids(&db), [first]);
    assert!(db.next_notification(420_004).unwrap().is_none());
    confirm(&mut db, &phone, &valid, 719_999).unwrap();
    assert!(!db.use_controller("A", b"a", "mobile")?);
    Ok(())
}

#[test]
fn commit_failure_retries_safely_and_notifies_with_one_stable_id() -> Result<()> {
    let mut db = fixture()?;
    let phone = actor("new");
    let first = ids(&db)[0];
    let swap = issue(
        &mut db,
        &phone,
        Replace {
            target_id: first,
            name: "Phone".into(),
        },
        0,
    );
    db.0.execute_batch(
        "CREATE TABLE held (id TEXT REFERENCES controllers(id) DEFERRABLE INITIALLY DEFERRED);
         INSERT INTO held SELECT id FROM controllers;",
    )?;
    assert_eq!(
        confirm(&mut db, &phone, &swap, 1).unwrap_err().status,
        StatusCode::INTERNAL_SERVER_ERROR
    );
    assert_eq!(ids(&db), [first]);
    assert_eq!(
        db.challenge_status(&phone, swap.id, 2).unwrap()["confirmed"],
        false
    );
    assert!(db.next_notification(2).unwrap().is_none());
    db.0.execute("DROP TABLE held", [])?;
    confirm(&mut db, &phone, &swap, 3).unwrap();
    let mut db = Store::open_shared(db.0)?;
    assert!(confirm(&mut db, &phone, &swap, 4).is_err());
    assert!(db.cancel_challenge(&phone, swap.id).is_err());
    let receipt = db.challenge_status(&phone, swap.id, 4).unwrap();
    assert_eq!(receipt["confirmed"], true);
    assert_eq!(receipt["controller_id"], ids(&db)[0].to_string());
    let first = db.next_notification(4).unwrap().unwrap();
    assert_eq!(first.0, swap.id.to_string());
    assert_eq!(first.1["challenge_id"], swap.id.to_string());
    assert_eq!(first.1["existing_controller_ids"], json!([]));
    assert!(db.next_notification(5).unwrap().is_none());
    assert_eq!(db.next_notification(30_004).unwrap().unwrap(), first);
    db.notification_sent(&swap.id.to_string()).unwrap();
    assert!(db.next_notification(60_005).unwrap().is_none());
    db.clean_challenges(RECEIPT_MS + 3)?;
    assert!(db
        .challenge_status(&phone, swap.id, RECEIPT_MS + 3)
        .is_err());
    Ok(())
}

#[test]
fn new_codes_do_not_cross_purposes_and_notify_only_remaining_phones() -> Result<()> {
    let mut db = fixture()?;
    let phone = actor("other");
    let first = ids(&db)[0];
    let revoke = issue(&mut db, &phone, Unlink { target_id: first }, 0);
    let add = issue(&mut db, &phone, register(), 60_000);
    assert!(confirm(&mut db, &phone, &revoke, 60_001).is_err());
    let wrong = db.confirm_challenge(
        &phone,
        add.id,
        verifier(),
        &revoke.code,
        add.token.as_deref(),
        60_002,
    );
    assert!(matches!(wrong,Err(e) if e.code=="invalid_code"));
    confirm(&mut db, &phone, &add, 60_003).unwrap();
    let (id, notice) = db.next_notification(60_004).unwrap().unwrap();
    assert_eq!(notice["existing_controller_ids"], json!([first]));
    db.notification_sent(&id).unwrap();
    let old = ids(&db)[1];
    let swap = issue(
        &mut db,
        &phone,
        Replace {
            target_id: old,
            name: "Phone".into(),
        },
        120_000,
    );
    confirm(&mut db, &phone, &swap, 120_001).unwrap();
    let (_, notice) = db.next_notification(120_002).unwrap().unwrap();
    assert_eq!(notice["existing_controller_ids"], json!([first]));
    assert_eq!(notice["operation"]["target_id"], old.to_string());
    Ok(())
}

#[test]
fn confirm_rechecks_the_target_and_remaining_capacity() -> Result<()> {
    let mut db = fixture()?;
    let who = actor("new");
    let first = ids(&db)[0];
    let unlink = issue(&mut db, &who, Unlink { target_id: first }, 0);
    db.0.execute("UPDATE controllers SET id=?1", [Uuid::new_v4().to_string()])?;
    assert!(confirm(&mut db, &who, &unlink, 1).is_err());
    let add = issue(&mut db, &who, register(), 60_000);
    db.0.execute_batch(
        "INSERT INTO controllers(id,owner,token_hash,name) VALUES ('other1','A',x'01','x'), ('other2','A',x'02','y');"
    )?;
    assert_eq!(
        confirm(&mut db, &who, &add, 60_001).unwrap_err().code,
        "controller_limit"
    );
    assert!(db.use_controller("A", b"a", "mobile")?);
    Ok(())
}
