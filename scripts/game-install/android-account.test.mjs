import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import test from 'node:test';
import { androidAccount } from './android-account.mjs';

function trial(uid) {
    const accounts = new Map();
    const account = androidAccount(accounts, uid);
    const id = randomUUID();
    async function request(url, client, token, body) {
        const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
            method: 'POST', url, headers: { 'client-id': client, 'access-token': token },
        });
        const result = {};
        await account.handle(req, {
            writeHead(status) {
                result.status = status;
                return { end: value => { if (value) result.data = JSON.parse(value).data; } };
            },
        });
        return result;
    }
    const login = overrides => request('/accounts/authorize', id, null, {
        email: account.email, password: account.password, client_id: id, ...overrides,
    });
    const info = (token, client = id) => request('/accounts/info', client, token);
    return { accounts, id, login, info };
}

test('the Android trial issues a session only for the matching temporary account and client', async () => {
    const { accounts, id, login, info } = trial();
    assert.equal((await login({ password: 'wrong' })).status, 401);
    assert.equal((await login({ client_id: randomUUID() })).status, 401);
    assert.equal(accounts.size, 0);
    const { data } = await login();
    assert.equal(accounts.get(data.access_token), id);
    assert.equal((await info(data.access_token, randomUUID())).status, 403);
    assert.equal((await info(randomUUID())).status, 403);
    assert.equal((await info(data.access_token)).data.client_id, id);
});

test('overlapping Android logins cannot issue a second session for the trial', async () => {
    const { accounts, login } = trial();
    const attempts = await Promise.all([login(), login()]);
    assert.deepEqual(attempts.map(x => x.status).sort(), [200, 403]);
    assert.equal(accounts.size, 1);
});

test('Owner and Member sign in independently and cannot exchange their sessions', async () => {
    const owner = trial(), member = trial('two');
    const [{ data: a }, { data: b }] = await Promise.all([owner.login(), member.login()]);
    assert.equal(a.account_uid, 'one');
    assert.equal(b.account_uid, 'two');
    assert.notEqual(a.client_id, b.client_id);
    assert.equal((await member.info(b.access_token)).data.email, 'two@example.com');
    assert.equal((await member.info(a.access_token, a.client_id)).status, 403);
    assert.equal((await owner.info(b.access_token, b.client_id)).status, 403);
});
