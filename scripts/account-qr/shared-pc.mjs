import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { waitFor } from '../processes.mjs';

export async function checkSharedPc({ origin, app, other, launcher, rejected, restart }) {
    const [owner, member, stranger] = [app, other, launcher].map(user => createLinkClient(origin, () => user));
    if (process.argv.includes('--shared-agent')) {
        const { checkAgent } = await import('./shared-agent.mjs');
        return checkAgent({ origin, owner, member, app, other });
    }
    let credential;
    async function pc(path = '', body, status = 200) {
        const res = await fetch(origin + '/v1/pc' + path, {
            method: body ? 'POST' : 'GET', redirect: 'error',
            headers: { 'Content-Type': 'application/json', ...(credential && { Authorization: 'Bearer ' + credential }) },
            body: JSON.stringify(body),
        });
        assert.equal(res.status, status, 'Agent ' + path);
        if (status !== 204) return res.json();
    }
    const name = '연습실 PC';
    let device_id = null;
    const issue = async () => (await pc('/qr', { name, device_id })).qr;
    await pc('', undefined, 401);
    credential = (await pc('/enroll', {}, 201)).agent_token;
    assert.equal((await pc()).device_id, null);
    const cancelled = await issue();
    await pc('/cancel', { qr: cancelled }, 204);
    await assert.rejects(owner.previewAccess(cancelled), { status: 404 });
    const qr = await issue();
    await assert.rejects(owner.previewFirstPc(qr), /Invalid/);
    const claim = await owner.previewAccess(qr);
    const a = claim.controller_token;
    assert.equal(claim.intent, 'claim');
    await assert.rejects(stranger.requestAccess(qr, a), { status: 404 });
    assert.equal((await owner.requestAccess(qr, a)).state, 'awaiting_pc');
    await assert.rejects(member.previewAccess(qr), { status: 404 });
    const pending = await pc();
    assert.equal(pending.applicant_hint, 'on****@example.com');
    assert.equal(pending.device_id, null);
    assert.equal((await owner.devices()).devices.length, 0);
    const confirm = { claim_id: pending.claim_id };
    await pc('/confirm', { claim_id: randomUUID() }, 404);
    rejected.set(app.access_token, 'error-expired-access-token');
    await pc('/confirm', confirm, 401);
    rejected.clear();
    const attempts = await Promise.all([0, 1].map(() => fetch(origin + '/v1/pc/confirm', {
        method: 'POST', headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json' },
        body: JSON.stringify(confirm),
    })));
    assert.deepEqual(attempts.map(result => result.status).sort(), [200, 404]);
    const registered = await attempts.find(result => result.ok).json();
    device_id = registered.device_id;
    assert.ok(device_id);
    assert.equal(registered.owner_hint, pending.applicant_hint);
    await restart();
    assert.equal((await pc()).device_id, device_id);
    assert.equal((await owner.devices()).devices[0].role, 'owner');
    await pc('/qr', { name, device_id: null }, 409);
    const share = await issue();
    assert.equal((await owner.previewAccess(share, a)).intent, 'owner');
    await assert.rejects(owner.previewAccess(share), { status: 403 });
    const invitation = await member.previewAccess(share);
    assert.equal(invitation.intent, 'request');
    assert.equal(invitation.owner_hint, registered.owner_hint);
    const b = invitation.controller_token;
    assert.equal((await member.requestAccess(share, b)).state, 'pending');
    await assert.rejects(member.requestAccess(share, b), { status: 404 });
    const repeat = await issue();
    assert.equal((await member.previewAccess(repeat, b)).intent, 'pending');
    assert.equal((await member.devices()).devices.length, 0);
    assert.equal((await stranger.devices()).access.length, 0);
    const first = (await owner.devices()).access[0];
    assert.equal(first.applicant_hint, 'tw****@example.com');
    assert.equal(first.can_manage, true);
    await assert.rejects(member.openLauncher(device_id, randomUUID(), b), { status: 404 });
    await assert.rejects(member.decideAccess(first.id, 'approve', b), { status: 404 });
    await assert.rejects(stranger.decideAccess(first.id, 'approve', a), { status: 403 });
    await owner.decideAccess(first.id, 'reject', a);
    assert.equal((await member.devices()).access.length, 0);
    assert.equal((await member.previewAccess(repeat, b)).intent, 'request');
    await member.requestAccess(repeat, b);
    await restart();
    const second = (await owner.devices()).access[0];
    assert.notEqual(first.id, second.id);
    await assert.rejects(owner.decideAccess(first.id, 'approve', a), { status: 404 });
    let snapshot;
    const unsubscribe = member.subscribe(s => { snapshot = s; });
    const ws = new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
        headers: { Authorization: 'Bearer ' + credential }, handshakeTimeout: 5000,
    });
    const frames = [];
    ws.on('message', data => frames.push(JSON.parse(data)));
    const send = data => ws.send(JSON.stringify(data));
    try {
        await once(ws, 'open');
        send({ type: 'hello', mode: 'launcher', version: 4 });
        await waitFor(() => snapshot?.access[0]?.approved === false, 'pending on member socket');
        await owner.decideAccess(second.id, 'approve', a);
        await waitFor(() => snapshot?.devices[0]?.online, 'live approval');
        assert.equal(snapshot.devices[0].role, 'member');
        assert.equal((await member.previewAccess(await issue(), b)).intent, 'member');
        send({ type: 'launcher_status', state: 'tray', observed_at_ms: Date.now() });
        await waitFor(() => snapshot?.devices[0]?.launcher?.state === 'tray', 'shared observation');
        const key = randomUUID();
        const { id: command_id } = await member.openLauncher(device_id, key, b);
        await waitFor(() => frames.length, 'offer');
        assert.equal(frames.shift().command_id, command_id);
        await assert.rejects(owner.openLauncher(device_id, key, a), { code: 'command_in_progress' });
        send({ type: 'received', command_id });
        await waitFor(() => frames.length, 'start');
        assert.equal(frames.shift().type, 'start');
        send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
        await waitFor(() => frames.length, 'result ack');
        assert.equal(frames.shift().type, 'result_ack');
        await waitFor(() => snapshot.recent_commands[0]?.outcome === 'window_visible', 'member result');
        assert.equal((await member.openLauncher(device_id, key, b)).id, command_id);
        await assert.rejects(owner.command(command_id), { status: 404 });
        assert.equal((await owner.devices()).recent_commands.length, 0);
        const next = await member.openLauncher(device_id, randomUUID(), b);
        await waitFor(() => frames.length, 'second offer');
        assert.equal(frames.shift().command_id, next.id);
        await owner.decideAccess(second.id, 'revoke', a);
        await waitFor(() => snapshot?.devices.length === 0, 'revoked subscription');
        assert.equal(snapshot.recent_commands.length, 0);
        await assert.rejects(member.command(command_id), { status: 404 });
        await assert.rejects(member.openLauncher(device_id, key, b), { status: 404 });
        const renewed = await issue();
        assert.equal((await member.previewAccess(renewed, b)).intent, 'request');
        await member.requestAccess(renewed, b);
        const replacement = (await owner.devices()).access[0];
        await owner.decideAccess(replacement.id, 'approve', a);
        await waitFor(() => snapshot?.devices[0]?.online, 'reapproved');
        // A later grant must not authorize the previous membership's outstanding offer.
        const closed = once(ws, 'close');
        send({ type: 'received', command_id: next.id });
        await closed;
        assert.deepEqual(frames, []);
        assert.equal((await owner.devices()).devices[0].role, 'owner');
        console.log('PASS: PC owner confirmation, member approval/rejection/revocation before start, three accounts, restart, scoped subscriptions and commands');
    } finally {
        unsubscribe();
        ws.terminate();
    }
}
