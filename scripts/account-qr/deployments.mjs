import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, open, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { json } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { makeCatalog } from '../sign-agent-catalog.mjs';
import { host as loopback, listen } from '../local-tls.mjs';
import { checkAdmission } from './agent-reservation.mjs';
import { confirmationDeadline } from './agent-reservation-recovery.mjs';
import { attachAgentSockets, prepareProfile } from './agent-update.mjs';
import { Launcher, startLauncher } from './shared-agent.mjs';

// Observe the first full report and interleave a real Admin change just before the final permit.
export async function deploymentRelay(port, noResultDelay = false) {
    const checks = [], transitions = [];
    let beforePermit, stall, beforeReserve, beforeRelease, reservationFailure;
    function pauseUntilResumed(res, pause) {
        return new Promise(resolve => {
            res.once('close', resolve);
            pause(resolve);
        });
    }
    async function forward(req, res) {
        if (req.method === 'GET' && req.url === '/v1/pc/updates/A') {
            const response = await fetch('http://' + loopback + ':' + port + req.url, {
                redirect: 'error', headers: { 'x-forwarded-for': loopback, authorization: req.headers.authorization },
            });
            const bytes = Buffer.from(await response.arrayBuffer());
            res.writeHead(response.status, { 'content-length': bytes.length });
            if (!stall || !response.ok) return res.end(bytes);
            const pause = stall;
            stall = undefined;
            // Send a partial package so the updater is still reading when the command finishes.
            const split = Math.floor(bytes.length / 2);
            res.write(bytes.subarray(0, split));
            await pauseUntilResumed(res, pause);
            if (!res.destroyed) res.end(bytes.subarray(split));
            return;
        }
        const url = new URL(req.url, 'http://' + loopback + ':' + port);
        if (url.host !== loopback + ':' + port || req.method !== 'POST' ||
            !['/v1/pc/updates','/v1/pc/transition'].includes(url.pathname)) return res.writeHead(404).end();
        const body = await json(req);
        const check = body.state && !url.search && {
            device: body.device_id, at: Date.now(), phase: body.state, revision: body.revision, running: body.running,
        };
        if (check) checks.push(check);
        const transition = body.request && { ...body.request, revision: body.revision, release: body.release };
        if (transition) transitions.push(transition);
        if (transition?.operation === 'reserve') {
            const failure = reservationFailure;
            reservationFailure = undefined;
            if (failure === 'refused') return res.writeHead(409).end('{"error":"command_in_progress"}');
            if (failure === 'truncated') return res.writeHead(200, { 'content-type': 'application/json' }).end('{');
            // Keep command admission open until the server has saved B's result.
            if (beforeReserve) {
                const pause = beforeReserve;
                beforeReserve = undefined;
                await pauseUntilResumed(res, pause);
                if (res.destroyed) return;
            }
        }
        if (transition?.operation === 'stopped' && beforePermit) {
            const change = beforePermit;
            beforePermit = undefined;
            await change();
        }
        const release = transition?.operation === 'release' && beforeRelease;
        if (release) {
            beforeRelease = undefined;
            await pauseUntilResumed(res, release.pause);
            if (res.destroyed) return;
            if (release.failure === 'unavailable') {
                Object.assign(transition, { status: 503, error: 'unavailable' });
                return res.writeHead(503, { 'content-type': 'application/json' }).end('{"error":"unavailable"}');
            }
        }
        const response = await fetch(url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
            headers: { 'x-forwarded-for': loopback, authorization: req.headers.authorization,
                'content-type': 'application/json' }, body: JSON.stringify(body),
        });
        const raw = await response.text();
        if (check && response.ok) check.online = JSON.parse(raw).online;
        if (transition) {
            const reply = JSON.parse(raw);
            Object.assign(transition, { status: response.status, granted: reply.ticket, error: reply.error });
        }
        // Record the server's complete reply before corrupting only the selected response.
        res.writeHead(response.status, { 'content-type': 'application/json' });
        res.end(release?.failure === 'truncated' && response.ok ? raw.slice(0, 1) : raw);
    }
    const server = createServer((req, res) => forward(req, res).catch(error => {
        console.error('Deployment relay failed', error.message);
        res.destroy();
    }));
    const notices = [], heartbeats = [];
    const delivery = new Map();
    const agents = attachAgentSockets(server, port, (device, frame) => {
        if (frame.type === 'policy_changed') notices.push({ device, revision: frame.revision });
        if (frame.type === 'heartbeat_ack') heartbeats.push(device);
        if (noResultDelay && (frame.type === 'finished' || frame.type === 'result_ack')) {
            const times = delivery.get(frame.command_id) ?? {};
            times[frame.type] = Date.now();
            delivery.set(frame.command_id, times);
        }
    }, noResultDelay ? 7 : 6);
    const upstream = loopback + ':' + await listen(server);
    return {
        route: '\n\t@policy {\n\t\tmethod POST\n\t\tpath /v1/pc/updates /v1/pc/transition\n\t}\n\treverse_proxy @policy ' + upstream +
            '\n\treverse_proxy /v1/pc/updates/A ' + upstream + '\n\treverse_proxy /v1/agent ' + upstream,
        checks, transitions, agents, notices, heartbeats, delivery,
        get reservations() { return transitions.filter(t => t.operation === 'reserve').map(t => t.revision); },
        get permits() {
            return transitions.filter(t => t.operation === 'stopped')
                .map(({ revision, status, error }) => ({ revision, status, error }));
        },
        interrupt(change) { beforePermit = change; },
        stallDownload(callback) { stall = callback; },
        stallReservation(callback) { beforeReserve = callback; },
        stallRelease(pause, failure) { beforeRelease = { pause, failure }; },
        failNextReservation(failure) { reservationFailure = failure; },
        close() { agents.close(); },
    };
}

export async function prepareDeployments(admin) {
    const operators = [];
    for (const role of ['dev', 'qa', 'recovery']) {
        const token_file = role + '.key';
        admin[role] = randomBytes(32).toString('hex');
        operators.push({ role, name: 'test-' + role, token_file });
        await writeFile(join(scratch, token_file), admin[role], { mode: 0o600 });
    }
    admin.operators = join(scratch, 'operators.json');
    await writeFile(admin.operators, JSON.stringify(operators));
    for (const id of ['A', 'B']) {
        await copyFile(join(process.env.LINK_TEST_ARTIFACTS, id, 'UneekorLinkAgent.exe'), join(scratch, id + '.exe'));
    }
    // A signed but unlaunchable fixture exercises automatic restoration on a Windows startup failure.
    await writeFile(join(scratch, 'Broken.exe'), 'This is not a Windows executable.');
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const catalog = await makeCatalog(scratch, privateKey, Date.now() + 7200000, ['A', 'B', 'Broken']);
    admin.catalog = join(scratch, 'catalog.json');
    admin.publicKey = catalog.public_key;
}

async function browserCheck(admin, base, legacyServer) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1370, height: 890 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        for (const key of [admin.token, admin.dev]) {
            await page.fill('#key', key);
            await page.click('#login button');
            await page.locator('#release-list .release-card').first().waitFor();
            if (key === admin.token) {
                assert.equal(await page.locator('#release-list .actions button').count(), 0);
                // Change only the displayed report age, keeping the real PC online and on target.
                let age = 30 * 60000 + 1;
                const ageReport = async route => {
                    const response = await route.fetch();
                    const data = await response.json();
                    data.devices[0].at_ms = data.now_ms - age;
                    await route.fulfill({ response, json: data });
                };
                await page.route('**/deployments', ageReport);
                await page.click('#release-refresh');
                await page.getByText('정상 확인 0 / 1대', { exact: false }).waitFor();
                age -= 1;
                await page.click('#release-refresh');
                await page.getByText('정상 확인 1 / 1대', { exact: false }).waitFor();
                await page.unroute('**/deployments', ageReport);
                console.log('PASS: Admin counts an online verified report at 30 minutes, excludes it 1 ms later');
                await page.click('#logout');
            }
        }
        await page.getByRole('button', { name: '배포', exact: true }).click();
        await page.selectOption('#release-id', 'B');
        const attempts = [];
        if (!legacyServer) {
            assert.equal(await page.inputValue('#release-kind'), 'normal');
            assert.equal(await page.textContent('#release-apply'), 'DEV 일반 배포 확정');
            await page.selectOption('#release-kind', 'required');
            assert.equal(await page.textContent('#release-caption'), 'DEV 필수 배포');
            assert.equal(await page.textContent('#release-apply'), 'DEV 필수 배포 확정');
            assert.match(await page.textContent('#release-scope'), /교체를 보류/);
            // Lose the first response after the change has been committed.
            await page.route('**/deployments', async route => {
                if (route.request().method() !== 'POST') return route.continue();
                attempts.push(route.request().postDataJSON());
                if (attempts.length > 1) return route.continue();
                await route.fetch();
                await route.abort();
            });
        }
        await page.fill('#release-reason', 'browser smoke');
        await page.click('#release-apply');
        if (!legacyServer) {
            await page.getByText('같은 요청으로 확인', { exact: true }).waitFor();
            assert.ok(await page.isDisabled('#release-kind'));
            await page.click('#release-apply');
        }
        await page.getByText(/요청을 기록했습니다/).waitFor();
        await page.getByText('browser smoke', { exact: true }).waitFor();
        if (!legacyServer) {
            assert.equal(attempts.length, 2);
            assert.equal(attempts[0].required, true);
            assert.deepEqual(attempts[0], attempts[1]);
            assert.match(await page.textContent('#release-message'), /DEV 필수 배포.*#2/);
            assert.equal(await page.locator('.release-label').first().textContent(), 'B · 필수 배포');
            const tables = page.locator('.release-table');
            assert.match(await tables.first().innerText(), /필수 배포/);
            assert.match(await tables.last().innerText(), /필수 배포[\s\S]*일반 배포/);
        }
        if (process.env.LINK_DEPLOYMENT_SCREENSHOT) await page.screenshot({ path: process.env.LINK_DEPLOYMENT_SCREENSHOT });
        await page.setViewportSize({ width: 390, height: 840 });
        assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
        assert.deepEqual(errors, []);
        console.log('PASS: browser roles, deployment preview, confirmation, history and narrow layout');
    } finally { await browser.close(); }
}

function stopProfile(config) {
    // Signal only the exact temporary profile used by this run.
    const suffix = createHash('sha256').update(config.toUpperCase()).digest('hex').toUpperCase();
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "try { $event = [Threading.EventWaitHandle]::OpenExisting('Local\\Uneekor.Link.Restart." + suffix +
        "'); [void]$event.Set(); $event.Dispose() } catch [Threading.WaitHandleCannotBeOpenedException] { exit 0 }"], { windowsHide: true });
}

