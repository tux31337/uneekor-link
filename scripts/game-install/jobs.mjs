// One simulated PC. No changes to the v7 command queue or its 90-second deadline.
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { checkRelease, fingerprint, grantLifetime, signed } from './package.mjs';

function scope(auth) {
    return JSON.stringify([auth.registration, auth.owner, auth.phone]);
}

function authorized(auth, job) {
    return auth.role === 'owner' && auth.registered === true && (!job || scope(auth) === job.scope);
}

function view({ job_id, release_id, seq, phase, received, total, reason, version }) {
    return { job_id, release_id, seq, phase, received, total, reason, version };
}

export class Jobs {
    constructor(path, auth, publisherKey, grantKey) {
        this.auth = auth;
        this.publisherKey = publisherKey;
        this.grantKey = grantKey;
        this.db = new DatabaseSync(path);
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS jobs(
                job_id TEXT PRIMARY KEY, scope TEXT, registration TEXT, release_id TEXT, digest TEXT,
                phase TEXT, seq INTEGER, received INTEGER, total INTEGER, reason TEXT, version TEXT, permit TEXT
            );
            CREATE TABLE IF NOT EXISTS requests(
                scope TEXT, request_key TEXT, job_id TEXT REFERENCES jobs, PRIMARY KEY(scope, request_key)
            );
        `);
    }

    write(action) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const result = action();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    read(id) {
        return this.db.prepare('SELECT * FROM jobs WHERE job_id=?').get(id);
    }

    status(id) {
        const job = this.read(id);
        if (!job || !authorized(this.auth, job)) throw Error('forbidden');
        return view(job);
    }

    request(input, release, now, localBlock = 'pc_unknown') {
        const auth = this.auth;
        if (!authorized(auth)) throw Error('forbidden');
        const { device_id, product, install_type, release_id, request_key } = input;
        if (Object.keys(input).sort().join() !== 'device_id,install_type,product,release_id,request_key' ||
            ![device_id, product, install_type, release_id, request_key].every(s => typeof s === 'string' && s))
            throw Error('invalid_request');
        const owner = scope(auth);
        const supported = device_id === auth.device && product === 'GameDay' && install_type === 'update';
        return this.write(() => {
            const previous = this.db.prepare('SELECT job_id FROM requests WHERE scope=? AND request_key=?')
                .get(owner, request_key);
            if (previous) {
                const job = this.read(previous.job_id);
                if (!supported || job.release_id !== release_id) throw Error('key_conflict');
                return view(job);
            }
            if (!auth.online) throw Error('offline');
            const active = this.db.prepare("SELECT * FROM jobs WHERE phase NOT IN ('stopped','completed','failed')").get();
            if (active) {
                if (!supported || active.scope !== owner || active.release_id !== release_id ||
                    !['downloading', 'verifying', 'permitted'].includes(active.phase)) throw Error('busy');
            } else {
                if (!supported) throw Error('unsupported');
                const error = checkRelease(release, this.publisherKey, now) || localBlock;
                if (error) throw Error(error);
                if (release_id !== release.body.release_id) throw Error('release_changed');
            }
            const id = active?.job_id ?? randomUUID();
            if (!active) {
                const total = release.body.files.reduce((sum, file) => sum + file.size, 0);
                this.db.prepare(`INSERT INTO jobs(job_id, scope, registration, release_id, digest, phase, seq, received, total)
                    VALUES(?,?,?,?,?,'downloading',1,0,?)`)
                    .run(id, owner, auth.registration, release_id, fingerprint(release), total);
            }
            this.db.prepare('INSERT INTO requests VALUES(?,?,?)').run(owner, request_key, id);
            return this.status(id);
        });
    }

    progress(id, received) {
        if (!Number.isSafeInteger(received)) return;
        this.db.prepare(`UPDATE jobs SET received=?, seq=seq+1,
            phase=CASE WHEN total=? THEN 'verifying' ELSE 'downloading' END
            WHERE job_id=? AND phase='downloading' AND received<? AND total>=?`)
            .run(received, received, id, received, received);
    }

    cancel(id) {
        return this.write(() => {
            this.status(id);
            this.db.prepare(`UPDATE jobs SET phase='stopped', reason='canceled', seq=seq+1
                WHERE job_id=? AND phase IN ('downloading','verifying')`).run(id);
            return this.status(id);
        });
    }

    // Commit the cancel/permit decision before a reply can be lost. Never extend a replayed permit.
    authorize(id, now, verificationError = 'pc_unknown') {
        return this.write(() => {
            const job = this.read(id);
            if (job.phase !== 'verifying') return;
            const reason = !authorized(this.auth, job) ? 'owner_revoked' :
                !this.auth.online ? 'offline' : verificationError;
            if (reason) {
                this.db.prepare("UPDATE jobs SET phase='stopped', reason=?, seq=seq+1 WHERE job_id=?").run(reason, id);
                return;
            }
            const permit = signed({
                registration: job.registration, job_id: id, digest: job.digest, expires: now + grantLifetime,
            }, this.grantKey);
            this.db.prepare("UPDATE jobs SET phase='permitted', permit=?, seq=seq+1 WHERE job_id=?")
                .run(JSON.stringify(permit), id);
            return permit;
        });
    }

    // Lack of a reply cannot prove that the installer didn't run. Keep the PC reserved.
    reconcile(id, now) {
        this.write(() => {
            const job = this.read(id);
            if (job.phase === 'permitted' && now >= JSON.parse(job.permit).body.expires) {
                this.db.prepare("UPDATE jobs SET phase='unknown', reason='permit_unconfirmed', seq=seq+1 WHERE job_id=?")
                    .run(id);
            }
        });
    }

    // An identical report is an acknowledgement retry, never another completion event.
    report({ job_id, registration, phase, reason = null, version = null }) {
        return this.write(() => {
            const job = this.read(job_id);
            if (!job || job.registration !== registration || this.auth.registration !== registration ||
                !this.auth.online) return false;
            if (!['stopped', 'unknown', 'repair_required', 'reboot_required', 'failed', 'completed'].includes(phase) ||
                version !== (phase === 'completed' ? '1.1.0' : null)) return false;
            if (job.phase === 'permitted' || (job.phase === 'unknown' && job.reason === 'permit_unconfirmed')) {
                this.db.prepare('UPDATE jobs SET phase=?, reason=?, version=?, seq=seq+1 WHERE job_id=?')
                    .run(phase, reason, version, job_id);
            }
            const stored = this.read(job_id);
            return stored.phase === phase && stored.reason === reason && stored.version === version;
        });
    }
}
