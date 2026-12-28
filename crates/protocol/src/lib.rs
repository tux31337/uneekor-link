use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub mod assistant;
pub mod chats;
pub mod game_download;
#[cfg(debug_assertions)]
pub mod game_trial;
pub mod management;
pub mod permissions;
pub mod updates;

pub const VERSION: u8 = 1;
pub const LAUNCHER_CONTROLS_VERSION: u8 = 2;
pub const MONITOR_VERSION: u8 = 3;
pub const WINDOW_STATUS_VERSION: u8 = 4;
pub const LAUNCHER_EXIT_VERSION: u8 = 5;
pub const SOFTWARE_VERSION: u8 = 6;
pub const GAME_START_VERSION: u8 = 7;
pub const GAME_STOP_VERSION: u8 = 8;
pub const GAME_START_HEADER: &str = "link-game-start";
pub const GAME_STOP_HEADER: &str = "link-game-stop";
pub const SOFTWARE_TTL_MS: i64 = 30_000;
pub const PROTOCOL_HEADER: &str = "link-protocol";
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
    #[serde(rename = "launcher.exit")]
    LauncherExit,
    #[serde(rename = "software.status")]
    SoftwareStatus,
    #[serde(rename = "gameday.status")]
    GamedayStatus,
    #[serde(rename = "gameday.start")]
    GamedayStart,
    #[serde(rename = "view.start")]
    ViewStart,
    #[serde(rename = "refine_plus.start")]
    RefinePlusStart,
    #[serde(rename = "aimy.start")]
    AimyStart,
    #[serde(rename = "gameday.stop")]
    GamedayStop,
    #[serde(rename = "view.stop")]
    ViewStop,
    #[serde(rename = "refine_plus.stop")]
    RefinePlusStop,
    #[serde(rename = "aimy.stop")]
    AimyStop,
}

impl Action {
    pub fn stop_product(self) -> Option<Product> {
        match self {
            Self::GamedayStop => Some(Product::Gameday),
            Self::ViewStop => Some(Product::View),
            Self::RefinePlusStop => Some(Product::RefinePlus),
            Self::AimyStop => Some(Product::Aimy),
            _ => None,
        }
    }

    pub fn game_product(self) -> Option<Product> {
        self.start_product().or_else(|| self.stop_product())
    }

