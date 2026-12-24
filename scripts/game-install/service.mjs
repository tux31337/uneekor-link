// Local records only. No executable, service registration, IPC or privileged operation.
import { DatabaseSync } from 'node:sqlite';
import { checkGrant, checkPackage, outcome } from './package.mjs';

export class Service {
    constructor(path, pc, publisherKey, grantKey) {
        this.pc = pc;
        this.publisherKey = publisherKey;
        this.grantKey = grantKey;
        this.db = new DatabaseSync(path);
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS assignments(
                job_id TEXT PRIMARY KEY, registration TEXT, release_id TEXT, digest TEXT, user TEXT, session TEXT
            );
            CREATE TABLE IF NOT EXISTS journal(
                job_id TEXT PRIMARY KEY REFERENCES assignments, phase TEXT, reason TEXT, version TEXT,
                acknowledged INTEGER DEFAULT 0
            );
            -- Independent of the journal. A duplicate invocation MUST increase the count.
            CREATE TABLE IF NOT EXISTS calls(job_id TEXT, exit_code INTEGER);
        `);
    }

    bind({ job_id, registration, release_id, digest }) {
        this.db.prepare('INSERT OR IGNORE INTO assignments VALUES(?,?,?,?,?,?)')
            .run(job_id, registration, release_id, digest, this.pc.user, this.pc.session);
    }

    blocked() {
        const pc = this.pc;
        if (pc.enabled !== true) return 'disabled';
        if (!pc.user || pc.user !== pc.allowedUser || !pc.session) return 'wrong_user';
        if (pc.login !== pc.owner || pc.licensed !== true) return 'not_licensed';
        if (pc.unlocked !== true || pc.bay !== 'free' || pc.game !== false || pc.liveRange !== false)
            return 'pc_busy';
        if (pc.manualUpdate !== false || pc.agentUpdate !== false || pc.launcherClosing !== false)
            return 'reserved';
        if (pc.connected !== true) return 'offline';
        if (pc.withdrawn !== false) return 'withdrawn';
        if (pc.installed !== '1.0.0' || pc.channel !== 'release') return 'target_changed';
        if (pc.spaceAvailable !== true) return 'no_space';
        if (this.db.prepare("SELECT 1 FROM journal WHERE phase IN ('unknown','repair_required','reboot_required')").get())
            return 'recovery_pending';
        return null;
    }

    assignment(id) {
        return this.db.prepare('SELECT * FROM assignments WHERE job_id=?').get(id);
    }

    verify(id, release, now) {
        const job = this.assignment(id);
        if (!job || job.registration !== this.pc.registration || job.session !== this.pc.session)
            return 'session_changed';
        if (job.user !== this.pc.user) return 'wrong_user';
        return this.blocked() || checkPackage(job, release, this.publisherKey, this.pc, now) || null;
    }

    recordCall(id, exit) {
        this.db.prepare('INSERT INTO calls VALUES(?,?)').run(id, exit);
        return exit;
    }

    start(id, release, grant, now, installer) {
        const job = this.assignment(id);
        if (!job) throw Error('unassigned');
        const reason = checkGrant(job, grant, this.grantKey, now) || this.verify(id, release, now);
        // Commit before calling the installer. Even a crash in the gap consumes this job.
        const row = this.db.prepare('INSERT OR IGNORE INTO journal(job_id, phase, reason) VALUES(?,?,?)')
            .run(id, reason ? 'stopped' : 'unknown', reason ?? null);
        if (!row.changes || reason) return;
        const exit = installer();
        const result = outcome(release.body, exit, this.pc.observed, job.user);
        if (result.phase === 'completed') this.pc.installed = result.version;
        this.db.prepare('UPDATE journal SET phase=?, reason=?, version=? WHERE job_id=?')
            .run(result.phase, result.reason ?? null, result.version ?? null, id);
    }

    pending() {
        return this.db.prepare(`SELECT job_id, registration, phase, reason, version
            FROM journal JOIN assignments USING(job_id) WHERE acknowledged=0`).all();
    }

    acknowledge(id) {
        this.db.prepare('UPDATE journal SET acknowledged=1 WHERE job_id=?').run(id);
    }
}
