import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { waitFor } from '../processes.mjs';

const revoked = 'error-expired-access-token';

// Only the Node account server can revoke a login during a request.
export async function checkRegistration({ origin, app, launcher, other, rejected, restart }) {
    const phone = createLinkClient(origin, () => app);
    const stranger = createLinkClient(origin, () => other);
    const pc = createLinkClient(origin, () => launcher);
    const name = '연습실 PC';
    async function post(path, data, status = 200) {
        const response = await fetch(origin + '/v1/first-pc' + path, {
            method: 'POST', redirect: 'error', headers: {
                Authorization: 'Bearer ' + launcher.access_token,
                'Client-Id': launcher.client_id, 'Content-Type': 'application/json',
            }, body: JSON.stringify(data),
        });
        assert.equal(response.status, status);
        if (status !== 204) return response.json();
    }

    await assert.rejects(phone.approvePairing(name, 'ABCDEF123456'), { status: 404 });
    await assert.rejects(phone.previewFirstPc('https://example.org'), /Invalid Link/);
    const cancelled = await post('', { name });
    await phone.previewFirstPc(cancelled.qr);
    await post('/cancel', { qr: cancelled.qr }, 204);
    await assert.rejects(phone.previewFirstPc(cancelled.qr), { status: 404 });
    if (rejected) {
        const stale = await post('', { name });
        const first = await phone.previewFirstPc(stale.qr);
        rejected.set(launcher.access_token, revoked);
        await assert.rejects(phone.confirmFirstPc(stale.qr, first.controller_token), { code: 'launcher_session_changed' });
        rejected.clear();
        await assert.rejects(phone.confirmFirstPc(stale.qr, first.controller_token), { status: 404 });
        assert.equal((await phone.controllerStatus(first.controller_token)).device_id, null);
        assert.deepEqual((await phone.devices()).devices, []);
    }
    const pending = await post('', { name });
    const unconfirmed = await phone.previewFirstPc(pending.qr);
    await restart();
    await assert.rejects(phone.confirmFirstPc(pending.qr, unconfirmed.controller_token), { status: 404 });
    assert.deepEqual((await phone.devices()).devices, []);

    const replaced = await post('', { name });
    const { qr, agent_token, expires_in } = await post('', { name });
    assert.equal(expires_in, 300);
    assert.ok(!qr.includes(agent_token) && !qr.includes(launcher.access_token));
    await assert.rejects(phone.previewFirstPc(replaced.qr), { status: 404 });
    await assert.rejects(stranger.previewFirstPc(qr), { status: 404 });
    await assert.rejects(pc.previewFirstPc(qr), { status: 403 });
    const preview = await phone.previewFirstPc(qr);
    assert.equal(preview.name, name);
    const token = preview.controller_token;
    assert.ok(token && token !== agent_token);
    assert.deepEqual((await phone.devices()).devices, []);
    assert.equal((await post('/status', { agent_token })).device_id, null);
    assert.equal((await phone.controllerStatus(token)).device_id, null);
    await assert.rejects(pc.confirmFirstPc(qr, token), { status: 404 });
    if (rejected) {
        rejected.set(app.access_token, revoked);
        await assert.rejects(phone.confirmFirstPc(qr, token), { status: 401 });
        rejected.clear();
    }
    const attempts = await Promise.allSettled([phone.confirmFirstPc(qr, token), phone.confirmFirstPc(qr, token)]);
    assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
    assert.equal(attempts.find(a => a.status === 'rejected').reason.status, 404);
    const id = attempts.find(a => a.status === 'fulfilled').value.default_device_id;
    assert.ok(id);
    await assert.rejects(phone.previewFirstPc(qr), { status: 404 });
    await post('', { name }, 409);
    await restart();
    assert.equal((await post('/status', { agent_token })).device_id, id);
    assert.equal((await phone.controllerStatus(token)).device_id, id);
    assert.equal((await stranger.controllerStatus(token)).device_id, null);
    assert.deepEqual((await stranger.devices()).devices, []);
    assert.deepEqual((await phone.devices()).devices.map(d => [d.id, d.mode, d.online]), [[id, 'launcher', false]]);
    await assert.rejects(phone.openLauncher(id, randomUUID()), { status: 403 });
    await assert.rejects(phone.openLauncher(id, randomUUID(), agent_token), { status: 403 });
    await assert.rejects(stranger.openLauncher(id, randomUUID(), token), { status: 403 });
    await assert.rejects(phone.openLauncher(id, randomUUID(), token), { code: 'device_offline' });
    console.log('PASS: QR cancellation, owner and session checks, single confirmation, restart and role isolation');

    function connect(login) {
        return new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
            headers: {
                Authorization: 'Bearer ' + agent_token, 'Client-Id': login.client_id,
                'Link-Account-Token': login.access_token,
            }, handshakeTimeout: 5000,
        });
    }
    await assert.rejects(once(connect(other), 'open'), /401/);
    return { phone, stranger, pc, connect, id, token };
}

