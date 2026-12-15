import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import { phoneTest } from './server.mjs';

const deviceId = randomUUID();
const origin = 'https://phone.test:8443';
const phoneIp = '100.64.1.1';
const launcher = { id: deviceId, mode: 'launcher', online: true, name: 'hidden' };

async function start(t, usb = true, renderQr, checkOnly = false) {
    const calls = [];
    let time = 0;
    const snapshot = { devices: [launcher, { id: randomUUID(), online: true }], recent_commands: [] };
    const client = {
        devices() {
            calls.push('list');
            return snapshot;
        },
        openLauncher(id, key) {
            calls.push([id, key]);
            return { device_id: id, id: randomUUID(), state: 'accepted', updated_at_ms: 1, agent_token: 'hidden' };
        },
    };
    const options = checkOnly ? { checkOnly, origin, phoneIp } : { deviceId, origin, phoneIp, usb };
    const { pc, phone } = await phoneTest(checkOnly ? undefined : client, options, () => time, renderQr);
    for (const server of [pc, phone]) {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => { server.close(); server.closeAllConnections(); });
    }
    const pcHost = '127.0.0.1:' + pc.address().port;
    const phoneHeaders = usb ? { host: 'localhost:8791', origin: 'http://localhost:8791' } : {
        host: new URL(origin).host, origin, 'x-forwarded-proto': 'https', 'x-forwarded-for': phoneIp,
    };
    const post = (server, headers) => async (path, data = {}, extra = {}) => {
        const req = request({ host: '127.0.0.1', port: server.address().port, path, method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers, ...extra } });
        req.end(JSON.stringify(data));
        const [res] = await once(req, 'response');
        let raw = '';
        for await (const chunk of res) raw += chunk;
        return { status: res.statusCode, data: JSON.parse(raw), cookie: res.headers['set-cookie']?.[0] };
    };
    const admin = post(pc, { host: pcHost, origin: 'http://' + pcHost });
    const mobile = post(phone, phoneHeaders);
    async function connect() {
        assert.equal((await admin('/issue')).status, 200);
        const exchange = await mobile('/exchange', { invite: 'usb' });
        assert.equal(exchange.status, 200);
        assert.match(exchange.cookie, /^__Host-link-phone=.*; Path=\/; Secure; HttpOnly; SameSite=Strict;/);
        const headers = { cookie: exchange.cookie.split(';')[0] };
        assert.deepEqual((await mobile('/status', {}, headers)).data, { code: exchange.data.code });
        assert.equal((await admin('/approve', { code: '000000' })).status, 403);
        assert.equal((await admin('/approve', { code: exchange.data.code })).status, 200);
        return (path, body) => mobile(path, body, headers);
    }
    async function navigate(path) {
        const req = request({ host: '127.0.0.1', port: phone.address().port, path, headers: {
            host: phoneHeaders.host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
        } });
        req.end();
        const [res] = await once(req, 'response');
        res.resume();
        return res.statusCode;
    }
    return { admin, mobile, navigate, connect, calls, client, snapshot, advance: ms => { time += ms; } };
}

