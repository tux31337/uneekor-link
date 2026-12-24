import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { scratch, waitFor } from '../processes.mjs';
import { agentSocket, pcRequest } from './shared-pc.mjs';

export async function checkVirtualPc({ origin, admin, app, other, launcher, tools, trial }) {
    const owner = createLinkClient(origin, () => app);
    const member = createLinkClient(origin, () => other);
    const peer = createLinkClient(origin, () => launcher);
    const base = 'http://127.0.0.1:' + admin.port;
    const path = '/virtual-pc';
    const secrets = new Set([app.access_token, app.client_id, other.access_token, other.client_id,
        launcher.access_token, launcher.client_id, 'uneekor-link:register:']);
    function check(value) {
        for (const secret of Object.values(trial.credentials())) if (secret) secrets.add(secret);
        const text = JSON.stringify(value);
        tools.checkPrivate(text);
        for (const secret of secrets) assert.ok(!text.includes(secret), 'private trial data exposed');
    }
    async function send(input, expected = 200, token = admin.virtualPc.token) {
        const response = await fetch(base + path, {
            method: 'POST', body: JSON.stringify(input),
            headers: { Authorization: 'LinkAdmin ' + token, 'Content-Type': 'application/json' },
        });
        assert.equal(response.status, expected, input.step);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const data = await response.json();
        check(data);
        return data;
    }
    const read = () => tools.read(path);
    const step = async (step, expected) => send({ step, revision: (await read()).revision }, expected);
    async function dropAppReply(action) {
        const sendRequest = globalThis.fetch;
        let calls = 0;
        const dropped = mock.method(globalThis, 'fetch', async (url, options) => {
            const response = await sendRequest(url, options);
            if (url.startsWith(origin + '/v1/access/') && !url.endsWith('/preview') && response.ok) {
                calls++;
                await response.arrayBuffer();
                throw new TypeError('lost application or decision reply');
            }
            return response;
        });
        try {
            const result = await step(action);
            assert.equal(calls, 1);
            return result;
        } finally { dropped.mock.restore(); }
    }
    for (const method of ['GET', 'POST']) {
        assert.equal((await fetch(origin + path, { method })).status, 404);
        assert.equal((await fetch(origin + '/trial/virtual-pc', { method })).status, 404);
        assert.equal((await fetch(base + path, { method })).status, 401);
    }
    assert.equal((await tools.read('/devices')).can_run_virtual_pc, false);
    const initial = await read();
    assert.equal(initial.phase, 'empty');
    assert.equal(initial.conditions, null);
    assert.equal(initial.member, null);
    const issue = { step: 'issue', revision: initial.revision };
    await send(issue, 403, admin.token);
    await send({ ...issue, device_id: randomUUID() }, 400);
    await send({ ...issue, step: 'minimize', action: 'launcher.exit' }, 400);
    await send({ ...issue, step: 'device_status', request_key: randomUUID() }, 400);
    await send({ ...issue, step: 'disconnect_monitor', monitor: 'disconnected' }, 400);
    await send({ ...issue, step: 'delay_results', delay_ms: 1 }, 400);
    await send({ ...issue, step: 'member_approve', application_id: randomUUID() }, 400);
    await send({ ...issue, step: 'member_open', requester: 'owner' }, 400);
    await send({ ...issue, step: 'lock', occupied: true }, 400);
    await send({ ...issue, step: 'launcher.exit' }, 400);
    await send({ ...issue, step: 'approve' }, 409);
    const commands = ['open', 'minimize', 'maximize', 'launcher_status', 'device_status'];
    const conditions = ['lock', 'unlock', 'occupy', 'release', 'disconnect_monitor', 'reconnect_monitor',
        'delay_results', 'immediate_results'];
    const sharing = ['member_apply', 'member_approve', 'member_reject', 'member_open', 'member_revoke', 'member_check'];
    for (const action of [...commands, ...conditions, ...sharing, 'disconnect', 'offline_open', 'reconnect']) await step(action, 409);
    const revision = (await read()).revision;
    const issued = await Promise.all([1, 2].map(() => fetch(base + path, {
        method: 'POST', headers: { Authorization: 'LinkAdmin ' + admin.virtualPc.token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...issue, revision }),
    })));
    assert.deepEqual(issued.map(res => res.status).sort(), [200, 409]);
    for (const res of issued) check(await res.json());
    const cancelled = trial.credentials().qr;
    await step('apply');
    assert.deepEqual((await owner.devices()).devices, []);
    await step('cancel');
    await assert.rejects(owner.previewAccess(cancelled), { status: 404 });
    await send(issue, 409);
    console.log('PASS: local-only virtual PC, separate key, fixed steps, cancelled claim and stale revision');

    // Keep an unrelated third account registered to detect over-broad resets.
    const authorization = 'LinkSetup ' + randomBytes(32).toString('hex');
    const pc = (path, input) => pcRequest(origin, authorization, path, input);
    const { qr } = await pc('/qr', { name: 'Other PC', device_id: null });
    const peerPhone = (await peer.previewAccess(qr)).controller_token;
    await peer.requestAccess(qr, peerPhone);
    await pc('/confirm', { claim_id: (await pc()).claim_id });
    const kept = await peer.devices();
    secrets.add(peerPhone);
    secrets.add(qr);
    let old, first, originalQr, firstCompleted, oldMemberPhone;
    async function pending() {
        originalQr = trial.credentials().qr;
        check(await read());
        assert.equal((await read()).phase, 'pending');
        assert.deepEqual((await owner.devices()).devices, []);
    }
    async function completed() {
        firstCompleted = Date.now();
        first = await read();
        old = trial.credentials();
        check(first);
        assert.ok(first.online && first.acknowledged && first.starts === 1);
        assert.equal(first.action, 'launcher.open');
        assert.equal(first.requester, 'owner');
        assert.equal(first.launcher, 'normal');
        assert.equal(first.monitor, 'connected');
        assert.deepEqual(first.conditions, { locked: false, occupied: false, delay_ms: 0 });
        assert.equal(first.retried_while_running, false);
        const { http, subscription, device_id } = first;
        assert.deepEqual(http, subscription);
        assert.deepEqual(http, await owner.command(http.id, old.phone));
        assert.equal(http.device_id, device_id);
        assert.equal(http.action, 'launcher.open');
        assert.equal(http.state, 'succeeded');
        assert.equal(http.outcome, 'window_visible');
        assert.ok(http.observed_at_ms > 0);
        const pcs = await tools.read('/devices');
        assert.equal(pcs.devices.find(pc => pc.device_id === device_id).version, 4);
        await assert.rejects(peer.command(http.id), { status: 404 });
        await waitFor(async () => (await tools.read('/attempts')).attempts.filter(a => a.http === 202).length === 2, 'retry event');
        const { attempts } = await tools.read('/attempts');
        check(attempts);
        assert.deepEqual(attempts.map(row => [row.command_id, row.kind]), [[http.id, 'retry'], [http.id, 'new']]);
        console.log('PASS: v4 Agent, one observed launcher.open, HTTP and WSS match, same-key retry');
    }
    async function checkConnection(online) {
        // Wait past the automatic reconnect interval before checking manual disconnection.
        if (!online) await delay(1200);
        const data = await read();
        check(data);
        assert.equal(data.online, online);
        assert.equal(data.launcher, online ? 'normal' : null);
        assert.equal(data.monitor, online ? 'connected' : null);
        assert.equal(data.device_id, first.device_id);
        assert.deepEqual(data.offline, online ? null : { rejected: true, replayed: true });
        assert.ok(data.acknowledged && data.starts === 1 && data.submitted);
        assert.deepEqual(data.http, first.http);
        assert.deepEqual(data.subscription, first.http);
        assert.ok(Object.entries(trial.credentials()).every(([key, value]) => old[key] === value));
        const snapshot = await owner.devices();
        assert.equal(snapshot.devices.find(d => d.id === first.device_id).online, online);
        assert.deepEqual(snapshot.recent_commands, [first.http]);
        assert.deepEqual(await peer.devices(), kept);
        const { attempts } = await waitFor(async () => {
            const rows = await tools.read('/attempts');
            return rows.attempts.length >= (online ? 5 : 4) && rows.attempts[0].http && rows;
        }, 'offline and same-key attempts');
        check(attempts);
        const retry = [first.http.id, 'retry', 202, 'window_visible'];
        assert.deepEqual(attempts.reverse().map(a => [a.command_id, a.kind, a.http, a.code]), [
            [first.http.id, 'new', 202, 'window_visible'], retry, [null, 'rejected', 409, 'device_offline'], retry,
            ...(online ? [retry] : []),
        ]);
        if (!online) return;
        await checkSingleStart(first.http.id);
        console.log('PASS: manual offline, new key rejected, identical retry before and after reconnect, single Start');
    }
    async function checkSingleStart(id) {
        const { events } = await tools.read('/commands/' + id + '/events');
        check(events);
        for (const stage of ['offer_sent', 'granted', 'start_sent', 'started', 'finished', 'saved', 'ack_sent']) {
            assert.equal(events.filter(e => e.stage === stage).length, 1, stage);
        }
    }
    async function checkControls(run) {
        const results = [first.http];
        const keys = new Set([old.requestKey]);
        async function repeat(current, requestKey) {
            await run('retry');
            const repeated = await read();
            assert.deepEqual(repeated, { ...current, revision: repeated.revision });
            assert.ok(trial.credentials().requestKey === requestKey);
        }
        async function changeState(step, changes) {
            const before = await read();
            const { requestKey } = trial.credentials();
            const after = await run(step);
            assert.notEqual(after.revision, before.revision);
            assert.deepEqual(after, { ...before, revision: after.revision, ...changes });
            assert.deepEqual(await read(), after);
            assert.ok(trial.credentials().requestKey === requestKey);
            return after;
        }
        const configure = (step, locked, occupied) => changeState(step, { conditions: { locked, occupied, delay_ms: 0 } });
        async function command(step, action, outcome, launcher, retry = true) {
            await run(step);
            const current = await read();
            check(current);
            const { http, subscription } = current;
            assert.ok(current.online && current.submitted && current.acknowledged && current.starts === 1);
            assert.equal(current.action, action);
            assert.equal(current.launcher, launcher);
            assert.equal(current.monitor, outcome === 'device_disconnected' ? 'disconnected' : 'connected');
            assert.equal(http.device_id, first.device_id);
            assert.equal(http.action, action);
            const blocked = ['session_locked', 'simulator_busy'].includes(outcome);
            assert.equal(http.state, blocked ? 'failed' : 'succeeded');
            assert.equal(http.outcome, outcome);
            if (blocked) assert.equal(http.observed_at_ms, null);
            else assert.ok(http.observed_at_ms > 0);
            assert.ok(results.every(previous => previous.id !== http.id));
            assert.deepEqual(http, subscription);
            assert.deepEqual(http, await owner.command(http.id, old.phone));
            const { requestKey } = trial.credentials();
            assert.ok(requestKey && !keys.has(requestKey));
            keys.add(requestKey);
            results.unshift(http);
            if (retry) await repeat(current, requestKey);
            return requestKey;
        }
        const minimizeKey = await command('minimize', 'launcher.minimize', 'window_minimized', 'minimized');
        const minimized = results[0];
        await command('launcher_status', 'launcher.status', 'window_minimized', 'minimized');
        await command('maximize', 'launcher.maximize', 'window_maximized', 'maximized');
        await command('launcher_status', 'launcher.status', 'window_maximized', 'maximized', false);
        // Keep the trial's normal 12 submissions per 10 seconds limit.
        await delay(Math.max(0, firstCompleted + 10100 - Date.now()));
        await command('device_status', 'device.status', 'device_connected', 'maximized', false);
        const secondWindow = Date.now();
        await run('disconnect');
        await run('offline_open');
        await run('retry');
        const offline = await read();
        assert.deepEqual(offline.offline, { rejected: true, replayed: true });
        assert.deepEqual(offline.http, results[0]);
        assert.deepEqual(offline.subscription, results[0]);
        assert.equal(offline.launcher, null);
        assert.equal(offline.monitor, null);
        await run('reconnect');
        await run('retry');
        const resumed = await read();
        assert.equal(resumed.launcher, 'maximized');
        assert.equal(resumed.monitor, 'connected');
        assert.deepEqual(resumed.http, results[0]);
        assert.deepEqual(resumed.subscription, results[0]);
        assert.ok(resumed.acknowledged && resumed.starts === 1);
        // Replaying an older command must neither execute it nor change the current window.
        assert.deepEqual(await owner.sendCommand(first.device_id, minimized.action, minimizeKey, old.phone), minimized);
        const snapshot = await owner.devices();
        assert.equal(snapshot.devices[0].launcher.state, 'maximized');
        assert.equal(snapshot.devices[0].monitor.state, 'connected');
        assert.deepEqual(snapshot.recent_commands, results);
        await command('open', 'launcher.open', 'window_visible', 'normal', false);
        await command('launcher_status', 'launcher.status', 'window_normal', 'normal', false);
        assert.deepEqual((await owner.devices()).recent_commands, results);
        console.log('PASS: all five v4 commands, independent IDs, window transitions and device retry across reconnect');

        await configure('lock', true, false);
        await command('open', 'launcher.open', 'session_locked', 'normal', false);
        await command('launcher_status', 'launcher.status', 'window_normal', 'normal', false);
        await configure('occupy', true, true);
        await command('maximize', 'launcher.maximize', 'session_locked', 'normal', false);
        await configure('release', true, false);
        const lockedKey = await command('minimize', 'launcher.minimize', 'session_locked', 'normal', false);
        const locked = await read();
        await run('disconnect');
        await run('retry');
        const disconnected = await read();
        assert.deepEqual(disconnected.conditions, locked.conditions);
        assert.ok(disconnected.offline.replayed);
        assert.deepEqual(disconnected.http, locked.http);
        await run('reconnect');
        const connected = await read();
        assert.deepEqual(connected, { ...locked, revision: connected.revision });
        const unlocked = await configure('unlock', false, false);
        await delay(Math.max(0, secondWindow + 10100 - Date.now()));
        await repeat(unlocked, lockedKey);
        await command('minimize', 'launcher.minimize', 'window_minimized', 'minimized', false);

        await configure('occupy', false, true);
        await command('maximize', 'launcher.maximize', 'simulator_busy', 'minimized', false);
        await command('device_status', 'device.status', 'device_connected', 'minimized', false);
        await command('minimize', 'launcher.minimize', 'simulator_busy', 'minimized', false);
        const busyKey = await command('open', 'launcher.open', 'simulator_busy', 'minimized', false);
        const released = await configure('release', false, false);
        await repeat(released, busyKey);
        await command('open', 'launcher.open', 'window_visible', 'normal', false);
        assert.deepEqual((await owner.devices()).recent_commands, results);
        console.log('PASS: locked and occupied controls, unchanged window, failed retries after release and fresh keys');

        // Leave both controls blocked. Monitor changes and probes must still work.
        await configure('lock', true, false);
        await configure('occupy', true, true);
        await changeState('disconnect_monitor', { monitor: 'disconnected' });
        const monitorKey = await command('device_status', 'device.status', 'device_disconnected', 'normal', false);
        const detached = await read();
        const sample = (await owner.devices()).devices[0].monitor;
        assert.equal(sample.state, 'disconnected');
        // Cross a full sampling interval and the normal per-IP request window.
        await delay(10100);
        const sampled = await owner.devices();
        assert.ok(sampled.devices[0].online && sampled.devices[0].monitor.observed_at_ms > sample.observed_at_ms);
        assert.equal(sampled.devices[0].monitor.state, 'disconnected');
        assert.deepEqual(sampled.recent_commands, results);
        const restored = await changeState('reconnect_monitor', { monitor: 'connected' });
        await repeat(restored, monitorKey);
        assert.deepEqual(restored.http, detached.http);
        const freshKey = await command('device_status', 'device.status', 'device_connected', 'normal', false);
        assert.ok(results[0].observed_at_ms > detached.http.observed_at_ms);
        assert.deepEqual(await owner.command(detached.http.id, old.phone), detached.http);
        const fresh = await owner.devices();
        assert.equal(fresh.devices[0].monitor.state, 'connected');
        assert.deepEqual(fresh.recent_commands, results);

        // A PC reconnect keeps the detached monitor. A new registration resets it.
        const detachedAgain = await changeState('disconnect_monitor', { monitor: 'disconnected' });
        const hidden = await run('disconnect');
        assert.ok(!hidden.online && hidden.monitor === null);
        const rejoined = await run('reconnect');
        assert.deepEqual(rejoined, { ...detachedAgain, revision: rejoined.revision });
        await repeat(rejoined, freshKey);
        for (const result of results) await checkSingleStart(result.id);
        const { attempts } = await tools.read('/attempts');
        check(attempts);
        for (const [saved, retries] of [[unlocked.http, 2], [released.http, 1], [detached.http, 1], [rejoined.http, 1]]) {
            const rows = attempts.filter(a => a.command_id === saved.id);
            assert.deepEqual(rows.map(a => a.kind).reverse(), ['new', ...Array(retries).fill('retry')]);
            assert.ok(rows.every(a => a.http === 202 && a.state === saved.state && a.code === saved.outcome));
        }
        console.log('PASS: live monitor changes, periodic sample, saved observations across both retries, PC reconnect and one Start per ID');
    }
    async function checkDelay(run, showResult = async () => {}) {
        async function start(step, action) {
            const current = await run(step);
            check(current);
            assert.equal(current.action, action);
            assert.ok(current.online && !current.busy && current.starts === 1 && !current.acknowledged);
            assert.equal(current.retried_while_running, false);
            assert.equal(current.http.state, 'running');
            assert.equal(current.http.outcome, null);
            assert.equal(current.http.observed_at_ms, null);
            assert.deepEqual(current.http, current.subscription);
            assert.deepEqual(current.http, await owner.command(current.http.id, old.phone));
            return current;
        }
        async function finish(started, outcome, retries) {
            const current = await waitFor(async () => {
                await delay(200);
                const report = await read();
                return report.acknowledged && report.http?.outcome && report.subscription?.outcome && report;
            }, 'delayed result without submitting another command', 13000);
            check(current);
            const { http } = current;
            assert.equal(http.id, started.http.id);
            assert.equal(http.outcome, outcome);
            assert.equal(current.starts, 1);
            assert.equal(current.retried_while_running, retries > 0);
            assert.deepEqual(http, current.subscription);
            assert.deepEqual(http, await owner.command(http.id, old.phone));
            assert.ok(http.updated_at_ms - started.http.updated_at_ms >= 9800);
            await checkSingleStart(http.id);
            const { attempts } = await tools.read('/attempts');
            const rows = attempts.filter(a => a.command_id === http.id);
            assert.deepEqual(rows.map(a => a.kind).reverse(), ['new', ...Array(retries).fill('retry')]);
            assert.ok(rows.every(a => a.http === 202 && a.state === http.state && a.code === outcome));
            await showResult(current);
            return current;
        }
        const before = await read();
        const enabled = await run('delay_results');
        assert.deepEqual(enabled, { ...before, revision: enabled.revision, conditions: { ...before.conditions, delay_ms: 10000 } });
        if (run === step) await step('delay_results', 409);
        await run('unlock');
        await run('release');
        const running = await start('minimize', 'launcher.minimize');
        const { requestKey } = trial.credentials();
        if (run === step) {
            for (const action of [...commands, ...conditions, ...sharing, 'reset', 'disconnect']) await step(action, 409);
        }
        // Retry on both sides of the admin request timeout. Neither retry can restart the timer.
        for (const elapsed of [0, 5200]) {
            await delay(Math.max(0, running.http.updated_at_ms + elapsed - Date.now()));
            const replay = await run('retry');
            assert.equal(replay.retried_while_running, true);
            assert.ok(replay.starts === 1 && !replay.busy && !replay.acknowledged);
            assert.deepEqual(replay.http, running.http);
            assert.deepEqual(replay.subscription, running.http);
            assert.equal(replay.launcher, 'minimized');
            assert.ok(trial.credentials().requestKey === requestKey);
        }
        const saved = await finish(running, 'window_minimized', 2);
        assert.equal(saved.http.state, 'succeeded');
        assert.ok(saved.http.observed_at_ms > 0 && saved.http.updated_at_ms - saved.http.observed_at_ms >= 9800);
        assert.ok(saved.http.updated_at_ms - running.http.updated_at_ms < 14000);
        const disabled = await run('immediate_results');
        assert.equal(disabled.conditions.delay_ms, 0);
        const replay = await run('retry');
        assert.deepEqual(replay, { ...disabled, revision: replay.revision });
        assert.deepEqual(replay.http, saved.http);
        const fresh = await run('launcher_status');
        assert.notEqual(fresh.http.id, saved.http.id);
        assert.ok(fresh.acknowledged && !fresh.retried_while_running && fresh.starts === 1);
        assert.equal(fresh.http.outcome, 'window_minimized');
        assert.deepEqual(fresh.http, fresh.subscription);
        await checkSingleStart(fresh.http.id);
        await run('lock');
        await run('occupy');
        await run('delay_results');
        await run('disconnect');
        assert.equal((await run('reconnect')).conditions.delay_ms, 10000);
        const blocked = await finish(await start('open', 'launcher.open'), 'session_locked', 0);
        assert.equal(blocked.http.state, 'failed');
        assert.equal(blocked.http.observed_at_ms, null);
        assert.equal(blocked.launcher, 'minimized');
        console.log('PASS: delayed Finished, two in-flight retries, one Start, original observation, immediate next probe and delayed failure without retry');
    }
    async function checkMember(run) {
        await run('immediate_results');
        await run('unlock');
        const before = await run('release');
        const request = await run('member_apply');
        assert.deepEqual(request.member, { phase: 'pending', subscribed: false, blocked: null });
        assert.deepEqual(request.http, before.http);
        oldMemberPhone = trial.credentials().memberPhone;
        assert.ok(oldMemberPhone && oldMemberPhone !== old.phone);
        const firstRequest = (await member.devices()).access[0];
        assert.equal(firstRequest.device_id, first.device_id);
        assert.ok(!firstRequest.can_manage && !firstRequest.approved);
        secrets.add(firstRequest.id);
        check(request);
        if (run === step) {
            for (const action of ['member_apply', 'member_open', 'member_revoke', 'reset']) await step(action, 409);
        }
        const rejected = await run('member_reject');
        assert.deepEqual(rejected.member, { phase: 'rejected', subscribed: false, blocked: null });
        assert.deepEqual((await owner.devices()).access, []);
        await run('member_apply');
        assert.ok(trial.credentials().memberPhone === oldMemberPhone);
        const pending = (await owner.devices()).access[0];
        assert.ok(pending.can_manage && !pending.approved && pending.id !== firstRequest.id);
        secrets.add(pending.id);
        await send({ step: 'member_approve', revision: request.revision }, 409);
        const denied = await run('member_check');
        assert.deepEqual(denied.member, { phase: 'pending', subscribed: false, blocked: 'new' });
        assert.deepEqual(denied.http, before.http);
        const approved = await run('member_approve');
        assert.deepEqual(approved.member, { phase: 'approved', subscribed: true, blocked: null });
        assert.deepEqual(approved.http, before.http);
        const joined = await member.devices();
        assert.equal(joined.devices[0].role, 'member');
        assert.equal(joined.devices[0].id, first.device_id);
        assert.ok(joined.access[0].approved && joined.access[0].id === pending.id);
        assert.deepEqual(joined.recent_commands, []);
        if (run === step) {
            for (const action of ['member_apply', 'member_approve', 'member_reject', 'member_check', 'reset']) await step(action, 409);
        }
        const opened = await run('member_open');
        assert.equal(opened.requester, 'member');
        assert.equal(opened.http.outcome, 'window_visible');
        assert.ok(opened.starts === 1 && opened.acknowledged && opened.http.observed_at_ms > 0);
        assert.deepEqual(opened.http, opened.subscription);
        assert.deepEqual(opened.http, await member.command(opened.http.id, oldMemberPhone));
        await assert.rejects(owner.command(opened.http.id, old.phone), { status: 404 });
        assert.deepEqual((await run('retry')).http, opened.http);
        const disconnected = await run('disconnect');
        assert.deepEqual(disconnected.member, approved.member);
        if (run === step) await step('member_revoke', 409);
        const replay = await run('retry');
        assert.ok(replay.offline.replayed && replay.starts === 1);
        assert.deepEqual(replay.http, opened.http);
        await run('reconnect');
        const revoked = await run('member_revoke');
        assert.deepEqual(revoked.member, { phase: 'revoked', subscribed: false, blocked: null });
        assert.ok(!revoked.submitted && !revoked.http && !revoked.subscription && !revoked.requester);
        if (run === step) {
            for (const action of ['member_revoke', 'member_open', 'retry']) await step(action, 409);
        }
        const blocked = await run('member_check');
        assert.deepEqual(blocked.member, { phase: 'revoked', subscribed: false, blocked: 'new_and_saved' });
        const removed = await member.devices();
        assert.deepEqual([...removed.devices, ...removed.access, ...removed.recent_commands], []);
        assert.ok((await member.controllers(oldMemberPhone)).current_id);
        const controlled = await run('minimize');
        assert.equal(controlled.requester, 'owner');
        assert.equal(controlled.http.outcome, 'window_minimized');
        assert.deepEqual(controlled.http, controlled.subscription);
        assert.deepEqual(controlled.http, await owner.command(controlled.http.id, old.phone));
        assert.deepEqual(controlled.member, blocked.member);
        assert.deepEqual(await peer.devices(), kept);
        await checkSingleStart(opened.http.id);
        await checkSingleStart(controlled.http.id);
        const { attempts } = await tools.read('/attempts');
        check(attempts);
        assert.equal(attempts.filter(a => a.command_id === opened.http.id && a.http === 202).length, 3);
        assert.equal(attempts.filter(a => a.http === 404).length, 3);
        await run('lock');
        await run('occupy');
        await run('delay_results');
        console.log('PASS: Member rejection, reapplication, approval, single Start across offline retry, revocation, denied new/read/retry, live subscription removal and Owner control');
    }
    if (process.env.LINK_ADMIN_BROWSER) {
        const { virtualPcInBrowser } = await import('./admin-browser.mjs');
        await virtualPcInBrowser({ base, admin, pending, completed, checkConnection, checkControls, checkDelay, checkMember, check });
    } else {
        await step('issue');
        await step('apply');
        await pending();
        const registered = await step('approve');
        await send({ step: 'minimize', revision: registered.revision }, 403, admin.token);
        for (const action of [...conditions, ...sharing]) await send({ step: action, revision: registered.revision }, 403, admin.token);
        await step('unlock', 409);
        await step('release', 409);
        await step('immediate_results', 409);
        await step('reconnect_monitor', 409);
        await step('open');
        await send({ step: 'open', revision: registered.revision }, 409);
        await step('retry');
        await completed();
        await send({ step: 'disconnect', revision: first.revision }, 403, admin.token);
        await step('offline_open', 409);
        await step('reconnect', 409);
        const offline = await step('disconnect');
        assert.deepEqual(offline.offline, { rejected: false, replayed: false });
        await send({ step: 'reconnect', revision: first.revision }, 409);
        await step('disconnect', 409);
        for (const action of [...commands, ...conditions, ...sharing]) await step(action, 409);
        await step('offline_open');
        await step('retry');
        await checkConnection(false);
        await step('reconnect');
        await step('retry');
        await checkConnection(true);
        await checkControls(step);
        await step('lock', 409);
        await step('occupy', 409);
        await step('disconnect_monitor', 409);
        await send({ step: 'reconnect_monitor', revision: first.revision }, 409);
        await send({ step: 'unlock', revision: first.revision }, 409);
        await checkDelay(step);
        await checkMember(step);
        const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
        try {
            db.exec("CREATE TRIGGER hold_virtual BEFORE DELETE ON registrations BEGIN SELECT RAISE(ABORT,'test'); END");
            await step('reset', 503);
            const partial = await read();
            assert.ok(partial.reset_pending && partial.online && partial.device_id === first.device_id);
            await step('retry', 409);
            await step('device_status', 409);
            await step('disconnect', 409);
            await step('reconnect_monitor', 409);
            await step('release', 409);
            await step('immediate_results', 409);
            await step('member_apply', 409);
            assert.equal((await owner.controllers(old.phone)).current_id, null);
            assert.equal((await member.controllers(oldMemberPhone)).current_id, null);
            db.exec('DROP TRIGGER hold_virtual');
        } finally { db.close(); }
        const replacement = trial.credentials();
        await step('reset');
        assert.ok(replacement.phone === trial.credentials().phone && replacement.memberPhone === trial.credentials().memberPhone);
        console.log('PASS: failed unlink resumed without rotating either phone credential twice');
    }
    assert.equal((await read()).phase, 'empty');
    assert.equal((await read()).conditions, null);
    assert.equal((await read()).member, null);
    assert.ok(oldMemberPhone !== trial.credentials().memberPhone);
    // Member applications and both OTP confirmations share the ten-second approval limit.
    await delay(10100);
    await send({ step: 'reset', revision: first.revision }, 409);
    assert.deepEqual(await peer.devices(), kept);
    assert.ok((await peer.controllers(peerPhone)).current_id);
    assert.deepEqual((await owner.devices()).devices, []);
    assert.equal((await member.controllers(oldMemberPhone)).current_id, null);
    assert.ok((await member.controllers(trial.credentials().memberPhone)).current_id);
    await assert.rejects(owner.previewAccess(originalQr, old.phone), { status: 404 });
    await assert.rejects(owner.command(first.http.id), { status: 404 });
    await step('issue');
    const fresh = trial.credentials();
    assert.ok(fresh.qr !== originalQr && fresh.credential !== old.credential && fresh.phone !== old.phone);
    await assert.rejects(owner.previewAccess(fresh.qr, old.phone), { status: 403 });
    await step('apply');
    const next = await step('approve');
    assert.ok(next.online && next.device_id !== first.device_id && !next.submitted && !next.starts);
    assert.deepEqual(next.conditions, { locked: false, occupied: false, delay_ms: 0 });
    assert.equal(next.retried_while_running, false);
    assert.equal(next.monitor, 'connected');
    assert.equal(next.action, null);
    assert.equal(next.http, null);
    assert.equal(next.subscription, null);
    assert.deepEqual((await owner.devices()).recent_commands, []);
    await assert.rejects(once(agentSocket(origin, old.credential, next.device_id, 4), 'open'), /401/);
    await assert.rejects(owner.openLauncher(next.device_id, randomUUID(), old.phone), { status: 403 });
    await step('disconnect');
    const probe = await step('offline_open');
    assert.deepEqual(probe.offline, { rejected: true, replayed: false });
    assert.ok(!probe.submitted && !probe.starts && !trial.credentials().requestKey);
    await step('retry', 409);
    await step('open', 409);
    const resumed = await step('reconnect');
    assert.ok(resumed.online && !resumed.offline && resumed.device_id === next.device_id);
    assert.equal(resumed.launcher, 'tray');
    assert.equal(resumed.monitor, 'connected');
    const tray = await step('launcher_status');
    assert.equal(tray.http.outcome, 'window_tray');
    assert.deepEqual(tray.http, tray.subscription);
    assert.deepEqual((await step('open')).http.device_id, next.device_id);
    await assert.rejects(member.openLauncher(next.device_id, randomUUID(), oldMemberPhone), { status: 403 });
    const another = await dropAppReply('member_apply');
    assert.equal(another.member.phase, 'pending');
    await dropAppReply('member_approve');
    assert.equal((await step('member_open')).http.device_id, next.device_id);
    const ownerResult = await step('maximize');
    assert.equal(ownerResult.requester, 'owner');
    await dropAppReply('member_revoke');
    assert.equal((await step('member_check')).member.blocked, 'new_and_saved');
    assert.deepEqual((await step('retry')).http, ownerResult.http);
    console.log('PASS: lost application, approval and revocation replies recovered from both subscriptions, Owner retry preserved');
    assert.deepEqual(await peer.devices(), kept);
    const db = new DatabaseSync(join(scratch, 'link.sqlite3.diagnostics'), { readOnly: true });
    try { check(db.prepare('SELECT * FROM events').all()); } finally { db.close(); }
    console.log('PASS: private reset, peer preserved, previous QR, Agent and phone denied, fresh registration and command');
}
