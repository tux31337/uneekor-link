//! The complete read-only vocabulary. No database names, account selectors or expressions.
use super::{present, CalendarDate, MAX_PERIOD_DAYS};
use serde::{Deserialize, Serialize};

pub const HEADER: &str = "link-shot-query";
pub const VERSION: &str = "1";
pub const EXTENDED_VERSION: &str = "2";
pub const MAX_FILTERS: usize = 6;
pub const MAX_AGGREGATIONS: usize = 8;
pub const DEFAULT_LIST_LIMIT: u8 = 10;
pub const MAX_LIST_LIMIT: u8 = 50;
pub const MAX_IN: usize = 8;
pub const MAX_VALUE: f64 = 1_000_000.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Field {
    Club,
    BallFlightType,
    Carry,
    Total,
    BallSpeed,
    ClubSpeed,
    LaunchAngle,
    SideAngle,
    BackSpin,
    SideSpin,
    TotalSpin,
    SmashFactor,
    AttackAngle,
    DynamicLoft,
    ClubPath,
    ClubFaceAngle,
    FaceToPath,
    SpinAxis,
    DescentAngle,
    ClubLieAngle,
    Apex,
    ApexDistance,
    FlightTime,
    SideTotal,
    SideCarry,
    Run,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dimension {
    Category,
    Distance,
    Speed,
    Angle,
    Spin,
    Time,
    Ratio,
}

impl Field {
    pub fn dimension(self) -> Dimension {
        use Field::*;
        match self {
            Club | BallFlightType => Dimension::Category,
            Carry | Total | Apex | ApexDistance | SideTotal | SideCarry | Run => {
                Dimension::Distance
            }
            BallSpeed | ClubSpeed => Dimension::Speed,
            LaunchAngle | SideAngle | AttackAngle | DynamicLoft | ClubPath | ClubFaceAngle
            | FaceToPath | SpinAxis | DescentAngle | ClubLieAngle => Dimension::Angle,
            BackSpin | SideSpin | TotalSpin => Dimension::Spin,
            FlightTime => Dimension::Time,
            SmashFactor => Dimension::Ratio,
        }
    }

    fn accepts(self, value: &str) -> bool {
        match self {
            Self::Club => {
                matches!(
                    value,
                    "DRIVER"
                        | "WOOD11"
                        | "WEDGE_P"
                        | "WEDGE_A"
                        | "WEDGE_G"
                        | "WEDGE_S"
                        | "WEDGE_L"
                        | "WEDGE_46"
                        | "WEDGE_48"
                        | "WEDGE_50"
                        | "WEDGE_52"
                        | "WEDGE_54"
                        | "WEDGE_56"
                        | "WEDGE_58"
                        | "WEDGE_60"
                ) || matches!(
                    value.strip_prefix("WOOD"),
                    Some("2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
                ) || matches!(
                    value
                        .strip_prefix("IRON")
                        .or_else(|| value.strip_prefix("HYBRID")),
                    Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
                )
            }
            Self::BallFlightType => matches!(
                value,
                "STRAIGHT"
                    | "DRAW"
                    | "FADE"
                    | "HOOK"
                    | "SLICE"
                    | "PULL"
                    | "PULL_HOOK"
                    | "PULL_DRAW"
                    | "PULL_FADE"
                    | "PULL_SLICE"
                    | "PUSH"
                    | "PUSH_HOOK"
                    | "PUSH_DRAW"
                    | "PUSH_FADE"
                    | "PUSH_SLICE"
            ),
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operator {
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
    Between,
    In,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Function {
    Avg,
    Min,
    Max,
    Sum,
    Count,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unit {
    Display,
    Yd,
    Mph,
    #[serde(rename = "km/h")]
    Kmh,
    #[serde(rename = "yd/s")]
    Yds,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Value {
    Number(f64),
    Text(String),
    Numbers(Vec<f64>),
    Labels(Vec<String>),
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Filter {
    pub field: Field,
    pub operator: Operator,
    pub value: Value,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub unit: Option<Unit>,
}

fn distinct<T: PartialEq>(values: &[T]) -> bool {
    values
        .iter()
        .enumerate()
        .all(|(i, v)| !values[..i].contains(v))
}

impl Filter {
    fn valid(&self) -> bool {
        use Dimension::*;
        use Operator::*;
        let dimension = self.field.dimension();
        let valid_unit = match self.unit {
            None => true,
            Some(Unit::Display) => matches!(dimension, Distance | Speed),
            Some(Unit::Yd) => dimension == Distance,
            Some(Unit::Mph | Unit::Kmh | Unit::Yds) => dimension == Speed,
        };
        let number = |v: &f64| dimension != Category && v.abs() <= MAX_VALUE;
        valid_unit
            && match (&self.value, self.operator) {
                (Value::Text(v), Eq | Neq) => self.field.accepts(v),
                (Value::Labels(v), In) => {
                    (1..=MAX_IN).contains(&v.len())
                        && distinct(v)
                        && v.iter().all(|s| self.field.accepts(s))
                }
                (Value::Number(v), Eq | Neq | Gt | Gte | Lt | Lte) => number(v),
                (Value::Numbers(v), Between) => {
                    v.len() == 2 && v[0] <= v[1] && v.iter().all(number)
                }
                (Value::Numbers(v), In) => {
                    (1..=MAX_IN).contains(&v.len()) && distinct(v) && v.iter().all(number)
                }
                _ => false,
            }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Aggregation {
    pub field: Field,
    pub function: Function,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GroupBy {
    Club,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Month {
    Current,
    Previous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelativeDay {
    Yesterday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum Period {
    Days { period_days: u8 },
    Date { date: CalendarDate },
    Month { calendar_month: Month },
    Relative { relative_day: RelativeDay },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OrderBy {
    CreatedAt,
    #[serde(untagged)]
    Metric(Field),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Asc,
    Desc,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShotList {
    pub order_by: OrderBy,
    pub direction: Direction,
    pub limit: u8,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ShotRatio {
    pub numerator_filters: Vec<Filter>,
}

// The three mutually exclusive keys also distinguish plans in a period prompt.
// Keep the original aggregate wire format, including the absence of a type tag.
#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
enum Output {
    Aggregate { aggregations: Vec<Aggregation> },
    List { list: ShotList },
    Ratio { ratio: ShotRatio },
}

/// A prompt may carry a validated plan, but only a query with one period is executable.
#[derive(Debug, PartialEq, Serialize)]
pub struct ShotPlan {
    filters: Vec<Filter>,
    #[serde(flatten)]
    output: Output,
    #[serde(skip_serializing_if = "Option::is_none")]
    group_by: Option<GroupBy>,
}

impl ShotPlan {
    fn validated(filters: Vec<Filter>, output: Output, group_by: Option<GroupBy>) -> Option<Self> {
        let extra = match &output {
            Output::Ratio { ratio } => ratio.numerator_filters.as_slice(),
            _ => &[],
        };
        let mut fields = Vec::new();
        for filter in filters.iter().chain(extra) {
            if fields.len() == MAX_FILTERS || fields.contains(&filter.field) || !filter.valid() {
                return None;
            }
            fields.push(filter.field);
        }
        Some(Self {
            filters,
            output,
            group_by,
        })
    }

    pub fn new(
        filters: Vec<Filter>,
        aggregations: Vec<Aggregation>,
        group_by: Option<GroupBy>,
    ) -> Option<Self> {
        if !(1..=MAX_AGGREGATIONS).contains(&aggregations.len())
            || !distinct(&aggregations)
            || aggregations
                .iter()
                .any(|a| a.field.dimension() == Dimension::Category)
        {
            return None;
        }
        Self::validated(filters, Output::Aggregate { aggregations }, group_by)
    }

    pub fn list(filters: Vec<Filter>, list: ShotList) -> Option<Self> {
        if !(1..=MAX_LIST_LIMIT).contains(&list.limit)
            || matches!(list.order_by, OrderBy::Metric(field) if field.dimension() == Dimension::Category)
        {
            return None;
        }
        Self::validated(filters, Output::List { list }, None)
    }

    pub fn ratio(
        filters: Vec<Filter>,
        ratio: ShotRatio,
        group_by: Option<GroupBy>,
    ) -> Option<Self> {
        if ratio.numerator_filters.is_empty() {
            return None;
        }
        Self::validated(filters, Output::Ratio { ratio }, group_by)
    }

    pub fn during(self, period: Period) -> Option<ShotQuery> {
        let valid = match period {
            Period::Days { period_days } => (1..=MAX_PERIOD_DAYS).contains(&period_days),
            Period::Date { date } => date.is_valid(),
            Period::Month { .. } | Period::Relative { .. } => true,
        };
        valid.then_some(ShotQuery { period, plan: self })
    }
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "Candidate")]
pub struct ShotQuery {
    #[serde(flatten)]
    period: Period,
    #[serde(flatten)]
    plan: ShotPlan,
}

// Deserialize untrusted candidates through the same constructors as the rule interpreter.
// Explicit keys keep duplicate, null and unknown constraints from silently disappearing.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Candidate {
    #[serde(default, deserialize_with = "present")]
    period_days: Option<u8>,
    #[serde(default, deserialize_with = "present")]
    date: Option<CalendarDate>,
    #[serde(default, deserialize_with = "present")]
    calendar_month: Option<Month>,
    #[serde(default, deserialize_with = "present")]
    relative_day: Option<RelativeDay>,
    filters: Vec<Filter>,
    #[serde(default, deserialize_with = "present")]
    aggregations: Option<Vec<Aggregation>>,
    #[serde(default, deserialize_with = "present")]
    list: Option<ShotList>,
    #[serde(default, deserialize_with = "present")]
    ratio: Option<ShotRatio>,
    #[serde(default, deserialize_with = "present")]
    group_by: Option<GroupBy>,
}

impl TryFrom<Candidate> for ShotQuery {
    type Error = &'static str;

    fn try_from(raw: Candidate) -> Result<Self, Self::Error> {
        let period = match (
            raw.period_days,
            raw.date,
            raw.calendar_month,
            raw.relative_day,
        ) {
            (Some(period_days), None, None, None) => Period::Days { period_days },
            (None, Some(date), None, None) => Period::Date { date },
            (None, None, Some(calendar_month), None) => Period::Month { calendar_month },
            (None, None, None, Some(relative_day)) => Period::Relative { relative_day },
            _ => return Err("expected one shot period"),
        };
        let plan = match (raw.aggregations, raw.list, raw.ratio, raw.group_by) {
            (Some(aggregations), None, None, group) => {
                ShotPlan::new(raw.filters, aggregations, group)
            }
            (None, Some(list), None, None) => ShotPlan::list(raw.filters, list),
            (None, None, Some(ratio), group) => ShotPlan::ratio(raw.filters, ratio, group),
            _ => return Err("expected one shot output"),
        };
        plan.and_then(|plan| plan.during(period))
            .ok_or("invalid shot query")
    }
}
