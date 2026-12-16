import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { get } from 'node:http';
import test from 'node:test';
import { LinkHttpError } from '../../packages/mobile-client/src/index.ts';
import { consoleServer } from './server.mjs';

async function start(t, client) {
    const server = consoleServer(client);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const post = (path, data, headers) => fetch(origin + path, {
        method: 'POST', headers: { origin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data),
    });
    return { origin, post };
}

test('only same-origin JSON can submit a valid name/code or device/key', async t => {
    let calls = 0;
    const { origin, post } = await start(t, {
        approvePairing(name, code) {
            calls++;
            assert.equal(name, '연습실 PC');
            assert.equal(code, '123456ABCDEF');
            return { approved: true, secret: 'hidden' };
        },
    });
    const data = { name: '연습실 PC', code: '123456ABCDEF' };
    const [wrongHost] = await once(get(origin, { headers: { host: 'example.org' } }), 'response');
    assert.equal(wrongHost.statusCode, 403);
    wrongHost.resume();
    assert.equal((await fetch(origin + '/account.mjs')).status, 404);
    assert.equal((await fetch(origin + '/events', { headers: { origin: 'https://example.org' } })).status, 403);
    assert.equal((await post('/approve', data, { origin: 'null' })).status, 403);
    assert.equal((await post('/approve', data, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await post('/approve', { ...data, code: 'bad' })).status, 400);
    assert.equal((await post('/approve', { ...data, name: 'x'.repeat(2100) })).status, 413);
    assert.equal((await post('/open', { device_id: randomUUID() })).status, 400);
    assert.equal(calls, 0);
    const response = await post('/approve', data);
    assert.deepEqual(await response.json(), { approved: true });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(calls, 1);
});

test('retries forward the original key and only safe errors and command fields reach the browser', async t => {
    const data = { device_id: randomUUID(), request_key: randomUUID() };
    const calls = [];
    const id = randomUUID();
    const { post } = await start(t, {
        openLauncher(device, key) {
            calls.push([device, key]);
            if (calls.length === 1) throw new Error('hidden');
            if (calls.length === 2) throw new LinkHttpError(429, 'hidden', 7);
            return { id, device_id: device, state: 'running', secret: 'hidden' };
        },
    });
    const lost = await post('/open', data);
    assert.equal(lost.status, 502);
    assert.deepEqual(await lost.json(), {});
    const limited = await post('/open', data);
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: 'request_failed', retryAfterSeconds: 7 });
    assert.deepEqual(await (await post('/open', data)).json(), { id, device_id: data.device_id, state: 'running' });
    assert.deepEqual(calls, Array(3).fill([data.device_id, data.request_key]));
});

test('controls only forward fixed actions with no arguments and the same request key', async t => {
    const calls = [];
    const { post } = await start(t, {
        sendCommand(device, action, key) {
            calls.push([device, action, key]);
            if (calls.length === 1) throw new LinkHttpError(409, 'command_in_progress');
            return { device_id: device, action, state: 'accepted', hidden: 'secret' };
        },
    });
    const data = { device_id: randomUUID(), request_key: randomUUID(), action: 'gameday.start' };
    for (const bad of [{ ...data, action: 'launcher.close' }, { ...data, args: { path: 'test' } }])
        assert.equal((await post('/control', bad)).status, 400);
    assert.equal((await post('/open', data)).status, 400);
    const busy = await post('/control', data);
    assert.equal(busy.status, 409);
    assert.equal((await busy.json()).error, 'command_in_progress');
    assert.deepEqual(await (await post('/control', data)).json(),
        { device_id: data.device_id, action: data.action, state: 'accepted' });
    assert.deepEqual(calls, Array(2).fill([data.device_id, data.action, data.request_key]));
});

test('tabs share one subscription, see disconnects and release it when the last tab closes', { timeout: 5000 }, async t => {
    let publish, state, finish;
    let subscriptions = 0;
    const closed = new Promise(resolve => { finish = resolve; });
    const { origin } = await start(t, {
        subscribe(snapshot, onState) {
            subscriptions++;
            publish = snapshot;
            state = onState;
            state('connecting');
            return finish;
        },
    });
    async function stream() {
        const res = await fetch(origin + '/events');
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        return {
            async read() { return JSON.parse((await reader.read()).value.slice(6)); },
            cancel: () => reader.cancel(),
        };
    }
    const a = await stream();
    assert.deepEqual(await a.read(), { state: 'connecting' });
    publish({ devices: [{ id: 'pc', online: true, agent_token: 'hidden',
        monitor: { state: 'connected', observed_at_ms: 123, serial: 'hidden', ip: 'hidden' } },
        { id: 'old', online: true }, { id: 'off', online: false, monitor: { state: 'connected', observed_at_ms: 123 } }],
        recent_commands: [{ id: 'id', observed_at_ms: null, access_token: 'hidden' }] });
    const live = await a.read();
    assert.deepEqual(live, { state: 'live', devices: [{ id: 'pc', online: true,
        monitor: { state: 'connected', observed_at_ms: 123 } },
        { id: 'old', online: true, monitor: null }, { id: 'off', online: false, monitor: null }],
        recent_commands: [{ id: 'id', observed_at_ms: null }] });
    const b = await stream();
    assert.deepEqual(await b.read(), live);
    assert.equal(subscriptions, 1);
    await a.cancel();
    state('disconnected');
    assert.deepEqual(await b.read(), { state: 'disconnected' });
    await b.cancel();
    await closed;
});
