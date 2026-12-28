//! A metric, an optional comparison and an aggregate are independent phrases.
//! Nothing from this module is used as an identifier or an expression in a database.
use super::{
    clubs, read_any, read_term, strip_any, Intent, Interpretation, Metric, Missing, PromptArgs,
    Request, Term,
};
use link_protocol::assistant::shots::{
    Aggregation, Dimension, Field, Filter, Function, GroupBy, Month, Operator, Period, ShotPlan,
    Unit, Value, MAX_FILTERS, MAX_VALUE,
};

const METRICS: &[(&str, Field)] = &[
    ("볼스피드", Field::BallSpeed),
    ("볼속도", Field::BallSpeed),
    ("클럽스피드", Field::ClubSpeed),
    ("헤드스피드", Field::ClubSpeed),
    ("발사각", Field::LaunchAngle),
    ("런치앵글", Field::LaunchAngle),
    ("사이드앵글", Field::SideAngle),
    ("발사방향", Field::SideAngle),
    ("백스핀", Field::BackSpin),
    ("사이드스핀", Field::SideSpin),
    ("총스핀", Field::TotalSpin),
    ("토탈스핀", Field::TotalSpin),
    ("스매시팩터", Field::SmashFactor),
    ("스매쉬팩터", Field::SmashFactor),
    ("어택앵글", Field::AttackAngle),
    ("입사각", Field::AttackAngle),
    ("다이나믹로프트", Field::DynamicLoft),
    ("다이내믹로프트", Field::DynamicLoft),
    ("클럽패스", Field::ClubPath),
    ("클럽페이스앵글", Field::ClubFaceAngle),
    ("페이스앵글", Field::ClubFaceAngle),
    ("페이스각", Field::ClubFaceAngle),
    ("페이스투패스", Field::FaceToPath),
    ("스핀축", Field::SpinAxis),
    ("스핀액시스", Field::SpinAxis),
    ("낙하각", Field::DescentAngle),
    ("라이각", Field::ClubLieAngle),
    ("최고높이", Field::Apex),
    ("최대높이", Field::Apex),
    ("정점높이", Field::Apex),
    ("에이펙스", Field::Apex),
    ("정점거리", Field::ApexDistance),
    ("비행시간", Field::FlightTime),
    ("좌우편차", Field::SideTotal),
    ("착지편차", Field::SideCarry),
    ("런거리", Field::Run),
    ("런", Field::Run),
];

const FLIGHTS: &[(&str, &str)] = &[
    ("스트레이트", "STRAIGHT"),
    ("드로우", "DRAW"),
    ("페이드", "FADE"),
    ("훅", "HOOK"),
    ("슬라이스", "SLICE"),
    ("풀", "PULL"),
    ("푸시", "PUSH"),
    ("풀훅", "PULL_HOOK"),
    ("풀드로우", "PULL_DRAW"),
    ("풀페이드", "PULL_FADE"),
    ("풀슬라이스", "PULL_SLICE"),
    ("푸시훅", "PUSH_HOOK"),
    ("푸시드로우", "PUSH_DRAW"),
    ("푸시페이드", "PUSH_FADE"),
    ("푸시슬라이스", "PUSH_SLICE"),
];

const FUNCTIONS: &[(&str, Function)] = &[
    ("최대", Function::Max),
    ("최고", Function::Max),
    ("최장", Function::Max),
    ("최댓값", Function::Max),
    ("최대값", Function::Max),
    ("최소", Function::Min),
    ("최저", Function::Min),
    ("최솟값", Function::Min),
    ("최소값", Function::Min),
    ("합계", Function::Sum),
    ("총합", Function::Sum),
    ("합산", Function::Sum),
    ("개수", Function::Count),
    ("횟수", Function::Count),
    ("몇개", Function::Count),
    ("몇번", Function::Count),
    ("샷수", Function::Count),
];

const OPERATORS: &[(&str, Operator)] = &[
    ("이상", Operator::Gte),
    ("이하", Operator::Lte),
    ("초과", Operator::Gt),
    ("넘긴", Operator::Gt),
    ("넘는", Operator::Gt),
    ("미만", Operator::Lt),
    ("같은", Operator::Eq),
    ("와같은", Operator::Eq),
    ("과같은", Operator::Eq),
    ("아닌", Operator::Neq),
    ("가아닌", Operator::Neq),
    ("이아닌", Operator::Neq),
];

const MONTHS: &[(&str, Month)] = &[
    ("이번달", Month::Current),
    ("지난달", Month::Previous),
    ("저번달", Month::Previous),
];

