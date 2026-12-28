use link_protocol::assistant::{Intent, Interpretation, Metric, ReportPeriod, MAX_PERIOD_DAYS};
use link_server::assistant::{interpret, try_interpret, Refusal};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};

const REGRESSION: &str = include_str!("assistant-cases.json");
const DEVELOPMENT: &str = include_str!("assistant-dev-cases.json");
// Q1~Q15 in docs/work/024-assistant.md. Confirmed by the user and scored apart from the 200.
const QUESTIONS: &str = include_str!("assistant-question-cases.json");
const FINAL_FRAMES: &str = include_str!("assistant-final-frames.json");

#[tokio::test]
async fn software_negotiation_distinguishes_single_actions_missing_targets_and_ambiguous_words() {
    let interpret =
        |text, provider| link_server::assistant::software::interpret(text, provider, interpret);
    use serde_json::json;
    for (text, product, action) in [
        ("VIEW 설치해줘", "view", "install"),
        ("게임 데이를 깔아 주세요", "gameday", "install"),
        ("게임데이 설치 좀 해줄래?", "gameday", "install"),
        ("Refine+ 업데이트해줘", "refine_plus", "update"),
        ("리파인 설치해줘", "refine", "install"),
        ("VIEW 파일만 다운로드해줘", "view", "download"),
        ("에이미 업데이트 파일만 받아줘", "aimy", "download"),
        ("뷰 다운로드만 해주세요", "view", "download"),
        ("Download GameDay", "gameday", "download"),
        ("Please update Refine Plus", "refine_plus", "update"),
    ] {
        assert_eq!(
            link_server::assistant::interpret(text),
            Interpretation::Unsupported
        );
        assert_eq!(
            serde_json::to_value(interpret(text, None).await).unwrap(),
            json!({"status":"ready","intent":"manage_software","args":{"product":product,"action":action}}),
            "{text}"
        );
    }
    for (text, action) in [
        ("켜줘", "start"),
        ("게임을 켜줘", "start"),
        ("실행해 줘", "start"),
        ("꺼주세요", "stop"),
        ("종료", "stop"),
        ("그 게임 종료시켜 줄래요?", "stop"),
        ("그거 설치해", "install"),
        ("업데이트해줘", "update"),
        ("파일만 받아줘", "download"),
    ] {
        assert_eq!(
            serde_json::to_value(interpret(text, None).await).unwrap(),
            json!({"status":"clarify","missing":["software_product"],"args":{"action":action}}),
            "{text}"
        );
    }
    assert_eq!(
        serde_json::to_value(interpret("리파인 플러스 최신 걸로 맞춰줘", None).await).unwrap(),
        json!({"status":"clarify","missing":["software_action"],"args":{"product":"refine_plus","actions":["install","update"]}})
    );
    for text in [
        "게임데이 켜줘",
        "view 종료해줘",
        "lance Refine+",
        "beende Refine Plus",
        "启动Refine+",
        "런처 열어 줘",
        "7일 평균",
        "리포트 만들어줘",
    ] {
        assert_eq!(
            interpret(text, None).await,
            link_server::assistant::interpret(text),
            "{text}"
        );
    }
    for text in [
        "설치하지 마",
        "설치하고 바로 켜줘",
        "취소",
        "게임데이와 VIEW 설치해줘",
        "게임데이 켜지 마",
        "설치해줘 말고 업데이트",
        "VIEW 설치해줘 취소",
        "집 PC에서 VIEW 설치해줘",
        "리파인 플러스 최신 걸로 맞춰줘 그리고 꺼줘",
        "AIMY 설치",
        "VIEW 업데이트",
        "Refine 실행해줘",
        "lance Refine",
        "beende Refine",
        "启动Refine",
        "리포트 만들고 설치",
        "VIEW 삭제",
        "don't install VIEW",
    ] {
        assert_eq!(
            interpret(text, None).await,
            Interpretation::Unsupported,
            "{text}"
        );
    }
}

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

