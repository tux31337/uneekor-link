//! Private PC channel. Never project these fields into LauncherStatus or an app snapshot.
use super::*;

pub const HEADER: &str = "link-management";
pub const VERSION: &str = "1";
pub const GAME_HEADER: &str = "link-game-control";
pub const GAME_VERSION: &str = "1";
pub const LEASE_MS: i64 = 15_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Context {
    pub instance: Uuid,
    pub login: Uuid,
    pub account_tag: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub game_control: bool,
}

// A management permit cannot be substituted for a game decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GamePermit {
    pub version: u8,
    pub device_id: String,
    pub instance: Uuid,
    pub login: Uuid,
    pub account_tag: String,
    pub grant_id: String,
    pub action: Action,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Permit {
    pub version: u8,
    pub device_id: String,
    pub login: Option<Uuid>,
    pub instance: Option<Uuid>,
    pub account_tag: String,
    pub delegated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    ApprovalRequired,
    Approved,
    AccountMismatch,
}

#[derive(Debug, Serialize)]
pub struct Status {
    pub state: State,
    pub revision: Uuid,
}
