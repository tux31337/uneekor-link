use super::*;
use link_protocol::{
    AgentResult, License, Occupancy, Product, SoftwareProducts, SoftwareRequest, SoftwareState,
    SOFTWARE_TTL_MS,
};
use serde::Serialize;
use sha2::{Digest, Sha256};

// Keep private observations out of Command, SQLite, subscriptions and reconnect recovery.
pub(super) struct Query {
    grant: Option<String>,
    scope: ([u8; 32], Option<String>),
    revision: Uuid,
    expires_at_ms: i64,
    products: Option<SoftwareProducts>,
    occupancy: Option<Occupancy>,
}

#[derive(Serialize)]
pub(super) struct CommandDetail {
    #[serde(flatten)]
    command: Command,
    #[serde(skip_serializing_if = "Option::is_none")]
    software: Option<Report>,
}

#[derive(Serialize)]
struct Report {
    revision: Uuid,
    expires_at_ms: i64,
    products: SoftwareProducts,
    #[serde(skip_serializing_if = "Option::is_none")]
    occupancy: Option<Occupancy>,
}

pub(super) fn grant_key(game: &link_protocol::management::GamePermit) -> String {
    format!("{}:{}:{}", game.grant_id, game.login, game.instance)
}

// Do not let a second login, membership or PC approval reuse an earlier confirmation.
// Only this opaque marker leaves the server. WPF still gets its own native revision.
pub(super) fn app_revision(revision: Uuid, grant: Option<&str>, membership: Option<&str>) -> Uuid {
    let Some(grant) = grant else { return revision };
    let bytes = Sha256::digest(format!(
        "{revision}\n{grant}\n{}",
        membership.unwrap_or_default()
    ));
    Uuid::from_bytes(bytes[..16].try_into().unwrap())
}

impl Query {
    pub fn same_reader(&self, other: &Self) -> bool {
        self.scope == other.scope && self.grant == other.grant && self.revision == other.revision
    }

    pub fn belongs_to(&self, id: &str) -> bool {
        self.scope.1.as_deref() == Some(id)
    }

    pub fn shared(&self) -> bool {
        self.grant.is_some()
    }

    pub fn new(
        session: &Session,
        phone: &first_pc::Controller,
        game: Option<&link_protocol::management::GamePermit>,
        now: i64,
    ) -> ApiResult<Self> {
        Ok(Self {
            grant: game.map(grant_key),
            scope: phone.software_scope(),
            revision: session
                .software_revision(now)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?,
            expires_at_ms: now + SOFTWARE_TTL_MS,
            products: None,
            occupancy: None,
        })
    }

    pub fn offer(&self, id: &str, account: &str) -> SoftwareRequest {
        // WPF verifies the requester tag for direct access or the separate game permit.
        let hash = Sha256::digest(format!("{id}\n{account}"));
        SoftwareRequest {
            revision: self.revision,
            game_control: None,
            requester_tag: format!("{hash:x}"),
            instance: None,
        }
    }

    fn permits(&self, product: Product) -> bool {
        if self.grant.is_some() && !matches!(self.occupancy, Some(Occupancy::Free {})) {
            return false;
        }
        self.products.is_some_and(|rows| {
            rows.iter().any(|row| {
                row.product == product
                    && row.license == License::Valid
                    && row.state == SoftwareState::Ready
                    && row.reason.is_none()
            })
        })
    }

    fn permits_stop(&self, product: Product, revision: Uuid) -> bool {
        self.revision == revision
            && matches!(&self.occupancy, Some(Occupancy::Busy { product: Some(p), stoppable: true, .. }) if *p == product)
            && self.products.is_some_and(|rows| {
                rows.iter().all(|row| {
                    if row.product == product {
                        row.license == License::Valid
                            && row.state == SoftwareState::Running
                            && row.reason.is_none()
                    } else {
                        !matches!(row.state, SoftwareState::Running | SoftwareState::Starting)
                    }
                })
            })
    }

    fn current(&self, revision: Option<Uuid>, now: i64) -> bool {
        Some(self.revision) == revision && now < self.expires_at_ms
    }
}

