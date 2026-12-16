import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { qrSettings, waitForLogin } from './index.mjs';
import { checkQrSession, withQrSession } from './session.mjs';

const base = 'https://api-v2.golfsvc.com/v2';
const local = { LINK_ACCOUNT_URL: base + '/accounts/info', LINK_TEST_APP_ACCESS_TOKEN: 'unused' };
const web = {
    NEXT_PUBLIC_REST_API_ENDPOINT: base,
    NEXT_PUBLIC_QRLOGIN_WEBSOCKET_SERVER: 'wss://ws.golfsvc.com',
    NEXT_PUBLIC_API_KEY: 'private-key',
};
const settings = qrSettings({ local, web });
const clientId = 'private-client';
function session(version, aud = clientId) {
    const claims = Buffer.from(JSON.stringify({ aud, version })).toString('base64url');
    return {
        client_id: clientId, account_uid: 'private-user', access_token: 'header.' + claims + '.signature',
        refresh_token: 'private-refresh',
    };
}
const first = session(1);
const next = session(2);
const accepted = data => Response.json({ result: 'ok', data });
const denied = key => Response.json({ data: { errors: { key } } }, { status: 401 });

test('QR mode pins both services and ignores existing session settings', () => {
    assert.deepEqual(Object.keys(settings).sort(), ['endpoint', 'key', 'socketUrl']);
    for (const name of ['NEXT_PUBLIC_REST_API_ENDPOINT', 'NEXT_PUBLIC_QRLOGIN_WEBSOCKET_SERVER']) {
        assert.throws(() => qrSettings({ local, web: { ...web, [name]: web[name] + '.invalid' } }), /주소/);
    }
});

function fakeSocket() {
    const socket = new EventEmitter();
    socket.connect = () => socket.emit('connect');
    socket.disconnect = () => { socket.closed = true; socket.emit('disconnect'); };
    return socket;
}

test('login requests one PNG, displays it only on a private loopback path and closes on receipt', async t => {
    const socket = fakeSocket();
    const browser = globalThis.fetch;
    const image = Buffer.from('89504e470d0a1a0a', 'hex');
    const request = t.mock.method(globalThis, 'fetch', async () =>
        new Response(image, { headers: { 'Content-Type': 'image/png' } }));
    const page = Promise.withResolvers();
    const connect = t.mock.fn(() => socket);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const result = waitForLogin(settings, clientId, controller.signal, page.resolve, connect);
    const line = await Promise.race([page.promise, result]);
    const url = line.split(' ').at(-1);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]+$/);
    assert.doesNotMatch(line, /private/);
    const [server, options] = connect.mock.calls[0].arguments;
    assert.equal(server, settings.socketUrl);
    assert.equal(options.path, '/qrlogin');
    assert.equal(options.reconnection, false);
    assert.deepEqual(options.auth, { 'api-key': settings.key, 'client-id': clientId });
    assert.equal(request.mock.callCount(), 1);
    const [source, init] = request.mock.calls[0].arguments;
    assert.equal(source.href, base + '/qrcodelogin/qrcode/' + clientId + '?multi=false');
    assert.equal(init.redirect, 'error');
    assert.equal((await browser(new URL('/', url))).status, 404);
    const response = await browser(url);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    assert.ok(html.includes(image.toString('base64')));
    assert.doesNotMatch(html, /private/);
    socket.emit('login', first);
    assert.deepEqual(await result, first);
    assert.ok(socket.closed);
    await assert.rejects(browser(url));
});

test('abort, disconnect and invalid QR close the socket without leaking server errors', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('private-error', { status: 403 }));
    for (const reason of ['abort', 'disconnect', 'image']) {
        const controller = new AbortController();
        const socket = fakeSocket();
        if (reason === 'abort') socket.connect = () => controller.abort();
        if (reason === 'disconnect') socket.connect = () => socket.emit('error', 'private-error');
        await assert.rejects(waitForLogin(settings, clientId, controller.signal, assert.fail, () => socket),
            error => error.message.includes('QR') && !error.message.includes('private'));
        assert.ok(socket.closed);
    }
});

test('never sends logout for a different audience or malformed login', async t => {
    const request = t.mock.method(globalThis, 'fetch', assert.fail);
    for (const payload of ['{', null, session(1, 'phone'), { ...first, client_id: 'phone' }]) {
        await assert.rejects(checkQrSession(settings, clientId, payload), /로그아웃을 보내지/);
    }
    assert.equal(request.mock.callCount(), 0);
});

