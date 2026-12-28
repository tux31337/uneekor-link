//! Periods, predicates and the requested output are independent phrases.
//! Nothing from this module is used as an identifier or an expression in a database.
use super::{
    clubs, number, read_any, read_term, strip_any, Intent, Interpretation, Metric, Missing,
    PromptArgs, Request, Term,
};
use link_protocol::assistant::shots::{
    Aggregation, Dimension, Direction, Field, Filter, Function, GroupBy, Month, Operator, OrderBy,
    Period, RelativeDay, ShotList, ShotPlan, ShotRatio, Unit, Value, DEFAULT_LIST_LIMIT,
    MAX_FILTERS, MAX_VALUE,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Version {
    Aggregates,
    Extended,
}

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

#[derive(Clone, Copy)]
enum Sort {
    Time(Direction),
    Metric(Direction),
    Distance(Direction),
    Speed(Direction),
}

const SORTS: &[(&str, Sort)] = &[
    ("최신순", Sort::Time(Direction::Desc)),
    ("오래된순", Sort::Time(Direction::Asc)),
    ("시간오름차순", Sort::Time(Direction::Asc)),
    ("시간내림차순", Sort::Time(Direction::Desc)),
    ("오름차순", Sort::Metric(Direction::Asc)),
    ("내림차순", Sort::Metric(Direction::Desc)),
    ("상위", Sort::Metric(Direction::Desc)),
    ("하위", Sort::Metric(Direction::Asc)),
    ("낮은순", Sort::Metric(Direction::Asc)),
    ("높은순", Sort::Metric(Direction::Desc)),
    ("가장낮은", Sort::Metric(Direction::Asc)),
    ("가장높은", Sort::Metric(Direction::Desc)),
    ("짧은순", Sort::Distance(Direction::Asc)),
    ("긴순", Sort::Distance(Direction::Desc)),
    ("가장짧은", Sort::Distance(Direction::Asc)),
    ("가장긴", Sort::Distance(Direction::Desc)),
    ("가장먼", Sort::Distance(Direction::Desc)),
    ("가장멀리간", Sort::Distance(Direction::Desc)),
    ("가장멀리", Sort::Distance(Direction::Desc)),
    ("느린순", Sort::Speed(Direction::Asc)),
    ("빠른순", Sort::Speed(Direction::Desc)),
    ("가장느린", Sort::Speed(Direction::Asc)),
    ("가장빠른", Sort::Speed(Direction::Desc)),
];

// Ordinary get_report requests (including corrections and the date picker) stay on 024.
pub(super) fn applies(text: &str, version: Version) -> bool {
    METRICS.iter().any(|(word, _)| text.contains(word))
        || FUNCTIONS.iter().any(|(word, _)| text.contains(word))
        || MONTHS.iter().any(|(word, _)| text.contains(word))
        || OPERATORS.iter().any(|(word, _)| text.contains(word))
        || FLIGHTS.iter().any(|(word, _)| text.contains(word))
        || text.contains("또는")
        || text.contains('~') && text.contains("사이")
        || version == Version::Extended && extended_request(text)
}

fn extended_request(text: &str) -> bool {
    // "친 샷" can also be context in an implicit average or Power-U request.
    let report =
        "평균 average 리포트 레포트 보고서 report 파워유 power 거리 캐리 토탈 토털 carry total";
    ["비율", "비중", "퍼센트", "몇%", "목록", "리스트"]
        .iter()
        .any(|word| text.contains(word))
        || SORTS.iter().any(|(word, _)| text.contains(word))
        || text.contains('샷') && !report.split(' ').any(|word| text.contains(word))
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

enum Phrase {
    Yesterday,
    List,
    Sort(Sort),
    SortRequest,
    Limit(u32),
    Among,
    Ratio,
    PercentQuestion { of_all: bool },
}

fn phrase(text: &str) -> Option<(Phrase, &str)> {
    if let Some(rest) = text.strip_prefix("어제") {
        return Some((Phrase::Yesterday, rest.strip_prefix('의').unwrap_or(rest)));
    }
    if let Some(rest) = strip_any(text, ["목록", "리스트"]) {
        return Some((Phrase::List, rest));
    }
    if let Some((sort, rest)) = read_any(text, SORTS) {
        return Some((Phrase::Sort(sort), rest));
    }
    if let Some(tail) = text.strip_prefix("정렬") {
        let rest = if tail.is_empty() {
            tail
        } else {
            let (Term::Request(Request::Other), rest) = read_term(tail)? else {
                return None;
            };
            rest
        };
        return Some((Phrase::SortRequest, rest));
    }
    if let Some(rest) = text.strip_prefix("한개").filter(|s| !s.starts_with('월')) {
        return Some((Phrase::Limit(1), rest));
    }
    if let Some((n, suffix)) = number(text) {
        // "2개월" is a duration, never a row count.
        return suffix
            .strip_prefix('개')
            .filter(|s| !s.starts_with('월'))
            .map(|s| (Phrase::Limit(n), s));
    }
    let scope = text.strip_prefix("전체샷").unwrap_or(text);
    if let Some(rest) = strip_any(scope, ["중에서", "중에", "중"]) {
        return Some((Phrase::Among, rest));
    }
    if let Some(rest) = strip_any(text, ["비율", "비중", "퍼센트"]) {
        return Some((Phrase::Ratio, rest));
    }
    let question = text.strip_prefix("전체의").unwrap_or(text);
    let tail = strip_any(question, ["몇퍼센트", "몇%"])?;
    let rest =
        strip_any(tail, ["야", "예요", "인가요", "지", "일까", "인지알려줘"]).unwrap_or(tail);
    Some((
        Phrase::PercentQuestion {
            of_all: question != text,
        },
        rest,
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
    summary_distance: bool,
    request: bool,
    relative: bool,
    per_day: bool,
    shot: bool,
    list: bool,
    sort: Option<Sort>,
    limit: Option<u8>,
    ratio: bool,
    among: Option<usize>,
}

impl Question {
    fn accept(&mut self, phrase: Phrase) -> Option<()> {
        match phrase {
            Phrase::Yesterday if !self.relative && self.period.is_none() => {
                self.period = Some(Period::Relative {
                    relative_day: RelativeDay::Yesterday,
                });
            }
            Phrase::List if !self.list => self.list = true,
            Phrase::Sort(sort) if self.sort.is_none() => self.sort = Some(sort),
            Phrase::SortRequest if self.sort.is_some() && !self.request => self.request = true,
            Phrase::Limit(n) if self.limit.is_none() => self.limit = Some(u8::try_from(n).ok()?),
            Phrase::Ratio if !self.ratio => self.ratio = true,
            Phrase::PercentQuestion { of_all } if !self.request => {
                if of_all && self.among.replace(0).is_some() {
                    return None;
                }
                self.request = true;
                self.ratio = true;
            }
            Phrase::Among if self.among.is_none() && !self.ratio => {
                self.among = Some(self.filters.len())
            }
            _ => return None,
        }
        Some(())
    }

    fn aggregate(mut self, function: Function) -> Option<ShotPlan> {
        if self.per_day && function == Function::Avg {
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
        ShotPlan::new(self.filters, aggregations, self.group_by)
    }

    fn proportion(mut self) -> Option<ShotPlan> {
        if !self.targets.is_empty() {
            return None;
        }
        // "A 중 B" makes the boundary explicit. Otherwise the club scopes the
        // population and all measured predicates describe the numerator.
        let (filters, numerator_filters) = if let Some(index) = self.among {
            let numerator = self.filters.split_off(index);
            (self.filters, numerator)
        } else {
            self.filters
                .into_iter()
                .partition(|f| f.field == Field::Club)
        };
        ShotPlan::ratio(filters, ShotRatio { numerator_filters }, self.group_by)
    }

    fn listing(self) -> Option<ShotPlan> {
        if self.group_by.is_some() || !(self.shot || self.list) {
            return None;
        }
        let metric = |field: Field, direction| (OrderBy::Metric(field), direction);
        let (order_by, direction) = match (self.sort, self.targets.as_slice()) {
            (None, []) => (OrderBy::CreatedAt, Direction::Desc),
            (Some(Sort::Time(dir)), []) => (OrderBy::CreatedAt, dir),
            (Some(Sort::Metric(dir)), [field]) => metric(*field, dir),
            (Some(Sort::Speed(dir)), [field]) if field.dimension() == Dimension::Speed => {
                metric(*field, dir)
            }
            (Some(Sort::Distance(dir)), [field]) if field.dimension() == Dimension::Distance => {
                metric(*field, dir)
            }
            _ => return None,
        };
        ShotPlan::list(
            self.filters,
            ShotList {
                order_by,
                direction,
                limit: self.limit.unwrap_or(DEFAULT_LIST_LIMIT),
            },
        )
    }

    fn finish(mut self, thanked: bool, version: Version) -> Option<Interpretation> {
        let wants_list = self.list || self.limit.is_some() || self.sort.is_some();
        if (thanked && !self.request)
            || (self.among.is_some() && !self.ratio)
            || (self.ratio && self.function.is_some())
            || (wants_list && (self.ratio || self.function.is_some()))
        {
            return None;
        }
        let period = self.period;
        let mut ambiguous = self.ambiguous_distance;
        let plan = if let Some(function) = self.function {
            self.aggregate(function)?
        } else if self.ratio {
            self.proportion()?
        } else if version == Version::Extended {
            // Validate the rest of the ranking (including the limit) before
            // prompting. No provisional metric ever leaves this function.
            if (matches!(self.sort, Some(Sort::Distance(_))) && self.targets.is_empty())
                || (self.summary_distance
                    && self.targets == [Field::Carry, Field::Total]
                    && matches!(self.sort, Some(Sort::Distance(_) | Sort::Metric(_))))
            {
                ambiguous = true;
                self.targets = vec![Field::Carry];
            }
            self.listing()?
        } else {
            return None;
        };
        if ambiguous {
            return Some(Interpretation::Clarify {
                missing: [Missing::DistanceMetric],
                args: None,
            });
        }
        Some(match period {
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

pub(super) fn read(mut text: &str, thanked: bool, version: Version) -> Option<Interpretation> {
    let mut q = Question::default();
    let mut recent = false;
    let mut particle = false;
    while !text.is_empty() {
        let mut allow_particle = true;
        let mut is_recent = false;
        let extra = if version == Version::Extended {
            // The report grammar treats "하나만 보여줘" as polite filler.
            // In a list it is an explicit limit and must never expand to ten.
            phrase(text).or_else(|| {
                text.strip_prefix("하나")
                    .filter(|_| (q.shot || q.list) && q.function.is_none())
                    .map(|rest| (Phrase::Limit(1), rest))
            })
        } else {
            None
        };
        // "비교해줘" can ask for one aggregate per club, never a comparison of periods.
        let rest = if version == Version::Extended
            && q.group_by == Some(GroupBy::Club)
            && q.function.is_some()
            && !q.request
            && matches!(text, "비교해줘" | "비교해줘요" | "비교해주세요")
        {
            q.request = true;
            ""
        } else if let Some((phrase, rest)) = extra {
            q.accept(phrase)?;
            rest
        } else if let Some((calendar_month, rest)) = read_any(text, MONTHS) {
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
            if version == Version::Extended {
                strip_any(
                    rest,
                    ["인", "난", "이난", "가난", "나온", "이나온", "가나온"],
                )
                .unwrap_or(rest)
            } else {
                rest
            }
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
        } else if let Some((filter, rest)) = comparison(text, Field::Carry) {
            // A distance threshold without an explicit carry/total is never executable.
            if q.ambiguous_distance {
                return None;
            }
            q.ambiguous_distance = true;
            if version == Version::Extended {
                q.filters.push(filter);
            }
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
                    if let Some((filter, rest)) = comparison(tail, Field::Carry) {
                        if q.ambiguous_distance {
                            return None;
                        }
                        q.ambiguous_distance = true;
                        if version == Version::Extended {
                            q.filters.push(filter);
                        }
                        rest
                    } else {
                        q.summary_distance = text.starts_with("비거리") || text.starts_with("거리");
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
                Term::Context => {
                    q.shot |= text.starts_with('샷');
                    tail
                }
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
    q.finish(thanked, version)
}
