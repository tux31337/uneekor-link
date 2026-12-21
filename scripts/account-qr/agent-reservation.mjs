import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, stop, waitFor } from '../processes.mjs';
import { observe } from './agent-activity.mjs';

export function checkAdmission(device, accepted, rejected, frames) {
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
    try {
        const rows = db.prepare('SELECT id FROM commands WHERE device_id=?').all(device);
        assert.deepEqual(rows.map(r => r.id).sort(), accepted.toSorted());
        for (const k of rejected) assert.equal(db.prepare('SELECT 1 FROM request_keys WHERE key=?').get(k), undefined);
    } finally {
        db.close();
    }
    for (const type of ['offer', 'start', 'started']) {
        assert.deepEqual(frames.filter(f => f.type === type).map(f => f.command_id), accepted, type);
    }
}

export async function checkReservations({ folder, step, duringPolicy, owner, device, token, relay, restarted, restart, host }) {
    const send = (action, key = randomUUID()) => owner.sendCommand(device, 'launcher.' + action, key, token);
    const journal = (id, suffix) => readFile(join(folder, device, id + '.' + suffix), 'utf8');
    const done = id => waitFor(() => journal(id, 'done').catch(() => null), 'Agent journal acknowledgement');
    const key = randomUUID();
    const rejected = [];
    const offset = relay.frames.length;
    async function blocked() {
        const fresh = randomUUID();
        await assert.rejects(send('open', fresh), { status: 409, code: 'update_in_progress' });
        rejected.push(fresh);
    }
    async function checkStopped() {
        await observe(folder);
        await step('pause-after-stop', 'Update Stopped');
        const [, previous] = await Promise.all([blocked(), send('open', key)]);
        assert.deepEqual(previous, result);
    }
    const hold = type => waitFor(() => relay.held, 'held ' + type);
    const actions = () => readFile(join(folder, 'actions'), 'utf8');
    let id;
    // Keep the mock activity sample idle. Only the server and the live journal see this command.
    await observe(folder);
    relay.holdNext('received');
    await duringPolicy('Command Deferred', async () => {
        ({ id } = await send('open', key));
        await hold('received');
    });
    assert.equal((await owner.command(id, token)).state, 'accepted');
    const received = relay.held;
    relay.holdNext('finished');
    received();
    const finished = await hold('finished');
    await duringPolicy('Command Deferred');
    assert.equal((await owner.command(id, token)).state, 'running');
    relay.holdNext('result_ack');
    finished();
    const ack = await hold('result_ack');
    const result = await owner.command(id, token);
    assert.equal(result.outcome, 'window_visible');
    const pending = await journal(id, 'pending');
    await duringPolicy('PendingResult Deferred');
    assert.equal(await journal(id, 'pending'), pending);
    assert.ok(!(await readdir(folder)).includes('update'));
    ack();
    assert.equal(await done(id), pending);
    console.log('PASS: accepted and running command, then stored result awaiting local acknowledgement kept A');

    await step('pause-before-stop', 'Update Prepared');
    await blocked();
    assert.deepEqual(await send('open', key), result);
    assert.deepEqual(await owner.command(id, token), result);
    // A duplicate report is still acknowledged, without another grant or window action.
    finished();
    await waitFor(() => relay.frames.filter(f => f.command_id === id && f.type === 'result_ack').length === 2,
        'duplicate result acknowledged during reservation');
    await observe(folder, { Game: 'Running' });
    await step('continue', 'Game Deferred');
    const afterCancel = await send('minimize');
    await done(afterCancel.id);
    assert.equal(await actions(), 'Open\nMinimize\n');
    console.log('PASS: reserved PC rejected fresh key, recovered original key and result, resumed after cancellation');

    await observe(folder);
    await step('pause-before-stop', 'Update Prepared');
    await blocked();
    // Keep the updater paused. Only server expiry can reopen admission here.
    await delay(10100);
    const afterExpiry = await send('maximize');
    await done(afterExpiry.id);
    await step('continue', 'ReservationExpired Deferred');
    assert.equal(await actions(), 'Open\nMinimize\nMaximize\n');
    console.log('PASS: expiry reopened admission, stale attempt could not stop A');

    await observe(folder);
    await step('pause-before-stop', 'Update Prepared');
    relay.reconnect();
    await restarted();
    await blocked();
    await step('continue', 'ReservationChanged Deferred');
    assert.deepEqual(await send('open', key), result);
    assert.equal(await actions(), 'Open\nMinimize\nMaximize\n');
    await stop(host.child);
    console.log('PASS: reconnect invalidated the old session before shutdown');

    await checkStopped();
    // Restart the same server with the trial route disabled, like a pre-reservation server.
    await restart(undefined, { reservations: false });
    await step('continue', 'ReservationUnsupported Deferred');
    await restarted();
    await duringPolicy('ReservationUnsupported Deferred');
    assert.equal(await done(id), pending);
    await restart();
    await restarted();
    console.log('PASS: lost server support after A shutdown restarted only A and blocked another attempt');

    await checkStopped();
    const phase = await step('continue', ['Registered Committed', 'Registered WaitingForConnection']);
    checkAdmission(device, [id, afterCancel.id, afterExpiry.id], rejected, relay.frames.slice(offset));
    assert.equal(await done(id), pending);
    console.log('PASS: admission stayed closed across A shutdown, no blocked keys or queued commands');
    return phase;
}