impl Session {
    pub fn software_revision(&self, now: i64) -> Option<Uuid> {
        if self.version < SOFTWARE_VERSION {
            return None;
        }
        let control = self.current_window(now)?.control?;
        control.instance?;
        control.software_revision
    }

    pub fn game_target(&self, now: i64, stop: bool) -> Option<Uuid> {
        let status = self.current_window(now)?;
        let control = status.control?;
        if self.version < GAME_START_VERSION
            || !control.game_start
            || (stop && (self.version < GAME_STOP_VERSION || !control.game_stop))
            || matches!(
                status.state,
                LauncherState::Stopped | LauncherState::Unknown
            )
        {
            return None;
        }
        self.software_revision(now)?;
        control.instance
    }

    pub fn game_query(
        &self,
        phone: &first_pc::Controller,
        product: Product,
        stop: bool,
        args: &CommandArgs,
        game: Option<&link_protocol::management::GamePermit>,
        now: i64,
    ) -> ApiResult<Query> {
        let scope = phone.software_scope();
        let grant = game.map(grant_key);
        let q = self
            .software
            .values()
            .find(|q| {
                q.scope == scope
                    && q.grant == grant
                    && q.current(self.software_revision(now), now)
                    && match args {
                        CommandArgs::Empty {} => !stop && game.is_none() && q.permits(product),
                        CommandArgs::Confirmed { revision } => {
                            let current =
                                app_revision(q.revision, q.grant.as_deref(), scope.1.as_deref());
                            *revision == current
                                && if stop {
                                    q.permits_stop(product, q.revision)
                                } else {
                                    q.permits(product)
                                }
                        }
                    }
            })
            .ok_or(ApiError::new(StatusCode::CONFLICT, "conditions_changed"))?;
        // A game command consumes the sample. Preserve only its original deadline and binding.
        Ok(Query {
            grant: q.grant.clone(),
            scope,
            revision: q.revision,
            expires_at_ms: q.expires_at_ms,
            products: None,
            occupancy: None,
        })
    }

    pub fn track_query(&mut self, id: String, query: Query) {
        self.software.retain(|_, old| old.scope != query.scope);
        self.software.insert(id, query);
    }

    pub fn query_deadline(&self, id: &str) -> Option<i64> {
        self.software.get(id).map(|q| q.expires_at_ms)
    }

    pub fn expire_software(&mut self, now: i64) {
        let revision = self.software_revision(now);
        self.software.retain(|_, q| q.current(revision, now));
    }

    pub fn ready_to_query(&self, id: &str, now: i64) -> bool {
        self.software
            .get(id)
            .is_some_and(|q| q.current(self.software_revision(now), now))
    }

    pub fn observe_software(
        &mut self,
        id: &str,
        result: AgentResult,
        occupancy: Option<Occupancy>,
        now: i64,
    ) {
        if let AgentResult::SoftwareChecked {
            products: Some(products),
            observed_at_ms,
        } = result
        {
            self.expire_software(now);
            if let Some(q) = self.software.get_mut(id) {
                if observed_at_ms >= q.expires_at_ms - SOFTWARE_TTL_MS - 5_000
                    && observed_at_ms <= now + 5_000
                {
                    // Duplicate delivery must not replace the original observation.
                    if q.products.is_none() {
                        q.products = Some(products);
                        q.occupancy = occupancy;
                    }
                }
            }
        }
    }
}