#[tokio::test]
async fn optional_provider_only_receives_safe_ambiguity_and_cannot_extend_the_candidates() {
    use futures_util::future::BoxFuture;
    use link_protocol::assistant::{SoftwareAction, SoftwareProduct};
    use link_server::assistant::software::{self, ModelInput, ProviderError, SoftwareInterpreter};
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Mock<'a>(&'a AtomicUsize, &'a str);
    impl SoftwareInterpreter for Mock<'_> {
        fn propose(&self, input: ModelInput) -> BoxFuture<'_, Result<String, ProviderError>> {
            self.0.fetch_add(1, Ordering::Relaxed);
            assert_eq!(input.phrase, "최신 버전으로 맞춰줘");
            assert_eq!(input.product, SoftwareProduct::RefinePlus);
            assert_eq!(
                input.actions,
                [SoftwareAction::Install, SoftwareAction::Update]
            );
            Box::pin(async move {
                match self.1 {
                    "timeout" => std::future::pending().await,
                    "unavailable" => Err(ProviderError),
                    raw => Ok(raw.to_owned()),
                }
            })
        }
    }

    let calls = AtomicUsize::new(0);
    let provider = Mock(
        &calls,
        r#"{"intent":"manage_software","product":"refine_plus","action":"update"}"#,
    );
    let vague = "리파인 플러스 최신 걸로 맞춰줘";
    let question = software::interpret(vague, None, interpret).await;
    for message in [
        "설치하지 마",
        "설치하고 바로 켜줘",
        "켜줘",
        "파일만 받아줘",
        "VIEW 설치해줘",
        "GameDay 실행",
        "Refine+ 업데이트",
        "리파인 플러스",
        "평균",
        "다른 사람",
        "임의의 표현",
        "다른 PC에서 꺼줘",
        "리파인 플러스 최신 걸로 맞춰줘 취소",
        "리파인 플러스 최신 걸로 맞춰줘 user@example.org",
        &format!("{vague}{}취소", " ".repeat(256)),
    ] {
        assert_eq!(
            software::interpret(message, Some(&provider), interpret).await,
            software::interpret(message, None, interpret).await,
            "{message}"
        );
    }
    assert_eq!(calls.load(Ordering::Relaxed), 0);
    assert_eq!(
        software::interpret(vague, Some(&provider), interpret).await,
        software::interpret("Refine+ 업데이트해줘", None, interpret).await
    );
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    // Valid JSON with trailing whitespace must still respect the response size limit.
    let oversized = format!("{:513}", provider.1);
    for raw in [
        oversized.as_str(),
        "timeout",
        "unavailable",
        "invalid",
        r#"{"intent":"clarify","product":"refine_plus","missing":"software_action"}"#,
        r#"{"intent":"manage_software","product":"refine_plus","action":"install","device_id":"other"}"#,
        r#"{"intent":"manage_software","product":"refine_plus","action":"update","release_id":"other"}"#,
        r#"{"intent":"manage_software","product":"refine_plus","action":"start"}"#,
        r#"{"intent":"manage_software","product":"view","action":"install"}"#,
        r#"{"intent":"pc_command","product":"refine_plus","action":"update"}"#,
    ] {
        let before = calls.load(Ordering::Relaxed);
        assert_eq!(
            software::interpret(vague, Some(&Mock(&calls, raw)), interpret).await,
            question,
            "{raw}"
        );
        assert_eq!(calls.load(Ordering::Relaxed), before + 1);
    }
}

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
struct Question {
    id: String,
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
    refusal: Option<Refusal>,
}

