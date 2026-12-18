import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createSharedAccountClient } from '../../packages/mobile-client/src/index.ts';

export async function until(read, label, ms = 30000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
        const value = await read();
        if (value) return value;
        await delay(100);
    }
    throw Error('Timeout: ' + label);
}

function watch(client) {
    let snapshot;
    const stop = client.subscribe(value => { snapshot = value; }, state => {
        if (state !== 'live') snapshot = undefined;
    });
    return { read: () => snapshot, stop };
}

function empty(value) {
    assert.equal(value.devices.length, 0);
    assert.equal(value.access?.length, 0);
    assert.equal(value.recent_commands.length, 0);
}

// No previews, registration or control requests on the installation reserved for the real phone.
export async function checkPublic(origin, login, log = console.log) {
    const app = createSharedAccountClient(origin, login);
    empty(await app.devices());
    for (let n = 0; n < 2; n++) {
        const stream = watch(app);
        try { empty(await until(stream.read, 'public snapshot', 15000)); }
        finally { stream.stop(); }
    }
    log('PASS public HTTPS devices, WSS subscribe and resubscribe; empty shared account');
}

async function limited(run) {
    try { return await run(); }
    catch (error) {
        if (error.status !== 429 || !(error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 10)) throw error;
        await delay(1000 * error.retryAfterSeconds + 100);
        return run();
    }
}

function controls(client, stream, device, token, windows, log) {
    const id = device.id;
    const current = () => stream.read()?.devices.find(pc => pc.id === id);
    const send = (action, key) => limited(() => client.sendCommand(id, action, key, token));
    async function finish(command) {
        const result = await until(() => stream.read()?.recent_commands.find(c => c.id === command.id &&
            ['failed', 'succeeded', 'expired', 'unknown'].includes(c.state)), command.action, 50000);
        const saved = await client.command(command.id);
        assert.deepEqual(saved, result);
        assert.equal(result.device_id, id);
        assert.equal(result.action, command.action);
        log(result.action, result.id, result.state, result.outcome, result.observed_at_ms);
        assert.equal(result.state, 'succeeded');
        assert.ok(Number.isSafeInteger(result.observed_at_ms) && result.observed_at_ms > 0);
        return result;
    }
    async function check(action, key = randomUUID()) {
        const result = await finish(await send(action, key));
        assert.equal(result.action, action);
        if (action === 'device.status') {
            assert.match(result.outcome, /^device_(connected|disconnected|reachable|unreachable|not_configured)$/);
            await until(() => current()?.monitor?.state === result.outcome.slice(7), 'matching equipment state', 16000);
        } else {
            const win = await windows.observe();
            if (action === 'launcher.open') {
                assert.equal(result.outcome, 'window_visible');
                assert.ok(['normal', 'maximized'].includes(win.state));
            } else {
                assert.equal(result.outcome, 'window_' + win.state);
                if (action === 'launcher.minimize') assert.equal(win.state, 'minimized');
                if (action === 'launcher.maximize') assert.equal(win.state, 'maximized');
            }
            await until(() => current()?.launcher?.state === win.state, 'matching window state');
        }
        return result;
    }
    return { current, send, finish, check };
}

