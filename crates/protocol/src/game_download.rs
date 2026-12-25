//! Product staging and isolated installation trials. A transfer never grants
//! installation authority. Remote clients can select only a local release.
use super::*;

pub const CAPABILITY: &str = "link-game-download";
pub const VERSION: &str = "1";
pub const UPDATE_DISABLED: &str = "update_disabled";
pub const RELEASE: &str = "gameday-release-update-2026.11.9";
pub const TOTAL: u64 = 69_864 + 7_681_818_592;
pub const GAMEDAY_SETUP_CAPABILITY: &str = "link-gameday-setup";
pub const GAMEDAY_SETUP: &str = "gameday-release-setup-2026.11.9";
pub const GAMEDAY_SETUP_TOTAL: u64 = 70_664 + 7_681_818_749;
pub const VIEW_CAPABILITY: &str = "link-view-setup";
pub const VIEW_SETUP: &str = "view-release-setup-2026.7.30";
pub const VIEW_TOTAL: u64 = 1_380_713_424;
pub const REFINE_SETUP_TOTAL: u64 = 300_184 + 16_571_794_300;
pub const REFINE_SETUP_CAPABILITY: &str = "link-refine-setup";
pub const REFINE_SETUP: &str = "refine-release-setup-2.4.3";
pub const REFINE_PLUS_SETUP: &str = "refine_plus-release-setup-2.4.3";
pub const REFINE_CAPABILITY: &str = "link-refine-update";
pub const REFINE_UPDATE: &str = "refine_plus-release-update-2.4.3";
pub const REFINE_TOTAL: u64 = 299_360 + 16_571_794_151;
// Only the PC can resolve an offer to a URL. This grammar never names a path.
pub const PRODUCT_CAPABILITY: &str = "link-product-catalog";
pub const TRIAL_CAPABILITY: &str = "link-product-trial";
pub const PRODUCTS: [&str; 5] = ["gameday", "view", "refine", "refine_plus", "aimy"];
pub const MAX_TOTAL: u64 = 256 * 1024 * 1024 * 1024;

// Tiny fixtures in the loopback Debug host. These never add a production install target.
pub fn trial_target(id: &str) -> Option<(u64, &'static str)> {
    if !cfg!(debug_assertions) {
        return None;
    }
    Some(match id {
        REFINE_SETUP | "refine-release-update-2.4.3" | REFINE_PLUS_SETUP | REFINE_UPDATE => {
            (13000, "2.4.3")
        }
        VIEW_SETUP | "view-release-update-2026.7.30" => (1000, "2026.7.30"),
        "gameday-release-setup-2026.11.10" | "gameday-release-update-2026.11.10" => {
            (13000, "2026.11.10")
        }
        "aimy-release-setup-1.0.1" | "aimy-release-update-1.0.1" => (13000, "1.0.1"),
        _ => return None,
    })
}

pub fn valid_version(version: &str) -> bool {
    version != "0.0.0"
        && version.split('.').count() == 3
        && version
            .split('.')
            .all(|n| n.parse::<i32>().is_ok_and(|v| v >= 0 && v.to_string() == n))
}

