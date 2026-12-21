//! Internal Windows updater HTTP messages, independent of the mobile and Agent socket versions.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const LEASE_MS: u64 = 10_000;
pub const CONFIRM_MS: i64 = 180_000;

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Build {
    pub id: String,
    pub size: u64,
    pub sha256: String,
    pub expires: i64,
    pub signature: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub device_id: String,
    pub channel: String,
    pub counter: i64,
    pub revision: i64,
    pub running: Option<String>,
    pub state: String,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Ticket {
    pub session_id: Uuid,
    pub attempt_id: Uuid,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Operation {
    Reserve,
    Check,
    Stopped,
    Release,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub device_id: String,
    pub operation: Operation,
    pub ticket: Option<Ticket>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Managed {
    pub revision: i64,
    pub release: String,
    pub request: Request,
}

#[derive(Deserialize, Serialize)]
pub struct Permit {
    pub ticket: Ticket,
    pub ttl_ms: u64,
}

#[derive(Deserialize, Serialize)]
pub struct Policy {
    pub revision: i64,
    pub target: Option<Build>,
    pub online: bool,
    pub builds: Vec<Build>,
}
