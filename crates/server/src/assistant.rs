//! Interpret the entire sentence before returning any arguments.
mod block;
mod calendar;
mod clubs;
mod pc;
mod request;
mod shots;
pub mod software;

use self::request::Request;
use link_protocol::assistant::{
    Aggregation, CalendarDate, Intent, Interpretation, Metric, Missing, PromptArgs, Reason,
    ReportArgs, ReportFilters, ReportPeriod, MAX_PERIOD_DAYS,
};

/// Why a sentence was refused. The app sees `unsupported` for both.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Cancelled, contradictory, or outside this report. No other interpreter may retry it.
    Blocked,
    /// Only unfamiliar wording was left over. This does not prove the request is safe.
    Unknown,
}

/// The longest match wins, so "얼마나" is never read as "얼마" with a leftover syllable.
fn read_any<'a, T: Copy>(text: &'a str, words: &[(&str, T)]) -> Option<(T, &'a str)> {
    words
        .iter()
        .filter_map(|(word, value)| text.strip_prefix(word).map(|rest| (*value, rest)))
        .min_by_key(|(_, rest)| rest.len())
}

fn strip_any<'a, 'w>(text: &'a str, words: impl IntoIterator<Item = &'w str>) -> Option<&'a str> {
    words
        .into_iter()
        .filter_map(|word| text.strip_prefix(word))
        .min_by_key(|rest| rest.len())
}

/// Gives "요" back when it starts "요즘" or "요새", as in "보여줘 요즘 드라이버 캐리".
fn return_yo<'a>(text: &'a str, rest: &'a str) -> &'a str {
    let read = text.len() - rest.len();
    if rest.starts_with(['즘', '새']) && text[..read].ends_with('요') {
        &text[read - '요'.len_utf8()..]
    } else {
        rest
    }
}

/// Zero, a leading zero and overflow all become numbers that no unit or club accepts.
fn number(text: &str) -> Option<(u32, &str)> {
    let len = text.bytes().take_while(u8::is_ascii_digit).count();
    let (digits, rest) = text.split_at(len);
    let value = match digits {
        "" => return None,
        _ if digits.starts_with('0') => 0,
        _ => digits.parse().unwrap_or(u32::MAX),
    };
    Some((value, rest))
}

fn period(text: &str) -> Option<(Term, &str)> {
    // A month is 30 days. A named month such as "9월" is never a length.
    const UNITS: &[(&str, u32)] = &[
        ("일", 1),
        ("주일", 7),
        ("주", 7),
        ("개월", 30),
        ("달", 30),
        ("년", 365),
        ("월", u32::MAX),
    ];
    const NAMED: &[(&str, u32)] = &[
        ("오늘", 1),
        ("오늘하루", 1),
        ("하루", 1),
        ("이틀", 2),
        ("사흘", 3),
        ("나흘", 4),
        ("닷새", 5),
        ("엿새", 6),
        ("일주일", 7),
        ("일주", 7),
        ("한주", 7),
        ("열흘", 10),
        ("두주", 14),
        ("보름", 15),
        ("세주", 21),
        ("네주", 28),
        ("한달", 30),
        ("두달", 60),
        ("세달", 90),
        ("석달", 90),
        ("네달", 120),
        ("넉달", 120),
    ];
    let (days, tail) = match number(text) {
        Some((n, suffix)) => {
            let (unit, tail) = read_any(suffix, UNITS)?;
            (n.saturating_mul(unit), tail)
        }
        None => read_any(text, NAMED)?,
    };
    let rest = strip_any(tail, ["동안", "간", "치", "기간"]).unwrap_or(tail);
    let rest = strip_any(rest, ["정도", "쯤"]).unwrap_or(rest);
    let rest = strip_any(rest, ["동안", "간", "치"]).unwrap_or(rest);
    // "30일 전" is a date, while "30일 전체 클럽" is a length followed by a club.
    let ago = rest.starts_with('전') && !rest.starts_with("전체");
    let term = match u8::try_from(days) {
        Ok(days @ 1..=MAX_PERIOD_DAYS) if !ago => Term::Days {
            days,
            // "하루 평균" and "1일 평균" may ask for a value per day.
            per_day: days == 1 && !text.starts_with("오늘") && rest == tail,
        },
        _ => Term::Refused,
    };
    Some((term, rest))
}

