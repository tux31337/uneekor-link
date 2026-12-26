import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { run as runLauncherTest } from './launcher-test.mjs';
import { createCertificates, host, listen, root, startAccountServer, startProxy } from './local-tls.mjs';
import { cleanup, launch, scratch, stop, waitFor } from './processes.mjs';

const remote = process.argv.includes('--remote');
const wpfFirstPc = process.argv.includes('--wpf-first-pc');
const sharedKit = process.argv.includes('--shared-kit');
const sharedWpf = sharedKit || process.argv.includes('--shared-wpf');
const gameUpdate = process.argv[2] === '--shared-wpf' &&
    /^--game-(download-(release|replay|cache|registration|review|engine|setup)|update(-console)?|install-(service|busy|live|unknown|locked|manual|paused|exclusive|transfer|cancel|corrupt|tamper|handoff|restart|disconnect|reconnect|revoke|granted|replace|pair|recorded|exited|saved))$/.test(process.argv[3]);
const replaceOwner = gameUpdate && /^--game-(install-(revoke|granted|replace)|download-(engine|setup))$/.test(process.argv[3]);
const controllers = process.argv[2] === '--controllers';
const virtualPc = process.argv[2] === '--virtual-pc';
const deployments = process.argv[2] === '--deployments';
const noResultDelay = deployments && process.argv[6] === '--no-result-delay';
const seoul = process.argv[2] === '--seoul-admin';
const selection = process.argv[2] === '--selection';
const sharedPc = selection || seoul || deployments || virtualPc || controllers || sharedWpf || process.argv.includes('--shared-pc') || process.argv.includes('--shared-agent');
const firstPc = wpfFirstPc || process.argv.includes('--first-pc');
const waitRestart = remote && process.argv.includes('--wait-restart');
const app = { access_token: randomUUID(), client_id: randomUUID() };
const launcher = { access_token: randomUUID(), client_id: randomUUID() };
const other = { access_token: randomUUID(), client_id: randomUUID() };
const accounts = new Map([app, launcher, other].map(session => [session.access_token, session.client_id]));
// The standalone admin trial ships without the game installation tools.
const { androidUpdater, remoteUpdater } = gameUpdate && process.argv[3] === '--game-download-engine'
    ? await import('./game-install/remote-updater.mjs')
    : { androidUpdater: false, remoteUpdater: false };
const transferControls = process.argv[3] === '--game-download-cache' && process.argv[4] === '--android-controls';
const android = gameUpdate && /^--game-download-(engine|setup|cache)$/.test(process.argv[3]) &&
    (transferControls || process.argv[4] === '--android' || androidUpdater)
    ? (await import('./game-install/android-account.mjs')).androidAccount(accounts) : null;
const rejected = new Map();
const apiKey = randomUUID();
const keyFile = join(scratch, 'key.txt');
const admin = (process.argv[2] === '--shared-pc' || controllers || virtualPc || deployments) && ['--admin', '--admin-preview'].includes(process.argv[3])
    ? { port: '0', file: join(scratch, 'admin.key'), token: randomBytes(32).toString('hex'),
        preview: process.argv[3] === '--admin-preview' } : undefined;
if (admin && virtualPc) {
    admin.virtualPc = { file: join(scratch, 'admin-virtual-pc.key'), token: randomBytes(32).toString('hex') };
}
if (admin && process.argv[2] === '--shared-pc' && process.argv[4] === '--allow-reset') {
    admin.reset = { file: join(scratch, 'admin-reset.key'), token: randomBytes(32).toString('hex') };
}
if (admin && process.argv[2] === '--shared-pc' && process.argv[4] === '--allow-member-reset') {
    admin.memberReset = { file: join(scratch, 'admin-member-reset.key'), token: randomBytes(32).toString('hex') };
}
if (admin && controllers && process.argv[4] === '--allow-phone-reset') {
    admin.phoneReset = { file: join(scratch, 'admin-phone-reset.key'), token: randomBytes(32).toString('hex') };
}
if (admin && controllers && process.argv[4] === '--allow-account-reset') {
    admin.accountReset = { file: join(scratch, 'admin-account-reset.key'), token: randomBytes(32).toString('hex') };
}
if (admin && controllers && process.argv[4] === '--allow-trial-reset') {
    admin.trialReset = { file: join(scratch, 'admin-trial-reset.key'), token: randomBytes(32).toString('hex') };
}
const mockKey = controllers || virtualPc || replaceOwner ? join(scratch, 'controller.key') : undefined;
const mail = mockKey ? (await import('./account-qr/controllers.mjs')).mockMail(accounts, virtualPc || replaceOwner) : undefined;
let virtualTrial, updateTrial;
const held = [];
let holdOther = false;
let authServer, server, origin, port, unsubscribe, otherUnsubscribe, registered, launcherId, client;