export async function checkFirstPc(options) {
    const { app, launcher, rejected } = options;
    const { phone, stranger, pc, connect, id, token } = await checkRegistration(options);
    let snapshot;
    const stop = phone.subscribe(value => { snapshot = value; });
    try {
        await checkMonitor({ phone, stranger, launcher, connect, id, token, rejected, revoked,
            current: () => snapshot });
        for (const logout of [null, app, launcher]) {
            const ws = connect(launcher);
            const frames = [];
            ws.on('message', data => frames.push(JSON.parse(data)));
            const send = data => ws.send(JSON.stringify(data));
            try {
                await once(ws, 'open');
                send({ type: 'hello', mode: 'launcher', version: 1 });
                await waitFor(() => snapshot?.devices[0]?.online, 'registered launcher online');
                assert.equal(snapshot.devices[0].monitor, null);
                const key = randomUUID();
                const { id: command_id } = await phone.openLauncher(id, key, token);
                await waitFor(() => frames.length, 'offer');
                assert.deepEqual(frames.shift(), { type: 'offer', command_id, action: 'launcher.open' });
                if (logout) rejected.set(logout.access_token, revoked);
                send({ type: 'received', command_id });
                if (logout) {
                    await waitFor(() => ws.readyState === WebSocket.CLOSED, 'reject stale grant');
                    assert.deepEqual(frames, []);
                    const remaining = logout === app ? pc : phone;
                    assert.equal((await remaining.command(command_id)).outcome, 'disconnected_before_start');
                } else {
                    await waitFor(() => frames.length, 'start');
                    const start = frames.shift();
                    assert.equal(start.type, 'start');
                    assert.equal(start.command_id, command_id);
                    send({ type: 'started', command_id });
                    send({ type: 'finished', command_id, result: { kind: 'occupancy_unknown' } });
                    await waitFor(() => frames.length, 'ack');
                    assert.deepEqual(frames.shift(), { type: 'result_ack', command_id });
                    const result = await waitFor(() => snapshot.recent_commands.find(c =>
                        c.id === command_id && c.state === 'failed'), 'result');
                    assert.equal(result.outcome, 'occupancy_unknown');
                    assert.deepEqual(await phone.openLauncher(id, key, token), result);
                    rejected.set(launcher.access_token, revoked);
                    await assert.rejects(phone.openLauncher(id, randomUUID(), token), { code: 'launcher_session_changed' });
                    assert.deepEqual(await phone.openLauncher(id, key, token), result);
                }
            } finally {
                rejected.clear();
                ws.terminate();
            }
            await waitFor(() => snapshot?.devices[0]?.online === false, 'launcher offline');
        }
    } finally {
        stop();
    }
    console.log('PASS: mock WSS launcher, command/result replay, phone and launcher logout before start');

}