// Ordinary get_report requests (including corrections and the date picker) stay on 024.
pub(super) fn applies(text: &str) -> bool {
    METRICS.iter().any(|(word, _)| text.contains(word))
        || FUNCTIONS.iter().any(|(word, _)| text.contains(word))
        || MONTHS.iter().any(|(word, _)| text.contains(word))
        || OPERATORS.iter().any(|(word, _)| text.contains(word))
        || FLIGHTS.iter().any(|(word, _)| text.contains(word))
        || text.contains("또는")
        || text.contains('~') && text.contains("사이")
}

fn decimal(text: &str) -> Option<(f64, &str)> {
    let unsigned = text.strip_prefix(['-', '−', '+']).unwrap_or(text);
    let digits = unsigned.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || (digits > 1 && unsigned.starts_with('0')) {
        return None;
    }
    let mut end = digits;
    if let Some(fraction) = unsigned[digits..].strip_prefix('.') {
        let places = fraction.bytes().take_while(u8::is_ascii_digit).count();
        if !(1..=6).contains(&places) {
            return None;
        }
        end += places + 1;
    }
    let value = unsigned[..end].parse::<f64>().ok()?;
    let signed = if text.starts_with(['-', '−']) {
        -value
    } else {
        value
    };
    (value <= MAX_VALUE).then_some((signed, &unsigned[end..]))
}

fn unit(text: &str, dimension: Dimension) -> (Option<Unit>, &str) {
    let words: &[(&str, Option<Unit>)] = match dimension {
        Dimension::Speed => &[
            ("m/s", None),
            ("mph", Some(Unit::Mph)),
            ("km/h", Some(Unit::Kmh)),
            ("yd/s", Some(Unit::Yds)),
        ],
        Dimension::Distance => &[
            ("m", None),
            ("미터", None),
            ("yd", Some(Unit::Yd)),
            ("야드", Some(Unit::Yd)),
        ],
        Dimension::Angle => &[("도", None), ("°", None)],
        Dimension::Spin => &[("rpm", None)],
        Dimension::Time => &[("초", None), ("s", None)],
        Dimension::Ratio | Dimension::Category => &[],
    };
    read_any(text, words).unwrap_or_else(|| {
        let display = matches!(dimension, Dimension::Speed | Dimension::Distance);
        (display.then_some(Unit::Display), text)
    })
}

fn comparison(text: &str, field: Field) -> Option<(Filter, &str)> {
    let start = strip_any(text, ["가", "이", "는", "은"]).unwrap_or(text);
    let (first, rest) = decimal(start)?;
    let (mut unit_value, tail) = unit(rest, field.dimension());
    let (operator, value, rest) = if let Some(next) = tail.strip_prefix('~') {
        let (second, rest2) = decimal(next)?;
        let (last_unit, end) = unit(rest2, field.dimension());
        // A trailing unit covers both ends. Don't silently mix units in a range.
        if (tail != rest && unit_value != last_unit) || first > second {
            return None;
        }
        unit_value = last_unit;
        (
            Operator::Between,
            Value::Numbers(vec![first, second]),
            end.strip_prefix("사이").unwrap_or(end),
        )
    } else {
        let (op, end) = read_any(tail, OPERATORS)?;
        (op, Value::Number(first), end)
    };
    let rest = strip_any(
        rest,
        ["인", "이고", "이고서", "일때", "인경우", "인데", "이며"],
    )
    .unwrap_or(rest);
    Some((
        Filter {
            field,
            operator,
            value,
            unit: unit_value,
        },
        rest,
    ))
}

// Only an explicit list of values of the same category can become IN.
// An OR between different predicates must not turn into an AND.
fn label(field: Field, first: String, mut text: &str) -> Option<(Filter, &str)> {
    let mut labels = vec![first];
    while let Some(next) = text.strip_prefix("또는") {
        let (label, rest) = match field {
            Field::Club => {
                let (id, rest) = clubs::read(next)?;
                (id?, rest)
            }
            Field::BallFlightType => {
                let (label, rest) = read_any(next, FLIGHTS)?;
                (label.to_owned(), rest)
            }
            _ => return None,
        };
        labels.push(label);
        text = rest;
    }
    let excluded = strip_any(text, ["이아닌", "가아닌", "아닌"]);
    let (operator, value) = match (labels.len(), excluded) {
        (1, Some(_)) => (Operator::Neq, Value::Text(labels.pop()?)),
        (1, None) => (Operator::Eq, Value::Text(labels.pop()?)),
        (_, None) => (Operator::In, Value::Labels(labels)),
        _ => return None,
    };
    Some((
        Filter {
            field,
            operator,
            value,
            unit: None,
        },
        excluded.unwrap_or(text),
    ))
}

#[derive(Default)]
struct Question {
    period: Option<Period>,
    filters: Vec<Filter>,
    group_by: Option<GroupBy>,
    function: Option<Function>,
    targets: Vec<Field>,
    ambiguous_distance: bool,
    request: bool,
    relative: bool,
    per_day: bool,
}

