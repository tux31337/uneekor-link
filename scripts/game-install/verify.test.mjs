import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, request } from './fixtures.mjs';
import { Jobs } from './jobs.mjs';
import { grantLifetime, manifest, names, signed } from './package.mjs';
import { Service } from './service.mjs';

const pair = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publisher = pair();
const server = pair();

function trial(t) {
    const root = mkdtempSync(join(tmpdir(), 'link-025-1a-'));
    const { auth, pc } = fixture();
    const now = Date.UTC(2026, 11, 20);
    const run = {
        auth, pc, now, release: signed(manifest(now), publisher.privateKey),
        close() {
            this.jobs?.db.close();
            this.service?.db.close();
        },
        restart() {
            this.close();
            this.jobs = new Jobs(join(root, 'server.db'), auth, publisher.publicKey, server.privateKey);
            this.service = new Service(join(root, 'pc.db'), pc, publisher.publicKey, server.publicKey);
        },
        submit(changes = {}) {
            const job = this.jobs.request({ ...request, ...changes }, this.release, this.now, this.service.blocked());
            this.id = job.job_id;
            this.service.bind(this.jobs.read(this.id));
            return job;
        },
        ready() {
            const job = this.submit();
            this.jobs.progress(this.id, job.total);
        },
        authorize() {
            return this.jobs.authorize(this.id, this.now, this.service.verify(this.id, this.release, this.now));
        },
        permit() {
            this.ready();
            const grant = this.authorize();
            assert.ok(grant);
            return grant;
        },
        record(exit = 0) {
            return this.service.recordCall(this.id, exit);
        },
        start(grant, installer = () => this.record()) {
            this.service.start(this.id, this.release, grant, this.now, installer);
        },
        async interrupt(grant, point) {
            const child = fork(new URL('./interrupt.mjs', import.meta.url), [], {
                serialization: 'advanced', execArgv: [], timeout: 10_000,
            });
            const exited = once(child, 'exit');
            const publicPem = key => key.publicKey.export({ type: 'spki', format: 'pem' });
            child.send({
                path: join(root, 'pc.db'), pc, publisherKey: publicPem(publisher), grantKey: publicPem(server),
                id: this.id, release: this.release, grant, now: this.now, point,
            });
            const expected = { before_call: 41, after_call: 42, after_result: 43 };
            assert.deepEqual(await exited, [expected[point], null]);
            this.restart();
        },
        sync() {
            for (const report of this.service.pending()) {
                if (this.jobs.report(report)) this.service.acknowledge(report.job_id);
            }
        },
        check(phase, starts, reason = null) {
            const job = this.jobs.read(this.id);
            assert.equal(job.phase, phase);
            assert.equal(job.reason, reason);
            assert.equal(job.version, phase === 'completed' ? '1.1.0' : null);
            const calls = this.service.db.prepare('SELECT * FROM calls').all();
            assert.deepEqual(calls.map(c => c.job_id), Array(starts).fill(this.id));
        },
    };
    t.after(() => {
        run.close();
        rmSync(root, { recursive: true });
    });
    run.restart();
    return run;
}

test('same key and a second tap share one job, one permit and one completion', t => {
    const r = trial(t);
    const job = r.submit();
    assert.deepEqual(r.submit(), job);
    assert.deepEqual(r.submit({ request_key: 'second' }), job);
    for (const change of [{ release_id: 'other' }, { device_id: 'other' }, { product: 'VIEW' }, { install_type: 'setup' }])
        assert.throws(() => r.submit(change), /key_conflict/);
    assert.throws(() => r.submit({ request_key: 'third', release_id: 'other' }), /busy/);
    assert.equal(r.authorize(), undefined);
    r.jobs.progress(r.id, job.total);
    const grant = r.authorize();
    r.restart();
    assert.deepEqual(JSON.parse(r.jobs.read(r.id).permit), grant);
    assert.equal(r.authorize(), undefined);
    assert.equal(r.jobs.cancel(r.id).phase, 'permitted');
    r.start(grant);
    r.start(grant);
    r.sync();
    r.check('completed', 1);
    const completed = r.jobs.status(r.id);
    assert.equal(completed.seq, 4);
    r.restart();
    r.auth.online = false;
    assert.deepEqual(r.submit(), completed);
    assert.deepEqual(r.submit({ request_key: 'second' }), completed);
    assert.throws(() => r.submit({ request_key: 'new' }), /offline/);
    r.auth.online = true;
    assert.throws(() => r.submit({ request_key: 'new' }), /target_changed/);
    r.start(grant);
    assert.deepEqual(r.service.pending(), []);
    r.check('completed', 1);
});

