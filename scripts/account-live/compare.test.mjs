import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { stripTypeScriptTypes } from 'node:module';
import { compare } from './compare.mjs';
import { patch } from './index.mjs';

const digest = async value => createHash('sha256').update(value).digest('hex');
const origin = 'http://localhost:3004';

async function start(t, logout) {
    const logs = [];
    const run = await compare({ log: line => logs.push(line), timeoutMs: 5000, logout });
    t.after(run.close);
    return { ...run, logs };
}

// Execute the exact report module shipped in each generated patch.
async function sender(run, role) {
    const changes = await patch(role, run);
    assert.doesNotMatch(changes, /access_token|refresh_token|__URL__|__SALT__|__EXPIRES__/);
    const source = changes.split('diff --git ')[1].split('@@\n')[1].replace(/^\+/gm, '');
    const code = stripTypeScriptTypes(source);
    const { report } = await import('data:text/javascript,' + encodeURIComponent(code));
    return (account, client, current = true, profile = { account_uid: account, client_id: client }) =>
        report(profile, account, client, digest, () => current);
}

for (const [account, client, expected] of [
    ['private-account', 'pc-id', 'match'],
    ['other-account', 'pc-id', 'mismatch'],
    ['private-account', 'phone-id', 'same-client'],
]) {
    test('loopback comparison: ' + expected, async t => {
        const run = await start(t);
        const app = await sender(run, 'app');
        const launcher = await sender(run, 'launcher');
        const send = globalThis.fetch;
        t.mock.method(globalThis, 'fetch', async (url, options) => {
            assert.match(options.body, /^[a-f0-9]{64}:[a-f0-9]{64}$/);
            assert.equal(options.credentials, 'omit');
            assert.equal(options.redirect, 'error');
            const headers = url === run.launcher ? { ...options.headers, Origin: origin } : {};
            const response = await send(url, { ...options, headers });
            assert.equal(response.status, 204);
            return response;
        });
        await app('private-account', 'phone-id');
        await launcher(account, client);
        assert.equal(await run.result, expected);
        assert.doesNotMatch(run.logs.join(' '), /private|phone-id|pc-id|account|[0-9a-f]{64}/);
    });
}

test('ignore stale responses, wrong account or client and expired patches', async t => {
    const run = await start(t);
    const app = await sender(run, 'app');
    const expired = await sender({ ...run, expires: 1 }, 'app');
    const send = t.mock.method(globalThis, 'fetch', assert.fail);
    await app('a', 'id', false);
    await app('a', 'id', true, { account_uid: 'a', client_id: 'other' });
    await app('a', 'id', true, { account_uid: 'other', client_id: 'id' });
    await app('a', 'id', true, { account_uid: 'a' });
    await expired('a', 'id');
    assert.equal(send.mock.callCount(), 0);
});

test('reject wrong origins, stale paths and malformed reports', async t => {
    const run = await start(t);
    const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers, body });
    const pair = 'a'.repeat(64) + ':' + 'b'.repeat(64);
    assert.equal((await post(run.launcher, pair)).status, 404);
    assert.equal((await post(run.launcher, pair, { Origin: origin })).status, 404);
    assert.equal((await post(run.launcher, pair, { Origin: 'https://example.invalid', 'X-Link-Check': run.launcherKey })).status, 404);
    assert.equal((await post(run.app, pair, { Origin: origin })).status, 404);
    assert.equal((await post(run.app + '/old', pair)).status, 404);
    assert.equal((await post(run.app, 'bad')).status, 400);
    assert.equal((await post(run.app, 'x'.repeat(129))).status, 400);
    assert.deepEqual(run.logs, ['비교 요청 길이 불일치', '비교 요청 형식 불일치']);
});