async function checkWatcherStart(child, running, finished) {
    // Read Windows' creation time after the first policy request, without blocking the relay.
    assert.ok(Number.isSafeInteger(child.pid) && child.pid > 0 && child.exitCode === null);
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command',
        `([DateTimeOffset](Get-Process -Id ${child.pid} -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds()`],
        { windowsHide: true, timeout: 10000 });
    const created = Number(stdout);
    const started = running.updated_at_ms;
    assert.ok(Number.isSafeInteger(started) && started >= running.created_at_ms);
    assert.ok(Number.isSafeInteger(created) && Number.isSafeInteger(finished));
    assert.ok(started <= created && created < finished,
        `Expected running ${started} <= watcher ${created} < finished ${finished} for ${running.id}`);
    console.log('PASS: v7', running.id, 'running', started, 'watcher PID', child.pid, 'created', created,
        'finished', finished, 'gaps', created - started + 'ms,', finished - created + 'ms');
}

async function locked(folder, name) {
    try {
        const lock = await open(join(folder, name), 'r+');
        await lock.close();
        return false;
    } catch (error) {
        if (error.code === 'EBUSY') return true;
        throw error;
    }
}

export async function checkDeployments({ origin, app, owner, admin, restart, relay,
    confirmationExpiry, fullConfirmation, holdAckThroughTimeout, noResultDelay, disconnectAt, releaseMode }) {
    const profile = await prepareProfile(origin, 'managed');
    const { folder, env, Agent, config } = profile;
    const base = () => 'http://127.0.0.1:' + admin.port;
    const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
    const updater = resolve(process.env.LINK_TEST_UPDATER);
    const legacyServer = process.env.LINK_TEST_PREVIOUS_SERVER === '1';
    await writeFile(join(folder, 'updater.json'), JSON.stringify({
        Origin: origin + '/', Channel: 'DEV', PublicKey: admin.publicKey,
    }));
    await writeFile(join(folder, 'count-actions'), '');
    const agent = launch('trial-agent', ['--run'], env, Agent);
    const http = async (key, change, expected = 200) => {
        const response = await fetch(base() + '/deployments', {
            headers: { Authorization: 'LinkAdmin ' + key, 'Content-Type': 'application/json' },
            method: change ? 'POST' : 'GET', body: JSON.stringify(change),
        });
        assert.equal(response.status, expected, 'deployment response ' + (change?.action ?? 'view'));
        if (expected === 200) return response.json();
    };
    const view = () => http(admin.token);
    const run = async (expected, exit = 0, pcProfile = profile, channel = 'DEV', binary = updater) => {
        const proc = launch('link-updater', ['--once'], pcProfile.env, binary);
        const [code] = await once(proc.child, 'exit');
        await delay(100);
        const result = proc.output.text.trim();
        if (!expected) return console.log('Agent', result);
        assert.equal(code, exit, result);
        assert.equal(result, expected);
        const pc = (await view()).devices.find(d => d.channel === channel);
        assert.equal(pc.state, expected);
        console.log('PASS: managed Agent', expected, pc.running, 'target', pc.target);
        return pc;
    };
    const readReceipt = async path => JSON.parse(await readFile(path, 'utf8'));
    async function checkRefresh(pc, deviceId) {
        const path = join(pc.folder, 'update-' + deviceId + '.json');
        const before = await readReceipt(path);
        const prior = (await view()).devices.find(d => d.device_id === deviceId);
        const login = launch('status-updater', ['--watch'], pc.env, updater);
        try {
            await waitFor(() => login.output.text.includes('reported'), 'status only on early login');
            const after = await readReceipt(path);
            assert.deepEqual(after, { ...before, Counter: before.Counter + 1 });
            const current = (await view()).devices.find(d => d.device_id === deviceId);
            assert.ok(current.at_ms > prior.at_ms);
            assert.deepEqual(current, { ...prior, at_ms: current.at_ms });
            console.log('PASS: login refreshed only the report timestamp and counter', current.channel, current.state);
        } finally { await stop(login.child); }
    }
    try {
        const registration = launch('register-updater', ['--watch'], env, updater);
        let host, token;
        try {
            await waitFor(() => registration.output.text.includes('unregistered'), 'waiting for registration');
            ({ host, token } = await startLauncher({ ...profile, agent }, 'owner', app));
            await waitFor(() => registration.output.text.includes('ready'), 'initial check after QR registration', 20000);
            assert.deepEqual(registration.output.text.trim().split(/\s+/), ['unregistered', 'ready']);
            console.log('PASS: watcher detected registration before the one-minute retry');
        } finally { await stop(registration.child); }
        const id = await waitFor(async () => (await view()).devices.find(d => d.online)?.device_id, 'managed PC');
        const credentials = join(folder, 'pc.dpapi');
        const profileDigests = () => Promise.all([digest(config), digest(credentials), digest(join(folder, 'updater.json'))]);
        const original = await profileDigests();
        const change = (action, release, revision) => ({
            action, release, revision, request_id: randomUUID(), reason: 'smoke', channel: 'DEV', devices: [id],
        });
        assert.equal((await view()).devices[0].device_id, id);
        // Reserve a fresh read window after QR approval. The PC and owner share the same loopback IP.
        await delay(10500);
        assert.equal((await run('ready')).running, 'A');
        if (admin.preview) {
            await stop(host.child);
            const preview = launch('tray-preview', ['--watch'], { ...env, LINK_TEST_TRAY: 'preview' }, updater);
            const input = createInterface({ input: process.stdin, output: process.stdout });
            console.log('관리자 페이지', base());
            console.log('조회 키 파일', admin.file);
            console.log('DEV 게시 키와 중지·복귀 키는 같은 폴더의 dev.key, recovery.key에 있습니다.');
            console.log('DEV 배포를 확정하면 자동으로 확인합니다. 트레이의 Uneekor Link → 업데이트 확인에서 실행본과 대상을 대조하세요.');
            try {
                while (await input.question('Enter로 즉시 확인 및 적용 · q로 시험 종료 > ') !== 'q') await run();
            } finally {
                input.close();
                await stop(preview.child);
            }
            return;
        }
        const firstKey = randomUUID();
        const opened = await owner.openLauncher(id, firstKey, token);
        const journal = command => readFile(join(folder, id, command.id + '.done'), 'utf8');
        const receipt = await waitFor(() => journal(opened).catch(() => null), 'A acknowledged Open');
        const originalResult = await owner.command(opened.id, token);
        assert.equal(originalResult.outcome, 'window_visible');
        const dev = async () => (await view()).devices.find(d => d.device_id === id);
        const state = join(folder, 'update-' + id + '.json');
        const attempt = join(folder, 'update', 'attempt.json');
        if (confirmationExpiry) {
            await stop(host.child);
            await checkConfirmationExpiry();
            assert.deepEqual(await profileDigests(), original);
            return;
        }
        const first = change('deploy', 'A', 0);
        await http(admin.token, first, 403);
        await http(admin.recovery, first, 403);
        await http(admin.qa, first, 403);
        await http(admin.dev, { ...first, devices: [] }, 409);
        const res = await http(admin.dev, first);
        assert.deepEqual(await http(admin.dev, first), res);
        if (!legacyServer) {
            assert.equal(res.required, false);
            assert.deepEqual(await http(admin.dev, { ...first, required: false }), res);
            await http(admin.dev, { ...first, required: true }, 409);
            await http(admin.token, { ...first, required: true }, 403);
        }
        await http(admin.dev, { ...first, release: 'B' }, 409);
        await checkRefresh(profile, id);
        const due = await readReceipt(state);
        assert.equal(due.Revision, 0, 'heartbeat must not acknowledge a new deployment');
        assert.equal(due.LastCheck.State, 'ready');
        // Miss several periods on this temporary PC, without changing the Windows clock.
        due.LastCheck.AtMs -= 3 * 86400000;
        await writeFile(state, JSON.stringify(due));
        const resumed = Date.now();
        const watcher = launch('watch-updater', ['--watch'], { ...env, LINK_TEST_TRAY: '1' }, updater, 'pipe');
        const probe = !process.env.LINK_TEST_RELEASE;
        async function automatic(revision, expected, observer = watcher) {
            const { history } = await view();
            const saved = history.find(h => h.revision === revision);
            // The first report has no running build. Probe also posts "waiting" while confirming a specific EXE.
            const check = await waitFor(() => relay.checks.find(c =>
                c.device === id && c.phase === 'waiting' && c.running === null && c.at >= saved.at_ms),
                'notification for #' + revision, 30000);
            const elapsed = check.at - saved.at_ms;
            assert.ok(elapsed <= 30000, 'late policy check: ' + elapsed);
            await waitFor(async () => {
                if (observer.output.text.includes('error-')) throw new Error(observer.output.text);
                return relay.checks.some(c => c.device === id && c.phase === expected && c.revision === revision) &&
                    !await locked(folder, 'updater.lock');
            }, 'automatic policy #' + revision, 30000);
            const pc = (await view()).devices.find(d => d.device_id === id);
            assert.deepEqual([pc.revision, pc.state], [revision, expected]);
            console.log('PASS: #' + revision, saved.change.action, 'to full policy check', elapsed + 'ms,', pc.state, pc.running);
            return pc;
        }
        const phasesSince = start => relay.checks.slice(start).filter(c => c.phase !== 'waiting' || c.running === null)
            .map(c => c.phase);
        async function checkConfirmationExpiry() {
            const { agents, transitions, checks } = relay;
            const duringConfirmation = disconnectAt === 'long' || disconnectAt === 'short';
            const restartAfterFailure = releaseMode === 'restart';
            const releaseFailure = restartAfterFailure ? 'unavailable' : releaseMode;
            const failBeforeForward = releaseFailure === 'unavailable';
            const connections = agents.devices.length;
            const a = await digest(profile.source('A')), b = await digest(profile.source('B'));
            const backup = join(folder, 'update', 'previous.exe');
            const watchEnv = fullConfirmation ? { ...env, LINK_TEST_FULL_CONFIRMATION: '1' } : env;
            const watch = () => launch('confirmation-updater', ['--watch'], watchEnv, updater);
            const probes = offset => checks.slice(offset).filter(c =>
                c.device === id && c.running === 'B' && c.phase === 'waiting' && c.revision === revision);
            const waitForProbes = (watcher, offset, count, label, prior = 'reported') => waitFor(() => {
                const output = watcher.output.text.trim();
                if (watcher.child.exitCode !== null || (output && output !== prior))
                    throw new Error('Updater during ' + label + ': ' + output);
                return probes(offset).filter(c => c.online !== undefined).length >= count;
            }, label, fullConfirmation ? 30000 : 15000);
            let revision, deadline, ticket, waiting;
            const pendingTicket = () => ({ Ticket: ticket, Revision: revision, Release: 'B' });
            const releaseRequest = () => ({ device_id: id, operation: 'release', revision, release: 'B', ticket });
            const expiredRelease = () => ({ ...releaseRequest(), status: 409, granted: undefined, error: 'transition_changed' });
            const firstRelease = () => {
                if (disconnectAt !== 'short') return expiredRelease();
                if (failBeforeForward) return { ...releaseRequest(), status: 503, error: 'unavailable' };
                return { ...releaseRequest(), status: 200, granted: ticket, error: undefined };
            };
            async function startConfirmation(initial) {
                await waitFor(() => initial.output.text.includes('reported'), 'watching A before deployment');
                // The 600ms trial needs B offline until the first probe times out.
                let sent;
                relay.interrupt(() => {
                    if (!fullConfirmation) agents.pauseConnections();
                    sent = Date.now();
                });
                ({ revision } = await http(admin.dev, { ...change('deploy', 'B', 0), required: true }));
                const stopped = await waitFor(() => {
                    const approval = transitions.find(t => t.operation === 'stopped' && t.status);
                    if (!approval && (initial.child.exitCode !== null || initial.output.text.trim() !== 'reported'))
                        throw new Error('Updater before A shutdown approval: ' + initial.output.text.trim());
                    return approval;
                }, 'A shutdown approved', 30000);
                ticket = stopped.ticket;
                assert.deepEqual(transitions.map(t => t.operation), ['reserve', 'check', 'stopped']);
                for (const t of transitions) {
                    assert.deepEqual(t, { device_id: id, operation: t.operation, revision, release: 'B',
                        ticket: t.operation === 'reserve' ? null : ticket, granted: ticket, status: 200, error: undefined });
                }
                deadline = confirmationDeadline(id, ticket);
                assert.ok(deadline >= sent + 180000 && deadline <= Date.now() + 180000);
                if (fullConfirmation) {
                    await waitFor(async () => agents.devices.length > connections && (await dev()).online, 'B online during confirmation');
                    const first = await waitFor(() => probes(0).find(c => c.online), 'first healthy B probe');
                    const offset = checks.indexOf(first);
                    await waitForProbes(initial, offset, 3, 'initial B confirmation');
                    const samples = probes(offset);
                    assert.ok(samples.every(c => c.online), 'B must be healthy before the interruption');
                    assert.ok(samples.at(-1).at - samples[0].at >= 10000, 'expected full 5s probe intervals');
                    assert.equal((await readReceipt(attempt)).Phase, 'Prepared');
                    assert.ok(await locked(folder, 'updater.lock'));
                    assert.equal((await dev()).online, true);
                    if (!duringConfirmation)
                        console.log('PASS: interrupting the watcher during B confirmation with B still online');
                } else {
                    await waitFor(() => initial.output.text.includes('waiting'), 'B waiting for connection', 40000);
                    assert.equal((await readReceipt(attempt)).Phase, 'WaitingForConnection');
                    assert.equal((await dev()).online, false);
                    assert.equal(agents.devices.length, connections);
                }
            }
            const rejected = [];
            const expectedConnections = [id];
            const checkB = async (phase, online = true) => {
                const pc = await dev();
                assert.deepEqual([pc.online, pc.revision, pc.running, pc.state], [online, revision, 'B', phase]);
                assert.ok(await locked(folder, 'agent.lock'));
                assert.deepEqual(agents.devices.slice(connections), expectedConnections, 'B connections');
                assert.equal(await digest(Agent), b);
                assert.equal(await digest(backup), a);
                assert.deepEqual(await owner.openLauncher(id, firstKey, token), originalResult);
                assert.equal(await journal(opened), receipt);
                assert.equal(await readFile(join(folder, 'actions'), 'utf8'), 'Open\n');
            };
            const checkWaiting = async online => {
                await checkB('waiting', online);
                assert.deepEqual(await readReceipt(attempt), waiting);
                assert.deepEqual((await readReceipt(state)).Pending, pendingTicket());
                assert.equal(transitions.length, 3);
                assert.ok(!checks.some(c => c.phase === 'verified'));
            };
            const rejectStatus = async key => {
                await assert.rejects(owner.sendCommand(id, 'launcher.status', key, token),
                    { status: 409, code: 'update_in_progress' });
                const remaining = deadline - Date.now();
                assert.ok(remaining > 0, 'rejection before the original deadline');
                assert.equal(confirmationDeadline(id, ticket), deadline);
                checkAdmission(id, [opened.id], [...rejected, key], agents.frames);
                return remaining;
            };
            const blocked = async (online = true) => {
                const key = randomUUID();
                const remaining = await rejectStatus(key);
                rejected.push(key);
                await checkWaiting(online);
                return remaining;
            };
            async function checkConfirmationDisconnect(watcher) {
                await blocked();
                const lastOnline = probes(0).at(-1);
                const offset = checks.length;
                agents.disconnect(id);
                await waitFor(async () => !(await dev()).online, 'B command socket offline');
                console.log('PASS: B command socket offline during confirmation, watcher still running');
                if (disconnectAt === 'short') return checkShortDisconnect(watcher, offset);
                return checkLongDisconnect(watcher, offset, lastOnline);
            }
            async function checkLongDisconnect(watcher, offset, lastOnline) {
                // The 155s probe budget starts after the server saves the 180s fence.
                const approved = deadline - 180000;
                await delay(Math.max(0, approved + 150000 - Date.now()));
                await checkWaiting(false);
                assert.ok(await locked(folder, 'updater.lock'));
                assert.ok(await locked(join(folder, id), 'session.lock'));
                await waitFor(() => watcher.output.text.includes('waiting'), '155s confirmation timeout', 20000);
                const offline = probes(offset);
                assert.deepEqual(checks.slice(offset), offline);
                assert.ok(offline.length > 0 && offline.every(c => c.online === false),
                    'policy reports must still reach the server');
                // A final "waiting" report alone would hide a stalled policy connection.
                let previous = lastOnline.at;
                for (const sample of offline) {
                    assert.ok(sample.at - previous < 10000, 'missing a 5s policy probe while B is offline');
                    previous = sample.at;
                }
                const elapsed = offline.at(-1).at - approved;
                assert.ok(elapsed >= 155000 && elapsed < 180000, 'timeout before the original fence expires');
                assert.ok(await locked(folder, 'watch.lock'));
                assert.equal(await locked(folder, 'updater.lock'), false);
                waiting = { ...waiting, Phase: 'WaitingForConnection' };
                await checkWaiting(false);
                console.log('PASS:', offline.length, 'offline B reports, WaitingForConnection after', elapsed + 'ms, A backup intact');

                await delay(Math.max(0, deadline - Date.now() - 1500));
                const remaining = await blocked(false);
                await delay(Math.max(0, deadline - Date.now() + 100));
                const key = randomUUID();
                const submit = () => owner.sendCommand(id, 'launcher.status', key, token);
                await assert.rejects(submit(), { status: 409, code: 'device_offline' });
                checkAdmission(id, [opened.id], [...rejected, key], agents.frames);
                await checkWaiting(false);
                const retry = checks.length;
                expectedConnections.push(id);
                agents.resume();
                await waitFor(async () => agents.devices.length === connections + 2 && (await dev()).online,
                    'B reconnect after fence expiry', 25000);
                const connected = Date.now();
                const status = await checkReconnectedStatus(submit);
                assert.ok(status.result.created_at_ms >= deadline);
                await checkWaiting();
                console.log('PASS: blocked', remaining + 'ms before expiry, then device_offline, B reconnected',
                    connected - deadline + 'ms after expiry and completed the same key');

                const first = await waitFor(() => probes(retry).find(c => c.online), 'automatic B confirmation retry', 75000);
                assert.deepEqual(checks[retry], { device: id, at: checks[retry].at, phase: 'waiting', running: null,
                    revision, online: true });
                assert.equal(checks[retry + 1], first);
                console.log('PASS: watcher resumed B probes after', first.at - connected + 'ms, checking a fresh 120s');
                await checkBeforeCommit(first.at);
                await checkCommit(watcher, retry + 1, first.at, 'first online probe');
                assert.deepEqual(watcher.output.text.trim().split(/\s+/), ['reported', 'waiting', 'verified']);
                return status;
            }
            async function checkShortDisconnect(watcher, offset) {
                await waitForProbes(watcher, offset, 1, 'B reported offline during confirmation');
                assert.equal(checks[offset].online, false);
                expectedConnections.push(id);
                agents.resume();
                const first = await waitFor(() => probes(offset).find(c => c.online), 'B online again in the first probe window');
                const start = checks.indexOf(first);
                const offline = checks.slice(offset, start);
                assert.deepEqual(offline, probes(offset).slice(0, offline.length));
                assert.ok(offline.every(c => c.online === false));
                await checkWaiting();
                assert.ok(await locked(join(folder, id), 'session.lock'));
                console.log('PASS:', offline.length, 'offline B probes, back online after', first.at - offline[0].at + 'ms');

                // Reuse the rejected key across the release or the original server deadline.
                let resume;
                relay.stallRelease(forward => { resume = forward; }, releaseFailure);
                const key = randomUUID();
                await checkBeforeCommit(first.at);
                const forward = await waitFor(() => resume, 'original ticket release');
                let releasing, savedAt;
                try {
                    assert.deepEqual(await readReceipt(attempt), { ...waiting, Phase: 'Committed' });
                    savedAt = (await stat(attempt, { bigint: true })).mtimeNs;
                    assert.deepEqual((await readReceipt(state)).Pending, pendingTicket());
                    await rejectStatus(key);
                    releasing = Date.now();
                } finally { forward(); }
                const afterRelease = await checkCommit(watcher, start, first.at, 'reconnection');
                assert.deepEqual(watcher.output.text.trim().split(/\s+/), ['reported', 'verified']);
                if (restartAfterFailure) return checkReleaseAfterRestart(watcher, key, releasing, afterRelease, savedAt);
                if (failBeforeForward) {
                    await rejectStatus(key);
                    await delay(Math.max(0, deadline - Date.now() - 1500));
                    const remaining = await rejectStatus(key);
                    await checkB('verified');
                    assert.deepEqual(await readReceipt(state), afterRelease);
                    console.log('PASS: 503 kept the original fence, same key blocked', remaining + 'ms before expiry');
                    await delay(Math.max(0, deadline - Date.now() + 100));
                }
                const status = await checkReconnectedStatus(() => owner.sendCommand(id, 'launcher.status', key, token));
                const accepted = status.result.created_at_ms;
                if (failBeforeForward) {
                    assert.ok(accepted >= deadline && accepted < releasing + 60000, 'admission after expiry before retry');
                    console.log('PASS: same key accepted', accepted - deadline + 'ms after expiry, before release retry');
                } else {
                    assert.ok(accepted >= releasing && accepted < deadline, 'release must reopen admission before expiry');
                    console.log('PASS: rejected before release, accepted', accepted - releasing + 'ms after forwarding release,',
                        deadline - accepted + 'ms before expiry');
                }
                if (releaseFailure) await checkReleaseRetry(watcher, releasing, afterRelease, savedAt);
                return status;
            }
            async function checkReleaseAfterRestart(watcher, key, failedAt, afterRelease, savedAt) {
                await rejectStatus(key);
                await checkB('verified');
                await stop(watcher.child);
                assert.equal(await locked(folder, 'watch.lock'), false);
                assert.deepEqual(await readReceipt(state), afterRelease);

                let retry;
                relay.stallRelease(forward => { retry = { at: Date.now(), forward }; });
                const restarted = watch();
                try {
                    await waitFor(() => retry, 'same ticket release after watcher restart', 15000);
                    let forwardedAt;
                    try {
                        assert.deepEqual(transitions.slice(3), [firstRelease(), releaseRequest()]);
                        assert.deepEqual((await readReceipt(state)).Pending, pendingTicket());
                        assert.deepEqual(await readReceipt(attempt), { ...waiting, Phase: 'Committed' });
                        assert.equal((await dev()).online, true);
                        assert.deepEqual(agents.devices.slice(connections), expectedConnections, 'B connections after watcher restart');
                        assert.ok(await locked(join(folder, id), 'session.lock'));
                        assert.equal(await digest(Agent), b);
                        assert.equal(await digest(backup), a);
                        await rejectStatus(key);
                        forwardedAt = Date.now();
                    } finally { retry.forward(); }

                    await waitFor(() => restarted.output.text.includes('verified'), 'verified B after successful release');
                    assert.equal(restarted.output.text.trim(), 'verified');
                    assert.deepEqual(transitions.slice(3), [firstRelease(),
                        { ...releaseRequest(), status: 200, granted: ticket, error: undefined }]);
                    assert.equal(confirmationDeadline(id, ticket), undefined);
                    assert.equal((await readReceipt(state)).Pending, null);
                    assert.equal((await stat(attempt, { bigint: true })).mtimeNs, savedAt);
                    await checkB('verified');

                    const status = await checkReconnectedStatus(() => owner.sendCommand(id, 'launcher.status', key, token));
                    const accepted = status.result.created_at_ms;
                    assert.ok(accepted >= forwardedAt && accepted < deadline, 'admission after release and before original expiry');
                    console.log('PASS: watcher retry', retry.at - failedAt + 'ms after injecting 503, same ticket released with HTTP 200,',
                        'same key accepted', deadline - accepted + 'ms before expiry');
                    return status;
                } finally { await stop(restarted.child); }
            }
            async function checkReleaseRetry(watcher, releasing, afterRelease, savedAt) {
                const offset = checks.length;
                await checkB('verified');
                assert.deepEqual(await readReceipt(state), afterRelease);
                assert.ok(await locked(folder, 'watch.lock'));
                assert.equal(await locked(folder, 'updater.lock'), false);
                console.log('PASS: original ticket still pending on the verified PC after', releaseFailure, 'release');

                // Hold the retry so we can check the persisted ticket before the 409 clears it.
                let retry;
                relay.stallRelease(forward => { retry = { at: Date.now(), forward }; });
                await waitFor(() => retry, 'automatic release retry', 75000);
                const elapsed = retry.at - releasing;
                try {
                    assert.ok(elapsed >= 60000 && elapsed < 75000, 'release retry after ' + elapsed + 'ms');
                    assert.equal(checks.length, offset + 1);
                    const first = checks[offset];
                    assert.deepEqual(first, { device: id, at: first.at, phase: 'waiting', revision, running: null, online: true });
                    assert.ok(first.at - releasing >= 60000, 'policy check before the one-minute retry');
                    assert.deepEqual(await readReceipt(state), { ...afterRelease, Counter: afterRelease.Counter + 1, Retry: true });
                } finally { retry.forward(); }

                await waitFor(() => watcher.output.text.trim().split(/\s+/).length >= 3, 'B report after release retry');
                assert.deepEqual(watcher.output.text.trim().split(/\s+/), ['reported', 'verified', 'verified']);
                assert.deepEqual(transitions.slice(3), [firstRelease(), expiredRelease()]);
                // A successful release deletes the row. Expired rows are pruned on server startup.
                assert.equal(confirmationDeadline(id, ticket), failBeforeForward ? deadline : undefined);
                const reports = checks.slice(offset);
                const samples = probes(offset);
                assert.ok(samples.length >= 2);
                assert.deepEqual(reports.slice(1, -2), samples);
                assert.deepEqual(reports.slice(-2).map(c => c.phase), ['ready', 'verified']);
                assert.ok(reports.slice(1).every(c => c.device === id && c.revision === revision && c.running === 'B' && c.online));
                const after = await readReceipt(state);
                assert.ok(after.LastCheck.AtMs > afterRelease.LastCheck.AtMs);
                assert.deepEqual(after, { ...afterRelease, Counter: afterRelease.Counter + reports.length, Pending: null,
                    LastCheck: { ...afterRelease.LastCheck, AtMs: after.LastCheck.AtMs } });
                // A second verified report must not rewrite the committed swap.
                assert.deepEqual(await readReceipt(attempt), { ...waiting, Phase: 'Committed' });
                assert.equal((await stat(attempt, { bigint: true })).mtimeNs, savedAt);
                await checkB('verified');
                console.log('PASS: same ticket retried after', elapsed + 'ms, 409 transition_changed cleared Pending, B reported again');
            }
            async function checkReconnectedStatus(submit) {
                const status = await submit();
                const saved = await waitFor(() => journal(status).catch(() => null), 'B acknowledged status after reconnect');
                const result = await owner.command(status.id, token);
                assert.deepEqual([result.state, result.outcome, result.observed_at_ms],
                    ['succeeded', 'launcher_stopped', JSON.parse(saved).observed_at_ms]);
                assert.deepEqual(await submit(), result);
                return { submit, result, saved };
            }
            async function checkVerified() {
                await checkRefresh(profile, id);
                await checkB('verified');
                // The relay records incoming requests even if they fail or reuse the same ticket.
                const retries = relay.reservations.slice(initialReservations.length);
                assert.deepEqual(retries, [], 'unexpected reserve requests during recovery');
                console.log('PASS: reserve HTTP requests, initial', initialReservations.length, 'recovery', retries.length);
                assert.equal(transitions.length, releaseFailure ? 5 : 4);
                assert.equal(checks.filter(c => c.phase === 'verified').length, releaseFailure ? 2 : 1);
            }
            const initial = watch();
            let reconnected, initialReservations;
            try {
                await startConfirmation(initial);
                initialReservations = relay.reservations;
                assert.deepEqual(initialReservations, [revision], 'one initial reserve before interruption');
                waiting = await readReceipt(attempt);
                if (duringConfirmation) reconnected = await checkConfirmationDisconnect(initial);
            } finally {
                await stop(initial.child);
                agents.resume();
            }
            if (duringConfirmation) {
                await checkVerified();
                const { submit, result, saved } = reconnected;
                assert.deepEqual(await submit(), result);
                assert.equal(await journal(result), saved);
                checkAdmission(id, [opened.id, result.id], rejected, agents.frames);
                console.log('PASS: one reservation, one commit, no repeated command starts');
                return;
            }
            await waitFor(async () => agents.devices.length > connections && (await dev()).online,
                'B connected without watcher', 25000);
            await blocked();
            console.log('PASS: B online with watcher stopped, waiting for the original 180s deadline');
            await delay(Math.max(0, deadline - Date.now() - 1500));
            const remaining = await blocked();

            await delay(Math.max(0, deadline - Date.now() + 100));
            const key = randomUUID();
            const submit = () => owner.sendCommand(id, 'launcher.status', key, token);
            if (!noResultDelay) agents.holdNext('finished');
            const status = await submit();
            const finish = !noResultDelay && await waitFor(() => agents.held, 'status result after expiry');
            // The HTTP read can reach the server before it processes the preceding WebSocket 'started'.
            const running = await waitFor(async () => {
                const command = await owner.command(status.id, token);
                return !['accepted', 'delivered'].includes(command.state) && command;
            }, 'server processing the status start');
            assert.deepEqual([running.id, running.state, running.outcome, running.observed_at_ms], [status.id, 'running', null, null]);
            assert.ok(running.created_at_ms >= deadline);
            console.log('PASS: rejected', remaining + 'ms before expiry, accepted', running.created_at_ms - deadline + 'ms after');
            const path = join(folder, id, status.id + '.pending');
            const reports = () => agents.frames.filter(f => f.command_id === status.id &&
                (f.type === 'finished' || f.type === 'result_ack'));
            const ack = { type: 'result_ack', command_id: status.id };
            if (noResultDelay) {
                // Restart while the launcher pipe is being queried. Neither WebSocket frame is held.
                const offset = checks.length;
                const observer = watch();
                let done, result;
                try {
                    assert.deepEqual(await submit(), running);
                    done = await waitFor(() => journal(status).catch(() => null), 'v7 status acknowledgement');
                    const { finished, result_ack: acknowledged } = relay.delivery.get(status.id);
                    assert.ok(acknowledged >= finished);
                    result = await owner.command(status.id, token);
                    const observation = JSON.parse(done);
                    assert.equal(observation.kind, 'launcher_stopped');
                    assert.ok(Number.isSafeInteger(observation.observed_at_ms) && observation.observed_at_ms > 0);
                    assert.deepEqual(result, { ...running, state: 'succeeded', outcome: observation.kind,
                        observed_at_ms: observation.observed_at_ms, updated_at_ms: result.updated_at_ms });
                    await assert.rejects(readFile(path), { code: 'ENOENT' });
                    await waitForProbes(observer, offset, 1, 'B after v7 watcher restart', '');
                    assert.equal(checks[offset].running, null);
                    await checkWatcherStart(observer.child, running, finished);
                    console.log('v7: first policy request relative to finished', checks[offset].at - finished + 'ms,',
                        'ack after admission', acknowledged - running.created_at_ms + 'ms');
                    await checkBeforeCommit(acknowledged);
                    const clean = checks.findIndex((c, i) => i > offset && c.at >= acknowledged && c.running === 'B');
                    assert.ok(clean > offset, 'expected a B probe after acknowledgement');
                    await checkCommit(observer, clean, acknowledged, 'v7 ack');
                } finally { await stop(observer.child); }
                await checkVerified();
                assert.deepEqual(await submit(), result);
                assert.equal(await journal(status), done);
                assert.deepEqual(reports(), [{ type: 'finished', command_id: status.id, result: JSON.parse(done) }, ack]);
                checkAdmission(id, [opened.id, status.id], rejected, agents.frames);
                console.log('PASS: v7 commands executed once each');
                return;
            }
            const saved = await readFile(path, 'utf8');
            const observation = JSON.parse(saved);
            assert.equal(observation.kind, 'launcher_stopped');
            assert.ok(Number.isSafeInteger(observation.observed_at_ms) && observation.observed_at_ms > 0);
            const finished = { type: 'finished', command_id: status.id, result: observation };
            const expectedReports = [finished];
            const checkPendingRecord = async (expected, online, checking) => {
                await checkWaiting(online);
                assert.equal(await locked(folder, 'updater.lock'), checking);
                assert.ok(await locked(folder, 'watch.lock'));
                // The Agent owns the same command journal even while its socket is offline.
                assert.ok(await locked(join(folder, id), 'session.lock'));
                assert.equal(await readFile(path, 'utf8'), saved);
                await assert.rejects(journal(status), { code: 'ENOENT' });
                assert.deepEqual(await submit(), expected);
                assert.deepEqual(reports(), expectedReports);
                checkAdmission(id, [opened.id, status.id], rejected, agents.frames);
            };
            const checkPending = async (watcher, offset, expected, online = true) => {
                await waitForProbes(watcher, offset, 4, 'B probes while status is ' + expected.state);
                await checkPendingRecord(expected, online, true);
            };
            const reconnect = async expected => {
                agents.disconnect(id);
                await waitFor(async () => !(await dev()).online, 'B offline before forwarding ' + disconnectAt);
                const offline = await owner.command(status.id, token);
                if (disconnectAt === 'finished') {
                    assert.deepEqual(offline, { ...running, state: 'unknown', outcome: 'interrupted',
                        updated_at_ms: offline.updated_at_ms });
                } else {
                    assert.deepEqual(offline, expected, 'disconnect must preserve the saved result and timestamps');
                }
                await checkPending(watching, checks.length, offline, false);
                console.log('PASS: offline retry returned the same', offline.state, 'command, B kept its pending result');
                // Discard the old session's held frame and intercept the acknowledgement for B's replay.
                expectedConnections.push(id);
                agents.resume(true);
                expectedReports.push(finished);
            };
            const waitForAck = async () => {
                const forward = await waitFor(() => agents.held, 'status acknowledgement after expiry', 25000);
                expectedReports.push(ack);
                return forward;
            };
            let result, acknowledge;
            const beforeResult = checks.length;
            let watching = watch();
            try {
                await checkPending(watching, beforeResult, running);
                if (disconnectAt === 'finished') {
                    await reconnect(running);
                } else {
                    agents.holdNext('result_ack');
                    finish();
                }
                acknowledge = await waitForAck();
                result = await owner.command(status.id, token);
                assert.deepEqual(result, { ...running, state: 'succeeded', outcome: observation.kind,
                    observed_at_ms: observation.observed_at_ms, updated_at_ms: result.updated_at_ms });
                assert.ok(Number.isSafeInteger(result.updated_at_ms) && result.updated_at_ms >= running.updated_at_ms);
                await checkPending(watching, checks.length, result);
                if (disconnectAt === 'result_ack') {
                    await reconnect(result);
                    acknowledge = await waitForAck();
                    assert.deepEqual(await owner.command(status.id, token), result, 'replay must not rewrite the saved result');
                    await checkPending(watching, checks.length, result);
                    console.log('PASS: lost first acknowledgement, replay preserved the success and both timestamps');
                } else {
                    console.log(disconnectAt
                        ? 'PASS: B reconnected and replayed the original result and observation time before acknowledgement'
                        : 'PASS: watcher restarted during running status, B kept its connection and journal across result delivery');
                }
                if (holdAckThroughTimeout) {
                    await checkAckTimeout();
                } else {
                    // Restart after the server saved the result, before B gets its acknowledgement.
                    await stop(watching.child);
                    const beforeAck = checks.length;
                    watching = watch();
                    await checkPending(watching, beforeAck, result);
                }
                const afterAck = checks.length;
                const released = Date.now();
                acknowledge();
                assert.equal(await waitFor(() => journal(status).catch(() => null), 'B saved acknowledgement'), saved);
                await assert.rejects(readFile(path), { code: 'ENOENT' });
                if (fullConfirmation) await checkBeforeCommit(released);
                await checkCommit(watching, afterAck, released, 'ack');
                if (holdAckThroughTimeout)
                    assert.deepEqual(watching.output.text.trim().split(/\s+/), ['waiting', 'verified']);
            } finally { await stop(watching.child); }
            await checkVerified();
            assert.deepEqual(await submit(), result);
            assert.equal(await journal(status), saved);
            assert.deepEqual(reports(), expectedReports);
            checkAdmission(id, [opened.id, status.id], rejected, agents.frames);
            console.log('PASS: two fresh keys rejected before expiry, original and post-expiry commands executed once each');

            async function checkAckTimeout() {
                // B stays online. Only the unacknowledged journal entry prevents confirmation.
                const started = checks[beforeResult].at;
                await delay(Math.max(0, started + 150000 - Date.now()));
                await checkPendingRecord(result, true, true);
                await waitFor(() => watching.output.text.includes('waiting'), '155s pending result timeout', 20000);
                const samples = probes(beforeResult);
                assert.deepEqual(checks.slice(beforeResult + 1), samples);
                assert.ok(samples.every(c => c.online));
                for (let i = 1; i < samples.length; i++)
                    assert.ok(samples[i].at - samples[i - 1].at < 10000, 'missing a B probe before timeout');
                const timedOut = samples.at(-1).at;
                assert.ok(timedOut - started >= 155000, 'full confirmation budget before retry');
                waiting = { ...waiting, Phase: 'WaitingForConnection' };
                await checkPendingRecord(result, true, false);
                console.log('PASS:', samples.length, 'online B reports, still pending after', timedOut - started + 'ms');

                const retry = checks.length;
                await waitFor(() => checks[retry]?.online, 'automatic check with pending result', 75000);
                const elapsed = checks[retry].at - timedOut;
                assert.ok(elapsed >= 60000, 'wait one minute before retry');
                assert.deepEqual(checks[retry], { device: id, at: checks[retry].at, phase: 'waiting', running: null,
                    revision, online: true });
                await waitForProbes(watching, retry + 1, 4, 'B still awaiting acknowledgement on retry', 'waiting');
                const resumed = probes(retry + 1);
                assert.deepEqual(checks.slice(retry + 1), resumed);
                assert.ok(resumed.every(c => c.online));
                await checkPendingRecord(result, true, true);
                console.log('PASS: same watcher retried after', elapsed + 'ms, B kept the same result until acknowledgement');
            }
            async function checkBeforeCommit(since) {
                await delay(Math.max(0, since + 119000 - Date.now()));
                await checkWaiting();
                assert.ok(await locked(folder, 'updater.lock'));
            }
            async function checkCommit(watcher, offset, since, event) {
                const liveTicket = disconnectAt === 'short';
                await waitFor(() => watcher.output.text.includes('verified'), 'commit B after ' + event,
                    fullConfirmation ? 30000 : 15000);
                const committed = await readReceipt(attempt);
                assert.deepEqual(committed, { ...waiting, Phase: 'Committed' });
                const response = firstRelease();
                assert.deepEqual(transitions.slice(3), [response]);
                const after = await readReceipt(state);
                if (liveTicket) assert.equal(confirmationDeadline(id, ticket), failBeforeForward ? deadline : undefined);
                assert.deepEqual(after.Pending, releaseFailure ? pendingTicket() : null);
                assert.equal(after.Retry, false);
                assert.deepEqual([after.LastCheck.Running, after.LastCheck.State], ['B', 'verified']);
                const verified = checks.filter(c => c.phase === 'verified');
                assert.equal(verified.length, 1);
                assert.ok(verified[0].at - since >= (fullConfirmation ? 120000 : 0));
                if (fullConfirmation) {
                    const samples = probes(offset);
                    assert.deepEqual(checks.slice(offset), [...samples, verified[0]]);
                    assert.ok(samples.every(c => c.online), 'continuous B connection during confirmation');
                    assert.ok(verified[0].at - samples[0].at >= 120000, 'a full confirmation must follow the first clean probe');
                    if (liveTicket) {
                        const elapsed = verified[0].at - probes(0)[0].at;
                        assert.ok(elapsed < 155000, 'B must be verified during the initial confirmation');
                        assert.ok(samples.at(-1).at - since >= 120000, 'the last healthy probe must cover 120s');
                        for (let i = 1; i < samples.length; i++)
                            assert.ok(samples[i].at - samples[i - 1].at < 10000, 'missing a 5s probe after reconnection');
                        console.log('PASS: first B probe to verified', elapsed + 'ms');
                    }
                    console.log('PASS:', samples.length, 'B probes over', samples.at(-1).at - samples[0].at + 'ms after ' + event);
                }
                console.log('PASS: B verified once', verified[0].at - since + 'ms after ' + event, 'release HTTP', response.status);
                return after;
            }
        }
        async function checkResultHolds(live, point) {
            const reserving = point === 'reserve';
            const backup = join(folder, 'update', 'previous.exe');
            const a = await digest(profile.source('A')), b = await digest(profile.source('B'));
            const cached = join(folder, 'release-' + a.toUpperCase() + '.verified');
            const before = await readFile(attempt);
            // Preparing and then undoing a swap restores 'update' but consumes the older archive.
            const archive = join(folder, 'last-update', 'attempt.json');
            const archived = await readFile(archive);
            const deployA = async () => http(admin.dev, { ...change('deploy', 'A', (await dev()).revision), required: true });
            const unchanged = async () => {
                assert.equal(await digest(Agent), b);
                assert.deepEqual(await readFile(attempt), before);
                assert.equal(await digest(backup), a);
                assert.deepEqual(await readFile(archive), archived);
            };
            for (const failure of reserving ? [] : ['refused', 'truncated']) {
                await delay(10500);
                const reserve = relay.reservations.length, permit = relay.permits.length;
                relay.failNextReservation(failure);
                const deploy = await deployA();
                assert.equal((await automatic(deploy.revision, 'busy', live)).running, 'B');
                const start = relay.checks.length;
                await delay(5500);
                assert.equal(relay.checks.length, start, 'reservation failure must not arm a journal check');
                assert.deepEqual(relay.reservations.slice(reserve), [deploy.revision]);
                assert.equal(relay.permits.length, permit);
                await unchanged();
                await unlink(cached);
                console.log('PASS:', failure, 'reservation kept B and did not trigger early policy checks');
            }
            for (const cancel of ['stop', 'rollback', null]) {
                await delay(10500);
                await unchanged();
                const transitions = relay.transitions.length;
                const offset = relay.checks.length;
                const connections = relay.agents.devices.length;
                let resume;
                const stall = reserving ? relay.stallReservation : relay.stallDownload;
                stall(release => { resume = release; });
                const deploy = await deployA();
                await waitFor(() => resume, 'pause A at ' + point);
                const key = randomUUID();
                const submit = () => owner.sendCommand(id, 'launcher.status', key, token);
                relay.agents.holdNext('result_ack');
                const status = await submit();
                const acknowledge = await waitFor(() => relay.agents.held, 'B launcher status acknowledgement');
                const pending = join(folder, id, status.id + '.pending');
                const done = await readFile(pending, 'utf8');
                const result = await owner.command(status.id, token);
                assert.equal(result.outcome, 'launcher_stopped');
                assert.equal(JSON.parse(done).observed_at_ms, result.observed_at_ms);
                assert.deepEqual(await submit(), result);
                assert.equal(relay.transitions.length, transitions + Number(reserving));
                resume();
                await waitFor(async () => !await locked(folder, 'updater.lock'), 'deferred A after ' + point);
                const held = await dev();
                assert.equal(await digest(cached), a);
                await unchanged();
                const assertConnected = async () => {
                    assert.ok((await dev()).online);
                    assert.ok(await locked(folder, 'agent.lock'));
                    assert.ok(!relay.agents.devices.slice(connections).includes(id), 'B must not reconnect');
                };
                const expectTicket = (from, operations) => {
                    const calls = relay.transitions.slice(from);
                    assert.deepEqual(calls.map(c => c.operation), operations);
                    const ticket = calls[0].granted;
                    assert.ok(ticket?.session_id && ticket.attempt_id);
                    for (const call of calls) {
                        assert.deepEqual(call, {
                            device_id: id, revision: deploy.revision, release: 'A', operation: call.operation,
                            ticket: call.operation === 'reserve' ? null : ticket,
                            status: 200, granted: ticket, error: undefined,
                        });
                    }
                    return ticket;
                };
                const releasedTicket = reserving && expectTicket(transitions, ['reserve', 'release']);
                const next = transitions + (reserving ? 2 : 0);
                assert.equal(relay.transitions.length, next);
                await assertConnected();
                assert.deepEqual([held.revision, held.running, held.target, held.required, held.state],
                    [deploy.revision, 'B', 'A', true, 'waiting']);
                assert.deepEqual(phasesSince(offset), ['waiting', 'ready', 'downloading', 'applying']);
                const start = relay.checks.length, notices = relay.notices.length;
                await delay(5500);
                assert.equal(relay.checks.length, start, 'no polling until the acknowledgement');
                const latest = cancel && await http(admin.recovery, change(cancel, cancel === 'stop' ? null : 'B', deploy.revision));
                if (latest) await waitFor(() => relay.checks[start], cancel + ' during ' + point + ' hold');
                assert.equal(relay.transitions.length, next);
                await assertConnected();
                assert.equal(await readFile(pending, 'utf8'), done);
                await assert.rejects(journal(status), { code: 'ENOENT' });
                await unchanged();
                const released = Date.now();
                acknowledge();
                assert.equal(await waitFor(() => journal(status).catch(() => null), 'B saved launcher result'), done);
                await assert.rejects(readFile(pending), { code: 'ENOENT' });
                if (latest) {
                    const pc = await automatic(latest.revision, cancel === 'stop' ? 'stopped' : 'verified', live);
                    assert.equal(pc.running, 'B');
                    const end = relay.checks.length;
                    await delay(5500);
                    assert.equal(relay.checks.length, end);
                    assert.equal(relay.transitions.length, next);
                    await assertConnected();
                    await unchanged();
                    // Start the next isolated case with a real transfer instead of the verified cache.
                    await unlink(cached);
                    console.log('PASS:', point, 'hold and', cancel, 'kept B connected, its attempt and backup');
                } else {
                    const first = await waitFor(() => relay.checks[start], 'policy after ' + point + ' acknowledgement');
                    assert.deepEqual([first.device, first.phase, first.running, first.revision],
                        [id, 'waiting', null, deploy.revision]);
                    assert.ok(first.at >= released && first.at - held.at_ms < 60000);
                    await waitFor(async () => relay.checks.slice(start).some(c => c.phase === 'verified') &&
                        !await locked(folder, 'updater.lock'), 'A committed after acknowledgement', 30000);
                    await delay(5500);
                    assert.deepEqual(phasesSince(start), ['waiting', 'ready', 'downloading', 'applying', 'verified']);
                    const applied = expectTicket(next, ['reserve', 'check', 'stopped', 'release']);
                    if (releasedTicket) {
                        assert.equal(applied.session_id, releasedTicket.session_id);
                        assert.notEqual(applied.attempt_id, releasedTicket.attempt_id);
                    }
                    assert.equal((await dev()).running, 'A');
                    assert.equal((await readReceipt(attempt)).Phase, 'Committed');
                    assert.equal(await digest(Agent), a);
                    assert.equal(await digest(backup), b);
                    assert.deepEqual(await readFile(join(folder, 'last-update', 'attempt.json')), before);
                    assert.equal(await digest(join(folder, 'last-update', 'previous.exe')), a);
                    console.log('PASS:', point, 'hold, fresh policy', first.at - released + 'ms after ack, A committed once');
                }
                assert.deepEqual(relay.notices.slice(notices), latest ? [{ device: id, revision: latest.revision }] : []);
                assert.deepEqual(await submit(), result);
                assert.equal(await journal(status), done);
                assert.equal(relay.agents.frames.filter(f => f.command_id === status.id && f.type === 'started').length, 1);
                assert.equal(live.child.exitCode, null);
            }
        }
        async function checkLauncherHolds(live) {
            const actions = () => readFile(join(folder, 'actions'), 'utf8');
            async function waitForProbe(hold, timeout) {
                const probe = await waitFor(() => relay.checks.slice(hold).find(c =>
                    c.phase === 'waiting' && c.running === 'A'), 'A checking for pending results');
                if (!timeout) return hold;
                await waitFor(async () => !await locked(folder, 'updater.lock'), 'A probe timeout', 40000);
                assert.ok(Date.now() - probe.at >= 29000, 'completed the 30 second probe');
                assert.equal((await dev()).state, 'waiting');
                const offset = relay.checks.length;
                await delay(5500);
                assert.equal(relay.checks.length, offset, 'waiting for local acknowledgement only');
                return offset;
            }
            for (const { name, ack, cancel, required = true } of [
                { name: 'late-ack', ack: 'after-probe' },
                { name: 'early-ack', ack: 'during-probe' },
                { name: 'pending-stop', ack: 'after-probe', cancel: 'stop' },
                { name: 'pending-rollback', ack: 'after-probe', cancel: 'rollback' },
                { name: 'required' },
                { name: 'stop', cancel: 'stop' },
                { name: 'rollback', cancel: 'rollback' },
                { name: 'ordinary', ack: 'after-exit', required: false },
            ]) {
                await delay(10500); // Fresh read window for the PC and the owner on the same loopback address.
                const current = await dev();
                if (current.running === 'B') {
                    const back = await http(admin.recovery, change('rollback', 'A', current.revision));
                    assert.equal((await automatic(back.revision, 'verified', live)).running, 'A');
                }
                const before = await readFile(attempt);
                const mock = launch('registered-launcher', ['--registered-launcher'],
                    { ...env, LINK_TEST_ORIGIN: origin }, Launcher, 'pipe');
                await waitFor(() => mock.output.text.includes('launcher ready'), 'registered launcher');
                const deploy = await http(admin.dev, { ...change('deploy', 'B', (await dev()).revision), required });
                const held = await automatic(deploy.revision, 'launcher', live);
                assert.deepEqual([held.running, held.target, held.required], ['A', 'B', required]);
                const hold = relay.checks.length;
                const permit = relay.permits.length;
                const reserve = relay.reservations.length;
                const initialActions = await actions();
                const key = randomUUID();
                if (ack) relay.agents.holdNext('result_ack');
                const status = await owner.sendCommand(id, 'device.status', key, token);
                const pending = () => readFile(join(folder, id, status.id + '.pending'), 'utf8');
                const acknowledge = ack && await waitFor(() => relay.agents.held, 'held device result acknowledgement');
                const done = ack ? await pending() :
                    await waitFor(() => journal(status).catch(() => null), 'status acknowledged during hold');
                const result = await owner.command(status.id, token);
                assert.equal(result.outcome, 'device_connected');
                assert.equal(JSON.parse(done).observed_at_ms, result.observed_at_ms);
                const retry = () => owner.sendCommand(id, 'device.status', key, token);
                assert.deepEqual(await retry(), result);
                await delay(5500);
                assert.equal(relay.checks.length, hold, 'no polling the server while still busy');
                const supersede = () => http(admin.recovery, change(cancel, cancel === 'stop' ? null : 'A', deploy.revision));
                const latest = async revision => {
                    const pc = await automatic(revision, cancel === 'stop' ? 'stopped' : 'verified', live);
                    assert.equal(pc.running, 'A');
                };
                if (cancel && !ack) await latest((await supersede()).revision);
                let offset = relay.checks.length;
                let notices = relay.notices.length;
                const closing = Date.now();
                const exited = once(mock.child, 'exit');
                mock.child.stdin.end('exit\n');
                assert.deepEqual(await exited, [0, null]);
                let released, superseded;
                if (acknowledge) {
                    if (ack === 'after-exit') await delay(6000);
                    else offset = await waitForProbe(hold, ack === 'after-probe');
                    if (cancel) {
                        superseded = await supersede();
                        await waitFor(() => relay.checks[offset], cancel + ' while result pending');
                        assert.deepEqual(relay.notices.slice(notices), [{ device: id, revision: superseded.revision }]);
                        notices = relay.notices.length;
                    }
                    assert.ok(relay.checks.slice(hold).every(c => c.phase === 'waiting'));
                    assert.equal(relay.reservations.length, reserve);
                    assert.equal(relay.permits.length, permit);
                    assert.deepEqual(await readFile(attempt), before);
                    assert.equal(await digest(Agent), await digest(profile.source('A')));
                    assert.equal(await pending(), done);
                    await assert.rejects(journal(status), { code: 'ENOENT' });
                    released = Date.now();
                    acknowledge();
                    assert.equal(await waitFor(() => journal(status).catch(() => null), 'A saved result acknowledgement'), done);
                    await assert.rejects(pending(), { code: 'ENOENT' });
                }
                if (!cancel) {
                    const first = await waitFor(() => relay.checks[offset], name + ' check after exit',
                        required ? 15000 : 75000);
                    assert.deepEqual([first.device, first.phase, first.running, first.revision],
                        [id, 'waiting', null, deploy.revision]);
                    const ready = await waitFor(() => relay.checks.slice(offset).find(c => c.phase === 'ready'),
                        'fresh policy after ' + name);
                    if (released) assert.ok(ready.at >= released);
                    const elapsed = ready.at - held.at_ms;
                    assert.ok(required ? elapsed < 60000 : elapsed >= 60000, 'hold duration ' + elapsed);
                    if (!required) assert.ok(first.at - held.at_ms >= 60000);
                    await waitFor(async () => relay.checks.slice(offset).some(c => c.phase === 'verified') &&
                        !await locked(folder, 'updater.lock'), 'B confirmed after exit', 30000);
                    await delay(5500);
                    assert.deepEqual(phasesSince(offset), ['waiting', 'ready', 'downloading', 'applying', 'verified']);
                    assert.deepEqual(relay.permits.slice(permit), [{ revision: deploy.revision, status: 200, error: undefined }]);
                    assert.deepEqual(relay.reservations.slice(reserve), [deploy.revision]);
                    assert.equal((await dev()).running, 'B');
                    assert.equal((await readReceipt(attempt)).Phase, 'Committed');
                    assert.equal(await digest(Agent), await digest(profile.source('B')));
                    console.log('PASS:', name, 'check', first.at - closing + 'ms after launcher exit,',
                        first.at - held.at_ms + 'ms after hold, ready', ready.at - (released ?? closing) + 'ms after',
                        released ? 'ack,' : 'exit,', 'B committed once');
                } else {
                    if (superseded) {
                        await latest(superseded.revision);
                        offset = relay.checks.length;
                    }
                    await delay(6000);
                    assert.equal(relay.checks.length, offset, 'superseded hold was cleared');
                    assert.equal(relay.permits.length, permit);
                    assert.equal(relay.reservations.length, reserve);
                    assert.equal(await digest(Agent), await digest(profile.source('A')));
                    assert.deepEqual(await readFile(attempt), before);
                    console.log('PASS:', name, 'kept A and its committed attempt');
                }
                assert.equal(relay.notices.length, notices);
                assert.deepEqual(await retry(), result);
                assert.equal(await journal(status), done);
                assert.equal(await actions(), initialActions + 'DeviceStatus\n');
                assert.equal(relay.agents.frames.filter(f => f.command_id === status.id && f.type === 'started').length, 1);
                assert.equal(live.child.exitCode, null);
            }
        }
        let runningA;
        const tray = async (action, expected) => {
            const offset = watcher.output.text.length;
            watcher.child.stdin.write(action + '\n');
            const response = await waitFor(() => {
                if (watcher.child.exitCode !== null) throw new Error(watcher.output.text);
                return watcher.output.text.slice(offset).match(/^tray (.+)\r?\n/m)?.[1];
            }, 'tray ' + action, 35000);
            const screen = JSON.parse(response);
            assert.equal(screen.state, expected, response);
            return screen;
        };
        async function checkOnly(required = false) {
            if (!probe) return;
            const before = (await view()).devices[0];
            const files = await readdir(folder);
            const saved = await readFile(state);
            const screen = await tray('check', legacyServer ? 'unsupported' : 'available');
            runningA ??= screen.pid;
            assert.equal(screen.pid, runningA);
            assert.equal(screen.enabled, !legacyServer);
            if (!legacyServer) {
                assert.equal(screen.running, 'A');
                assert.equal(screen.target, required ? 'B · 필수 배포' : 'B');
                assert.ok(screen.checked);
                assert.match(screen.notes, /변경 사항이 없습니다/);
            }
            assert.deepEqual(await readFile(state), saved);
            assert.deepEqual((await view()).devices[0], before);
            assert.deepEqual(await readdir(folder), files);
            assert.equal(await digest(Agent), await digest(profile.source('A')));
            assert.ok(await locked(folder, 'agent.lock'));
            console.log('PASS: tray check left A running, report, schedule and files unchanged', screen.state);
        }
        try {
            await waitFor(() => watcher.output.text.includes('verified'), 'watcher confirms A');
            const confirmed = await readReceipt(state);
            assert.ok(confirmed.LastCheck.AtMs >= resumed);
            assert.equal(confirmed.Retry, false);
            assert.equal(confirmed.Revision, 1);
            const active = (await view()).devices[0];
            assert.equal(active.running, 'A');
            assert.equal(active.state, 'verified');
            const startup = join(folder, 'startup.json');
            const proof = await readFile(startup);
            const untrusted = JSON.parse(proof);
            untrusted.Previous.Signature = '00'.repeat(64);
            await writeFile(startup, JSON.stringify(untrusted));
            await stop(agent.child);
            await delay(6100);
            assert.equal(await locked(folder, 'agent.lock'), false, 'do not start with an invalid signature');
            await restart(async () => {
                await writeFile(startup, proof);
                await waitFor(() => locked(folder, 'agent.lock'), 'A restarted without the policy server', 12000);
                // The child can acquire its lock before the supervisor finishes the startup check.
                await waitFor(async () => !await locked(folder, 'updater.lock'), 'A startup check finished');
            });
            await waitFor(async () => (await view()).devices[0].online, 'recovered A online', 25000);
            assert.equal((await view()).devices[0].at_ms, active.at_ms, 'local recovery did not poll');
            assert.equal(await journal(opened), receipt);
            console.log('PASS: invalid startup signature refused, offline A restart during the 15-minute wait');
            if (probe) {
                const current = await tray('check', legacyServer ? 'unsupported' : 'current');
                assert.equal(current.enabled, false);
                runningA = current.pid;
            }
            if (!legacyServer) {
                const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
                const count = relay.checks.length;
                try {
                    db.exec("CREATE TRIGGER no_audit BEFORE INSERT ON agent_changes BEGIN SELECT RAISE(ABORT,'full'); END");
                    await http(admin.dev, change('deploy', 'B', 1), 500);
                } finally {
                    db.exec('DROP TRIGGER IF EXISTS no_audit');
                    db.close();
                }
                assert.equal((await view()).channels[0].revision, 1);
                assert.equal(relay.checks.length, count);
            }
            if (process.env.LINK_ADMIN_BROWSER) await browserCheck(admin, base(), legacyServer);
            else await http(admin.dev, { ...change('deploy', 'B', 1), required: legacyServer ? undefined : true });
            await http(admin.dev, change('deploy', 'B', 1), 409);
            if (!legacyServer) {
                const data = await view();
                assert.equal(data.channels[0].required, true);
                assert.equal(data.devices[0].required, true);
                assert.equal(data.history[0].change.required, true);
                assert.equal(data.history.length, 2);
                await automatic(2, 'launcher');
            }
            await checkOnly(true);
            const duplicate = launch('duplicate-watch', ['--watch'], env, updater);
            assert.equal((await once(duplicate.child, 'exit'))[0], 2);
            const start = performance.now();
            if (legacyServer || !probe) assert.equal((await run('launcher')).running, 'A');
            else {
                const hold = await tray('apply', 'launcher');
                assert.match(hold.message, /런처.*필수 배포.*자동/);
                assert.doesNotMatch(hold.message, /1분/);
                assert.equal((await view()).devices[0].state, 'launcher');
                await checkOnly(true);
            }
            const held = await readReceipt(state);
            assert.equal(held.Retry, true);
            assert.deepEqual(held.LastCheck, confirmed.LastCheck);
            // A new stop wakes the watcher immediately. Legacy servers rely on the manual retry.
            await http(admin.recovery, change('stop', null, 2));
            if (legacyServer) await stop(host.child);
            else await automatic(3, 'stopped');
            if (probe && !legacyServer) assert.equal((await tray('apply', 'changed')).enabled, false);
            await waitFor(() => /^stopped\r?$/m.test(watcher.output.text), 'automatic retry after manual hold', 75000);
            if (legacyServer) assert.ok(performance.now() - start >= 60000, 'retry must respect the one-minute backoff');
            assert.deepEqual(watcher.output.text.trim().split(/\r?\n/).filter(s => !s.startsWith('tray ')),
                legacyServer ? ['verified', 'stopped'] : ['verified', 'launcher', 'stopped']);
            const stopped = (await view()).devices[0];
            assert.equal(stopped.state, 'stopped');
            if (!legacyServer) assert.equal(stopped.required, false);
            assert.equal(stopped.revision, 3);
            assert.equal(stopped.running, 'A');
            assert.equal((await readReceipt(state)).Retry, false);
            assert.equal(await digest(Agent), await digest(profile.source('A')));
            console.log('PASS: stop superseded the held deployment without installing B');
            await http(admin.dev, change('deploy', 'B', 3));
            if (!legacyServer) await automatic(4, 'launcher');
            await checkOnly();
            if (probe && !legacyServer) {
                const status = await owner.sendCommand(id, 'device.status', randomUUID(), token);
                await waitFor(() => journal(status).catch(() => null), 'tray preview left command admission open');
                await http(admin.dev, change('deploy', 'Broken', 4));
                await automatic(5, 'launcher');
                const before = await readReceipt(state);
                await tray('apply', 'changed');
                assert.deepEqual(await readReceipt(state), before);
                await delay(10500);
                await http(admin.dev, change('deploy', 'B', 5));
                await automatic(6, 'launcher');
                await checkOnly();
                await http(admin.recovery, change('rollback', 'A', 6));
                await automatic(7, 'verified');
                await tray('apply', 'changed');
                await http(admin.dev, change('deploy', 'B', 7));
                await automatic(8, 'launcher');
                assert.equal((await view()).devices[0].running, 'A');
                console.log('PASS: a changed target and a rollback invalidate the open update window');
            }
            if (!legacyServer) await stop(host.child);
            await writeFile(join(scratch, 'B.exe'), 'tampered');
            await run('failed', 1);
            assert.equal(await digest(Agent), await digest(profile.source('A')));
            await copyFile(profile.source('B'), join(scratch, 'B.exe'));
            await delay(10500);
            if (legacyServer || !probe) assert.equal((await run('verified')).running, 'B');
            else {
                await checkOnly();
                const applied = await tray('apply', 'verified');
                assert.equal(applied.running, 'B');
                assert.notEqual(applied.pid, runningA);
                assert.equal(applied.enabled, false);
                assert.equal((await view()).devices[0].state, 'verified');
                assert.ok(await locked(folder, 'watch.lock'));
                assert.equal(watcher.child.exitCode, null);
                console.log('PASS: tray applied B and kept the original watcher');
            }
        } finally { await stop(watcher.child); }
        stopProfile(config);
        await waitFor(async () => !await locked(folder, 'agent.lock'), 'B exited before simulated login');
        await restart(async () => {
            const backup = join(folder, 'update', 'previous.exe');
            assert.equal(await digest(backup), await digest(profile.source('A')));
            await writeFile(backup, 'damaged');
            const damaged = launch('damaged-backup', ['--watch'], env, updater);
            try {
                await waitFor(() => damaged.output.text.includes('error-'), 'offline with damaged backup');
                assert.equal(await locked(folder, 'agent.lock'), false, 'damaged backup must prevent offline startup');
            } finally { await stop(damaged.child); }
            await copyFile(profile.source('A'), backup);
            const login = launch('login-updater', ['--watch'], env, updater);
            try {
                await waitFor(() => locked(folder, 'agent.lock'), 'committed B started on offline login');
                await waitFor(() => login.output.text.includes('error-'), 'server unavailable at login');
                assert.equal(await digest(Agent), await digest(profile.source('B')));
            } finally { await stop(login.child); }
        });
        console.log('PASS: offline login started committed B only with an intact A backup');
        const deployed = legacyServer || !probe ? 4 : 8;
        assert.equal((await view()).history.length, deployed);
        await http(admin.recovery, change('rollback', 'A', deployed));
        await waitFor(async () => (await view()).devices[0].online, 'B after server restart', 25000);
        assert.equal((await run('verified')).running, 'A');
        await delay(10500);
        await http(admin.dev, change('deploy', 'Broken', deployed + 1));
        assert.equal((await run('reverted')).running, 'A');
        await run('blocked');
        await delay(10500);
        await http(admin.dev, change('deploy', 'B', deployed + 2));
        assert.equal((await run('verified')).running, 'B');
        assert.deepEqual(await profileDigests(), original);
        assert.equal(await digest(Agent), await digest(profile.source('B')));
        assert.deepEqual(await owner.openLauncher(id, firstKey, token), originalResult);
        assert.equal(await journal(opened), receipt);
        // The notification tests keep the mock launcher alive for the status command during the hold.
        assert.equal(await readFile(join(folder, 'actions'), 'utf8'),
            probe && !legacyServer ? 'Open\nDeviceStatus\n' : 'Open\n');
        // The launcher is no longer running. Probe the device and wait for the Agent's
        // acknowledgement on disk instead of polling the mobile API at filesystem speed.
        const command = await owner.sendCommand(id, 'device.status', randomUUID(), token);
        await waitFor(() => journal(command).catch(() => null), 'B acknowledged new command');
        assert.equal((await owner.command(command.id, token)).id, command.id);
        console.log('PASS: roles, stale preview, idempotency, file integrity, rollback, retained PC credentials and control');
        const qa = await prepareProfile(origin, 'managed-qa');
        try {
            await writeFile(join(qa.folder, 'updater.json'), JSON.stringify({
                Origin: origin + '/', Channel: 'QA', PublicKey: admin.publicKey,
            }));
            const second = launch('qa-agent', ['--run'], qa.env, qa.Agent);
            const { host: secondHost } = await startLauncher({ ...qa, agent: second }, 'owner', app, token);
            const secondId = await waitFor(async () => (await view()).devices.find(d => d.online && d.device_id !== id)?.device_id,
                'second registered PC', 20000);
            await stop(secondHost.child);
            await delay(10500);
            const previous = process.env.LINK_TEST_PREVIOUS_UPDATER;
            assert.equal((await run('ready', 0, qa, 'QA', previous)).running, 'A');
            const qaPath = join(qa.folder, 'update-' + secondId + '.json');
            const legacy = await readReceipt(qaPath);
            if (previous) assert.equal(legacy.LastCheck, undefined);
            else {
                delete legacy.LastCheck;
                delete legacy.Retry;
                await writeFile(qaPath, JSON.stringify(legacy));
            }
            const upgrade = launch('upgrade-updater', ['--watch'], qa.env, updater);
            try {
                await waitFor(() => upgrade.output.text.includes('ready'), 'first check with a legacy receipt');
                const migrated = await readReceipt(qaPath);
                assert.ok(migrated.Counter > legacy.Counter);
                assert.equal(migrated.LastCheck.State, 'ready');
                console.log('PASS: legacy receipt rechecked once with increasing counter');
            } finally { await stop(upgrade.child); }
            const promote = { ...change('deploy', 'B', 0), channel: 'QA', devices: [secondId],
                required: legacyServer ? undefined : true };
            await http(admin.dev, promote, 403);
            await http(admin.qa, { ...promote, release: 'Broken' }, 409);
            await http(admin.qa, promote);
            if (previous && !legacyServer) {
                const updated = await run('verified', 0, qa, 'QA', previous);
                assert.equal(updated.running, 'B');
                assert.equal(updated.required, true);
                console.log('PASS: previous updater installed the required QA release');
            }
            assert.equal((await run('verified', 0, qa, 'QA')).running, 'B');
            await checkRefresh(qa, secondId);
            assert.equal((await view()).channels[0].revision, deployed + 3);
            console.log('PASS: QA promotion on a second PC requires a healthy DEV release and does not change DEV');
            if (!legacyServer) {
                const live = launch('policy-updater', ['--watch'], env, updater);
                try {
                    await waitFor(() => live.output.text.includes('reported'), 'watcher waiting for DEV changes');
                    await delay(10500);
                    let stalled = false;
                    relay.stallDownload(() => { stalled = true; });
                    const pending = await http(admin.dev, change('deploy', 'A', deployed + 3));
                    await waitFor(() => stalled, 'A download started');
                    const halted = await http(admin.recovery, change('stop', null, pending.revision));
                    assert.equal((await automatic(halted.revision, 'stopped', live)).running, 'B');
                    assert.equal(relay.permits.some(p => p.revision === pending.revision), false);
                    assert.equal(await digest(Agent), await digest(profile.source('B')));
                    console.log('PASS: stop interrupted the stalled download before requesting a permit');
                    for (const [action, release] of [['stop', null], ['rollback', 'B']]) {
                        await delay(10500);
                        const revision = (await view()).channels[0].revision;
                        const offset = live.output.text.length;
                        relay.interrupt(() => http(admin.recovery, change(action, release, revision + 1)));
                        const deploy = await http(admin.dev, change('deploy', 'A', revision));
                        await waitFor(() => live.output.text.slice(offset).includes('busy'),
                            'superseded permit after Agent stop: ' + action, 30000);
                        assert.deepEqual(relay.permits.at(-1), {
                            revision: deploy.revision, status: 409, error: 'transition_changed',
                        });
                        // The refused attempt ends with busy. B reconnecting then triggers a separate policy check.
                        const pc = await automatic(deploy.revision + 1, action === 'stop' ? 'stopped' : 'verified', live);
                        assert.equal(pc.online, true);
                        assert.equal(pc.running, 'B');
                        assert.equal(pc.target_action, action);
                        assert.equal(await digest(Agent), await digest(profile.source('B')));
                        assert.equal(await journal(opened), receipt);
                        console.log('PASS:', action, 'before the final permit rejected A and restarted B');
                    }
                    await delay(10500);
                    const revision = (await view()).channels[0].revision;
                    const latest = await http(admin.dev, change('deploy', 'A', revision));
                    assert.equal((await automatic(latest.revision, 'verified', live)).running, 'A');
                    const back = await http(admin.recovery, change('rollback', 'B', latest.revision));
                    assert.equal((await automatic(back.revision, 'verified', live)).running, 'B');
                    // Keep the watcher, HTTPS reports and the QA Agent alive. Only DEV loses its socket.
                    const committed = await readFile(attempt);
                    const offline = async () => {
                        relay.agents.disconnect(id);
                        await waitFor(async () => (await view()).devices.some(d => d.device_id === id && !d.online),
                            'DEV disconnected');
                    };
                    for (const [action, release, expected] of [['stop', null, 'stopped'], ['rollback', 'B', 'verified']]) {
                        const prior = (await readReceipt(state)).Revision;
                        const start = relay.checks.length, offset = relay.notices.length;
                        await offline();
                        const missed = await http(admin.dev, change('deploy', 'A', prior));
                        const last = await http(admin.recovery, change(action, release, missed.revision));
                        const waiting = (await view()).devices.find(d => d.device_id === id);
                        assert.deepEqual([waiting.online, waiting.revision, waiting.target_revision], [false, prior, last.revision]);
                        assert.equal(relay.checks.length, start);
                        relay.agents.resume();
                        assert.equal((await automatic(last.revision, expected, live)).running, 'B');
                        const beat = relay.heartbeats.length;
                        await waitFor(() => relay.heartbeats.slice(beat).includes(id), 'DEV heartbeat after ' + action, 25000);
                        assert.deepEqual(relay.notices.slice(offset), [{ device: id, revision: last.revision }]);
                        const reports = relay.checks.slice(start);
                        assert.ok(reports.every(c => c.device === id && c.revision !== missed.revision));
                        const phases = reports.filter(c => c.phase !== 'waiting' || c.running === null);
                        assert.deepEqual(phases.map(c => [c.device, c.phase, c.revision]), [
                            [id, 'waiting', prior], [id, 'ready', last.revision], [id, expected, last.revision],
                        ]);
                        assert.equal(live.child.exitCode, null);
                        assert.deepEqual(await readFile(attempt), committed);
                        assert.equal(await digest(Agent), await digest(profile.source('B')));
                        assert.equal(await journal(opened), receipt);
                        console.log('PASS: reconnect skipped #' + missed.revision, 'and checked only', action, '#' + last.revision);
                    }
                    await checkResultHolds(live, 'download');
                    await delay(10500);
                    const restore = await http(admin.recovery, change('rollback', 'B', (await dev()).revision));
                    assert.equal((await automatic(restore.revision, 'verified', live)).running, 'B');
                    await checkResultHolds(live, 'reserve');
                    await checkLauncherHolds(live);
                    assert.deepEqual(await profileDigests(), original);
                } finally { await stop(live.child); }
            }
        } finally { stopProfile(qa.config); }
    } finally {
        stopProfile(config);
        await delay(750);
    }
}