test('app leaves for 120s, progress survives a restart, authorization is still separate', t => {
    const r = trial(t);
    const first = r.submit();
    assert.equal(first.total, 76);
    r.jobs.progress(r.id, 12);
    r.now += 120_000;
    r.jobs.progress(r.id, 60);
    r.restart();
    r.jobs.progress(r.id, 12);
    r.jobs.progress(r.id, 77);
    assert.deepEqual(r.jobs.status(r.id), { ...first, received: 60, seq: 3 });
    assert.deepEqual(r.submit(), r.jobs.status(first.job_id));
    assert.equal(r.authorize(), undefined);
    r.check('downloading', 0);
    r.jobs.progress(r.id, first.total);
    r.check('verifying', 0);
    const grant = r.authorize();
    assert.equal(grant.body.expires, r.now + grantLifetime);
    r.start(grant);
    r.sync();
    r.check('completed', 1);
});

test('journal committed, interrupted before invocation, no replay even under a new key', async t => {
    const r = trial(t);
    const grant = r.permit();
    await r.interrupt(grant, 'before_call');
    r.start(grant);
    r.sync();
    r.check('unknown', 0);
    assert.throws(() => r.submit({ request_key: 'another' }), /busy/);
    assert.equal(r.submit().phase, 'unknown');
    r.restart();
    r.start(grant);
    r.check('unknown', 0);
});

test('interruption after invocation without exit evidence never repeats the installer', async t => {
    const r = trial(t);
    const grant = r.permit();
    await r.interrupt(grant, 'after_call');
    r.start(grant);
    r.sync();
    r.check('unknown', 1);
});

test('unreported result and lost acknowledgement both recover from disk', async t => {
    const r = trial(t);
    const grant = r.permit();
    await r.interrupt(grant, 'after_result');
    r.auth.online = false;
    r.sync();
    r.check('permitted', 1);
    const [report] = r.service.pending();
    assert.equal(report.job_id, r.id);
    assert.equal(report.phase, 'completed');
    r.restart();
    r.now += grantLifetime;
    r.jobs.reconcile(r.id, r.now);
    r.check('unknown', 1, 'permit_unconfirmed');
    r.auth.online = true;
    assert.deepEqual(r.service.pending(), [report]);
    assert.equal(r.jobs.report({ ...report, registration: 'other' }), false);
    assert.equal(r.jobs.report({ ...report, version: null }), false);
    assert.equal(r.jobs.report(report), true);
    const saved = r.jobs.status(r.id);
    r.restart();
    r.pc.observed.launcher = null;
    r.start(grant);
    assert.deepEqual(r.service.pending(), [report]);
    r.sync();
    assert.deepEqual(r.jobs.status(r.id), saved);
    assert.deepEqual(r.service.pending(), []);
    r.check('completed', 1);
});

test('permit lost before delivery remains unresolved and blocks a new install', t => {
    const r = trial(t);
    const grant = r.permit();
    r.restart();
    r.jobs.reconcile(r.id, grant.body.expires - 1);
    r.check('permitted', 0);
    r.now = grant.body.expires;
    r.jobs.reconcile(r.id, r.now);
    assert.equal(r.authorize(), undefined);
    assert.throws(() => r.submit({ request_key: 'new' }), /busy/);
    assert.deepEqual(r.service.pending(), []);
    r.check('unknown', 0, 'permit_unconfirmed');
});

test('missing verification cannot authorize a download', t => {
    const r = trial(t);
    r.ready();
    assert.equal(r.jobs.authorize(r.id, r.now), undefined);
    r.check('stopped', 0, 'pc_unknown');
});

test('no unregistered, offline, unsupported or arbitrary phone input creates a job', t => {
    const r = trial(t);
    r.auth.role = 'member';
    assert.throws(() => r.submit(), /forbidden/);
    r.auth.role = 'owner';
    r.auth.registered = false;
    assert.throws(() => r.submit(), /forbidden/);
    r.auth.registered = true;
    r.auth.online = false;
    assert.throws(() => r.submit(), /offline/);
    r.auth.online = true;
    r.pc.enabled = false;
    assert.throws(() => r.submit(), /disabled/);
    r.pc.enabled = true;
    for (const field of ['url', 'path', 'args', 'password'])
        assert.throws(() => r.submit({ [field]: 'invalid' }), /invalid_request/);
    assert.throws(() => r.submit({ install_type: 'setup' }), /unsupported/);
    assert.throws(() => r.submit({ product: 'VIEW' }), /unsupported/);
    assert.throws(() => r.submit({ release_id: 'other' }), /release_changed/);
    assert.equal(r.jobs.db.prepare('SELECT count(*) AS n FROM jobs').get().n, 0);
    assert.equal(r.service.db.prepare('SELECT count(*) AS n FROM calls').get().n, 0);
});

