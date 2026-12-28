use super::*;

const COOKIE: &str = "__Secure-LinkAdmin";

fn cookie(value: &str, seconds: i64) -> Result<axum::http::HeaderValue> {
    Ok(format!(
        "{COOKIE}={value}; Path=/admin/; Max-Age={seconds}; HttpOnly; Secure; SameSite=Strict"
    )
    .parse()?)
}

// The page only holds a session identifier. If another tab changes accounts, its
// new cookie must not authorize an operation prepared by the previous account.
fn handle(digest: &str) -> String {
    format!("web.{}", fingerprint(digest))
}

pub(super) fn credential(
    web: &Web,
    source: &Source,
    headers: &HeaderMap,
    resume: bool,
) -> Option<String> {
    let supplied = unique(headers, "authorization").and_then(|s| s.strip_prefix("LinkAdmin "));
    if !resume {
        let value = supplied?;
        if is_hex_key(value) {
            return Some(web.digest(value));
        }
    }
    if source.0 == "tunnel" {
        return None;
    }
    let mut cookies = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .filter(|(key, _)| *key == COOKIE);
    let (_, value) = cookies.next()?;
    if cookies.next().is_some() || !is_hex_key(value) {
        return None;
    }
    let digest = web.digest(value);
    (resume || supplied == Some(handle(&digest).as_str())).then_some(digest)
}

impl Operation<'_> {
    pub(super) fn issue(
        &self,
        id: &str,
        name: &str,
        role: &str,
        new_factor: bool,
    ) -> Result<Response> {
        let token = pairing::secret();
        let digest = self.web.digest(&token);
        let now = now_ms();
        let seconds = self.web.policy.seconds();
        self.db.execute(
            "UPDATE admins SET failures=0,blocked=0,session=?,until_ms=?,last_login=? WHERE id=?",
            params![digest, now + seconds * 1000, now, id],
        )?;
        self.db
            .execute("DELETE FROM challenges WHERE admin=?", [id])?;
        let mut result = self.session_info(name, role, seconds);
        if new_factor {
            result["recovery"] = self.codes(id)?;
        }
        if self.browser {
            result["session"] = json!(handle(&digest));
            Ok((
                [(header::SET_COOKIE, cookie(&token, seconds)?)],
                Json(result),
            )
                .into_response())
        } else {
            result["session"] = json!(token);
            Ok(Json(result).into_response())
        }
    }

    fn session_info(&self, name: &str, role: &str, seconds: i64) -> Value {
        let mut info = json!({"name":name,"role":role,"expires_in":seconds,
            "mfa":!self.web.policy.password_only(role)});
        if self.web.can_manage_registrations(role) {
            info["can_manage_registrations"] = json!(true);
        }
        if self.web.can_reset_database(self.app, role) {
            info["can_reset_database"] = json!(true);
        }
        info
    }

    pub(super) fn resume(&self, actor: &Actor, digest: &str) -> Response {
        let seconds = (actor.until_ms - now_ms()).max(0) / 1000;
        let mut result = self.session_info(&actor.name, &actor.role, seconds);
        result["session"] = json!(handle(digest));
        Json(result).into_response()
    }

    pub(super) fn logout(&self, actor: &Actor) -> Result<Response> {
        self.db.execute(
            "UPDATE admins SET session=NULL,until_ms=NULL WHERE id=?",
            [&actor.id],
        )?;
        let mut response = StatusCode::NO_CONTENT.into_response();
        if self.browser {
            response
                .headers_mut()
                .insert(header::SET_COOKIE, cookie("", 0)?);
        }
        Ok(response)
    }
}
