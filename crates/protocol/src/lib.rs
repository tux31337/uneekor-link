use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const VERSION: u8 = 1;
pub const LAUNCHER_CONTROLS_VERSION: u8 = 2;
pub const MONITOR_VERSION: u8 = 3;
pub const WINDOW_STATUS_VERSION: u8 = 4;
pub const MONITOR_TTL_MS: i64 = 30_000;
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
    #[serde(rename = "launcher.minimize")]
    LauncherMinimize,
    #[serde(rename = "launcher.maximize")]
    LauncherMaximize,
    #[serde(rename = "launcher.status")]
    LauncherStatus,
    #[serde(rename = "device.status")]
    DeviceStatus,
    #[serde(rename = "gameday.status")]
    GamedayStatus,
    #[serde(rename = "gameday.start")]
    GamedayStart,
}

// Version 1 agents cannot dispatch any other offer. Capabilities expire with the socket.
pub fn supported_actions(version: u8, mode: AgentMode) -> Option<&'static [Action]> {
    use Action::*;
    match (version, mode) {
        (VERSION, _) => Some(&[LauncherOpen]),
        // The pilot reports both states but cannot start software, even on a direct API request.
        (WINDOW_STATUS_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            LauncherStatus,
            DeviceStatus,
        ]),
        (LAUNCHER_CONTROLS_VERSION | MONITOR_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            DeviceStatus,
            GamedayStatus,
            GamedayStart,
        ]),
        _ => None,
    }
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
    WindowNormal,
    WindowTray,
    WindowMinimized,
    WindowMaximized,
    WindowStateUnconfirmed,
    DeviceConnected,
    DeviceDisconnected,
    DeviceReachable,
    DeviceUnreachable,
    DeviceNotConfigured,
    DeviceStatusUnknown,
    GamedayRunning,
    GamedayStopped,
    GamedayNotInstalled,
    GamedayLicenseUnverified,
    GamedayUpdateRequired,
    GamedayStartFailed,
    GamedayUnconfirmed,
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
    WindowNormal { observed_at_ms: i64 },
    WindowTray { observed_at_ms: i64 },
    WindowMinimized { observed_at_ms: i64 },
    WindowMaximized { observed_at_ms: i64 },
    WindowStateUnconfirmed {},
    DeviceConnected { observed_at_ms: i64 },
    DeviceDisconnected { observed_at_ms: i64 },
    DeviceReachable { observed_at_ms: i64 },
    DeviceUnreachable { observed_at_ms: i64 },
    DeviceNotConfigured { observed_at_ms: i64 },
    DeviceStatusUnknown {},
    GamedayRunning { observed_at_ms: i64 },
    GamedayStopped { observed_at_ms: i64 },
    GamedayNotInstalled { observed_at_ms: i64 },
    GamedayLicenseUnverified {},
    GamedayUpdateRequired {},
    GamedayStartFailed {},
    GamedayUnconfirmed {},
    SessionLocked {},
    SimulatorBusy {},
    OccupancyUnknown {},
    WindowNotVisible {},
    StartDeadlineElapsed,
    Interrupted,
}

