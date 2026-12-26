use super::*;
use link_protocol::permissions::{AccountPolicy, Feature, MemberPermissions, Policy, Rule};
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn seed(account: Option<&str>, permissions: &str) -> Policy {
    let names: Vec<_> = permissions.split(',').map(str::trim).collect();
    let valid = names
        .iter()
        .all(|s| matches!(*s, "" | "games" | "downloads" | "launcher_exit"));
    let enabled = |key| valid && names.contains(&key);
    let rules = Feature::ALL
        .into_iter()
        .map(|f| {
            let allow = match f {
                Feature::GameStart | Feature::GameStop => enabled("games"),
                Feature::Download | Feature::Install => enabled("downloads"),
                Feature::LauncherExit => enabled("launcher_exit"),
                _ => true,
            };
            (
                f,
                if allow {
                    Rule::Allowed
                } else {
                    Rule::OwnerChoice
                },
            )
        })
        .collect();
    Policy {
        version: 1,
        rules,
        account: AccountPolicy::from_setting(account),
    }
}

fn read(db: &Connection) -> Result<Policy> {
    let data: String = db.query_row("SELECT data FROM permission_policy WHERE id=1", [], |r| {
        r.get(0)
    })?;
    let policy: Policy = serde_json::from_str(&data)?;
    ensure!(policy.rules.len() == Feature::ALL.len() && policy.version > 0);
    Ok(policy)
}

fn save_member(db: &Connection, id: &str, allowed: &BTreeSet<Feature>) -> Result<()> {
    db.execute(
        "INSERT INTO member_permissions(member,revision,allowed) VALUES(?,?,?)
        ON CONFLICT(member) DO UPDATE SET revision=excluded.revision,allowed=excluded.allowed",
        params![
            id,
            Uuid::new_v4().to_string(),
            serde_json::to_string(allowed)?
        ],
    )?;
    Ok(())
}