impl Question {
    fn finish(mut self, thanked: bool) -> Option<Interpretation> {
        let function = self.function?;
        if (thanked && !self.request) || (self.per_day && function == Function::Avg) {
            return None;
        }
        // All eligible swings have a measured carry. Count it to count shots.
        if function == Function::Count && self.targets.is_empty() {
            self.targets.push(Field::Carry);
        }
        let mut aggregations = Vec::new();
        for field in self.targets {
            aggregations.push(Aggregation { field, function });
            if function != Function::Count {
                aggregations.push(Aggregation {
                    field,
                    function: Function::Count,
                });
            }
        }
        let plan = ShotPlan::new(self.filters, aggregations, self.group_by)?;
        if self.ambiguous_distance {
            return Some(Interpretation::Clarify {
                missing: [Missing::DistanceMetric],
                args: None,
            });
        }
        Some(match self.period {
            Some(period) => Interpretation::Ready(Intent::QueryShots(plan.during(period)?)),
            None => Interpretation::Clarify {
                missing: [Missing::ShotPeriod],
                args: Some(PromptArgs::Shots(plan)),
            },
        })
    }

    fn measure<'a>(&mut self, field: Field, tail: &'a str) -> &'a str {
        if let Some((filter, rest)) = comparison(tail, field) {
            self.filters.push(filter);
            rest
        } else {
            self.targets.push(field);
            tail
        }
    }
}

pub(super) fn read(mut text: &str, thanked: bool) -> Option<Interpretation> {
    let mut q = Question::default();
    let mut recent = false;
    let mut particle = false;
    while !text.is_empty() {
        let mut allow_particle = true;
        let mut is_recent = false;
        let rest = if let Some((calendar_month, rest)) = read_any(text, MONTHS) {
            if q.relative || q.period.is_some() {
                return None;
            }
            q.period = Some(Period::Month { calendar_month });
            rest
        } else if let Some((field, tail)) = read_any(text, METRICS) {
            q.measure(field, tail)
        } else if let Some((flight, tail)) = read_any(text, FLIGHTS) {
            let (filter, rest) = label(Field::BallFlightType, flight.to_owned(), tail)?;
            q.filters.push(filter);
            rest
        } else if let Some((function, tail)) = read_any(text, FUNCTIONS) {
            if q.function.replace(function).is_some() {
                return None;
            }
            if text.starts_with("몇") {
                if q.request {
                    return None;
                }
                q.request = true;
                strip_any(tail, ["야", "예요", "인가요", "지", "일까", "인지알려줘"])
                    .unwrap_or(tail)
            } else {
                tail
            }
        } else if let Some((_, rest)) = comparison(text, Field::Carry) {
            // A distance threshold without an explicit carry/total is never executable.
            if q.ambiguous_distance {
                return None;
            }
            q.ambiguous_distance = true;
            rest
        } else {
            let (term, tail) = read_term(text)?;
            match term {
                Term::Days { days, per_day } if q.period.is_none() => {
                    q.period = Some(Period::Days { period_days: days });
                    q.per_day = per_day && !(recent && text.starts_with('1'));
                    tail
                }
                Term::Date(date) if !q.relative && q.period.is_none() => {
                    q.period = Some(Period::Date { date });
                    tail
                }
                Term::Recent if !q.relative && q.period.is_none() => {
                    q.relative = true;
                    is_recent = true;
                    tail
                }
                Term::Club(id) if id == "all" => {
                    if q.group_by.replace(GroupBy::Club).is_some() {
                        return None;
                    }
                    tail
                }
                Term::Club(id) => {
                    let (filter, rest) = label(Field::Club, id, tail)?;
                    q.filters.push(filter);
                    rest
                }
                Term::Metric(Metric::Carry) => q.measure(Field::Carry, tail),
                Term::Metric(Metric::Total) => q.measure(Field::Total, tail),
                Term::Metric(Metric::Summary) | Term::Distance => {
                    if let Some((_, rest)) = comparison(tail, Field::Carry) {
                        if q.ambiguous_distance {
                            return None;
                        }
                        q.ambiguous_distance = true;
                        rest
                    } else {
                        q.targets.extend([Field::Carry, Field::Total]);
                        tail
                    }
                }
                Term::Average if q.function.is_none() => {
                    q.function = Some(Function::Avg);
                    tail
                }
                Term::Request(Request::Other) if !q.request => {
                    q.request = true;
                    allow_particle = false;
                    tail
                }
                Term::Particle if particle => {
                    allow_particle = false;
                    tail
                }
                Term::Context => tail,
                _ => return None,
            }
        };
        if q.filters.len() > MAX_FILTERS {
            return None;
        }
        particle = allow_particle;
        recent = is_recent;
        text = rest.trim_start_matches([' ', ',']);
    }
    q.finish(thanked)
}
