import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { scratch, waitFor } from '../processes.mjs';
import { pcRequest } from './pc-request.mjs';
export { pcRequest };

async function competingDecisions(left, right) {
    const results = await Promise.allSettled([left, right]);
    assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(results.find(r => r.status === 'fulfilled').value, undefined);
    assert.equal(results.find(r => r.status === 'rejected').reason.status, 404);
    return results[0].status === 'fulfilled';
}

async function loseDecisionReply(send) {
    const request = globalThis.fetch;
    const dropped = mock.method(globalThis, 'fetch', async (...args) => {
        const response = await request(...args);
        assert.equal(response.status, 204);
        throw new TypeError('simulated lost reply');
    }, { times: 1 });
    try {
        await assert.rejects(send(), /simulated lost reply/);
    } finally {
        dropped.mock.restore();
    }
}

// Delayed foreign-key validation fails at COMMIT, after the registration was deleted.
async function failUnlinkCommit(device, unlink) {
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
    try {
        db.exec('CREATE TABLE hold_pc (id TEXT REFERENCES registrations(device_id) DEFERRABLE INITIALLY DEFERRED)');
        db.prepare('INSERT INTO hold_pc VALUES (?)').run(device);
        await unlink();
        db.exec('DROP TABLE hold_pc');
    } finally {
        db.close();
    }
}

async function checkWithdrawal({ owner, member, applicant, wrongLogin, a, b, issue, pending, diagnostics }) {
    let managing, own;
    const stopOwner = owner.subscribe(s => { managing = s; });
    const stopApplicant = applicant.subscribe(s => { own = s; });
    const removed = () => own?.access.length === 0 && managing?.access.length === 1
        && managing.access[0].id === pending;
    async function apply(token) {
        const qr = await issue();
        const preview = await applicant.previewAccess(qr, token);
        assert.equal(preview.intent, 'request');
        if (token) assert.equal(preview.controller_token, null);
        token ??= preview.controller_token;
        await applicant.requestAccess(qr, token);
        const request = await waitFor(() => own?.access[0], 'pending on applicant socket');
        assert.equal(request.can_manage, false);
        assert.equal(request.approved, false);
        await waitFor(() => managing?.access.some(r => r.id === request.id && r.can_manage), 'pending on owner socket');
        return { id: request.id, device_id: request.device_id, token };
    }
    try {
        await waitFor(removed, 'other pending application');
        const { id, device_id, token } = await apply();
        await assert.rejects(wrongLogin.decideAccess(id, 'withdraw', token), { status: 401 });
        await assert.rejects(applicant.decideAccess(id, 'withdraw', b), { status: 403 });
        await assert.rejects(member.decideAccess(id, 'withdraw', b), { status: 404 });
        await assert.rejects(applicant.decideAccess(id, 'leave', token), { status: 404 });
        const preview = await diagnostics?.memberImpact(device_id, id);
        await applicant.decideAccess(id, 'withdraw', token);
        await waitFor(removed, 'withdrawal on both sockets');
        if (diagnostics) await diagnostics.checkRemovedMember(preview);
        const next = await apply(token);
        assert.notEqual(next.id, id);
        if (diagnostics) await diagnostics.missingMember(device_id, id);
        await assert.rejects(applicant.decideAccess(id, 'withdraw', token), { status: 404 });
        const withdrawn = await competingDecisions(
            applicant.decideAccess(next.id, 'withdraw', token),
            owner.decideAccess(next.id, 'approve', a),
        );
        if (!withdrawn) {
            await waitFor(() => own.access[0]?.approved && managing.access.some(r => r.id === next.id && r.approved),
                'approval won on both sockets');
            await assert.rejects(applicant.decideAccess(next.id, 'withdraw', token), { status: 404 });
            await applicant.decideAccess(next.id, 'leave', token);
        }
        await waitFor(removed, 'unrelated request preserved');
        assert.equal(own.devices.length, 0);
        console.log('PASS: self-only withdrawal, controller and login checks, stale ID and approval race');
        return token;
    } finally {
        stopOwner();
        stopApplicant();
    }
}

export function agentSocket(origin, credential, device, version, notifications = false) {
    return new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
        headers: { Authorization: 'Bearer ' + credential, ...(device && { 'Link-Device-Id': device }),
            ...(notifications && { 'Link-Policy-Notifications': '1' }),
            ...(version >= 6 && { 'Link-Protocol': String(version) }) },
        handshakeTimeout: 5000,
    });
}

