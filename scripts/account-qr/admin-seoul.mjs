import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { root, startProxy } from '../local-tls.mjs';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { makeCatalog } from '../sign-agent-catalog.mjs';
import { agentSocket, pcRequest } from './shared-pc.mjs';

export async function checkSeoul({ app, other, keyFile, endpoint }) {
    const database = join(scratch, 'shared.sqlite3');
    const settings = {
        LINK_MODE: 'shared-pc', LINK_PORT: '0', LINK_BIND: '127.0.0.1', LINK_SERVER_DB: database,
        LINK_ACCOUNT_URL: endpoint, LINK_API_KEY_FILE: keyFile, LINK_ACCOUNT_CA: root, LINK_GAME_START: '1',
    };
    const makeKey = async name => {
        const token = randomBytes(32).toString('hex');
        const file = join(scratch, name);
        await writeFile(file, token, { mode: 0o600 });
        return { token, file };
    };
    const alias = await makeKey('alias.key');
    const first = await makeKey('first.key');
    const second = await makeKey('second.key');
    const readers = join(scratch, 'readers.json');
    const entries = ['first', 'second'].map(name => ({ name, token_file: name + '.key', scope: 'link-shared' }));
    const configure = users => writeFile(readers, JSON.stringify(users));
    await configure(entries);
    const mode = { LINK_ADMIN_PORT: '0', LINK_ADMIN_MODE: 'seoul-read', LINK_ADMIN_READERS: readers,
        LINK_ADMIN_ALIAS_KEY_FILE: alias.file };
    const start = async (options, denied = false, binary) => {
        const proc = launch('link-server', [], { ...settings, ...options }, binary);
        await waitFor(() => {
            if (proc.output.error) throw proc.output.error;
            if (proc.child.exitCode !== null) {
                assert.ok(denied && proc.child.exitCode !== 0, proc.output.text);
                assert.doesNotMatch(proc.output.text, /listening on/);
                return true;
            }
            if (proc.output.text.includes('Link server listening')) {
                assert.ok(!denied, 'unexpected startup with ' + Object.keys(options).join(', '));
                return !options.LINK_ADMIN_PORT || proc.output.text.includes('Link admin listening');
            }
        }, 'local server startup', 4000);
        return proc;
    };
    const disabled = await start({});
    assert.doesNotMatch(disabled.output.text, /admin listening/);
    await stop(disabled.child);
    const trial = await start({ LINK_ADMIN_PORT: '0', LINK_ADMIN_TOKEN_FILE: first.file,
        LINK_ACCOUNT_URL: endpoint.replace('/v2/', '/') });
    await stop(trial.child);
    await start({ LINK_ADMIN_PORT: '0', LINK_ADMIN_TOKEN_FILE: first.file }, true);
    const deployKey = await makeKey('dev.key');
    const operators = join(scratch, 'operators.json');
    await writeFile(operators, JSON.stringify([{ name: 'internal', role: 'dev', token_file: 'dev.key' }]));
    await writeFile(join(scratch, 'Fixture.exe'), 'test catalog only');
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    await makeCatalog(scratch, privateKey, Date.now() + 600000, ['Fixture']);
    const managed = { LINK_AGENT_CATALOG: join(scratch, 'catalog.json'), LINK_AGENT_OPERATORS: operators };
    const deployment = await start({ ...managed, LINK_ACCOUNT_URL: endpoint.replace('/v2/', '/'),
        LINK_SERVER_DB: join(scratch, 'managed.sqlite3'), LINK_ADMIN_PORT: '0', LINK_ADMIN_TOKEN_FILE: first.file });
    const deployBase = deployment.output.text.match(/Link admin listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    for (const [token, role] of [[first.token, undefined], [deployKey.token, 'dev']]) {
        const response = await fetch(deployBase + '/deployments', { headers: { Authorization: 'LinkAdmin ' + token } });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).operator?.role, role);
    }
    await stop(deployment.child);
    await start({ ...mode, ...managed }, true);
    for (const extra of ['TOKEN_FILE', 'RESET_TOKEN_FILE', 'PHONE_RESET_TOKEN_FILE', 'MEMBER_RESET_TOKEN_FILE',
        'ACCOUNT_RESET_TOKEN_FILE', 'TRIAL_RESET_TOKEN_FILE', 'VIRTUAL_PC_TOKEN_FILE', 'TEST_CERT_EXPIRES_MS']) {
        await start({ ...mode, ['LINK_ADMIN_' + extra]: first.file }, true);
    }
    for (const extra of [{ LINK_AGENT_CATALOG: readers }, { LINK_AGENT_OPERATORS: readers }, { LINK_TEST_UPDATE: '1' },
        { LINK_CONTROLLER_MOCK_KEY_FILE: first.file }, { LINK_BIND: '0.0.0.0' }, { LINK_MODE: 'first-pc' },
        { LINK_ADMIN_MODE: 'unexpected' }, { LINK_ADMIN_ALIAS_KEY_FILE: second.file }, { LINK_API_KEY_FILE: first.file }]) {
        await start({ ...mode, ...extra }, true);
    }
    const hashed = (name, token) => ({ name, scope: 'link-shared',
        token_sha256: createHash('sha256').update(token).digest('hex') });
    const newReader = hashed('first', first.token);
    await checkReaderLogin({ mode, start, configure, newReader, database });
    const { checkWeb } = await import('./admin-web.mjs');
    await checkWeb({ mode, start, configure, database, makeKey, app, other });
    for (const users of [[...entries, entries[0]], [{ ...entries[0], scope: 'other' }],
        [hashed('extra', alias.token)], [newReader, { ...entries[1], token_file: 'first.key' }],
        [{ ...newReader, token_file: 'second.key' }], [{ ...newReader, token_sha256: 'invalid' }],
        [{ name: 'missing', scope: 'link-shared' }],
        [entries[0], { ...entries[1], token_file: 'first.key' }], [{ ...entries[0], role: 'dev' }]]) {
        await configure(users);
        await start(mode, true);
    }
    await configure([]);
    let proc = await start(mode);
    const base = proc.output.text.match(/Link admin listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    const port = proc.output.text.match(/Link server listening on http:\/\/127\.0\.0\.1:(\d+)/)[1];
    const origin = await startProxy(port);
    const request = (path, token = first.token, method = 'GET') => fetch(base + path, {
        method, headers: token ? { Authorization: 'LinkAdmin ' + token } : {},
    });
    const read = async path => {
        const res = await request(path);
        assert.equal(res.status, 200, path);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        return res.json();
    };
    assert.equal((await request('/devices')).status, 401);
    await configure([newReader, entries[1]]);
    for (const token of ['', app.access_token, deployKey.token, alias.token, newReader.token_sha256, randomUUID()]) {
        assert.equal((await request('/devices', token)).status, 401);
    }
    for (const path of ['/devices', '/accounts', '/system', '/attempts']) {
        await read(path);
        assert.equal((await request(path, second.token)).status, 200);
        assert.equal((await request(path, first.token, 'POST')).status, 405);
        assert.equal((await fetch(origin + path)).status, 404);
    }
    for (const path of ['/admin.js', '/system.js', '/devices/id/connections', '/attempts/id/summary']) {
        assert.equal((await fetch(origin + path)).status, 404);
    }
    for (const path of ['/resets', '/devices/id/reset-preview', '/devices/id/members/id/reset-preview',
        '/phones/id/reset-preview', '/accounts/id/reset-preview', '/trial/reset-preview', '/virtual-pc', '/deployments']) {
        assert.equal((await request(path)).status, 404, path);
        assert.equal((await request(path.replace('-preview', ''), first.token, 'POST')).status, 404, path);
    }
    for (const path of ['updates', 'transition', 'update-trial']) {
        assert.equal((await fetch('http://127.0.0.1:' + port + '/v1/pc/' + path, { method: 'POST' })).status, 404);
    }
    assert.equal((await request('/readers', first.token, 'POST')).status, 404);
    await configure([]);
    for (const token of [first.token, second.token]) assert.equal((await request('/accounts', token)).status, 401);
    assert.equal((await fetch(origin + '/healthz')).status, 204);
    await configure([newReader]);
    assert.equal((await request('/accounts', second.token)).status, 401);
    await read('/accounts');
    assert.equal((await read('/system')).environment, 'seoul-dev');
    const audit = new DatabaseSync(database + '.admin-access');
    const records = audit.prepare('SELECT * FROM access_log').all();
    assert.equal(new Set(records.map(r => r.actor).filter(Boolean)).size, 2);
    assert.ok(records.some(r => r.status === 401 && !r.actor));
    assert.ok(records.some(r => r.status === 404 && r.actor));
    for (const value of [first.token, second.token, alias.token, app.access_token]) assert.ok(!JSON.stringify(records).includes(value));
    audit.exec("CREATE TRIGGER deny BEFORE INSERT ON access_log BEGIN SELECT RAISE(FAIL,'audit unavailable'); END");
    assert.equal((await request('/accounts')).status, 503);
    assert.equal((await fetch(origin + '/healthz')).status, 204);
    audit.exec('DROP TRIGGER deny');
    audit.close();
    console.log('PASS: disabled, trial and Seoul read-only settings, revocation, route isolation and audit failure');

    const owner = createLinkClient(origin, () => app);
    const agent = (await pcRequest(origin, undefined, '/enroll', {}, 201)).agent_token;
    const pc = (path, body) => pcRequest(origin, 'Bearer ' + agent, path, body);
    const { qr } = await pc('/qr', { name: 'Private Test PC', device_id: null });
    const { controller_token } = await owner.previewAccess(qr);
    await owner.requestAccess(qr, controller_token);
    const { device_id } = await pc('/confirm', { claim_id: (await pc()).claim_id });
    assert.equal((await request('/devices', agent)).status, 401);
    assert.equal((await request('/devices', controller_token)).status, 401);
    const history = '/devices/' + device_id + '/connections';
    const account = (await read('/accounts')).accounts[0].account;
    const roles = '/accounts/' + account + '/subscriptions';
    const submit = key => owner.sendCommand(device_id, 'launcher.status', key, controller_token);
    const frames = [];
    let ws, snapshot;
    const send = frame => ws.send(JSON.stringify(frame));
    const connect = async version => {
        ws = agentSocket(origin, agent, device_id, version);
        ws.on('message', data => frames.push(JSON.parse(data)));
        await once(ws, 'open');
        send({ type: 'hello', mode: 'launcher', version });
        send({ type: 'heartbeat' });
        await waitFor(() => frames.length, 'heartbeat');
        assert.equal(frames.shift().type, 'heartbeat_ack');
    };
    const next = async (type, id) => {
        await waitFor(() => frames.length, type);
        const frame = frames.shift();
        assert.deepEqual([frame.type, frame.command_id], [type, id]);
    };
    const restart = async () => {
        await stop(proc.child);
        proc = await start({ ...mode, LINK_PORT: port, LINK_ADMIN_PORT: new URL(base).port });
    };
    const complete = async (id, observed_at_ms) => {
        send({ type: 'finished', command_id: id, result: { kind: 'window_normal', observed_at_ms } });
        await next('result_ack', id);
    };
    await owner.devices();
    const unsubscribe = owner.subscribe(value => { snapshot = value; });
    const keys = [];
    try {
        for (const version of [4, 5, 6, 7]) {
            await connect(version);
            await waitFor(() => snapshot?.devices[0]?.online, 'online');
            const key = randomUUID();
            keys.push(key);
            const { id } = await submit(key);
            await next('offer', id);
            send({ type: 'received', command_id: id });
            await next('start', id);
            send({ type: 'started', command_id: id });
            await complete(id, Date.now());
            await waitFor(() => snapshot.recent_commands.some(c => c.id === id && c.outcome === 'window_normal'), 'app result');
            assert.equal((await submit(key)).id, id);
            ws.close();
            await waitFor(() => !snapshot.devices[0].online, 'disconnect');
            await assert.rejects(submit(randomUUID()), { status: 409, code: 'device_offline' });
            const rows = await waitFor(async () => {
                const { attempts } = await read('/attempts?q=' + device_id);
                if (attempts.length === 3 * (version - 3) && attempts[0]?.http === 409) return attempts.slice(0, 3);
            }, 'three diagnostic attempts');
            assert.deepEqual(rows.map(r => [r.kind, r.command_id, r.code]), [
                ['rejected', null, 'device_offline'], ['retry', id, 'window_normal'], ['new', id, 'window_normal'],
            ]);
            const { sessions } = await read(history);
            assert.equal(sessions.length, version - 3);
            assert.equal(sessions[0].version, version);
            assert.equal(sessions[0].reason, 'close_frame');
            const { events } = await read('/commands/' + id + '/events');
            assert.equal(events.filter(e => e.stage === 'started').length, 1);
            assert.ok(events.some(e => e.stage === 'snapshot_sent' && e.account === account));
            assert.equal(events.find(e => e.stage === 'new').session, sessions[0].session);
            const summary = await read('/attempts/' + rows[1].attempt_id + '/summary');
            assert.deepEqual(Object.keys(summary).sort(), ['at_ms', 'command', 'environment', 'stages']);
            assert.match(summary.command, /^C-[A-F0-9]{10}$/);
            assert.ok(summary.stages.every(e => Object.keys(e).sort().join() === 'at_ms,code,stage'));
            for (const value of [account, id, device_id, key, rows[1].phone]) assert.ok(!JSON.stringify(summary).includes(value));
            assert.deepEqual(frames, []);
        }
    } finally {
        unsubscribe();
    }
    await waitFor(async () => (await read(roles)).sessions[0]?.closed_ms, 'subscription closed');
    const seen = (await read(history)).sessions;
    assert.equal(new Set(seen.map(s => s.session)).size, 4);
    assert.equal((await read('/attempts?state=rejected')).attempts.length, 4);
    assert.equal((await read('/attempts?hide=true')).attempts.length, 0);
    assert.equal((await request('/attempts?minutes=10081')).status, 400);
    console.log('PASS: v4–v7, 12 attempts, 4 executions, offline rejections, sessions, subscription and summary');
    if (process.env.LINK_ADMIN_BROWSER) await browserCheck(base, first.token, device_id);
    await connect(7);
    await waitFor(async () => (await read(history)).sessions.length === 5, 'idle connection');
    await restart();
    const unknown = (await read(history)).sessions[0];
    assert.equal(unknown.reason, 'unknown');
    assert.equal(unknown.closed_ms, null);
    assert.equal((await read('/attempts')).restarted, true);
    assert.equal((await request('/attempts/' + randomUUID() + '/summary')).status, 404);
    await connect(7);
    const before = await submit(randomUUID());
    await next('offer', before.id);
    ws.close();
    await waitFor(async () => (await owner.command(before.id)).state === 'failed', 'disconnect before start');
    await connect(7);
    const key = randomUUID();
    const { id } = await submit(key);
    await next('offer', id);
    send({ type: 'received', command_id: id });
    await next('start', id);
    send({ type: 'started', command_id: id });
    await waitFor(async () => (await owner.command(id)).state === 'running', 'start saved');
    ws.close();
    await waitFor(async () => (await owner.command(id)).state === 'unknown', 'disconnect after start');
    await waitFor(async () => (await read('/commands/' + id + '/events')).events.some(e => e.state === 'unknown'), 'unknown recorded');
    await restart();
    await connect(7);
    const observed = Date.now();
    await complete(id, observed);
    await complete(id, observed);
    assert.equal((await submit(key)).id, id);
    const { events } = await read('/commands/' + id + '/events');
    assert.deepEqual(events.filter(e => ['granted', 'disconnected', 'recovered', 'duplicate'].includes(e.stage))
        .map(e => e.stage), ['granted', 'disconnected', 'recovered', 'duplicate']);
    assert.equal(events.find(e => e.stage === 'recovered').observed_at_ms, observed);
    assert.notEqual(events.find(e => e.stage === 'new').boot, events.find(e => e.stage === 'ack_sent').boot);
    assert.deepEqual(frames, []);
    ws.close();
    const check = JSON.stringify([await read('/devices'), await read('/accounts'), await read('/attempts'),
        await read(history), await read(roles), events]);
    for (const secret of [...keys, key, agent, qr, first.token, controller_token, 'Private Test PC', 'account:one',
        app.access_token, app.client_id]) assert.ok(!check.includes(secret));
    console.log('PASS: unclosed idle session, pre/post-grant disconnect, restart, late and duplicate report');

    const counts = () => {
        const db = new DatabaseSync(database, { readOnly: true });
        try {
            return db.prepare('SELECT (SELECT count(*) FROM commands) AS commands, (SELECT count(*) FROM request_keys) AS keys').get();
        } finally { db.close(); }
    };
    const original = counts();
    const diagnostics = new DatabaseSync(database + '.seoul-diagnostics');
    try {
        diagnostics.exec("INSERT INTO events(at_ms,stage) VALUES(1,'gap')");
        const insert = diagnostics.prepare("INSERT INTO events(at_ms,stage,attempt_id) VALUES(?,'http_request',?)");
        const at = Date.now();
        for (let i = 0; i < 101; i++) insert.run(at, randomUUID());
        const page = await read('/attempts');
        assert.equal(page.more, true);
        assert.equal(page.attempts.length, 100);
        const older = await read('/attempts?before=' + page.attempts.at(-1).seq + '&until=' + page.until);
        assert.equal(older.more, false);
        assert.ok(older.attempts.every(row => row.seq < page.attempts.at(-1).seq));
        await restart();
        await waitFor(async () => (await read('/attempts')).pruned, 'age retention');
        assert.equal(diagnostics.prepare('SELECT count(*) n FROM events WHERE at_ms=1').get().n, 0);
        assert.deepEqual(counts(), original);
        diagnostics.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events WHEN NEW.stage='http_request' BEGIN SELECT RAISE(FAIL,'test'); END");
        assert.equal((await submit(key)).id, id);
        await waitFor(async () => {
            const data = await read('/attempts');
            return data.gaps && data.dropped;
        }, 'dropped event marker');
        diagnostics.exec('DROP TRIGGER fail_event');
    } finally { diagnostics.close(); }
    await stop(proc.child);
    proc = await start({ LINK_PORT: port });
    assert.doesNotMatch(proc.output.text, /admin listening/);
    assert.equal((await submit(key)).id, id);
    await restart();
    assert.equal((await submit(key)).id, id);
    assert.deepEqual(counts(), original);
    console.log('PASS: bounded pagination, retention, write failure, disable/re-enable with preserved commands and keys');
    if (process.env.LINK_ADMIN_PREVIOUS_BINARY) {
        await stop(proc.child);
        proc = await start({ LINK_PORT: port }, false, process.env.LINK_ADMIN_PREVIOUS_BINARY);
        assert.doesNotMatch(proc.output.text, /admin listening/);
        await connect(7);
        try {
            assert.equal((await submit(key)).id, id);
            assert.deepEqual(counts(), original);
            assert.deepEqual(frames, []);
        } finally {
            ws.close();
        }
        console.log('PASS: v7 rollback, Agent reconnected, retry recovered the same command without execution');
    }
}