async function startServer(binary, windowControlsOnly = false, diagnostics = admin, enableGameTrial = gameUpdate) {
    if (deployments && !binary) binary = process.env.LINK_TEST_DEPLOYMENT_SERVER;
    ({ server, port } = await startAccountServer({
        mode: sharedPc ? 'shared-pc' : firstPc ? 'first-pc' : 'account', port, binary, keyFile, ca: root, mockKey, windowControlsOnly,
        gameStart: sharedPc && !remote && (process.argv.includes('--game-start') || noResultDelay),
        gameUpdate: enableGameTrial,
        updateTrial,
        trustProxy: !selection,
        admin: diagnostics,
        endpoint: 'https://' + host + ':' + authServer.address().port + '/accounts/info',
    }));
    if (diagnostics) {
        diagnostics.port = await waitFor(() => server.output.text.match(/Link admin listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1], 'admin listener', 3000);
    } else {
        assert.ok(!server.output.text.includes('Link admin listening'));
    }
}

async function localTLS(agentRoute = '') {
    if (android && androidUpdater) await (await import('./game-install/link-trial.mjs')).buildHome();
    await createCertificates();
    if (android) await (await import('./game-install/android-build.mjs')).buildAndroid();
    await writeFile(keyFile, apiKey);
    for (const key of [admin, admin?.reset, admin?.phoneReset, admin?.memberReset, admin?.accountReset, admin?.trialReset, admin?.virtualPc]) {
        if (key) await writeFile(key.file, key.token, { mode: 0o600 });
    }
    if (mockKey) await writeFile(mockKey, randomBytes(32));
    authServer = https.createServer({
        cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')),
    }, (req, res) => {
        if (android && req.headers['api-key'] === 'local-android-trial') {
            return android.handle(req, res).catch(() => res.writeHead(400).end());
        }
        if (virtualTrial && req.url === '/trial/virtual-pc' && req.headers['api-key'] === apiKey) {
            return virtualTrial.handle(req, res);
        }
        if (mail && req.url === '/accounts/link/mail' && req.method === 'POST' && req.headers['api-key'] === apiKey) {
            return mail.receive(req, res);
        }
        const token = req.headers['access-token'];
        const id = accounts.get(token);
        if (!id || req.url !== (seoul ? '/v2/accounts/info' : '/accounts/info') || req.method !== 'POST' || req.headers['api-key'] !== apiKey) {
            res.writeHead(403).end();
            return;
        }
        const key = req.headers['client-id'] === id ? rejected.get(token) : 'error-invalid-access-token';
        if (key) {
            res.writeHead(401).end(JSON.stringify({ result: 'error', data: { errors: { key } } }));
            return;
        }
        const uid = id === other.client_id ? 'two' : sharedPc && id === launcher.client_id ? 'three' : 'one';
        const respond = () => res.end(JSON.stringify({ result: 'ok', data: {
            account_uid: uid, client_id: id, email: uid + '@example.com',
            link_verified_email: mail?.recipient(uid),
        } }));
        if (holdOther && id === other.client_id) held.push(respond);
        else respond();
    });
    await listen(authServer);
    if (sharedKit || seoul) return;
    await startServer();
    origin = selection ? 'http://' + host + ':' + port
        : await startProxy(port, typeof agentRoute === 'function' ? await agentRoute(port) : agentRoute);
}

async function checkLocalSessions() {
    const { checkAccount } = await import('./check-account.mjs');
    const endpoint = 'https://' + host + ':' + authServer.address().port + '/accounts/info';
    const sessions = { endpoint, key: apiKey, app, launcher, other };
    const pc = createLinkClient(origin, () => launcher);
    const revoked = 'error-expired-access-token';
    const expired = 'error-invalid-expired-access-token';
    for (const [step, appError, pcError] of [
        ['identity'], ['logout-app', revoked], ['logout-launcher', null, revoked],
        ['logout-all', revoked, revoked], ['expire-app', expired],
    ]) {
        await checkAccount(step, sessions, () => {
            if (appError) rejected.set(app.access_token, appError);
            if (pcError) rejected.set(launcher.access_token, pcError);
        });
        for (const [reader, error] of [[client, appError], [pc, pcError]]) {
            if (error) await assert.rejects(reader.devices(), { status: 401 });
            else await reader.devices();
        }
        rejected.clear();
    }
    console.log('PASS: mock account identity, client mismatch, expiry, single and all-session logout');
}