test('only top-level navigation can arrive from another site', async t => {
    const { mobile, admin, navigate, calls } = await start(t);
    assert.equal(await navigate('/'), 200);
    assert.equal(await navigate('/page.js'), 403);
    assert.equal(await navigate('/?invite=usb'), 403);
    for (const headers of [{ origin: 'null' }, { host: 'example.test' }, { 'sec-fetch-site': 'cross-site' },
        { 'x-forwarded-for': phoneIp }, { 'x-forwarded-proto': 'https' }]) {
        assert.equal((await mobile('/exchange', { invite: 'usb' }, headers)).status, 403);
    }
    assert.equal((await admin('/issue', {}, { origin })).status, 403);
    assert.equal((await mobile('/status', {}, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await mobile('/status', { key: 'a'.repeat(600) })).status, 413);
    assert.deepEqual(calls, ['list']);
});

test('pending, wrong browser, replay, expiry and revocation never reach Link', async t => {
    const { mobile, admin, advance, calls, connect } = await start(t);
    await admin('/issue');
    const exchange = await mobile('/exchange', { invite: 'usb' });
    const pending = { cookie: exchange.cookie.split(';')[0] };
    assert.equal((await mobile('/exchange', { invite: 'usb' })).status, 403);
    assert.equal((await mobile('/open', { key: randomUUID() }, pending)).status, 400);
    advance(120000);
    assert.equal((await admin('/approve', { code: exchange.data.code })).status, 403);
    const first = await connect();
    assert.equal((await mobile('/status')).status, 403);
    assert.equal((await mobile('/status', {}, pending)).status, 403);
    assert.equal((await admin('/issue')).status, 409);
    advance(900000);
    assert.equal((await first('/status')).status, 403);
    const second = await connect();
    await admin('/revoke');
    assert.equal((await second('/open', { key: randomUUID() })).status, 403);
    assert.deepEqual(calls, ['list']);
});

test('target is fixed and only the session result is returned, even across a retry', async t => {
    const { connect, calls, client, snapshot, admin } = await start(t);
    const phone = await connect();
    const state = (await phone('/status')).data;
    const key = state.key;
    assert.deepEqual(state, { online: true, key });
    assert.equal((await phone('/open', { key, device_id: deviceId })).status, 400);
    assert.equal((await phone('/approve', { code: '123456' })).status, 400);
    assert.equal((await phone('/open', { key: randomUUID() })).status, 400);
    await admin('/pause');
    assert.equal((await phone('/open', { key })).status, 503);
    assert.equal((await phone('/status')).data.paused, true);
    await admin('/resume');
    assert.deepEqual(calls, ['list', 'list']);
    const open = client.openLauncher;
    client.openLauncher = (...args) => { open(...args); throw new Error('hidden'); };
    assert.equal((await phone('/open', { key })).status, 502);
    assert.equal((await phone('/status')).data.retry, true);
    client.openLauncher = open;
    const { command } = (await phone('/open', { key })).data;
    assert.deepEqual(command, { id: command.id, state: 'accepted', updated_at_ms: 1 });
    assert.deepEqual(calls.filter(Array.isArray), [[deviceId, key], [deviceId, key]]);
    assert.equal((await phone('/open', { key })).status, 400);
    snapshot.recent_commands = [
        { id: randomUUID(), device_id: deviceId, state: 'hidden' },
        { ...command, state: 'failed', device_id: deviceId, outcome: 'session_locked', updated_at_ms: 2, secret: 'hidden' },
    ];
    assert.deepEqual((await phone('/status')).data.command,
        { id: command.id, state: 'failed', outcome: 'session_locked', updated_at_ms: 2 });
});

test('private HTTPS requires one proxy address, a short-lived QR and the exact origin', async t => {
    const { mobile, admin, calls, advance } = await start(t, false);
    const { data } = await admin('/issue');
    assert.match(data.qr, /^data:image\/svg\+xml;base64,/);
    for (const headers of [{ 'x-forwarded-proto': 'http' }, { 'x-forwarded-for': phoneIp + ', 10.0.0.1' },
        { 'x-forwarded-for': '100.64.1.2' }, { origin: 'https://other.test' }]) {
        assert.equal((await mobile('/exchange', { invite: 'usb' }, headers)).status, 403);
    }
    assert.equal((await mobile('/exchange', { invite: 'usb' })).status, 403);
    advance(120000);
    assert.equal((await admin('/status')).data.qr, undefined);
    assert.deepEqual(calls, ['list']);
});

test('simulators and public phone addresses cannot start a trial', async () => {
    const client = { devices: () => ({ devices: [{ ...launcher, mode: 'simulator' }] }) };
    await assert.rejects(phoneTest(client, { deviceId, usb: true }), /launcher/);
    await assert.rejects(phoneTest(client, { deviceId, origin, phoneIp: '8.8.8.8' }), /IPv4/);
});

test('only a fresh QR fragment can start a private session, once', async t => {
    let link;
    const { admin, mobile, advance } = await start(t, false, url => { link = new URL(url); });
    await admin('/issue');
    assert.equal(link.origin, origin);
    assert.equal(link.search, '');
    const expired = link.hash.slice(1);
    advance(120000);
    await admin('/issue');
    assert.equal((await mobile('/exchange', { invite: expired })).status, 403);
    const invite = link.hash.slice(1);
    const session = await mobile('/exchange', { invite });
    assert.equal(session.status, 200);
    assert.equal((await mobile('/exchange', { invite })).status, 403);
    await admin('/approve', session.data);
    const headers = { cookie: session.cookie.split(';')[0] };
    assert.equal((await mobile('/status', {}, headers)).data.online, true);
    assert.equal((await mobile('/status', {}, { ...headers, 'x-forwarded-for': '100.64.1.2' })).status, 403);
});

test('a delayed result outside the snapshot cannot leak after revocation', async t => {
    const { admin, connect, client } = await start(t);
    const phone = await connect();
    const { key } = (await phone('/status')).data;
    const { command } = (await phone('/open', { key })).data;
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    client.command = id => { started.resolve(id); return response.promise; };
    const pending = phone('/status');
    assert.equal(await started.promise, command.id);
    await admin('/revoke');
    response.resolve({ ...command, device_id: deviceId, updated_at_ms: 2 });
    assert.equal((await pending).status, 403);
});

test('private network check proves browser access without any account or command capability', async t => {
    let invite;
    const { admin, mobile } = await start(t, false, url => { invite = new URL(url).hash.slice(1); }, true);
    const issue = await admin('/issue');
    assert.equal(issue.data.checkOnly, true);
    assert.equal(issue.data.deviceId, undefined);
    assert.equal((await mobile('/exchange', { invite }, { 'x-forwarded-for': '100.64.1.2' })).status, 403);
    const exchange = await mobile('/exchange', { invite });
    const headers = { cookie: exchange.cookie.split(';')[0] };
    assert.deepEqual((await mobile('/status', {}, headers)).data, exchange.data);
    assert.equal((await admin('/approve', exchange.data)).status, 200);
    assert.deepEqual((await mobile('/status', {}, headers)).data, { checked: true });
    assert.equal((await mobile('/open', { key: randomUUID() }, headers)).status, 403);
    assert.equal((await admin('/resume')).status, 409);
    await admin('/revoke');
    assert.equal((await mobile('/status', {}, headers)).status, 403);
});

test('network check cannot be combined with a client, target or USB', async () => {
    const options = { checkOnly: true, origin, phoneIp };
    await assert.rejects(phoneTest({}, options), /접속 확인/);
    await assert.rejects(phoneTest(undefined, { ...options, deviceId }), /접속 확인/);
    await assert.rejects(phoneTest(undefined, { ...options, usb: true }), /접속 확인/);
});