async function checkMonitor({ phone, stranger, launcher, connect, id, token, rejected, revoked, current }) {
    const device = () => current()?.devices.find(pc => pc.id === id);
    const expectState = state => waitFor(() => device()?.monitor?.state === state, 'monitor ' + state);
    const offline = async () => {
        await waitFor(() => device()?.online === false, 'monitor offline');
        assert.equal(device().monitor, null);
    };
    async function open(version) {
        const ws = connect(launcher);
        const frames = [];
        ws.on('message', data => frames.push(JSON.parse(data)));
        const send = frame => ws.send(JSON.stringify(frame));
        const status = (state, observed_at_ms = Date.now()) => send({ type: 'monitor_status', state, observed_at_ms });
        const next = async type => {
            await waitFor(() => frames.length, type);
            const frame = frames.shift();
            assert.equal(frame.type, type);
            return frame;
        };
        await once(ws, 'open');
        send({ type: 'hello', mode: 'launcher', version });
        await waitFor(() => device()?.online, 'monitor launcher online');
        assert.equal(device().monitor, null);
        assert.ok(device().supported_actions.includes('device.status'));
        return { ws, send, status, next };
    }

    const legacy = await open(2);
    legacy.status('connected');
    await offline();
    const first = await open(3);
    let command_id;
    try {
        // Use an almost expired observation to check expiry while this PC stays online.
        first.status('connected', Date.now() - 28000);
        await expectState('connected');
        await waitFor(() => device().monitor === null, 'monitor expiry notification');
        assert.equal(device().online, true);
        first.status('not_configured');
        await expectState('not_configured');
        first.status('connected');
        await expectState('connected');
        const initial = await phone.devices();
        assert.deepEqual(initial.devices[0].monitor, device().monitor);
        assert.deepEqual(Object.keys(device().monitor).sort(), ['observed_at_ms', 'state']);
        assert.deepEqual((await stranger.devices()).devices, []);
        let restored;
        const unsubscribe = phone.subscribe(value => { restored = value; });
        try {
            await waitFor(() => restored, 'monitor resubscribe');
            assert.deepEqual(restored.devices[0].monitor, device().monitor);
        } finally { unsubscribe(); }
        first.status('disconnected');
        await expectState('disconnected');
        first.status('connected', initial.devices[0].monitor.observed_at_ms);
        first.send({ type: 'heartbeat' });
        await first.next('heartbeat_ack');
        assert.equal((await phone.devices()).devices[0].monitor.state, 'disconnected');
        assert.deepEqual(current().recent_commands, []);
        const key = randomUUID();
        const request = await phone.sendCommand(id, 'device.status', key, token);
        command_id = request.id;
        assert.deepEqual(await first.next('offer'), { type: 'offer', command_id, action: 'device.status' });
        first.send({ type: 'received', command_id });
        await first.next('start');
        first.send({ type: 'started', command_id });
        first.status('reachable');
        await expectState('reachable');
        // Disconnect before the command result is acknowledged. Its journal may replay later.
    } finally { first.ws.terminate(); }
    await offline();
    const second = await open(3);
    try {
        second.status('unknown');
        await expectState('unknown');
        second.send({ type: 'finished', command_id,
            result: { kind: 'device_connected', observed_at_ms: Date.now() - 1000 } });
        await second.next('result_ack');
        const saved = await phone.command(command_id);
        assert.equal(saved.state, 'succeeded');
        assert.equal(saved.outcome, 'device_connected');
        assert.equal((await phone.devices()).devices[0].monitor.state, 'unknown');
        second.status('unreachable');
        await expectState('unreachable');
        second.status('connected');
        await expectState('connected');
        rejected.set(launcher.access_token, revoked);
        second.send({ type: 'heartbeat' });
        await offline();
    } finally {
        rejected.clear();
        second.ws.terminate();
    }
    console.log('PASS: v2 compatibility, monitor HTTP, WSS, resubscribe, expiry, logout, session and result isolation');
}