async function checkReaderLogin({ mode, start, configure, newReader, database }) {
    const options = { ...mode, LINK_ADMIN_MODE: 'seoul-login', LINK_SERVER_DB: database + '.login-test' };
    const grant = code => ({ name: 'qa-01', scope: 'link-shared', grant_id: randomUUID(),
        expires_ms: Date.now() + 900000, invite_sha256: createHash('sha256').update(code).digest('hex') });
    const invitation = randomBytes(32).toString('hex');
    const account = grant(invitation);
    for (const group of [[newReader], [account, newReader], [{ ...account, role: 'admin' }]]) {
        await configure(group);
        await start(options, true);
    }
    await configure([]);
    let proc, url;
    const open = async () => {
        proc = await start(options);
        url = proc.output.text.match(/Link admin listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    };
    await open();
    const name = account.name, password = randomBytes(6).toString('hex');
    const login = async (input, code) => {
        const result = await fetch(url + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(input) });
        assert.equal(result.status, code);
        assert.equal(result.headers.get('cache-control'), 'no-store');
        if (code === 200) {
            const data = await result.json();
            assert.equal(data.expires_in, 3600);
            return data.session;
        }
    };
    const status = async (key, code, path = '/devices', method = 'GET') => {
        const result = await fetch(url + path, { method, headers: { Authorization: 'LinkAdmin ' + key } });
        assert.equal(result.status, code, path);
    };
    const setup = { name, password, invitation };
    await login(setup, 401);
    await configure([{ ...account, expires_ms: Date.now() - 1 }]);
    await login(setup, 401);
    await configure([account]);
    await status(invitation, 401);
    await login({ ...setup, password: password.slice(1) }, 401);
    await login({ ...setup, password: 'x'.repeat(129) }, 401);
    await login({ ...setup, role: 'admin' }, 422);
    await login({ ...setup, invitation: randomUUID() }, 401);
    const first = await login(setup, 200);
    await login(setup, 401);
    await status(first, 200);
    await status(first, 404, '/readers', 'POST');
    await status(first, 204, '/logout', 'POST');
    await status(first, 401);
    const session = await login({ name, password }, 200);
    await stop(proc.child);
    await open();
    await status(session, 401);
    const restored = await login({ name, password }, 200);
    for (let i = 0; i < 5; i++) await login({ name, password: randomUUID() }, 401);
    await login({ name, password }, 401);
    const db = new DatabaseSync(options.LINK_SERVER_DB + '.admin-access');
    try {
        const record = db.prepare('SELECT * FROM admin_passwords').get();
        assert.ok(record.blocked_until_ms > Date.now());
        db.exec('UPDATE admin_passwords SET blocked_until_ms=0');
        const fresh = await login({ name, password }, 200);
        await status(restored, 401);
        const nextCode = randomBytes(32).toString('hex');
        await configure([grant(nextCode)]);
        await status(fresh, 401);
        await login({ name, password }, 401);
        await login(setup, 401);
        const audit = JSON.stringify(db.prepare('SELECT * FROM access_log').all());
        for (const secret of [name, password, invitation, first, fresh]) assert.ok(!audit.includes(secret));
        db.exec("CREATE TRIGGER deny BEFORE INSERT ON access_log BEGIN SELECT RAISE(FAIL,'test'); END");
        const next = { name, password: randomBytes(6).toString('hex'), invitation: nextCode };
        await login(next, 503);
        db.exec('DROP TRIGGER deny');
        if (process.env.LINK_ADMIN_BROWSER) {
            const { chromium } = createRequire(import.meta.url)(process.env.LINK_ADMIN_BROWSER);
            const browser = await chromium.launch({ headless: true });
            try {
                const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
                page.setDefaultTimeout(15000);
                await page.goto(url);
                await page.click('#change-login');
                assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
                await page.fill('#reader-name', name);
                await page.fill('#invite', nextCode.slice(0, 32));
                await page.fill('#key', next.password);
                await page.fill('#confirm-password', next.password);
                await page.click('#login .primary');
                assert.match(await page.locator('#error').innerText(), /초대 코드.*64자/);
                await page.fill('#invite', nextCode);
                await page.fill('#key', next.password.slice(1));
                await page.fill('#confirm-password', next.password.slice(1));
                await page.click('#login .primary');
                assert.match(await page.locator('#error').innerText(), /12~128/);
                await page.fill('#key', next.password);
                await page.fill('#confirm-password', next.password);
                await page.click('#login .primary');
                await page.locator('main').waitFor();
                await page.click('#logout');
                await page.locator('#reader-name').waitFor();
                await page.fill('#key', next.password);
                await page.click('#login .primary');
                await page.locator('main').waitFor();
                await configure([]);
                await page.locator('#reader-name').waitFor();
                assert.equal(await page.inputValue('#key'), '');
            } finally { await browser.close(); }
        } else {
            const newSession = await login(next, 200);
            await configure([]);
            await status(newSession, 401);
        }
    } finally {
        db.close();
        await stop(proc.child);
    }
    console.log('PASS: invite-only activation, lockout, password reset, restart, audit and session revocation');
}

