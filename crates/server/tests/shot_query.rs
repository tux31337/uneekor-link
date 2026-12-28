use link_protocol::assistant::shots::ShotQuery;
use link_server::assistant::{interpret, interpret_with_aggregates, interpret_with_shots};
use serde_json::{json, Value};

fn reply(message: &str) -> Value {
    serde_json::to_value(interpret_with_shots(message)).unwrap()
}

fn args(message: &str) -> Value {
    let result = reply(message);
    assert_eq!(result["intent"], "query_shots", "{message}: {result}");
    let value = result["args"].clone();
    let query: ShotQuery = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(serde_json::to_value(query).unwrap(), value);
    value
}

#[test]
fn the_manifest_is_shared_with_the_client_validator() {
    let cases: Value = serde_json::from_str(include_str!("shot-query-cases.json")).unwrap();
    for cases in [&cases, &cases["extended"]] {
        for key in ["valid", "invalid"] {
            for change in cases[key].as_array().unwrap() {
                let mut raw = cases["base"].clone();
                raw.as_object_mut()
                    .unwrap()
                    .extend(change.as_object().unwrap().clone());
                assert_eq!(
                    serde_json::from_value::<ShotQuery>(raw.clone()).is_ok(),
                    key == "valid",
                    "{raw}"
                );
            }
        }
    }
    let duplicate = r#"{"period_days":1,"period_days":90,"filters":[],"aggregations":[{"field":"carry","function":"count"}]}"#;
    assert!(serde_json::from_str::<ShotQuery>(duplicate).is_err());
    let duplicate = r#"{"period_days":1,"filters":[],"list":{"order_by":"carry","direction":"asc","limit":1,"limit":2}}"#;
    assert!(serde_json::from_str::<ShotQuery>(duplicate).is_err());
}

#[test]
fn shot_questions_are_opt_in_and_never_replace_existing_actions() {
    let text = "최근 30일 동안 드라이버 볼스피드가 65m/s 이상인 샷들의 평균 캐리 알려줘";
    assert_eq!(
        serde_json::to_value(interpret(text)).unwrap(),
        json!({"status":"unsupported"})
    );
    assert_eq!(
        args(text),
        json!({
            "period_days":30,
            "filters":[{"field":"club","operator":"eq","value":"DRIVER"},
                       {"field":"ball_speed","operator":"gte","value":65.0}],
            "aggregations":[{"field":"carry","function":"avg"},{"field":"carry","function":"count"}]
        })
    );
    for original in [
        "최근 30일 드라이버 평균 캐리 알려줘",
        "최근 7일 드라이버로 친 샷 캐리 알려줘",
        "파워유리포트 생성해줘",
        "리포트 만들어줘",
        "드라이버 말고 7번 아이언으로 30일 평균 알려줘",
        "12월 20일 리포트",
        "게임데이 켜줘",
        "타석 사용 중이야?",
        "7일 평균 취소",
    ] {
        assert_eq!(
            interpret_with_shots(original),
            interpret(original),
            "{original}"
        );
    }
}