fn distance(text: &str) -> Option<(Metric, &str)> {
    use Metric::*;
    if let Some(rest) = strip_any(text, ["캐리비거리", "캐리거리", "캐리", "carry"]) {
        return Some((Carry, rest));
    }
    if let Some(rest) = strip_any(
        text,
        ["총비거리", "총거리", "토탈거리", "토탈", "토털", "total"],
    ) {
        return Some((Total, rest));
    }
    text.strip_prefix("비거리").map(|rest| (Summary, rest))
}

/// "캐리 평균이랑 총거리", "캐리, 그리고 총거리 둘 다". `None` when no second distance follows.
fn distances(text: &str) -> Option<(Term, &str)> {
    const JOINS: &str = "이랑 랑 와 과 하고 그리고 및 , / + &";
    let (first, rest) = distance(text)?;
    let joined =
        strip_any(rest.strip_prefix("평균").unwrap_or(rest), JOINS.split(' ')).map(|next| {
            let next = next.strip_prefix("그리고").unwrap_or(next);
            next.strip_prefix("평균").unwrap_or(next)
        });
    let (second, tail) = distance(joined.unwrap_or(rest))?;
    if !matches!(
        (first, second),
        (Metric::Carry, Metric::Total) | (Metric::Total, Metric::Carry)
    ) {
        return Some((Term::Refused, tail));
    }
    let both = ["둘다", "각각", "모두", "전부", "같이", "함께"];
    let object = strip_any(tail, ["를", "을"]).unwrap_or(tail);
    let tail = strip_any(object, both).unwrap_or(tail);
    Some((Term::Metric(Metric::Summary), tail))
}

// Verbs that count as an action even in a form that `request` does not accept, e.g. "보여주고".
const ACTIONS: &str = "보여 알려 만들 뽑 계산 조회 정리 작성 생성 확인 띄워 찾아";
// Words that change nothing in a report request, wherever they stand.
const CONTEXT: &str = "나의 저의 나는 저는 내 제 나한테 저한테 나에게 저에게 \
                       샷들 샷 친 쳤던 자료 데이터 결과 값 수치 기준 형식 형태";
const PARTICLES: &str = "으로 로 의 을 를 은 는 만 이 가 요 이요 고 이고 만으로 \
                         것 거 걸 걸로 것으로 거로 으로하면 로하면 으로보면 로보면 \
                         으로해서 로해서 에대한 에대해 에대해서";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Period,
    Club,
    Metric,
}

enum Term {
    Date(CalendarDate),
    Days {
        days: u8,
        per_day: bool,
    },
    Club(String),
    Metric(Metric),
    /// A bare "거리": both distances, or just a noun in "캐리 평균 거리".
    Distance,
    Report,
    PowerU,
    Average,
    /// "기간은", "클럽은", "지표는" in front of a condition.
    Label(Kind),
    Request(Request),
    Action,
    /// "말고", "대신", "아니고" between two conditions.
    Change,
    Recent,
    Context,
    Particle,
    /// Understood, but not something this report can do.
    Refused,
}