for (const phase of ['downloading', 'verifying']) {
    test('cancel while ' + phase + ' persists across restart and late progress', t => {
        const r = trial(t);
        if (phase === 'downloading') r.submit();
        else r.ready();
        const stopped = r.jobs.cancel(r.id);
        r.restart();
        r.jobs.progress(r.id, stopped.total);
        assert.equal(r.authorize(), undefined);
        assert.deepEqual(r.submit(), stopped);
        assert.equal(r.jobs.read(r.id).permit, null);
        r.check('stopped', 0, 'canceled');
    });
}

const localChanges = [
    ['wrong_user', { user: 'other' }], ['session_changed', { session: 'new' }],
    ['wrong_user', { user: 'other', allowedUser: 'other' }], ['session_changed', { registration: 'new' }],
    ['disabled', { enabled: false }], ['not_licensed', { login: 'other' }], ['not_licensed', { licensed: false }],
    ['pc_busy', { bay: 'occupied' }], ['pc_busy', { bay: 'unknown' }], ['pc_busy', { unlocked: false }],
    ['pc_busy', { game: true }], ['pc_busy', { liveRange: true }],
    ['reserved', { manualUpdate: true }], ['reserved', { agentUpdate: true }], ['reserved', { launcherClosing: true }],
    ['target_changed', { installed: '1.1.0' }], ['target_changed', { channel: 'alpha' }],
    ['withdrawn', { withdrawn: true }], ['no_space', { spaceAvailable: false }], ['offline', { connected: false }],
];

for (const [reason, changes] of localChanges) {
    test('before permit: ' + JSON.stringify(changes), t => {
        const r = trial(t);
        r.ready();
        const initial = { ...r.pc };
        Object.assign(r.pc, changes);
        assert.equal(r.authorize(), undefined);
        Object.assign(r.pc, initial);
        r.restart();
        assert.equal(r.authorize(), undefined);
        assert.equal(r.jobs.read(r.id).permit, null);
        r.check('stopped', 0, reason);
    });
}

for (const changes of [{ role: 'member' }, { registered: false }, { owner: 'other' },
    { phone: 'replacement' }, { registration: 'new' }, { online: false }]) {
    test('server rechecks authority before permit: ' + JSON.stringify(changes), t => {
        const r = trial(t);
        r.ready();
        const before = { ...r.auth };
        Object.assign(r.auth, changes);
        if (r.auth.online) {
            assert.throws(() => r.jobs.status(r.id), /forbidden/);
            assert.throws(() => r.jobs.cancel(r.id), /forbidden/);
        }
        assert.equal(r.authorize(), undefined);
        Object.assign(r.auth, before);
        r.restart();
        assert.equal(r.authorize(), undefined);
        r.check('stopped', 0, changes.online === false ? 'offline' : 'owner_revoked');
    });
}

test('revoked phone cannot read or cancel an installation already in progress', t => {
    const r = trial(t);
    const grant = r.permit();
    r.start(grant, () => {
        r.auth.role = 'member';
        assert.throws(() => r.jobs.cancel(r.id), /forbidden/);
        return r.record();
    });
    r.sync();
    assert.throws(() => r.jobs.status(r.id), /forbidden/);
    assert.throws(() => r.submit(), /forbidden/);
    r.auth.role = 'owner';
    r.auth.registration = 'new';
    assert.throws(() => r.jobs.status(r.id), /forbidden/);
    r.check('completed', 1);
});

function replaceManifest(r, changes, key = publisher.privateKey) {
    r.release = signed({ ...r.release.body, ...changes }, key);
}