export async function verifyControls(client, stream, device, token, windows, log = console.log) {
    const id = device.id;
    const { current, send, finish, check } = controls(client, stream, device, token, windows, log);
    await assert.rejects(client.openLauncher(id, randomUUID()), { status: 403 });
    await assert.rejects(client.openLauncher(id, randomUUID(), 'invalid'), { status: 403 });
    await assert.rejects(client.decideAccess(randomUUID(), 'approve', 'invalid'), { status: 403 });
    await assert.rejects(client.decideAccess(randomUUID(), 'approve', token), { status: 404 });
    log('PASS missing/incorrect controller, unknown approval request');
    const key = randomUUID();
    const opened = await check('launcher.open', key);
    await check('launcher.minimize');
    await check('launcher.maximize');
    await check('launcher.status');
    await check('device.status');
    const original = await windows.observe();
    await windows.disconnect();
    await until(() => current()?.online === false, 'Agent offline');
    assert.equal((await send('launcher.open', key)).id, opened.id);
    await assert.rejects(send('launcher.open', randomUUID()), { code: 'device_offline' });
    await windows.reconnect();
    await until(() => current()?.online && current()?.launcher?.state === original.state, 'Agent reconnect');
    assert.equal(current().role, 'owner');
    assert.deepEqual(await windows.observe(), original);
    log('PASS same Agent installation, offline retry and reconnect');
    await check('launcher.status');

    // A different action is allowed to race with a refresh but must never be silently dropped.
    const sample = await send('device.status', randomUUID());
    const minimize = randomUUID();
    let busy = false;
    const action = await send('launcher.minimize', minimize).catch(error => {
        if (error.code !== 'command_in_progress') throw error;
        busy = true;
    });
    const sampled = await finish(sample);
    assert.match(sampled.outcome, /^device_/);
    if (busy) await check('launcher.minimize', minimize);
    else assert.equal((await finish(action)).outcome, 'window_minimized');
    assert.equal((await windows.observe()).state, 'minimized');
    log('PASS equipment query with minimize', busy ? 'explicit busy then retry' : 'accepted');
    await check('launcher.open');
    await windows.exit(original.pid);
    await until(() => current()?.online && current().launcher?.state === 'unknown' &&
        current().monitor?.state === 'unknown', 'Agent online after launcher exit');
    assert.equal((await windows.observe()).state, 'stopped');

    const coldKey = randomUUID();
    const cold = await send('launcher.open', coldKey);
    const replay = await send('launcher.open', coldKey);
    assert.equal(cold.id, replay.id);
    assert.equal((await finish(cold)).outcome, 'window_visible');
    const next = await windows.observe();
    assert.notEqual(next.pid, original.pid);
    assert.ok(['normal', 'maximized'].includes(next.state));
    assert.equal((await send('launcher.open', coldKey)).id, cold.id);
    await windows.home(next.pid);
    assert.equal((await windows.observe()).pid, next.pid);
    log('PASS cold start, same command before and after completion, one Debug PID');
    await check('launcher.status');
}

