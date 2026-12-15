import assert from 'node:assert/strict';
import test from 'node:test';
import { checkAccount, launcherSettings } from './check-account.mjs';

const sessions = {
    endpoint: 'https://example.invalid/v2/accounts/info',
    key: 'test-key',
    app: { client_id: 'phone', access_token: 'app-token' },
    launcher: { client_id: 'pc', access_token: 'pc-token' },
    other: { client_id: 'tablet', access_token: 'other-token' },
};

function accepted(id, uid = 'private-uid') {
    return Response.json({ result: 'ok', data: { client_id: id, account_uid: uid, login_id: 'private-email' } });
}

test('launcher mode only uses the shared account endpoint and designated test sessions', () => {
    const base = 'https://api-v2.golfsvc.com/v2';
    const web = { NEXT_PUBLIC_REST_API_ENDPOINT: base, NEXT_PUBLIC_API_KEY: 'test-key' };
    const local = {
        LINK_ACCOUNT_URL: base + '/accounts/info',
        LINK_TEST_APP_CLIENT_ID: 'phone', LINK_TEST_APP_ACCESS_TOKEN: 'app-token',
        LINK_TEST_LAUNCHER_CLIENT_ID: 'pc', LINK_TEST_LAUNCHER_ACCESS_TOKEN: 'pc-token',
        LINK_TEST_OTHER_CLIENT_ID: 'tablet', LINK_TEST_OTHER_ACCESS_TOKEN: 'other-token',
    };
    assert.deepEqual(launcherSettings(local, web), { ...sessions, endpoint: local.LINK_ACCOUNT_URL });
    assert.throws(() => launcherSettings({ ...local, LINK_ACCOUNT_URL: sessions.endpoint }, web), /공유 API/);
    assert.throws(() => launcherSettings(local, { ...web, NEXT_PUBLIC_REST_API_ENDPOINT: 'https://example.invalid/v2' }), /공유 API/);
    assert.throws(() => launcherSettings(local, { ...web, NEXT_PUBLIC_API_KEY: '' }), /NEXT_PUBLIC_API_KEY/);
});

test('launcher only needs one session and checks both account and client across request formats', async t => {
    const { endpoint, key, launcher } = sessions;
    const config = { endpoint, key, launcher };
    let form = accepted('pc');
    t.mock.method(globalThis, 'fetch', async (_, { body }) => body instanceof FormData ? form : accepted('pc'));
    const run = () => checkAccount('launcher', config, assert.fail, () => {});
    await run();
    form = accepted('pc', 'different-account');
    await assert.rejects(run(), /계정이 다릅니다/);
    form = accepted('different-client');
    await assert.rejects(run(), /client_id/);
});

test('same-account needs only the app and launcher sessions', async t => {
    const { endpoint, key, launcher, app } = sessions;
    const fetch = t.mock.method(globalThis, 'fetch', async (_, { headers }) => accepted(headers['Client-Id']));
    await checkAccount('same-account', { endpoint, key, launcher, app }, assert.fail, () => {});
    assert.equal(fetch.mock.callCount(), 2);
});

test('identity reproduces Link JSON and launcher owner form without logging credentials or account data', async t => {
    const log = [];
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const { method, headers, body, redirect } = options;
        requests.push({ url: url.href, method, headers, body, redirect });
        const id = headers['Client-Id'];
        if (headers['Access-Token'] === 'app-token' && id === 'pc') {
            return Response.json({ data: { errors: { key: 'error-invalid-access-token' } } }, { status: 401 });
        }
        return accepted(id, id === 'tablet' ? 'other-uid' : 'private-uid');
    });
    await checkAccount('identity', sessions, assert.fail, line => log.push(line));
    assert.equal(requests.length, 5);
    for (const request of requests) {
        assert.equal(request.url, sessions.endpoint);
        assert.equal(request.method, 'POST');
        assert.equal(request.redirect, 'error');
        assert.equal(request.headers['Api-Key'], sessions.key);
    }
    assert.equal(requests[0].headers['Access-Token'], sessions.launcher.access_token);
    assert.equal(requests[0].headers['Content-Type'], 'application/json');
    assert.equal(requests[0].body, '{}');
    assert.deepEqual(Object.fromEntries(requests[1].body), { client_id: 'pc', fetchSubProfiles: 'true' });
    assert.doesNotMatch(log.join(' '), /private|other-uid|test-key|token|phone|tablet/);
});

test('logout needs actual revocation, not local sign-out, expiry, key rejection or outage', async t => {
    let after;
    t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
        const id = headers['Client-Id'];
        return after && id === 'phone' ? after : accepted(id);
    });
    for (const response of [
        accepted('phone'),
        Response.json({ data: { errors: { key: 'error-invalid-expired-access-token' } } }, { status: 401 }),
        new Response(null, { status: 403 }),
        new Response(null, { status: 503 }),
    ]) {
        after = undefined;
        await assert.rejects(checkAccount('logout-app', sessions, () => { after = response; }, () => {}),
            /기존 앱 토큰/);
    }
});

test('reject unsafe endpoints and mismatched identities before asking for logout', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
        const id = headers['Client-Id'];
        return accepted(id, id);
    });
    for (const endpoint of ['http://example.invalid/accounts/info', sessions.endpoint + '?debug', sessions.endpoint + '/settings']) {
        await assert.rejects(checkAccount('identity', { ...sessions, endpoint }, assert.fail), /LINK_ACCOUNT_URL/);
    }
    assert.equal(fetch.mock.callCount(), 0);
    await assert.rejects(checkAccount('logout-all', sessions, assert.fail, () => {}), /계정이 다릅니다/);
});
