import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import { scratch, waitFor } from '../processes.mjs';

export async function checkTrialReset({
    base, origin, admin, read, checkPrivate, preview, owner, member, phone, device, agent, pending,
    nextWindow, restart, issue, enroll, key, memberToken, keptToken, extraToken,
}) {
    const path = '/trial/reset';
    const { trial, can_reset_trial } = await read('/accounts');
    assert.match(trial, /^Trial-[A-F0-9]{10}$/);
    assert.equal(can_reset_trial, false);
    const headers = { Authorization: 'LinkAdmin ' + admin.trialReset.token, 'Content-Type': 'application/json' };
    const secrets = [agent, key, memberToken, keptToken, extraToken];
    function check(data) {
        const text = JSON.stringify(data);
        checkPrivate(text);
        for (const value of secrets) assert.ok(!text.includes(value));
    }
    async function post(url, body, status) {
        const response = await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
        assert.equal(response.status, status, url);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const result = await response.json();
        check(result);
        return result;
    }
    const body = { trial, reason: 'test_cleanup' };
    const impact = () => read(path + '-preview');
    async function prepare() {
        const data = await post(path + '/prepare', body, 200);
        assert.deepEqual(data.preview, { ...await impact(), at_ms: data.preview.at_ms, blocked: null });
        assert.equal(data.expires_in, 60);
        return data.confirmation_id;
    }
    const execute = (confirmation_id, status, alias = trial) => post(path, { trial: alias, confirmation_id }, status);
    for (const suffix of ['-preview', '/prepare', '']) {
        const url = path + suffix;
        const method = suffix === '-preview' ? 'GET' : 'POST';
        assert.equal((await fetch(origin + url, { method })).status, 404);
        assert.equal((await fetch(base + url, { method })).status, 401);
        if (method === 'POST') {
            assert.equal((await fetch(base + url, { method, headers: { Authorization: 'LinkAdmin ' + admin.token } })).status, 403);
        }
    }
    const rights = await (await fetch(base + '/accounts', { headers })).json();
    assert.ok(rights.can_reset_trial && !rights.can_reset_account && !rights.can_reset_phone);
    for (const invalid of [{}, { ...body, reason: 'owner_change' }, { ...body, force: true }]) {
        assert.equal((await post(path + '/prepare', invalid, 400)).error, 'invalid_reset');
    }
    assert.equal((await impact()).blocked, 'otp_required');
    assert.equal((await post(path + '/prepare', body, 409)).error, 'otp_required');
    const replacement = await enroll({ purpose: 'replace', target_id: (await member.controllers(memberToken)).current_id }, member);
    secrets.push(replacement);
    if (!admin.preview) {
        await nextWindow();
        const old = await prepare();
        const challenge = await owner.requestControllerChallenge({ purpose: 'unlink', target_id: (await owner.controllers(extraToken)).current_id });
        await execute(old, 409);
        assert.equal((await post(path + '/prepare', body, 409)).error, 'otp_pending');
        await owner.cancelControllerChallenge(challenge.challenge_id);
        await nextWindow();
        console.log('PASS: isolated trial routes and key, unverified member and in-flight OTP blocked');
    }

    async function pc(token, suffix = '', input) {
        const response = await fetch(origin + '/v1/pc' + suffix, {
            method: input ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
            body: JSON.stringify(input),
        });
        assert.equal(response.status, token ? 200 : 201);
        return response.json();
    }
    const second = (await pc(null, '/enroll', {})).agent_token;
    secrets.push(second);
    const claimPc = async (token, client, controller) => {
        const qr = (await pc(token, '/qr', { name: 'Trial PC', device_id: null })).qr;
        await client.previewAccess(qr, controller);
        await client.requestAccess(qr, controller);
        return (await pc(token, '/confirm', { claim_id: (await pc(token)).claim_id })).device_id;
    };
    const other = await claimPc(second, member, replacement);
    const invite = (await pc(second, '/qr', { name: 'Trial PC', device_id: other })).qr;
    await owner.previewAccess(invite, extraToken);
    await owner.requestAccess(invite, extraToken);
    // Start the live trial with both registrations already persisted. No restart
    // between opening the new tickets, resetting, and registering the PC again.
    await restart();
    const shared = await issue();
    const { qr } = await pending('/qr', { name: 'Unregistered' });
    if (!admin.preview) {
        const obsolete = await prepare();
        const latest = await prepare();
        await execute(obsolete, 409);
        await execute(latest, 409, 'Trial-INVALID');
        await owner.previewAccess(qr, extraToken);
        await execute(latest, 409);
    } else {
        await owner.previewAccess(qr, extraToken);
    }
    await owner.requestAccess(qr, extraToken);
    const claim = (await pending()).claim_id;
    assert.ok(claim);
    secrets.push(qr, shared, claim);
    await owner.previewUnlink(device, extraToken);
    const beforeSession = admin.preview ? null : await prepare();
    const socket = new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
        headers: { Authorization: 'Bearer ' + agent, 'Link-Device-Id': device, 'Link-Protocol': '6' },
    });
    let mine, theirs, operation;
    const stop = owner.subscribe(s => { mine = s; });
    const stopMember = member.subscribe(s => { theirs = s; });
    try {
        await once(socket, 'open');
        const send = frame => { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame)); };
        send({ type: 'hello', mode: 'launcher', version: 6 });
        await waitFor(() => mine?.devices.some(d => d.online) && theirs?.devices.length === 2, 'both accounts connected');
        if (admin.preview) return await preview(send);
        await execute(beforeSession, 409);
        const before = await impact();
        check(before);
        const report = await read('/system');
        check(report);
        assert.equal(report.trial, trial);
        assert.equal(report.mock_otp, true);
        assert.deepEqual(report.pcs, { registered: 2, online: 1, protocols: { 6: 1 } });
        assert.deepEqual(before.history, { commands: 2, request_keys: 2, review_commands: [] });
        assert.equal(before.accounts.length, 2);
        assert.equal(before.accounts.flatMap(a => a.phones).length, 3);
        assert.deepEqual(before.pcs.map(p => p.device_id), [device, other]);
        assert.deepEqual(before.pcs.flatMap(p => p.members.map(m => m.role)), ['member', 'pending']);
        assert.deepEqual([before.qr_count, before.claim_count, before.unlink_count, before.session_count], [1, 1, 1, 1]);
        const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
        try {
            db.exec("CREATE TRIGGER no_trial BEFORE INSERT ON admin_trial_resets WHEN NEW.result='removed' BEGIN SELECT RAISE(ABORT,'test'); END");
            const id = await prepare();
            await execute(id, 503);
            await execute(id, 409);
            db.exec('DROP TRIGGER no_trial');
            db.exec('CREATE TABLE held (id TEXT REFERENCES controllers(id) DEFERRABLE INITIALLY DEFERRED)');
            db.exec('INSERT INTO held SELECT id FROM controllers LIMIT 1');
            await execute(await prepare(), 503);
            db.exec('DROP TABLE held');
        } finally { db.close(); }
        assert.deepEqual({ ...await impact(), at_ms: before.at_ms }, before);
        assert.equal((await pending()).claim_id, claim);
        assert.ok((await phone.controllers(keptToken)).current_id);
        console.log('PASS: stale QR and session confirmations, audit and commit failure keep both PCs, phones and live connections');
        if (process.env.LINK_ADMIN_BROWSER) {
            const { resetTrialInBrowser } = await import('./admin-browser.mjs');
            operation = await resetTrialInBrowser({ base, admin, before, check });
        } else {
            operation = await prepare();
            assert.deepEqual(await execute(operation, 200), { operation_id: operation, trial, result: 'removed' });
        }
        await waitFor(() => !mine.devices.length && !theirs.devices.length && socket.readyState === WebSocket.CLOSED,
            'both accounts updated and Agent disconnected');
    } finally {
        stop();
        stopMember();
        socket.terminate();
    }
    await execute(operation, 409);
    const after = await impact();
    assert.deepEqual((await read('/system')).pcs, { registered: 0, online: 0, protocols: {} });
    assert.equal(after.blocked, 'empty_trial');
    assert.deepEqual(after.history, { commands: 2, request_keys: 2, review_commands: [] });
    assert.deepEqual([after.accounts, after.pcs, after.qr_count, after.claim_count, after.unlink_count, after.session_count],
        [[], [], 0, 0, 0, 0]);
    assert.equal((await pending()).claim_id, null);
    assert.equal((await pc(agent)).device_id, null);
    assert.equal((await pc(second)).device_id, null);
    await assert.rejects(member.previewAccess(shared, replacement), { status: 404 });
    for (const [client, token] of [[owner, extraToken], [phone, keptToken], [member, replacement]]) {
        const state = await client.controllers(token);
        assert.ok(state.registered_before && !state.current_id && !state.controllers.length);
    }
    const { resets } = await read('/resets');
    check(resets);
    assert.equal(resets[0].operation_id, operation);
    assert.deepEqual(resets.map(row => row.result), ['removed', 'failed', 'failed', 'changed', 'changed', 'changed']);
    assert.deepEqual(['trial', 'account_count', 'pc_count', 'phone_count', 'member_count', 'pending_count'].map(k => resets[0][k]),
        [trial, 2, 2, 3, 1, 1]);
    const fresh = (await pc(agent, '/qr', { name: 'Trial PC', device_id: null })).qr;
    await assert.rejects(owner.previewAccess(fresh), { status: 403 });
    await assert.rejects(owner.previewAccess(fresh, extraToken), { status: 403 });
    const token = await enroll({ purpose: 'register' });
    const registered = await claimPc(agent, owner, token);
    assert.ok(registered && registered !== device);
    assert.deepEqual((await impact()).history, after.history);
    await restart();
    assert.deepEqual((await read('/resets')).resets, resets);
    assert.equal((await owner.devices()).devices[0].id, registered);
    assert.deepEqual((await member.devices()).devices, []);
    console.log('PASS: whole trial reset, subscriptions, old credentials denied, OTP and fresh PC ID without restart, audit survives restart');
}
