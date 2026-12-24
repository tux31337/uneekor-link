//! The isolated runner owns the test clients. Only typed steps and observations
//! cross this boundary, never an arbitrary URL, device, credential or QR.
use super::{read::Access, *};
use axum::{extract::rejection::JsonRejection, Extension};
use link_protocol::{supported_actions, MonitorState};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Step {
    Issue,
    Apply,
    Cancel,
    Approve,
    MemberApply,
    MemberApprove,
    MemberReject,
    MemberOpen,
    MemberRevoke,
    MemberCheck,
    Lock,
    Unlock,
    Occupy,
    Release,
    DelayResults,
    ImmediateResults,
    DisconnectMonitor,
    ReconnectMonitor,
    Open,
    Minimize,
    Maximize,
    LauncherStatus,
    DeviceStatus,
    Retry,
    Disconnect,
    OfflineOpen,
    Reconnect,
    Reset,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Change {
    revision: Uuid,
    step: Step,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Empty,
    Issued,
    Pending,
    Registered,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Offline {
    rejected: bool,
    replayed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Conditions {
    locked: bool,
    occupied: bool,
    delay_ms: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Requester {
    Owner,
    Member,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum MemberPhase {
    Pending,
    Approved,
    Rejected,
    Revoked,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Blocked {
    New,
    NewAndSaved,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Member {
    phase: MemberPhase,
    subscribed: Option<bool>,
    blocked: Option<Blocked>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Report {
    revision: Uuid,
    phase: Phase,
    expires_at_ms: Option<i64>,
    device_id: Option<Uuid>,
    busy: bool,
    online: bool,
    launcher: Option<LauncherState>,
    monitor: Option<MonitorState>,
    conditions: Option<Conditions>,
    offline: Option<Offline>,
    member: Option<Member>,
    submitted: bool,
    requester: Option<Requester>,
    action: Option<Action>,
    starts: u32,
    acknowledged: bool,
    retried_while_running: bool,
    reset_pending: bool,
    http: Option<Command>,
    subscription: Option<Command>,
}

impl Report {
    fn valid(&self) -> bool {
        let registered = matches!(self.phase, Phase::Registered);
        if self.conditions.is_some() != registered
            || self.device_id.is_some() != registered
            || (self.online && !registered)
            || self.submitted != self.action.is_some()
            || self.submitted != self.requester.is_some()
            || self.retried_while_running && (!self.submitted || self.starts == 0)
            || self
                .conditions
                .as_ref()
                .is_some_and(|c| !matches!(c.delay_ms, 0 | 10_000))
            || (!self.online && (self.launcher.is_some() || self.monitor.is_some()))
            || self.action.is_some_and(|action| {
                self.device_id.is_none()
                    || !supported_actions(WINDOW_STATUS_VERSION, AgentMode::Launcher)
                        .is_some_and(|actions| actions.contains(&action))
            })
        {
            return false;
        }
        if let Some(member) = &self.member {
            if !registered
                || (self.reset_pending
                    && matches!(member.phase, MemberPhase::Pending | MemberPhase::Approved))
                || (member.blocked.is_some() && matches!(member.phase, MemberPhase::Approved))
                || (matches!(member.blocked, Some(Blocked::NewAndSaved))
                    && !matches!(member.phase, MemberPhase::Revoked))
            {
                return false;
            }
        }
        if matches!(self.requester, Some(Requester::Member))
            && (!matches!(self.action, Some(Action::LauncherOpen))
                || !matches!(
                    self.member.as_ref().map(|m| &m.phase),
                    Some(MemberPhase::Approved)
                ))
        {
            return false;
        }
        if self.offline.as_ref().is_some_and(|check| {
            self.online
                || !registered
                || (check.replayed && (!self.submitted || self.http.is_none()))
        }) {
            return false;
        }
        // Never mix a different registration or a previous command into the comparison.
        self.http.iter().chain(&self.subscription).all(|cmd| {
            Uuid::parse_str(&cmd.id).is_ok()
                && Uuid::parse_str(&cmd.device_id).ok() == self.device_id
                && Some(cmd.action) == self.action
                && self.http.as_ref().is_none_or(|http| cmd.id == http.id)
        })
    }
}

pub(super) fn routes(auth: Arc<auth::Auth>) -> Router {
    Router::new()
        .route("/virtual-pc", get(status).post(change))
        .layer(axum::extract::DefaultBodyLimit::max(512))
        .with_state(auth)
}

async fn status(State(auth): State<Arc<auth::Auth>>) -> ApiResult<Json<Report>> {
    run(&auth, None).await
}

async fn change(
    State(auth): State<Arc<auth::Auth>>,
    Extension(access): Extension<Access>,
    input: Result<Json<Change>, JsonRejection>,
) -> ApiResult<Json<Report>> {
    if access != Access::VirtualPc {
        return Err(ApiError::new(StatusCode::FORBIDDEN, "read_only"));
    }
    let input = input.map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "invalid_step"))?;
    run(&auth, Some(input.0)).await
}

async fn run(auth: &auth::Auth, change: Option<Change>) -> ApiResult<Json<Report>> {
    let auth::Auth::Account {
        client,
        endpoint,
        key,
        ..
    } = auth
    else {
        return Err(ApiError::not_found());
    };
    // Admin::load verifies the mock's loopback address and disposable database.
    let mut url = endpoint.clone();
    url.set_path("/trial/virtual-pc");
    let request = match change {
        Some(input) => client.post(url).json(&input),
        None => client.get(url),
    };
    let unavailable = || ApiError::new(StatusCode::SERVICE_UNAVAILABLE, "trial_unavailable");
    let res = request
        .header("api-key", key)
        .send()
        .await
        .map_err(|_| unavailable())?;
    match res.status() {
        StatusCode::OK => {
            let report: Report = res.json().await.map_err(|_| unavailable())?;
            report
                .valid()
                .then_some(Json(report))
                .ok_or_else(unavailable)
        }
        StatusCode::CONFLICT => Err(ApiError::new(StatusCode::CONFLICT, "trial_changed")),
        StatusCode::TOO_MANY_REQUESTS => {
            Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited"))
        }
        _ => Err(unavailable()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accept_steps_for_the_current_fixture() {
        for step in [
            "member_apply",
            "member_approve",
            "member_reject",
            "member_open",
            "member_revoke",
            "member_check",
            "lock",
            "unlock",
            "occupy",
            "release",
            "delay_results",
            "immediate_results",
            "disconnect_monitor",
            "reconnect_monitor",
            "minimize",
            "maximize",
            "launcher_status",
            "device_status",
            "disconnect",
            "offline_open",
            "reconnect",
        ] {
            let input = serde_json::json!({"step":step,"revision":Uuid::new_v4()});
            assert!(serde_json::from_value::<Change>(input).is_ok());
        }
        let mut input = serde_json::json!({"step":"open","revision":Uuid::new_v4()});
        assert!(serde_json::from_value::<Change>(input.clone()).is_ok());
        input["device_id"] = serde_json::json!(Uuid::new_v4());
        assert!(serde_json::from_value::<Change>(input).is_err());
        let delay =
            serde_json::json!({"step":"delay_results","revision":Uuid::new_v4(),"delay_ms":1});
        assert!(serde_json::from_value::<Change>(delay).is_err());
        for step in ["launcher.exit", "software_status", "enroll", "reset_all"] {
            let input = serde_json::json!({"step":step,"revision":Uuid::new_v4()});
            assert!(serde_json::from_value::<Change>(input).is_err());
        }
    }

    #[test]
    fn restored_monitor_and_previous_disconnected_result_can_coexist() {
        let device = Uuid::new_v4();
        let saved = serde_json::json!({
            "id":Uuid::new_v4(), "device_id":device, "action":"device.status",
            "state":"succeeded","outcome":"device_disconnected","observed_at_ms":2,
            "created_at_ms":1,"updated_at_ms":3,"start_by_ms":4
        });
        let report: Report = serde_json::from_value(serde_json::json!({
            "phase":"registered", "revision":Uuid::new_v4(), "device_id":device,
            "conditions":{"locked":false,"occupied":false,"delay_ms":0},
            "retried_while_running":false,
            "busy":false, "online":true, "submitted":true, "starts":1, "acknowledged":true,
            "reset_pending":false, "requester":"owner", "action":"device.status", "monitor":"connected",
            "http":saved, "subscription":saved
        }))
        .unwrap();
        assert!(report.valid());
        let response = serde_json::to_value(report).unwrap();
        assert_eq!(response["monitor"], "connected");
        assert_eq!(response["http"], saved);
        assert_eq!(response["subscription"], saved);
    }

    #[test]
    fn conditions_belong_to_the_registration_even_while_offline() {
        let mut report = serde_json::json!({
            "phase":"empty", "revision":Uuid::new_v4(), "busy":false, "online":false,
            "submitted":false, "starts":0, "acknowledged":false, "reset_pending":false,
            "retried_while_running":false
        });
        let valid = |data: &serde_json::Value| {
            serde_json::from_value::<Report>(data.clone()).is_ok_and(|r| r.valid())
        };
        assert!(valid(&report));
        report["conditions"] = serde_json::json!({"locked":true,"occupied":true,"delay_ms":10000});
        assert!(!valid(&report));
        report["phase"] = "registered".into();
        report["device_id"] = serde_json::json!(Uuid::new_v4());
        assert!(valid(&report));
        report["conditions"]["delay_ms"] = 1.into();
        assert!(!valid(&report));
        report["conditions"]["delay_ms"] = 0.into();
        report["conditions"]["key"] = "hidden".into();
        assert!(!valid(&report));
        report["conditions"] = serde_json::Value::Null;
        assert!(!valid(&report));
    }

    #[test]
    fn reject_unexpected_report_fields_and_non_uuid_ids() {
        let device = Uuid::new_v4();
        let mut report = serde_json::json!({
            "phase":"registered", "revision":Uuid::new_v4(), "device_id":device,
            "conditions":{"locked":false,"occupied":false,"delay_ms":0},
            "retried_while_running":false,
            "busy":false, "online":true, "submitted":true, "starts":1, "acknowledged":true,
            "reset_pending":false, "requester":"owner", "action":"launcher.open",
            "http":{"id":Uuid::new_v4(), "device_id":device, "action":"launcher.open",
                "state":"succeeded","outcome":"window_visible","observed_at_ms":2,
                "created_at_ms":1,"updated_at_ms":3,"start_by_ms":4}
        });
        let valid = |input: &serde_json::Value| {
            serde_json::from_value::<Report>(input.clone())
                .unwrap()
                .valid()
        };
        assert!(valid(&report));
        report["subscription"] = report["http"].clone();
        assert!(valid(&report));
        for (field, value) in [
            ("action", serde_json::json!("launcher.minimize")),
            ("device_id", serde_json::json!(Uuid::new_v4())),
            ("id", serde_json::json!(Uuid::new_v4())),
        ] {
            let mut mismatch = report.clone();
            mismatch["subscription"][field] = value;
            assert!(!valid(&mismatch));
        }
        let mut unsupported = report.clone();
        unsupported["action"] = "launcher.exit".into();
        unsupported["http"]["action"] = "launcher.exit".into();
        unsupported["subscription"]["action"] = "launcher.exit".into();
        assert!(!valid(&unsupported));
        report["offline"] = serde_json::json!({"rejected":true,"replayed":true});
        assert!(!valid(&report));
        report["online"] = false.into();
        assert!(valid(&report));
        report["monitor"] = "connected".into();
        assert!(!valid(&report));
        report["monitor"] = serde_json::Value::Null;
        report["offline"]["request_key"] = serde_json::json!("hidden");
        assert!(serde_json::from_value::<Report>(report.clone()).is_err());
        report["offline"] = serde_json::Value::Null;
        report["http"]["id"] = serde_json::json!("untrusted text");
        assert!(!valid(&report));
        report["qr"] = serde_json::json!("hidden");
        assert!(serde_json::from_value::<Report>(report).is_err());
    }

    #[test]
    fn member_commands_and_denials_must_match_the_grant() {
        let valid = |data: &serde_json::Value| {
            serde_json::from_value::<Report>(data.clone()).is_ok_and(|r| r.valid())
        };
        let mut report = serde_json::json!({
            "phase":"registered", "revision":Uuid::new_v4(), "device_id":Uuid::new_v4(),
            "conditions":{"locked":false,"occupied":false,"delay_ms":0},
            "busy":false, "online":true, "submitted":false, "starts":0, "acknowledged":false,
            "retried_while_running":false, "reset_pending":false,
            "member":{"phase":"pending","subscribed":false,"blocked":"new"}
        });
        assert!(valid(&report));
        report["reset_pending"] = true.into();
        assert!(!valid(&report));
        report["reset_pending"] = false.into();
        report["member"]["blocked"] = "new_and_saved".into();
        assert!(!valid(&report));
        report["member"]["phase"] = "revoked".into();
        assert!(valid(&report));
        report["submitted"] = true.into();
        report["requester"] = "member".into();
        report["action"] = "launcher.open".into();
        assert!(!valid(&report));
        report["member"]["phase"] = "approved".into();
        assert!(!valid(&report));
        report["member"] = serde_json::json!({"phase":"approved", "subscribed":true});
        assert!(valid(&report));
        report["action"] = "launcher.minimize".into();
        assert!(!valid(&report));
        report["action"] = "launcher.open".into();
        report["member"]["application_id"] = serde_json::json!(Uuid::new_v4());
        assert!(!valid(&report));
    }
}