function mockApi(t, { renewal = next, afterLogout, mismatch = 'error-invalid-access-token', loseLogout = false } = {}) {
    let loggedOut = false;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, { headers, body, redirect }) => {
        const action = url.pathname.split('/').at(-1);
        const token = headers['Access-Token'];
        requests.push({ action, token, headers, body: JSON.parse(body), redirect, href: url.href });
        if (headers['Client-Id'] !== clientId) return denied(mismatch);
        if (action === 'token') return accepted(renewal);
        if (action === 'logout') {
            loggedOut = true;
            if (loseLogout) throw new Error('private network detail');
            return accepted([]);
        }
        if (loggedOut) return afterLogout?.(token) ?? denied('error-expired-access-token');
        return accepted(token === first.access_token ? first : renewal);
    });
    return requests;
}

test('local registration receives only a verified login and signs it out after the last request', async t => {
    const requests = mockApi(t);
    const result = await withQrSession(settings, clientId, first, async credentials => {
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(credentials, { client_id: clientId, access_token: first.access_token });
        assert.deepEqual(requests.map(r => r.action), ['info']);
        return true;
    }, () => {});
    assert.equal(result, true);
    assert.deepEqual(requests.map(r => r.action), ['info', 'logout', 'info']);
});

test('a failed local registration still revokes its own login', async t => {
    const requests = mockApi(t);
    await assert.rejects(withQrSession(settings, clientId, first, async () => {
        throw new Error('registration stopped');
    }, () => {}), /registration stopped/);
    assert.deepEqual(requests.map(r => r.action), ['info', 'logout', 'info']);
});

test('refresh is isolated to the QR client and both access tokens are checked after logout', async t => {
    const requests = mockApi(t);
    const log = [];
    await checkQrSession(settings, clientId, JSON.stringify(first), line => log.push(line));
    assert.doesNotMatch(log.join(' '), /private|signature/);
    assert.deepEqual(requests.map(r => r.action), ['info', 'info', 'token', 'info', 'logout', 'info', 'info']);
    assert.deepEqual(requests.map(r => r.token), [
        first.access_token, first.access_token, undefined, next.access_token, first.access_token, first.access_token, next.access_token,
    ]);
    for (const [index, request] of requests.entries()) {
        assert.equal(request.href, base + '/accounts/' + request.action);
        assert.equal(request.redirect, 'error');
        assert.equal(request.headers['Api-Key'], settings.key);
        assert.equal(request.headers['Client-Id'] === clientId, index !== 1);
        assert.deepEqual(request.body, index === 2 ? { account_uid: first.account_uid, refresh_token: first.refresh_token } : {});
    }
});

test('a wrong rejection reason still triggers cleanup', async t => {
    const requests = mockApi(t, { mismatch: 'error-invalid-expired-access-token' });
    await assert.rejects(checkQrSession(settings, clientId, first, () => {}), /client-id/);
    assert.deepEqual(requests.map(r => r.action), ['info', 'info', 'logout', 'info']);
});

test('refresh returning another account fails and cleanup uses only the original login', async t => {
    const requests = mockApi(t, { renewal: { ...next, account_uid: 'other' } });
    await assert.rejects(checkQrSession(settings, clientId, first, () => {}), /계정이 다릅니다/);
    assert.equal(requests.find(r => r.action === 'logout').token, first.access_token);
});

test('cannot pass if a renewed token only expired naturally', async t => {
    mockApi(t, { afterLogout: token => token === next.access_token ? denied('error-invalid-expired-access-token') : null });
    await assert.rejects(checkQrSession(settings, clientId, first, () => {}), /종료를 확인하지/);
});

test('a lost logout reply fails but still checks both tokens without retrying logout', async t => {
    const requests = mockApi(t, { loseLogout: true });
    await assert.rejects(checkQrSession(settings, clientId, first, () => {}), /로그아웃 연결에 실패/);
    assert.deepEqual(requests.slice(4).map(r => r.action), ['logout', 'info', 'info']);
});

test('a successful logout reply cannot hide a still valid original token', async t => {
    mockApi(t, { afterLogout: token => token === first.access_token ? accepted(first) : null });
    await assert.rejects(checkQrSession(settings, clientId, first, () => {}), /종료를 확인하지/);
});
