import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { json } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { host } from '../local-tls.mjs';
import { scratch, stop, waitFor } from '../processes.mjs';
import { observe } from './agent-activity.mjs';
import { checkAdmission } from './agent-reservation.mjs';

export function confirmationDeadline(device, ticket) {
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
    try {
        const row = db.prepare('SELECT session,attempt,until_ms FROM agent_fences WHERE device=?').get(device);
        if (!row) return undefined;
        assert.equal(row.session, ticket.session_id);
        assert.equal(row.attempt, ticket.attempt_id);
        return row.until_ms;
    } finally {
        db.close();
    }
}

// Only intercept the loopback PC route. Keep a delayed request body, never its Bearer header.
export function reservationRelay(port) {
    const path = '/v1/pc/update-trial';
    const history = [];
    let loseReply = false, delayRelease = false, delayed;
    async function forward(req, res) {
        if (req.method !== 'POST' || req.url !== path) return res.writeHead(404).end();
        const request = await json(req);
        async function post(body) {
            const response = await fetch('http://' + host + ':' + port + path, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2500),
                headers: { 'x-forwarded-for': host, authorization: req.headers.authorization,
                    'content-type': 'application/json' },
                body: JSON.stringify(body),
            });
            const raw = await response.text();
            const reply = raw ? JSON.parse(raw) : {};
            history.push({ operation: body.operation, ticket: body.ticket ?? reply.ticket,
                status: response.status, error: reply.error, ttl: reply.ttl_ms, at: performance.now() });
            return { status: response.status, raw };
        }
        if (delayRelease && request.operation === 'release') {
            delayRelease = false;
            delayed = request;
            return res.destroy();
        }
        const { status, raw } = await post(request);
        if (request.operation === 'reserve' && status === 200) {
            if (loseReply) {
                loseReply = false;
                // Leave the request unanswered until the parent terminates the waiting updater.
                return;
            }
            if (delayed && delayed.device_id === request.device_id) {
                await post(delayed);
                delayed = undefined;
            }
        }
        res.writeHead(status, { 'content-type': 'application/json' }).end(raw);
    }
    return {
        path, history,
        handle(req, res) {
            forward(req, res).catch(error => {
                console.error('Reservation relay failed:', error.name);
                res.destroy();
            });
        },
        loseNextReply() { loseReply = true; },
        delayNextRelease() { delayRelease = true; },
    };
}