impl Outcome {
    fn new(category: String, id: String, message: String, expected: Value) -> Self {
        let actual = serde_json::to_value(interpret(&message)).unwrap();
        let refusal = try_interpret(&message).err();
        Self {
            category,
            id,
            message,
            expected,
            actual,
            refusal,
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

fn questions() -> Vec<Outcome> {
    let questions: Vec<Question> = serde_json::from_str(QUESTIONS).unwrap();
    questions
        .into_iter()
        .flat_map(|question| question.cases)
        .map(|case| {
            Outcome::new(
                status(&case.expected).into(),
                case.id,
                case.message,
                case.expected,
            )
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

    println!("| category | exact | total | → ready | → clarify | → unsupported | blocked | unknown | same status, different args |");
    println!("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    let categories: BTreeSet<_> = outcomes.iter().map(|o| &o.category).collect();
    for category in categories {
        let tally = |wanted: &dyn Fn(&Outcome) -> bool| {
            count(&|o: &Outcome| &o.category == category && wanted(o))
        };
        let to = |name: &str| tally(&|o| status(&o.actual) == name);
        println!(
            "| {category} | {} | {} | {} | {} | {} | {} | {} | {} |",
            tally(&Outcome::exact),
            tally(&|_| true),
            to("ready"),
            to("clarify"),
            to("unsupported"),
            tally(&|o| o.refusal == Some(Refusal::Blocked)),
            tally(&|o| o.refusal == Some(Refusal::Unknown)),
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

    let unknown: Vec<_> = outcomes
        .iter()
        .filter(|o| expected("unsupported")(o) && o.refusal == Some(Refusal::Unknown))
        .map(|o| o.id.as_str())
        .collect();
    println!("refused as unknown: {}", unknown.join(", "));

    for o in outcomes.iter().filter(|o| !o.exact()) {
        let mut found = Vec::new();
        if status(&o.actual) == "unsupported" {
            let refusal = o.refusal.unwrap();
            found.push(format!(
                "{} → unsupported ({refusal:?})",
                status(&o.expected)
            ));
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
    print_report("questions", &questions());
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
    for outcome in &questions() {
        assert!(seen.insert(bare(outcome)), "{} repeats", outcome.id);
    }
}

#[test]
fn every_confirmed_question_has_a_case() {
    let questions: Vec<Question> = serde_json::from_str(QUESTIONS).unwrap();
    let ids: Vec<_> = questions.iter().map(|q| q.id.as_str()).collect();
    let expected: Vec<_> = (1..=15).map(|n| format!("Q{n}")).collect();
    assert_eq!(ids, expected);
    assert!(questions.iter().all(|q| !q.cases.is_empty()));
}

#[test]
fn unclear_or_refused_sentences_are_never_ready() {
    let failures: Vec<_> = development()
        .into_iter()
        .chain(questions())
        .filter(|o| status(&o.actual) == "ready" && !o.exact())
        .map(|o| format!("{} {:?} → {}", o.id, o.message, o.actual))
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn cancelled_and_combined_requests_are_blocked_rather_than_unknown() {
    let failures: Vec<_> = development()
        .into_iter()
        .filter(|o| {
            matches!(
                o.category.as_str(),
                "unsupported_negated" | "unsupported_multiple"
            )
        })
        .filter(|o| o.refusal != Some(Refusal::Blocked))
        .map(|o| format!("{} {:?} → {:?}", o.id, o.message, o.refusal))
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn a_cancellation_or_second_action_blocks_every_accepted_sentence() {
    let accepted: Vec<_> = regression()
        .into_iter()
        .chain(development())
        .chain(questions())
        .filter(|o| status(&o.expected) != "unsupported")
        .collect();
    for Outcome { message, .. } in &accepted {
        for changed in [
            format!("{message} 취소"),
            format!("{message} ㅎㅎ 취소"),
            format!("{message} 아니야"),
            format!("{message} 아니 됐어"),
            format!("{message} 하지 마"),
            format!("{message} 안 보여줘도 돼"),
            format!("{message} 그만"),
            format!("{message} 필요없어"),
            format!("취소할게, {message}"),
            format!("{message} 그리고 게임데이 켜줘"),
            format!("{message} 공유도 해줘"),
            format!("친구 {message}"),
            format!("{message} https://example.invalid"),
            format!("www.example.com에서 {message}"),
            format!("example.com {message}"),
        ] {
            assert_eq!(try_interpret(&changed), Err(Refusal::Blocked), "{changed}");
            assert_eq!(interpret(&changed), Interpretation::Unsupported);
        }
    }
}

#[test]
fn unfamiliar_wording_is_reported_as_unknown() {
    for message in [
        "",
        "안녕",
        "30일",
        "최근 7일 드라이버 캐리 쓱 보여줘",
        "7일 평균 리포트 🛑",
        "최근 7일 동안 드라이버 캐리 스윽",
    ] {
        assert_eq!(try_interpret(message), Err(Refusal::Unknown), "{message}");
        assert_eq!(interpret(message), Interpretation::Unsupported);
    }
}

#[test]
fn confirmed_questions_match_their_full_json() {
    let failures: Vec<_> = questions()
        .into_iter()
        .filter(|o| !o.exact())
        .map(|o| format!("{} {:?} → {}", o.id, o.message, o.actual))
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn accepted_fillers_never_change_the_conditions() {
    for outcome in regression()
        .into_iter()
        .chain(development())
        .chain(questions())
        .filter(|o| status(&o.expected) != "unsupported")
        .filter(|o| !o.message.starts_with("혹시") && !o.message.starts_with("부탁인데"))
    {
        let message = &outcome.message;
        let expected = interpret(message);
        // The spaces between digits are the only ones that carry meaning.
        let mut joined = String::new();
        for word in message.split_whitespace() {
            let digits = joined.ends_with(|c: char| c.is_ascii_digit())
                && word.starts_with(|c: char| c.is_ascii_digit());
            joined += if digits { " " } else { "" };
            joined += word;
        }
        for changed in [
            format!("혹시 {message}"),
            format!("부탁인데 {message}"),
            format!("{message} ㅎㅎ"),
            format!("{message} ㅋ"),
            format!("{message}!!"),
            joined,
        ] {
            assert_eq!(interpret(&changed), expected, "{changed}");
        }
        for changed in [
            format!("ㅎㅎ {message}"),
            format!("저기 {message}"),
            format!("그냥 {message}"),
            format!("{message} 😀"),
            format!("{message} 혹시"),
        ] {
            assert_eq!(
                interpret(&changed),
                Interpretation::Unsupported,
                "{changed}"
            );
        }
    }
}

#[test]
fn neighbouring_words_are_not_read_as_another_word() {
    for (message, days, club) in [
        // 로 + 만들어줘, not 로만
        ("드라이버 캐리 45일로 만들어줘", 45, "DRIVER"),
        // 하나 + 만들어줘, not 하나만
        ("드라이버 캐리 45일 리포트 하나 만들어줘", 45, "DRIVER"),
        // 기록 + 한 달, not 기록한
        ("드라이버 캐리 기록 한 달", 30, "DRIVER"),
        // 요즘, not 부탁인데요 or 보여줘요
        ("부탁인데 요즘 7일 드라이버 캐리", 7, "DRIVER"),
        ("보여줘 요즘 7일 드라이버 캐리", 7, "DRIVER"),
        // 내 + 일주일, not 내일
        ("내 일주일 드라이버 캐리", 7, "DRIVER"),
        // 싶어 + 제, not 어제
        ("보고 싶어 제 드라이버 캐리 7일", 7, "DRIVER"),
        // 혹시 + 작성해, not 시작
        (
            "혹시 작성해 줄 수 있어? 7일 드라이버 캐리 리포트",
            7,
            "DRIVER",
        ),
        // 얼마인지 + 말해줘, not -지 말
        ("7일 드라이버 캐리 얼마인지 말해줘", 7, "DRIVER"),
        // 있을까 + 지난, not 까지
        ("볼 수 있을까 지난 7일 드라이버 캐리", 7, "DRIVER"),
        // 30일 + 전체 클럽, not 30일 전
        ("30일 전체 클럽 평균 캐리", 30, "all"),
    ] {
        let Interpretation::Ready(Intent::GetReport(args)) = interpret(message) else {
            panic!("{message}");
        };
        assert_eq!(
            args.period,
            ReportPeriod::Days { period_days: days },
            "{message}"
        );
        assert_eq!(args.filters.club, club, "{message}");
        assert_eq!(args.filters.metric, Metric::Carry, "{message}");
    }
}

#[test]
fn power_u_needs_one_explicit_creation_request_and_only_supported_filters() {
    let create = |period_days: Option<u8>, club: Option<&str>| {
        Interpretation::Ready(Intent::CreateReport {
            period: period_days.map(|period_days| ReportPeriod::Days { period_days }),
            club: club.map(str::to_owned),
        })
    };
    assert_eq!(interpret("파워유리포트 생성해줘"), create(None, None));
    assert_eq!(
        interpret("최근 30일 7번 아이언 Power-U 만들어줘"),
        create(Some(30), Some("IRON7"))
    );
    assert_eq!(
        interpret("혹시 power u 90일치 좀 작성해줘"),
        create(Some(90), None)
    );
    for message in [
        "파워유 리포트",
        "파워유 보여줘",
        "파워유 생성해줘 취소",
        "파워유 생성해줘 만들지마",
        "Power-U 리포트 두 개 만들어줘",
        "Power-U 파워유 생성해줘",
        "Power-U 7일 10일 생성해줘",
        "파워유 7일 캐리 만들어줘",
        "7일 평균 리포트 Power-U 만들어줘",
        "파워유 만들어줘 공유해줘",
        "파워유 생성해줘 게임데이 켜줘",
        "파워유 작성해줘 생성해줘",
        "파워유 드라이버 말고 7번 아이언으로 30일 만들어줘",
        "파워유 7일 말고 14일 생성해줘",
        "0일 Power-U 만들어줘",
        "최근 91일 Power-U 만들어줘",
        "최근 13주 Power-U 만들어줘",
        "다른 계정 파워유 생성해줘",
        "파워유 3 0일 만들어줘",
        "파워유 7번 아이언 쓱 만들어줘",
        "파워유 7번 아이언 드라이버 생성해줘",
        "파워유 7일 생성해줘 https://example.invalid",
    ] {
        assert_eq!(interpret(message), Interpretation::Unsupported, "{message}");
    }
}

#[test]
fn a_calendar_day_is_not_a_duration_and_survives_report_choice() {
    for (message, expected) in [
        (
            "12월 20일 리포트",
            serde_json::json!({"status":"clarify","missing":["report_kind"],"args":{"date":{"month":12,"day":20}}}),
        ),
        (
            "2026년 12월 20일 드라이버 리포트 만들어줘",
            serde_json::json!({"status":"clarify","missing":["report_kind"],"args":{"date":{"year":2026,"month":12,"day":20},"club":"DRIVER"}}),
        ),
        (
            "12월 20일 세션으로 파워유 만들어줘",
            serde_json::json!({"status":"ready","intent":"create_report","args":{"date":{"month":12,"day":20}}}),
        ),
        (
            "2024-02-29 7번 아이언 Power-U 생성해줘",
            serde_json::json!({"status":"ready","intent":"create_report","args":{"date":{"year":2024,"month":2,"day":29},"club":"IRON7"}}),
        ),
        (
            "2026년 1월 2일 드라이버 평균",
            serde_json::json!({"status":"ready","intent":"get_report","args":{"date":{"year":2026,"month":1,"day":2},"aggregation":"average","metric":"summary","club":"DRIVER"}}),
        ),
    ] {
        assert_eq!(
            serde_json::to_value(interpret(message)).unwrap(),
            expected,
            "{message}"
        );
    }
    for invalid in [
        "2025년 2월 29일",
        "2100-02-29",
        "13월 1일",
        "2월 30일",
        "4월 31일",
        "0월 2일",
        "12월 0일",
        "1 2월 20일",
        "12월 2 0일",
        "2026-12-2",
        "2026-12-20일",
        "12월 20일부터",
        "12월 20일~22일",
        "12월 20일 12월 21일",
        "최근 12월 20일",
        "12월 20일 7일",
        "7일 12월 20일",
        "12월 20일 말고 7일",
        "7일 말고 12월 20일",
        "12월 20일 취소",
        "12월 20일 게임데이 켜줘",
    ] {
        for suffix in ["리포트", "Power-U 만들어줘", "드라이버 평균"] {
            let message = format!("{invalid} {suffix}");
            assert_eq!(
                interpret(&message),
                Interpretation::Unsupported,
                "{message}"
            );
        }
    }
}

#[test]
fn pc_phrases_only_propose_one_known_action_or_an_occupancy_check() {
    for (sentence, action) in [
        ("런처 열어줘", "launcher.open"),
        ("Minimize the launcher", "launcher.minimize"),
        ("런처 최대화", "launcher.maximize"),
        ("turn off the launcher", "launcher.exit"),
        ("Start GameDay", "gameday.start"),
        ("런처에서 게임데이 종료", "gameday.stop"),
        ("VIEW 실행해 줘", "view.start"),
        ("Ferme VIEW", "view.stop"),
        ("Refine+ を起動して", "refine_plus.start"),
        ("리파인 플러스 꺼 줘", "refine_plus.stop"),
        ("启动 AIMY", "aimy.start"),
        ("Beende AIMY", "aimy.stop"),
    ] {
        assert_eq!(
            serde_json::to_value(interpret(sentence)).unwrap(),
            serde_json::json!({"status":"ready","intent":"pc_command","args":{"action":action}}),
            "{sentence}"
        );
        for extra in [
            " 취소",
            " 하지마",
            " 그리고 게임데이 실행",
            " and open VIEW",
            " 7일 평균",
            " https://example.invalid",
        ] {
            assert_eq!(
                interpret(&format!("{sentence}{extra}")),
                Interpretation::Unsupported
            );
        }
    }
    for sentence in [
        "지금 누가 시뮬레이터를 쓰고 있어?",
        "지금 시뮬레이터 비어 있어?",
        "Is anyone using the simulator?",
        "今だれかシミュレーターを使ってる?",
        "Quelqu’un utilise-t-il le simulateur ?",
        "Nutzt gerade jemand den Simulator?",
        "现在有人在用模拟器吗?",
    ] {
        assert_eq!(
            serde_json::to_value(interpret(sentence)).unwrap(),
            serde_json::json!({"status":"ready","intent":"get_occupancy","args":{}}),
            "{sentence}"
        );
    }
    for sentence in [
        "게임데이 켜지 마",
        "런처 종료하지 마",
        "게임데이와 뷰 켜줘",
        "stop",
        "don't open launcher",
        "do not stop VIEW",
        "집 PC에서 게임데이 켜줘",
        "시뮬레이터 비어 있어? 런처 열어줘",
        "게임데이 실행하고 리포트 만들어줘",
    ] {
        assert_eq!(
            interpret(sentence),
            Interpretation::Unsupported,
            "{sentence}"
        );
    }
}

#[test]
fn a_distance_question_needs_a_club() {
    for (message, days, club) in [
        ("7번 아이언 한 달 동안 몇 미터 나가?", 30, "IRON7"),
        ("최근 2주 3번 우드 얼마나 나갔는지 알려줘", 14, "WOOD3"),
        ("클럽별로 최근 30일 얼마나 날아가?", 30, "all"),
    ] {
        let Interpretation::Ready(Intent::GetReport(args)) = interpret(message) else {
            panic!("{message}");
        };
        assert_eq!(
            args.period,
            ReportPeriod::Days { period_days: days },
            "{message}"
        );
        assert_eq!(args.filters.club, club, "{message}");
        assert_eq!(args.filters.metric, Metric::Summary, "{message}");
    }
    assert!(matches!(
        interpret("30일 드라이버 말고 3번 우드 얼마나 나가?"),
        Interpretation::ConfirmChange { .. }
    ));
    for message in [
        "최근 7일 얼마나 나갔어?",
        "최근 7일 드라이버 얼마야?",
        "최근 7일 드라이버 어떻게 나가?",
        "하루 드라이버 얼마나 나가?",
        "최근 7일 드라이버 얼마나 안 나가?",
        "최근 7일 드라이버 얼마나 나가야 돼?",
        "최근 7일 퍼터 얼마나 나가?",
    ] {
        assert_eq!(interpret(message), Interpretation::Unsupported, "{message}");
    }
}

#[test]
fn dates_ranges_and_partial_lengths_are_not_periods() {
    for message in [
        "30일 전 드라이버 캐리",
        "일주일 전 클럽별 캐리",
        "지난 7일에 드라이버 캐리",
        "7~14일 드라이버 캐리",
        "7일~14일 드라이버 캐리",
        "1.5일 드라이버 캐리",
        "1,000일 드라이버 캐리",
        "한 달 반 드라이버 캐리",
        "네 달 드라이버 캐리",
        "4개월 드라이버 캐리",
        "아이언 7일 평균 캐리",
        "7번 30일 캐리",
    ] {
        assert_eq!(interpret(message), Interpretation::Unsupported, "{message}");
    }
}

#[test]
fn a_softener_is_read_once_and_only_before_the_request() {
    assert!(matches!(
        interpret("2주 5번 아이언 캐리 좀 알려줘"),
        Interpretation::Ready(Intent::GetReport(_))
    ));
    for message in [
        "2주 좀 5번 아이언 캐리",
        "2주 5번 아이언 캐리 좀 좀 알려줘",
        "좀 2주 5번 아이언 캐리 알려줘",
        "2주 5번 아이언 캐리 알려줘 좀",
    ] {
        assert_eq!(interpret(message), Interpretation::Unsupported, "{message}");
    }
}

#[test]
fn a_possible_value_per_day_is_not_read_as_one_day() {
    for message in [
        "드라이버 하루 평균 캐리 알려줘",
        "하루 드라이버 평균 캐리",
        "드라이버 1일 평균 캐리 알려줘",
        "평균 캐리 하루 보여줘",
    ] {
        assert_eq!(try_interpret(message), Err(Refusal::Blocked), "{message}");
    }
    for message in [
        "하루 PW 캐리 알려줘",
        "하루치 평균 캐리",
        "오늘 평균 캐리",
        "최근 1일 평균 캐리",
    ] {
        let Interpretation::Ready(Intent::GetReport(args)) = interpret(message) else {
            panic!("{message}");
        };
        assert_eq!(
            args.period,
            ReportPeriod::Days { period_days: 1 },
            "{message}"
        );
    }
}

#[test]
fn one_change_of_period_or_club_waits_for_confirmation() {
    for (message, days, club) in [
        ("7일 말고 14일 드라이버 평균 캐리", 14, "DRIVER"),
        ("드라이버 7일이 아니라 14일 평균 캐리", 14, "DRIVER"),
        ("14일 7번 아이언 대신 드라이버로 평균 캐리", 14, "DRIVER"),
        ("드라이버를 말고 3번 우드로 캐리 30일", 30, "WOOD3"),
        ("30일 샌드 웨지 말고 갭 웨지 캐리", 30, "WEDGE_G"),
        ("30일 캐리 56도 웨지는 말고 58도 웨지", 30, "WEDGE_58"),
    ] {
        let Interpretation::ConfirmChange { candidate, .. } = interpret(message) else {
            panic!("{message}");
        };
        assert_eq!(
            candidate.period,
            ReportPeriod::Days { period_days: days },
            "{message}"
        );
        assert_eq!(candidate.filters.club, club, "{message}");
        assert_eq!(candidate.filters.metric, Metric::Carry, "{message}");
    }
    for message in [
        "드라이버 말고 7번 아이언으로 평균 알려줘",
        "드라이버 말고 30일 평균 캐리",
        "30일 캐리 드라이버 말고",
        "30일 캐리 3번 우드로 드라이버 말고",
        "말고 드라이버 30일 캐리",
        "120일 말고 30일 드라이버 캐리",
        "30일 말고 120일 드라이버 캐리",
        "아이언 말고 드라이버 30일 캐리",
        "7일 말고 14일 말고 30일 드라이버 캐리",
        "7일 말고 14일 드라이버 말고 3번 우드 캐리",
        "30일 드라이버 말고 3번 우드 5번 우드 캐리",
        "30일 드라이버 캐리 말고 총거리",
        "30일 리포트 말고",
        "30일 샌드 웨지 캐리 보여주지 말고 갭 웨지",
        "30일 드라이버 대신 보여줘 캐리",
        "7일 말고 일주일 드라이버 캐리",
        "드라이버 말고 드라이버 30일 캐리",
    ] {
        assert_eq!(try_interpret(message), Err(Refusal::Blocked), "{message}");
    }
}

#[test]
fn days_never_turn_into_a_club_number() {
    for n in 1..=MAX_PERIOD_DAYS {
        let Interpretation::Ready(Intent::GetReport(args)) =
            interpret(&format!("최근 {n}일 평균 캐리"))
        else {
            panic!("{n}일");
        };
        assert_eq!(args.period, ReportPeriod::Days { period_days: n });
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
    assert!(matches!(
        interpret(&message),
        Interpretation::Ready(Intent::GetReport(_))
    ));
    assert_eq!(
        interpret(&format!("{message} ")),
        Interpretation::Unsupported
    );
    assert_eq!(interpret(&(message + "취소")), Interpretation::Unsupported);
}