export async function checkSharedPc({ origin, app, other, launcher, rejected, signedInAgain, restart, mail, admin }) {
    const [owner, member, stranger] = [app, other, launcher].map(user => createLinkClient(origin, () => user));
    if (process.argv.includes('--shared-agent')) {
        const { checkAgent } = await import('./shared-agent.mjs');
        return checkAgent({ origin, owner, member, app, other, restart });
    }
    let credential;
    let scheme = 'Bearer ';
    async function pc(path = '', body, status = 200, authorization = credential && scheme + credential) {
        return pcRequest(origin, authorization, path, body, status);
    }
    const name = '연습실 PC';
    let device_id = null;
    const issue = async () => (await pc('/qr', { name, device_id })).qr;
    await pc('', undefined, 401);
    if (process.argv.includes('--auto-setup')) {
        credential = randomBytes(32).toString('hex');
        await pc('', undefined, 401);
        scheme = 'LinkSetup ';
    } else {
        credential = (await pc('/enroll', {}, 201)).agent_token;
    }
    assert.equal((await pc()).device_id, null);
    const cancelled = await issue();
    await pc('/cancel', { qr: cancelled }, 204);
    await assert.rejects(owner.previewAccess(cancelled), { status: 404 });
    const qr = await issue();
    await assert.rejects(owner.previewFirstPc(qr), /Invalid/);
    const claim = await owner.previewAccess(qr, undefined, mail ? 'Original' : undefined);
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
    if (scheme === 'LinkSetup ') {
        scheme = 'Bearer ';
        await pc('', undefined, 401);
        await pc('/confirm', confirm, 401);
        scheme = 'LinkSetup ';
    }
    const attempts = await Promise.all([0, 1].map(() => fetch(origin + '/v1/pc/confirm', {
        method: 'POST', headers: { Authorization: scheme + credential, 'Content-Type': 'application/json' },
        body: JSON.stringify(confirm),
    })));
    assert.deepEqual(attempts.map(result => result.status).sort(), [200, 404]);
    const registered = await attempts.find(result => result.ok).json();
    device_id = registered.device_id;
    assert.ok(device_id);
    assert.equal(registered.owner_hint, pending.applicant_hint);
    await restart();
    assert.equal((await pc()).device_id, device_id);
    if (scheme === 'LinkSetup ') {
        await pc('/qr', { name, device_id }, 409);
        scheme = 'Bearer ';
        assert.equal((await pc()).device_id, device_id);
        console.log('PASS: pending PC was committed only after QR approval and recovered after restart');
    }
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
    const diagnostics = admin && (await import('./admin.mjs')).diagnostics(admin, origin);
    if (mail) {
        await owner.decideAccess(second.id, 'approve', a);
        return mail.check({ origin, owner, member, a, b, device_id, credential, issue, restart, access: second.id, diagnostics });
    }
    assert.equal((await owner.controllers(a)).otp_available, false);
    await assert.rejects(owner.requestControllerChallenge({ purpose: 'register', name: 'Phone' }),
        { code: 'otp_unavailable', status: 503 });
    assert.notEqual(first.id, second.id);
    const c = await checkWithdrawal({
        owner, member, applicant: stranger, a, b, issue, pending: second.id, diagnostics,
        wrongLogin: createLinkClient(origin, () => ({ ...launcher, client_id: other.client_id })),
    });
    await restart();
    await assert.rejects(owner.decideAccess(first.id, 'approve', a), { status: 404 });
    let snapshot;
    const unsubscribe = member.subscribe(s => { snapshot = s; });
    let ws;
    const frames = [];
    const send = data => ws.send(JSON.stringify(data));
    function socket(device, version) {
        return agentSocket(origin, credential, device, version);
    }
    async function connectAgent(device, version = 4) {
        ws = socket(device, version);
        ws.on('upgrade', response => assert.equal(response.headers['link-protocol'], String(Math.max(5, version))));
        ws.on('message', data => {
            const frame = JSON.parse(data);
            if (!admin?.preview || frame.type !== 'heartbeat_ack') frames.push(frame);
        });
        await once(ws, 'open');
        send({ type: 'hello', mode: 'launcher', version });
    }
    async function checkAttempts() {
        const before = await diagnostics.read('/attempts');
        const key = randomUUID();
        const { id: command_id } = await owner.openLauncher(device_id, key, a);
        await waitFor(() => frames.length, 'admin offer');
        assert.deepEqual(frames.shift(), { type: 'offer', command_id, action: 'launcher.open' });
        send({ type: 'received', command_id });
        await waitFor(() => frames.length, 'admin start');
        assert.equal(frames.shift().type, 'start');
        send({ type: 'started', command_id });
        send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
        await waitFor(() => frames.length, 'admin result ack');
        assert.deepEqual(frames.shift(), { type: 'result_ack', command_id });
        assert.equal((await owner.openLauncher(device_id, key, a)).id, command_id);
        ws.close();
        await waitFor(() => !snapshot.devices[0].online, 'admin offline');
        await assert.rejects(owner.openLauncher(device_id, randomUUID(), a), { status: 409, code: 'device_offline' });
        assert.deepEqual(frames, []);
        await diagnostics.trio(before.cursor, command_id, key, a, credential);
        await diagnostics.rejections(device_id, app, credential);
        await restart();
        await connectAgent();
        await waitFor(() => snapshot?.devices[0]?.online, 'Agent back after admin check');
    }
    async function checkExit(device) {
        const headers = { Authorization: 'Bearer ' + app.access_token, 'Client-Id': app.client_id };
        const old = new WebSocket(origin.replace('https:', 'wss:') + '/v1/app/events');
        let legacy, current;
        old.on('message', data => { legacy = JSON.parse(data); });
        await once(old, 'open');
        old.send(JSON.stringify({ type: 'subscribe', ...app }));
        const stop = owner.subscribe(value => { current = value; });
        const control = { allow_launch: false, installed: true, instance: randomUUID() };
        const status = () => send({ type: 'launcher_status', state: 'tray', observed_at_ms: Date.now(), control });
        const offered = async key => {
            const command = await owner.exitLauncher(device, key, a);
            await waitFor(() => frames.length, 'exit offer');
            assert.deepEqual(frames.shift(), { type: 'offer', command_id: command.id, action: 'launcher.exit',
                exit_instance: control.instance });
            return command.id;
        };
        try {
            await connectAgent(device, 5);
            status();
            await waitFor(() => current?.devices[0].supported_actions.includes('launcher.exit') &&
                legacy?.devices[0].launcher?.state === 'tray', 'old and new app subscriptions');
            assert.deepEqual(current.devices[0].launcher.control, { allow_launch: false, installed: true });
            assert.equal(legacy.devices[0].supported_actions.length, 5);
            assert.equal(legacy.devices[0].launcher.control, undefined);
            const request = { device_id: device, action: 'launcher.exit', args: {}, request_key: randomUUID() };
            const post = (extra, args) => fetch(origin + '/v1/commands', {
                method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Link-Controller-Token': a, ...extra },
                body: JSON.stringify({ ...request, args }),
            });
            assert.equal((await post({}, {})).status, 409);
            assert.equal((await post({ 'Link-Protocol': '5' }, { force: true })).status, 422);
            const stale = await offered(request.request_key);
            control.instance = randomUUID();
            status();
            await expectNoStart(stale);
            await waitFor(() => current?.recent_commands[0]?.outcome === 'disconnected_before_start', 'replacement blocked');
            await connectAgent(device, 5);
            status();
            await waitFor(() => current?.devices[0].supported_actions.includes('launcher.exit'), 'replacement ready');
            const key = randomUUID();
            const command_id = await offered(key);
            send({ type: 'received', command_id });
            await waitFor(() => frames.length, 'exit start');
            assert.equal(frames.shift().type, 'start');
            // An accepted exit without an observed process result stays unknown across a disconnect.
            ws.close();
            await waitFor(() => current?.recent_commands[0]?.state === 'unknown', 'lost process observation');
            assert.equal((await owner.exitLauncher(device, key, a)).id, command_id);
            await connectAgent(device, 5);
            send({ type: 'launcher_status', state: 'stopped', control: { allow_launch: false, installed: true }, observed_at_ms: Date.now() });
            send({ type: 'monitor_status', state: 'connected', observed_at_ms: Date.now() });
            await waitFor(() => current?.devices[0].launcher?.state === 'stopped', 'new session reports absence');
            assert.equal((await owner.command(command_id)).state, 'unknown');
            send({ type: 'finished', command_id, result: { kind: 'launcher_exited', observed_at_ms: Date.now() } });
            await waitFor(() => frames.length, 'same ID report acknowledged');
            assert.deepEqual(frames.shift(), { type: 'result_ack', command_id });
            assert.equal((await owner.command(command_id)).outcome, 'launcher_exited');
            assert.equal((await owner.devices()).devices[0].monitor, null);
            assert.equal((await fetch(origin + '/v1/commands/' + command_id, { headers })).status, 404);
            const open = await owner.openLauncher(device, randomUUID(), a);
            await waitFor(() => frames.length, 'legacy action');
            assert.deepEqual(frames.shift(), { type: 'offer', command_id: open.id, action: 'launcher.open' });
            send({ type: 'received', command_id: open.id });
            await waitFor(() => frames.length, 'legacy start');
            assert.equal(frames.shift().type, 'start');
            send({ type: 'finished', command_id: open.id, result: { kind: 'launch_disabled' } });
            await waitFor(() => legacy?.recent_commands[0]?.outcome === 'occupancy_unknown', 'legacy result mapping');
            assert.equal(legacy.devices[0].launcher.state, 'unknown');
            assert.equal(legacy.recent_commands.length, 1);
            assert.deepEqual((await (await fetch(origin + '/v1/devices', { headers })).json()).recent_commands, legacy.recent_commands);
            assert.equal((await owner.command(open.id)).outcome, 'launch_disabled');
            console.log('PASS: v4 isolation, v5 instance change, no force args, lost exit result and same-ID recovery');
        } finally {
            stop();
            old.close();
        }
    }
    async function expectNoStart(command_id) {
        const closed = once(ws, 'close', { signal: AbortSignal.timeout(5000) });
        send({ type: 'received', command_id });
        await closed;
        assert.deepEqual(frames, []);
    }
    async function softwareForMember() {
        const control = { allow_launch: true, installed: true, instance: randomUUID(), software_revision: randomUUID() };
        send({ type: 'launcher_status', state: 'normal', observed_at_ms: Date.now(), control });
        await waitFor(() => snapshot?.devices.find(d => d.id === device_id)?.supported_actions.includes('software.status'),
            'v6 status available');
        const headers = { Authorization: 'Bearer ' + other.access_token, 'Client-Id': other.client_id,
            'Link-Protocol': '5', 'Link-Controller-Token': b };
        const legacy = await (await fetch(origin + '/v1/devices', { headers })).json();
        assert.ok(!legacy.devices.some(d => d.supported_actions.includes('software.status')));
        assert.ok(!JSON.stringify(legacy).includes(control.software_revision));
        const key = randomUUID();
        const { id } = await member.softwareStatus(device_id, key, b);
        await waitFor(() => frames.length, 'software offer');
        assert.deepEqual(frames.shift(), { type: 'offer', action: 'software.status', command_id: id, software: {
            revision: control.software_revision, requester_tag: createHash('sha256').update(id + '\naccount:two').digest('hex'),
        } });
        assert.equal((await member.softwareStatus(device_id, randomUUID(), b)).id, id);
        await assert.rejects(member.openLauncher(device_id, key, b), { code: 'request_key_conflict' });
        await assert.rejects(owner.softwareStatus(device_id, randomUUID(), a), { code: 'command_in_progress' });
        send({ type: 'received', command_id: id });
        await waitFor(() => frames.length, 'software start');
        assert.equal(frames.shift().type, 'start');
        const products = ['gameday', 'view', 'refine_plus', 'aimy'].map(product =>
            ({ product, license: 'valid', state: 'ready', reason: null }));
        send({ type: 'finished', command_id: id, result: { kind: 'software_checked', observed_at_ms: Date.now(), products } });
        await waitFor(() => frames.length, 'software ack');
        assert.deepEqual(frames.shift(), { type: 'result_ack', command_id: id });
        const result = await member.command(id, b);
        assert.deepEqual(result.software.products, products);
        assert.equal(result.software.expires_at_ms, result.created_at_ms + 30000);
        assert.equal((await fetch(origin + '/v1/commands/' + id, { headers })).status, 404);
        const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
        try {
            const data = db.prepare('SELECT data FROM commands WHERE id=?').get(id).data;
            assert.equal(JSON.parse(data).outcome, 'software_checked');
            assert.doesNotMatch(data, /products|revision|requester_tag|license/);
        } finally { db.close(); }
        return id;
    }
    async function checkGames() {
        await connectAgent(device_id, 7);
        const control = { allow_launch: false, installed: true, instance: randomUUID(), software_revision: randomUUID(), game_start: true };
        const status = () => send({ type: 'launcher_status', state: 'tray', observed_at_ms: Date.now(), control });
        const products = ['gameday', 'view', 'refine_plus', 'aimy'].map(product =>
            ({ product, license: 'valid', state: 'ready', reason: null }));
        let current;
        await owner.devices();
        await member.devices();
        const off = owner.subscribe(value => { current = value; });
        async function next(type, command_id) {
            await waitFor(() => frames.length, type);
            const frame = frames.shift();
            assert.equal(frame.type, type);
            assert.equal(frame.command_id, command_id);
            return frame;
        }
        async function finish(id, result, occupancy) {
            send({ type: 'received', command_id: id });
            const start = await next('start', id);
            assert.ok(start.remaining_ms > 0 && start.remaining_ms <= 30000);
            send({ type: 'started', command_id: id });
            send({ type: 'finished', command_id: id, result, occupancy });
            await next('result_ack', id);
        }
        const { submitWithRetry } = await import('./shared-agent.mjs');
        async function query(occupancy) {
            const key = randomUUID();
            const { id } = await submitWithRetry(() => owner.softwareStatus(device_id, key, a));
            await next('offer', id);
            await finish(id, { kind: 'software_checked', observed_at_ms: Date.now(), products }, occupancy);
            return id;
        }
        const start = (product, key = randomUUID()) => owner.startSoftware(device_id, product, key, a);
        try {
            status();
            await waitFor(() => current?.devices[0]?.supported_actions.includes('aimy.start'), 'v7 Owner');
            assert.ok(!current.devices[0].supported_actions.includes('view.stop'));
            assert.ok(!(await member.devices()).devices[0].supported_actions.some(action => action.endsWith('.start')));
            await assert.rejects(member.startSoftware(device_id, 'view', randomUUID(), b), { code: 'owner_required' });
            await assert.rejects(start('view'), { code: 'conditions_changed' });
            const first = await query();
            const key = randomUUID();
            const { id } = await start('view', key);
            const offer = await next('offer', id);
            assert.deepEqual(offer.software, { revision: control.software_revision, instance: control.instance,
                requester_tag: createHash('sha256').update(id + '\naccount:one').digest('hex') });
            assert.equal((await start('view')).id, id);
            await assert.rejects(start('aimy', key), { code: 'request_key_conflict' });
            await assert.rejects(owner.exitLauncher(device_id, randomUUID(), a), { code: 'command_in_progress' });
            await finish(id, { kind: 'view_already_running', observed_at_ms: Date.now() });
            assert.equal((await start('view', key)).outcome, 'view_already_running');
            assert.equal((await owner.command(first, a)).software, undefined);
            await assert.rejects(start('view'), { code: 'conditions_changed' });
            await assert.rejects(owner.command(id), { code: 'controller_required' });
            for (const version of ['4', '5', '6']) {
                const headers = { Authorization: 'Bearer ' + app.access_token, 'Client-Id': app.client_id, 'Link-Protocol': version };
                const old = await (await fetch(origin + '/v1/devices', { headers })).json();
                assert.ok(!JSON.stringify(old).includes('view.start'));
                assert.equal((await fetch(origin + '/v1/commands/' + id, { headers })).status, 404);
            }
            products[2] = { product: 'refine_plus', license: 'refine_only', state: 'blocked', reason: 'refine_only' };
            await query();
            await assert.rejects(start('refine_plus'), { code: 'conditions_changed' });
            const stale = await start('aimy');
            await next('offer', stale.id);
            control.software_revision = randomUUID();
            status();
            await expectNoStart(stale.id);
            assert.equal((await owner.command(stale.id, a)).outcome, 'disconnected_before_start');
            console.log('PASS: v7 Owner, private ready check, duplicate key, conflict, blocked Refine+, stale grant and v4-v6 isolation');
            await restart();
            await connectAgent(device_id, 7);
            status();
            await waitFor(() => current?.devices[0]?.launcher?.control?.software_revision === control.software_revision, 'fresh session');
            // Closing the game changes only the revision. The last successful start remains history.
            products[1].state = 'running';
            const playing = await query();
            assert.equal((await owner.command(playing, a)).software.products[1].state, 'running');
            control.software_revision = randomUUID();
            status();
            await waitFor(() => current?.devices[0]?.launcher?.control?.software_revision === control.software_revision, 'game closed');
            assert.equal((await owner.command(playing, a)).software, undefined);
            assert.equal((await owner.command(id, a)).outcome, 'view_already_running');
            await assert.rejects(start('view'), { code: 'conditions_changed' });
            products[1].state = 'ready';
            const refreshed = await owner.command(await query(), a);
            assert.equal(refreshed.software.revision, control.software_revision);
            assert.equal(refreshed.software.products[1].state, 'ready');
            assert.ok(!JSON.stringify(current).includes('"products"'));
            console.log('PASS: game close revision, expired running report, unchanged start history and private refresh');
            const blocked = await start('view');
            await next('offer', blocked.id);
            await finish(blocked.id, { kind: 'start_blocked', reason: 'license_required' });
            assert.equal((await owner.command(blocked.id, a)).outcome, 'license_required');
            await query();
            const lostKey = randomUUID();
            const lost = await start('gameday', lostKey);
            await next('offer', lost.id);
            send({ type: 'received', command_id: lost.id });
            await next('start', lost.id);
            const observed = Date.now();
            await restart();
            const unknown = await start('gameday', lostKey);
            assert.equal(unknown.id, lost.id);
            assert.equal(unknown.state, 'unknown');
            if (diagnostics) {
                const impact = await diagnostics.impact(device_id);
                assert.deepEqual(impact.review_commands, [
                    { command_id: lost.id, action: 'gameday.start', state: 'unknown', code: 'interrupted' },
                ]);
                assert.ok(!impact.agent_session);
                await diagnostics.checkPhoneReview(impact.owner, device_id, impact.review_commands);
            }
            await connectAgent(device_id, 8);
            send({ type: 'finished', command_id: lost.id, result: { kind: 'gameday_running', observed_at_ms: observed } });
            await next('result_ack', lost.id);
            if (diagnostics) {
                send({ type: 'finished', command_id: lost.id, result: { kind: 'gameday_running', observed_at_ms: observed } });
                await next('result_ack', lost.id);
                await diagnostics.recovery(lost.id, stale.id);
                const impact = await diagnostics.impact(device_id);
                assert.deepEqual(impact.review_commands, []);
                await diagnostics.checkPhoneReview(impact.owner, device_id, []);
            }
            const recovered = await owner.command(lost.id, a);
            assert.equal(recovered.outcome, 'gameday_running');
            assert.equal(recovered.observed_at_ms, observed);
            assert.deepEqual(frames, []);
            control.game_stop = true;
            control.software_revision = randomUUID();
            status();
            await waitFor(() => current?.devices[0]?.supported_actions.includes('view.stop'), 'v8 Owner');
            assert.ok(!(await member.devices()).devices[0].supported_actions.some(action => action.endsWith('.stop')));
            const revision = control.software_revision;
            const stop = (product, rev = revision, key = randomUUID()) => owner.stopSoftware(device_id, product, rev, key, a);
            await assert.rejects(member.stopSoftware(device_id, 'view', revision, randomUUID(), b), { code: 'owner_required' });
            await assert.rejects(stop('view'), { code: 'conditions_changed' });
            const free = await query({ state: 'free' });
            assert.deepEqual((await owner.command(free, a)).software.occupancy, { state: 'free' });
            await assert.rejects(stop('view'), { code: 'conditions_changed' });
            products[1].state = 'running';
            const busy = { state: 'busy', product: 'view', players: ['Test player 1', 'Test player 2'], stoppable: true };
            const using = await query(busy);
            assert.deepEqual((await owner.command(using, a)).software.occupancy, busy);
            await assert.rejects(owner.command(using), { code: 'controller_required' });
            assert.doesNotMatch(JSON.stringify(await owner.devices()), /Test player|occupancy|"game_stop":/);
            const legacy = { Authorization: 'Bearer ' + app.access_token, 'Client-Id': app.client_id,
                'Link-Protocol': '7', 'Link-Controller-Token': a };
            const old = async path => fetch(origin + '/v1/' + path, { headers: legacy });
            assert.ok(!(await (await old('devices')).json()).devices[0].supported_actions.includes('view.stop'));
            assert.equal((await (await old('commands/' + using)).json()).software.occupancy, undefined);
            await assert.rejects(stop('gameday'), { code: 'conditions_changed' });
            await assert.rejects(stop('view', randomUUID()), { code: 'conditions_changed' });
            const stopKey = randomUUID();
            const closing = await stop('view', revision, stopKey);
            const frame = await next('offer', closing.id);
            assert.equal(frame.action, 'view.stop');
            assert.equal(frame.software.instance, control.instance);
            assert.equal(frame.software.revision, revision);
            assert.equal((await stop('view')).id, closing.id);
            await finish(closing.id, { kind: 'game_stopped', observed_at_ms: Date.now() });
            assert.equal((await stop('view', revision, stopKey)).outcome, 'game_stopped');
            assert.equal((await old('commands/' + closing.id)).status, 404);
            assert.equal((await owner.command(using, a)).software, undefined);
            await assert.rejects(stop('view'), { code: 'conditions_changed' });
            await query(busy);
            const uncertain = await stop('view');
            await next('offer', uncertain.id);
            await finish(uncertain.id, { kind: 'stop_unconfirmed' });
            assert.equal((await owner.command(uncertain.id, a)).state, 'unknown');
            await query(busy);
            const changed = await stop('view');
            await next('offer', changed.id);
            control.software_revision = randomUUID();
            status();
            await expectNoStart(changed.id);
            assert.equal((await owner.command(changed.id, a)).outcome, 'disconnected_before_start');
            console.log('PASS: v8 private occupancy, scoped Owner stop, stale/duplicate rejection, unconfirmed exit and v7 isolation');
            console.log('PASS: v7 license loss, grant then restart, same-key offline retry and same-ID observation recovery');
        } finally { off(); }
    }
    async function checkLeave(id) {
        // Give the member a second, identically named PC with the same phone.
        const setup = 'LinkSetup ' + randomBytes(32).toString('hex');
        const qr = (await pc('/qr', { name, device_id: null }, 200, setup)).qr;
        assert.equal((await member.previewAccess(qr, b)).intent, 'claim');
        await member.requestAccess(qr, b);
        const { claim_id } = await pc('', undefined, 200, setup);
        const kept = (await pc('/confirm', { claim_id }, 200, setup)).device_id;
        assert.ok(kept && kept !== device_id);

        let managing;
        const stopOwner = owner.subscribe(s => { managing = s; });
        const left = () => managing?.access.length === 0 && snapshot?.access.length === 0
            && snapshot.devices.length === 1 && snapshot.devices[0].id === kept;
        async function rejoin(previous) {
            const qr = await issue();
            assert.equal((await member.previewAccess(qr, b)).intent, 'request');
            await member.requestAccess(qr, b);
            const request = await waitFor(() => managing?.access[0], 'new application');
            assert.notEqual(request.id, previous);
            await owner.decideAccess(request.id, 'approve', a);
            await waitFor(() => snapshot?.access.some(r => r.id === request.id && r.approved)
                && snapshot.devices.some(d => d.id === device_id && d.online), 'rejoined');
            await assert.rejects(member.decideAccess(previous, 'leave', b), { status: 404 });
            return request.id;
        }
        try {
            await connectAgent();
            await waitFor(() => managing?.access[0]?.id === id && snapshot?.devices.length === 2
                && snapshot.devices.some(d => d.id === device_id && d.online), 'both PCs before leave');
            await assert.rejects(owner.decideAccess(id, 'leave', a), { status: 404 });
            await assert.rejects(member.decideAccess(id, 'leave', undefined), { status: 403 });
            await assert.rejects(member.decideAccess(id, 'leave', a), { status: 403 });
            const spoofed = await fetch(origin + '/v1/access/' + id, {
                method: 'POST', headers: {
                    'Content-Type': 'application/json', Authorization: 'Bearer ' + other.access_token,
                    'Client-Id': other.client_id, 'Link-Controller-Token': b,
                },
                body: JSON.stringify({ decision: 'leave', role: 'member', account: 'other' }),
            });
            assert.equal(spoofed.status, 422);
            const key = randomUUID();
            const { id: command_id } = await member.openLauncher(device_id, key, b);
            await waitFor(() => frames.length, 'offer before leave');
            assert.equal(frames.shift().command_id, command_id);
            send({ type: 'received', command_id });
            await waitFor(() => frames.length, 'start before leave');
            assert.equal(frames.shift().type, 'start');
            const preview = await diagnostics?.memberImpact(device_id, id);
            if (preview) assert.deepEqual(preview.review_commands, [
                { command_id, action: 'launcher.open', state: 'delivered', code: null },
            ]);
            await competingDecisions(member.decideAccess(id, 'leave', b), member.decideAccess(id, 'leave', b));
            await waitFor(left, 'leave on both sockets');
            if (diagnostics) await diagnostics.checkRemovedMember(preview);
            assert.equal(managing.devices[0].role, 'owner');
            assert.equal(snapshot.devices[0].role, 'owner');
            assert.deepEqual(snapshot.recent_commands, []);
            send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
            await waitFor(() => frames.length, 'result saved after leave');
            assert.deepEqual(frames.shift(), { type: 'result_ack', command_id });
            await assert.rejects(member.command(command_id), { status: 404 });
            await assert.rejects(member.openLauncher(device_id, key, b), { status: 404 });
            await restart(() => { managing = snapshot = undefined; });
            await waitFor(left, 'both subscriptions restored after leave');
            assert.deepEqual(snapshot, await member.devices());
            assert.deepEqual(managing, await owner.devices());
            await connectAgent(device_id, 6);
            const nextId = await rejoin(id);
            assert.equal((await member.command(command_id)).outcome, 'window_visible');
            const software = await softwareForMember();

            const offered = await member.openLauncher(device_id, randomUUID(), b);
            await waitFor(() => frames.length, 'offer pending at leave');
            assert.equal(frames.shift().command_id, offered.id);
            await loseDecisionReply(() => member.decideAccess(nextId, 'leave', b));
            await waitFor(left, 'leave without HTTP response');
            await assert.rejects(member.command(software, b), { status: 404 });
            assert.deepEqual(await member.devices(), snapshot);
            await assert.rejects(member.decideAccess(nextId, 'leave', b), { status: 404 });
            await rejoin(nextId);
            assert.equal((await member.command(software, b)).software, undefined);
            console.log('PASS: software tag, duplicate requests, v5 privacy, two PCs, no entitlement revival after reapproval');
            await expectNoStart(offered.id);
            await waitFor(() => snapshot?.recent_commands.some(c => c.id === offered.id
                && c.state === 'failed' && c.outcome === 'conditions_changed'), 'old membership blocked');
            console.log('PASS: leave one of two PCs, duplicate tap, lost reply, reconnect, rejoin and both sides of start');
        } finally {
            stopOwner();
        }
    }
    async function checkUnlink(previousKey, previousCommand) {
        rejected.clear();
        await restart();
        const kept = (await member.devices()).devices.find(d => d.id !== device_id);
        assert.equal(kept.name, name);
        const wrongLogin = createLinkClient(origin, () => ({ ...app, client_id: other.client_id }));
        await assert.rejects(wrongLogin.previewUnlink(device_id, a), { status: 401 });
        await assert.rejects(owner.previewUnlink(device_id, b), { status: 403 });
        await assert.rejects(member.previewUnlink(device_id, b), { status: 404 });
        const before = await owner.previewUnlink(device_id, a);
        assert.deepEqual(before, { name, device_id, member_count: 1, pending_count: 0,
            confirmation_id: before.confirmation_id, expires_in: 300 });
        await assert.rejects(member.unlinkDevice(device_id, before.confirmation_id, b), { status: 404 });
        await assert.rejects(owner.unlinkDevice(device_id, before.confirmation_id, b), { status: 403 });
        await assert.rejects(owner.unlinkDevice(device_id, before.confirmation_id), { status: 403 });
        const invite = await issue();
        assert.equal((await stranger.previewAccess(invite, c)).intent, 'request');
        await stranger.requestAccess(invite, c);
        await assert.rejects(owner.unlinkDevice(device_id, before.confirmation_id, a), { code: 'registration_changed' });
        let stale = await issue();
        let own, joined, waiting;
        const subscriptions = [
            owner.subscribe(s => { own = s; }), member.subscribe(s => { joined = s; }),
            stranger.subscribe(s => { waiting = s; }),
        ];
        try {
            await connectAgent(device_id);
            await waitFor(() => own?.devices[0]?.online && joined?.devices.some(d => d.id === device_id && d.online)
                && waiting?.access.length === 1, 'all three before unlink');
            let originalPhones;
            if (diagnostics) {
                originalPhones = await diagnostics.relations(device_id, kept.id, own.access,
                    [a, b, c, credential, app.access_token, invite, stale]);
                if (admin.preview) {
                    await diagnostics.preview(send);
                    return;
                }
                if (admin.memberReset) {
                    await diagnostics.memberTrial({
                        device: device_id, other: kept.id, owner, member, stranger, a, b, c, issue, stale,
                        previousKey, previousCommand, snapshots: () => ({ own, joined, waiting }),
                        restart: () => restart(() => { own = joined = waiting = undefined; }),
                    });
                    await connectAgent(device_id);
                    await waitFor(() => own?.devices[0]?.online && joined?.devices.some(d => d.id === device_id && d.online)
                        && waiting?.access.length === 1, 'all three after member trial');
                    stale = await issue();
                }
            }
            let pendingReset, resetHistory;
            if (admin?.reset) {
                stale = await diagnostics.checkChanges(device_id, kept.id, issue, async () => {
                    ws.close();
                    await waitFor(() => !own.devices[0].online, 'old session gone');
                    await connectAgent(device_id);
                    await waitFor(() => own.devices[0].online, 'replacement session');
                });
                pendingReset = await diagnostics.prepare(device_id);
            }
            const key = randomUUID();
            const { id: command_id } = await owner.openLauncher(device_id, key, a);
            await waitFor(() => frames.length, 'offer before unlink');
            assert.equal(frames.shift().command_id, command_id);
            if (diagnostics) {
                const impact = await diagnostics.impact(device_id);
                assert.deepEqual(impact.review_commands, [
                    { command_id, action: 'launcher.open', state: 'accepted', code: null },
                ]);
                await diagnostics.checkPhoneReview(impact.owner, device_id, impact.review_commands);
                for (const m of impact.members) {
                    assert.deepEqual((await diagnostics.memberImpact(device_id, m.application_id)).review_commands, []);
                }
                if (admin.reset) {
                    await diagnostics.execute(device_id, pendingReset, 409);
                    await diagnostics.prepare(device_id, 409);
                }
            }
            send({ type: 'received', command_id });
            await waitFor(() => frames.length, 'permission before unlink');
            assert.equal(frames.shift().type, 'start');
            const preview = await owner.previewUnlink(device_id, a);
            assert.equal(preview.pending_count, 1);
            assert.equal(preview.member_count, 1);
            const counts = diagnostics?.historyCounts(device_id);
            if (diagnostics) {
                const impact = await diagnostics.impact(device_id);
                assert.deepEqual(impact.preserved, counts);
                assert.deepEqual(impact.review_commands, [
                    { command_id, action: 'launcher.open', state: 'delivered', code: null },
                ]);
                await diagnostics.checkPhoneReview(impact.owner, device_id, impact.review_commands);
            }
            const unlink = () => owner.unlinkDevice(device_id, preview.confirmation_id, a);
            await failUnlinkCommit(device_id, () => assert.rejects(unlink(), { status: 500, code: 'internal_error' }));
            if (diagnostics) {
                assert.ok(!(await diagnostics.read('/commands/' + command_id + '/events')).events.some(e => e.stage === 'disconnected'));
                const impact = await diagnostics.impact(device_id);
                assert.ok(impact.qr_active && impact.agent_session && impact.members.length === 2);
                assert.deepEqual(impact.preserved, counts);
            }
            assert.equal((await owner.command(command_id)).state, 'delivered');
            assert.equal((await owner.previewAccess(stale, a)).intent, 'owner');
            assert.equal((await owner.devices()).access.length, 2);
            send({ type: 'heartbeat' });
            await waitFor(() => frames.length, 'original socket after failed commit');
            assert.equal(frames.shift().type, 'heartbeat_ack');
            if (admin?.reset) {
                await diagnostics.prepare(device_id, 409);
                send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
                await waitFor(() => frames.length, 'result before admin reset');
                assert.equal(frames.shift().type, 'result_ack');
                const failed = await diagnostics.prepare(device_id);
                await failUnlinkCommit(device_id, () => diagnostics.execute(device_id, failed, 503));
                await diagnostics.execute(device_id, failed, 409);
                assert.equal((await owner.previewAccess(stale, a)).intent, 'owner');
                const impact = await diagnostics.impact(device_id);
                assert.ok(impact.qr_active && impact.agent_session && impact.members.length === 2);
                assert.deepEqual(impact.preserved, counts);
            }
            const closed = once(ws, 'close', { signal: AbortSignal.timeout(30000) });
            const applications = own.access.map(r => r.id);
            if (admin?.reset) resetHistory = await diagnostics.commitReset(device_id);
            else await loseDecisionReply(unlink);
            await closed;
            const gone = () => own?.devices.length === 0 && own.access.length === 0 && own.recent_commands.length === 0
                && joined?.devices.length === 1 && joined.devices[0].id === kept.id && joined.access.length === 0
                && joined.recent_commands.length === 0 && waiting?.access.length === 0;
            await waitFor(gone, 'owner, member and pending subscriber after lost response');
            if (diagnostics) {
                for (const id of applications) await diagnostics.missingMember(device_id, id);
            }
            assert.deepEqual(await owner.devices(), own);
            await assert.rejects(unlink(), { status: 404 });
            await assert.rejects(owner.command(command_id), { status: 404 });
            await assert.rejects(owner.openLauncher(device_id, key, a), { status: 404 });
            await assert.rejects(stranger.previewAccess(stale, c), { status: 404 });
            await assert.rejects(once(socket(device_id), 'open'), /401/);
            assert.deepEqual(await pc(), { device_id: null, owner_hint: null, name: null,
                claim_id: null, applicant_hint: null, qr_active: false });
            await pc('/qr', { name, device_id }, 409);
            await restart(() => { own = joined = waiting = undefined; });
            await waitFor(gone, 'unlinked state after server and subscription restart');
            if (resetHistory) assert.deepEqual((await diagnostics.read('/resets')).resets, resetHistory);
            assert.equal((await pc()).device_id, null);
            const setup = 'LinkSetup ' + credential;
            if (process.argv.includes('--auto-setup')) {
                const recovered = await pc('', undefined, 200, setup);
                assert.equal(recovered.device_id, null);
                assert.equal(recovered.setup_complete, true);
            } else {
                await pc('', undefined, 401, setup);
            }
            await pc('/qr', { name, device_id: null }, 401, setup);
            console.log(resetHistory ? 'PASS: admin reset, rollback, three subscriptions, socket closure, replay denied and audit after restart'
                : 'PASS: owner-only unlink, changed confirmation, three subscriptions, socket closure, lost reply and restart');

            const fresh = (await pc('/qr', { name, device_id: null })).qr;
            const claim = await member.previewAccess(fresh, b);
            assert.equal(claim.intent, 'claim');
            assert.equal(claim.controller_token, null);
            await member.requestAccess(fresh, b);
            const { claim_id } = await pc();
            const next = (await pc('/confirm', { claim_id })).device_id;
            assert.ok(next && next !== device_id && next !== kept.id);
            await waitFor(() => joined.devices.some(d => d.id === next && d.role === 'owner'), 'new owner');
            if (diagnostics) {
                const { devices } = await diagnostics.read('/devices');
                assert.ok(!devices.some(d => d.device_id === device_id));
                await diagnostics.missing(device_id);
                assert.deepEqual(diagnostics.historyCounts(device_id), counts);
                assert.deepEqual((await diagnostics.impact(next)).preserved, { commands: 0, request_keys: 0 });
                console.log('PASS: retired ID rejected and history isolated on re-registration');
                assert.equal(devices.find(d => d.device_id === next).owner, devices.find(d => d.device_id === kept.id).owner);
                const former = await diagnostics.phoneImpact(originalPhones.owned.phone);
                assert.deepEqual(former.devices, []);
                assert.equal(former.account_history.commands, originalPhones.owned.account_history.commands + 1);
                const current = await diagnostics.phoneImpact(originalPhones.shared.phone);
                assert.deepEqual(current.devices.map(d => [d.device_id, d.role]), [[kept.id, 'owner'], [next, 'owner']]);
                assert.deepEqual(current.account_history, originalPhones.shared.account_history);
                assert.deepEqual((await diagnostics.phoneImpact(originalPhones.waiting.phone)).pending, []);
                for (const phone of [former, current]) {
                    const account = await diagnostics.accountImpact(phone.account);
                    assert.deepEqual(account.owned.map(d => d.device_id), phone.devices.map(d => d.device_id));
                    assert.deepEqual([...account.shared, ...account.pending], []);
                    assert.deepEqual(account.account_history, phone.account_history);
                    assert.deepEqual(account.other_history, { commands: 0, request_keys: 0, review_commands: [] });
                }
                assert.deepEqual((await diagnostics.accountImpact(originalPhones.waiting.account)).pending, []);
                console.log('PASS: phone preview follows new PC registrations without losing account command history');
                const { events } = await diagnostics.read('/commands/' + command_id + '/events');
                assert.equal(events.filter(e => e.stage === 'disconnected').length, resetHistory ? 0 : 1);
            }
            assert.deepEqual(joined.recent_commands, []);
            assert.deepEqual((await owner.devices()).devices, []);
            await assert.rejects(owner.openLauncher(next, randomUUID(), a), { status: 404 });
            await assert.rejects(member.command(command_id), { status: 404 });
            await assert.rejects(once(socket(), 'open'), /401/);
            await assert.rejects(once(socket(device_id), 'open'), /401/);
            await connectAgent(next);
            await waitFor(() => joined.devices.some(d => d.id === next && d.online), 'journal bound to new ID');
            assert.deepEqual(frames, []);
            ws.close();
            await waitFor(() => joined.devices.some(d => d.id === next && !d.online), 'offline unlink');
            const other = await member.previewUnlink(kept.id, b);
            await assert.rejects(member.unlinkDevice(next, other.confirmation_id, b), { status: 409 });
            const empty = await member.previewUnlink(next, b);
            const qr = (await pc('/qr', { name, device_id: next })).qr;
            await stranger.previewAccess(qr, c);
            // Delay Hello across unlink and the next Owner approval on the same key.
            const delayed = socket(next);
            await once(delayed, 'open');
            const closedBeforeHello = once(delayed, 'close', { signal: AbortSignal.timeout(7000) });
            const [applied, removed] = await Promise.allSettled([
                stranger.requestAccess(qr, c), member.unlinkDevice(next, empty.confirmation_id, b),
            ]);
            if (applied.status === 'fulfilled') {
                assert.equal(removed.reason.status, 409);
                const retry = await member.previewUnlink(next, b);
                assert.equal(retry.pending_count, 1);
                await member.unlinkDevice(next, retry.confirmation_id, b);
            } else {
                assert.equal(applied.reason.status, 404);
                assert.equal(removed.status, 'fulfilled');
            }
            await waitFor(gone, 'only the other identically named PC remains');
            assert.deepEqual((await stranger.devices()).access, []);
            assert.deepEqual((await member.devices()).devices, [kept]);
            const freshQr = (await pc('/qr', { name, device_id: null })).qr;
            assert.equal((await owner.previewAccess(freshQr, a)).intent, 'claim');
            await owner.requestAccess(freshQr, a);
            const final = await pc('/confirm', { claim_id: (await pc()).claim_id });
            assert.notEqual(final.device_id, next);
            assert.equal(delayed.readyState, WebSocket.OPEN);
            delayed.send(JSON.stringify({ type: 'hello', mode: 'launcher', version: 4 }));
            await closedBeforeHello;
            assert.equal((await owner.devices()).devices[0].online, false);
            await assert.rejects(owner.openLauncher(final.device_id, key, a), { code: 'request_key_conflict' });
            assert.deepEqual((await owner.devices()).recent_commands, []);
            console.log('PASS: new ID and owner, old journal and delayed Hello refused, offline same-name PC and QR race');
        } finally {
            for (const stop of subscriptions) stop();
        }
    }
    try {
        await connectAgent();
        await waitFor(() => snapshot?.access[0]?.approved === false, 'pending on member socket');
        if (diagnostics) {
            await diagnostics.missingMember(device_id, first.id);
            assert.equal((await diagnostics.memberImpact(device_id, second.id)).role, 'pending');
        }
        await owner.decideAccess(second.id, 'approve', a);
        await waitFor(() => snapshot?.devices[0]?.online, 'live approval');
        if (diagnostics) {
            assert.equal((await diagnostics.memberImpact(device_id, second.id)).role, 'member');
            await checkAttempts();
        }
        assert.equal(snapshot.devices[0].role, 'member');
        assert.equal((await member.previewAccess(await issue(), b)).intent, 'member');
        send({ type: 'launcher_status', state: 'tray', observed_at_ms: Date.now() });
        await waitFor(() => snapshot?.devices[0]?.launcher?.state === 'tray', 'shared observation');
        await assert.rejects(owner.exitLauncher(device_id, randomUUID(), a), { code: 'unsupported_action' });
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
        assert.equal((await owner.devices()).recent_commands.length, diagnostics ? 1 : 0);
        const next = await member.openLauncher(device_id, randomUUID(), b);
        await waitFor(() => frames.length, 'second offer');
        assert.equal(frames.shift().command_id, next.id);
        if (diagnostics) {
            const preview = await diagnostics.memberImpact(device_id, second.id);
            assert.deepEqual(preview.review_commands, [
                { command_id: next.id, action: 'launcher.open', state: 'accepted', code: null },
            ]);
            const requested = await diagnostics.accountImpact(preview.account);
            const owned = await diagnostics.accountImpact(preview.owner);
            const review = [{ ...preview.review_commands[0], device_id }];
            assert.deepEqual(requested.account_history.review_commands, review);
            assert.deepEqual(owned.other_history.review_commands, review);
            assert.deepEqual([...owned.account_history.review_commands, ...requested.other_history.review_commands], []);
        }
        await owner.decideAccess(second.id, 'revoke', a);
        await waitFor(() => snapshot?.devices.length === 0, 'revoked subscription');
        assert.equal(snapshot.recent_commands.length, 0);
        await assert.rejects(member.command(command_id), { status: 404 });
        await assert.rejects(member.openLauncher(device_id, key, b), { status: 404 });
        const renewed = await issue();
        assert.equal((await member.previewAccess(renewed, b)).intent, 'request');
        await member.requestAccess(renewed, b);
        const replacement = (await owner.devices()).access[0];
        if (diagnostics) {
            await diagnostics.missingMember(device_id, second.id);
            const pending = await diagnostics.memberImpact(device_id, replacement.id);
            assert.equal(pending.role, 'pending');
            assert.deepEqual(pending.preserved, { commands: 2, request_keys: 2 });
            const updated = await diagnostics.accountImpact(pending.account);
            assert.deepEqual(updated.shared, []);
            assert.deepEqual(updated.pending.map(item => item.application_id), [replacement.id]);
            assert.deepEqual(updated.account_history.review_commands.map(cmd => cmd.command_id), [next.id]);
        }
        await owner.decideAccess(replacement.id, 'approve', a);
        await waitFor(() => snapshot?.devices[0]?.online, 'reapproved');
        // A later grant must not authorize the previous membership's outstanding offer.
        await expectNoStart(next.id);
        assert.equal((await owner.devices()).devices[0].role, 'owner');
        console.log('PASS: PC owner confirmation, member approval/rejection/revocation before start, three accounts, restart, scoped subscriptions and commands');

        await waitFor(() => snapshot?.devices[0]?.online === false, 'offline after revoked offer');
        await restart();
        if (process.argv.includes('--game-start')) {
            await checkGames();
            await restart();
        }
        await checkLeave(replacement.id);
        await connectAgent();
        await waitFor(() => snapshot?.devices.some(d => d.id === device_id && d.online), 'Agent reconnect');
        const logoutKey = randomUUID();
        const offered = await member.openLauncher(device_id, logoutKey, b);
        await waitFor(() => frames.length, 'offer before logout');
        assert.equal(frames.shift().command_id, offered.id);
        // End only the app login. The membership and the approved phone must survive.
        unsubscribe();
        rejected.set(other.access_token, 'error-invalid-access-token');
        await expectNoStart(offered.id);
        await assert.rejects(member.devices(), { status: 401 });
        const resumed = createLinkClient(origin, () => signedInAgain);
        const retry = await resumed.openLauncher(device_id, logoutKey, b);
        assert.equal(retry.id, offered.id);
        assert.equal(retry.state, 'failed');
        assert.equal(retry.outcome, 'disconnected_before_start');
        assert.equal((await resumed.devices()).devices.find(d => d.id === device_id)?.role, 'member');
        await assert.rejects(resumed.openLauncher(device_id, randomUUID(), b), { code: 'device_offline' });
        console.log('PASS: app logout before start blocked execution, new login recovered the same failed command and membership');
        await checkUnlink(logoutKey, offered.id);
        if (admin?.preview) return;
        await restart();
        const current = (await pc()).device_id;
        await checkExit(current);
        if (diagnostics) {
            await waitFor(() => frames.length, 'previous result ack');
            assert.equal(frames.shift().type, 'result_ack');
            const key = randomUUID();
            const submit = () => owner.openLauncher(current, key, a);
            const completed = await diagnostics.verify(async () => {
                const { id: command_id } = await submit();
                await waitFor(() => frames.length, 'offer during diagnostic failure');
                assert.deepEqual(frames.shift(), { type: 'offer', command_id, action: 'launcher.open' });
                send({ type: 'received', command_id });
                await waitFor(() => frames.length, 'start during diagnostic failure');
                assert.equal(frames.shift().type, 'start');
                send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
                await waitFor(() => frames.length, 'ack during diagnostic failure');
                assert.deepEqual(frames.shift(), { type: 'result_ack', command_id });
                const result = await submit();
                assert.equal(result.id, command_id);
                assert.equal(result.outcome, 'window_visible');
                assert.deepEqual(frames, []);
                return result;
            });
            await restart(undefined, { disableAdmin: true });
            await assert.rejects(diagnostics.read('/attempts'), TypeError);
            assert.deepEqual(await submit(), completed);
            console.log('PASS: same registrations and request key with admin disabled after restart');
        }
    } finally {
        unsubscribe();
        ws?.terminate();
    }
}