impl Store {
    pub(super) fn prepare_permissions(db: &Connection) -> Result<()> {
        db.execute_batch("CREATE TABLE IF NOT EXISTS permission_policy(
            id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL CHECK(json_valid(data)));
            CREATE TABLE IF NOT EXISTS permission_changes(
            version INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL, actor TEXT NOT NULL,
            request_id TEXT NOT NULL UNIQUE, reason TEXT NOT NULL, previous TEXT NOT NULL, current TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS denied_requests(
            device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, account TEXT NOT NULL,
            request_key TEXT NOT NULL, PRIMARY KEY(device,account,request_key));
            CREATE TABLE IF NOT EXISTS member_permissions(
            member TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
            revision TEXT NOT NULL, allowed TEXT NOT NULL CHECK(json_valid(allowed)));")?;
        if !db.prepare("SELECT 1 FROM permission_policy")?.exists([])? {
            let policy = seed(
                std::env::var("LINK_MANAGEMENT_POLICY").ok().as_deref(),
                &std::env::var("LINK_MEMBER_PERMISSIONS").unwrap_or_else(|_| "games".into()),
            );
            db.execute(
                "INSERT INTO permission_policy VALUES(1,?)",
                [serde_json::to_string(&policy)?],
            )?;
            let defaults = policy.defaults();
            // Freeze the actual pre-upgrade scope once. Never repopulate a missing grant on restart.
            for id in db
                .prepare("SELECT id FROM members WHERE approved=1")?
                .query_map([], |r| r.get::<_, String>(0))?
            {
                save_member(db, &id?, &defaults)?;
            }
            for (feature, method) in crate::shared_pc::management::MEMBER_SCOPES {
                if defaults.contains(&feature) {
                    db.execute(
                        "INSERT INTO management_grants
                        SELECT device,owner,account_tag,?1,lower(hex(randomblob(16))),approved_ms
                        FROM management_grants WHERE method='member_management_v1'",
                        [method],
                    )?;
                }
            }
        }
        read(db)?;
        Ok(())
    }

    pub(super) fn seed_permissions(db: &Connection, id: &str) -> Result<()> {
        save_member(db, id, &read(db)?.defaults())
    }

    pub fn record_denial(&self, device: &str, account: &str, key: Uuid) -> Result<()> {
        self.0.execute(
            "INSERT OR IGNORE INTO denied_requests VALUES(?,?,?)",
            params![device, account, key.to_string()],
        )?;
        Ok(())
    }

    pub fn previously_denied(&self, device: &str, account: &str, key: Uuid) -> Result<bool> {
        Ok(self
            .0
            .prepare(
                "SELECT 1 FROM denied_requests WHERE device=? AND account=? AND request_key=?",
            )?
            .exists(params![device, account, key.to_string()])?)
    }

    pub fn permission_policy(&self) -> Result<Policy> {
        read(&self.0)
    }

    pub fn policy_history(&self) -> Result<Value> {
        let mut stmt = self.0.prepare(
            "SELECT at_ms,actor,reason,previous,current,request_id
            FROM permission_changes ORDER BY version DESC LIMIT 100",
        )?;
        let mut rows = stmt.query([])?;
        let mut history = Vec::new();
        while let Some(r) = rows.next()? {
            history.push(json!({"at_ms":r.get::<_,i64>(0)?,"actor":r.get::<_,String>(1)?,
                "reason":r.get::<_,String>(2)?,"previous":serde_json::from_str::<Policy>(&r.get::<_,String>(3)?)?,
                "current":serde_json::from_str::<Policy>(&r.get::<_,String>(4)?)?,"request_id":r.get::<_,String>(5)?}));
        }
        Ok(json!({"policy":self.permission_policy()?,"history":history}))
    }

    pub fn change_policy(
        &mut self,
        mut next: Policy,
        actor: &str,
        reason: &str,
        request: Uuid,
    ) -> Result<bool> {
        let tx = self.0.transaction()?;
        let previous = read(&tx)?;
        if next.version != previous.version
            || next.rules.len() != Feature::ALL.len()
            || next == previous
            || tx
                .prepare("SELECT 1 FROM permission_changes WHERE request_id=?")?
                .exists([request.to_string()])?
        {
            return Ok(false);
        }
        next.version += 1;
        let current = serde_json::to_string(&next)?;
        tx.execute(
            "INSERT INTO permission_changes VALUES(?,?,?,?,?,?,?)",
            params![
                next.version,
                link_protocol::now_ms(),
                actor,
                request.to_string(),
                reason,
                serde_json::to_string(&previous)?,
                current
            ],
        )?;
        tx.execute("UPDATE permission_policy SET data=? WHERE id=1", [current])?;
        let withdrawn: BTreeSet<_> = Feature::ALL
            .into_iter()
            .filter(|f| {
                next.rules[f] == Rule::Blocked
                    || (previous.rules[f] == Rule::Allowed && next.rules[f] == Rule::OwnerChoice)
            })
            .collect();
        if !withdrawn.is_empty() {
            let rows = tx
                .prepare("SELECT member,allowed FROM member_permissions")?
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for (id, data) in rows {
                let mut allowed: BTreeSet<Feature> = serde_json::from_str(&data)?;
                if !allowed.is_disjoint(&withdrawn) {
                    allowed.retain(|f| !withdrawn.contains(f));
                    save_member(&tx, &id, &allowed)?;
                }
            }
        }
        let strict =
            previous.account != next.account && next.account == AccountPolicy::StrictAccountMatch;
        tx.execute(
            "UPDATE game_downloads SET permission_revoked=1 WHERE permit_ms IS NULL AND (
            (?1 AND management_grant IS NOT NULL) OR ?2 OR (?3 AND install_intent=1)
            OR ((?4 OR (?5 AND install_intent=1)) AND EXISTS(
               SELECT 1 FROM controllers c JOIN devices d ON d.id=game_downloads.device
               WHERE c.id=game_downloads.controller AND c.owner<>d.owner)))",
            params![
                strict,
                next.rules[&Feature::Download] == Rule::Blocked,
                next.rules[&Feature::Install] == Rule::Blocked,
                withdrawn.contains(&Feature::Download),
                withdrawn.contains(&Feature::Install)
            ],
        )?;
        // A pending offer must stay invalid even if a second edit restores identical flags.
        Self::cancel_offers(&tx, None, None)?;
        tx.commit()?;
        Ok(true)
    }

