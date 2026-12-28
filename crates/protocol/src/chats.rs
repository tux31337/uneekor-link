//! Display-only history. Commands, credentials, shot data and share URLs have no wire fields here.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const PAGE_SIZE: usize = 32;
pub const REQUEST_TTL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sync {
    pub cursor: i64,
    pub changes: Vec<Change>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Page {
    pub cursor: i64,
    pub more: bool,
    pub reset: bool,
    pub changes: Vec<Change>,
    pub deleted: Vec<Uuid>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Add {
        id: Uuid,
        chat_id: Uuid,
        turn_id: Uuid,
        at: i64,
        text: String,
    },
    Answer {
        id: Uuid,
        chat_id: Uuid,
        turn_id: Uuid,
        outcome: Outcome,
    },
    Delete {
        id: Uuid,
        chat_id: Uuid,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Outcome {
    Said {
        key: String,
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        params: BTreeMap<String, String>,
    },
    Command {
        key: String,
        ok: bool,
    },
    Average {
        text: String,
    },
    Report {
        job_id: Uuid,
        name: String,
        sessions: u32,
        shots: u32,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Receiving {
    pub receiving: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Device {
    pub device_id: Uuid,
    pub receiving: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Inbox {
    #[serde(flatten)]
    pub device: Device,
    pub targets: Vec<Uuid>,
    pub requests: Vec<RequestStatus>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trial_creation: Option<TrialCreation>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub report_media: Option<bool>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrialCreation {
    Disabled,
    Available,
    Used,
}

#[derive(Serialize, Deserialize)]
pub struct RequestStatus {
    #[serde(flatten)]
    pub request: Request,
    pub expires_at_ms: i64,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub files: Option<ReportFiles>,
}

#[derive(Serialize, Deserialize)]
pub struct ReportFiles {
    pub total: usize,
    pub sent: usize,
    pub failed: usize,
    pub next: Option<usize>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub request_id: Uuid,
    pub target_id: Uuid,
    pub chat_id: Uuid,
    pub turn_id: Uuid,
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub club: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Cancel,
    Decline,
    NoRecords,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Resolve {
    pub decision: Decision,
}
