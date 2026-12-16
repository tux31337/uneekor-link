import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';

const pc = { id: 'pc', mode: 'launcher', online: true };
const sample = { state: 'connected', observed_at_ms: 1000 };
const snapshot = {
    devices: [
        pc, { ...pc, monitor: null }, { ...pc, monitor: { ...sample, state: 'future_state' } },
        { ...pc, monitor: { ...sample, observed_at_ms: 0 } }, { ...pc, online: false, monitor: sample },
        { ...pc, mode: 'simulator', monitor: sample }, { ...pc, monitor: { ...sample, serial: 'private' } },
    ],
    recent_commands: [],
};
const expected = [null, null, null, null, null, null, sample];

test('HTTP and subscription normalize missing, unsupported, invalid and offline monitor data identically', async t => {
    const original = globalThis.WebSocket;
    const sockets = [];
    globalThis.WebSocket = class {
        constructor() { sockets.push(this); }
        send(text) { this.subscribed = JSON.parse(text); }
        close() { this.onclose(); }
        emit(value) { this.onmessage({ data: JSON.stringify(value) }); }
    };
    t.after(() => { globalThis.WebSocket = original; });
    t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot));
    t.mock.timers.enable({ apis: ['setTimeout'] });

    let access = 'first';
    const client = createLinkClient('http://localhost', () => access);
    assert.deepEqual((await client.devices()).devices.map(d => d.monitor), expected);
    const states = [], events = [];
    const stop = client.subscribe(value => events.push(value), state => states.push(state));
    await setImmediate();
    sockets[0].onopen();
    sockets[0].emit(snapshot);
    assert.deepEqual(events[0].devices.map(d => d.monitor), expected);
    access = 'new-login';
    t.mock.timers.tick(40000);
    assert.equal(states.at(-1), 'disconnected');
    t.mock.timers.tick(500);
    await setImmediate();
    sockets[1].onopen();
    assert.equal(sockets[1].subscribed.access_token, access);
    sockets[1].emit({ devices: [pc], recent_commands: [] });
    sockets[0].emit(snapshot);
    assert.equal(events.length, 2);
    assert.equal(events[1].devices[0].monitor, null);
    stop();
    sockets[1].emit(snapshot);
    t.mock.timers.tick(60000);
    assert.equal(events.length, 2);
    assert.equal(sockets.length, 2);
});
