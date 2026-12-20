import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scratch, waitFor } from '../processes.mjs';

export async function checkMemberReset({
    base, admin, read, memberPath, memberImpact, checkRemovedMember, impact, checkPrivate,
    device, other, owner, member, stranger, a, b, c, issue, stale, previousKey, previousCommand, snapshots, restart,
}) {
    const headers = { Authorization: 'LinkAdmin ' + admin.memberReset.token, 'Content-Type': 'application/json' };
    const path = id => memberPath(device, id);
    const pc = await impact(device);
    const approved = pc.members.find(m => m.role === 'member').application_id;
    const pending = pc.members.find(m => m.role === 'pending').application_id;
    const devices = await (await fetch(base + '/devices', { headers })).json();
    assert.ok(devices.can_reset_member && !devices.can_reset);
    assert.equal((await (await fetch(base + '/accounts', { headers })).json()).can_reset_phone, false);

    async function post(url, body, status) {
        const res = await fetch(base + url, { method: 'POST', headers, body: JSON.stringify(body) });
        assert.equal(res.status, status, url);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const data = await res.json();
        checkPrivate(JSON.stringify(data));
        return data;
    }
    async function prepare(id, role) {
        const data = await post(path(id) + '/prepare', { role, reason: 'reapply' }, 200);
        assert.deepEqual(data.preview, { ...await memberImpact(device, id), at_ms: data.preview.at_ms });
        assert.equal(data.reason, 'reapply');
        assert.equal(data.expires_in, 60);
        assert.match(data.actor, /^Admin-[A-F0-9]{10}$/);
        return data.confirmation_id;
    }
    async function execute(id, confirmation_id, status) {
        const result = await post(path(id), { confirmation_id }, status);
        if (status === 409) assert.equal(result.error, 'registration_changed');
        if (status === 503) assert.equal(result.error, 'reset_failed');
        if (status === 200) assert.deepEqual(result, {
            operation_id: confirmation_id, device_id: device, application_id: id,
            role: id === approved ? 'member' : 'pending', result: 'removed',
        });
    }
    async function apply(client, token, qr) {
        assert.equal((await client.previewAccess(qr, token)).intent, 'request');
        await client.requestAccess(qr, token);
        const id = (await client.devices()).access[0].id;
        await waitFor(() => snapshots().own?.access.some(r => r.id === id && !r.approved), 'new pending on owner');
        return id;
    }
    const cancel = { role: 'pending', reason: 'reapply' };
    for (const body of [{ reason: 'reapply' }, { ...cancel, role: 'owner' }, { ...cancel, reason: 'owner_change' },
        { ...cancel, account: 'secret-test-input' }]) {
        assert.equal((await post(path(pending) + '/prepare', body, 400)).error, 'invalid_reset');
    }
    await post(memberPath(other, pending) + '/prepare', cancel, 404);
    const phone = (await memberImpact(device, approved)).phones[0];
    for (const suffix of ['', '/prepare']) {
        for (const target of ['/devices/' + device, '/phones/' + phone]) {
            assert.equal((await fetch(base + target + '/reset' + suffix, { method: 'POST', headers })).status, 404);
        }
    }
    const old = await prepare(pending, 'pending');
    const latest = await prepare(pending, 'pending');
    await execute(pending, old, 409);
    await execute(approved, latest, 409);
    await post(memberPath(other, pending), { confirmation_id: latest }, 409);
    await owner.decideAccess(pending, 'approve', a);
    await execute(pending, latest, 409);
    assert.equal((await post(path(pending) + '/prepare', cancel, 409)).error, 'registration_changed');
    assert.equal((await memberImpact(device, pending)).role, 'member');
    await stranger.decideAccess(pending, 'leave', c);
    const withdrawn = await apply(stranger, c, stale);
    const superseded = await prepare(withdrawn, 'pending');
    await stranger.decideAccess(withdrawn, 'withdraw', c);
    const replacement = await apply(stranger, c, await issue());
    assert.notEqual(replacement, withdrawn);
    await execute(withdrawn, superseded, 409);
    await execute(replacement, superseded, 409);
    await post(path(withdrawn) + '/prepare', cancel, 404);
    await waitFor(() => snapshots().waiting?.access[0]?.id === replacement, 'replacement still pending');

    const qr = await issue();
    const failed = await prepare(approved, 'member');
    const deferred = await prepare(replacement, 'pending');
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
    try {
        db.exec("CREATE TRIGGER stop_audit BEFORE INSERT ON admin_member_resets WHEN NEW.result='removed' " +
            "BEGIN SELECT RAISE(FAIL, 'no audit'); END");
        await execute(approved, failed, 503);
        db.exec('DROP TRIGGER stop_audit');
        assert.equal((await member.command(previousCommand)).id, previousCommand);
        db.exec('CREATE TABLE held_member (id TEXT REFERENCES members(id) DEFERRABLE INITIALLY DEFERRED)');
        db.prepare('INSERT INTO held_member VALUES (?)').run(replacement);
        await execute(replacement, deferred, 503);
        db.exec('DROP TABLE held_member');
    } finally { db.close(); }
    await execute(approved, failed, 409);
    await execute(replacement, deferred, 409);
    assert.equal((await owner.previewAccess(qr, a)).intent, 'owner');
    assert.equal((await impact(device)).members.length, 2);
    assert.ok(snapshots().joined.devices.some(d => d.id === device && d.online));
    const removed = [];
    for (const id of [replacement, approved]) {
        const target = await memberImpact(device, id);
        let operation;
        if (process.env.LINK_ADMIN_BROWSER) {
            const { resetMemberInBrowser } = await import('./admin-browser.mjs');
            operation = await resetMemberInBrowser({ base, admin, target, checkPrivate });
        } else {
            operation = await prepare(id, target.role);
            await execute(id, operation, 200);
        }
        removed.push(operation);
        await execute(id, operation, 409);
        await waitFor(() => {
            const { own, joined, waiting } = snapshots();
            const applicant = id === approved ? joined : waiting;
            return !own.access.some(r => r.id === id) && !applicant.access.some(r => r.id === id);
        }, 'owner and applicant subscriptions after member reset');
        await checkRemovedMember(target);
        const current = await impact(device);
        assert.ok(current.agent_session && current.qr_active);
        assert.deepEqual(current.preserved, pc.preserved);
        assert.equal((await owner.previewAccess(qr, a)).intent, 'owner');
        await assert.rejects(owner.decideAccess(id, 'approve', a), { status: 404 });
    }
    assert.deepEqual(snapshots().joined.devices.map(d => d.id), [other]);
    await assert.rejects(member.command(previousCommand), { status: 404 });
    await assert.rejects(member.openLauncher(device, previousKey, b), { status: 404 });
    const { resets } = await read('/resets');
    checkPrivate(JSON.stringify(resets));
    assert.deepEqual(resets.map(r => r.result), ['removed', 'removed', 'failed', 'failed', 'changed', 'changed']);
    assert.deepEqual(resets.map(r => r.operation_id), [...removed.reverse(), deferred, failed, superseded, latest]);
    assert.deepEqual(resets.map(r => r.application_id), [approved, replacement, replacement, approved, withdrawn, pending]);
    assert.deepEqual(resets.map(r => r.role), ['member', 'pending', 'pending', 'member', 'pending', 'pending']);
    assert.ok(resets.every(r => r.device_id === device && r.name === pc.name && r.reason === 'reapply' &&
        r.account === pc.members.find(m => m.role === r.role).account && r.actor === resets[0].actor));
    await restart();
    assert.deepEqual((await read('/resets')).resets, resets);
    await waitFor(() => {
        const { own, joined, waiting } = snapshots();
        return own?.access.length === 0 && joined?.access.length === 0 && waiting?.access.length === 0;
    }, 'both removals persisted across restart');
    const fresh = await apply(member, b, await issue());
    assert.notEqual(fresh, approved);
    await owner.decideAccess(fresh, 'approve', a);
    assert.equal((await member.openLauncher(device, previousKey, b)).id, previousCommand);
    assert.notEqual(await apply(stranger, c, await issue()), replacement);
    console.log('PASS: member reset approval race, reapplication, audit rollback, both subscriptions, retained QR and replay');
}
