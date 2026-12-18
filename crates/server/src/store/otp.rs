use super::*;
use crate::{pairing, ApiError, ApiResult, StatusCode};
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

#[cfg(test)]
mod tests;

pub const TTL: i64 = 300;
pub const RESEND: i64 = 60;
const LOCK_MS: i64 = 900_000;
const RECEIPT_MS: i64 = 86_400_000;

pub(super) fn prepare(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS controller_challenges (
            id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL REFERENCES controller_accounts(owner),
            client_hash BLOB NOT NULL, operation TEXT NOT NULL CHECK(json_valid(operation)),
            expires_ms INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0,
            code_mac BLOB, token_hash BLOB, confirmed_ms INTEGER, new_id TEXT,
            notification TEXT, notify_after_ms INTEGER
         );
         CREATE UNIQUE INDEX IF NOT EXISTS active_challenge ON controller_challenges(owner)
            WHERE confirmed_ms IS NULL;
         CREATE INDEX IF NOT EXISTS controller_notifications ON controller_challenges(notify_after_ms)
            WHERE notify_after_ms IS NOT NULL;"
    )?;
    Ok(())
}

impl From<rusqlite::Error> for ApiError {
    fn from(_: rusqlite::Error) -> Self {
        Self::internal()
    }
}

pub struct Actor {
    pub account: String,
    pub client: [u8; 32],
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "purpose", rename_all = "snake_case", deny_unknown_fields)]
pub enum Operation {
    Register { name: String },
    Replace { target_id: Uuid, name: String },
    Unlink { target_id: Uuid },
}

impl Operation {
    fn target(&self) -> Option<String> {
        match self {
            Self::Register { .. } => None,
            Self::Replace { target_id, .. } | Self::Unlink { target_id } => {
                Some(target_id.to_string())
            }
        }
    }

    fn name(&self) -> Option<&str> {
        match self {
            Self::Register { name } | Self::Replace { name, .. } => Some(name),
            Self::Unlink { .. } => None,
        }
    }

    fn check(&self, db: &Connection, actor: &Actor) -> ApiResult<()> {
        let owner = &actor.account;
        let target = self.target();
        if let Some(id) = &target {
            if !db
                .prepare("SELECT 1 FROM controllers WHERE owner=?1 AND id=?2")?
                .exists(params![owner, id])?
            {
                return Err(ApiError::not_found());
            }
        }
        if let Some(name) = self.name() {
            pairing::validate_name(name)?;
            if db
                .prepare(
                    "SELECT 1 FROM controllers WHERE owner=?1 AND client_hash=?2 AND id IS NOT ?3",
                )?
                .exists(params![owner, actor.client, target])?
            {
                return Err(ApiError::new(StatusCode::CONFLICT, "controller_exists"));
            }
            let count: usize = db.query_row(
                "SELECT count(*) FROM controllers WHERE owner=?1",
                [owner],
                |r| r.get(0),
            )?;
            if target.is_none() && count >= super::controllers::LIMIT {
                return Err(ApiError::new(StatusCode::CONFLICT, "controller_limit"));
            }
        }
        Ok(())
    }
}

pub struct Verifier<'a> {
    pub key: &'a hmac::Key,
    pub recipient: &'a [u8; 32],
}

impl Verifier<'_> {
    // The six digits alone are cheap to enumerate from an offline database.
    fn input(&self, id: Uuid, code: &str) -> Vec<u8> {
        [id.as_bytes().as_slice(), self.recipient, code.as_bytes()].concat()
    }
}

pub struct Issued {
    pub id: Uuid,
    pub code: String,
    pub token: Option<String>,
}

fn limited(code: &'static str, wait_ms: i64) -> ApiError {
    ApiError::new(StatusCode::TOO_MANY_REQUESTS, code)
        .retry_after(Duration::from_millis(wait_ms as u64))
}

fn check_window(db: &Connection, account: &str, now: i64, sending: bool) -> ApiResult<()> {
    let (blocked, resend): (i64, i64) = db
        .query_row(
            "SELECT blocked_until_ms,resend_at_ms FROM controller_accounts WHERE owner=?1",
            [account],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| {
            if sending {
                ApiError::new(StatusCode::CONFLICT, "first_controller_required")
            } else {
                ApiError::not_found()
            }
        })?;
    if now < blocked {
        return Err(limited("otp_locked", blocked - now));
    }
    if sending && now < resend {
        return Err(limited("otp_resend_wait", resend - now));
    }
    Ok(())
}