#[test]
fn periods_counts_comparisons_and_units_compose() {
    let current = args("이번 달 최고 비거리 얼마야?");
    assert_eq!(current["calendar_month"], "current");
    assert_eq!(
        current["aggregations"],
        json!([
            {"field":"carry","function":"max"},{"field":"carry","function":"count"},
            {"field":"total","function":"max"},{"field":"total","function":"count"}
        ])
    );
    let speed = args("최근 일주일 평균 볼스피드 알려줘");
    assert_eq!(speed["period_days"], 7);
    assert_eq!(
        speed["aggregations"][0],
        json!({"field":"ball_speed","function":"avg"})
    );
    let dated = args("12월 20일 7번 아이언으로 캐리 150m 넘긴 샷 몇 개야?");
    assert_eq!(dated["date"], json!({"month":12,"day":20}));
    assert_eq!(
        dated["filters"],
        json!([
            {"field":"club","operator":"eq","value":"IRON7"},
            {"field":"carry","operator":"gt","value":150.0}
        ])
    );
    assert_eq!(
        dated["aggregations"],
        json!([{"field":"carry","function":"count"}])
    );
    let multi = args("최근 90일 볼스피드가 65 이상인데 캐리가 200m 미만인 샷 몇 개야?");
    assert_eq!(
        multi["filters"],
        json!([
            {"field":"ball_speed","operator":"gte","value":65.0,"unit":"display"},
            {"field":"carry","operator":"lt","value":200.0}
        ])
    );
    let grouped = args("지난달 클럽별 평균 백스핀 보여줘");
    assert_eq!(grouped["group_by"], "club");
    assert_eq!(grouped["calendar_month"], "previous");
    let range = args("최근 7일 클럽패스 -2.5~0도 사이 슬라이스 샷의 최소 총거리 알려줘");
    assert_eq!(
        range["filters"],
        json!([
            {"field":"club_path","operator":"between","value":[-2.5,0.0]},
            {"field":"ball_flight_type","operator":"eq","value":"SLICE"}
        ])
    );
    assert_eq!(range["aggregations"][0]["function"], "min");
    assert_eq!(
        args("오늘 볼스피드 140mph 이상 샷의 총거리 합계")["filters"][0]["unit"],
        "mph"
    );
    assert_eq!(
        args("이번 달 스매시팩터 1.45 이상인 샷 평균 볼스피드")["filters"][0]["value"],
        1.45
    );
}

#[test]
fn category_lists_only_join_values_of_the_same_field() {
    let group = args("이번 달 드라이버 또는 7번 아이언 슬라이스 또는 훅 샷 몇 개야?");
    assert_eq!(
        group["filters"],
        json!([
            {"field":"club","operator":"in","value":["DRIVER","IRON7"]},
            {"field":"ball_flight_type","operator":"in","value":["SLICE","HOOK"]}
        ])
    );
    for message in [
        "오늘 드라이버 또는 슬라이스 샷 수",
        "오늘 드라이버 또는 드라이버 평균 볼스피드",
        "오늘 드라이버 또는 7번 아이언이 아닌 샷 몇개야",
    ] {
        assert_eq!(reply(message), json!({"status":"unsupported"}), "{message}");
    }
}

#[test]
fn missing_conditions_never_turn_into_a_default_scope() {
    let prompt = reply("드라이버 볼스피드 65 이상인 샷 평균 캐리 알려줘");
    assert_eq!(prompt["status"], "clarify");
    assert_eq!(prompt["missing"], json!(["shot_period"]));
    assert_eq!(prompt["args"]["filters"][1]["unit"], "display");
    assert!(serde_json::from_value::<ShotQuery>(prompt["args"].clone()).is_err());
    assert_eq!(
        reply("클럽별 평균 백스핀 보여줘")["args"]["group_by"],
        "club"
    );
    assert_eq!(
        reply("7번 아이언으로 150m 넘긴 샷 몇 개야?"),
        json!({"status":"clarify","missing":["distance_metric"]})
    );
}

#[test]
fn lists_order_one_metric_or_time_and_keep_filters_during_clarification() {
    for (text, field, direction, limit) in [
        (
            "최근 30일 드라이버 캐리가 가장 긴 샷 5개 보여줘",
            "carry",
            "desc",
            5,
        ),
        (
            "오늘 볼스피드가 가장 빠른 샷 10개 보여줘",
            "ball_speed",
            "desc",
            10,
        ),
        (
            "이번 달 총거리 오름차순으로 샷 50개 보여줘",
            "total",
            "asc",
            50,
        ),
        ("오늘 클럽패스 내림차순 샷 목록", "club_path", "desc", 10),
        ("오늘 샷 오래된 순으로 1개 보여줘", "created_at", "asc", 1),
        ("오늘 샷 하나만 보여줘", "created_at", "desc", 1),
        ("오늘 캐리 상위 2개 샷", "carry", "desc", 2),
        (
            "어제 샷을 총거리 기준 오름차순으로 정렬해줘",
            "total",
            "asc",
            10,
        ),
        (
            "오늘 스매시팩터 1.45 이상인 샷만 보여줘",
            "created_at",
            "desc",
            10,
        ),
    ] {
        let query = args(text);
        assert_eq!(
            query["list"],
            json!({"order_by":field,"direction":direction,"limit":limit}),
            "{text}"
        );
        assert!(query.get("aggregations").is_none() && query.get("ratio").is_none());
    }
    let yesterday = args("어제 슬라이스 난 샷 보여줘");
    assert_eq!(yesterday["relative_day"], "yesterday");
    assert_eq!(yesterday["filters"][0]["value"], "SLICE");
    let prompt = reply("볼스피드가 65 이상인데 캐리가 200m 미만인 샷 찾아줘");
    assert_eq!(prompt["missing"], json!(["shot_period"]));
    assert_eq!(prompt["args"]["filters"][0]["unit"], "display");
    assert_eq!(prompt["args"]["filters"][1]["operator"], "lt");
    assert_eq!(prompt["args"]["list"]["limit"], 10);
    for text in [
        "가장 멀리 친 샷 10개 보여줘",
        "최근 7일 가장 멀리 간 샷 5개 보여줘",
        "오늘 비거리 내림차순 샷 보여줘",
        "오늘 200m 넘긴 샷 비율",
        "어제 200m 이상 샷만 찾아줘",
    ] {
        assert_eq!(
            reply(text),
            json!({"status":"clarify","missing":["distance_metric"]}),
            "{text}"
        );
    }
}

