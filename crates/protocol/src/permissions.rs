//! Shared PC policy. Neither ownership nor registration management is delegable.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

pub const REVISION_HEADER: &str = "link-permission-revision";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum Feature {
    Status,
    LauncherOpen,
    Window,
    GameStart,
    GameStop,
    Download,
    Install,
    LauncherExit,
}

impl Feature {
    pub const ALL: [Self; 8] = [
        Self::Status,
        Self::LauncherOpen,
        Self::Window,
        Self::GameStart,
        Self::GameStop,
        Self::Download,
        Self::Install,
        Self::LauncherExit,
    ];

    pub fn action(action: Action) -> Self {
        match action {
            Action::LauncherOpen => Self::LauncherOpen,
            Action::LauncherExit => Self::LauncherExit,
            Action::LauncherMaximize | Action::LauncherMinimize => Self::Window,
            Action::LauncherStatus
            | Action::DeviceStatus
            | Action::SoftwareStatus
            | Action::GamedayStatus => Self::Status,
            Action::ViewStart
            | Action::RefinePlusStart
            | Action::GamedayStart
            | Action::AimyStart => Self::GameStart,
            Action::ViewStop | Action::RefinePlusStop | Action::GamedayStop | Action::AimyStop => {
                Self::GameStop
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Rule {
    Blocked,
    OwnerChoice,
    Allowed,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum AccountPolicy {
    StrictAccountMatch,
    ApprovedOwner,
}

impl AccountPolicy {
    pub fn from_setting(setting: Option<&str>) -> Self {
        match setting {
            Some("ApprovedOwner") => Self::ApprovedOwner,
            // VerifiedOwner has no issuer yet. PC consent cannot substitute for OTP.
            _ => Self::StrictAccountMatch,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    pub version: i64,
    pub account: AccountPolicy,
    pub rules: BTreeMap<Feature, Rule>,
}

impl Policy {
    pub fn defaults(&self) -> BTreeSet<Feature> {
        self.rules
            .iter()
            .filter_map(|(&f, &r)| (r == Rule::Allowed).then_some(f))
            .collect()
    }
    pub fn blocked(&self) -> BTreeSet<Feature> {
        self.rules
            .iter()
            .filter_map(|(&f, &r)| (r == Rule::Blocked).then_some(f))
            .collect()
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct MemberPermissions {
    pub policy_version: i64,
    pub revision: Uuid,
    pub allowed: BTreeSet<Feature>,
    pub blocked: BTreeSet<Feature>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditPermissions {
    pub device_id: String,
    pub policy_version: i64,
    pub revision: Uuid,
    pub allowed: BTreeSet<Feature>,
}
