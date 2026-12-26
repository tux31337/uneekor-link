//! Report interpretation only. A match grants no permission to run a PC action or upload shots.
use serde::{Deserialize, Serialize};

pub const MAX_PERIOD_DAYS: u8 = 90;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InterpretRequest {
    pub message: String,
    pub time_zone: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Interpretation {
    Ready(Intent),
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
#[serde(tag = "intent", content = "args", rename_all = "snake_case")]
pub enum Intent {
    GetReport(ReportArgs),
    /// Omitted filters leave the selection to the phone. No shots are authorized.
    CreateReport {
        #[serde(skip_serializing_if = "Option::is_none")]
        period_days: Option<u8>,
        #[serde(skip_serializing_if = "Option::is_none")]
        club: Option<String>,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Missing {
    PeriodDays,
    ReportKind,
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