async function pair(path, body, status) {
    const response = await fetch(origin + '/v1/pairings' + path, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
}

async function rejectedUpgrade(token, path = '/v1/agent', status = 401) {
    await new Promise((resolve, reject) => {
        const req = https.get(origin + path, { headers: {
            Authorization: 'Bearer ' + token, Connection: 'Upgrade', Upgrade: 'websocket',
            'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
        } }, res => {
            res.resume();
            if (res.statusCode === status) resolve();
            else reject(new Error('Expected ' + status + ', got ' + res.statusCode));
        });
        req.once('upgrade', (_, socket) => { socket.destroy(); reject(new Error('Unexpected upgrade')); });
        req.once('error', reject);
    });
}

async function checkSocketSlots() {
    const sockets = [];
    async function open(credentials) {
        const ws = new WebSocket(origin.replace('https:', 'wss:') + '/v1/app/events');
        sockets.push(ws);
        await waitFor(() => ws.readyState === WebSocket.OPEN, 'app upgrade');
        if (credentials) {
            let snapshot;
            ws.onmessage = event => { snapshot = JSON.parse(event.data); };
            ws.send(JSON.stringify({ type: 'subscribe', ...credentials }));
            await waitFor(() => snapshot?.devices, 'app authentication');
        }
        return ws;
    }
    try {
        for (let i = 0; i < 7; i++) await open(app);
        const idle = await open();
        await rejectedUpgrade(app.access_token, '/v1/app/events', 503);
        await waitFor(() => idle.readyState === WebSocket.CLOSED, 'first frame timeout', 7000);
        const invalid = await open();
        invalid.send(JSON.stringify({ type: 'subscribe', ...app, access_token: 'invalid' }));
        await waitFor(() => invalid.readyState === WebSocket.CLOSED, 'invalid credentials');
        const live = await open(app);
        live.close();
        await waitFor(() => live.readyState === WebSocket.CLOSED, 'normal close');
        await open(app);
    } finally {
        for (const ws of sockets) ws.close();
    }
}

async function checkLocalLimits() {
    const names = ['PC-0', 'PC-1', 'PC-2', 'PC-3'];
    const pending = await Promise.all(names.map(name => pair('', { name }, 200)));
    const denied = await fetch(origin + '/v1/pairings', {
        method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'PC-4' }),
    });
    assert.equal(denied.status, 429);
    assert.deepEqual(await denied.json(), { error: 'rate_limited' });
    assert.ok(Number(denied.headers.get('Retry-After')) > 0);
    for (let i = 0; i < 32; i++) await pair('/exchange', { secret: pending[i % pending.length].secret }, 202);
    const { secret } = pending[0];
    const limited = await fetch(origin + '/v1/pairings/exchange', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret }),
    });
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { error: 'rate_limited' });
    const retry = Number(limited.headers.get('Retry-After'));
    assert.ok(retry > 0 && retry <= 10);
    const exchangeRetryAt = Date.now() + retry * 1000;
    await Promise.all(pending.map(({ code }, i) => client.approvePairing(names[i], code)));

    // Block only the second account so the app can still verify over WSS.
    const second = createLinkClient(origin, () => other);
    holdOther = true;
    const slow = Promise.allSettled(Array.from({ length: 6 }, () => second.devices()));
    try {
        await waitFor(() => held.length === 6, 'HTTP auth saturation', 3500);
        await assert.rejects(client.devices(), { status: 503, code: 'server_busy' });
        let snapshot;
        const stop = client.subscribe(next => { snapshot = next; });
        try {
            await waitFor(() => snapshot, 'WSS during HTTP saturation', 2500);
        } finally {
            stop();
        }
    } finally {
        holdOther = false;
        for (const respond of held.splice(0)) respond();
    }
    const completed = await slow;
    for (const result of completed) assert.equal(result.status, 'fulfilled');
    // The six slow reads and the 503 all count against the same IP before authentication.
    for (let i = completed.length + 1; i < 40; i++) await client.devices();
    let readRetryAt;
    await assert.rejects(client.devices(), error => {
        assert.equal(error.status, 429);
        assert.equal(error.code, 'rate_limited');
        assert.ok(error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 10);
        readRetryAt = Date.now() + error.retryAfterSeconds * 1000;
        return true;
    });
    await assert.rejects(client.command(randomUUID()), { status: 429, code: 'rate_limited' });
    for (let i = 0; i < 16; i++) await rejectedUpgrade(app.access_token);
    await rejectedUpgrade(app.access_token, '/v1/agent', 429);
    await checkSocketSlots();
    await delay(Math.max(0, Math.max(exchangeRetryAt, readRetryAt) - Date.now()));
    const recovered = await Promise.all(pending.map(({ secret }) => pair('/exchange', { secret }, 201)));
    const { devices } = await client.devices();
    assert.equal(devices.length, names.length);
    for (const [i, { device_id }] of recovered.entries()) {
        assert.equal(devices.find(d => d.id === device_id)?.name, names[i]);
    }
    await Promise.all(recovered.map(({ device_id }) => client.revokeDevice(device_id)));
    assert.deepEqual((await client.devices()).devices, []);
    console.log('PASS: four PCs on one IP, shared read quota, HTTP saturation, WSS capacity and slot recovery, pairing recovery');
}

function startSimulator({ agent_token }) {
    return launch('link-windows-agent', ['--simulate'], {
        LINK_AGENT_TOKEN: agent_token, LINK_AGENT_DB: join(scratch, randomUUID() + '.sqlite3'), LINK_ORIGIN: origin,
        ...remote ? {} : { LINK_AGENT_CA: root },
    });
}

