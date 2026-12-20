import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scratch, waitFor } from '../processes.mjs';

export async function checkAccountReset({
    base, origin, admin, read, accountImpact, checkPrivate, ownerAccount, owner, phone, member,
    device, agent, pending, restart, nextWindow, enroll, issue, key, memberToken, keptToken, extraToken,
}) {
    const { account } = await ownerAccount();
    const before = await accountImpact(account);
    const other = before.owned[0].members[0].account;
    const headers = { Authorization: 'LinkAdmin ' + admin.accountReset.token, 'Content-Type': 'application/json' };
    const path = alias => '/accounts/' + alias + '/reset';
    const check = data => {
        const text = JSON.stringify(data);
        checkPrivate(text);
        for (const value of [agent, key, keptToken, extraToken, memberToken]) assert.ok(!text.includes(value));
    };
    async function change(url, body, status) {
        const res = await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
        assert.equal(res.status, status, url);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const data = await res.json();
        check(data);
        return data;
    }
    const execute = (confirmation_id, status, alias = account) =>
        change(path(alias), { confirmation_id }, status);
    const body = { reason: 'reregister' };
    async function prepare() {
        const data = await change(path(account) + '/prepare', body, 200);
        assert.deepEqual(data.preview, { ...await accountImpact(account), at_ms: data.preview.at_ms, blocked: null });
        assert.equal(data.expires_in, 60);
        return data.confirmation_id;
    }
    assert.equal((await read('/accounts')).can_reset_account, false);
    assert.equal((await (await fetch(base + '/accounts', { headers })).json()).can_reset_account, true);
    for (const suffix of ['/prepare', '']) {
        const url = path(account) + suffix;
        for (const [Authorization, status] of [['LinkAdmin ' + admin.token, 403], ['Bearer ' + agent, 401], ['', 401]]) {
            assert.equal((await fetch(base + url, { method: 'POST', headers: { Authorization } })).status, status);
        }
        assert.equal((await fetch(origin + url, { method: 'POST' })).status, 404);
    }
    assert.equal((await change(path(other) + '/prepare', body, 409)).error, 'otp_required');
    for (const invalid of [{}, { reason: 'owner_change' }, { ...body, force: true }]) {
        assert.equal((await change(path(account) + '/prepare', invalid, 400)).error, 'invalid_reset');
    }
    const stale = await prepare();
    await nextWindow();
    await execute(stale, 409);
    const first = await prepare();
    const target_id = (await owner.controllers(extraToken)).current_id;
    const otp = await owner.requestControllerChallenge({ purpose: 'unlink', target_id });
    await execute(first, 409);
    assert.equal((await change(path(account) + '/prepare', body, 409)).error, 'otp_pending');
    await owner.cancelControllerChallenge(otp.challenge_id);
    const older = await prepare();
    const latest = await prepare();
    await execute(older, 409);
    await execute(latest, 409, other);
    const sharedQr = await issue();
    await execute(latest, 409);
    const { qr } = await pending('/qr', { name: 'Other PC' });
    await owner.previewAccess(qr, extraToken);
    await owner.requestAccess(qr, extraToken);
    const claim = (await pending()).claim_id;
    assert.ok(claim);
    const id = await prepare();
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
    try {
        db.exec("CREATE TRIGGER no_account_success BEFORE INSERT ON admin_account_resets WHEN NEW.result='removed' BEGIN SELECT RAISE(ABORT,'test'); END");
        assert.equal((await execute(id, 503)).error, 'reset_failed');
        db.exec('DROP TRIGGER no_account_success');
        const held = await prepare();
        db.exec('CREATE TABLE held_phone (id TEXT REFERENCES controllers(id) DEFERRABLE INITIALLY DEFERRED)');
        db.prepare('INSERT INTO held_phone VALUES (?)').run(target_id);
        assert.equal((await execute(held, 503)).error, 'reset_failed');
        db.exec('DROP TABLE held_phone');
        await execute(held, 409);
    } finally { db.close(); }
    await execute(id, 409);
    assert.equal((await pending()).claim_id, claim);
    assert.equal((await owner.controllers(extraToken)).current_id, target_id);
    assert.equal((await owner.previewUnlink(device, extraToken)).member_count, 1);
    assert.equal((await phone.previewAccess(sharedQr, keptToken)).intent, 'owner');
    console.log('PASS: scoped account reset, OTP in progress, stale confirmation, audit failure preserves registrations and QR');

    let mine, theirs, operation;
    const stop = owner.subscribe(s => { mine = s; });
    const stopMember = member.subscribe(s => { theirs = s; });
    try {
        await waitFor(() => mine?.devices.length && theirs?.devices.length, 'registered subscriptions');
        if (process.env.LINK_ADMIN_BROWSER) {
            const { resetAccountInBrowser } = await import('./admin-browser.mjs');
            operation = await resetAccountInBrowser({ base, admin, account, other, check });
        } else {
            operation = await prepare();
            assert.deepEqual(await execute(operation, 200), { operation_id: operation, account, result: 'removed' });
        }
        await waitFor(() => !mine.devices.length && !theirs.devices.length, 'both subscriptions updated');
    } finally { stop(); stopMember(); }
    await execute(operation, 409);
    assert.equal((await pending()).claim_id, null);
    assert.equal((await owner.controllers(extraToken)).registered_before, true);
    assert.deepEqual((await phone.controllers(keptToken)).controllers, []);
    assert.ok((await member.controllers(memberToken)).current_id);
    await assert.rejects(member.previewAccess(sharedQr, memberToken), { status: 404 });
    const after = await accountImpact(account);
    assert.deepEqual(after.account_history, before.account_history);
    for (const field of ['phones', 'owned', 'shared', 'pending']) assert.deepEqual(after[field], []);
    assert.equal((await change(path(account) + '/prepare', body, 409)).error, 'empty_account');
    const { resets } = await read('/resets');
    check(resets);
    assert.deepEqual(resets.map(r => r.result), ['removed', 'failed', 'failed', 'changed', 'changed']);
    assert.equal(resets[0].operation_id, operation);
    assert.ok(resets.every(r => r.account === account && r.phone_count === 2 && r.owned_count === 1));
    await nextWindow();
    assert.deepEqual((await read('/resets')).resets, resets);
    async function pc(suffix = '', body) {
        const res = await fetch(origin + '/v1/pc' + suffix, { method: body ? 'POST' : 'GET',
            headers: { Authorization: 'Bearer ' + agent, 'Content-Type': 'application/json' },
            body: JSON.stringify(body) });
        assert.equal(res.status, 200);
        return res.json();
    }
    assert.equal((await pc()).device_id, null);
    const fresh = (await pc('/qr', { name: 'Re-registered PC', device_id: null })).qr;
    await assert.rejects(owner.previewAccess(fresh), { status: 403 });
    await assert.rejects(owner.previewAccess(fresh, extraToken), { status: 403 });
    const token = await enroll({ purpose: 'register' });
    assert.equal((await owner.previewAccess(fresh, token)).intent, 'claim');
    await owner.requestAccess(fresh, token);
    const registered = await pc('/confirm', { claim_id: (await pc()).claim_id });
    assert.ok(registered.device_id && registered.device_id !== device);
    await restart(undefined, { disableAdmin: true });
    assert.equal((await owner.devices()).devices[0].id, registered.device_id);
    assert.equal((await owner.controllers(extraToken)).current_id, null);
    assert.deepEqual((await member.devices()).devices, []);
    console.log('PASS: account audit and commands retained, QR bypass refused, OTP then same installation with fresh registration');
}