fn wrong_code(
    tx: rusqlite::Transaction<'_>,
    owner: &str,
    id: Uuid,
    now: i64,
) -> ApiResult<ApiError> {
    let failures: u32 = tx.query_row(
        "UPDATE controller_accounts SET failures=failures+1 WHERE owner=?1 RETURNING failures",
        [owner],
        |r| r.get(0),
    )?;
    let error = if failures >= 5 {
        tx.execute(
            "UPDATE controller_accounts SET blocked_until_ms=?2,failures=0 WHERE owner=?1",
            params![owner, now + LOCK_MS],
        )?;
        tx.execute(
            "DELETE FROM controller_challenges WHERE id=?1",
            [id.to_string()],
        )?;
        limited("otp_locked", LOCK_MS)
    } else {
        ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_code")
    };
    // Failure counting must survive a restart even though the HTTP response is an error.
    tx.commit()?;
    Ok(error)
}

impl Store {
    pub fn issue_challenge(
        &mut self,
        actor: &Actor,
        op: &Operation,
        verifier: Verifier<'_>,
        now: i64,
    ) -> ApiResult<Issued> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        check_window(&tx, &actor.account, now, true)?;
        op.check(&tx, actor)?;
        let id = Uuid::new_v4();
        let token = op.name().map(|_| pairing::secret());
        let previous = tx.query_row(
            "DELETE FROM controller_challenges WHERE owner=?1 AND confirmed_ms IS NULL RETURNING id,code_mac",
            [&actor.account], |r| Ok((r.get::<_,String>(0)?, r.get::<_,Vec<u8>>(1)?))
        ).optional()?;
        let code = loop {
            let candidate = format!("{:06}", rand::random_range(0..1_000_000));
            if let Some((prev, mac)) = &previous {
                let prev = Uuid::parse_str(prev).map_err(|_| ApiError::internal())?;
                if hmac::verify(verifier.key, &verifier.input(prev, &candidate), mac).is_ok() {
                    continue;
                }
            }
            break candidate;
        };
        let mac = hmac::sign(verifier.key, &verifier.input(id, &code));
        tx.execute(
            "INSERT INTO controller_challenges(id,owner,client_hash,operation,expires_ms,code_mac,token_hash)
             VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![id.to_string(),actor.account,actor.client,json!(op).to_string(), now + TTL*1000,
                    mac.as_ref(),token.as_deref().map(pairing::digest)],
        )?;
        tx.execute(
            "UPDATE controller_accounts SET resend_at_ms=?2 WHERE owner=?1",
            params![actor.account, now + RESEND * 1000],
        )?;
        tx.commit()?;
        Ok(Issued { id, code, token })
    }

    pub fn finish_delivery(&self, id: Uuid, sent: bool, now: i64) -> ApiResult<()> {
        // No approval is possible while the external provider is still processing the message.
        let sql = if sent {
            "UPDATE controller_challenges SET sent=1 WHERE id=?1 AND sent=0 AND expires_ms>?2"
        } else {
            "DELETE FROM controller_challenges WHERE id=?1 AND sent=0 AND expires_ms>?2"
        };
        if self.0.execute(sql, params![id.to_string(), now])? != 1 {
            return Err(ApiError::not_found());
        }
        Ok(())
    }

    pub fn cancel_challenge(&self, actor: &Actor, id: Uuid) -> ApiResult<()> {
        if self.0.execute(
            "DELETE FROM controller_challenges WHERE id=?1 AND owner=?2 AND client_hash=?3 AND confirmed_ms IS NULL",
            params![id.to_string(),actor.account,actor.client],
        )? != 1 {
            return Err(ApiError::not_found());
        }
        Ok(())
    }

    pub fn challenge_status(&self, actor: &Actor, id: Uuid, now: i64) -> ApiResult<Value> {
        self.0.query_row(
            "SELECT confirmed_ms,new_id FROM controller_challenges
             WHERE id=?1 AND owner=?2 AND client_hash=?3 AND sent=1
             AND ((confirmed_ms IS NULL AND expires_ms>?4) OR confirmed_ms>?5)",
            params![id.to_string(),actor.account,actor.client,now,now-RECEIPT_MS], |r| {
                let confirmed: Option<i64> = r.get(0)?;
                Ok(json!({"confirmed":confirmed.is_some(), "controller_id":r.get::<_,Option<String>>(1)?}))
            }
        ).optional()?.ok_or_else(ApiError::not_found)
    }

    pub fn confirm_challenge(
        &mut self,
        actor: &Actor,
        id: Uuid,
        verifier: Verifier<'_>,
        code: &str,
        token: Option<&str>,
        now: i64,
    ) -> ApiResult<Option<Vec<u8>>> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let owner = &actor.account;
        check_window(&tx, owner, now, false)?;
        let (operation, mac, hash) = tx.query_row(
            "SELECT operation,code_mac,token_hash FROM controller_challenges
             WHERE id=?1 AND owner=?2 AND client_hash=?3 AND sent=1 AND confirmed_ms IS NULL AND expires_ms>?4",
            params![id.to_string(),owner,actor.client,now], |r| {
                Ok((r.get::<_,String>(0)?, r.get::<_,Vec<u8>>(1)?, r.get::<_,Option<Vec<u8>>>(2)?))
            },
        ).optional()?.ok_or_else(ApiError::not_found)?;
        if token.map(pairing::digest).as_ref().map(|h| h.as_slice()) != hash.as_deref() {
            return Err(ApiError::not_found());
        }
        if code.len() != 6
            || !code.bytes().all(|b| b.is_ascii_digit())
            || hmac::verify(verifier.key, &verifier.input(id, code), &mac).is_err()
        {
            return Err(wrong_code(tx, owner, id, now)?);
        }
        let op: Operation = serde_json::from_str(&operation).map_err(|_| ApiError::internal())?;
        op.check(&tx, actor)?;
        let removed = if let Some(target) = op.target() {
            Some(tx.query_row(
                "DELETE FROM controllers WHERE owner=?1 AND id=?2 RETURNING token_hash",
                params![owner, target],
                |r| r.get::<_, Vec<u8>>(0),
            )?)
        } else {
            None
        };
        let mut new_id = None;
        let mut notification = None;
        if let Some(name) = op.name() {
            let recipients = tx
                .prepare("SELECT id FROM controllers WHERE owner=?1 ORDER BY id")?
                .query_map([owner], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let controller = Uuid::new_v4().to_string();
            tx.execute(
                "INSERT INTO controllers(id,owner,client_hash,token_hash,name,last_used_ms)
                 VALUES(?1,?2,?3,?4,?5,?6)",
                params![controller, owner, actor.client, hash, name, now],
            )?;
            notification = Some(
                json!({
                    "type":"registered","challenge_id":id,"operation":op,
                    "account_uid":owner.strip_prefix("account:").unwrap_or(owner),
                    "controller_id":controller, "registered_at_ms":now,
                    "existing_controller_ids":recipients,"screen":"controllers"
                })
                .to_string(),
            );
            new_id = Some(controller);
        }
        tx.execute(
            "UPDATE controller_accounts SET failures=0 WHERE owner=?1",
            [owner],
        )?;
        // The receipt doubles as an outbox. Retries reuse its ID at the provider.
        tx.execute(
            "UPDATE controller_challenges SET confirmed_ms=?2,new_id=?3,notification=?4,
             notify_after_ms=?5,code_mac=NULL,token_hash=NULL WHERE id=?1",
            params![
                id.to_string(),
                now,
                new_id,
                notification,
                new_id.as_ref().map(|_| now)
            ],
        )?;
        tx.commit()?;
        Ok(removed)
    }

    pub fn next_notification(&self, now: i64) -> ApiResult<Option<(String, Value)>> {
        let row = self.0.query_row(
            "UPDATE controller_challenges SET notify_after_ms=?2 WHERE id=(
                SELECT id FROM controller_challenges WHERE notify_after_ms<=?1 ORDER BY notify_after_ms LIMIT 1
             ) RETURNING id,notification",
            params![now,now+30_000], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)),
        ).optional()?;
        row.map(|(id, message)| {
            Ok((
                id,
                serde_json::from_str(&message).map_err(|_| ApiError::internal())?,
            ))
        })
        .transpose()
    }

    pub fn notification_sent(&self, id: &str) -> ApiResult<()> {
        self.0.execute(
            "UPDATE controller_challenges SET notify_after_ms=NULL,notification=NULL WHERE id=?1",
            [id],
        )?;
        Ok(())
    }

    pub fn clean_challenges(&self, now: i64) -> Result<()> {
        self.0.execute(
            "DELETE FROM controller_challenges WHERE notify_after_ms IS NULL AND
             ((confirmed_ms IS NULL AND expires_ms<=?1) OR confirmed_ms<=?2)",
            params![now, now - RECEIPT_MS],
        )?;
        Ok(())
    }
}