async function checkTargeting(name, first, initial, snapshot) {
    // Two devices may have the same display name. Only their IDs distinguish them.
    const { code, secret } = await pair('', { name }, 200);
    await runLauncherTest(client, ['approve', name, code], result => assert.equal(result.approved, true));
    const peer = await pair('/exchange', { secret }, 201);
    const device = initial.device_id;
    const otherId = peer.device_id;
    const online = id => snapshot()?.devices.some(d => d.id === id && d.online);
    const run = async (...args) => {
        const output = [];
        await runLauncherTest(client, args, value => output.push(value));
        return output;
    };
    const records = agent => agent.output.text.split(/\r?\n/).filter(line => line.startsWith('Simulator recorded '))
        .map(line => JSON.parse(line.slice('Simulator recorded '.length)));
    const receipt = command => ({
        command_id: command.id, result: { kind: 'simulated_window_visible', observed_at_ms: command.observed_at_ms },
    });
    try {
        assert.notEqual(device, otherId);
        const second = startSimulator(peer);
        await waitFor(() => online(device) && online(otherId), 'both simulators online');
        const [devices] = await run('list');
        for (const id of [device, otherId]) {
            assert.ok(devices.some(d => d.id === id && d.name === name && d.online));
        }
        const output = await run('open', otherId);
        const key = output[0].request_key;
        const completed = output.at(-1);
        assert.equal(completed.device_id, otherId);
        assert.equal(completed.outcome, 'simulated_window_visible');
        assert.ok(completed.observed_at_ms > 0);
        assert.deepEqual((await run('open', otherId, key)).at(-1), completed);
        assert.deepEqual((await run('result', completed.id)).at(-1), completed);
        await assert.rejects(run('open', device, key), { status: 409, code: 'request_key_conflict' });
        const next = (await run('open', device)).at(-1);
        assert.equal(next.device_id, device);
        assert.notEqual(next.id, completed.id);
        assert.notEqual(next.id, initial.id);
        for (const [agent, command] of [[first, next], [second, completed]]) {
            await waitFor(() => agent.output.text.includes('Server acknowledged ' + JSON.stringify(command.id)), 'result ack');
        }
        await stop(second.child);
        await waitFor(() => online(device) && snapshot().devices.some(d => d.id === otherId && !d.online), 'only selected simulator offline');
        await assert.rejects(run('open', otherId), { status: 409, code: 'device_offline' });
        assert.deepEqual((await run('open', otherId, key)).at(-1), completed);
        assert.deepEqual(records(first), [receipt(initial), receipt(next)]);
        assert.deepEqual(records(second), [receipt(completed)]);
    } finally {
        await client.revokeDevice(otherId);
    }
    console.log('PASS: two same-name simulators, targeted delivery, matching receipts, key conflict and offline retry');
}

async function checkLauncher(snapshot) {
    const name = 'Direct-' + randomUUID().slice(0, 8);
    const { code, secret } = await pair('', { name, mode: 'launcher' }, 200);
    await client.approvePairing(name, code);
    const registration = await pair('/exchange', { secret }, 201);
    const id = registration.device_id;
    launcherId = id;
    const current = () => snapshot()?.devices.find(d => d.id === id);
    const dll = fileURLToPath(new URL('../target/dotnet/bin/Launcher/debug/Launcher.dll', import.meta.url));
    const start = () => launch('dotnet', [dll], {
        LINK_DEVICE_ID: id, LINK_AGENT_TOKEN: registration.agent_token, LINK_ORIGIN: origin,
        LINK_JOURNAL_DIR: scratch, ...remote ? {} : { LINK_AGENT_CA: root },
    }, 'dotnet');
    const waitOnline = async ({ child, output }) => {
        await waitFor(() => {
            if (output.error) throw output.error;
            if (child.exitCode !== null) throw new Error(output.text);
            return current()?.online;
        }, 'direct C# WSS').catch(error => { console.error(output.text); throw error; });
    };
    const device = await waitFor(current, 'launcher registration');
    assert.equal(device.mode, 'launcher');
    assert.equal(device.online, false);
    const wrong = startSimulator(registration);
    await waitFor(() => wrong.output.text.includes('connection ended'), 'reject simulator hello');
    await stop(wrong.child);
    assert.equal(current().last_seen_ms, null);
    const launcher = start();
    await waitOnline(launcher);
    const key = randomUUID();
    const command = await client.openLauncher(id, key);
    const acknowledged = 'Server acknowledged ' + command.id;
    await waitFor(() => launcher.output.text.includes(acknowledged), 'launcher ack');
    const result = await waitFor(() => snapshot()?.recent_commands.find(
        c => c.id === command.id && c.state === 'failed'), 'launcher failure snapshot');
    assert.equal(result.outcome, 'occupancy_unknown');
    assert.equal(result.observed_at_ms, null);
    assert.equal(launcher.output.text.split('Received launcher.open').length - 1, 1);
    await stop(launcher.child);
    await waitFor(() => current()?.online === false, 'launcher offline');
    await assert.rejects(client.openLauncher(id, randomUUID()), { status: 409, code: 'device_offline' });
    assert.deepEqual(await client.openLauncher(id, key), result);

    // Restore the on-disk state just before the ack. A fresh process must only replay the result.
    const receipt = join(scratch, id, command.id);
    await rename(receipt + '.done', receipt + '.pending');
    const restarted = start();
    await waitOnline(restarted);
    await waitFor(() => restarted.output.text.includes(acknowledged), 'replayed result ack');
    assert.deepEqual(await client.command(command.id), result);
    assert.ok(!restarted.output.text.includes('Received launcher.open'));
    return async () => {
        await waitOnline(restarted);
        assert.deepEqual(await client.command(command.id), result);
        assert.equal(current().mode, 'launcher');
        const fresh = await client.openLauncher(id, randomUUID());
        await waitFor(() => restarted.output.text.includes('Server acknowledged ' + fresh.id), 'new command ack');
        assert.equal((await client.command(fresh.id)).outcome, 'occupancy_unknown');
        const seen = (await client.devices()).devices.find(d => d.id === id).last_seen_ms;
        await waitFor(() => current()?.last_seen_ms > seen, 'idle launcher heartbeat', 25000);
        await client.revokeDevice(id);
        launcherId = undefined;
        await waitFor(() => restarted.child.exitCode === 1 && restarted.output.text.includes('Registration rejected'),
            'launcher stops on 401');
        console.log('PASS: direct C# launcher WSS, mode isolation, safe refusal, replay, heartbeat and revocation');
    };
}