    pub fn start_product(self) -> Option<Product> {
        match self {
            Self::GamedayStart => Some(Product::Gameday),
            Self::ViewStart => Some(Product::View),
            Self::RefinePlusStart => Some(Product::RefinePlus),
            Self::AimyStart => Some(Product::Aimy),
            _ => None,
        }
    }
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
        (LAUNCHER_EXIT_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            LauncherStatus,
            DeviceStatus,
            LauncherExit,
        ]),
        (SOFTWARE_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            LauncherStatus,
            DeviceStatus,
            LauncherExit,
            SoftwareStatus,
        ]),
        (GAME_START_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            LauncherStatus,
            DeviceStatus,
            LauncherExit,
            SoftwareStatus,
            GamedayStart,
            ViewStart,
            RefinePlusStart,
            AimyStart,
        ]),
        (GAME_STOP_VERSION, AgentMode::Launcher) => Some(&[
            LauncherOpen,
            LauncherMinimize,
            LauncherMaximize,
            LauncherStatus,
            DeviceStatus,
            LauncherExit,
            SoftwareStatus,
            GamedayStart,
            ViewStart,
            RefinePlusStart,
            AimyStart,
            GamedayStop,
            ViewStop,
            RefinePlusStop,
            AimyStop,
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

#[derive(Debug, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum CommandArgs {
    Confirmed { revision: Uuid },
    Empty {},
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubmitCommand {
    pub device_id: String,
    pub action: Action,
    pub args: CommandArgs,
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
    LauncherExited,
    LauncherStopped,
    LauncherAlreadyStopped,
    LauncherExitUnconfirmed,
    LaunchDisabled,
    LauncherNotInstalled,
    UpdateInProgress,
    SoftwareChecked,
    GameStopped,
    StopFailed,
    StopUnconfirmed,
    GamedayAlreadyRunning,
    ViewRunning,
    ViewAlreadyRunning,
    RefinePlusRunning,
    RefinePlusAlreadyRunning,
    AimyRunning,
    AimyAlreadyRunning,
    LoginRequired,
    AccountMismatch,
    LicenseRequired,
    RefineOnly,
    NotInstalled,
    UpdateRequired,
    RegistrationRequired,
    CalibrationRequired,
    DualDisplayRequired,
    CheckFailed,
    ConditionsChanged,
    StartFailed,
    StartUnconfirmed,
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
#[serde(rename_all = "snake_case")]
pub enum Product {
    Gameday,
    View,
    RefinePlus,
    Aimy,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum License {
    Valid,
    Missing,
    RefineOnly,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareState {
    Ready,
    Blocked,
    Running,
    Starting,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareReason {
    LoginRequired,
    AccountMismatch,
    LicenseRequired,
    RefineOnly,
    NotInstalled,
    UpdateRequired,
    UpdateInProgress,
    DeviceNotConfigured,
    DeviceDisconnected,
    RegistrationRequired,
    CalibrationRequired,
    DualDisplayRequired,
    SessionLocked,
    SimulatorBusy,
    OccupancyUnknown,
    CheckFailed,
}

impl From<SoftwareReason> for Outcome {
    fn from(reason: SoftwareReason) -> Self {
        use SoftwareReason::*;
        match reason {
            LoginRequired => Self::LoginRequired,
            AccountMismatch => Self::AccountMismatch,
            LicenseRequired => Self::LicenseRequired,
            RefineOnly => Self::RefineOnly,
            NotInstalled => Self::NotInstalled,
            UpdateRequired => Self::UpdateRequired,
            UpdateInProgress => Self::UpdateInProgress,
            DeviceNotConfigured => Self::DeviceNotConfigured,
            DeviceDisconnected => Self::DeviceDisconnected,
            RegistrationRequired => Self::RegistrationRequired,
            CalibrationRequired => Self::CalibrationRequired,
            DualDisplayRequired => Self::DualDisplayRequired,
            SessionLocked => Self::SessionLocked,
            SimulatorBusy => Self::SimulatorBusy,
            OccupancyUnknown => Self::OccupancyUnknown,
            CheckFailed => Self::CheckFailed,
        }
    }
}

// Closed vocabulary only. No free-form license, account, install or device data.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SoftwareProduct {
    pub product: Product,
    pub license: License,
    pub state: SoftwareState,
    pub reason: Option<SoftwareReason>,
}

pub type SoftwareProducts = [SoftwareProduct; 4];

pub fn valid_products(products: &SoftwareProducts) -> bool {
    use Product::*;
    use SoftwareReason as R;
    use SoftwareState as S;
    products
        .iter()
        .zip([Gameday, View, RefinePlus, Aimy])
        .all(|(p, expected)| {
            p.product == expected
                && match (p.license, p.state, p.reason) {
                    (License::Valid, S::Ready | S::Running | S::Starting, None) => true,
                    (License::Missing, S::Blocked, Some(R::LicenseRequired)) => true,
                    (License::RefineOnly, S::Blocked, Some(R::RefineOnly)) => {
                        p.product == RefinePlus
                    }
                    (
                        License::Unknown,
                        S::Blocked,
                        Some(
                            R::LoginRequired
                            | R::AccountMismatch
                            | R::SessionLocked
                            | R::DeviceNotConfigured,
                        ),
                    ) => true,
                    (
                        License::Unknown | License::Valid,
                        S::Unknown,
                        Some(R::CheckFailed | R::OccupancyUnknown),
                    ) => true,
                    (
                        License::Valid,
                        S::Blocked,
                        Some(
                            R::NotInstalled
                            | R::UpdateRequired
                            | R::UpdateInProgress
                            | R::DeviceDisconnected
                            | R::RegistrationRequired
                            | R::CalibrationRequired
                            | R::SimulatorBusy
                            | R::SessionLocked,
                        ),
                    ) => true,
                    (License::Valid, S::Blocked, Some(R::DualDisplayRequired)) => {
                        p.product == Gameday
                    }
                    _ => false,
                }
        })
}

// Player display names travel only with a private, short-lived software report.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub enum Occupancy {
    Free {},
    Busy {
        product: Option<Product>,
        players: Vec<String>,
        stoppable: bool,
    },
    Unknown {},
}

impl Occupancy {
    pub fn valid(&self) -> bool {
        match self {
            Self::Busy {
                players,
                product,
                stoppable,
            } => {
                (product.is_some() || (players.is_empty() && !stoppable))
                    && players.len() <= 8
                    && players.iter().all(|name| {
                        !name.trim().is_empty()
                            && name.chars().count() <= 48
                            && !name.contains('@')
                            && !name.chars().any(char::is_control)
                    })
            }
            _ => true,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum AgentResult {
    SimulatedWindowVisible {
        observed_at_ms: i64,
    },
    WindowVisible {
        observed_at_ms: i64,
    },
    WindowNormal {
        observed_at_ms: i64,
    },
    WindowTray {
        observed_at_ms: i64,
    },
    WindowMinimized {
        observed_at_ms: i64,
    },
    WindowMaximized {
        observed_at_ms: i64,
    },
    WindowStateUnconfirmed {},
    LauncherExited {
        observed_at_ms: i64,
    },
    LauncherStopped {
        observed_at_ms: i64,
    },
    LauncherAlreadyStopped {
        observed_at_ms: i64,
    },
    LauncherExitUnconfirmed {},
    LaunchDisabled {},
    LauncherNotInstalled {},
    UpdateInProgress {},
    SoftwareChecked {
        observed_at_ms: i64,
        // Replaying the journal after a disconnect recovers only the command receipt.
        #[serde(skip_serializing_if = "Option::is_none")]
        products: Option<SoftwareProducts>,
    },
    GameStopped {
        observed_at_ms: i64,
    },
    StopFailed {},
    StopUnconfirmed {},
    DeviceConnected {
        observed_at_ms: i64,
    },
    DeviceDisconnected {
        observed_at_ms: i64,
    },
    DeviceReachable {
        observed_at_ms: i64,
    },
    DeviceUnreachable {
        observed_at_ms: i64,
    },
    DeviceNotConfigured {
        observed_at_ms: i64,
    },
    DeviceStatusUnknown {},
    GamedayRunning {
        observed_at_ms: i64,
    },
    GamedayAlreadyRunning {
        observed_at_ms: i64,
    },
    ViewRunning {
        observed_at_ms: i64,
    },
    ViewAlreadyRunning {
        observed_at_ms: i64,
    },
    RefinePlusRunning {
        observed_at_ms: i64,
    },
    RefinePlusAlreadyRunning {
        observed_at_ms: i64,
    },
    AimyRunning {
        observed_at_ms: i64,
    },
    AimyAlreadyRunning {
        observed_at_ms: i64,
    },
    StartBlocked {
        reason: SoftwareReason,
    },
    ConditionsChanged {},
    StartFailed {},
    StartUnconfirmed {},
    GamedayStopped {
        observed_at_ms: i64,
    },
    GamedayNotInstalled {
        observed_at_ms: i64,
    },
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
            (GamedayStart, Self::GamedayAlreadyRunning { observed_at_ms }) => {
                observed(O::GamedayAlreadyRunning, observed_at_ms)
            }
            (ViewStart, Self::ViewRunning { observed_at_ms }) => {
                observed(O::ViewRunning, observed_at_ms)
            }
            (ViewStart, Self::ViewAlreadyRunning { observed_at_ms }) => {
                observed(O::ViewAlreadyRunning, observed_at_ms)
            }
            (RefinePlusStart, Self::RefinePlusRunning { observed_at_ms }) => {
                observed(O::RefinePlusRunning, observed_at_ms)
            }
            (RefinePlusStart, Self::RefinePlusAlreadyRunning { observed_at_ms }) => {
                observed(O::RefinePlusAlreadyRunning, observed_at_ms)
            }
            (AimyStart, Self::AimyRunning { observed_at_ms }) => {
                observed(O::AimyRunning, observed_at_ms)
            }
            (AimyStart, Self::AimyAlreadyRunning { observed_at_ms }) => {
                observed(O::AimyAlreadyRunning, observed_at_ms)
            }
            (_, Self::StartBlocked { reason }) if action.start_product().is_some() => {
                failure(reason.into())
            }
            (_, Self::ConditionsChanged {}) if action.game_product().is_some() => {
                failure(O::ConditionsChanged)
            }
            (_, Self::GameStopped { observed_at_ms })
                if action.stop_product().is_some() && observed_at_ms > 0 =>
            {
                observed(O::GameStopped, observed_at_ms)
            }
            (_, Self::StopFailed {}) if action.stop_product().is_some() => failure(O::StopFailed),
            (_, Self::StopUnconfirmed {}) if action.stop_product().is_some() => {
                (Unknown, O::StopUnconfirmed, None)
            }
            (_, Self::StartFailed {}) if action.start_product().is_some() => {
                failure(O::StartFailed)
            }
            (_, Self::StartUnconfirmed {}) if action.start_product().is_some() => {
                (Unknown, O::StartUnconfirmed, None)
            }
            (
                SoftwareStatus,
                Self::SoftwareChecked {
                    observed_at_ms,
                    products,
                },
            ) if products.as_ref().is_none_or(valid_products) => {
                observed(O::SoftwareChecked, observed_at_ms)
            }
            (LauncherOpen, Self::WindowVisible { observed_at_ms }) => {
                observed(O::WindowVisible, observed_at_ms)
            }
            (LauncherOpen, Self::WindowNotVisible {}) => failure(O::WindowNotVisible),
            (LauncherOpen, Self::LaunchDisabled {}) => failure(O::LaunchDisabled),
            (LauncherOpen, Self::LauncherNotInstalled {}) => failure(O::LauncherNotInstalled),
            (LauncherExit, Self::LauncherExited { observed_at_ms }) => {
                observed(O::LauncherExited, observed_at_ms)
            }
            (LauncherStatus, Self::LauncherStopped { observed_at_ms }) => {
                observed(O::LauncherStopped, observed_at_ms)
            }
            (LauncherExit, Self::LauncherAlreadyStopped { observed_at_ms }) => {
                observed(O::LauncherAlreadyStopped, observed_at_ms)
            }
            (LauncherExit, Self::LauncherExitUnconfirmed {}) => {
                (Unknown, O::LauncherExitUnconfirmed, None)
            }
            (LauncherExit | LauncherOpen, Self::UpdateInProgress {}) => {
                failure(O::UpdateInProgress)
            }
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
    Stopped,
    Unknown,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct LauncherControl {
    pub allow_launch: bool,
    pub installed: bool,
    // Ephemeral WPF identity for an exit offer. Never expose it in an app snapshot.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<Uuid>,
    // Random invalidation marker. Never derived from the account, credentials or device serial.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub software_revision: Option<Uuid>,
    // Available only when both the Agent and the current WPF implement the start checks.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub game_start: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub game_stop: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct LauncherStatus {
    pub state: LauncherState,
    pub observed_at_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<LauncherControl>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permissions: Option<permissions::MemberPermissions>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_install: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permission_revision: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_allowed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_hidden: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_download: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub management: Option<management::Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_control: Option<management::Status>,
    pub monitor: Option<MonitorStatus>,
    pub launcher: Option<LauncherStatus>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub selected_device_id: Option<String>,
    pub devices: Vec<Device>,
    pub recent_commands: Vec<Command>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access: Option<Vec<AccessRequest>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SoftwareRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub game_control: Option<management::GamePermit>,
    pub revision: Uuid,
    pub requester_tag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance: Option<Uuid>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum FromServer {
    ManagementRenewal {
        #[serde(skip_serializing_if = "Option::is_none")]
        queue_session: Option<Uuid>,
        instance: Uuid,
        job: Uuid,
        approved: bool,
        expires_at_ms: i64,
    },
    GameDownload {
        #[serde(skip_serializing_if = "Option::is_none")]
        management: Option<management::Permit>,
        call_id: Uuid,
        device_id: String,
        instance: Uuid,
        requester_tag: String,
        expires_at_ms: i64,
        request: Option<game_download::Request>,
        #[serde(default)]
        review_supported: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        catalog: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        product_catalog: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        download_details: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        queue_owner: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        queue_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        trial_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        replay_job_id: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        install_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        update_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        setup_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        gameday_setup_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        refine_setup_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        aimy_setup_session: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        aimy_update_session: Option<Uuid>,
    },
    GameInstallDecision {
        target: game_download::InstallTarget,
        approved: bool,
        expires_at_ms: i64,
    },
    PolicyChanged {
        revision: i64,
    },
    #[cfg(debug_assertions)]
    GameUpdateTrial {
        call_id: Uuid,
        device_id: String,
        instance: Uuid,
        requester_tag: String,
        expires_at_ms: i64,
        request: Option<game_trial::Request>,
    },
    #[cfg(debug_assertions)]
    GameUpdateTrialDecision {
        target: game_trial::InstallTarget,
        approved: bool,
        expires_at_ms: i64,
    },
    HeartbeatAck,
    Offer {
        #[serde(skip_serializing_if = "Option::is_none")]
        management: Option<management::Permit>,
        command_id: String,
        action: Action,
        #[serde(skip_serializing_if = "Option::is_none")]
        exit_instance: Option<Uuid>,
        #[serde(skip_serializing_if = "Option::is_none")]
        software: Option<SoftwareRequest>,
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
    ManagementContext {
        context: Option<management::Context>,
        job: Option<Uuid>,
    },
    GameDownloadReply {
        call_id: Uuid,
        result: Box<game_download::Reply>,
    },
    GameInstallCheck {
        target: game_download::InstallTarget,
    },
    #[cfg(debug_assertions)]
    GameUpdateTrialReply {
        call_id: Uuid,
        result: game_trial::Reply,
    },
    #[cfg(debug_assertions)]
    GameUpdateTrialCheck {
        target: game_trial::InstallTarget,
    },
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
        #[serde(skip_serializing_if = "Option::is_none")]
        occupancy: Option<Occupancy>,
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
