import assert from 'node:assert/strict';
import test from 'node:test';
import { names } from './package.mjs';
import { preview } from './preview.mjs';
import { Simulation } from './simulation.mjs';

function start(t, scenario = 'normal') {
    const pc = new Simulation();
    t.after(() => pc.close());
    const first = pc.command({ action: 'start', token: pc.token, scenario }, 0);
    return {
        pc, id: first.job.job_id,
        at(now) {
            pc.advance(now);
            return pc.snapshot();
        },
        tap(action, now) {
            return pc.command({ action, token: pc.token, job_id: pc.id }, now);
        },
    };
}

test('pause freezes the partial file, resume uses the same job and exact bytes', t => {
    const { pc, id, tap, at } = start(t);
    const paused = tap('pause', 6750);
    assert.equal(paused.job.received, 60);
    assert.deepEqual(at(126750), paused);
    assert.equal(pc.service.pc.files.get(names[1]).length, 24);
    assert.equal(tap('resume', 127000).job.job_id, id);
    assert.equal(at(127450).job.received, 64);
    assert.equal(at(145000).stage, 'completed');
    assert.deepEqual(pc.service.pc.files, pc.source);
});

test('a transport interruption resumes once, without fetching the first file again', t => {
    const { pc, id, tap, at } = start(t, 'interrupted');
    const stopped = at(30000);
    assert.equal(stopped.stage, 'interrupted');
    assert.equal(stopped.job.received, 40);
    const file = pc.service.pc.files.get(names[0]);
    tap('resume', 31000);
    assert.equal(at(31450).job.received, 44);
    assert.equal(at(60000).job.job_id, id);
    assert.equal(pc.service.pc.files.get(names[0]), file);
    assert.equal(at(60000).starts, 1);
});

for (const stage of ['downloading', 'paused', 'interrupted', 'verifying']) {
    test('cancel during ' + stage + ' leaves no pending start', t => {
        const { id, at, tap } = start(t, stage === 'interrupted' ? stage : 'normal');
        const when = stage === 'verifying' ? 9000 : 5000;
        if (stage === 'paused') tap('pause', 1000);
        assert.equal(at(when).stage, stage);
        const canceled = tap('cancel', when);
        assert.equal(canceled.job.reason, 'canceled');
        assert.equal(canceled.starts, 0);
        assert.deepEqual(at(60000), canceled);
        assert.notEqual(tap('retry', 60000).job.job_id, id);
    });
}

test('an in-flight cancel at the last chunk applies only to its original job', t => {
    const { pc, id, at, tap } = start(t);
    const cancel = { action: 'cancel', token: at(8100).token, job_id: id };
    assert.equal(pc.command(cancel, 8550).job.reason, 'canceled');
    const retry = tap('retry', 8600);
    assert.equal(retry.job.received, 0);
    assert.deepEqual(pc.command(cancel, 8700), retry);
});

test('permission is distinct from start, and a late cancel cannot revoke it', t => {
    const { at, tap } = start(t);
    const permit = tap('cancel', 10750);
    assert.equal(permit.stage, 'permitted');
    assert.equal(permit.starts, 0);
    assert.equal(at(11550).stage, 'installing');
    assert.equal(at(11550).starts, 1);
    assert.equal(at(13950).stage, 'checking');
    assert.equal(at(13950).job.version, null);
    assert.equal(at(15350).job.version, '1.1.0');
    assert.equal(at(120000).starts, 1);
});

for (const [scenario, reason, starts] of [['corrupt', 'file_corrupt', 0], ['failed', 'installer_failed', 1]]) {
    test(scenario + ' allows one explicit fresh retry, ignoring duplicate taps', t => {
        const { pc, at, id } = start(t, scenario);
        const failure = at(20000);
        assert.equal(failure.job.reason, reason);
        assert.equal(failure.starts, starts);
        assert.equal(pc.service.pc.installed, '1.0.0');
        const retry = { action: 'retry', token: failure.token };
        const next = pc.command(retry, 21000);
        assert.notEqual(next.job.job_id, id);
        assert.deepEqual(pc.command(retry, 21001), next);
        assert.equal(at(41000).stage, 'completed');
        assert.equal(pc.service.db.prepare('SELECT count(*) AS n FROM calls').get().n, starts + 1);
        assert.deepEqual(pc.command(retry, 43000), at(43000));
    });
}

test('missing result forbids retry and reset, lookup delivers the original journal entry once', t => {
    const { at, id, pc, tap } = start(t, 'delayed');
    const unknown = at(30000);
    assert.equal(unknown.stage, 'unknown');
    assert.equal(unknown.job.version, null);
    for (const action of ['retry', 'reset', 'start', 'resume', 'cancel']) {
        assert.deepEqual(tap(action, 31000), unknown);
    }
    const result = tap('lookup', 32000);
    assert.equal(result.job.job_id, id);
    assert.equal(result.stage, 'completed');
    assert.equal(result.starts, 1);
    assert.deepEqual(tap('lookup', 33000), result);
    assert.deepEqual(pc.service.pending(), []);
});

test('two local phone views share one PC with a fractional millisecond clock, including after both leave', async t => {
    let now = 0.75;
    const { origin, server } = await preview(() => now);
    t.after(() => server.close());
    assert.equal(server.address().address, '127.0.0.1');
    const read = async () => (await fetch(origin + '/state')).json();
    const token = (await read()).token;
    const submit = () => fetch(origin + '/state', {
        method: 'POST', headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ token, action: 'start', scenario: 'normal' }),
    }).then(res => {
        assert.equal(res.status, 200);
        return res.json();
    });
    const [one, two] = await Promise.all([submit(), submit()]);
    assert.deepEqual(one, two);
    now = 6750;
    assert.equal((await read()).job.received, 60);
    now = 126750;
    const restored = await read();
    assert.equal(restored.job.job_id, one.job.job_id);
    assert.equal(restored.starts, 1);
    assert.equal(restored.stage, 'completed');
    assert.deepEqual(await submit(), restored);
    assert.equal((await fetch(origin + '/state', { method: 'POST' })).status, 403);
    assert.equal((await fetch(origin + '/.env')).status, 404);
});
