//! Report interpretation only. A match grants no permission to run a PC action or upload shots.
use serde::Serialize;

pub const MAX_PERIOD_DAYS: u8 = 90;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Interpretation {
    Ready {
        intent: Intent,
        args: ReportArgs,
    },
    Clarify {
        missing: [Missing; 1],
        #[serde(skip_serializing_if = "Option::is_none")]
        args: Option<ReportFilters>,
    },
    /// "A 말고 B". Nothing is queried until the user confirms the candidate.
    #[serde(rename = "clarify")]
    ConfirmChange {
        reason: Reason,
        candidate: ReportArgs,
    },
    Unsupported,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Intent {
    GetReport,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Missing {
    PeriodDays,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    ConfirmChange,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ReportArgs {
    pub period_days: u8,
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
