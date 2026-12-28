use super::*;

#[test]
fn trial_allows_same_key_but_never_a_second_report() {
    let db = Connection::open_in_memory().unwrap();
    let plan = |key: &str| mapping::Plan {
        key: key.into(),
        report: json!({"name":"trial"}),
        user_info: Default::default(),
        total: 1,
        files: vec![],
        groups: vec![],
    };
    init(&db).unwrap();
    let (first, start) = admit(&db, "owner", &plan("one"), &[1], true).unwrap();
    assert!(start);
    assert!(Job::by_key(&db, "other", "one", None).unwrap().is_none());
    assert!(Job::read(&db, "other", &first.id).is_err_and(|e| e.code == "not_found"));
    assert!(admit(&db, "owner", &plan("one"), &[2], true)
        .is_err_and(|e| e.code == "request_key_conflict"));
    for state in ["unknown", "failed", "done"] {
        db.execute("UPDATE report_jobs SET status=?1", [state])
            .unwrap();
        init(&db).unwrap();
        let (again, start) = admit(&db, "owner", &plan("one"), &[1], true).unwrap();
        assert!(!start);
        assert_eq!(again.id, first.id);
        assert!(admit(&db, "owner", &plan("two"), &[2], true)
            .is_err_and(|e| e.code == "report_trial_limit"));
    }
}

#[test]
fn recovery_between_calls_keeps_acknowledged_ids_and_clears_input_on_completion() {
    let db = Connection::open_in_memory().unwrap();
    init(&db).unwrap();
    let plan = mapping::Plan {
        key: "demo".into(),
        report: json!({"name":"demo"}),
        user_info: Default::default(),
        total: 2,
        files: vec![],
        groups: vec![json!({"session":{},"shots":[{"client_shot_id":"4"},{"client_shot_id":"2"}]})],
    };
    let (accepted, _) = admit(&db, "owner", &plan, &[1], false).unwrap();
    let id = accepted.id.as_str();
    let report = json!({"report_id":"11","url_key":"abcdefghijkl","report_cnt":1,
                      "url":"https://my.uneekor.com/power-u-report?id=11&key=abcdefghijkl"});
    for response in [report.clone(), json!({"session_id":"22"})] {
        let call = prepare(&db, "owner", id).unwrap().unwrap();
        assert!(finish(&db, "owner", id, call, Reply::Success(response)).unwrap());
        assert!(Job::read(&db, "owner", id)
            .unwrap()
            .view()
            .get("result")
            .is_none());
    }
    init(&db).unwrap();
    assert_eq!(
        Job::read(&db, "owner", id).unwrap().view()["state"],
        "auth_required"
    );
    assert!(prepare(&db, "owner", id).unwrap().is_none());
    db.execute("UPDATE report_jobs SET status='queued'", [])
        .unwrap();
    let call = prepare(&db, "owner", id).unwrap().unwrap();
    assert!(matches!(&call, Call::Shots { body, .. } if body["session_id"] == "22"));
    assert!(!finish(
        &db,
        "owner",
        id,
        call,
        Reply::Success(json!({"shot_ids":["80","81"]}))
    )
    .unwrap());
    let Job {
        state: status,
        progress: p,
        ..
    } = Job::read(&db, "owner", id).unwrap();
    assert_eq!(status, "done");
    assert_eq!(p.shots["4"], "80");
    assert_eq!(p.shots["2"], "81");
    assert_eq!(
        Job::read(&db, "owner", id).unwrap().view()["result"],
        report
    );
    assert!(db
        .query_row("SELECT payload IS NULL FROM report_jobs", [], |r| r
            .get::<_, bool>(0))
        .unwrap());
}

#[test]
fn player_update_recovers_after_creation_and_forgets_personal_data() {
    for crash in [false, true] {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        let plan = mapping::Plan {
            key: "player".into(),
            report: json!({"name":"Round"}),
            user_info: BTreeMap::from([("user_name".into(), "Player".into())]),
            total: 1,
            files: vec![],
            groups: vec![json!({"session":{}})],
        };
        let (job, _) = admit(&db, "owner", &plan, &[1], false).unwrap();
        let id = &job.id;
        let call = prepare(&db, "owner", id).unwrap().unwrap();
        assert!(matches!(&call, Call::Report(body) if body == &plan.report));
        let report = json!({"report_id":"11","url_key":"abcdefghijkl","report_cnt":1,
            "url":"https://my.uneekor.com/power-u-report?id=11&key=abcdefghijkl"});
        assert!(finish(&db, "owner", id, call, Reply::Success(report)).unwrap());
        init(&db).unwrap();
        let pending = Job::read(&db, "owner", id).unwrap().view();
        assert_eq!(pending["state"], "auth_required");
        assert_eq!(pending["phase"], "report");
        assert!(!pending.to_string().contains("Player"));
        db.execute("UPDATE report_jobs SET status='queued'", [])
            .unwrap();
        let call = prepare(&db, "owner", id).unwrap().unwrap();
        assert!(matches!(&call, Call::UserInfo { report_id, fields }
            if report_id == "11" && fields == &plan.user_info));
        if crash {
            init(&db).unwrap();
            let job = Job::read(&db, "owner", id).unwrap().view();
            assert_eq!(job["state"], "unknown");
            assert_eq!(job["phase"], "report");
            assert!(prepare(&db, "owner", id).unwrap().is_none());
        } else {
            let reply = Reply::Success(json!({"report_id":"11"}));
            assert!(finish(&db, "owner", id, call, reply).unwrap());
            assert!(matches!(
                prepare(&db, "owner", id).unwrap(),
                Some(Call::Session(_))
            ));
        }
        let stored: String = db
            .query_row("SELECT progress FROM report_jobs", [], |row| row.get(0))
            .unwrap();
        assert!(!stored.contains("Player"));
    }
}

#[test]
fn unexpected_share_targets_are_not_exposed() {
    let mut r = Report {
        report_id: "1".into(),
        url_key: "abcdefghijkl".into(),
        url: String::new(),
        report_cnt: 1,
    };
    for url in [
        "https://other.invalid/power-u-report?id=1&key=abcdefghijkl",
        "https://my.uneekor.com/power-u-report?id=2&key=abcdefghijkl",
        "https://my.uneekor.com/power-u-report?id=1&key=bad",
    ] {
        r.url = url.to_owned();
        assert!(!r.valid());
    }
}