async function wpfLocal() {
    const stop = new AbortController();
    process.on('SIGINT', () => stop.abort());
    process.on('SIGTERM', () => stop.abort());
    const signal = AbortSignal.any([AbortSignal.timeout(15 * 60_000), stop.signal]);
    // Count the launcher's upgrade attempts independently of the device list, which coalesces sessions.
    let attempts = 0;
    const sockets = new Set();
    const counter = net.createServer(socket => {
        const upstream = net.connect(Number(port), host);
        sockets.add(socket);
        console.log('런처 연결 시도 누적 %d · 현재 연결 %d', ++attempts, sockets.size);
        socket.on('error', () => socket.destroy());
        upstream.on('error', () => upstream.destroy());
        upstream.on('close', () => socket.destroy());
        socket.on('close', () => {
            upstream.destroy();
            sockets.delete(socket);
            console.log('런처 연결 종료 · 현재 연결 %d', sockets.size);
        });
        socket.pipe(upstream).pipe(socket);
    });
    const input = createInterface({ input: process.stdin, terminal: false });
    input.once('line', () => stop.abort());
    try {
        const counterPort = await listen(counter);
        await localTLS('\n\treverse_proxy /v1/agent 127.0.0.1:' + counterPort);
        client = createLinkClient(origin, () => app);
        assert.deepEqual((await client.devices()).devices, []);
        const { consoleServer } = await import('./console/server.mjs');
        const page = consoleServer(client);
        const pagePort = await listen(page);
        console.log('로컬 시험 페이지 http://127.0.0.1:%d/ · Enter 또는 15분 후 종료', pagePort);
        console.log('시험 런처 전용 PowerShell에서 다음 두 줄을 설정한 뒤 런처를 시작하세요.');
        console.log("$env:UNEEKOR_LINK_TEST_ORIGIN = '%s'", origin);
        console.log("$env:LINK_AGENT_CA = '%s'", root.replaceAll("'", "''"));
        console.log("최소화·최대화, 장비와 GameDay까지 시험하려면 시작 전에 추가로 설정하세요.");
        console.log("$env:UNEEKOR_LINK_CONTROLS = '1'");
        if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        page.close();
        page.closeAllConnections();
        // This server uses a fresh, local-only database for each run.
        for (const pc of (await client.devices()).devices) await client.revokeDevice(pc.id);
        assert.deepEqual((await client.devices()).devices, []);
        console.log('로컬 시험 등록 정리 완료');
    } finally {
        input.close();
        counter.close();
        for (const socket of sockets) socket.destroy();
    }
}