#[test]
fn club_comparison_preserves_the_group_and_missing_period() {
    let text = "클럽별 평균 백스핀 비교해줘";
    assert_eq!(reply(text), reply("클럽별 평균 백스핀 보여줘"));
    assert_eq!(reply(text)["missing"], json!(["shot_period"]));
    assert_eq!(
        args("최근 7일 클럽별 평균 백스핀 비교해줘")["group_by"],
        "club"
    );
    assert_eq!(
        args("최근 7일 총거리가 가장 멀리 간 샷 5개 보여줘")["list"],
        json!({"order_by":"total","direction":"desc","limit":5})
    );
}

#[test]
fn ratios_use_a_population_and_nonempty_predicates() {
    let prompt = reply("드라이버 슬라이스 비율 알려줘");
    assert_eq!(prompt["missing"], json!(["shot_period"]));
    assert_eq!(
        prompt["args"],
        json!({
            "filters":[{"field":"club","operator":"eq","value":"DRIVER"}],
            "ratio":{"numerator_filters":[{"field":"ball_flight_type","operator":"eq","value":"SLICE"}]}
        })
    );
    for (text, field) in [
        ("이번 달 훅 비율은 몇 퍼센트야?", "ball_flight_type"),
        ("최근 일주일 스트레이트 비율 알려줘", "ball_flight_type"),
        ("오늘 드라이버 캐리 200m 이상인 샷 비율 알려줘", "carry"),
        (
            "어제 스매시팩터 1.45 이상인 샷은 전체의 몇 퍼센트야?",
            "smash_factor",
        ),
        ("오늘 클럽패스 -3~0도 사이 샷은 몇%야?", "club_path"),
        ("오늘 전체 샷 중 드라이버 비율 알려줘", "club"),
        ("오늘 드라이버 샷은 전체의 몇 퍼센트야?", "club"),
    ] {
        assert_eq!(
            args(text)["ratio"]["numerator_filters"][0]["field"],
            field,
            "{text}"
        );
    }
    let complex = args("최근 7일 클럽별 캐리 180m 이상인 샷 중 볼스피드 140mph 이상이고 슬라이스 또는 푸시슬라이스인 샷 비율");
    assert_eq!(complex["group_by"], "club");
    assert_eq!(
        complex["filters"],
        json!([{"field":"carry","operator":"gte","value":180.0}])
    );
    assert_eq!(
        complex["ratio"]["numerator_filters"],
        json!([
            {"field":"ball_speed","operator":"gte","value":140.0,"unit":"mph"},
            {"field":"ball_flight_type","operator":"in","value":["SLICE","PUSH_SLICE"]}
        ])
    );
}

#[test]
fn v1_does_not_send_list_ratio_or_yesterday_plans() {
    for text in [
        "클럽별 평균 백스핀 비교해줘",
        "최근 7일 가장 멀리 간 샷 5개 보여줘",
        "드라이버 슬라이스 비율 알려줘",
        "어제 순간 최고 볼스피드",
        "어제 평균 볼스피드",
        "오늘 캐리 내림차순 샷 3개",
        "오늘 스매시팩터 1.45 이상인 샷만 보여줘",
    ] {
        assert_eq!(
            serde_json::to_value(interpret_with_aggregates(text)).unwrap(),
            json!({"status":"unsupported"})
        );
    }
}

