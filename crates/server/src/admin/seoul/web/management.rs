use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    request_id: Uuid,
    policy: Option<link_protocol::permissions::Policy>,
    name: Option<String>,
    role: Option<String>,
    version: Option<i64>,
    enabled: Option<bool>,
    addresses: Option<Vec<Ipv4Addr>>,
    reason: Option<String>,
    code: Option<String>,
}

fn list(
    db: &Connection,
    sql: &str,
    row: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<Value>,
) -> Result<Response> {
    let mut stmt = db.prepare(sql)?;
    let rows = stmt
        .query_map([], row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Json(rows).into_response())
}

impl Operation<'_> {
    fn read_management(&self, path: &str) -> Result<Response> {
        match path {
            "/permission-policy" => {
                let hub = self
                    .app
                    .hub
                    .lock()
                    .map_err(|_| anyhow::anyhow!("hub unavailable"))?;
                Ok(Json(hub.store.policy_history()?).into_response())
            }
            "/admins" => list(
                self.db,
                "SELECT id,name,role,version,enabled,invite IS NOT NULL,expires,blocked,last_login,
                        factor IS NULL,designated FROM admins ORDER BY name",
                |r| {
                    let role: String = r.get(2)?;
                    let status = if !r.get::<_, bool>(4)? {
                        "disabled"
                    } else if r.get::<_, i64>(7)? > now_ms() {
                        "locked"
                    } else if r.get::<_, bool>(5)? && r.get::<_, i64>(6)? <= now_ms() {
                        "expired"
                    } else if r.get::<_, bool>(5)? {
                        "pending"
                    } else if r.get::<_, bool>(10)?
                        || (r.get::<_, bool>(9)? && !self.web.policy.password_only(&role))
                    {
                        "setup"
                    } else {
                        "active"
                    };
                    Ok(json!({
                        "id": r.get::<_,String>(0)?, "name": r.get::<_,String>(1)?,
                        "role": role, "version": r.get::<_,i64>(3)?,
                        "status": status, "last_login": r.get::<_,Option<i64>>(8)?
                    }))
                },
            ),
            "/audit" => list(
                self.db,
                "SELECT at_ms,actor,action,target,status,reason,request_id
                 FROM audit ORDER BY rowid DESC LIMIT 200",
                |r| {
                    Ok(json!({
                        "at_ms": r.get::<_,i64>(0)?, "actor": r.get::<_,Option<String>>(1)?,
                        "action": r.get::<_,String>(2)?, "target": r.get::<_,Option<String>>(3)?,
                        "status": r.get::<_,u16>(4)?, "reason": r.get::<_,Option<String>>(5)?,
                        "request_id": r.get::<_,String>(6)?
                    }))
                },
            ),
            "/access-rules" => {
                let enabled = self
                    .db
                    .prepare("SELECT address FROM networks WHERE enabled=1 ORDER BY address")?
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                let version: i64 =
                    self.db
                        .query_row("SELECT policy_version FROM meta", [], |r| r.get(0))?;
                Ok(Json(json!({
                    "addresses": self.web.config.addresses, "enabled": enabled,
                    "version": version, "current": self.source.0
                }))
                .into_response())
            }
            _ => Ok(BAD.into_response()),
        }
    }

    pub(super) fn manage(
        &mut self,
        actor: Actor,
        method: &Method,
        path: &str,
        id: Option<&String>,
        mut input: Value,
    ) -> Result<Response> {
        if path == "/logout" {
            return self.logout(&actor);
        }
        if actor.role != "super"
            && (path != "/recovery" || self.web.policy.password_only(&actor.role))
        {
            return Ok(DENIED.into_response());
        }
        if method == Method::GET {
            return self.read_management(path);
        }
        let Ok(change) = serde_json::from_value::<Change>(input.clone()) else {
            return Ok(BAD.into_response());
        };
        if change.request_id.is_nil() || (path == "/permission-policy") != change.policy.is_some() {
            return Ok(BAD.into_response());
        }
        self.event.request_id = change.request_id;
        let request_id = change.request_id.to_string();
        input.as_object_mut().unwrap().remove("code");
        let digest = format!(
            "{:x}",
            Sha256::digest(format!("{method}:{path}:{id:?}:{input}"))
        );
        if let Some((previous, body)) = self
            .db
            .query_row(
                "SELECT actor,body FROM changes WHERE id=?",
                [&request_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        {
            return Ok(if actor.id == previous && body == digest {
                Json(json!({"applied":true,"replayed":true})).into_response()
            } else {
                CONFLICT.into_response()
            });
        }
        if path != "/admins/invitations" {
            if path != "/recovery" {
                // A fixed set prevents credentials or pasted free text entering the audit log.
                if !matches!(
                    change.reason.as_deref(),
                    Some("access_review" | "staff_change" | "lost_access" | "network_change")
                ) {
                    return Ok(BAD.into_response());
                }
                self.event.reason = change.reason.clone();
            }
            let Some(code) = &change.code else {
                return Ok(BAD.into_response());
            };
            if let Some(error) = self.reauthenticate(&actor.id, code)? {
                return Ok(error);
            }
        }
        let response = match path {
            "/admins/invitations" => self.invite(change)?,
            "/recovery" => Json(json!({"recovery":self.codes(&actor.id)?})).into_response(),
            "/permission-policy" => {
                let Some(policy) = change.policy else {
                    return Ok(BAD.into_response());
                };
                if policy.rules.len() != link_protocol::permissions::Feature::ALL.len() {
                    return Ok(BAD.into_response());
                }
                let mut hub = self
                    .app
                    .hub
                    .lock()
                    .map_err(|_| anyhow::anyhow!("hub unavailable"))?;
                if actor.until_ms <= now_ms() {
                    return Ok(INVALID.into_response());
                }
                if !hub.edit_policy(
                    policy,
                    &actor.name,
                    change.reason.as_deref().context("missing reason")?,
                    change.request_id,
                )? {
                    return Ok(CONFLICT.into_response());
                }
                Json(json!({"applied":true,"permission_policy":true})).into_response()
            }
            "/access-rules" => self.networks(change)?,
            _ => self.edit(
                &actor,
                id.context("missing id")?,
                path.ends_with("/reset"),
                change,
            )?,
        };
        if response.status().is_success() {
            self.db.execute(
                "INSERT INTO changes(id,actor,body) VALUES(?,?,?)",
                params![request_id, actor.id, digest],
            )?;
        }
        Ok(response)
    }

    fn link(&self, id: &str, name: &str) -> Result<Response> {
        let key = pairing::secret();
        let until = now_ms() + 900_000;
        self.db.execute(
            "UPDATE admins SET invite=?,expires=? WHERE id=?",
            params![fingerprint(&key), until, id],
        )?;
        Ok((
            StatusCode::CREATED,
            Json(
                json!({"link":format!("{}/admin/#invite={key}&name={name}",self.web.config.origin),
            "expires_ms":until}),
            ),
        )
            .into_response())
    }

    fn invite(&mut self, change: Change) -> Result<Response> {
        let name = change.name.unwrap_or_default();
        let role = change.role.as_deref().unwrap_or("viewer");
        if !(1..=48).contains(&name.len())
            || !name.as_bytes()[0].is_ascii_alphanumeric()
            || !name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._-".contains(&b))
        {
            return Ok(BAD.into_response());
        }
        if !matches!(role, "viewer" | "admin") {
            return Ok(DENIED.into_response());
        }
        self.event.target = Some(name.clone());
        self.event.action = format!("invite {role}");
        let id = Uuid::new_v4().to_string();
        if self.db.execute(
            "INSERT INTO admins(id,name,role) VALUES(?,?,?) ON CONFLICT(name) DO NOTHING",
            params![id, name, role],
        )? == 0
        {
            return Ok(CONFLICT.into_response());
        }
        self.link(&id, &name)
    }

    fn edit(&mut self, actor: &Actor, id: &str, reset: bool, change: Change) -> Result<Response> {
        let target = self
            .db
            .query_row(
                "SELECT name,version,role,enabled=1 AND invite IS NULL AND designated=0 AND verifier IS NOT NULL
             AND (factor IS NOT NULL OR (? AND role IN ('viewer','admin')))
             FROM admins WHERE id=?",
                params![self.web.policy == Policy::Development, id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((name, version, role, active)) = target else {
            return Ok(CONFLICT.into_response());
        };
        self.event.target = Some(name.clone());
        if actor.id == id {
            return Ok(DENIED.into_response());
        }
        if Some(version) != change.version {
            return Ok(CONFLICT.into_response());
        }
        if role == "super"
            && !self.db.query_row(
                "SELECT EXISTS(SELECT 1 FROM admins WHERE role='super' AND enabled=1
            AND factor IS NOT NULL AND invite IS NULL AND blocked<=? AND id!=?)",
                params![now_ms(), id],
                |r| r.get::<_, bool>(0),
            )?
        {
            return Ok(DENIED.into_response());
        }
        let next = match (reset, change.enabled, change.role.as_deref()) {
            (true, None, None) => role.as_str(),
            (false, Some(false), None) => "viewer",
            (false, None, Some(v @ ("viewer" | "admin" | "super"))) if active => v,
            _ => return Ok(BAD.into_response()),
        };
        self.event.action = if reset {
            "reset".into()
        } else if change.enabled == Some(false) {
            "disable".into()
        } else {
            format!("role {role} → {next}")
        };
        self.db
            .execute("DELETE FROM challenges WHERE admin=?", [id])?;
        // Password reissue preserves the enrolled factor and its replay watermark.
        self.db.execute(
            "UPDATE admins SET version=version+1,session=NULL,until_ms=NULL,role=?,enabled=?,
            invite=NULL,expires=NULL WHERE id=?",
            params![next, change.enabled.unwrap_or(true), id],
        )?;
        if reset {
            self.db.execute(
                "UPDATE admins SET salt=NULL,verifier=NULL,failures=0,blocked=0 WHERE id=?",
                [id],
            )?;
            return self.link(id, &name);
        }
        Ok(Json(json!({"applied":true})).into_response())
    }

    fn networks(&mut self, change: Change) -> Result<Response> {
        let Some(addresses) = change.addresses else {
            return Ok(BAD.into_response());
        };
        if addresses.is_empty()
            || addresses
                .iter()
                .any(|ip| !self.web.config.addresses.contains(ip))
            || addresses.iter().collect::<HashSet<_>>().len() != addresses.len()
            || (self.source.0 != "tunnel"
                && !addresses.iter().any(|ip| ip.to_string() == self.source.0))
        {
            return Ok(DENIED.into_response());
        }
        if self.db.execute(
            "UPDATE meta SET policy_version=policy_version+1 WHERE policy_version=?",
            [change.version],
        )? != 1
        {
            return Ok(CONFLICT.into_response());
        }
        self.db.execute("UPDATE networks SET enabled=0", [])?;
        for address in &addresses {
            ensure!(
                self.db.execute(
                    "UPDATE networks SET enabled=1 WHERE address=?",
                    [address.to_string()]
                )? == 1,
                "network mismatch"
            );
        }
        self.event.target = Some(format!("policy {}", change.version.unwrap() + 1));
        Ok(Json(json!({"applied":true})).into_response())
    }
}