async function smoke() {
    if (remote) {
        origin = process.env.LINK_ORIGIN;
        assert.ok(origin && new URL(origin).protocol === 'https:' && new URL(origin).origin === origin);
        app.access_token = process.env.LINK_ACCESS_TOKEN;
        app.client_id = process.env.LINK_CLIENT_ID;
        assert.ok(app.access_token && app.client_id);
    } else {
        await localTLS();
    }
    client = createLinkClient(origin, () => app);
    if (!remote) {
        await checkLocalSessions();
        await stop(server.child);
        await startServer();
        await checkLocalLimits();
        await stop(server.child);
        await startServer();
    }
    await client.devices();
    const name = 'Simulator-' + randomUUID().slice(0, 8);
    const { code, secret } = await pair('', { name }, 200);
    await pair('/exchange', { secret }, 202);
    if (!remote) {
        await assert.rejects(createLinkClient(origin, () => app.access_token).devices(), { status: 401 });
        await assert.rejects(createLinkClient(origin, () => ({ ...app, client_id: other.client_id })).devices(), { status: 401 });
        await assert.rejects(client.approvePairing('wrong', code), { status: 404 });
        await rejectedUpgrade(app.access_token);
    }
    await runLauncherTest(client, ['approve', name, code], result => assert.equal(result.approved, true));
    registered = await pair('/exchange', { secret }, 201);
    const { device_id: device, agent_token: token } = registered;
    await pair('/exchange', { secret }, 404);
    let snapshot, disconnected = false;
    const subscribe = () => client.subscribe(next => { snapshot = next; }, state => {
        if (state === 'disconnected') {
            disconnected = true;
            snapshot = undefined;
        }
    });
    unsubscribe = subscribe();
    await waitFor(() => snapshot?.devices.some(d => d.id === device), 'initial WSS app snapshot');
    const agent = startSimulator(registered);
    const online = () => snapshot?.devices.find(d => d.id === device && d.online);
    await waitFor(() => {
        if (agent.output.error) throw agent.output.error;
        if (agent.child.exitCode !== null) throw new Error(agent.output.text);
        return online();
    }, 'WSS agent').catch(error => { console.error(agent.output.text); throw error; });
    const key = randomUUID();
    const command = await client.openLauncher(device, key);
    const result = () => snapshot?.recent_commands.find(c => c.id === command.id && c.state === 'succeeded');
    const observed = await waitFor(result, 'WSS result');
    assert.equal(observed.outcome, 'simulated_window_visible');
    assert.ok(observed.observed_at_ms > 0);
    if (!remote || process.argv.includes('--two-pcs')) {
        await checkTargeting(name, agent, observed, () => snapshot);
    }
    const verifyLauncher = process.argv.includes('--launcher') ? await checkLauncher(() => snapshot) : undefined;
    if (!remote) {
        assert.deepEqual(await createLinkClient(origin, () => launcher).command(command.id), observed);
        const second = createLinkClient(origin, () => other);
        let secondSnapshot;
        otherUnsubscribe = second.subscribe(next => { secondSnapshot = next; });
        assert.deepEqual(await waitFor(() => secondSnapshot, 'second account'), { devices: [], recent_commands: [] });
        await assert.rejects(second.command(command.id), { status: 404 });
        await assert.rejects(second.openLauncher(device, key), { status: 404 });
        await assert.rejects(second.revokeDevice(device), { status: 404 });
        for (let i = 0; i < 5; i++) {
            await assert.rejects(second.approvePairing(name, code), { status: 404 });
        }
        await assert.rejects(second.approvePairing(name, code), error => {
            assert.equal(error.status, 429);
            assert.equal(error.code, 'pairing_limit');
            return error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 300;
        });
        disconnected = false;
        await stop(server.child);
        await waitFor(() => disconnected, 'disconnect');
        snapshot = undefined;
        const ext = process.platform === 'win32' ? '.exe' : '';
        const release = fileURLToPath(new URL('../target/release/link-server' + ext, import.meta.url));
        await startServer(process.argv.includes('--replace') ? release : undefined);
    } else if (waitRestart) {
        disconnected = false;
        console.log('Restart the test link-server now. Waiting for WSS disconnect (180 s).');
        await waitFor(() => disconnected, 'remote restart disconnect', 180000);
    } else {
        unsubscribe();
        snapshot = undefined;
        unsubscribe = subscribe();
    }
    await waitFor(() => online() && result(), 'reconnect', waitRestart ? 90000 : 15000);
    await verifyLauncher?.();
    assert.deepEqual(result(), observed);
    assert.deepEqual(await client.openLauncher(device, key), observed);
    assert.deepEqual(await client.command(command.id), observed);
    if (waitRestart || !remote) {
        const fresh = await client.openLauncher(device, randomUUID());
        assert.notEqual(fresh.id, command.id);
        await waitFor(() => snapshot?.recent_commands.some(c => c.id === fresh.id &&
            c.state === 'succeeded' && c.outcome === 'simulated_window_visible'), 'new command after restart');
        console.log('Recovered command and completed new command', command.id, fresh.id);
    }
    await client.revokeDevice(device);
    registered = undefined;
    await waitFor(() => snapshot && !snapshot.devices.some(d => d.id === device), 'revocation');
    await waitFor(() => agent.child.exitCode !== null && agent.output.text.includes('credential rejected'), 'agent disconnect and rejected retry');
    await rejectedUpgrade(token);
    await assert.rejects(client.openLauncher(device, randomUUID()), { status: 404 });
    assert.deepEqual(await client.command(command.id), observed);
    if (!remote) {
        disconnected = false;
        rejected.set(app.access_token, 'error-expired-access-token');
        await assert.rejects(client.devices(), { status: 401 });
        await waitFor(() => disconnected, 'revalidation of revoked app session', 40000);
    }
    console.log('PASS: ' + (remote ? 'remote HTTPS' : 'local Caddy HTTPS, mock accounts, isolation, server restart') +
        ', pairing, WSS simulator, result, reconnect, revocation');
}

