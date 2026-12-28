use super::*;
use link_protocol::game_download::{InstallReview, Job, Phase};

// A new controller can read status, but can never take over the original intent.
// No credential, file path, executable or reusable permit is persisted here.
#[derive(Clone, Copy)]
pub(crate) struct Origin<'a> {
    pub device: &'a str,
    // GET is an observation. A second phone polling the job must not replace
    // or invalidate the original install controller.
    pub controller: Option<&'a str>,
    pub session: Uuid,
    pub instance: Uuid,
    pub grant: Option<&'a str>,
}

impl Store {
    pub(super) fn prepare_game_downloads(db: &Connection) -> Result<()> {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS game_downloads (
               device TEXT NOT NULL REFERENCES registrations(device_id) ON DELETE CASCADE,
               job TEXT NOT NULL, request_key TEXT NOT NULL,
               controller TEXT REFERENCES controllers(id) ON DELETE SET NULL,
               session TEXT NOT NULL, instance TEXT NOT NULL,
               seq INTEGER NOT NULL, snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
               denial TEXT, context_lost INTEGER NOT NULL DEFAULT 0, cancel_key TEXT,
               PRIMARY KEY(device,job), UNIQUE(device,request_key)
             );",
        )?;
        for column in ["install_intent", "permission_revoked", "queued"] {
            if !db.column_exists(None, "game_downloads", column)? {
                db.execute(
                    &format!(
                        "ALTER TABLE game_downloads ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"
                    ),
                    [],
                )?;
            }
        }
        if !db.column_exists(None, "game_downloads", "management_grant")? {
            db.execute(
                "ALTER TABLE game_downloads ADD COLUMN management_grant TEXT",
                [],
            )?;
        }
        if !db.column_exists(None, "game_downloads", "cancel_key")? {
            db.execute("ALTER TABLE game_downloads ADD COLUMN cancel_key TEXT", [])?;
        }
        if !db.column_exists(None, "game_downloads", "permit_ms")? {
            db.execute(
                "ALTER TABLE game_downloads ADD COLUMN permit_ms INTEGER",
                [],
            )?;
        }
        Ok(())
    }

    pub(crate) fn verifying_game_setup(&self, device: &str, job: Uuid) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_downloads WHERE device=?1 AND job=?2
               AND json_extract(snapshot,'$.phase')='verifying' AND permit_ms IS NULL
               AND context_lost=0 AND cancel_key IS NULL AND denial IS NULL)",
            params![device, job.to_string()],
            |row| row.get(0),
        )?)
    }

    pub(crate) fn game_install_permitted(&self, device: &str, job: Uuid) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_downloads WHERE device=?1 AND job=?2 AND permit_ms IS NOT NULL)",
            params![device, job.to_string()],
            |row| row.get(0),
        )?)
    }

    // The decision and cancellation compete for a single durable transition.
    // Never reconstruct a grant from a subsequent GET or after a reconnect.
    pub(crate) fn permit_game_install(
        &self,
        device: &str,
        controller: &str,
        target: &link_protocol::game_download::InstallTarget,
        now: i64,
    ) -> Result<bool> {
        Ok(self.0.execute(
            "UPDATE game_downloads SET permit_ms=?8
             WHERE device=?1 AND controller=?2 AND session=?3 AND instance=?4 AND permission_revoked=0
               AND job=?5 AND request_key=?6 AND json_extract(snapshot,'$.release_id')=?7
               AND json_extract(snapshot,'$.phase') IN ('queued','downloading','paused','interrupted','verifying','install_wait')
               AND context_lost=0 AND cancel_key IS NULL AND denial IS NULL AND permit_ms IS NULL",
            params![device, controller, target.session.to_string(), target.instance.to_string(),
                target.job_id.to_string(), target.request_key.to_string(), target.release_id, now],
        )? == 1)
    }

    // A lost PC reply must not erase an Owner's cancellation intent. Only the
    // PC can report "stopped". Keep its snapshot and the original key intact.
    pub(crate) fn record_game_cancel(
        &self,
        device: &str,
        job: Uuid,
        key: Uuid,
        install: bool,
    ) -> Result<bool> {
        ensure!(!key.is_nil() && !job.is_nil());
        let changed = self.0.execute(
            "UPDATE game_downloads SET cancel_key=?3
             WHERE device=?1 AND job=?2 AND cancel_key IS NULL AND request_key<>?3 AND permit_ms IS NULL
               AND (json_extract(snapshot,'$.release_id') IN (?4,?5))=?6
               AND json_extract(snapshot,'$.phase') IN ('queued','downloading','paused','interrupted','verifying','install_wait')",
            params![device, job.to_string(), key.to_string(), link_protocol::game_download::FIXTURE_SETUP, link_protocol::game_download::FIXTURE_UPDATE, install],
        )?;
        Ok(changed == 1 || (install && self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_downloads WHERE device=?1 AND job=?2 AND cancel_key=?3
              AND json_extract(snapshot,'$.release_id') IN (?4,?5))",
            params![device,job.to_string(),key.to_string(),link_protocol::game_download::FIXTURE_SETUP,link_protocol::game_download::FIXTURE_UPDATE], |row| row.get(0))?))
    }

    pub(crate) fn game_replay(&self, device: &str, key: Uuid) -> Result<Option<Uuid>> {
        let id = self
            .0
            .query_row(
                "SELECT job FROM game_downloads WHERE device=?1 AND request_key=?2",
                params![device, key.to_string()],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        Ok(id.map(|id| Uuid::parse_str(&id)).transpose()?)
    }

    // Called after both Owner checks under the hub lock. Only a fresh launcher
    // acceptance can create a row. A restore, GET or key replay never binds a phone.
    pub(crate) fn observe_game_download(
        &mut self,
        origin: Origin<'_>,
        start: Option<Uuid>,
        job: &Job,
        review: Option<&InstallReview>,
    ) -> Result<bool> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let ok = Self::observe_one(&tx, origin, start, job, review)?;
        if ok {
            tx.commit()?;
        }
        Ok(ok)
    }

    // A single WPF admission is one transaction. Never leave a partially registered
    // batch or infer install intent from the release name or a later status read.
    pub(crate) fn admit_queue(
        &mut self,
        origin: Origin<'_>,
        jobs: &[(Uuid, &Job, bool)],
    ) -> Result<bool> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for &(key, job, install) in jobs {
            if !Self::observe_one(&tx, origin, Some(key), job, None)? {
                return Ok(false);
            }
            tx.execute(
                "UPDATE game_downloads SET install_intent=?3, queued=1 WHERE device=?1 AND job=?2",
                params![origin.device, job.job_id.to_string(), install],
            )?;
        }
        tx.commit()?;
        Ok(true)
    }

    pub(crate) fn queue_controller(
        &self,
        device: &str,
        job: Uuid,
        controller: &str,
        grant: Option<&str>,
    ) -> Result<bool> {
        Ok(self.transfer_authorized(device,job,grant)? && self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_downloads WHERE device=? AND job=? AND controller=? AND queued=1)",
            params![device,job.to_string(),controller],|r| r.get(0))?)
    }

    pub(crate) fn queue_job(&self, device: &str, job: Uuid) -> Result<bool> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM game_downloads WHERE device=? AND job=? AND queued=1)",
            params![device, job.to_string()],
            |r| r.get(0),
        )?)
    }

    // Only explicit resume by the original registered controller can rebind
    // an interrupted, pre-permit job. Polls and key replays cannot do this.
    pub(crate) fn resume_install(&self, origin: Origin<'_>, job: &Job) -> Result<Option<Uuid>> {
        let key: Option<String> = self.0.query_row(
            "UPDATE game_downloads SET session=?4, instance=?5, context_lost=0
             WHERE device=?1 AND job=?2 AND controller=?3 AND queued=1 AND install_intent=1
             AND management_grant IS ?6 AND permission_revoked=0 AND cancel_key IS NULL
             AND permit_ms IS NULL AND denial IS NULL AND seq < ?7
             AND json_extract(snapshot,'$.release_id')=?8
             AND json_extract(snapshot,'$.phase') IN ('queued','downloading','paused','interrupted','verifying','install_wait')
             RETURNING request_key",
            params![origin.device,job.job_id.to_string(),origin.controller,origin.session.to_string(),origin.instance.to_string(),origin.grant,job.seq,job.release_id],
            |r| r.get(0)).optional()?;
        Ok(key.map(|key| Uuid::parse_str(&key)).transpose()?)
    }

    fn observe_one(
        tx: &Connection,
        origin: Origin<'_>,
        start: Option<Uuid>,
        job: &Job,
        review: Option<&InstallReview>,
    ) -> Result<bool> {
        let id = job.job_id.to_string();
        let status = serde_json::to_string(job)?;
        let session = origin.session.to_string();
        let instance = origin.instance.to_string();
        if let Some(key) = start {
            let Some(controller) = origin.controller else {
                return Ok(false);
            };
            if !matches!(job.phase, Phase::Downloading | Phase::Queued)
                || job.seq != 1
                || job.received != 0
                || key.is_nil()
            {
                return Ok(false);
            }
            if tx.execute(
                "INSERT OR IGNORE INTO game_downloads
                 (device,job,request_key,controller,session,instance,seq,snapshot,management_grant)
                 VALUES (?1,?2,?3,?4,?5,?6,1,?7,?8)",
                params![
                    origin.device,
                    id,
                    key.to_string(),
                    controller,
                    session,
                    instance,
                    status,
                    origin.grant
                ],
            )? != 1
            {
                return Ok(false);
            }
        } else {
            let previous = tx
                .query_row(
                    "SELECT seq,snapshot,denial,permit_ms FROM game_downloads WHERE device=?1 AND job=?2",
                    params![origin.device, id],
                    |r| {
                        Ok((
                            r.get::<_, u64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, Option<i64>>(3)?,
                        ))
                    },
                )
                .optional()?;
            // Older WPF jobs are readable, never retroactively registered.
            let Some((seq, saved, denial, permit)) = previous else {
                return Ok(job.starts == 0
                    && link_protocol::game_download::release_product(&job.release_id).is_some());
            };
            if job.seq < seq || (job.seq == seq && status != saved) {
                return Ok(false);
            }
            let prior = serde_json::from_str::<Job>(&saved)?;
            if job.release_id != prior.release_id
                || job.total != prior.total
                || job.received < prior.received
                || job.starts < prior.starts
                || (prior.phase == Phase::Checking && job.phase == Phase::Installing)
                || (job.starts > 0 && permit.is_none())
                || (job.seq > seq
                    && matches!(
                        prior.phase,
                        Phase::Stopped | Phase::Completed | Phase::Failed | Phase::RepairRequired
                    ))
            {
                return Ok(false);
            }
            let reason = match review {
                Some(InstallReview::PublisherMissing) => Some("publisher_missing"),
                Some(InstallReview::PackageMismatch) => Some("package_mismatch"),
                Some(InstallReview::InstallerUnsupported) => Some("installer_unsupported"),
                _ => None,
            };
            if reason.is_some() && denial.is_some() && reason != denial.as_deref() {
                return Ok(false);
            }
            // Losing the original session is permanent for this intent. Service
            // unavailability cannot overwrite a previously confirmed denial.
            tx.execute(
                "UPDATE game_downloads SET seq=?3,snapshot=?4,denial=COALESCE(denial,?5),
                    context_lost=context_lost OR controller IS NOT COALESCE(?6,controller) OR session<>?7 OR instance<>?8
                 WHERE device=?1 AND job=?2 AND (seq<>?3 OR (denial IS NULL AND ?5 IS NOT NULL)
                   OR (context_lost=0 AND (controller IS NOT COALESCE(?6,controller) OR session<>?7 OR instance<>?8)))",
                params![
                    origin.device,
                    id,
                    job.seq,
                    status,
                    reason,
                    origin.controller,
                    session,
                    instance
                ],
            )?;
        }
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pairing::digest;
    use link_protocol::game_download::{RELEASE, TOTAL};

    fn registered() -> Result<(Store, String, String)> {
        let mut db = Store::open_shared(Connection::open_in_memory()?)?;
        let phone = digest("phone");
        let pc = digest("pc");
        assert!(db.claim_pc(&pc, "pc", "owner", "***", Phone::test(&phone), true)?);
        let device = db.identify(&pc)?.unwrap().0;
        let controller = db.controllers("owner", Some(&phone), true)?["current_id"]
            .as_str()
            .unwrap()
            .to_owned();
        Ok((db, device, controller))
    }

    fn initial_job() -> Job {
        Job {
            job_id: Uuid::new_v4(),
            release_id: RELEASE.into(),
            phase: Phase::Downloading,
            seq: 1,
            received: 0,
            total: TOTAL,
            reason: None,
            version: None,
            starts: 0,
        }
    }

    #[test]
    fn queue_admission_is_atomic_and_only_the_original_controller_can_resume() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let origin = Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session: Uuid::new_v4(),
            instance: Uuid::new_v4(),
        };
        let mut one = initial_job();
        one.phase = Phase::Queued;
        let two = initial_job();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        assert!(!db.admit_queue(origin, &[(first, &one, true), (first, &two, false)])?);
        assert_eq!(db.game_replay(&device, first)?, None);
        assert!(db.admit_queue(origin, &[(first, &one, true), (second, &two, false)])?);
        assert!(db.install_intent(&device, one.job_id)?);
        assert!(!db.install_intent(&device, two.job_id)?);
        let fresh = Origin {
            session: Uuid::new_v4(),
            instance: Uuid::new_v4(),
            ..origin
        };
        one.seq += 1;
        assert_eq!(
            db.resume_install(
                Origin {
                    controller: Some("other"),
                    ..fresh
                },
                &one
            )?,
            None
        );
        assert_eq!(
            db.resume_install(
                Origin {
                    grant: Some("other"),
                    ..fresh
                },
                &one
            )?,
            None
        );
        assert_eq!(db.resume_install(fresh, &one)?, Some(first));
        assert!(db.observe_game_download(fresh, None, &one, None)?);
        assert_eq!(db.resume_install(fresh, &one)?, None);
        assert!(db.record_game_cancel(&device, one.job_id, Uuid::new_v4(), false)?);
        one.seq += 1;
        assert_eq!(db.resume_install(fresh, &one)?, None);
        assert_eq!(db.game_replay(&device, second)?, Some(two.job_id));
        Ok(())
    }

    #[test]
    fn upgrading_an_existing_pc_preserves_its_job_without_inventing_consent() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let job = initial_job();
        let start = Uuid::new_v4();
        let origin = Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session: Uuid::new_v4(),
            instance: Uuid::new_v4(),
        };
        assert!(db.observe_game_download(origin, Some(start), &job, None)?);
        assert!(db.request_member(&device, "member", "M***", Phone::test(b"phone-b"))?);
        let member = db.access_list("owner")?[0].id.clone();
        db.decide("owner", &member, crate::shared_pc::Decision::Approve)?;
        let request = Uuid::new_v4();
        let command = db
            .accept("owner", &device, request, Action::LauncherOpen, 1)?
            .unwrap()
            .0;
        db.change_management(&device, "owner", "login", "game_control_v1", true)?;
        let approval = db.management_grant(&device, "owner", "login", "game_control_v1")?;
        db.change_management(&device, "owner", "login", "member_management_v1", true)?;
        db.0.execute_batch("DROP TABLE permission_policy; DROP TABLE permission_changes; DROP TABLE member_permissions; DROP TABLE denied_requests;
            ALTER TABLE game_downloads DROP COLUMN permission_revoked; ALTER TABLE game_downloads DROP COLUMN install_intent;")?;
        // Reproduce the previous schema on the test's private in-memory connection.
        db.0.execute_batch("ALTER TABLE game_downloads DROP COLUMN management_grant")?;
        let db = Store::open_shared(db.0)?;
        assert_eq!(
            db.membership_id("member", &device)?.as_deref(),
            Some(member.as_str())
        );
        assert_eq!(
            db.permissions(&member, &db.permission_policy()?)?.allowed,
            db.permission_policy()?.defaults()
        );
        assert_eq!(
            db.management_grant(&device, "owner", "login", "game_control_v1")?,
            approval
        );
        let defaults = db.permission_policy()?.defaults();
        for (feature, method) in crate::shared_pc::management::MEMBER_SCOPES {
            assert_eq!(
                db.management_grant(&device, "owner", "login", method)?
                    .is_some(),
                defaults.contains(&feature)
            );
        }
        db.change_management(&device, "owner", "login", "member_management_v1", false)?;
        let db = Store::open_shared(db.0)?;
        for (_, method) in crate::shared_pc::management::MEMBER_SCOPES {
            assert!(db
                .management_grant(&device, "owner", "login", method)?
                .is_none());
        }
        assert_eq!(db.prior_request("owner", request)?.unwrap().id, command.id);
        assert_eq!(db.identify(&digest("pc"))?.unwrap().0, device);
        assert!(db.owns("owner", &device)?);
        assert_eq!(db.game_replay(&device, start)?, Some(job.job_id));
        assert!(db.transfer_authorized(&device, job.job_id, None)?);
        assert!(!db.transfer_authorized(&device, job.job_id, Some("new"))?);
        assert!(db.last_launcher(&device)?.is_none());
        Ok(())
    }

    #[test]
    fn product_staging_keeps_total_and_cancellation_separate_from_install() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let origin = || Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session: Uuid::from_u128(10),
            instance: Uuid::from_u128(11),
        };
        let mut job = initial_job();
        job.release_id = "refine_plus-release-setup-2.5.1".into();
        job.total = 10_000_000_000;
        assert!(db.observe_game_download(origin(), Some(Uuid::new_v4()), &job, None)?);
        job.seq += 1;
        job.total += 1;
        assert!(!db.observe_game_download(origin(), None, &job, None)?);
        job.total -= 1;
        job.received = 5_000_000_000;
        assert!(db.observe_game_download(origin(), None, &job, None)?);
        job.seq += 1;
        job.phase = Phase::Paused;
        job.received -= 1;
        assert!(!db.observe_game_download(origin(), None, &job, None)?);
        job.received += 1;
        assert!(db.observe_game_download(origin(), None, &job, None)?);
        let key = Uuid::new_v4();
        assert!(!db.record_game_cancel(&device, job.job_id, key, true)?);
        assert!(db.record_game_cancel(&device, job.job_id, key, false)?);
        assert!(!db.record_game_cancel(&device, job.job_id, key, true)?);
        Ok(())
    }

    #[test]
    fn cancel_intent_survives_reply_loss_and_does_not_claim_the_pc_stopped() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let session = Uuid::new_v4();
        let instance = Uuid::new_v4();
        let origin = || Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session,
            instance,
        };
        let mut job = initial_job();
        let start = Uuid::new_v4();
        assert!(db.observe_game_download(origin(), Some(start), &job, None)?);
        job.phase = Phase::Verifying;
        job.received = TOTAL;
        job.seq += 1;
        assert!(db.observe_game_download(origin(), None, &job, None)?);

        // Upgrade a pre-cancellation database with an active, registered job.
        db.0.execute("ALTER TABLE game_downloads DROP COLUMN cancel_key", [])?;
        let mut db = Store::open_shared(db.0)?;
        let cancel = Uuid::new_v4();
        let saved = |db: &Store| {
            db.0.query_row(
                "SELECT cancel_key,snapshot FROM game_downloads WHERE device=?1 AND job=?2",
                params![device, job.job_id.to_string()],
                |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
            )
        };
        db.record_game_cancel("another", job.job_id, cancel, false)?;
        db.record_game_cancel(&device, Uuid::new_v4(), cancel, false)?;
        db.record_game_cancel(&device, job.job_id, start, false)?;
        assert_eq!(saved(&db)?.0, None);
        db.record_game_cancel(&device, job.job_id, cancel, false)?;
        db.record_game_cancel(&device, job.job_id, Uuid::new_v4(), false)?;
        // No cancellation response. A subsequent GET still sees the old status.
        assert!(db.observe_game_download(origin(), None, &job, None)?);
        let db = Store::open_shared(db.0)?;
        assert_eq!(db.game_replay(&device, start)?, Some(job.job_id));
        assert_eq!(
            saved(&db)?,
            (Some(cancel.to_string()), serde_json::to_string(&job)?)
        );
        Ok(())
    }

    #[test]
    fn changing_controller_session_or_window_permanently_loses_the_origin() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let original = || Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session: Uuid::from_u128(1),
            instance: Uuid::from_u128(2),
        };
        for changed in [
            Origin {
                controller: Some("replacement"),
                ..original()
            },
            Origin {
                session: Uuid::new_v4(),
                ..original()
            },
            Origin {
                instance: Uuid::new_v4(),
                ..original()
            },
        ] {
            let mut job = initial_job();
            assert!(db.observe_game_download(original(), Some(Uuid::new_v4()), &job, None)?);
            assert!(db.observe_game_download(changed, None, &job, None)?);
            job.phase = Phase::Downloaded;
            job.received = TOTAL;
            job.seq += 1;
            job.reason = Some("hash_unverified".into());
            assert!(db.observe_game_download(
                original(),
                None,
                &job,
                Some(&InstallReview::InstallerUnsupported)
            )?);
            db.record_game_cancel(&device, job.job_id, Uuid::new_v4(), false)?;
            assert!(db.0.query_row(
                "SELECT context_lost AND controller=?2 AND denial='installer_unsupported'
                   AND cancel_key IS NULL FROM game_downloads WHERE job=?1",
                params![job.job_id.to_string(), controller],
                |r| r.get::<_, bool>(0),
            )?);
        }
        db.0.execute("DELETE FROM controllers WHERE id=?1", [&controller])?;
        assert_eq!(
            db.0.query_row(
                "SELECT count(*) FROM game_downloads WHERE controller IS NULL",
                [],
                |r| r.get::<_, u64>(0)
            )?,
            3
        );
        Ok(())
    }

    #[test]
    fn install_permit_survives_restart_and_excludes_cancel() -> Result<()> {
        use link_protocol::game_download::{InstallTarget, FIXTURE_TOTAL, FIXTURE_UPDATE};
        let (mut db, device, controller) = registered()?;
        for cancel in [true, false] {
            let mut job = initial_job();
            job.release_id = FIXTURE_UPDATE.into();
            job.total = FIXTURE_TOTAL;
            let target = InstallTarget {
                job_id: job.job_id,
                request_key: Uuid::new_v4(),
                session: Uuid::new_v4(),
                instance: Uuid::new_v4(),
                release_id: job.release_id.clone(),
            };
            let origin = Origin {
                grant: None,
                device: &device,
                controller: Some(&controller),
                session: target.session,
                instance: target.instance,
            };
            assert!(!db.observe_game_download(Origin { ..origin }, None, &job, None)?);
            assert!(db.observe_game_download(
                Origin { ..origin },
                Some(target.request_key),
                &job,
                None
            )?);
            assert!(db.observe_game_download(
                Origin {
                    controller: None,
                    ..origin
                },
                None,
                &job,
                None
            )?);
            for index in 0..5 {
                let mut changed = target.clone();
                match index {
                    0 => changed.session = Uuid::new_v4(),
                    1 => changed.instance = Uuid::new_v4(),
                    2 => changed.request_key = Uuid::new_v4(),
                    3 => changed.job_id = Uuid::new_v4(),
                    _ => changed.release_id = link_protocol::game_download::FIXTURE_SETUP.into(),
                }
                assert!(!db.permit_game_install(&device, &controller, &changed, 1)?);
            }
            assert!(!db.permit_game_install(&device, "other", &target, 1)?);
            assert!(!db.record_game_cancel(&device, job.job_id, Uuid::new_v4(), false)?);
            let key = Uuid::new_v4();
            if cancel {
                assert!(db.record_game_cancel(&device, job.job_id, key, true)?);
            }
            assert_eq!(
                db.permit_game_install(&device, &controller, &target, 2)?,
                !cancel
            );
            db = Store::open_shared(db.0)?;
            assert_eq!(db.game_install_permitted(&device, job.job_id)?, !cancel);
            assert!(!db.permit_game_install(&device, &controller, &target, 3)?);
            assert_eq!(
                db.record_game_cancel(&device, job.job_id, key, true)?,
                cancel
            );
        }
        Ok(())
    }

    #[test]
    fn review_keeps_first_request_and_never_reopens_a_canceled_job() -> Result<()> {
        let (mut db, device, controller) = registered()?;
        let session = Uuid::new_v4();
        let origin = |instance| Origin {
            grant: None,
            device: &device,
            controller: Some(&controller),
            session,
            instance,
        };
        let window = Uuid::new_v4();
        let mut job = initial_job();
        let key = Uuid::new_v4();
        assert!(db.observe_game_download(origin(window), None, &job, None)?);
        assert_eq!(db.game_replay(&device, key)?, None);
        assert!(db.observe_game_download(origin(window), Some(key), &job, None)?);
        assert_eq!(db.game_replay(&device, key)?, Some(job.job_id));
        assert!(!db.observe_game_download(origin(window), Some(Uuid::new_v4()), &job, None)?);
        job.received = 1;
        assert!(!db.observe_game_download(origin(window), None, &job, None)?);
        job.seq = 2;
        job.phase = Phase::Stopped;
        job.reason = Some("canceled".into());
        assert!(db.observe_game_download(origin(window), None, &job, None)?);
        assert!(db.observe_game_download(origin(Uuid::new_v4()), None, &job, None)?);
        assert!(db.observe_game_download(origin(window), None, &job, None)?);
        assert!(db
            .0
            .query_row("SELECT context_lost FROM game_downloads", [], |r| r
                .get::<_, bool>(0))?);
        job.seq = 1;
        assert!(!db.observe_game_download(origin(window), None, &job, None)?);
        job.seq = 3;
        job.phase = Phase::Downloading;
        job.reason = None;
        assert!(!db.observe_game_download(origin(window), None, &job, None)?);
        db.0.execute("DELETE FROM registrations WHERE device_id=?1", [&device])?;
        assert_eq!(db.game_replay(&device, key)?, None);
        Ok(())
    }
}
