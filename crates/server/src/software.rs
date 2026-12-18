use super::*;
use link_protocol::{
    AgentResult, License, Product, SoftwareProducts, SoftwareRequest, SoftwareState,
    SOFTWARE_TTL_MS,
};
use serde::Serialize;
use sha2::{Digest, Sha256};

// Keep private observations out of Command, SQLite, subscriptions and reconnect recovery.
pub(super) struct Query {
    scope: ([u8; 32], Option<String>),
    revision: Uuid,
    expires_at_ms: i64,
    products: Option<SoftwareProducts>,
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
}

impl Query {
    pub fn new(session: &Session, phone: &first_pc::Controller, now: i64) -> ApiResult<Self> {
        Ok(Self {
            scope: phone.software_scope(),
            revision: session
                .software_revision(now)
                .ok_or(ApiError::new(StatusCode::CONFLICT, "unsupported_action"))?,
            expires_at_ms: now + SOFTWARE_TTL_MS,
            products: None,
        })
    }

    pub fn offer(&self, id: &str, account: &str) -> SoftwareRequest {
        // WPF compares this one-command tag to its local owner's UID before reading licenses.
        let hash = Sha256::digest(format!("{id}\n{account}"));
        SoftwareRequest {
            revision: self.revision,
            requester_tag: format!("{hash:x}"),
            instance: None,
        }
    }

    fn permits(&self, product: Product) -> bool {
        self.products.is_some_and(|rows| {
            rows.iter().any(|row| {
                row.product == product
                    && row.license == License::Valid
                    && row.state == SoftwareState::Ready
                    && row.reason.is_none()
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

    pub fn game_target(&self, now: i64) -> Option<Uuid> {
        let status = self.current_window(now)?;
        let control = status.control?;
        if self.version != GAME_START_VERSION
            || !control.game_start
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

    pub fn start_query(
        &self,
        phone: &first_pc::Controller,
        product: Product,
        now: i64,
    ) -> ApiResult<Query> {
        let scope = phone.software_scope();
        let q = self
            .software
            .values()
            .find(|q| {
                q.scope == scope
                    && q.current(self.software_revision(now), now)
                    && q.permits(product)
            })
            .ok_or(ApiError::new(StatusCode::CONFLICT, "conditions_changed"))?;
        // A start consumes the ready sample. Preserve only its original deadline and binding.
        Ok(Query {
            scope,
            revision: q.revision,
            expires_at_ms: q.expires_at_ms,
            products: None,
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

    pub fn observe_software(&mut self, id: &str, result: AgentResult, now: i64) {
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
                    q.products.get_or_insert(products);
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
            && !(self.store.shared() && cmd.action.start_product().is_some())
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
                    && q.scope == (token, self.store.membership_id(owner, &cmd.device_id)?)
                {
                    detail.software = q.products.map(|products| Report {
                        products,
                        revision: q.revision,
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
            scope: ([1; 32], None),
            revision,
            expires_at_ms: 50,
            products: None,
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
            scope: ([0; 32], None),
            revision,
            expires_at_ms: SOFTWARE_TTL_MS,
            products: None,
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
