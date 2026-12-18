import assert from 'node:assert/strict';
import test from 'node:test';
import { applicantHint } from '../check-account.mjs';
import { accountUrl } from '../launcher-api.mjs';
import { authorize } from './login.mjs';
import { withAccountSession } from '../account-qr/session.mjs';
import { checkIsolated, checkPublic } from './verify.mjs';
import { scanRegistration } from './windows.mjs';

const empty = () => ({ devices: [], access: [], recent_commands: [] });

test('only a covered or unreadable registration image retries on the same Debug PID', async () => {
    const calls = [];
    const qr = await scanRegistration(123, async (path, args) => {
        calls.push({ path, args });
        if (calls.length === 1) throw { stderr: 'registration QR (covered).' };
        if (calls.length === 2) throw { stderr: 'registration QR (decode).' };
        return 'test-qr';
    });
    assert.equal(qr, 'test-qr');
    assert.match(calls[0].path, /ReadRegistration\.ps1$/);
    assert.deepEqual(calls[0].args, ['-Shared', '-ExpectedId', '123']);
    assert.deepEqual(calls, Array(3).fill(calls[0]));
});

test('QR scan fails closed on a wrong target or invalid format without exposing raw output', async t => {
    await assert.rejects(scanRegistration(0, assert.fail), /isolated Debug process/);
    for (const stage of ['launcher', 'settings', 'format', 'private']) {
        const read = t.mock.fn(async () => {
            throw { stderr: 'private registration QR (' + stage + ').', stdout: 'private' };
        });
        await assert.rejects(scanRegistration(123, read), {
            message: 'Windows verification failed at QR scan ' + (stage === 'private' ? 'process' : stage),
        });
        assert.equal(read.mock.callCount(), 1);
    }
});

test('direct sign-in keeps login fields on the company origin and revokes only the SDK session', async t => {
    const settings = { endpoint: accountUrl, key: 'test-key' };
    const id = 'isolated-sdk';
    const token = 'header.' + Buffer.from(JSON.stringify({ aud: id })).toString('base64url') + '.sig';
    const data = { client_id: id, account_uid: 'private-user', access_token: token, refresh_token: 'private-refresh' };
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url.origin, new URL(accountUrl).origin);
        assert.equal(options.redirect, 'error');
        assert.equal(options.headers['Client-Id'], id);
        calls.push(url.pathname);
        if (url.pathname.endsWith('/authorize')) {
            assert.equal(options.body.get('email'), 'a@example.org');
            assert.equal(options.body.get('password'), 'private-value');
            assert.equal(options.body.get('client_id'), id);
        } else {
            assert.equal(options.body, '{}');
            assert.equal(options.headers['Access-Token'], token);
        }
        if (calls.length === 4) return Response.json({ data: { errors: { key: 'error-expired-access-token' } } }, { status: 401 });
        return Response.json({ result: 'ok', data });
    });
    const session = await authorize(settings, id, async () => ({ email: 'a@example.org', password: 'private-value' }));
    const output = [];
    await withAccountSession(settings, id, session, async credentials => {
        assert.deepEqual(credentials, { client_id: id, access_token: token });
    }, line => output.push(line));
    assert.deepEqual(calls, ['authorize', 'info', 'logout', 'info'].map(action => '/v2/accounts/' + action));
    assert.doesNotMatch(output.join(' '), /private|example.org|header\./);
    await assert.rejects(authorize({ ...settings, endpoint: 'https://example.org/' }, id, assert.fail), /endpoint/);
});

test('the desktop check only compares the same masked applicant shown by the PC', () => {
    const user = { account_uid: 'user', login_id: 'alice@example.org', email: 'other@example.org' };
    assert.equal(applicantHint(user), 'al****@example.org');
    assert.equal(applicantHint({ ...user, login_id: 'x@example.org' }), '****@example.org');
    assert.equal(applicantHint({ ...user, login_id: null }), 'ot****@example.org');
    assert.match(applicantHint({ ...user, login_id: 'private' }), /^Link · [a-f0-9]{6}$/);
});

test('a rejected login never retries or prints account details returned with the rejection', async t => {
    const settings = { endpoint: accountUrl, key: 'test-key' };
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
        message: 'private-identity', data: { errors: { key: 'private-details' } },
    }, { status: 422 }));
    await assert.rejects(authorize(settings, 'pc', async () => ({
        email: 'private@example.org', password: 'private-input',
    })), { message: '회사 로그인 거절 HTTP 422' });
    assert.equal(request.mock.callCount(), 1);
});

test('the public SDK check performs only a GET and fresh WSS subscriptions', async t => {
    const logins = [];
    const sockets = [];
    const origin = 'https://seoul.example';
    const login = async () => {
        const session = { access_token: 'session-' + logins.length, client_id: 'phone' };
        logins.push(session);
        return session;
    };
    const requests = t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, origin + '/shared/v1/devices');
        assert.equal(options.method, 'GET');
        assert.equal(options.headers.Authorization, 'Bearer session-0');
        assert.equal(options.headers['Client-Id'], 'phone');
        assert.equal(options.headers['Link-Protocol'], '6');
        assert.equal(options.headers['Link-Controller-Token'], undefined);
        return Response.json(empty());
    });
    const WebSocket = globalThis.WebSocket;
    t.after(() => { globalThis.WebSocket = WebSocket; });
    globalThis.WebSocket = class {
        constructor(url) {
            assert.equal(url, 'wss://seoul.example/shared/v1/app/events?version=6');
            sockets.push(this);
            queueMicrotask(() => this.onopen());
        }
        send(frame) {
            assert.deepEqual(JSON.parse(frame), { type: 'subscribe', ...logins.at(-1) });
            this.onmessage({ data: JSON.stringify(empty()) });
        }
        close() { this.closed = true; }
    };
    await checkPublic(origin, login);
    assert.equal(requests.mock.callCount(), 1);
    assert.equal(logins.length, 3);
    assert.equal(sockets.length, 2);
    assert.ok(sockets.every(s => s.closed));
});

test('the public host is never eligible for a desktop controller', async () => {
    for (const origin of ['https://seoul.example', 'https://seoul.example/shared', 'https://127.0.0.1:9443/shared',
        'http://127.0.0.1:9443', 'https://127.0.0.1:9443@other.example']) {
        await assert.rejects(checkIsolated({ origin, client: assert.fail }, assert.fail, {}), /private tunnel/);
    }
});

test('wrong PC identity or an existing registration aborts before request and restores the profile', async () => {
    for (const preview of [
        { intent: 'claim', name: 'another PC', device_id: null },
        { intent: 'request', name: 'ours', device_id: 'existing' },
    ]) {
        let restored = false;
        let stopped = false;
        const app = {
            devices: async () => empty(),
            subscribe: receive => { receive(empty()); return () => { stopped = true; }; },
            previewAccess: async () => ({ ...preview, controller_token: 'not-used' }),
            requestAccess: () => { throw Error('Unexpected request'); },
        };
        const windows = {
            start: async () => {},
            issue: async () => ({ qr: 'private', name: 'ours' }),
            restore: async () => { restored = true; },
        };
        await assert.rejects(checkIsolated({ origin: 'https://127.0.0.1:1234', client: () => app },
            assert.fail, windows), { code: 'ERR_ASSERTION' });
        assert.ok(stopped && restored);
    }
});
