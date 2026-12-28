// Loopback only. No launcher, task, production account or real package is used.
import { permissionAdmin } from '../account-qr/permission-admin.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import https from 'node:https';
import { createRequire } from 'node:module';
import { launch as launchServer, scratch, cleanup, waitFor, stop } from '../processes.mjs';
import { createCertificates, startProxy, listen, root } from '../local-tls.mjs';
import { pcRequest } from '../account-qr/pc-request.mjs';
import { Launcher, startLauncher, submitWithRetry } from '../account-qr/shared-agent.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
const WebSocket = createRequire(new URL('../account-qr/package.json', import.meta.url))('ws');
const sessions = ['one', 'two'].map((uid) => ({ access_token: randomUUID(), client_id: randomUUID(), uid }));
const apiKey = randomUUID(),
    key = join(scratch, 'account.key');
const sockets = new Set();
let auth;
async function verify() {
    const queue = process.argv.includes('--member-queue');
    await createCertificates();
    await writeFile(key, apiKey);
    auth = https.createServer(
        { cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) },
        (req, res) => {
            const session = sessions.find(
                (s) => s.access_token === req.headers['access-token'] && s.client_id === req.headers['client-id'],
            );
            if (!session || req.headers['api-key'] !== apiKey) return res.writeHead(401).end();
            res.end(
                JSON.stringify({
                    result: 'ok',
                    data: {
                        account_uid: session.uid,
                        client_id: session.client_id,
                        email: session.uid + '@example.com',
                    },
                }),
            );
        },
    );
    const api = await listen(auth);
    // Reopen exactly the same DB on the same port for configuration-only rollback.
    const admin = await permissionAdmin();
    let server, port = 0;
    async function boot(policy, permissions = 'games') {
        for (const socket of sockets) socket.terminate();
        sockets.clear();
        if (server) await stop(server.child);
        server = launchServer('link-server', [], {
            ...admin.env,
            LINK_MODE: 'shared-pc',
            LINK_BIND: '127.0.0.1',
            LINK_PORT: String(port),
            LINK_TRUST_PROXY: '1',
            LINK_ACCOUNT_URL: 'https://127.0.0.1:' + api + '/accounts/info',
            LINK_API_KEY_FILE: key,
            LINK_ACCOUNT_CA: root,
            LINK_SERVER_DB: join(scratch, 'link.sqlite3'),
            LINK_GAME_START: '1',
            LINK_GAME_DOWNLOAD: '1',
            LINK_VIEW_SETUP: '1',
            ...(queue && { LINK_TEST_GAME_UPDATE: '1', LINK_TEST_PRODUCT_INSTALL: '1' }),
            LINK_MANAGEMENT_POLICY: policy,
            LINK_MEMBER_PERMISSIONS: permissions,
        });
        port = await waitFor(() => {
            if (server.output.error) throw server.output.error;
            if (server.child.exitCode !== null) throw Error(server.output.text);
            return server.output.text.match(/127[.]0[.]0[.]1:([0-9]+)/)?.[1];
        }, 'local policy server');
        await admin.connect(server);
    }
    await boot('ApprovedOwner', queue ? 'games,downloads' : 'games');
    // Only the loopback proxy can negotiate the small generated packages with
    // the Debug server. The shipping Agent never advertises trial installers.
    const origin = await startProxy(port, queue ? '\n\trequest_header /v1/agent Link-Product-Trial 1' : '');
    const [owner, member] = sessions.map((s) => createLinkClient(origin, () => s));
    let phone;
    const release = 'view-release-setup-2026.7.30';
    const setup = () => ({ action: 'setup', release_id: release, request_key: randomUUID() });
    const catalog = {
        pending: false,
        products: ['gameday', 'view', 'refine', 'refine_plus'].map((product) =>
            product === 'view' ? { product, state: 'setup', release_id: release, version: '2026.7.30' }
                : { product, state: 'license_required', release_id: null, version: null }),
    };
    async function register(name) {
        const token = (await pcRequest(origin, null, '/enroll', {}, 201)).agent_token;
        const pc = (...args) => pcRequest(origin, 'Bearer ' + token, ...args);
        const { qr } = await pc('/qr', { name, device_id: null });
        const preview = await owner.previewAccess(qr, phone);
        phone ??= preview.controller_token;
        await owner.requestAccess(qr, phone);
        const { device_id: id } = await pc('/confirm', { claim_id: (await pc()).claim_id });
        return { token, pc, id, name };
    }

    async function connect({ token, id }, { version = '1', initiallyStopped = false, games = false } = {}) {
        const ws = new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
            headers: { Authorization: 'Bearer ' + token, 'Link-Device-Id': id, 'Link-Protocol': games ? '8' : '7',
                ...(games && { 'Link-Game-Control': '1' }),
                'Link-Game-Download': '1', 'Link-View-Setup': '1', ...(version && { 'Link-Management': version }) },
        });
        sockets.add(ws);
        let supported;
        ws.on('upgrade', (res) => { supported = res.headers['link-management']; if (games) assert.equal(res.headers['link-game-control'], '1'); });
        await once(ws, 'open');
        assert.equal(supported, version === '1' ? '1' : undefined);
        const instance = randomUUID();
        const send = (body) => ws.send(JSON.stringify(body));
        const frames = [];
        let login, tag, job = null, target, calls = 0;
        ws.on('message', (raw) => {
            const frame = JSON.parse(raw);
            if (frame.type !== 'game_download') return frames.push(frame);
            calls++;
            if (!supported) {
                assert.equal(frame.management, undefined);
                return send({ type: 'game_download_reply', call_id: frame.call_id, result: { error: 'account_mismatch' } });
            }
            assert.equal(frame.instance, instance);
            assert.deepEqual(frame.management, { version: 1, device_id: id, login, instance, account_tag: tag,
                delegated: tag !== account('one') });
            const memberCall = games && !!frame.request;
            assert.equal(frame.requester_tag, digest(frame.call_id, memberCall ? 'two' : 'one'));
            const req = frame.request;
            const fresh = !!(req?.release_id && !frame.replay_job_id);
            if (fresh) {
                job = { job_id: randomUUID(), release_id: release, seq: 1, received: 0, total: 1380713424,
                    phase: 'downloading', starts: 0, reason: null, version: null };
                target = { session: frame.setup_session, instance, request_key: req.request_key, job_id: job.job_id, release_id: release };
            } else if (req) {
                assert.equal(req.job_id, job.job_id);
                job = { ...job, seq: job.seq + 1, phase: { pause: 'paused', resume: 'downloading', cancel: 'stopped' }[req.action],
                    reason: req.action === 'cancel' ? 'canceled' : null };
            }
            send({ type: 'game_download_reply', call_id: frame.call_id, result: { job, new_job: fresh, catalog, setup_release: release } });
        });
        const digest = (nonce, uid) => createHash('sha256').update(nonce + '\naccount:' + uid).digest('hex');
        const account = (uid) => digest(id, uid);
        const context = (job = null) => send({ type: 'management_context', context: { instance, login, account_tag: tag, ...(games && { game_control: true }) }, job });
        const take = (type) => waitFor(() => {
            const frame = frames.shift();
            if (frame) assert.equal(frame.type, type);
            return frame;
        }, type, 3000);
        async function sync() {
            send({ type: 'heartbeat' });
            await take('heartbeat_ack');
        }
        async function signIn(uid) {
            login = randomUUID();
            tag = uid ? account(uid) : null;
            if (supported) context();
            await sync();
            return login;
        }
        function reportStopped(allow = true, installed = true) {
            send({ type: 'launcher_status', state: 'stopped', observed_at_ms: Date.now(),
                control: { allow_launch: allow, installed, instance: null } });
        }
        const report = (revision = randomUUID()) => send({ type: 'launcher_status', state: 'normal', observed_at_ms: Date.now(),
            control: { allow_launch: true, installed: true, instance, software_revision: revision, game_start: true, ...(games && { game_stop: true }) } });
        send({ type: 'hello', mode: 'launcher', version: games ? 8 : 7 });
        // A resident Agent can reconnect before any launcher process or login exists.
        if (initiallyStopped) reportStopped();
        else report();
        await sync();
        async function change(approve, status = 200, device_id = id, scope = login, credential = token, permission) {
            const res = await fetch(origin + '/v1/pc/management', {
                headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'application/json', 'Link-Management': '1' },
                method: 'POST', body: JSON.stringify({ device_id, login: scope, approve, scope: permission }),
            });
            assert.equal(res.status, status);
        }
        async function describe() {
            const res = await fetch(origin + '/v1/pc', { headers: { Authorization: 'Bearer ' + token, 'Link-Management-Login': login } });
            assert.equal(res.status, 200);
            return (await res.json()).management;
        }
        const read = (body) => submitWithRetry(() => owner.softwareDownload(id, phone, body));
        const snapshot = async () => {
            const result = (await owner.devices()).devices.find((pc) => pc.id === id);
            const json = JSON.stringify(result);
            for (const secret of [login, tag, token, phone].filter(Boolean)) assert.ok(!json.includes(secret));
            return result;
        };
        async function stopped(allow, installed) {
            send({ type: 'management_context', context: null, job: null });
            reportStopped(allow, installed);
            await sync();
        }
        async function window(exit, cold = false, caller = owner, controller = phone) {
            const cmd = await (exit ? caller.exitLauncher : caller.openLauncher)(id, randomUUID(), controller);
            const offer = await take('offer');
            assert.equal(offer.management.login, cold ? null : login);
            assert.equal(offer.management.instance, cold ? null : instance);
            assert.equal(offer.management.account_tag, tag);
            assert.equal(offer.management.delegated, true);
            const command_id = cmd.id;
            send({ type: 'received', command_id });
            assert.equal((await take('start')).command_id, command_id);
            send({ type: 'started', command_id });
            send({ type: 'finished', command_id, result: { kind: exit ? 'launcher_exited' : 'window_visible', observed_at_ms: Date.now() } });
            await take('result_ack');
        }
        return { signIn, snapshot, read, change, describe, window, stopped, sync, calls: () => calls,
            report, send, take, instance, frames,
            grant: (approve, scope = 'game_control', status, oldLogin) => change(approve, status, id, oldLogin, token, scope),
            async rejectStart(command_id) {
                const closed = once(ws, 'close');
                send({ type: 'received', command_id });
                await closed;
                assert.ok(!frames.some(frame => frame.type === 'start'));
            },
            async disconnect() {
                const closed = once(ws, 'close');
                ws.close();
                await closed;
                sockets.delete(ws);
            },
            expectRevoked: async () => {
                const frame = await take('management_renewal');
                assert.equal(frame.approved, false);
                assert.equal(frame.job, job.job_id);
                assert.equal(frame.instance, instance);
            },
            control: (action) => read({ action, job_id: job.job_id, request_key: randomUUID(), ...(action !== 'cancel' && { seq: job.seq }) }),
            renew: async () => { context(job.job_id); return (await take('management_renewal')).approved; },
            permit: async () => { send({ type: 'game_install_check', target }); return (await take('game_install_decision')).approved; },
            complete: async () => {
                job = { ...job, phase: 'completed', starts: 1, seq: job.seq + 1, version: '2026.7.30', received: job.total };
                assert.equal((await read()).job.phase, 'completed');
            },
        };
    }

    if (queue) {
        const { checkMemberQueue } = await import('./check-member-queue.mjs');
        return checkMemberQueue({ origin, owner, member, sessions });
    }
    const first = await register('Bay A');
    const { id } = first;
    const share = await first.pc('/qr', { device_id: id, name: first.name });
    const other = (await member.previewAccess(share.qr)).controller_token;
    await member.requestAccess(share.qr, other);
    await owner.decideAccess((await owner.devices()).access[0].id, 'approve', phone);
    // Start the existing registration on the upgraded server without changing its QR history.
    await boot('ApprovedOwner');
    const second = await register('Bay B');
    if (process.argv.includes('--game-control')) {
        const { checkGameControl } = await import('./check-game-control.mjs');
        await checkGameControl({ admin, first, second, phone, other, owner, member, origin, sessions, connect, boot, setup });
        await boot('ApprovedOwner');
    }
    const a = await connect(first);
    const b = await connect(second);
    await a.signIn('one');
    assert.equal((await a.read()).setup_release, release);
    assert.equal(await a.describe(), undefined);
    const before = a.calls();
    const loginB = await a.signIn('launcher-b');
    const denied = { status: 403, code: 'management_approval_required' };
    assert.equal((await a.snapshot()).management.state, 'approval_required');
    assert.equal(await a.describe(), 'required');
    await assert.rejects(a.read(), denied);
    await assert.rejects(a.read(setup()), denied);
    await assert.rejects(a.read({ ...setup(), management: { delegated: true } }), { status: 422 });
    await assert.rejects(owner.exitLauncher(id, randomUUID(), phone), denied);
    await assert.rejects(owner.openLauncher(id, randomUUID(), phone), denied);
    assert.equal(a.calls(), before);
    await a.change(true, 401, id, loginB, sessions[0].access_token);
    await assert.rejects(owner.openLauncher(id, randomUUID(), randomUUID()), { code: 'controller_required' });
    await a.change(true);
    assert.equal(await a.describe(), 'approved');
    const state = await a.snapshot();
    assert.equal(state.management.state, 'approved');
    assert.ok(state.game_download && !state.supported_actions.includes('gameday.start'));
    assert.ok(!state.supported_actions.includes('software.status'));
    assert.ok(!(await member.devices()).devices.find((d) => d.id === id).supported_actions.includes('software.status'));
    await assert.rejects(member.softwareDownload(id, other), { status: 403, code: 'owner_required' });
    await assert.rejects(member.openLauncher(id, randomUUID(), other), { status: 403, code: 'owner_required' });
    await assert.rejects(owner.softwareDownload(id, randomUUID()), { status: 403, code: 'controller_required' });
    await assert.rejects(owner.softwareStatus(id, randomUUID(), phone), { code: 'account_mismatch' });
    await assert.rejects(owner.startSoftware(id, 'view', randomUUID(), phone), { code: 'account_mismatch' });
    await a.window(false);
    await a.window(true);
    console.log('PASS existing QR, same account, PC confirmation, mobile credential denied, Owner open/exit, Member and unknown phone blocked');
    await b.signIn('launcher-b');
    await b.change(true, 409, first.id, loginB);
    await assert.rejects(b.read(), denied);
    await b.signIn('launcher-c');
    await b.change(true);
    assert.equal((await b.read()).setup_release, release);
    assert.equal((await a.read()).setup_release, release);
    await a.signIn('launcher-c');
    await a.change(true, 409, first.id, loginB);
    await assert.rejects(a.read(), denied);
    await a.signIn('launcher-b');
    assert.equal(await a.describe(), 'approved');
    assert.equal((await a.read(setup())).job.phase, 'downloading');
    assert.equal(await a.renew(), true);
    assert.equal((await a.control('pause')).job.phase, 'paused');
    assert.equal((await a.control('resume')).job.phase, 'downloading');
    assert.equal(await a.permit(), true);
    assert.equal(await a.permit(), false);
    await a.complete();
    console.log('PASS scoped grants on two PCs, login switch and return, pause/resume, exactly one install permit and completed job');

    // Respect the normal request rate limits. Refresh the launcher sample on a new socket.
    await boot('ApprovedOwner');
    const c = await connect(first);
    await c.signIn('launcher-b');
    await c.read(setup());
    assert.equal((await c.control('cancel')).job.phase, 'stopped');
    assert.equal(await c.permit(), false);
    await c.read(setup());
    await c.signIn('launcher-c');
    assert.equal(await c.renew(), false);
    await c.signIn('launcher-b');
    assert.equal(await c.permit(), false);
    await c.read(setup());
    const oldRevision = (await c.snapshot()).management.revision;
    assert.equal(await c.renew(), true);
    await c.change(false);
    await c.expectRevoked();
    assert.notEqual((await c.snapshot()).management.revision, oldRevision);
    assert.equal(await c.renew(), false);
    await assert.rejects(c.read(), denied);
    await c.change(true);
    assert.equal(await c.renew(), false);
    assert.equal(await c.permit(), false);
    await c.read(setup());
    await c.change(false);
    assert.equal(await c.permit(), false);
    await c.change(true);
    console.log('PASS cancellation, account change during download, revocation and reapproval cannot revive the original transfer or permit');
    await admin.change({},'StrictAccountMatch');
    for (const policy of ['StrictAccountMatch', undefined, 'VerifiedOwner', 'typo']) {
        await boot(policy);
        const pc = await connect(first);
        await pc.signIn('launcher-b');
        assert.equal(await pc.describe(), 'inactive');
        await assert.rejects(pc.read(), { status: 409, code: 'account_mismatch' });
        await assert.rejects(owner.openLauncher(id, randomUUID(), phone), { status: 409, code: 'account_mismatch' });
        await pc.change(true, 409);
        await pc.signIn('one');
        assert.equal((await pc.read()).setup_release, release);
    }
    await boot('ApprovedOwner');
    assert.equal((await admin.read()).policy.account,'StrictAccountMatch');
    await admin.change({},'ApprovedOwner');
    const restored = await connect(first);
    await restored.signIn('launcher-b');
    assert.equal(await restored.describe(), 'approved');
    assert.equal((await restored.read()).setup_release, release);
    for (const [allow, installed] of [[false, true], [true, false]]) {
        await restored.stopped(allow, installed);
        assert.ok(!(await restored.snapshot()).supported_actions.includes('launcher.open'));
        await assert.rejects(owner.openLauncher(id, randomUUID(), phone), { code: 'launcher_unavailable' });
    }
    await restored.stopped();
    await restored.window(false, true);
    const old = await connect(second, { version: '2' });
    await old.signIn('launcher-c');
    await assert.rejects(old.read(), { code: 'account_mismatch' });
    assert.equal(old.calls(), 0);
    await assert.rejects(owner.openLauncher(second.id, randomUUID(), phone), { code: 'account_mismatch' });
    await boot('ApprovedOwner');
    const downgraded = await connect(second, { version: null });
    await assert.rejects(downgraded.read(), { code: 'account_mismatch' });
    assert.equal(downgraded.calls(), 0);
    await assert.rejects(owner.openLauncher(second.id, randomUUID(), phone), { code: 'account_mismatch' });
    const logout = await connect(first);
    await logout.signIn(null);
    await assert.rejects(logout.read(), { code: 'account_mismatch' });
    await logout.stopped();
    assert.equal((await logout.snapshot()).management.state, 'account_mismatch');
    await assert.rejects(owner.openLauncher(id, randomUUID(), phone), { code: 'account_mismatch' });
    const future = await register('Unknown version');
    const unsupported = await connect(future, { version: '2' });
    await assert.rejects(unsupported.read(), { code: 'account_mismatch' });
    assert.equal(unsupported.calls(), 0);
    await assert.rejects(owner.openLauncher(future.id, randomUUID(), phone), { code: 'account_mismatch' });

    await boot('ApprovedOwner');
    const beforeReboot = await connect(first);
    await beforeReboot.signIn('launcher-b');
    assert.equal(await beforeReboot.describe(), 'approved');
    await beforeReboot.change(false);
    assert.equal(await beforeReboot.describe(), 'required');
    const history = (await owner.devices()).recent_commands;
    await beforeReboot.disconnect();

    async function checkRevokedOnReconnect() {
        const resident = await connect(first, { initiallyStopped: true });
        const pc = await resident.snapshot();
        assert.equal(pc.online, true);
        assert.equal(pc.launcher.state, 'stopped');
        assert.deepEqual(pc.launcher.control, { allow_launch: true, installed: true });
        assert.equal(pc.management.state, 'approval_required');
        for (const action of ['launcher.open', 'launcher.exit', 'software.status']) {
            assert.ok(!pc.supported_actions.includes(action));
        }
        assert.ok(!pc.game_download && !pc.game_install);
        await assert.rejects(owner.openLauncher(id, randomUUID(), phone), denied);
        await assert.rejects(owner.exitLauncher(id, randomUUID(), phone), denied);
        await assert.rejects(resident.read(setup()), { status: 409, code: 'launcher_unavailable' });
        assert.equal(resident.calls(), 0);
        // A heartbeat must be the next reply, with no command offer queued ahead of it.
        await resident.sync();
        assert.deepEqual((await owner.devices()).recent_commands, history);
    }
    await checkRevokedOnReconnect();
    await boot('ApprovedOwner');
    await checkRevokedOnReconnect();
    const otherBay = await connect(second, { initiallyStopped: true });
    const approved = await otherBay.snapshot();
    assert.equal(approved.launcher.state, 'stopped');
    assert.equal(approved.management.state, 'approved');
    assert.ok(approved.supported_actions.includes('launcher.open'));
    console.log('PASS revoked cold start denied on Agent reconnect and server restart, other PC still approved');

    const preview = await owner.previewUnlink(id, phone);
    await owner.unlinkDevice(id, preview.confirmation_id, phone);
    assert.equal((await first.pc()).device_id, null);
    console.log('PASS strict rollback on same DB, missing/invalid/unsupported policy, restoration, unsupported negotiation, unlink');

    if (process.argv.includes('--windows-agent')) {
        const Agent = join(process.env.LINK_TEST_ARTIFACTS, 'bin', 'UneekorLinkAgent', 'debug', 'UneekorLinkAgent.exe');
        const cold = process.argv.includes('--cold-launch');
        const sharedGames = !cold && process.argv.includes('--game-control');
        if (sharedGames) await writeFile(join(scratch, 'test-management-games'), '');
        const marker = join(scratch, 'test-management-cold');
        if (cold) await writeFile(marker, '');
        const env = { UNEEKOR_LINK_AGENT_CONFIG: join(scratch, 'agent.json'), LINK_TEST_ORIGIN: origin };
        await writeFile(env.UNEEKOR_LINK_AGENT_CONFIG, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: cold }));
        await writeFile(join(scratch, 'test-management'), '');
        const agent = launchServer('Agent', ['--initialize'], env, Agent);
        const { host } = await startLauncher({ env, origin, agent }, 'owner', sessions[0], phone);
        let latest;
        const leave = owner.subscribe((s) => { latest = s; });
        const expect = (state) => waitFor(() => {
            if (host.child.exitCode !== null && !(cold && host.child.exitCode === 0)) throw Error(host.output.text);
            return latest?.devices.find((d) => d.name === 'Demo PC' && d.management?.state === state);
        }, state);
        try {
            const pc = await expect('approval_required');
            await assert.rejects(owner.softwareDownload(pc.id, phone), denied);
            await writeFile(join(scratch, 'approveManagement'), '');
            await expect('approved');
            assert.equal((await owner.softwareDownload(pc.id, phone)).job, null);
            const opened = await owner.openLauncher(pc.id, randomUUID(), phone);
            await waitFor(() => latest.recent_commands.some((c) => c.id === opened.id && c.outcome === 'window_visible'), 'managed open');
            if (cold) {
                const closing = await owner.exitLauncher(pc.id, randomUUID(), phone);
                await waitFor(() => latest.recent_commands.some((c) => c.id === closing.id && c.outcome === 'launcher_exited') &&
                    latest.devices.some((d) => d.id === pc.id && d.online && d.launcher?.state === 'stopped' &&
                        d.management?.state === 'approved' && d.supported_actions.includes('launcher.open')), 'closed and approved');
                assert.equal(host.child.exitCode, 0);
                const reopening = await owner.openLauncher(pc.id, randomUUID(), phone);
                const result = await waitFor(() => latest.recent_commands.find((c) => c.id === reopening.id && c.outcome), 'cold launch');
                assert.equal(result.outcome, 'window_visible');
                await waitFor(() => latest.devices.some((d) => d.id === pc.id && d.launcher?.state === 'normal' &&
                    d.management?.state === 'approved' && d.supported_actions.includes('launcher.exit')), 'restored login');
                console.log('PASS delegated Windows exit, normal process termination, cold start, delayed login and existing approval');
            }
            await writeFile(join(scratch, 'revokeManagement'), '');
            await expect('approval_required');
            await assert.rejects(owner.softwareDownload(pc.id, phone), denied);
            await assert.rejects(owner.exitLauncher(pc.id, randomUUID(), phone), denied);
            await assert.rejects(owner.openLauncher(pc.id, randomUUID(), phone), denied);
            console.log('PASS Windows Agent, actual QR, settings and command pipes, WPF permission checks, approve and revoke');
            if (sharedGames) {
                const device = () => latest?.devices.find(d => d.id === pc.id);
                async function result(command, expected) {
                    const done = await waitFor(() => latest.recent_commands.find(c => c.id === command.id && c.outcome), expected);
                    assert.equal(done.outcome, expected);
                }
                async function readGame(state) {
                    const key = randomUUID();
                    const query = await submitWithRetry(() => owner.softwareStatus(pc.id, key, phone));
                    await result(query, 'software_checked');
                    const { software } = await owner.command(query.id, phone);
                    assert.equal(software.occupancy.state, state);
                    return software.revision;
                }
                await writeFile(join(scratch, 'approveGameControl'), '');
                await waitFor(() => device()?.game_control?.state === 'approved', 'game approval');
                const free = await readGame('free');
                await result(await owner.startSoftware(pc.id, 'view', randomUUID(), phone, free), 'view_running');
                await waitFor(() => device()?.launcher?.control?.software_revision !== free, 'running revision');
                const busy = await readGame('busy');
                await result(await owner.stopSoftware(pc.id, 'view', busy, randomUUID(), phone), 'game_stopped');
                await waitFor(() => device()?.launcher?.control?.software_revision !== busy, 'stopped revision');
                await readGame('free');
                await writeFile(join(scratch, 'revokeGameControl'), '');
                await waitFor(() => device()?.game_control?.state === 'approval_required', 'game revocation');
                await assert.rejects(owner.softwareStatus(pc.id, randomUUID(), phone), { code: 'game_control_required' });
                console.log('PASS Windows Agent and WPF game permit, free / start / busy / stop / free, revoke');
            }
        } finally {
            leave();
            if (cold) await unlink(marker);
        }
    }
}

try {
    await verify();
} finally {
    for (const socket of sockets) socket.terminate();
    auth?.closeAllConnections();
    auth?.close();
    await cleanup();
}