fn read_term(text: &str) -> Option<(Term, &str)> {
    if let Some((date, rest)) = calendar::read(text) {
        return Some((Term::Date(date), rest));
    }
    if let Some(found) = period(text) {
        return Some(found);
    }
    if let Some((id, rest)) = clubs::read(text) {
        return Some((id.map_or(Term::Refused, Term::Club), rest));
    }
    if let Some((value, rest)) = distance(text) {
        return distances(text).or(Some((Term::Metric(value), rest)));
    }
    if let Some(rest) = text.strip_prefix("거리") {
        return Some((Term::Distance, rest));
    }
    if let Some(rest) = strip_any(text, ["리포트", "레포트", "보고서", "report"]) {
        return Some((Term::Report, rest));
    }
    if let Some(rest) = strip_any(text, ["파워유", "power-u", "poweru"]) {
        return Some((Term::PowerU, rest));
    }
    if let Some(rest) = strip_any(
        text,
        [
            "산술평균",
            "평균값",
            "평균치",
            "평균적으로",
            "평균",
            "average",
        ],
    ) {
        return Some((Term::Average, rest));
    }
    if let Some((request, rest)) = request::read(text) {
        return Some((Term::Request(request), return_yo(text, rest)));
    }
    if let Some(rest) = strip_any(text, ACTIONS.split(' ')) {
        return Some((Term::Action, rest));
    }
    if let Some(rest) = strip_any(text, ["말고", "대신", "아니고", "아니라"]) {
        return Some((Term::Change, rest));
    }
    let labels = [
        ("기간", Kind::Period),
        ("클럽", Kind::Club),
        ("지표", Kind::Metric),
        ("항목", Kind::Metric),
    ];
    if let Some((kind, rest)) = read_any(text, &labels) {
        return Some((Term::Label(kind), rest));
    }
    if let Some(rest) = strip_any(text, ["최근에", "최근", "지난", "요즘", "요새"]) {
        return Some((Term::Recent, rest));
    }
    if let Some(rest) = strip_any(text, ["연습", "기록"]) {
        // "연습한 드라이버", but "연습 한 달" and "기록 한번 보여줘".
        let done = rest.strip_prefix('한');
        let rest = done
            .filter(|rest| !rest.starts_with(['달', '주', '번']))
            .unwrap_or(rest);
        return Some((Term::Context, rest.strip_prefix("에서").unwrap_or(rest)));
    }
    if let Some(rest) = strip_any(text, CONTEXT.split(' ')) {
        return Some((Term::Context, rest.strip_prefix("에서").unwrap_or(rest)));
    }
    // Try full words first: "만들어줘" and "이틀" both start with a possible particle.
    let rest = strip_any(text, PARTICLES.split(' '))?;
    if text[..text.len() - rest.len()].ends_with(['로', '것', '거']) {
        // "7일로만 보여줘", but "7일로 만들어줘".
        let ending = strip_any(rest, ["만", "는", "은", "을", "를"]);
        let ending = ending.filter(|rest| !rest.starts_with('들'));
        return Some((Term::Particle, ending.unwrap_or(rest)));
    }
    Some((Term::Particle, return_yo(text, rest)))
}

/// Removes spaces and turns sentence marks into commas.
fn normalize(message: &str) -> String {
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_digit());
    let mut text = String::new();
    let mut spaced = false;
    let mut chars = message.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() {
            spaced = true;
            continue;
        }
        // "아이언 7 30일" must keep two numbers, and "3 0일" must not become 30 days.
        if spaced && digit(Some(c)) && digit(text.chars().last()) {
            text.push(' ');
        }
        spaced = false;
        // "1.5일" and "example.com" keep their points instead of becoming two sentences.
        let ascii = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
        let point = c == '.' && ascii(text.chars().last()) && ascii(chars.peek().copied());
        text.push(match c {
            '.' | '?' | '!' | '…' | '。' | '？' | '！' | '，' if !point => ',',
            _ => c.to_ascii_lowercase(),
        });
    }
    text
}

/// Words that mean nothing here, but only at the very start or the very end.
fn trim_ends(text: &str) -> (&str, bool) {
    const LEADS: [&str; 3] = ["혹시", "부탁인데", "부탁인데요"];
    const THANKS: [&str; 5] = ["고마워", "고마워요", "고맙습니다", "감사해요", "감사합니다"];
    let marks = |c| matches!(c, ' ' | ',' | '~' | 'ㅎ' | 'ㅋ');
    let text =
        strip_any(text, LEADS).map_or(text, |rest| return_yo(text, rest).trim_start_matches(','));
    let text = text.trim_end_matches(marks);
    match THANKS.iter().find_map(|word| text.strip_suffix(word)) {
        Some(rest) => (rest.trim_end_matches(marks), true),
        None => (text, false),
    }
}