    pub fn permissions(&self, id: &str, policy: &Policy) -> Result<MemberPermissions> {
        let (revision, data): (String, String) = self.0.query_row(
            "SELECT revision,allowed FROM member_permissions
            WHERE member=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let blocked = policy.blocked();
        let mut allowed: BTreeSet<Feature> = serde_json::from_str(&data)?;
        allowed.retain(|f| !blocked.contains(f));
        Ok(MemberPermissions {
            policy_version: policy.version,
            revision: revision.parse()?,
            allowed,
            blocked,
        })
    }

    pub fn approved_account(&self, device: &str, id: &str) -> Result<Option<String>> {
        Ok(self
            .0
            .query_row(
                "SELECT account FROM members WHERE device_id=? AND id=? AND approved=1",
                params![device, id],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn set_permissions(
        &mut self,
        device: &str,
        id: &str,
        account: &str,
        allowed: &BTreeSet<Feature>,
    ) -> Result<()> {
        let tx = self.0.transaction()?;
        save_member(&tx, id, allowed)?;
        tx.execute("UPDATE game_downloads SET permission_revoked=1 WHERE device=?1 AND permit_ms IS NULL
            AND controller IN (SELECT id FROM controllers WHERE owner=?2) AND (?3 OR (?4 AND install_intent=1))",
            params![device,account,!allowed.contains(&Feature::Download),!allowed.contains(&Feature::Install)])?;
        Self::cancel_offers(&tx, Some(device), Some(account))?;
        tx.commit()?;
        Ok(())
    }

    pub(super) fn cancel_offers(
        db: &Connection,
        device: Option<&str>,
        actor: Option<&str>,
    ) -> Result<()> {
        db.execute("UPDATE commands SET data=json_set(data,'$.state','failed','$.outcome','conditions_changed','$.updated_at_ms',?3)
            WHERE (?1 IS NULL OR device_id=?1) AND granted_ms IS NULL AND json_extract(data,'$.state')='accepted'
            AND (?2 IS NULL OR EXISTS(SELECT 1 FROM request_keys WHERE command_id=commands.id AND owner=?2))",
            params![device,actor,link_protocol::now_ms()])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared_pc::{
        policy::rights,
        Decision::{Approve, Leave},
    };

    #[test]
    fn migration_defaults_are_strict_and_never_infer_an_unlisted_grant() {
        use Feature::*;
        for v in [None, Some("VerifiedOwner"), Some("bad")] {
            assert_eq!(seed(v, "games").account, AccountPolicy::StrictAccountMatch);
        }
        assert_eq!(
            seed(None, "games").defaults(),
            BTreeSet::from([Status, LauncherOpen, Window, GameStart, GameStop])
        );
        assert_eq!(
            seed(Some("ApprovedOwner"), "downloads,launcher_exit").defaults(),
            BTreeSet::from([
                Status,
                LauncherOpen,
                Window,
                Download,
                Install,
                LauncherExit
            ])
        );
        assert_eq!(
            seed(None, "games,bad").defaults(),
            BTreeSet::from([Status, LauncherOpen, Window])
        );
    }

    #[test]
    fn scoped_member_changes_invalidate_ungranted_commands_and_survive_reopen() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for token in [b"home", b"work"] {
            assert!(db.claim_pc(token, "Bay", "A", "A***", Phone::test(b"a"), true)?);
            let device = db.identify(token)?.unwrap().0;
            for (account, phone) in [("B", b"b"), ("C", b"c")] {
                assert!(db.request_member(&device, account, "***", Phone::test(phone))?);
                let id = db.access_list(account)?[0].id.clone();
                assert!(db.decide("A", &id, Approve)?.is_some());
            }
        }
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        let id = db.membership_id("B", &home)?.unwrap();
        let before = db.permission_policy()?;
        let key = Uuid::new_v4();
        let cmd = db
            .accept("B", &home, key, Action::LauncherOpen, 1)?
            .unwrap()
            .0;
        let peer = db
            .accept("B", &work, Uuid::new_v4(), Action::LauncherOpen, 1)?
            .unwrap()
            .0;
        let all = before.defaults();
        let revision = db.permissions(&id, &before)?.revision;
        db.set_permissions(&home, &id, "B", &BTreeSet::new())?;
        for (pc, actor, allowed) in [
            (&home, "B", false),
            (&home, "C", true),
            (&work, "B", true),
            (&home, "A", true),
        ] {
            let r = rights(&db, pc, actor).unwrap();
            for v in 4..=8 {
                assert_eq!(r.action(Action::DeviceStatus, v), allowed);
                assert_eq!(r.action(Action::LauncherOpen, v), allowed);
                if v < 8 && actor != "A" {
                    assert!(!r.action(Action::ViewStart, v));
                    assert!(!r.action(Action::LauncherExit, v));
                }
            }
        }
        db.set_permissions(&home, &id, "B", &all)?;
        assert_ne!(revision, db.permissions(&id, &before)?.revision);
        assert_eq!(db.grant(&home, &cmd.id, 2)?, None);
        assert!(db.grant(&work, &peer.id, 2)?.is_some());
        let mut policy = before.clone();
        policy.rules.insert(Feature::Status, Rule::Blocked);
        let request = Uuid::new_v4();
        assert!(db.change_policy(policy.clone(), "test", "access_review", request)?);
        assert!(!db.change_policy(policy, "test", "access_review", request)?);
        let mut db = Store::open_shared(db.0)?;
        assert_eq!(
            db.prior_request("B", key)?.unwrap().state,
            CommandState::Failed
        );
        assert_eq!(
            db.command("B", &peer.id)?.unwrap().state,
            CommandState::Delivered
        );
        assert_eq!(
            db.policy_history()?["history"][0]["previous"],
            json!(before)
        );
        let mut p = db.permission_policy()?;
        assert_eq!(p.version, 2);
        assert!(!rights(&db, &home, "A")
            .unwrap()
            .action(Action::DeviceStatus, 8));
        p.rules.insert(Feature::Status, Rule::Allowed);
        assert!(db.change_policy(p, "test", "access_review", Uuid::new_v4())?);
        assert!(!rights(&db, &home, "B")
            .unwrap()
            .action(Action::DeviceStatus, 8));
        assert!(db.decide("B", &id, Leave)?.is_some());
        assert!(db.permissions(&id, &before).is_err());
        assert_eq!(db.access_list("A")?.len(), 3);
        Ok(())
    }

    #[test]
    fn rejected_key_is_bound_to_the_actor_and_device_across_restarts() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        for token in [b"home", b"work"] {
            assert!(db.claim_pc(token, "Bay", "A", "A***", Phone::test(b"a"), true)?);
        }
        let home = db.identify(b"home")?.unwrap().0;
        let work = db.identify(b"work")?.unwrap().0;
        let key = Uuid::new_v4();
        db.record_denial(&home, "A", key)?;
        db.record_denial(&home, "A", key)?;
        let db = Store::open_shared(db.0)?;
        assert!(db.previously_denied(&home, "A", key)?);
        assert!(!db.previously_denied(&work, "A", key)?);
        assert!(!db.previously_denied(&home, "B", key)?);
        assert!(!db.previously_denied(&home, "A", Uuid::new_v4())?);
        Ok(())
    }

    #[test]
    fn audit_failure_rolls_back_policy_and_member_reduction() -> Result<()> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        let policy = db.permission_policy()?;
        let mut next = policy.clone();
        next.rules.insert(Feature::Window, Rule::Blocked);
        db.0.execute_batch("CREATE TRIGGER deny_audit BEFORE INSERT ON permission_changes BEGIN SELECT RAISE(ABORT,'unavailable'); END;")?;
        assert!(db
            .change_policy(next, "admin", "access_review", Uuid::new_v4())
            .is_err());
        assert_eq!(db.permission_policy()?, policy);
        assert_eq!(db.policy_history()?["history"], json!([]));
        Ok(())
    }
}
