use link_protocol::assistant::{Interpretation, Metric, MAX_PERIOD_DAYS};
use link_server::assistant::interpret;
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Cases {
    expected: Value,
    messages: Vec<String>,
}

#[test]
fn korean_report_examples_match_their_full_json() {
    let cases: Vec<Cases> = serde_json::from_str(include_str!("assistant-cases.json")).unwrap();
    let mut failures = Vec::new();
    for group in cases {
        for message in group.messages {
            let actual = serde_json::to_value(interpret(&message)).unwrap();
            if actual != group.expected {
                failures.push(format!(
                    "{message:?} → {actual} (expected {})",
                    group.expected
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn days_never_turn_into_a_club_number() {
    for n in 1..=MAX_PERIOD_DAYS {
        let Interpretation::Ready { args, .. } = interpret(&format!("최근 {n}일 평균 캐리"))
        else {
            panic!("{n}일");
        };
        assert_eq!(args.period_days, n);
        assert_eq!(args.filters.club, "all");
        assert_eq!(args.filters.metric, Metric::Carry);
    }
}

#[test]
fn unknown_text_anywhere_prevents_a_match() {
    for extra in [
        "취소",
        "안",
        "말고",
        "타인",
        "업로드",
        "실행",
        "비교",
        "https://",
        "🛑",
    ] {
        for message in [
            format!("{extra} 7일 평균 리포트"),
            format!("7일 {extra} 평균 리포트"),
            format!("7일 평균 리포트 {extra}"),
        ] {
            assert_eq!(
                interpret(&message),
                Interpretation::Unsupported,
                "{message}"
            );
        }
    }
}

#[test]
fn long_messages_are_rejected_instead_of_truncating_a_possible_cancellation() {
    let message = format!("7일 리포트{}", " ".repeat(250));
    assert!(matches!(interpret(&message), Interpretation::Ready { .. }));
    assert_eq!(
        interpret(&format!("{message} ")),
        Interpretation::Unsupported
    );
    assert_eq!(interpret(&(message + "취소")), Interpretation::Unsupported);
}