test('WPF can preflight from localhost or send the one-time header without Origin', async t => {
    const run = await start(t);
    const response = await fetch(run.launcher, { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    const launcher = await sender(run, 'launcher');
    const app = await sender(run, 'app');
    await launcher('a', 'pc');
    await app('a', 'phone');
    assert.equal(await run.result, 'match');
});

test('a second report from one role cannot stand in for another or silently switch account', async t => {
    const run = await start(t);
    const app = await sender(run, 'app');
    await app('a', 'id');
    await app('a', 'id');
    assert.equal(run.logs.length, 1);
    await app('b', 'id');
    assert.equal(await run.result, 'changed');
});

test('timeout terminates the comparison without a verdict', async () => {
    const run = await compare({ timeoutMs: 10 });
    assert.equal(await run.result, 'timeout');
    await assert.rejects(fetch(run.app));
});

async function logoutModule(run, role) {
    const changes = await patch(role, run);
    assert.doesNotMatch(changes, /refresh_token|__TARGET__|__URL__|__SALT__|__EXPIRES__/);
    assert.equal(changes.includes('endLogout();'), role === run.logout);
    const [report, watch] = changes.split('diff --git ').slice(1, 3).map(section =>
        stripTypeScriptTypes(section.split('@@\n')[1].replace(/^\+/gm, '')));
    const source = watch.replace(/^import .*?;/, report);
    return import('data:text/javascript,' + encodeURIComponent(source));
}

const revoked = 'error-expired-access-token';
for (const [target, own, peer, expected] of [
    ['app', revoked, 'ok', 'isolated'],
    ['launcher', revoked, 'ok', 'isolated'],
    ['app', 'ok', 'ok', 'failed'],
    ['launcher', revoked, revoked, 'failed'],
    ['app', 'error-invalid-expired-access-token', 'ok', 'failed'],
    ['launcher', 'error-invalid-access-token', 'ok', 'failed'],
    ['app', revoked, 'different', 'failed'],
    ['launcher', 'network', 'ok', 'failed'],
]) {
    test([target, own, peer, expected].join(' / '), async t => {
        const run = await start(t, target);
        const modules = { app: await logoutModule(run, 'app'), launcher: await logoutModule(run, 'launcher') };
        const send = globalThis.fetch;
        const requests = { app: 0, launcher: 0 };
        const bodies = [];
        let signedOut = false;
        t.mock.method(globalThis, 'fetch', async (url, options) => {
            if (url === run.app || url === run.launcher) {
                bodies.push(JSON.stringify(options));
                const response = await send(url, options);
                if (!signedOut && run.logs.some(line => line.startsWith('계정 일치 확인'))) {
                    modules[target].beginLogout();
                    signedOut = true;
                    modules[target].endLogout();
                }
                return response;
            }
            assert.equal(url, 'https://api-v2.golfsvc.com/v2/accounts/info');
            const role = options.headers['Client-Id'].slice(7);
            assert.equal(options.headers['Access-Token'], 'secret-' + role);
            assert.equal(options.headers['Api-Key'], 'private-key');
            assert.equal(options.redirect, 'error');
            assert.equal(options.credentials, 'omit');
            requests[role]++;
            const status = !signedOut ? 'ok' : role === target ? own : peer;
            if (status === 'network') throw new Error('offline');
            if (status.startsWith('error-')) return Response.json({ data: { errors: { key: status } } }, { status: 401 });
            return Response.json({ result: 'ok', data: {
                account_uid: status === 'different' ? 'other' : 'private-id', client_id: 'client-' + role,
            } });
        });
        const tasks = Object.entries(modules).map(([role, mod]) => mod.watch(
            'private-id', 'client-' + role, 'secret-' + role, 'private-key', digest,
            () => role !== target || !signedOut,
        ));
        assert.equal(await run.result, expected);
        await Promise.all(tasks);
        assert.deepEqual(requests, { app: 2, launcher: 2 });
        assert.doesNotMatch([...bodies, ...run.logs].join(' '), /private-|secret-|client-/);
    });
}

test('only the selected client can start rechecking after matching both sessions', async t => {
    const run = await start(t, 'app');
    const post = (url, body) => fetch(url, { method: 'POST', body,
        headers: url === run.launcher ? { 'X-Link-Check': run.launcherKey } : {} });
    const pair = 'a'.repeat(64) + ':' + 'b'.repeat(64);
    assert.equal((await post(run.app, pair)).status, 204);
    assert.equal((await post(run.app, 'logout')).status, 409);
    assert.equal((await post(run.launcher, pair.replaceAll('b', 'c'))).status, 204);
    assert.equal((await post(run.launcher, 'logout')).status, 409);
    assert.equal((await post(run.app, 'revoked')).status, 409);
    assert.equal((await post(run.app, pair)).status, 409);
    assert.equal(await run.result, 'changed');
});

test('a different session cannot initiate the watched logout', async t => {
    const run = await start(t, 'app');
    const app = await logoutModule(run, 'app');
    const send = globalThis.fetch;
    const messages = [];
    let current = true;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (url !== run.app) return Response.json({ result: 'ok', data: { account_uid: 'a', client_id: 'phone' } });
        messages.push(options.body);
        const response = await send(url, options);
        current = false;
        app.beginLogout();
        app.endLogout();
        return response;
    });
    await app.watch('a', 'phone', 'token', 'key', digest, () => current);
    assert.equal(await run.result, 'changed');
    assert.deepEqual(messages.slice(1), ['changed']);
});

test('initial probe failure stops before logout and expired patches do not call the API', async t => {
    const run = await start(t, 'launcher');
    const launcher = await logoutModule(run, 'launcher');
    const expired = await logoutModule({ ...run, expires: 1 }, 'launcher');
    const send = globalThis.fetch;
    const calls = t.mock.method(globalThis, 'fetch', (url, options) =>
        url === run.launcher ? send(url, options) : Response.json({}, { status: 401 }));
    await expired.watch('a', 'pc', 'token', 'key', digest, () => true);
    assert.equal(calls.mock.callCount(), 0);
    await launcher.watch('a', 'pc', 'token', 'key', digest, () => true);
    assert.equal(await run.result, 'unavailable');
    assert.equal(calls.mock.callCount(), 2);
});