async function browserCheck(base, token, id) {
    const { chromium } = createRequire(import.meta.url)(process.env.LINK_ADMIN_BROWSER);
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
        page.setDefaultTimeout(6000);
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('request', req => {
            if (/reset|virtual-pc|deployments/.test(req.url())) errors.push(req.url());
        });
        await page.goto(base);
        await page.fill('#key', token);
        await page.click('#login button');
        await page.locator('tbody tr').nth(11).waitFor();
        assert.equal(await page.inputValue('#range'), '30');
        assert.equal(await page.innerText('.env'), '서울 개발');
        assert.equal(await page.locator('nav button').count(), 4);
        const screenshots = process.env.LINK_ADMIN_SEOUL_SCREENSHOTS;
        await page.click('#pause');
        await page.locator('tbody tr').nth(2).click();
        await page.locator('#detail .timeline').getByText(/결과 저장/).first().waitFor();
        if (screenshots) await page.screenshot({ path: join(screenshots, 'seoul-read-requests.png') });
        await page.fill('#search', 'device_offline');
        await page.locator('tbody tr').nth(4).waitFor({ state: 'detached' });
        assert.equal(await page.locator('tbody tr').count(), 4);
        await page.click('[data-view=devices]');
        await page.locator('.session').nth(3).waitFor();
        if (screenshots) await page.screenshot({ path: join(screenshots, 'seoul-read-pc.png') });
        assert.ok((await page.innerText('#detail')).includes(id));
        assert.doesNotMatch(await page.innerText('#detail'), /초기화|해제 영향/);
        await page.locator('.session button').first().click();
        await page.locator('tbody tr').first().waitFor();
        assert.equal(await page.inputValue('#search'), id);
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
        await page.getByText('진단 요약 복사', { exact: true }).click();
        await page.getByText('복사했습니다.', { exact: true }).waitFor();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        const download = page.waitForEvent('download');
        await page.getByText('JSON 다운로드', { exact: true }).click();
        const file = await download;
        assert.equal(file.suggestedFilename(), 'link-diagnosis.json');
        assert.deepEqual(JSON.parse(await readFile(await file.path(), 'utf8')), JSON.parse(copied));
        assert.equal(JSON.parse(copied).environment, 'seoul-dev');
        await page.setViewportSize({ width: 390, height: 840 });
        for (const tab of ['devices', 'accounts', 'system']) {
            await page.click('[data-view=' + tab + ']');
            await page.locator(tab === 'system' ? '#report .certificate' : '.session').first().waitFor();
            assert.doesNotMatch(await page.innerText('main'), /초기화|해제 영향|시험용|가상 PC|Agent 배포/);
            assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
        }
        await page.click('#logout');
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium 1440px and 390px, search, histories, export, system and logout');
    } finally {
        await browser.close();
    }
}