async function checkSharing(owner, stream, pc, token, windows, member, hint, log) {
    let feed = watch(member);
    let phone;
    const mine = () => feed.read()?.devices.find(d => d.id === pc.id);
    const role = () => stream.read()?.access.find(a => a.device_id === pc.id);
    const denied = { status: 404, code: 'not_found' };
    const blocked = (action, key = randomUUID()) =>
        assert.rejects(limited(() => member.sendCommand(pc.id, action, key, phone)), denied);
    async function apply() {
        const invite = await windows.share();
        const scan = await limited(() => member.previewAccess(invite, phone));
        assert.ok(scan.intent === 'request' && scan.device_id === pc.id && scan.name === pc.name &&
            scan.owner_hint === pc.owner_hint);
        if (phone) assert.equal(scan.controller_token, null);
        else phone = scan.controller_token;
        assert.ok(phone);
        assert.equal((await limited(() => member.requestAccess(invite, phone))).state, 'pending');
        const pending = await until(role, 'new Member application');
        assert.ok(pending.can_manage && !pending.approved && pending.applicant_hint === hint &&
            pending.name === pc.name && pending.owner_hint === pc.owner_hint);
        await until(() => feed.read()?.access[0]?.id === pending.id, 'pending on Member subscription');
        const ownRequest = await member.devices();
        assert.equal(ownRequest.devices.length, 0);
        assert.equal(ownRequest.recent_commands.length, 0);
        assert.deepEqual(ownRequest.access, [{ ...pending, can_manage: false }]);
        assert.deepEqual(feed.read(), ownRequest);
        await blocked('launcher.status');
        await blocked('launcher.open');
        return pending.id;
    }
    async function verifyRevoked(command, key) {
        empty(await member.devices());
        await assert.rejects(member.command(command.id), denied);
        await blocked(command.action, key);
        await blocked('launcher.status');
        await blocked('device.status');
        await blocked('launcher.minimize');
        await blocked('launcher.open');
    }
    try {
        empty(await until(feed.read, 'initial Member subscription'));
        const rejected = await apply();
        await assert.rejects(member.decideAccess(rejected, 'approve', phone), denied);
        await owner.decideAccess(rejected, 'reject', token);
        await until(() => stream.read()?.access.length === 0 && feed.read()?.access.length === 0, 'rejection');
        empty(await member.devices());
        await blocked('launcher.open');
        log('PASS pending status, control and self-approval rejected (404), request removed on both feeds');
        const approved = await apply();
        assert.notEqual(approved, rejected);
        await assert.rejects(owner.decideAccess(rejected, 'approve', token), denied);
        await owner.decideAccess(approved, 'approve', token);
        await until(() => role()?.approved && mine()?.online && mine().role === 'member', 'Member approved');
        assert.deepEqual(feed.read().access, [{ ...role(), can_manage: false }]);
        await assert.rejects(member.decideAccess(approved, 'revoke', phone), denied);
        await assert.rejects(limited(() => member.openLauncher(pc.id, randomUUID(), token)),
            { status: 403, code: 'controller_required' });
        log('PASS new application, stale approval rejected (404), Member approved without management rights, wrong controller rejected (403)');
        const { check } = controls(member, feed, pc, phone, windows, log);
        await check('launcher.open');
        await check('launcher.minimize');
        await check('launcher.maximize');
        const key = randomUUID();
        const command = await check('launcher.status', key);
        await check('device.status');
        await assert.rejects(owner.command(command.id), denied);
        assert.equal((await owner.devices()).recent_commands.length, 0);
        log('PASS Member controls and private command history');
        await owner.decideAccess(approved, 'revoke', token);
        await until(() => feed.read()?.devices.length === 0 && stream.read()?.access.length === 0, 'revoked list');
        empty(feed.read());
        await verifyRevoked(command, key);
        log('PASS revoked HTTP and WSS cleared, result, replay, fresh status and controls rejected (404)');
        await windows.disconnect();
        await until(() => stream.read()?.devices[0]?.online === false, 'offline after revoke');
        await windows.reconnect();
        await until(() => stream.read()?.devices[0]?.online, 'same Owner after reconnect');
        const restored = stream.read().devices[0];
        assert.equal(restored.id, pc.id);
        assert.equal(restored.role, 'owner');
        feed.stop();
        feed = watch(member);
        empty(await until(feed.read, 'fresh Member subscription after revoke'));
        const status = await controls(owner, stream, pc, token, windows, log).check('launcher.status');
        await assert.rejects(member.command(status.id), denied);
        await verifyRevoked(command, key);
        empty(feed.read());
        log('PASS same Owner controls after Agent reconnect, Member still blocked (404) on fresh subscription and HTTP');
    } finally { feed.stop(); }
}

export async function checkIsolated(qa, login, windows, log = console.log, second) {
    if (!/^https:\/\/127\.0\.0\.1:\d+$/.test(qa.origin)) throw Error('Expected the private tunnel');
    const client = qa.client(login);
    empty(await client.devices());
    const stream = watch(client);
    try {
        empty(await until(stream.read, 'initial isolated snapshot'));
        await windows.start();
        log('PASS isolated Agent and signed-in Debug settings');
        const { qr, name } = await windows.issue();
        const preview = await client.previewAccess(qr);
        assert.equal(preview.intent, 'claim');
        assert.ok(preview.name === name && preview.device_id === null && preview.controller_token);
        const token = preview.controller_token;
        assert.equal((await client.requestAccess(qr, token)).state, 'awaiting_pc');
        empty(await client.devices());
        log('PASS Owner application waiting for PC confirmation');
        await windows.confirm();
        const device = await until(() => stream.read()?.devices.find(d => d.name === name && d.online), 'online owner');
        assert.equal(device.role, 'owner');
        assert.equal(device.mode, 'launcher');
        assert.equal((await client.devices()).devices[0].id, device.id);
        await assert.rejects(client.previewAccess(qr, token), { status: 404 });
        log('PASS confirmed Owner, Agent online, consumed QR rejected');
        if (second) await checkSharing(client, stream, device, token, windows, qa.client(second.login), second.hint, log);
        else await verifyControls(client, stream, device, token, windows, log);
    } finally {
        stream.stop();
        await windows.restore();
    }
}
