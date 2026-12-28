//! A match grants no permission to run a PC action or upload shots.
use serde::{Deserialize, Serialize};

pub mod shots;

pub const SOFTWARE_HEADER: &str = "link-software-intent";
pub const SOFTWARE_VERSION: &str = "1";

/// The catalog includes standalone Refine. It has no standalone game command.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareProduct {
    Gameday,
    View,
    Refine,
    RefinePlus,
    Aimy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareAction {
    Install,
    Update,
    Download,
    Start,
    Stop,
}

pub const MAX_PERIOD_DAYS: u8 = 90;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InterpretRequest {
    pub message: String,
    pub time_zone: String,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Interpretation {
    Ready(Intent),
    Clarify {
        missing: [Missing; 1],
        #[serde(skip_serializing_if = "Option::is_none")]
        args: Option<PromptArgs>,
    },
    /// "A 말고 B". Nothing is queried until the user confirms the candidate.
    #[serde(rename = "clarify")]
    ConfirmChange {
        reason: Reason,
        candidate: ReportArgs,
    },
    Unsupported,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "intent", content = "args", rename_all = "snake_case")]
pub enum Intent {
    GetReport(ReportArgs),
    QueryShots(shots::ShotQuery),
    /// Omitted filters leave the selection to the phone. No shots are authorized.
    CreateReport {
        #[serde(flatten)]
        period: Option<ReportPeriod>,
        #[serde(skip_serializing_if = "Option::is_none")]
        club: Option<String>,
    },
    /// A proposal for the existing confirmation screen. Never includes a PC or a credential.
    PcCommand {
        action: crate::Action,
    },
    ManageSoftware {
        product: SoftwareProduct,
        action: SoftwareAction,
    },
    GetOccupancy {},
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum PromptArgs {
    SoftwareAction {
        action: SoftwareAction,
    },
    SoftwareProduct {
        product: SoftwareProduct,
        actions: Vec<SoftwareAction>,
    },
    Filters(ReportFilters),
    Shots(shots::ShotPlan),
    OnDate {
        date: CalendarDate,
        #[serde(skip_serializing_if = "Option::is_none")]
        club: Option<String>,
    },
}

/// The phone resolves an omitted year against its own calendar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CalendarDate {
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub year: Option<u16>,
    pub month: u8,
    pub day: u8,
}

// Optional keys may be omitted, but explicit null is never a missing condition.
fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

impl CalendarDate {
    pub fn is_valid(self) -> bool {
        let leap = self
            .year
            .is_none_or(|y| y % 4 == 0 && (y % 100 != 0 || y % 400 == 0));
        let end = match self.month {
            2 if leap => 29,
            2 => 28,
            4 | 6 | 9 | 11 => 30,
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            _ => return false,
        };
        self.year.is_none_or(|y| (1970..=9999).contains(&y)) && (1..=end).contains(&self.day)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum ReportPeriod {
    Days { period_days: u8 },
    Date { date: CalendarDate },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Missing {
    SoftwareProduct,
    SoftwareAction,
    PeriodDays,
    ReportKind,
    ShotPeriod,
    DistanceMetric,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    ConfirmChange,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ReportArgs {
    #[serde(flatten)]
    pub period: ReportPeriod,
    #[serde(flatten)]
    pub filters: ReportFilters,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ReportFilters {
    pub aggregation: Aggregation,
    pub club: String,
    pub metric: Metric,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Aggregation {
    Average,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    Summary,
    Carry,
    Total,
}
