use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const VERSION: u8 = 1;
pub const DEFAULT_PORT: u16 = 8787;
pub const HEARTBEAT_SECS: u64 = 20;
pub const OFFLINE_SECS: u64 = 60;
pub const START_TTL_MS: i64 = 30_000;
pub const OBSERVATION_TIMEOUT_MS: i64 = 90_000;
pub const DEV_DEVICE: &str = "dev-pc";

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("a clock after 1970")
        .as_millis() as i64
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum Action {
    #[serde(rename = "launcher.open")]
    LauncherOpen,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct EmptyArgs {}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubmitCommand {
    pub device_id: String,
    pub action: Action,
    pub args: EmptyArgs,
    pub request_key: Uuid,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CommandState {
    Accepted,
    Delivered,
    Running,
    Succeeded,
    Failed,
    Expired,
    Unknown,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AgentMode {
    #[default]
    Simulator,
    Launcher,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    SimulatedWindowVisible,
    WindowVisible,
    SessionLocked,
    SimulatorBusy,
    OccupancyUnknown,
    WindowNotVisible,
    StartDeadlineElapsed,
    DisconnectedBeforeStart,
    Interrupted,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AgentResult {
    SimulatedWindowVisible { observed_at_ms: i64 },
    WindowVisible { observed_at_ms: i64 },
    SessionLocked {},
    SimulatorBusy {},
    OccupancyUnknown {},
    WindowNotVisible {},
    StartDeadlineElapsed,
    Interrupted,
}

impl AgentResult {
    pub fn valid_for(self, mode: AgentMode) -> bool {
        match self {
            Self::SimulatedWindowVisible { observed_at_ms } => {
                mode == AgentMode::Simulator && observed_at_ms > 0
            }
            Self::WindowVisible { observed_at_ms } => {
                mode == AgentMode::Launcher && observed_at_ms > 0
            }
            Self::SessionLocked {}
            | Self::SimulatorBusy {}
            | Self::OccupancyUnknown {}
            | Self::WindowNotVisible {} => mode == AgentMode::Launcher,
            Self::StartDeadlineElapsed | Self::Interrupted => true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Command {
    pub id: String,
    pub device_id: String,
    pub action: Action,
    pub state: CommandState,
    pub outcome: Option<Outcome>,
    pub observed_at_ms: Option<i64>,
    pub created_at_ms: i64,
    pub start_by_ms: i64,
    pub updated_at_ms: i64,
}

#[derive(Debug, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub last_seen_ms: Option<i64>,
    pub mode: AgentMode,
    pub supported_actions: Vec<Action>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub devices: Vec<Device>,
    pub recent_commands: Vec<Command>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum FromServer {
    HeartbeatAck,
    Offer {
        command_id: String,
        action: Action,
    },
    Start {
        command_id: String,
        start_by_ms: i64,
        remaining_ms: u64,
    },
    ResultAck {
        command_id: String,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum FromAgent {
    Hello {
        version: u8,
        mode: AgentMode,
    },
    Heartbeat,
    Received {
        command_id: String,
    },
    Started {
        command_id: String,
    },
    Finished {
        command_id: String,
        result: AgentResult,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum AppHello {
    Subscribe {
        access_token: String,
        client_id: Option<String>,
    },
}
