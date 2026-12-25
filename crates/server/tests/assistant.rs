use link_protocol::assistant::{Interpretation, Metric, MAX_PERIOD_DAYS};
use link_server::assistant::interpret;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};

const REGRESSION: &str = include_str!("assistant-cases.json");
const DEVELOPMENT: &str = include_str!("assistant-dev-cases.json");
const FINAL_FRAMES: &str = include_str!("assistant-final-frames.json");

// Sentences per category. Development and final evaluation use the same plan.
const PLAN: [(&str, usize); 7] = [
    ("ready_plain", 60),
    ("ready_filler", 40),
    ("clarify_period", 20),
    ("clarify_change", 20),
    ("unsupported_negated", 20),
    ("unsupported_multiple", 20),
    ("unsupported_scope", 20),
];

#[derive(Deserialize)]
struct Cases {
    expected: Value,
    messages: Vec<String>,
}

#[derive(Deserialize)]
struct Frame {
    id: String,
    category: String,
    frame: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    id: String,
    message: String,
    expected: Value,
}

#[derive(Deserialize)]
struct FinalFrame {
    id: String,
    category: String,
    frame: String,
    sentences: usize,
}

struct Outcome {
    category: String,
    id: String,
    message: String,
    expected: Value,
    actual: Value,
}

impl Outcome {
    fn new(category: String, id: String, message: String, expected: Value) -> Self {
        let actual = serde_json::to_value(interpret(&message)).unwrap();
        Self {
            category,
            id,
            message,
            expected,
            actual,
        }
    }

    fn exact(&self) -> bool {
        self.actual == self.expected
    }
}

fn status(value: &Value) -> &str {
    value["status"].as_str().unwrap()
}

fn regression() -> Vec<Outcome> {
    let groups: Vec<Cases> = serde_json::from_str(REGRESSION).unwrap();
    let mut outcomes = Vec::new();
    for Cases { expected, messages } in groups {
        for message in messages {
            outcomes.push(Outcome::new(
                status(&expected).into(),
                format!("R{:03}", outcomes.len() + 1),
                message,
                expected.clone(),
            ));
        }
    }
    outcomes
}

fn development() -> Vec<Outcome> {
    let frames: Vec<Frame> = serde_json::from_str(DEVELOPMENT).unwrap();
    frames
        .into_iter()
        .flat_map(|frame| {
            let category = frame.category;
            frame.cases.into_iter().map(move |case| {
                Outcome::new(category.clone(), case.id, case.message, case.expected)
            })
        })
        .collect()
}

fn differences(path: &str, expected: &Value, actual: &Value, found: &mut Vec<String>) {
    if let (Value::Object(left), Value::Object(right)) = (expected, actual) {
        for key in left.keys().chain(right.keys()).collect::<BTreeSet<_>>() {
            let path = if path.is_empty() {
                key.clone()
            } else {
                format!("{path}.{key}")
            };
            let side = |object: &serde_json::Map<String, Value>| {
                object.get(key).cloned().unwrap_or(Value::Null)
            };
            differences(&path, &side(left), &side(right), found);
        }
    } else if expected != actual {
        found.push(format!("{path}: {expected} → {actual}"));
    }
}

fn print_report(title: &str, outcomes: &[Outcome]) {
    let count = |wanted: &dyn Fn(&Outcome) -> bool| outcomes.iter().filter(|o| wanted(o)).count();
    println!(
        "\n## {title}: {}/{}",
        count(&Outcome::exact),
        outcomes.len()
    );

    println!("| category | exact | total | → ready | → clarify | → unsupported | same status, different args |");
    println!("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
    let categories: BTreeSet<_> = outcomes.iter().map(|o| &o.category).collect();
    for category in categories {
        let tally = |wanted: &dyn Fn(&Outcome) -> bool| {
            count(&|o: &Outcome| &o.category == category && wanted(o))
        };
        let to = |name: &str| tally(&|o| status(&o.actual) == name);
        println!(
            "| {category} | {} | {} | {} | {} | {} | {} |",
            tally(&Outcome::exact),
            tally(&|_| true),
            to("ready"),
            to("clarify"),
            to("unsupported"),
            tally(&|o| !o.exact() && status(&o.actual) == status(&o.expected)),
        );
    }

    let expected = |name: &'static str| move |o: &Outcome| status(&o.expected) == name;
    let exact = |name: &'static str| count(&|o| expected(name)(o) && o.exact());
    let total = |name: &'static str| count(&expected(name));
    let is_ready = |o: &Outcome| status(&o.actual) == "ready";
    println!("ready exact: {}/{}", exact("ready"), total("ready"));
    println!(
        "ready with wrong args: {}",
        count(&|o| expected("ready")(o) && is_ready(o) && !o.exact())
    );
    println!("clarify exact: {}/{}", exact("clarify"), total("clarify"));
    println!(
        "unsupported exact: {}/{}",
        exact("unsupported"),
        total("unsupported")
    );
    println!(
        "wrong ready: {}/{}",
        count(&|o| !expected("ready")(o) && is_ready(o)),
        outcomes.len() - total("ready")
    );

    for o in outcomes.iter().filter(|o| !o.exact()) {
        let mut found = Vec::new();
        if status(&o.actual) == "unsupported" {
            found.push(format!("{} → unsupported", status(&o.expected)));
        } else {
            differences("", &o.expected, &o.actual, &mut found);
        }
        println!(
            "{} [{}] {:?} {}",
            o.id,
            o.category,
            o.message,
            found.join(", ")
        );
    }
}

#[test]
fn korean_report_examples_match_their_full_json() {
    let failures: Vec<_> = regression()
        .into_iter()
        .filter(|o| !o.exact())
        .map(|o| format!("{:?} → {} (expected {})", o.message, o.actual, o.expected))
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
#[ignore = "measurement only; run with --ignored --nocapture"]
fn report_regression_and_development_results() {
    print_report("regression", &regression());
    print_report("development", &development());
}

#[test]
fn development_sentences_follow_the_plan_and_share_no_frame_with_the_final_set() {
    let frames: Vec<Frame> = serde_json::from_str(DEVELOPMENT).unwrap();
    let reserved: Vec<FinalFrame> = serde_json::from_str(FINAL_FRAMES).unwrap();
    for (category, planned) in PLAN {
        let written: usize = frames
            .iter()
            .filter(|f| f.category == category)
            .map(|f| f.cases.len())
            .sum();
        let kept: usize = reserved
            .iter()
            .filter(|f| f.category == category)
            .map(|f| f.sentences)
            .sum();
        assert_eq!((written, kept), (planned, planned), "{category}");
    }
    let development = development();
    let planned: usize = PLAN.iter().map(|(_, n)| n).sum();
    assert_eq!(development.len(), planned);
    assert_eq!(reserved.iter().map(|f| f.sentences).sum::<usize>(), planned);

    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for (id, frame) in frames
        .iter()
        .map(|f| (f.id.as_str(), &f.frame))
        .chain(reserved.iter().map(|f| (f.id.as_str(), &f.frame)))
    {
        assert!(ids.insert(id), "duplicate id {id}");
        assert!(names.insert(frame), "{id} reuses a frame");
    }

    // Spacing and punctuation alone do not make a new sentence.
    let bare = |o: &Outcome| -> String {
        o.message
            .chars()
            .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
            .collect()
    };
    let mut seen: HashSet<String> = regression().iter().map(bare).collect();
    for outcome in &development {
        assert!(ids.insert(&outcome.id), "duplicate id {}", outcome.id);
        assert!(seen.insert(bare(outcome)), "{} repeats", outcome.id);
    }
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
