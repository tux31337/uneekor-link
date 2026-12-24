use super::*;

#[test]
fn recovery_between_calls_keeps_acknowledged_ids_and_clears_input_on_completion() {
    let db = Connection::open_in_memory().unwrap();
    init(&db).unwrap();
    let plan = mapping::Plan {
        key: "demo".into(),
        name: "demo".into(),
        total: 2,
        groups: vec![json!({"session":{},"shots":[{"client_shot_id":"4"},{"client_shot_id":"2"}]})],
    };
    let (accepted, _) = admit(&db, "owner", plan, vec![1]).unwrap();
    let id = accepted["job_id"].as_str().unwrap();
    let report = json!({"report_id":"11","url_key":"abcdefghijkl","report_cnt":1,
                      "url":"https://my.uneekor.com/power-u-report?id=11&key=abcdefghijkl"});
    for response in [report.clone(), json!({"session_id":"22"})] {
        let call = prepare(&db, "owner", id).unwrap().unwrap();
        assert!(finish(&db, "owner", id, call, Reply::Success(response)).unwrap());
        assert!(view(&db, "owner", id).unwrap().get("result").is_none());
    }
    init(&db).unwrap();
    assert_eq!(view(&db, "owner", id).unwrap()["state"], "auth_required");
    assert!(prepare(&db, "owner", id).unwrap().is_none());
    db.execute("UPDATE report_jobs SET status='queued'", [])
        .unwrap();
    let call = prepare(&db, "owner", id).unwrap().unwrap();
    assert_eq!(call.body["session_id"], "22");
    assert!(!finish(
        &db,
        "owner",
        id,
        call,
        Reply::Success(json!({"shot_ids":["80","81"]}))
    )
    .unwrap());
    let (status, p) = read(&db, "owner", id).unwrap();
    assert_eq!(status, "done");
    assert_eq!(p.shots["4"], "80");
    assert_eq!(p.shots["2"], "81");
    assert_eq!(view(&db, "owner", id).unwrap()["result"], report);
    assert!(db
        .query_row("SELECT payload IS NULL FROM report_jobs", [], |r| r
            .get::<_, bool>(0))
        .unwrap());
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