/// Pure extraction. Unknown words, conflicting constraints and multiple actions fail closed.
pub fn interpret(message: &str) -> Interpretation {
    try_interpret(message).unwrap_or(Interpretation::Unsupported)
}

/// Same as [`interpret`], but keeps the reason for a refusal inside the server.
pub fn try_interpret(message: &str) -> Result<Interpretation, Refusal> {
    parse(message, None)
}

/// Keep v1 clients on the original aggregate-only grammar.
pub fn interpret_with_aggregates(message: &str) -> Interpretation {
    parse(message, Some(shots::Version::Aggregates)).unwrap_or(Interpretation::Unsupported)
}

/// The CLI and clients with the v2 validator support all three outputs.
pub fn interpret_with_shots(message: &str) -> Interpretation {
    parse(message, Some(shots::Version::Extended)).unwrap_or(Interpretation::Unsupported)
}

fn parse(message: &str, version: Option<shots::Version>) -> Result<Interpretation, Refusal> {
    // The unread end of a long message may hold a cancellation.
    if message.chars().nth(256).is_some() {
        return Err(Refusal::Blocked);
    }
    // Only complete, single PC phrases may bypass the report-specific block list.
    if let Some(intent) = pc::read(message) {
        return Ok(Interpretation::Ready(intent));
    }
    let normalized = normalize(message);
    // Select one grammar up front. Never retry a refusal with a more permissive interpreter.
    let shots = version.filter(|v| shots::applies(&normalized, *v));
    if block::stops(message, &normalized, shots) {
        return Err(Refusal::Blocked);
    }
    let (mut text, thanked) = trim_ends(&normalized);
    if let Some(version) = shots {
        return shots::read(text, thanked, version).ok_or(Refusal::Blocked);
    }
    let mut days = None;
    let mut date = None;
    let mut relative = false;
    let mut per_day = false;
    let mut club = None;
    let mut metric = None;
    let mut report = false;
    let mut power_u = false;
    let mut average = false;
    let mut action = None;
    let mut changed = false;
    let mut replaced = (None, None);

    // The condition just read, and the kind that has to follow "말고" or "클럽은".
    let mut previous = None;
    let mut expected = None;
    let mut unknown = false;
    let mut recent = false;
    let mut after_average = false;
    let mut allow_particle = false;
    while !text.is_empty() {
        let (term, rest) = read_term(text).unwrap_or_else(|| {
            // Keep reading past an unknown word: a second action or period may follow it.
            unknown = true;
            let digits = text.bytes().take_while(u8::is_ascii_digit).count();
            let first = text.chars().next().map_or(0, char::len_utf8);
            (Term::Context, &text[digits.max(first)..])
        });
        let accepts_particle = !matches!(
            term,
            Term::Particle | Term::Request(_) | Term::Action | Term::Change
        );
        let kind = match term {
            Term::Days { .. } | Term::Date(_) => Some(Kind::Period),
            Term::Club(_) => Some(Kind::Club),
            Term::Metric(_) | Term::Distance => Some(Kind::Metric),
            Term::Particle => previous,
            _ => None,
        };
        if !matches!(term, Term::Recent | Term::Context | Term::Particle) {
            match expected.take() {
                Some((wanted, refusal)) if kind != Some(wanted) => match refusal {
                    // "드라이버 말고 30일" replaces nothing.
                    Refusal::Blocked => return Err(refusal),
                    Refusal::Unknown => unknown = true,
                },
                _ => (),
            }
        }
        let is_recent = matches!(term, Term::Recent);
        let is_request = matches!(term, Term::Request(_));
        let is_average = matches!(term, Term::Average);
        match term {
            Term::Days {
                days: n,
                per_day: rate,
            } if days.is_none() && date.is_none() => {
                days = Some(n);
                per_day = rate && !(recent && text.starts_with('1'));
            }
            Term::Date(value) if date.is_none() && days.is_none() && !changed && !relative => {
                date = Some(value);
            }
            Term::Club(id) if club.is_none() => club = Some(id),
            Term::Metric(value) if metric.is_none() => metric = Some(value),
            Term::Distance if metric.is_none() => metric = Some(Metric::Summary),
            Term::Distance if after_average => (),
            Term::Report if !report => report = true,
            Term::PowerU if !power_u => power_u = true,
            Term::Average if !average => average = true,
            Term::Request(request) if action.is_none() => action = Some(request),
            Term::Action if action.is_none() => {
                action = Some(Request::Other);
                unknown = true;
            }
            Term::Change if !changed && date.is_none() => {
                replaced = match previous {
                    Some(Kind::Period) => (days.take(), None),
                    Some(Kind::Club) => (None, club.take()),
                    _ => return Err(Refusal::Blocked),
                };
                changed = true;
                expected = previous.map(|kind| (kind, Refusal::Blocked));
            }
            Term::Label(kind) => expected = Some((kind, Refusal::Unknown)),
            Term::Recent if date.is_none() => relative = true,
            Term::Context => (),
            Term::Particle => unknown |= !allow_particle,
            // A second period, club, metric, report or action, or a known exclusion.
            _ => return Err(Refusal::Blocked),
        }
        previous = kind;
        recent = is_recent;
        after_average = is_average;
        allow_particle = accepts_particle;
        // "보여줘~ 최근 7일" is two sentences, while "7일~14일" is a range.
        text = rest.trim_start_matches(|c| matches!(c, ' ' | ',') || (c == '~' && is_request));
    }

    // "드라이버 얼마나 나가?" asks for that club's average. Without a club, "얼마나 나갔어?"
    // may ask how often the user went out.
    average |= action == Some(Request::Distance) && club.is_some() && metric.is_none();

    match expected {
        // A change with no replacement.
        Some((_, Refusal::Blocked)) => return Err(Refusal::Blocked),
        Some((_, Refusal::Unknown)) => unknown = true,
        None => (),
    }
    // "7일 말고 일주일" changes nothing.
    let same = (replaced.0.is_some() && replaced.0 == days)
        || (replaced.1.is_some() && replaced.1 == club);
    // A change that would also have to ask for the period is left to the picker.
    if same || (changed && days.is_none()) || (per_day && average) {
        return Err(Refusal::Blocked);
    }
    // Thanks without a request may refer to an earlier answer.
    if unknown || (thanked && action.is_none()) {
        return Err(Refusal::Unknown);
    }
    let period = date
        .map(|date| ReportPeriod::Date { date })
        .or_else(|| days.map(|period_days| ReportPeriod::Days { period_days }));
    if power_u {
        // Never turn a lookup, correction or mixed request into an upload proposal.
        if action != Some(Request::Create) || changed || average || metric.is_some() {
            return Err(Refusal::Blocked);
        }
        return Ok(Interpretation::Ready(Intent::CreateReport { period, club }));
    }
    let enough = report || metric.is_some() || (average && (period.is_some() || club.is_some()));
    if !enough {
        return Err(Refusal::Unknown);
    }
    let explicit_filter = club.is_some() || metric.is_some();
    if report
        && !average
        && metric.is_none()
        && (club.is_none() || date.is_some())
        && days.is_none()
        && matches!(action, None | Some(Request::Create))
    {
        return Ok(Interpretation::Clarify {
            missing: [Missing::ReportKind],
            args: date.map(|date| PromptArgs::OnDate { date, club }),
        });
    }
    let filters = ReportFilters {
        aggregation: Aggregation::Average,
        club: club.unwrap_or_else(|| "all".into()),
        metric: metric.unwrap_or(Metric::Summary),
    };
    let Some(period) = period else {
        return Ok(Interpretation::Clarify {
            missing: [Missing::PeriodDays],
            args: explicit_filter.then_some(PromptArgs::Filters(filters)),
        });
    };
    let args = ReportArgs { period, filters };
    Ok(if changed {
        Interpretation::ConfirmChange {
            reason: Reason::ConfirmChange,
            candidate: args,
        }
    } else {
        Interpretation::Ready(Intent::GetReport(args))
    })
}