for (const [label, reason, change] of [
    ['unsigned edit', 'release_signature', r => r.release.body.expires++],
    ['server signing release', 'release_signature', r => replaceManifest(r, {}, server.privateKey)],
    ['expired release', 'release_expired', r => r.now = r.release.body.expires],
    ['another release', 'release_changed', r => replaceManifest(r, { release_id: 'other' })],
    ['same ID republished', 'release_changed', r => replaceManifest(r, { expires: r.release.body.expires + 1 })],
    ['alpha', 'unsupported_package', r => replaceManifest(r, { channel: 'alpha' })],
    ['downgrade', 'unsupported_package', r => replaceManifest(r, { target: '0.9.0' })],
    ['other method', 'unsupported_package', r => replaceManifest(r, { method: 'custom' })],
    ['no sidecar listed', 'invalid_file_list', r => replaceManifest(r, { files: r.release.body.files.slice(0, 1) })],
    ['missing reference', 'invalid_file_list', r => {
        delete r.release.body.files[1].sha256;
        replaceManifest(r, {});
    }],
    ['exe signer', 'wrong_signer', r => r.pc.signer = 'other'],
    ['missing exe', 'file_missing', r => r.pc.files.delete(names[0])],
    ['truncated sidecar', 'file_size', r => r.pc.files.set(names[1], Buffer.alloc(39))],
    ['one changed sidecar byte', 'file_corrupt', r => r.pc.files.get(names[1])[0] ^= 1],
]) {
    test('package check: ' + label, t => {
        const r = trial(t);
        r.ready();
        change(r);
        assert.equal(r.authorize(), undefined);
        assert.equal(r.jobs.read(r.id).permit, null);
        r.check('stopped', 0, reason);
    });
}

for (const [label, reason, change] of [
    ['absent', 'grant_signature', () => null],
    ['unsigned edit', 'grant_signature', (_, g) => { g.body.expires++; return g; }],
    ['publisher signing permit', 'grant_signature', (_, g) => signed(g.body, publisher.privateKey)],
    ['wrong registration', 'grant_mismatch', (_, g) => signed({ ...g.body, registration: 'other' }, server.privateKey)],
    ['wrong job', 'grant_mismatch', (_, g) => signed({ ...g.body, job_id: 'other' }, server.privateKey)],
    ['wrong release', 'grant_mismatch', (_, g) => signed({ ...g.body, digest: 'other' }, server.privateKey)],
    ['expired permit', 'grant_expired', (r, g) => { r.now = g.body.expires; return g; }],
    ['replaced exe', 'file_corrupt', (r, g) => { r.pc.files.get(names[0])[0] ^= 1; return g; }],
    ['replaced sidecar', 'file_corrupt', (r, g) => { r.pc.files.get(names[1])[0] ^= 1; return g; }],
    ['replaced catalog', 'release_signature', (r, g) => { r.release.body.expires++; return g; }],
    ...localChanges.map(([reason, changes]) => [
        JSON.stringify(changes), reason, (r, g) => { Object.assign(r.pc, changes); return g; },
    ]),
]) {
    test('service last check: ' + label, t => {
        const r = trial(t);
        const grant = r.permit();
        const before = structuredClone(r.pc);
        const release = structuredClone(r.release);
        r.start(change(r, structuredClone(grant)));
        r.restart();
        Object.assign(r.pc, before);
        r.release = release;
        r.start(grant);
        r.sync();
        r.check('stopped', 0, reason);
    });
}

for (const [exit, observed, phase, reason] of [
    [0, { main: '1.0.0', shipping: '1.0.0' }, 'repair_required', 'installed_files'],
    [0, { shipping: '1.0.0' }, 'repair_required', 'installed_files'],
    [0, { main: null }, 'repair_required', 'installed_files'],
    [0, { content: false }, 'repair_required', 'installed_files'],
    [0, { product: 'VIEW' }, 'repair_required', 'installed_files'],
    [0, { user: 'other' }, 'repair_required', 'user_registration'],
    [0, { launcher: null }, 'repair_required', 'user_registration'],
    [0, { launcher: '1.0.0' }, 'repair_required', 'user_registration'],
    [3010, {}, 'reboot_required'], [1, {}, 'failed', 'installer_failed'], [null, {}, 'unknown'],
]) {
    test('no false completion: ' + JSON.stringify({ exit, observed }), t => {
        const r = trial(t);
        Object.assign(r.pc.observed, observed);
        const grant = r.permit();
        r.start(grant, () => r.record(exit));
        r.sync();
        r.restart();
        r.start(grant);
        r.check(phase, 1, reason);
        assert.equal(r.service.db.prepare('SELECT exit_code FROM calls').get().exit_code, exit);
    });
}