#[test]
fn never_drop_a_constraint_or_reinterpret_a_cancellation() {
    for message in [
        "0일 최고 캐리",
        "최근 91일 평균 클럽스피드",
        "2월 30일 평균 볼스피드",
        "최근 1.5일 평균 볼스피드",
        "30일 7일 최소 볼스피드",
        "30일 드라이버 우드3 평균 스핀축",
        "30일 캐리 200mph 이상 샷 몇 개야",
        "30일 볼스피드 100~20m/s 평균 총거리",
        "오늘 볼스피드 65m/s 이상 볼스피드 70m/s 이하 평균 캐리",
        "오늘 볼스피드 65 이상 또는 캐리 150m 이상 샷 몇개야",
        "오늘 평균 볼스피드 최대",
        "오늘 샷 0개 보여줘",
        "오늘 샷 51개 보여줘",
        "오늘 샷 2개 3개 보여줘",
        "오늘 캐리 오름차순 내림차순 샷 보여줘",
        "오늘 샷 정렬해줘",
        "오늘 샷 5개 하나만 보여줘",
        "오늘 볼스피드가 가장 긴 샷 보여줘",
        "오늘 캐리 총거리 내림차순 샷 보여줘",
        "오늘 클럽별 샷 3개",
        "오늘 슬라이스 비율 3개 보여줘",
        "오늘 슬라이스 샷 목록 비율",
        "오늘 슬라이스 평균 캐리 비율",
        "오늘 슬라이스 샷 3개 평균 볼스피드",
        "오늘 비율 알려줘",
        "오늘 드라이버 중 샷 비율",
        "오늘 캐리 100m 이상인 샷 중 캐리 200m 이상인 샷 비율",
        "오늘 샷 중 슬라이스 샷 보여줘",
        "오늘 어제 샷 10개 보여줘",
        "어제 슬라이스 샷 보여주지 마",
        "오늘 슬라이스 비율 알려줘 취소",
        "오늘 샷 보여줘 그리고 게임데이 켜줘",
        "오늘 드라이버 샷 10개 파워유 만들어줘",
        "지난달이랑 이번 달 드라이버 평균 비교해줘",
        "이번 달 지난달 클럽별 평균 백스핀 비교해줘",
        "오늘 평균 백스핀 비교해줘",
        "클럽별 평균 백스핀 비교해줘 취소",
        "최근 7일 가장 멀리 간 샷 51개 보여줘",
        "최근 드라이버 비거리가 늘고 있어?",
        "클럽패스가 인투아웃일 때 평균 비거리 알려줘",
        "지난주 평균 볼스피드",
        "오늘 10번 아이언 최고 백스핀",
        "오늘 퍼터 최고 캐리",
        "오늘 평균 볼스피드 알려주지 마",
        "파워유 7일 평균 볼스피드 생성해줘",
        "오늘 최고 볼스피드 보여줘 그리고 게임데이 켜줘",
        "오늘 평균 백스핀 보여줘 알려줘",
        "최근 30일 side_spin DESC",
        "오늘 평균 볼스피드 SELECT 1",
    ] {
        assert_eq!(reply(message), json!({"status":"unsupported"}), "{message}");
    }
    for bad in [
        "취소",
        "로그아웃",
        "모르는단어",
        "계정 A",
        "전송",
        "파워유 생성해줘",
        ";",
        "device_key",
    ] {
        for message in [
            format!("{bad} 최근 7일 평균 발사각"),
            format!("최근 7일 평균 {bad} 발사각"),
            format!("최근 7일 평균 발사각 {bad}"),
        ] {
            assert_eq!(
                reply(&message),
                json!({"status":"unsupported"}),
                "{message}"
            );
        }
    }
    assert_eq!(
        reply(&format!("오늘 평균 볼스피드 {}취소", " ".repeat(256))),
        json!({"status":"unsupported"})
    );
}
