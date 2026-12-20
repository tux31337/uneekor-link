use super::*;
use totp_rs::{Builder, Secret, Totp};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    name: String,
    password: String,
    invitation: Option<String>,
}

pub(super) struct Proof {
    id: String,
    version: i64,
    valid: bool,
    invitation: Option<String>,
    salt: [u8; 16],
    verifier: [u8; 32],
}

pub(super) fn derive(
    db: &Connection,
    input: Option<&Value>,
    enroll: bool,
    minimum: usize,
) -> Result<Option<Proof>> {
    let Ok(input) = serde_json::from_value::<Login>(input.cloned().unwrap_or_default()) else {
        return Ok(None);
    };
    if input.invitation.is_some() != enroll {
        return Ok(None);
    }
    let row = db
        .query_row(
            "SELECT id,version,salt,verifier FROM admins WHERE name=?",
            [&input.name],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<Vec<u8>>>(2)?,
                    r.get::<_, Option<Vec<u8>>>(3)?,
                ))
            },
        )
        .optional()?;
    let (id, version, old_salt, old_verifier) = row.unwrap_or_default();
    let salt = rand::random::<[u8; 16]>();
    let mut verifier = [0; 32];
    let password = input.password.as_bytes();
    let valid = if let (Some(s), Some(v), false) = (old_salt, old_verifier, enroll) {
        pbkdf2::verify(login::ALGORITHM, login::ROUNDS, &s, password, &v).is_ok()
    } else {
        pbkdf2::derive(
            login::ALGORITHM,
            login::ROUNDS,
            &salt,
            password,
            &mut verifier,
        );
        enroll
    } && (minimum..=128).contains(&input.password.chars().count())
        && !input.password.trim().is_empty()
        && input
            .invitation
            .as_ref()
            .is_none_or(|v| is_hex_key(v) && !input.password.eq_ignore_ascii_case(v));
    Ok(Some(Proof {
        id,
        version,
        valid,
        invitation: input.invitation.as_deref().map(fingerprint),
        salt,
        verifier,
    }))
}

fn totp(secret: &[u8], name: &str) -> Result<Totp> {
    Builder::new()
        .with_secret(Secret::from(secret))
        .with_account_name(name)
        .with_issuer(Some("Uneekor Link"))
        .with_skew(1)
        .build()
        .map_err(|_| anyhow::anyhow!("invalid factor"))
}

impl Web {
    fn seal(&self, id: &str, secret: &[u8]) -> Result<Vec<u8>> {
        let nonce = rand::random::<[u8; 12]>();
        let mut ciphertext = secret.to_vec();
        self.key
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(id.as_bytes()),
                &mut ciphertext,
            )
            .map_err(|_| anyhow::anyhow!("encrypt"))?;
        ciphertext.extend(nonce);
        Ok(ciphertext)
    }

    fn check(&self, id: &str, mut factor: Vec<u8>, code: &str, last: i64) -> Result<Option<i64>> {
        ensure!(factor.len() == 48, "invalid encrypted factor");
        let (ciphertext, nonce) = factor.split_at_mut(36);
        let plain = self
            .key
            .open_in_place(
                aead::Nonce::try_assume_unique_for_key(nonce).unwrap(),
                aead::Aad::from(id.as_bytes()),
                ciphertext,
            )
            .map_err(|_| anyhow::anyhow!("decrypt"))?;
        if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
            return Ok(None);
        }
        Ok(totp(plain, "Link")?
            .check(code, now_ms() as u64 / 1000)
            .map(|step| step as i64)
            .filter(|step| *step > last))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    challenge: String,
    code: String,
}

