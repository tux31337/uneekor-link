import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scratch, waitFor } from '../processes.mjs';

export async function checkPhoneReset({
    base, origin, admin, read, phoneImpact, missingPhone, checkPrivate, ownerAccount,
    owner, phone, member, device, agent, pending, restart, nextWindow, enroll,
    kept, added, key, memberToken, keptToken, extraToken,
}) {
    const headers = { Authorization: 'LinkAdmin ' + admin.phoneReset.token, 'Content-Type': 'application/json' };
    const path = alias => '/phones/' + alias + '/reset';
    const account = (await ownerAccount()).account;
    const raw = (await owner.controllers(extraToken)).current_id;
    const privateValues = [key, agent, raw, extraToken, keptToken, memberToken];
    const check = data => {
        const text = JSON.stringify(data);
        checkPrivate(text);
        for (const value of privateValues) assert.ok(!text.includes(value));
    };
    async function change(url, body, status) {
        const res = await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
        assert.equal(res.status, status, url);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const data = await res.json();
        check(data);
        return data;
    }
    async function prepare(alias) {
        const data = await change(path(alias) + '/prepare', { reason: 'reregister' }, 200);
        assert.deepEqual(data.preview, { ...await phoneImpact(alias), at_ms: data.preview.at_ms });
        assert.equal(data.reason, 'reregister');
        assert.equal(data.expires_in, 60);
        assert.match(data.actor, /^Admin-[A-F0-9]{10}$/);
        return data.confirmation_id;
    }
    async function execute(alias, confirmation_id, status) {
        const res = await change(path(alias), { confirmation_id }, status);
        if (status === 409) assert.equal(res.error, 'registration_changed');
        if (status === 503) assert.equal(res.error, 'reset_failed');
        if (status === 200) assert.deepEqual(res, { operation_id: confirmation_id, phone: alias, result: 'removed' });
    }
    assert.equal((await read('/accounts')).can_reset_phone, false);
    assert.equal((await (await fetch(base + '/accounts', { headers })).json()).can_reset_phone, true);
    assert.equal((await (await fetch(base + '/devices', { headers })).json()).can_reset, false);
    for (const suffix of ['/prepare', '']) {
        const url = path(added) + suffix;
        for (const [Authorization, status] of [['LinkAdmin ' + admin.token, 403], ['Bearer ' + agent, 401], ['', 401]]) {
            assert.equal((await fetch(base + url, { method: 'POST', headers: { Authorization } })).status, status);
        }
        assert.equal((await fetch(origin + url, { method: 'POST' })).status, 404);
        assert.equal((await fetch(base + '/devices/' + device + '/reset' + suffix, { method: 'POST', headers })).status, 404);
    }
    for (const body of [{}, { reason: 'owner_change' }, { reason: 'test_cleanup', token: extraToken }]) {
        assert.equal((await change(path(added) + '/prepare', body, 400)).error, 'invalid_reset');
    }
    assert.equal((await change(path(raw) + '/prepare', { reason: 'reregister' }, 400)).error, 'invalid_phone');
    const expired = await prepare(added);
    await nextWindow();
    await execute(added, expired, 409);
    const staleTarget = await prepare(added);
    const staleOther = await prepare(kept);
    const token = await enroll({ purpose: 'replace', target_id: raw });
    const current = (await owner.controllers(token)).current_id;
    privateValues.push(token, current);
    await missingPhone(added);
    await execute(added, staleTarget, 409);
    await execute(kept, staleOther, 409);
    const target = (await ownerAccount()).phones.find(p => p.phone !== kept).phone;
    assert.notEqual(target, added);
    const older = await prepare(target);
    const latest = await prepare(target);
    await execute(target, older, 409);
    await execute(kept, latest, 409);
    console.log('PASS: phone-only authorization, restart, same-name OTP replacement and stale confirmations');

    const { qr } = await pending('/qr', { name: 'Other PC' });
    privateValues.push(qr);
    await owner.previewAccess(qr, token);
    await owner.requestAccess(qr, token);
    const claim = (await pending()).claim_id;
    assert.ok(claim);
    // Reject the success record after the DELETE. Both the credential and live QR must survive.
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
    try {
        db.exec("CREATE TRIGGER no_phone_success BEFORE INSERT ON admin_phone_resets WHEN NEW.result='removed' BEGIN SELECT RAISE(ABORT,'test'); END");
        await execute(target, latest, 503);
        db.exec('DROP TRIGGER no_phone_success');
    } finally {
        db.close();
    }
    await execute(target, latest, 409);
    assert.equal((await pending()).claim_id, claim);
    assert.equal((await owner.controllers(token)).current_id, current);
    assert.equal((await owner.previewUnlink(device, token)).member_count, 1);
    const before = await phoneImpact(target);
    let updates = 0;
    const stop = owner.subscribe(() => { updates++; });
    let id;
    try {
        await waitFor(() => updates, 'owner subscription');
        if (process.env.LINK_ADMIN_BROWSER) {
            const { resetPhoneInBrowser } = await import('./admin-browser.mjs');
            id = await resetPhoneInBrowser({ base, admin, account, target, kept, check });
        } else {
            id = await prepare(target);
            await execute(target, id, 200);
        }
        await waitFor(() => updates >= 2, 'owner update after phone reset');
    } finally {
        stop();
    }
    await execute(target, id, 409);
    await missingPhone(target);
    assert.equal((await pending()).claim_id, null);
    assert.equal((await owner.controllers(token)).current_id, null);
    assert.equal((await owner.devices()).devices[0].role, 'owner');
    await assert.rejects(owner.previewUnlink(device, token), { status: 403 });
    await assert.rejects(owner.openLauncher(device, key, token), { status: 403 });
    assert.ok((await phone.controllers(keptToken)).current_id);
    assert.equal((await phone.previewUnlink(device, keptToken)).member_count, 1);
    assert.equal((await phone.openLauncher(device, key, keptToken)).outcome, 'disconnected_before_start');
    assert.ok((await member.controllers(memberToken)).current_id);
    assert.equal((await member.devices()).devices[0].role, 'member');
    const after = await phoneImpact(kept);
    assert.deepEqual(after, { ...before, phone: kept, at_ms: after.at_ms, remaining_phones: [] });
    assert.equal((await change(path(kept) + '/prepare', { reason: 'reregister' }, 409)).error, 'last_phone');
    const { resets } = await read('/resets');
    check(resets);
    assert.deepEqual(resets.map(r => r.result), ['removed', 'failed', 'changed', 'changed']);
    assert.deepEqual(resets.map(r => r.phone), [target, target, kept, added]);
    assert.equal(resets[0].operation_id, id);
    assert.ok(resets.every(r => r.account === account && r.actor === resets[0].actor &&
        r.reason === 'reregister' && Number.isSafeInteger(r.at_ms)));
    console.log('PASS: audit rollback, QR cleanup, owner subscription, revoked key denied, remaining grants and last phone protected');

    await nextWindow();
    assert.deepEqual((await read('/resets')).resets, resets);
    await execute(target, id, 409);
    const fresh = await enroll({ purpose: 'register' });
    const newId = (await owner.controllers(fresh)).current_id;
    assert.ok(newId && newId !== current);
    assert.equal((await owner.controllers(token)).current_id, null);
    assert.equal((await owner.previewUnlink(device, fresh)).member_count, 1);
    await missingPhone(target);
    assert.equal((await ownerAccount()).phones.length, 2);
    await restart(undefined, { disableAdmin: true });
    assert.equal((await owner.controllers(fresh)).current_id, newId);
    assert.ok((await phone.controllers(keptToken)).current_id);
    await assert.rejects(owner.openLauncher(device, randomUUID(), token), { status: 403 });
    console.log('PASS: phone audit survives restart, OTP re-registration with a fresh ID and old credential still rejected without admin');
}
