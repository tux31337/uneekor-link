//! Local Korean report requests. Interpret the entire sentence before returning any arguments.
mod clubs;

use link_protocol::assistant::{
    Aggregation, Intent, Interpretation, Metric, Missing, ReportArgs, ReportFilters,
    MAX_PERIOD_DAYS,
};

fn strip_any<'a>(text: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    prefixes.iter().find_map(|prefix| text.strip_prefix(prefix))
}

fn number(text: &str) -> Option<(u8, &str)> {
    let len = text.bytes().take_while(u8::is_ascii_digit).count();
    if len == 0 || text.starts_with('0') {
        return None;
    }
    Some((text[..len].parse().ok()?, &text[len..]))
}

fn period(text: &str) -> Option<(u8, &str)> {
    let (days, rest) = if let Some((n, suffix)) = number(text) {
        if let Some(rest) = suffix.strip_prefix('일') {
            (n, rest)
        } else if let Some(rest) = strip_any(suffix, &["주일", "주"]) {
            (n.checked_mul(7)?, rest)
        } else {
            return None;
        }
    } else {
        [
            ("오늘", 1),
            ("하루", 1),
            ("이틀", 2),
            ("사흘", 3),
            ("일주일", 7),
            ("한주", 7),
            ("두주", 14),
            ("보름", 15),
            ("한달", 30),
        ]
        .into_iter()
        .find_map(|(word, days)| text.strip_prefix(word).map(|rest| (days, rest)))?
    };
    let rest = strip_any(rest, &["동안", "간", "치"]).unwrap_or(rest);
    (days <= MAX_PERIOD_DAYS).then_some((days, rest))
}

fn distance(text: &str) -> Option<(Metric, &str)> {
    use Metric::*;
    if let Some(rest) = strip_any(text, &["캐리비거리", "캐리거리", "캐리", "carry"]) {
        return Some((Carry, rest));
    }
    if let Some(rest) = strip_any(
        text,
        &["총비거리", "총거리", "토탈거리", "토탈", "토털", "total"],
    ) {
        return Some((Total, rest));
    }
    text.strip_prefix("비거리").map(|rest| (Summary, rest))
}

fn request(text: &str) -> Option<&str> {
    if let Some(rest) = strip_any(
        text,
        &[
            "얼마나나갔어",
            "얼마인가요",
            "얼마야",
            "몇이야",
            "어떻게돼요",
            "어떻게돼",
            "어때",
            "보고싶어요",
            "보고싶어",
            "부탁해요",
            "부탁해",
        ],
    ) {
        return Some(rest);
    }
    let rest = strip_any(
        text.strip_prefix("얼마인지").unwrap_or(text),
        &[
            "만들어",
            "작성해",
            "생성해",
            "보여",
            "알려",
            "뽑아",
            "조회해",
            "정리해",
            "계산해",
        ],
    )?;
    strip_any(
        rest,
        &[
            "주세요",
            "줄래요",
            "줄래",
            "줘요",
            "줘",
            "줄수있어요",
            "줄수있어",
            "주실래요",
            "주시겠어요",
        ],
    )
}

enum Term {
    Days(u8),
    Club(String),
    Metric(Metric),
    Report,
    Average,
    Request,
    Context,
    Particle,
}

fn read_term(text: &str) -> Option<(Term, &str)> {
    if let Some((days, rest)) = period(text) {
        return Some((Term::Days(days), rest));
    }
    if let Some((id, rest)) = clubs::read(text) {
        return Some((Term::Club(id), rest));
    }
    if let Some((value, rest)) = distance(text) {
        let next = strip_any(rest, &["이랑", "랑", "와", "과", "하고", "및", ","]).unwrap_or(rest);
        if let Some((second, tail)) = distance(next) {
            return match (value, second) {
                (Metric::Carry, Metric::Total) | (Metric::Total, Metric::Carry) => {
                    Some((Term::Metric(Metric::Summary), tail))
                }
                _ => None,
            };
        }
        return Some((Term::Metric(value), rest));
    }
    if let Some(rest) = strip_any(text, &["리포트", "레포트", "보고서", "report"]) {
        return Some((Term::Report, rest));
    }
    if let Some(rest) = strip_any(text, &["산술평균", "평균값", "평균", "average"]) {
        return Some((Term::Average, rest));
    }
    if let Some(rest) = request(text) {
        return Some((Term::Request, rest));
    }
    if let Some(rest) = strip_any(
        text,
        &[
            "최근", "지난", "나의", "저의", "내", "제", "연습", "기록", "샷", "친", "좀",
        ],
    ) {
        return Some((Term::Context, rest));
    }
    // Try full words first: "만들어줘" and "이틀" both start with a possible particle.
    let rest = strip_any(
        text,
        &["으로", "로", "의", "을", "를", "은", "는", "만", "이", "가"],
    )?;
    Some((Term::Particle, rest))
}

fn normalize(message: &str) -> String {
    let mut text = String::new();
    for word in message.split_whitespace() {
        // "아이언 7 30일" must keep two numbers, and "3 0일" must not become 30 days.
        if text.ends_with(|c: char| c.is_ascii_digit())
            && word.starts_with(|c: char| c.is_ascii_digit())
        {
            text.push(' ');
        }
        text.push_str(word);
    }
    text.make_ascii_lowercase();
    text
}

/// Pure extraction. Unknown words, conflicting constraints and multiple actions fail closed.
pub fn interpret(message: &str) -> Interpretation {
    parse(message).unwrap_or(Interpretation::Unsupported)
}

fn parse(message: &str) -> Option<Interpretation> {
    if message.chars().nth(256).is_some() {
        return None;
    }
    let normalized = normalize(message);
    let mut text = normalized.trim_end_matches(['?', '!', '.', '~', '？', '！', '。']);
    let mut days = None;
    let mut club = None;
    let mut metric = None;
    let mut report = false;
    let mut average = false;
    let mut action = false;

    let mut allow_particle = false;
    while !text.is_empty() {
        // Never discard an unrecognized tail such as a cancellation, URL or second command.
        let (term, rest) = read_term(text)?;
        let accepts_particle = !matches!(term, Term::Particle | Term::Request);
        match term {
            Term::Days(n) if days.is_none() => days = Some(n),
            Term::Club(id) if club.is_none() => club = Some(id),
            Term::Metric(value) if metric.is_none() => metric = Some(value),
            Term::Report if !report => report = true,
            Term::Average if !average => average = true,
            Term::Request if !action => action = true,
            Term::Context => (),
            Term::Particle if allow_particle => (),
            _ => return None,
        }
        allow_particle = accepts_particle;
        text = rest.trim_start_matches([' ', ',', '?', '？']);
    }

    if !report && metric.is_none() && !(average && (days.is_some() || club.is_some())) {
        return None;
    }
    let explicit_filter = club.is_some() || metric.is_some();
    let filters = ReportFilters {
        aggregation: Aggregation::Average,
        club: club.unwrap_or_else(|| "all".into()),
        metric: metric.unwrap_or(Metric::Summary),
    };
    Some(match days {
        Some(period_days) => Interpretation::Ready {
            intent: Intent::GetReport,
            args: ReportArgs {
                period_days,
                filters,
            },
        },
        None => Interpretation::Clarify {
            missing: [Missing::PeriodDays],
            args: explicit_filter.then_some(filters),
        },
    })
}
