//! Debug-only RPC. This is independent of the v4–v7 action list and command journal.
use super::*;

pub const CAPABILITY: &str = "link-game-update-trial";
pub const VERSION: &str = "2";

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct InstallTarget {
    pub call_id: Uuid,
    pub instance: Uuid,
    pub job_id: Uuid,
    pub release_id: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scenario {
    #[default]
    Normal,
    Interrupted,
    Corrupt,
    Failed,
    Delayed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Start {
        request_key: Uuid,
        #[serde(default)]
        scenario: Scenario,
    },
    Pause {
        request_key: Uuid,
        job_id: Uuid,
        seq: u32,
    },
    Resume {
        request_key: Uuid,
        job_id: Uuid,
        seq: u32,
    },
    Cancel {
        request_key: Uuid,
        job_id: Uuid,
    },
    Lookup {
        request_key: Uuid,
        job_id: Uuid,
    },
    Retry {
        request_key: Uuid,
        job_id: Uuid,
        #[serde(default)]
        scenario: Scenario,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Downloading,
    Paused,
    Interrupted,
    Verifying,
    Permitted,
    Installing,
    Checking,
    Unknown,
    Stopped,
    Failed,
    RepairRequired,
    Completed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Job {
    pub job_id: Uuid,
    pub release_id: String,
    pub seq: u64,
    pub phase: Phase,
    pub received: u64,
    pub total: u64,
    pub reason: Option<String>,
    pub version: Option<String>,
    pub starts: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    Unavailable,
    AccountMismatch,
    RequestKeyConflict,
    StateChanged,
    TrialFull,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Reply {
    pub job: Option<Job>,
    pub error: Option<Error>,
    // Only the first accepted signed-fixture start binds the requesting phone.
    #[serde(default)]
    pub check_install: bool,
}
