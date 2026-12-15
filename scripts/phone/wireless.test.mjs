import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { browserAddress, controller } from './wireless.mjs';

test('first QR returns only the number for the peer seen by the server', async () => {
    let response;
    const result = await browserAddress('python', ['-IBu', '-', '--test-browser'], (port, nonce) => {
        response = fetch('http://127.0.0.1:' + port + '/' + nonce).then(res => res.text());
    });
    const page = await response;
    assert.equal(result.peer, '127.0.0.1');
    assert.match(page, new RegExp('<h1>' + result.code + '</h1>'));
    assert.doesNotMatch(page, /127\.0\.0\.1|href=|script|\/open/);
});

async function setup(t, run) {
    const device = randomUUID();
    const first = Promise.withResolvers();
    const host = '9.9.9.9';
    const source = '1.1.1.1';
    const peer = '8.8.8.8';
    const trial = controller({ host, source, device, observe: ready => {
        ready(80, 'a'.repeat(64));
        return first.promise;
    }, run });
    trial.pc.listen(0, '127.0.0.1');
    await once(trial.pc, 'listening');
    t.after(() => { trial.cancel(); trial.pc.close(); });
    const origin = 'http://127.0.0.1:' + trial.pc.address().port;
    const post = (path, body = {}, headers = {}) => fetch(origin + '/' + path, {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
    });
    async function wait(phase) {
        for (let n = 0; n < 80; n++) {
            const data = await (await post('status')).json();
            if (data.phase === phase) return data;
            await delay(25);
        }
        assert.fail(phase);
    }
    assert.equal((await post('start', {}, { origin: 'https://untrusted.example' })).status, 403);
    await post('start');
    assert.match((await wait('address')).qr, /^data:image/);
    first.resolve({ peer, code: '123456' });
    const pending = await wait('verify');
    assert.equal(pending.code, undefined);
    assert.equal(pending.peer, undefined);
    return { post, wait, done: trial.done, device };
}

test('an incorrect first code never reaches the lease or deployment', async t => {
    let writes = 0;
    const { post, done } = await setup(t, () => writes++);
    await post('verify', { code: '999999' });
    await done;
    assert.equal(writes, 0);
});

test('second QR is separate, approval is bound to the new code, stop closes the session', async t => {
    let phase = 'invite';
    let closed = false;
    const { post, wait, done, device } = await setup(t, async (peer, verify, interact) => {
        assert.equal(peer, '8.8.8.8');
        verify(new Set(['1.1.1.1/32']));
        await interact({ async request(data) {
            if (data.device) {
                assert.equal(data.device, device);
                assert.equal(data.peer, peer);
                assert.ok(data.lifetime <= 480);
                return { invite: 'b'.repeat(43) };
            }
            if (data.approve === '654321') phase = 'live';
            return { approved: phase === 'live', code: phase === 'approval' ? '654321' : null };
        } }, Date.now() + 600000);
        closed = true;
    });
    await post('verify', { code: '123456' });
    assert.match((await wait('invite')).qr, /^data:image/);
    phase = 'approval';
    const pending = await wait('approval');
    assert.equal(pending.qr, undefined);
    assert.equal((await post('approve', { code: '123456' })).status, 409);
    await post('approve', { code: pending.code });
    await wait('live');
    await post('stop');
    await done;
    assert.ok(closed);
});