impl Hub {
    pub fn command_detail(
        &self,
        command: Command,
        owner: &str,
        headers: &HeaderMap,
    ) -> ApiResult<CommandDetail> {
        let mut detail = CommandDetail {
            command,
            software: None,
        };
        let cmd = &detail.command;
        if cmd.action != Action::SoftwareStatus
            && !(self.store.shared() && cmd.action.game_product().is_some())
        {
            return Ok(detail);
        }
        let client = headers
            .get("client-id")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(auth::unauthorized)?;
        let denied = || ApiError::new(StatusCode::FORBIDDEN, "controller_required");
        let token = headers
            .get("link-controller-token")
            .and_then(|v| v.to_str().ok())
            .map(pairing::digest)
            .ok_or_else(denied)?;
        // Store::command already requires the submitter and current PC access.
        if !self.store.use_controller(owner, &token, client)? {
            return Err(denied());
        }
        let now = now_ms();
        if self.online(&cmd.device_id) && cmd.outcome == Some(Outcome::SoftwareChecked) {
            let session = &self.sessions[&cmd.device_id];
            if let Some(q) = session.software.get(&cmd.id) {
                if q.current(session.software_revision(now), now)
                    && session
                        .command_access(
                            &self.store,
                            &cmd.device_id,
                            owner,
                            Action::SoftwareStatus,
                            app_version(headers),
                            now,
                        )
                        .is_ok_and(|access| access.game.as_ref().map(grant_key) == q.grant)
                    && q.scope == (token, self.store.membership_id(owner, &cmd.device_id)?)
                {
                    detail.software = q.products.map(|products| Report {
                        products,
                        occupancy: if app_version(headers) >= GAME_STOP_VERSION {
                            q.occupancy.clone()
                        } else {
                            None
                        },
                        revision: app_revision(
                            q.revision,
                            q.grant.as_deref(),
                            q.scope.1.as_deref(),
                        ),
                        expires_at_ms: q.expires_at_ms,
                    });
                }
            }
        }
        Ok(detail)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use link_protocol::{supported_actions, License, Product, SoftwareProduct, SoftwareState};

    #[test]
    fn stop_requires_the_same_revision_and_exactly_one_confirmed_running_product() {
        use Product::*;
        let revision = Uuid::new_v4();
        let rows = [Gameday, View, RefinePlus, Aimy].map(|product| SoftwareProduct {
            product,
            license: License::Valid,
            reason: None,
            state: if product == View {
                SoftwareState::Running
            } else {
                SoftwareState::Ready
            },
        });
        let mut q = Query {
            grant: None,
            scope: ([1; 32], None),
            revision,
            expires_at_ms: 100,
            products: Some(rows),
            occupancy: None,
        };
        assert!(!q.permits_stop(View, revision));
        let busy = |stoppable| Occupancy::Busy {
            product: Some(View),
            players: vec![],
            stoppable,
        };
        q.occupancy = Some(busy(false));
        assert!(!q.permits_stop(View, revision));
        q.occupancy = Some(busy(true));
        assert!(q.permits_stop(View, revision));
        assert!(!q.permits_stop(Aimy, revision));
        assert!(!q.permits_stop(View, Uuid::new_v4()));
        for state in [SoftwareState::Starting, SoftwareState::Running] {
            q.products.as_mut().unwrap()[2].state = state;
            assert!(!q.permits_stop(View, revision));
        }
        q.products = Some(rows);
        q.products.as_mut().unwrap()[1].state = SoftwareState::Ready;
        assert!(!q.permits_stop(View, revision));
    }

    #[test]
    fn v8_rejects_unscoped_names_and_does_not_confuse_game_and_launcher_exit() {
        use link_protocol::CommandState::*;
        for player in [" ", "test@example.com", "two\nlines", &"x".repeat(49)] {
            assert!(!Occupancy::Busy {
                product: Some(Product::View),
                players: vec![player.into()],
                stoppable: true
            }
            .valid());
        }
        assert!(!Occupancy::Busy {
            product: None,
            players: vec!["previous".into()],
            stoppable: false
        }
        .valid());
        assert!(
            serde_json::from_str::<Occupancy>(r#"{"state":"free","players":["stale"]}"#).is_err()
        );
        let mode = AgentMode::Launcher;
        let stopped = AgentResult::GameStopped {
            observed_at_ms: 100,
        };
        let all = supported_actions(GAME_STOP_VERSION, mode).unwrap();
        assert_eq!(all.len(), 15);
        for &action in all {
            if action.stop_product().is_none() {
                assert!(stopped.resolve(mode, action).is_none());
                continue;
            }
            assert_eq!(
                stopped.resolve(mode, action),
                Some((Succeeded, Outcome::GameStopped, Some(100)))
            );
            assert_eq!(
                AgentResult::StopUnconfirmed {}.resolve(mode, action),
                Some((Unknown, Outcome::StopUnconfirmed, None))
            );
            assert!(AgentResult::LauncherExited {
                observed_at_ms: 100
            }
            .resolve(mode, action)
            .is_none());
            assert!(AgentResult::GameStopped { observed_at_ms: 0 }
                .resolve(mode, action)
                .is_none());
            assert!(stopped.resolve(AgentMode::Simulator, action).is_none());
        }
    }

    #[test]
    fn v7_matches_the_observed_product_and_does_not_accept_a_process_as_success() {
        use link_protocol::CommandState::*;
        let actions = supported_actions(GAME_START_VERSION, AgentMode::Launcher).unwrap();
        let old = supported_actions(SOFTWARE_VERSION, AgentMode::Launcher).unwrap();
        assert_eq!(&actions[..old.len()], old);
        assert!(supported_actions(GAME_START_VERSION, AgentMode::Simulator).is_none());
        let starts = &actions[old.len()..];
        assert_eq!(starts.len(), 4);
        for &action in starts {
            let product = serde_json::to_value(action.start_product().unwrap()).unwrap();
            for suffix in ["running", "already_running"] {
                let kind = format!("{}_{suffix}", product.as_str().unwrap());
                let result: AgentResult = serde_json::from_value(serde_json::json!({
                    "kind": kind, "observed_at_ms": 77,
                }))
                .unwrap();
                for &other in starts {
                    let resolved = result.resolve(AgentMode::Launcher, other);
                    if other == action {
                        let (state, outcome, at) = resolved.unwrap();
                        assert_eq!((state, at), (Succeeded, Some(77)));
                        assert_eq!(serde_json::to_value(outcome).unwrap(), kind);
                    } else {
                        assert!(resolved.is_none());
                    }
                }
                assert!(result.resolve(AgentMode::Simulator, action).is_none());
                assert!(
                    serde_json::from_value::<AgentResult>(serde_json::json!({"kind":kind}))
                        .is_err()
                );
            }
            assert!(AgentResult::WindowVisible { observed_at_ms: 1 }
                .resolve(AgentMode::Launcher, action)
                .is_none());
            assert_eq!(
                AgentResult::StartUnconfirmed {}.resolve(AgentMode::Launcher, action),
                Some((Unknown, Outcome::StartUnconfirmed, None))
            );
            assert_eq!(
                AgentResult::StartBlocked {
                    reason: link_protocol::SoftwareReason::LicenseRequired
                }
                .resolve(AgentMode::Launcher, action),
                Some((Failed, Outcome::LicenseRequired, None))
            );
        }
    }

    #[test]
    fn only_a_fresh_ready_product_can_be_consumed() {
        use Product::*;
        let mut rows = [Gameday, View, RefinePlus, Aimy].map(|product| SoftwareProduct {
            product,
            license: License::Valid,
            state: SoftwareState::Ready,
            reason: None,
        });
        let revision = Uuid::new_v4();
        let mut q = Query {
            grant: None,
            scope: ([1; 32], None),
            revision,
            expires_at_ms: 50,
            products: None,
            occupancy: None,
        };
        assert!(!q.permits(View));
        for state in [
            SoftwareState::Starting,
            SoftwareState::Running,
            SoftwareState::Unknown,
            SoftwareState::Blocked,
        ] {
            rows[1].state = state;
            q.products = Some(rows);
            assert!(q.permits(Aimy));
            assert!(!q.permits(View));
        }
        rows[1].state = SoftwareState::Ready;
        rows[1].license = License::Missing;
        q.products = Some(rows);
        assert!(!q.permits(View));
        assert!(!q.current(Some(revision), 50));
        assert!(!q.current(Some(Uuid::new_v4()), 49));
    }

    #[test]
    fn shared_start_requires_positive_occupancy_and_license_checks() {
        use Product::*;
        let mut rows = [Gameday, View, RefinePlus, Aimy].map(|product| SoftwareProduct {
            product,
            license: License::Valid,
            state: SoftwareState::Ready,
            reason: None,
        });
        let mut q = Query {
            grant: Some("shared".into()),
            scope: ([2; 32], Some("member".into())),
            revision: Uuid::new_v4(),
            expires_at_ms: 50,
            products: Some(rows),
            occupancy: None,
        };
        let mut another = Query {
            scope: ([3; 32], q.scope.1.clone()),
            grant: q.grant.clone(),
            products: None,
            occupancy: None,
            revision: q.revision,
            expires_at_ms: q.expires_at_ms,
        };
        assert!(!q.same_reader(&another));
        another.scope = q.scope.clone();
        assert!(q.same_reader(&another));
        another.grant = None;
        assert!(!q.same_reader(&another));
        assert!(!q.permits(View));
        q.occupancy = Some(Occupancy::Unknown {});
        assert!(!q.permits(View));
        q.occupancy = Some(Occupancy::Free {});
        assert!(q.permits(View));
        rows[1].license = License::Missing;
        q.products = Some(rows);
        assert!(!q.permits(View));
        rows[1].license = License::Valid;
        rows[1].state = SoftwareState::Blocked;
        q.products = Some(rows);
        assert!(!q.permits(View));
    }

    #[test]
    fn software_requires_a_new_agent_and_a_scoped_live_observation() {
        let actions = supported_actions(SOFTWARE_VERSION, AgentMode::Launcher).unwrap();
        assert_eq!(
            &actions[..6],
            supported_actions(LAUNCHER_EXIT_VERSION, AgentMode::Launcher).unwrap()
        );
        assert_eq!(&actions[6..], &[Action::SoftwareStatus]);
        assert!(supported_actions(SOFTWARE_VERSION, AgentMode::Simulator).is_none());
        let revision = Uuid::new_v4();
        let query = Query {
            grant: None,
            scope: ([0; 32], None),
            revision,
            expires_at_ms: SOFTWARE_TTL_MS,
            products: None,
            occupancy: None,
        };
        assert!(query.current(Some(revision), SOFTWARE_TTL_MS - 1));
        assert!(!query.current(Some(revision), SOFTWARE_TTL_MS));
        assert!(!query.current(Some(Uuid::new_v4()), 1));
        assert!(!query.current(None, 1));
        let first = query.offer("first", "account:one");
        assert_ne!(
            first.requester_tag,
            query.offer("second", "account:one").requester_tag
        );
        assert_ne!(
            first.requester_tag,
            query.offer("first", "account:two").requester_tag
        );
        assert!(!serde_json::to_string(&first)
            .unwrap()
            .contains("account:one"));
    }

    #[test]
    fn software_rejects_extra_fields_duplicates_and_unverified_ready_results() {
        use Product::*;
        let mut products = [Gameday, View, RefinePlus, Aimy].map(|product| SoftwareProduct {
            product,
            license: License::Valid,
            state: SoftwareState::Ready,
            reason: None,
        });
        let result = |products| AgentResult::SoftwareChecked {
            observed_at_ms: 100,
            products: Some(products),
        };
        let accept = |rows| {
            result(rows)
                .resolve(AgentMode::Launcher, Action::SoftwareStatus)
                .is_some()
        };
        assert!(accept(products));
        assert!(result(products)
            .resolve(AgentMode::Launcher, Action::LauncherExit)
            .is_none());
        assert!(result(products)
            .resolve(AgentMode::Simulator, Action::SoftwareStatus)
            .is_none());
        let mut wire = serde_json::to_value(result(products)).unwrap();
        wire["products"][0]["account_uid"] = "private".into();
        assert!(serde_json::from_value::<AgentResult>(wire).is_err());
        let mut wire = serde_json::to_value(result(products)).unwrap();
        wire["products"].as_array_mut().unwrap().pop();
        assert!(serde_json::from_value::<AgentResult>(wire).is_err());
        for license in [License::Missing, License::Unknown, License::RefineOnly] {
            products[2].license = license;
            assert!(!accept(products));
        }
        products[2] = products[1];
        assert!(!accept(products));
    }
}