impl Operation<'_> {
    fn failed(&self, id: &str) -> Result<Response> {
        let until: i64 = self.db.query_row(
            "UPDATE admins SET
            blocked=CASE WHEN failures>=4 THEN ? ELSE 0 END, failures=(failures+1)%5
            WHERE id=? RETURNING blocked",
            params![now_ms() + 300_000, id],
            |r| r.get(0),
        )?;
        if until > 0 {
            self.db
                .execute("DELETE FROM challenges WHERE admin=?", [id])?;
            return Ok(LIMITED.into_response());
        }
        Ok(INVALID.into_response())
    }

    pub(super) fn begin(&mut self, proof: Option<Proof>) -> Result<Response> {
        let Some(p) = proof else {
            return Ok(BAD.into_response());
        };
        let row = self
            .db
            .query_row(
                "SELECT name,invite,expires,blocked,factor IS NULL,designated,role FROM admins
            WHERE id=? AND version=? AND enabled=1",
                params![p.id, p.version],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, Option<i64>>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, bool>(4)?,
                        r.get::<_, bool>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                },
            )
            .optional()?;
        let Some((name, invite, expires, blocked, new_factor, designated, role)) = row else {
            return Ok(INVALID.into_response());
        };
        let now = now_ms();
        if designated && self.source.0 != "tunnel"
            || p.invitation != invite
            || expires.is_some_and(|e| e <= now)
        {
            return Ok(INVALID.into_response());
        }
        self.event.actor = Some(name.clone());
        if blocked > now {
            return Ok(if p.valid { LIMITED } else { INVALID }.into_response());
        }
        if !p.valid {
            // Password-only requests cannot distinguish missing, locked and unknown accounts.
            self.failed(&p.id)?;
            return Ok(INVALID.into_response());
        }
        // A designated first super is still stored as a viewer until OTP enrollment.
        if !designated && self.web.policy.password_only(&role) {
            if invite.is_some() {
                self.db.execute(
                    "UPDATE admins SET salt=?,verifier=?,invite=NULL,expires=NULL,version=version+1 WHERE id=?",
                    params![p.salt,p.verifier,p.id],
                )?;
            }
            return self.issue(&p.id, &name, &role, false);
        }
        let kind = if invite.is_some() {
            "invite"
        } else if new_factor {
            "setup"
        } else {
            "login"
        };
        let (salt, hash) = if invite.is_some() {
            (Some(p.salt.as_slice()), Some(p.verifier.as_slice()))
        } else {
            (None, None)
        };
        self.challenge(&p.id, &name, kind, new_factor, salt, hash)
    }

    fn challenge(
        &self,
        id: &str,
        name: &str,
        kind: &str,
        new_factor: bool,
        salt: Option<&[u8]>,
        verifier: Option<&[u8]>,
    ) -> Result<Response> {
        let key = pairing::secret();
        let mut result = json!({"challenge":key,"enroll":kind!="login"});
        let mut factor = None;
        if new_factor {
            let secret = rand::random::<[u8; 20]>();
            let url = totp(&secret, name)?
                .to_url()
                .map_err(|_| anyhow::anyhow!("invalid otp url"))?;
            let qr = qrcode::QrCode::new(url.as_bytes())?;
            result["qr"] = json!(qr
                .into_colors()
                .into_iter()
                .map(|c| if c == qrcode::Color::Dark { '1' } else { '0' })
                .collect::<String>());
            result["secret"] = json!(data_encoding::BASE32_NOPAD.encode(&secret));
            factor = Some(self.web.seal(id, &secret)?);
        }
        self.db.execute(
            "DELETE FROM challenges WHERE admin=? OR expires<=?",
            params![id, now_ms()],
        )?;
        self.db.execute("INSERT INTO challenges(id,admin,source,kind,expires,factor,salt,verifier) VALUES(?,?,?,?,?,?,?,?)",
            params![self.web.digest(&key),id,self.source.0,kind,now_ms()+300_000,factor,salt,verifier])?;
        Ok(Json(result).into_response())
    }

    pub(super) fn finish(&mut self, input: Value, enroll: bool) -> Result<Response> {
        let Ok(Confirm { challenge, code }) = serde_json::from_value(input) else {
            return Ok(BAD.into_response());
        };
        let row = self
            .db
            .query_row(
                "SELECT a.id,a.name,c.kind,c.factor IS NOT NULL,coalesce(c.factor,a.factor),
            a.last_step,a.role,a.designated FROM challenges c JOIN admins a ON a.id=c.admin
            WHERE c.id=?1 AND c.source=?2 AND c.expires>?3 AND a.enabled=1 AND a.blocked<=?3
            AND ((c.kind='invite' AND a.invite IS NOT NULL AND a.expires>?3)
            OR (c.kind!='invite' AND a.invite IS NULL))",
                params![self.web.digest(&challenge), self.source.0, now_ms()],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, bool>(3)?,
                        r.get::<_, Vec<u8>>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, bool>(7)?,
                    ))
                },
            )
            .optional()?;
        let Some((id, name, kind, new_factor, factor, last, mut role, first)) = row else {
            return Ok(INVALID.into_response());
        };
        if enroll == (kind == "login") || first && self.source.0 != "tunnel" {
            return Ok(INVALID.into_response());
        }
        self.event.actor = Some(name.clone());
        if kind == "login"
            && code.len() == 32
            && self.db.execute(
                "DELETE FROM recovery WHERE admin=? AND digest=?",
                params![id, fingerprint(&code)],
            )? == 1
        {
            self.event.action = "recover".into();
            self.db.execute(
                "UPDATE admins SET session=NULL,until_ms=NULL WHERE id=?",
                [&id],
            )?;
            return self.challenge(&id, &name, "recover", true, None, None);
        }
        let Some(step) = self.web.check(
            &id,
            factor.clone(),
            &code,
            if new_factor { -1 } else { last },
        )?
        else {
            return self.failed(&id);
        };
        if first {
            role = "super".into();
            self.event.action = "bootstrap".into();
        }
        self.db.execute("UPDATE admins SET
            salt=coalesce((SELECT salt FROM challenges WHERE admin=?1),salt),
            verifier=coalesce((SELECT verifier FROM challenges WHERE admin=?1),verifier),
            invite=NULL,expires=NULL,factor=?2,last_step=?3,role=?4,designated=0,version=version+?5 WHERE id=?1",
            params![id,factor,step,role,enroll])?;
        self.issue(&id, &name, &role, new_factor)
    }

    pub(super) fn codes(&self, id: &str) -> Result<Value> {
        self.db
            .execute("DELETE FROM recovery WHERE admin=?", [id])?;
        let mut codes = Vec::new();
        for _ in 0..6 {
            let code = data_encoding::HEXLOWER.encode(&rand::random::<[u8; 16]>());
            self.db.execute(
                "INSERT INTO recovery(admin,digest) VALUES(?,?)",
                params![id, fingerprint(&code)],
            )?;
            codes.push(code);
        }
        Ok(json!(codes))
    }

    pub(super) fn reauthenticate(&self, id: &str, code: &str) -> Result<Option<Response>> {
        let (factor, last, blocked) = self.db.query_row(
            "SELECT factor,last_step,blocked FROM admins WHERE id=?",
            [id],
            |r| {
                Ok((
                    r.get::<_, Vec<u8>>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            },
        )?;
        if blocked > now_ms() {
            return Ok(Some(LIMITED.into_response()));
        }
        let Some(step) = self.web.check(id, factor, code, last)? else {
            return self.failed(id).map(Some);
        };
        self.db.execute(
            "UPDATE admins SET last_step=?,failures=0,blocked=0 WHERE id=?",
            params![step, id],
        )?;
        Ok(None)
    }
}