pub fn release_product(id: &str) -> Option<&str> {
    let (product, tail) = id.split_once("-release-")?;
    let (kind, version) = tail.split_once('-')?;
    (PRODUCTS.contains(&product) && matches!(kind, "setup" | "update") && valid_version(version))
        .then_some(product)
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Offer {
    pub product: String,
    pub state: OfferState,
    pub release_id: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RefineSetupBlock {
    ServiceUnavailable,
    PreviousInstall,
    InstallConflict,
    SoftwareRunning,
    ReleaseChanged,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum OfferState {
    Setup,
    Update,
    Current,
    Downloaded,
    LicenseRequired,
    CheckFailed,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Catalog {
    pub pending: bool,
    pub products: Vec<Offer>,
}

impl Catalog {
    fn matches_release(&self, offer: &Offer, release: &str) -> bool {
        let Some(target) = release_product(release) else {
            return false;
        };
        let id = offer.product.as_str();
        let version = release.rsplit('-').next().unwrap_or_default();
        if offer.version.as_deref() != Some(version) {
            return false;
        }
        let mut parts = version.split('.').filter_map(|n| n.parse::<u32>().ok());
        let unified = (parts.next(), parts.next()) >= (Some(2), Some(4));
        // Only a standalone Refine upgrade can require the unified setup package.
        if release.contains("-setup-") {
            if offer.state != OfferState::Setup && !(id == "refine" && unified) {
                return false;
            }
        } else if offer.state != OfferState::Update {
            return false;
        }
        if id == target {
            return true;
        }
        // A unified Refine installer can be offered under both cards only
        // when the canonical, licensed card offers that exact same release.
        unified
            && matches!(
                (id, target),
                ("refine", "refine_plus") | ("refine_plus", "refine")
            )
            && self
                .products
                .iter()
                .any(|o| o.product == target && o.release_id.as_deref() == Some(release))
    }

    pub fn valid(&self) -> bool {
        if self.pending {
            return self.products.is_empty();
        }
        let expected = if self.products.iter().any(|o| o.product == "aimy") {
            &PRODUCTS[..]
        } else {
            &PRODUCTS[..4]
        };
        self.products.len() == expected.len()
            && expected.iter().all(|&id| {
                self.products.iter().any(|o| {
                    o.product == id
                        && match o.state {
                            OfferState::Setup | OfferState::Update => o
                                .release_id
                                .as_deref()
                                .is_some_and(|r| self.matches_release(o, r)),
                            OfferState::Downloaded | OfferState::Current => {
                                o.release_id.is_none()
                                    && o.version.as_deref().is_some_and(valid_version)
                            }
                            _ => o.release_id.is_none() && o.version.is_none(),
                        }
                })
            })
    }
}

pub const CALL_MS: i64 = 4_000;

// Only advertised on the isolated launcher route. The release identifies both
// the operation and the signed package. The phone cannot supply an install path.
pub const INSTALL_CAPABILITY: &str = "link-launcher-install";
pub const FIXTURE_UPDATE: &str = "fixture-gameday-update-2026.11.9";
pub const FIXTURE_SETUP: &str = "fixture-gameday-setup-2026.11.9";
pub const FIXTURE_TOTAL: u64 = 16_384 + 262_144;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct InstallTarget {
    pub session: Uuid,
    pub instance: Uuid,
    pub request_key: Uuid,
    pub job_id: Uuid,
    pub release_id: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    // A staging request must never turn into an install on a newer PC.
    Setup {
        request_key: Uuid,
        release_id: String,
    },
    Update {
        request_key: Uuid,
        release_id: String,
    },
    Start {
        request_key: Uuid,
        release_id: String,
    },
    Pause {
        request_key: Uuid,
        job_id: Uuid,
        seq: u64,
    },
    Resume {
        request_key: Uuid,
        job_id: Uuid,
        seq: u64,
    },
    Cancel {
        request_key: Uuid,
        job_id: Uuid,
    },
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Downloading,
    Paused,
    Interrupted,
    Verifying,
    Stopped,
    Downloaded,
    Installing,
    Checking,
    Completed,
    Failed,
    RepairRequired,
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

// A read-only service verdict never grants permission to run an installer.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallReview {
    PublisherMissing,
    PackageMismatch,
    InstallerUnsupported,
    ServiceUnavailable,
    ReviewMissing,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Reply {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update_release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub setup_release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gameday_setup_release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refine_setup_release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refine_setup_blocked: Option<RefineSetupBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog: Option<Catalog>,
    pub job: Option<Job>,
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub install_review: Option<InstallReview>,
    #[serde(default)]
    pub new_job: bool,
}
