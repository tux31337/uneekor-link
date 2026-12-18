import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinkClient, createPilotClient } from '../../packages/mobile-client/src/index.ts';

const session = {
    origin: 'https://link.example.invalid', role: 'app',
    pilot_client_id: 'a'.repeat(32), pilot_token: 'b'.repeat(64),
};

test('the pilot adapter only accepts a dedicated mobile test session and HTTPS origin', () => {
    for (const invalid of [
        { role: 'pc' }, { pilot_client_id: 'broken' }, { pilot_token: '' },
        { origin: 'http://localhost' }, { origin: session.origin + '/pilot' },
        { origin: session.origin + '?query' }, { origin: 'https://name@link.example.invalid' },
    ]) assert.throws(() => createPilotClient({ ...session, ...invalid }));
    assert.throws(() => createLinkClient(session.origin + '/pilot', () => 'token'));
});

test('pilot REST and WSS share the prefix and session, normal clients keep the root', async t => {
    let request, socket;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        request = { url, ...options };
        return Response.json({ devices: [], recent_commands: [] });
    });
    const original = globalThis.WebSocket;
    t.after(() => { globalThis.WebSocket = original; });
    globalThis.WebSocket = class {
        constructor(url) { this.url = url; socket = this; }
        send(frame) { this.frame = JSON.parse(frame); }
        close() {}
    };
    for (const [client, prefix, token] of [
        [createPilotClient(session), '/pilot', session.pilot_token],
        [createLinkClient(session.origin, () => 'normal'), '', 'normal'],
    ]) {
        await client.devices();
        assert.equal(request.url, session.origin + prefix + '/v1/devices');
        assert.equal(request.redirect, 'error');
        assert.equal(request.headers.Authorization, 'Bearer ' + token);
        assert.equal(request.headers['Client-Id'], prefix ? session.pilot_client_id : undefined);
        assert.equal(request.headers['Link-Protocol'], prefix ? undefined : '6');
        const stop = client.subscribe(() => {});
        try {
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(socket.url, 'wss://link.example.invalid' + prefix + '/v1/app/events' + (prefix ? '' : '?version=6'));
            socket.onopen();
            assert.equal(socket.frame.type, 'subscribe');
            assert.equal(socket.frame.access_token, token);
            assert.equal(socket.frame.client_id, request.headers['Client-Id']);
        } finally { stop(); }
    }
});
