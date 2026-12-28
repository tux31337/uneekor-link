// Called only by verify-management's loopback server, with disposable accounts.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { Launcher, startLauncher, submitWithRetry } from '../account-qr/shared-agent.mjs';
import { root } from '../local-tls.mjs';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { mobileInstall } from './mobile-install.mjs';
import { productHost } from './verify-products.mjs';

export async function checkMemberQueue({ origin, owner, member, sessions }) {
    assert.equal(new URL(origin).hostname, 'localhost');
    const usb = process.argv.indexOf('--android-device');
    const android = usb < 0 ? null : await (await import('./member-queue-android.mjs')).prepareAndroid(process.argv[usb + 1], origin);
    const Agent = join(process.env.LINK_TEST_ARTIFACTS, 'bin/UneekorLinkAgent/debug/UneekorLinkAgent.exe');
    const config = join(scratch, 'agent.json');
    const env = { UNEEKOR_LINK_AGENT_CONFIG: config, LINK_TEST_ORIGIN: origin, UNEEKOR_LINK_REFINE_UPDATE: '1' };
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: false }));
    for (const marker of ['test-management', 'test-management-games', 'test-member-queue'])
        await writeFile(join(scratch, marker), '');
    const { call, close } = productHost();
    const renewals = new Map(), decisions = [];
    let deferred, forward = false, failure, launcher;
    // Hold the outgoing final check, not the Agent pipe. This lets permission
    // withdrawals reach WPF while the first product waits for its decision.
    async function relay(child) {
        for await (const line of createInterface({ input: child.stdout })) {
            const frame = JSON.parse(line);
            const result = await call(frame.type, frame);
            if (frame.type === 'management_renewal') {
                assert.ok(result.ok);
                renewals.set(frame.job, frame.approved);
            }
            if (frame.type === 'game_install_decision') decisions.push(frame);
            if (frame.type === 'game_install_poll') {
                if (result.target) deferred = result.target;
                result.target = forward ? deferred : null;
                if (forward) deferred = undefined;
            }
            child.stdin.write(JSON.stringify(result) + '\n');
        }
    }
    function onHost(child) {
        launcher = child;
        relay(child).catch(error => { failure = error; });
    }
    const agent = launch('Agent', ['--initialize'], env, Agent);
    let host, phone;
    const until = (read, label, timeout) => waitFor(async () => {
        if (failure) throw failure;
        if (host.child.exitCode !== null) throw Error(host.output.text.slice(-900));
        if (agent.child.exitCode !== null) throw Error('Agent exit ' + agent.child.exitCode);
        return read();
    }, label, timeout);
    try {
        await call('init', { queue: true, hold_files: ['aimy'] });
        ({ host, token: phone } = await startLauncher({ env, origin, agent, onHost }, 'owner', sessions[0]));
        const qr = await until(() => readFile(join(scratch, 'invite.test'), 'utf8').catch(() => null), 'second QR');
        if (android) sessions[1].client_id = await android.connect();
        const other = (await member.previewAccess(qr)).controller_token;
        await member.requestAccess(qr, other);
        const device = async () => (await owner.devices()).devices.find(d => d.name === 'Demo PC');
        const { id } = await device();
        const access = async () => (await submitWithRetry(() => owner.devices())).access.find(a => a.device_id === id);
        await owner.decideAccess((await access()).id, 'approve', phone);
        const edit = async allowed => {
            const row = await access();
            await owner.setMemberPermissions(id, row.id, row.permissions, allowed, phone);
        };
        const defaults = (await access()).permissions.allowed.filter(f => !['download', 'install'].includes(f));
        const grant = [...defaults, 'download', 'install'];
        await edit(grant);
        const mobile = mobileInstall(origin, () => ({ owner: sessions[1], token: other }));
        await mobile.devices(true);
        const snapshot = async () => (await mobile.devices()).devices.find(d => d.id === id);
        const allowed = await snapshot();
        assert.ok(allowed.game_download && allowed.install_allowed !== false && allowed.permission_revision);
        assert.equal(mobile.linkProtocol(), '8');
        const read = request => mobile.gameInstall(id, request, true);
        const idle = await read();
        assert.equal(idle.queue.length, 0);
        const targets = mobile.queueTargets(idle);
        assert.equal(targets.length, 4);
        const group = (mode, files) => mobile.queueRequest(idle, targets.filter(t =>
            ['aimy', 'gameday'].includes(t.product) === files).map(t => t.id), mode, randomUUID);
        const files = group('files', true);
        const installs = group('install', false);
        assert.equal(installs.items.length, 2);
        assert.equal(files.items.length, 2);
        if (android) await android.request(sessions[1], other);
        else {
            await read(files);
            await read(installs);
        }
        const running = await until(async () => {
            if (!deferred || renewals.size < 3) return false;
            await delay(150);
            const rows = (await read()).queue;
            return rows.some(j => j.phase === 'install_wait') && deferred &&
                rows.filter(j => j.phase !== 'downloaded').every(j => renewals.get(j.job_id)) && rows;
        }, 'Windows Agent renewals, final check and waiting install', 8000);
        const queued = running.filter(j => j.job_action !== 'start');
        const file = running.find(j => j.release_id.startsWith('aimy-'));
        assert.equal(file.phase, 'downloading');
        assert.equal(queued.length, 2);
        assert.ok(queued.some(j => j.job_id === deferred.job_id && j.phase === 'verifying'));
        assert.equal(decisions.length, 0);
        console.log('PASS v8 Member, two file and two setup requests, independent Windows Agent renewals');

        await edit([...defaults, 'download']);
        const reduced = await snapshot();
        assert.ok(reduced.game_download && reduced.install_allowed === false);
        await until(() => queued.every(j => renewals.get(j.job_id) === false), 'two revocations');
        assert.equal(renewals.get(file.job_id), true);
        await call('release');
        const finished = await until(async () => {
            await delay(200);
            const rows = (await read()).queue;
            return rows.filter(j => j.phase === 'downloaded' && j.received === j.total).length === 2 && rows;
        }, 'both file-only jobs completed');
        assert.ok(queued.every(q => finished.some(j => j.job_id === q.job_id && j.phase === 'stopped' && j.reason === 'session_ended')));
        await edit(grant);
        const restored = await snapshot();
        assert.notEqual(restored.permission_revision, allowed.permission_revision);
        assert.ok(restored.game_download && restored.install_allowed !== false);
        const original = deferred;
        forward = true;
        await until(() => decisions.length, 'late decision after regrant');
        assert.deepEqual(decisions[0].target, original);
        assert.equal(decisions[0].approved, false);
        const after = (await read()).queue;
        assert.deepEqual(after.map(j => j.job_id), running.map(j => j.job_id));
        assert.ok(after.every(j => j.starts === 0 && j.phase === (j.job_action === 'start' ? 'downloaded' : 'stopped')));
        assert.equal((await call('info')).starts, 0);
        const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
        try {
            const rows = db.prepare('SELECT job, install_intent, permission_revoked, permit_ms FROM game_downloads WHERE device=?').all(id);
            assert.equal(rows.length, 4);
            for (const row of rows) {
                const install = Number(queued.some(j => j.job_id === row.job));
                assert.deepEqual([row.install_intent, row.permission_revoked, row.permit_ms], [install, install, null]);
            }
        } finally { db.close(); }
        console.log('PASS two verified files, two stopped installs, stale check refused after regrant, zero permits and starts');
        await android?.check();
    } finally {
        try {
            await stop(agent.child);
            if (launcher) await stop(launcher);
            await close();
        } finally { await android?.close(); }
    }
}