impl AgentResult {
    pub fn resolve(
        self,
        mode: AgentMode,
        action: Action,
    ) -> Option<(CommandState, Outcome, Option<i64>)> {
        use Action::*;
        use CommandState::*;
        use Outcome as O;
        let observed = |outcome, at| (Succeeded, outcome, Some(at));
        let failure = |outcome| (Failed, outcome, None);
        // An unreachable device is an answer to a status query, but prevents a game start.
        let unavailable = |outcome, at| {
            (
                if action == GamedayStart {
                    Failed
                } else {
                    Succeeded
                },
                outcome,
                Some(at),
            )
        };
        let result = match (action, self) {
            (_, Self::StartDeadlineElapsed) => (Expired, O::StartDeadlineElapsed, None),
            (_, Self::Interrupted) => (Unknown, O::Interrupted, None),
            (LauncherOpen, Self::SimulatedWindowVisible { observed_at_ms })
                if mode == AgentMode::Simulator =>
            {
                observed(O::SimulatedWindowVisible, observed_at_ms)
            }
            _ if mode != AgentMode::Launcher => return None,
            (LauncherOpen, Self::WindowVisible { observed_at_ms }) => {
                observed(O::WindowVisible, observed_at_ms)
            }
            (LauncherOpen, Self::WindowNotVisible {}) => failure(O::WindowNotVisible),
            (LauncherStatus, Self::WindowNormal { observed_at_ms }) => {
                observed(O::WindowNormal, observed_at_ms)
            }
            (LauncherStatus, Self::WindowTray { observed_at_ms }) => {
                observed(O::WindowTray, observed_at_ms)
            }
            (LauncherMinimize | LauncherStatus, Self::WindowMinimized { observed_at_ms }) => {
                observed(O::WindowMinimized, observed_at_ms)
            }
            (LauncherMaximize | LauncherStatus, Self::WindowMaximized { observed_at_ms }) => {
                observed(O::WindowMaximized, observed_at_ms)
            }
            (
                LauncherMinimize | LauncherMaximize | LauncherStatus,
                Self::WindowStateUnconfirmed {},
            ) => (Unknown, O::WindowStateUnconfirmed, None),
            (DeviceStatus, Self::DeviceConnected { observed_at_ms }) => {
                observed(O::DeviceConnected, observed_at_ms)
            }
            (DeviceStatus, Self::DeviceDisconnected { observed_at_ms }) => {
                observed(O::DeviceDisconnected, observed_at_ms)
            }
            (DeviceStatus, Self::DeviceReachable { observed_at_ms }) => {
                observed(O::DeviceReachable, observed_at_ms)
            }
            (DeviceStatus | GamedayStart, Self::DeviceUnreachable { observed_at_ms }) => {
                unavailable(O::DeviceUnreachable, observed_at_ms)
            }
            (DeviceStatus | GamedayStart, Self::DeviceNotConfigured { observed_at_ms }) => {
                unavailable(O::DeviceNotConfigured, observed_at_ms)
            }
            (DeviceStatus | GamedayStart, Self::DeviceStatusUnknown {}) => {
                failure(O::DeviceStatusUnknown)
            }
            (GamedayStatus | GamedayStart, Self::GamedayRunning { observed_at_ms }) => {
                observed(O::GamedayRunning, observed_at_ms)
            }
            (GamedayStatus, Self::GamedayStopped { observed_at_ms }) => {
                observed(O::GamedayStopped, observed_at_ms)
            }
            (GamedayStatus | GamedayStart, Self::GamedayNotInstalled { observed_at_ms }) => {
                unavailable(O::GamedayNotInstalled, observed_at_ms)
            }
            (GamedayStart, Self::GamedayLicenseUnverified {}) => {
                failure(O::GamedayLicenseUnverified)
            }
            (GamedayStart, Self::GamedayUpdateRequired {}) => failure(O::GamedayUpdateRequired),
            (GamedayStart, Self::GamedayStartFailed {}) => failure(O::GamedayStartFailed),
            (GamedayStart | GamedayStatus, Self::GamedayUnconfirmed {}) => {
                (Unknown, O::GamedayUnconfirmed, None)
            }
            (_, Self::SessionLocked {}) => failure(O::SessionLocked),
            (_, Self::SimulatorBusy {}) => failure(O::SimulatorBusy),
            (_, Self::OccupancyUnknown {}) => failure(O::OccupancyUnknown),
            _ => return None,
        };
        result.2.is_none_or(|at| at > 0).then_some(result)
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

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MonitorState {
    NotConfigured,
    Connected,
    Disconnected,
    Reachable,
    Unreachable,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct MonitorStatus {
    pub state: MonitorState,
    pub observed_at_ms: i64,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LauncherState {
    Normal,
    Minimized,
    Maximized,
    Tray,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct LauncherStatus {
    pub state: LauncherState,
    pub observed_at_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PcRole {
    Owner,
    Member,
}

#[derive(Debug, Serialize)]
pub struct AccessRequest {
    pub id: String,
    pub device_id: String,
    pub name: String,
    pub applicant_hint: String,
    pub owner_hint: String,
    pub approved: bool,
    pub can_manage: bool,
}

#[derive(Debug, Serialize)]
pub struct Device {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<PcRole>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_hint: Option<String>,
    pub name: String,
    pub online: bool,
    pub last_seen_ms: Option<i64>,
    pub mode: AgentMode,
    pub supported_actions: Vec<Action>,
    pub monitor: Option<MonitorStatus>,
    pub launcher: Option<LauncherStatus>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub devices: Vec<Device>,
    pub recent_commands: Vec<Command>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access: Option<Vec<AccessRequest>>,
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
    MonitorStatus(MonitorStatus),
    LauncherStatus(LauncherStatus),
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