export async function checkReservationRecovery({ folder, step, duringPolicy, restartDuringReserve, owner, device, token,
    relay, restarted, restart, host: launcher }) {
    const { reservations } = relay;
    const { history } = reservations;
    const offset = relay.frames.length;
    const connections = relay.devices.length;
    const rejected = [];
    const send = key => owner.sendCommand(device, 'launcher.open', key, token);
    const key = randomUUID();
    const { id } = await send(key);
    const done = () => readFile(join(folder, device, id + '.done'), 'utf8');
    const receipt = await waitFor(() => done().catch(() => null), 'A acknowledged the original command');
    const result = await owner.command(id, token);
    assert.equal(result.outcome, 'window_visible');
    await stop(launcher.child);

    async function blocked() {
        const fresh = randomUUID();
        const [, previous] = await Promise.all([
            assert.rejects(send(fresh), { status: 409, code: 'update_in_progress' }), send(key),
        ]);
        rejected.push(fresh);
        assert.deepEqual(previous, result);
    }
    async function checkOriginalOnly() {
        assert.deepEqual(await owner.command(id, token), result);
        assert.equal(await done(), receipt);
        assert.equal(await readFile(join(folder, 'actions'), 'utf8'), 'Open\n');
        checkAdmission(device, [id], rejected, relay.frames.slice(offset));
    }
    let cursor = history.length;
    function expectCall(operation, status, error) {
        const call = history[cursor++];
        assert.ok(call, 'Missing ' + operation + ' request');
        assert.deepEqual([call.operation, call.status, call.error], [operation, status, error]);
        return call;
    }
    async function expire(call) {
        // Measure from the actual server response. Restart and revalidation consume part of the lease.
        assert.equal(call.ttl, 10000);
        await delay(Math.max(0, call.at + call.ttl + 100 - performance.now()));
        await observe(folder);
    }

    reservations.loseNextReply();
    await restartDuringReserve(() => waitFor(() => history.length > cursor, 'reserve accepted before updater exit'));
    const lost = expectCall('reserve', 200);
    assert.equal(history.length, cursor);
    await duringPolicy('ReservationChanged Deferred');
    expectCall('reserve', 409, 'update_in_progress');
    await blocked();
    assert.ok(!(await readdir(folder)).includes('update'));
    assert.equal(relay.devices.length, connections);
    assert.equal(await done(), receipt);
    console.log('PASS: lost reserve reply, new updater attached to the same A, duplicate reservation and command refused');

    // Let a real cancellation leave the updater, then deliver it only after the next reservation.
    await expire(lost);
    await step('pause-before-stop', 'Update Prepared');
    const canceled = expectCall('reserve', 200);
    assert.equal(canceled.ticket.session_id, lost.ticket.session_id);
    assert.notEqual(canceled.ticket.attempt_id, lost.ticket.attempt_id);
    reservations.delayNextRelease();
    await observe(folder, { Game: 'Running' });
    await step('continue', 'Game Deferred');
    await blocked();
    await expire(canceled);
    await step('pause-before-stop', 'Update Prepared');
    const current = expectCall('reserve', 200);
    assert.equal(current.ticket.session_id, canceled.ticket.session_id);
    assert.notEqual(current.ticket.attempt_id, canceled.ticket.attempt_id);
    assert.deepEqual(expectCall('release', 409, 'transition_changed').ticket, canceled.ticket);
    await blocked();
    await observe(folder, { Game: 'Running' });
    await step('continue', 'Game Deferred');
    assert.deepEqual(expectCall('release', 200).ticket, current.ticket);
    assert.equal(relay.devices.length, connections);
    console.log('PASS: delayed release from an expired attempt left the new reservation intact on the same session');

    await observe(folder);
    await step('pause-after-stop', 'Update Stopped');
    const stopped = expectCall('reserve', 200);
    assert.deepEqual(expectCall('check', 200).ticket, stopped.ticket);
    await blocked();
    await restart();
    await step('continue', 'ReservationChanged Deferred');
    assert.deepEqual(expectCall('stopped', 409, 'transition_changed').ticket, stopped.ticket);
    assert.deepEqual(expectCall('release', 409, 'transition_changed').ticket, stopped.ticket);
    await restarted();
    assert.equal(await done(), receipt);
    assert.deepEqual(await send(key), result);
    console.log('PASS: same server restarted after A exited, missing reservation canceled replacement and restored A');

    await observe(folder);
    await step('pause-after-stop', 'Update Stopped');
    const last = expectCall('reserve', 200);
    assert.notEqual(last.ticket.session_id, stopped.ticket.session_id);
    assert.deepEqual(expectCall('check', 200).ticket, last.ticket);
    relay.pauseConnections();
    let deadline;
    // Restart during B startup, as soon as File.Replace creates the backup.
    async function restartAfterReplace() {
        const update = join(folder, 'update');
        const backup = join(update, 'previous.exe');
        const attempt = join(update, 'attempt.json');
        await waitFor(() => existsSync(backup) || !existsSync(attempt), 'A backed up during B startup');
        // A late deferral removes the attempt. Let step() report the actual reason.
        if (!existsSync(backup)) return;
        assert.deepEqual(expectCall('stopped', 200).ticket, last.ticket);
        deadline = confirmationDeadline(device, last.ticket);
        assert.ok(deadline > Date.now());
        await blocked();
        await restart();
    }
    await Promise.all([step('continue', 'Registered WaitingForConnection'), restartAfterReplace()]);
    await step('recover', 'WaitingForConnection');
    await blocked();
    // The relay sees the upgrade before the server processes Hello. Use a fresh subscription
    // so a delayed snapshot from A cannot be mistaken for B coming online.
    let online;
    const unsubscribe = owner.subscribe(snapshot => { online = snapshot.devices.find(pc => pc.id === device)?.online; });
    try {
        await waitFor(() => online === false, 'same PC offline after server restart');
        relay.resume();
        await waitFor(() => online && relay.devices.length === connections + 2, 'B online before confirmation', 25000);
    } finally { unsubscribe(); }
    await expire(last);
    assert.equal((await owner.devices()).devices.find(pc => pc.id === device)?.online, true);
    assert.equal(JSON.parse(await readFile(join(folder, 'update', 'attempt.json'), 'utf8')).Phase, 'WaitingForConnection');
    assert.equal(confirmationDeadline(device, last.ticket), deadline);
    assert.ok(deadline > Date.now());
    await blocked();
    await checkOriginalOnly();
    const phase = await step('recover', 'Committed');
    assert.deepEqual(expectCall('release', 200).ticket, last.ticket);
    assert.equal(confirmationDeadline(device, last.ticket), undefined);
    assert.equal(history.length, cursor);
    assert.deepEqual(await send(key), result);
    await checkOriginalOnly();
    console.log('PASS: restart fenced fresh commands before and after B reconnected, preserved old result and committed B once');
    return phase;
}