try {
    if (selection) {
        assert.equal(process.argv.length, 3, 'selection tests are local only');
        await localTLS();
        const secondPhone = { access_token: randomUUID(), client_id: randomUUID() };
        accounts.set(secondPhone.access_token, secondPhone.client_id);
        const newLogin = { ...app, access_token: randomUUID() };
        accounts.set(newLogin.access_token, newLogin.client_id);
        const { checkSelection } = await import('./account-qr/selection.mjs');
        await checkSelection(origin, app, secondPhone, other, newLogin, async () => {
            await stop(server.child);
            await startServer();
        });
    } else if (seoul) {
        assert.equal(process.argv.length, 3, 'Seoul admin checks are local only');
        await localTLS();
        const { checkSeoul } = await import('./account-qr/admin-seoul.mjs');
        await checkSeoul({ app, other, keyFile, endpoint: 'https://' + host + ':' + authServer.address().port + '/v2/accounts/info' });
    } else if (deployments) {
        const confirmationExpiry = !admin?.preview && process.argv[4] === '--confirmation-expiry';
        const fullConfirmation = confirmationExpiry && process.argv[5] === '--full-confirmation';
        const holdAckThroughTimeout = fullConfirmation && process.argv[6] === '--hold-ack-through-timeout';
        const disconnectAt = confirmationExpiry && new Map([
            ['--disconnect-result', 'finished'], ['--disconnect-ack', 'result_ack'],
            ['--long-disconnect', 'long'], ['--short-disconnect', 'short'],
        ]).get(process.argv[fullConfirmation ? 6 : 5]);
        const releaseMode = disconnectAt === 'short' && new Map([
            ['--lose-release-reply', 'truncated'], ['--fail-release-request', 'unavailable'],
            ['--restart-after-release-failure', 'restart'],
        ]).get(process.argv[7]);
        assert.ok(!noResultDelay || fullConfirmation, '--no-result-delay requires --full-confirmation');
        const expectedArgs = 4 + Number(confirmationExpiry) + Number(fullConfirmation) + Number(holdAckThroughTimeout) + Number(noResultDelay)
            + Number(!!disconnectAt) + Number(!!releaseMode);
        assert.ok(admin && process.argv.length === expectedArgs,
            'Expected --deployments --admin [--confirmation-expiry [--full-confirmation] [--disconnect-result | --disconnect-ack | --no-result-delay | --hold-ack-through-timeout | --long-disconnect | --short-disconnect [--lose-release-reply | --fail-release-request | --restart-after-release-failure]]] or --admin-preview');
        assert.ok(fullConfirmation || !['long', 'short'].includes(disconnectAt),
            '--long-disconnect and --short-disconnect require --full-confirmation');
        assert.ok(!fullConfirmation || !process.env.LINK_TEST_RELEASE, '--full-confirmation requires the standalone Debug updater');
        const { prepareDeployments, checkDeployments, deploymentRelay } = await import('./account-qr/deployments.mjs');
        await prepareDeployments(admin);
        let relay;
        try {
            await localTLS(admin.preview ? '' : async port => {
                relay = await deploymentRelay(port, noResultDelay);
                return relay.route;
            });
            await checkDeployments({ origin, app, admin, relay, confirmationExpiry, fullConfirmation, holdAckThroughTimeout, noResultDelay, disconnectAt, releaseMode,
                owner: createLinkClient(origin, () => app),
                restart: async whileOffline => {
                    await stop(server.child);
                    await whileOffline?.();
                    await startServer();
                } });
        } finally { relay?.close(); }
    } else if (virtualPc) {
        assert.ok(admin && process.argv.length === 4, 'Expected --virtual-pc --admin or --virtual-pc --admin-preview');
        await localTLS();
        const { createVirtualTrial } = await import('./account-qr/virtual-pc.mjs');
        const { diagnostics } = await import('./account-qr/admin.mjs');
        const tools = diagnostics(admin, origin);
        virtualTrial = await createVirtualTrial({ origin, app, other, mail });
        if (admin.preview) await tools.preview();
        else {
            const { checkVirtualPc } = await import('./account-qr/admin-virtual-pc.mjs');
            await checkVirtualPc({ origin, admin, app, other, launcher, tools, trial: virtualTrial });
        }
    } else if (process.argv[2] === '--shared-agent' && process.argv[3] === '--update') {
        const focus = process.argv[4];
        assert.equal(process.argv.length, 4 + Number(['--activity', '--commands'].includes(focus)), 'Agent update tests are local only');
        const { startRelay, checkUpdate } = await import('./account-qr/agent-update.mjs');
        let relay;
        updateTrial = true;
        try {
            await localTLS(async port => {
                relay = await startRelay(port);
                return relay.route;
            });
            await checkUpdate({ origin, app, relay, focus, owner: createLinkClient(origin, () => app),
                restart: async (whileOffline, { reservations = true } = {}) => {
                    await stop(server.child);
                    await whileOffline?.();
                    updateTrial = reservations;
                    await startServer();
                } });
        } finally {
            relay?.close();
        }
    } else if (sharedPc) {
        const autoSetup = ['--shared-pc', '--shared-agent', '--shared-wpf', '--controllers'].includes(process.argv[2]) && process.argv[3] === '--auto-setup';
        const games = ['--shared-pc', '--shared-agent', '--shared-wpf'].includes(process.argv[2]) && process.argv.at(-1) === '--game-start';
        const changeKey = admin?.reset || admin?.phoneReset || admin?.memberReset || admin?.accountReset || admin?.trialReset;
        const webSnapshot = gameUpdate && process.argv[remoteUpdater || android ? 5 : 4] === '--web-snapshot';
        const gameOptions = Number(webSnapshot) + Number(!!android || remoteUpdater);
        if (gameUpdate) assert.equal(process.argv.length, 4 + gameOptions);
        assert.equal(process.argv.length, 3 + Number(autoSetup) + Number(games) + Number(!!admin) +
            Number(!!changeKey) + Number(gameUpdate) + gameOptions,
            'PC sharing tests are local only');
        assert.ok(!admin || !remote);
        await localTLS();
        const { checkSharedPc } = sharedWpf
            ? await import('./account-qr/shared-wpf.mjs')
            : await import('./account-qr/shared-pc.mjs');
        const sharedAccounts = { app, other, launcher, rejected, gameUpdate,
            android: android && { ...android, transferControls, port: authServer.address().port } };
        if (sharedKit) {
            const directory = process.env.LINK_SHARED_PC_KIT;
            assert.ok(directory && isAbsolute(directory), 'Set LINK_SHARED_PC_KIT to the extracted test kit');
            const { startKit } = await import('./shared-pc/server.mjs');
            const state = join(scratch, 'Uneekor', 'LinkSharedPc');
            const boot = () => startKit(directory, state, {
                ca: root, key: apiKey, endpoint: 'https://' + host + ':' + authServer.address().port + '/accounts/info',
            });
            let kit = await boot();
            const ca = await readFile(kit.agentCa);
            await checkSharedPc({ ...sharedAccounts, ...kit, directory, restart: async whileOffline => {
                await stop(kit.proxy.child);
                await stop(kit.server.child);
                await whileOffline?.();
                kit = await boot();
                assert.deepEqual(await readFile(kit.agentCa), ca);
            } });
        } else {
            const signedInAgain = { ...other, access_token: randomUUID() };
            accounts.set(signedInAgain.access_token, signedInAgain.client_id);
            await checkSharedPc({ origin, ...sharedAccounts, signedInAgain, mail, admin, restart: async (whileOffline, { windowControlsOnly, disableAdmin, enableGameTrial = gameUpdate } = {}) => {
                await stop(server.child);
                await whileOffline?.();
                await startServer(undefined, windowControlsOnly, disableAdmin ? null : admin, enableGameTrial);
            } });
        }
    } else if (wpfFirstPc) {
        assert.equal(process.argv.length, 3, '--wpf-first-pc is local only');
        await localTLS();
        const refreshed = randomUUID();
        accounts.set(refreshed, launcher.client_id);
        const test = launch('Verify', [], {
            UNEEKOR_LINK_TEST_ORIGIN: '', UNEEKOR_LINK_FIRST_PC_ORIGIN: origin, UNEEKOR_LINK_FIRST_PC_CA: root,
            UNEEKOR_LINK_CONTROLS: '1',
            LINK_PC: launcher.access_token, LINK_PC_ID: launcher.client_id, LINK_REFRESHED: refreshed,
            LINK_PHONE: app.access_token, LINK_PHONE_ID: app.client_id,
            LINK_OTHER: other.access_token, LINK_OTHER_ID: other.client_id,
        }, fileURLToPath(new URL('../target/wpf-test/bin/Verify/debug/Verify.exe', import.meta.url)));
        await waitFor(() => {
            if (test.output.error) throw test.output.error;
            return test.child.exitCode !== null;
        }, 'WPF registration', 90000);
        assert.equal(test.child.exitCode, 0, test.output.text);
        console.log('PASS: WPF QR, cancellation, owner switch, credential recovery, WSS controls and simulated results');
    } else if (firstPc) {
        assert.equal(process.argv.length, 3, '--first-pc is local only');
        const { checkFirstPc } = await import('./account-qr/first-pc.mjs');
        await localTLS();
        await checkFirstPc({ origin, app, launcher, other, rejected, restart: async () => {
            await stop(server.child);
            await startServer();
        } });
    } else if (process.argv.includes('--wpf-local')) {
        assert.equal(process.argv.length, 3, '--wpf-local은 다른 옵션과 함께 사용할 수 없습니다.');
        await wpfLocal();
    } else {
        await smoke();
    }
} finally {
    virtualTrial?.close();
    unsubscribe?.();
    otherUnsubscribe?.();
    if (launcherId) await client.revokeDevice(launcherId).catch(() => console.error('Revoke test launcher', launcherId));
    if (registered) await client.revokeDevice(registered.device_id).catch(() => console.error('Revoke test device', registered.device_id));
    authServer?.close();
    authServer?.closeAllConnections();
    await cleanup();
}
