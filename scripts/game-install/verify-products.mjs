// Run with verify-refine.mjs --products. A fresh local DB, then a fresh temporary
// installation per case. The only child is the non-elevated VerifyLauncherUpdate host.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { waitFor } from '../processes.mjs';
import { mobileInstall } from './mobile-install.mjs';
import { appSubscription, pcScreen } from './verify-install-play.mjs';

const require = createRequire(new URL('../../../uneekor-mobileapp/package.json', import.meta.url));
const { hookRuntime } = require('./scripts/tests/lib/hook-runtime.cjs');
const { load } = require('./scripts/tests/lib/connection-test-harness.cjs');
const web = name => fileURLToPath(new URL('../../../uneekor-launcher-web/src/features/software/lib/' + name + '.ts', import.meta.url));
const { isLinkDownload, linkProducts } = load(web('link-download'), { './software-policy': load(web('software-policy'), {}) });
const products = { gameday: 'Gameday', aimy: 'Aimy', refine_plus: 'RefinePlus', refine: 'Refine', view: 'View' };

export function productHost() {
    const folder = process.env.LINK_VERIFY_LAUNCHER_DIR ??
        fileURLToPath(new URL('../../windows/VerifyLauncherUpdate/bin/Debug/net8.0-windows10.0.17763.0', import.meta.url));
    const dll = resolve(folder, 'VerifyLauncherUpdate.dll');
    const child = spawn('dotnet', [dll, '--product-host'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const exit = once(child, 'exit');
    let tail = Promise.resolve();
    function call(type, fields = {}) {
        tail = tail.then(async () => {
            child.stdin.write(JSON.stringify({ type, ...fields }) + '\n');
            const line = await lines.next();
            assert.ok(!line.done, 'WPF fixture stopped at ' + type);
            return JSON.parse(line.value);
        });
        return tail;
    }
    return { call, async close() { child.stdin.end(); assert.equal((await exit)[0], 0); } };
}

export async function verifyProducts({ origin, account, phone, owner, id, token, WebSocket, restart }) {
    const v8 = process.argv.includes('--queue-v8');
    const multi = v8 || process.argv.includes('--queue');
    const version = v8 ? 8 : 7;
    const probe = process.argv.includes('--product-starts');
    if (probe) assert.ok(!process.stdin.isTTY && !process.stdout.isTTY, 'Use check_starts.py --products');
    const log = probe ? console.error : console.log;
    const pipe = probe && createInterface({ input: process.stdin, crlfDelay: Infinity });
    const replies = pipe && pipe[Symbol.asyncIterator]();
    const connect = () => new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
        headers: { Authorization: 'Bearer ' + token, 'Link-Device-Id': id, 'Link-Protocol': String(version),
            ...(v8 && { 'Link-Management': '1', 'Link-Game-Control': '1' }),
            'Link-Game-Download': '1', 'Link-Product-Catalog': '1', 'Link-Download-Details': '1', 'Link-Product-Trial': '1',
            ...(multi && { 'Link-Download-Queue': '1' }) },
    });
    let ws = connect();
    await once(ws, 'open');
    const { call, close } = productHost();
    let instance = randomUUID();
    let login = randomUUID();
    const revision = randomUUID();
    const send = frame => ws.send(JSON.stringify(frame));
    const context = (job = null) => send({ type: 'management_context', job, context: { instance, login, game_control: true,
        account_tag: createHash('sha256').update(id + '\naccount:' + account.uid).digest('hex') } });
    const renewed = new Set();
    const announce = () => send({ type: 'launcher_status', state: 'normal', observed_at_ms: Date.now(),
        control: { allow_launch: true, installed: true, instance, software_revision: revision, game_start: true, ...(v8 && { game_stop: true }) } });
    const mobile = mobileInstall(origin, () => ({ owner: account, token: phone }));
    const read = request => mobile.gameInstall(id, request, true);
    const decisions = [], commands = new Map(), acks = new Set(), launches = [], requests = [];
    const software = (connected = true, dual = true) => call('software', { connected, dual });
    let checked, current, error, screens;
    async function receive(frame) {
        const { command_id, type } = frame;
        if (type === 'management_renewal') {
            assert.equal(frame.approved, true);
            assert.equal(frame.instance, instance);
            assert.ok(frame.queue_session);
            renewed.add(frame.job);
        } else if (type === 'game_download') {
            if (frame.request) requests.push(frame.request);
            const result = await call(type, frame);
            send({ type: 'game_download_reply', call_id: frame.call_id, result });
        } else if (type === 'game_install_decision') {
            decisions.push(frame);
        } else if (type === 'offer') {
            commands.set(command_id, frame);
            send({ type: 'received', command_id });
        } else if (type === 'start') {
            const { action, software: offered } = commands.get(command_id);
            send({ type: 'started', command_id });
            let result;
            if (action === 'software.status') {
                const rows = await software();
                checked = (await call('info')).status?.phase;
                result = { kind: 'software_checked', products: rows };
            } else {
                assert.equal(action, current + '.start');
                assert.equal(checked, 'completed');
                const game = (await software()).find(item => item.product === current);
                assert.equal(game.state, 'ready');
                assert.equal(game.license, 'valid');
                assert.equal(offered.instance, instance);
                assert.equal(offered.revision, revision);
                if (replies) {
                    process.stdout.write(JSON.stringify({ action, command_id, ...offered }) + '\n');
                    const reply = await replies.next();
                    assert.ok(!reply.done, 'WPF start probe exited');
                    result = JSON.parse(reply.value);
                    assert.equal(result.kind, current + '_running');
                } else result = { kind: current + '_running' };
                launches.push(action);
            }
            send({ type: 'finished', command_id, result: { ...result, observed_at_ms: Date.now() } });
        } else if (type === 'result_ack') {
            commands.delete(command_id);
            acks.add(command_id);
        }
    }
    const listen = () => ws.on('message', data => receive(JSON.parse(data)).catch(e => { error = e; }));
    listen();
    function healthy() { if (error) throw error; }
    send({ type: 'hello', mode: 'launcher', version });
    if (v8) context();
    announce();
    let timer = setInterval(announce, 2500);
    // Limit a pair of integration cases to one server submission window.
    let lastPair = 0, cases = 0;
    async function pace() {
        if (cases++ % 2) return;
        await delay(Math.max(0, lastPair + 10100 - Date.now()));
        lastPair = Date.now();
    }
    const waitPhase = phase => waitFor(async () => {
        healthy();
        const info = await call('info');
        if (info.status?.phase === 'stopped' && phase !== 'stopped') assert.fail(JSON.stringify(info));
        if (info.status?.phase === phase) return info;
    }, phase, 8000);
    async function permit() {
        const target = await waitFor(async () => (await call('game_install_poll', { expires_at_ms: Date.now() + 3000 })).target,
            'installer reached final grant', 4000);
        send({ type: 'game_install_check', target });
        const decision = await waitFor(() => decisions.shift(), 'one server grant', 3000);
        assert.deepEqual(decision.target, target);
        assert.equal(decision.approved, true);
        await call(decision.type, decision);
        send({ type: 'game_install_check', target });
        assert.equal((await waitFor(() => decisions.shift(), 'repeat refused', 3000)).approved, false);
    }
    async function compare(data, phase) {
        const pc = (await waitPhase(phase)).status;
        const { job } = data;
        assert.deepEqual([job.job_id, job.phase, job.seq, job.received, job.total],
            [pc.id, pc.phase, pc.seq, pc.received, pc.total]);
        assert.equal(pc.percent, ['downloading', 'paused', 'interrupted'].includes(phase) ?
            Math.floor(100 * job.received / job.total) : null);
        assert.ok(isLinkDownload({ ...pc, jobId: pc.id, releaseId: job.release_id, version: job.version, simulated: true }));
        assert.ok(linkProducts(job.release_id).includes(products[current]));
        assert.ok(pc.jobAction);
        assert.equal(data.job_action, pc.jobAction);
        await screens?.check({ ...job, job_action: pc.jobAction }, pc.percent);
    }

    async function reconnect(app, render, job, advance) {
        const submitted = requests.length;
        const action = render().transfer.data.job_action;
        assert.ok(action);
        await app.disconnect();
        assert.equal(render().transfer, undefined);
        if (advance) await advance();
        await waitFor(() => app.live, 'app resubscribed', 5000);
        const restored = await waitFor(() => {
            const transfer = render().transfer;
            return transfer?.data?.job && transfer;
        }, 'GET after reconnect', 5000);
        assert.equal(restored.data.job.job_id, job.job_id);
        assert.equal(restored.data.job_action, action);
        assert.equal(restored.playJob, undefined);
        assert.equal(requests.length, submitted);
        return restored;
    }

    async function exerciseControls(product, app, render, first) {
        // The WPF source stops at a part boundary. Observe each PC change through
        // the normal phone timer before touching a button on that same card.
        const check = async phase => {
            const { status } = await waitPhase(phase);
            const view = await waitFor(() => {
                const v = render();
                return v.transfer?.data?.job?.seq === status.seq && !v.transfer.sending && v;
            }, 'phone follows ' + phase, 8000);
            const { data } = view.transfer;
            assert.equal(data.job.job_id, first.job_id);
            await compare(data, phase);
            const bars = view.contents.filter(n => n.props.accessibilityRole === 'progressbar');
            assert.equal(bars.length, phase === 'stopped' ? 0 : 1);
            if (bars.length) assert.equal(bars[0].props.accessibilityValue.now, status.percent);
            return data.job;
        };
        const press = async action => {
            const { transfer, contents } = render();
            const { job_id, seq } = transfer.data.job;
            const label = action === 'cancel' ? 'common.cancel' : 'pc.install-' + action;
            const button = contents.find(n => n.props.accessibilityLabel?.endsWith(' ' + label))?.props;
            assert.ok(button && !button.disabled, product + ' ' + action);
            const submitted = requests.length;
            button.onPress();
            if (action === 'cancel') {
                assert.equal(requests.length, submitted);
                render().dialog.onDismiss();
                assert.equal(render().dialog, undefined);
                button.onPress();
                const { primary } = render().dialog;
                assert.equal(primary.label, 'pc.install-cancel-confirm');
                primary.onPress();
                primary.onPress();
            }
            await waitFor(() => !render().transfer.sending, action);
            assert.equal(requests.length, submitted + 1);
            const request = requests[submitted];
            assert.deepEqual([request.action, request.job_id, request.seq], [action, job_id, action === 'cancel' ? undefined : seq]);
        };
        const local = async action => {
            const request = await screens?.click(action);
            return call(action, request && { job_id: request.jobId, seq: request.seq });
        };
        await waitFor(async () => (await call('info')).reads >= (product === 'view' ? 1 : 2), 'first bytes');
        await check('downloading');
        await local('pause');
        const paused = await check('paused');
        assert.equal(paused.received, product === 'view' ? 0 : 1000);
        assert.deepEqual((await reconnect(app, render, paused)).data.job, paused);
        await press('resume');
        await check('downloading');
        await press('pause');
        await check('paused');
        await screens?.settings();
        await local('resume');
        await check('downloading');
        if (product === 'refine' || product === 'gameday') await local('cancel');
        else await press('cancel');
        assert.equal((await check('stopped')).reason, 'canceled');
        assert.equal((await call('info')).starts, 0);
        log('PASS', product, 'phone and PC buttons, subscription recovery, resume, cancel, no installer');
    }

    async function run(product, state, rights, mode = 'normal') {
        if (rights && state !== 'current') await pace();
        current = product;
        checked = undefined;
        await call('init', { product, state, rights, hold: mode === 'controls', interrupt: mode === 'interrupt', revoke: mode === 'revoked' });
        const data = await read();
        assert.equal(data.simulated, true);
        assert.equal(data.catalog.products.length, 5);
        const card = mobile.forProduct(data, product);
        if (!rights || state === 'current') {
            assert.equal(card, undefined);
            assert.equal(data.trial_releases.length, 0);
            assert.equal((await call('info')).reads, 0);
            return;
        }
        const setup = state !== 'old';
        await screens?.open(product, state);
        const action = setup ? 'setup' : 'update';
        assert.equal(mobile.startActionFor(card), action);
        const storage = data.catalog.products.find(c => c.release_id === card.release_id).storage;
        assert.ok(storage && storage.total > 0 && storage.install_required > 0 && storage.reusable === 0);
        assert.equal(mobile.storageNeeds(storage).missing, 0);
        assert.deepEqual(data.trial_releases, [card.release_id]);
        const release = card.release_id;
        if (state === 'standalone' && (rights & 1)) {
            assert.equal(data.catalog.products.find(o => o.product === 'refine').state, 'update');
            assert.ok(release.includes('-setup-'));
        }
        const before = launches.length;
        const auto = (mode === 'normal' || mode === 'disconnect') && product !== 'refine';
        const runtime = hookRuntime();
        const starts = [];
        const sendCommand = async (device_id, action) => {
            const accepted = await mobile.sendCommand({ device_id, action, request_key: randomUUID() }, phone);
            await waitFor(() => { healthy(); return acks.has(accepted.id); }, action);
            const detail = await mobile.command(accepted.id, phone);
            assert.equal(detail.state, 'succeeded');
            return detail;
        };
        const command = (...args) => sendCommand(...args).catch(e => { error = e; return null; });
        const screen = pcScreen(runtime, mobile, { sendLinkCommand: command, fetchSoftwareCommand: key => mobile.command(key, phone) }, product);
        const snapshot = await mobile.devices(true);
        const device = snapshot.devices.find(row => row.id === id);
        const app = mode === 'controls' || mode === 'disconnect' ? appSubscription(origin, mobile) : null;
        const render = () => {
            healthy();
            const view = screen({ device, snapshot: app?.snapshot ?? snapshot, controllerId: account.client_id, live: app?.live ?? true, busy: false,
                startCommand: null, startMessage: null, onStart: action => starts.push(command(id, action)) });
            assert.ok(!view.transfer?.error, view.transfer?.error);
            return view;
        };
        const refresh = async phase => {
            await waitPhase(phase);
            render().transfer.send();
            const response = await waitFor(() => {
                const status = render().transfer.data;
                if (status?.job?.phase === phase) return status;
            }, 'phone ' + phase);
            await compare(response, phase);
            return response;
        };
        try {
            const apply = view => view.contents.find(n =>
                ['pc.install-now', 'pc.install-update'].includes(n.props.label) && !n.props.disabled)?.props;
            const files = view => view.contents.find(n => n.props.label === 'pc.install-download-only')?.props;
            let controls = await waitFor(() => {
                const view = render();
                return view.transfer?.data && (auto ? view.button?.disabled === false : apply(view)) && view;
            }, product + ' ready for ' + action);
            if (state === 'standalone' && (rights & 1)) {
                assert.ok(controls.contents.some(n => n.props.children === 'pc.install-refine-unified'));
                assert.equal(apply(controls).label, 'pc.install-update');
            }
            if (mode === 'cache') {
                const beforeDownload = requests.length;
                const button = files(controls);
                assert.equal(button.disabled, false);
                button.onPress();
                button.onPress();
                await refresh('downloaded');
                assert.equal(requests.length, beforeDownload + 1);
                assert.equal(requests[beforeDownload].action, 'start');
                assert.equal(requests[beforeDownload].release_id, release);
                assert.equal((await call('info')).starts, 0);
                assert.equal(launches.length, before);
                controls = render();
                assert.equal(controls.transfer.playJob, undefined);
                assert.equal(controls.transfer.data.job_action, 'start');
                const retained = controls.transfer.data.catalog.products.find(c => c.release_id === release).storage;
                assert.equal(retained.reusable, retained.total);
                assert.equal(retained.download_required, 0);
                assert.equal(files(controls), undefined);
                assert.ok(controls.contents.some(n => n.props.children === 'pc.install-downloaded'));
            }
            const submitted = requests.length;
            if (auto) {
                controls.button.onPress();
                const button = render().dialog.primary;
                button.onPress();
                button.onPress();
            } else {
                if (product === 'refine') assert.equal(controls.button, undefined);
                apply(controls).onPress();
            }
            const first = await waitFor(() => {
                const state = render().transfer;
                if (state.data?.job?.phase === 'downloading') return state;
            }, 'accepted');
            assert.equal(requests.length, submitted + 1);
            const request = requests[submitted];
            assert.equal(request.action, action);
            assert.equal(request.release_id, release);
            assert.equal(first.playProduct, auto ? product : undefined);
            assert.equal(first.data.job_action, action);
            if (mode === 'controls') {
                await exerciseControls(product, app, render, first.data.job);
                assert.equal(launches.length, before);
                return;
            }
            if (mode === 'interrupt') {
                const interrupted = await refresh('interrupted');
                assert.equal(interrupted.job.received, 1000);
                first.send('cancel', product); // stale phase, ignored
                render().transfer.send('resume', product);
                await waitFor(() => !render().transfer.sending, 'resumed');
            }
            if (mode === 'revoked') {
                const denied = await refresh('stopped');
                const info = await call('info');
                assert.equal(denied.job.reason, 'license_required');
                assert.equal(info.checks, 2);
                assert.equal(info.starts, 0);
                assert.equal(info.applied, null);
                if (state === 'standalone') assert.equal(info.standalone, '2.3.9');
                assert.ok(!(await call('game_install_poll', { expires_at_ms: Date.now() + 3000 })).target);
                assert.equal(launches.length, before);
                log('PASS', product, 'license revoked before permit, no installer or launch');
                return;
            }
            const verifying = await refresh('verifying');
            assert.equal(verifying.job.job_id, first.data.job.job_id);
            assert.equal((await read(request)).job.job_id, verifying.job.job_id);
            if (mode === 'cancel') {
                render().transfer.send('cancel', product);
                await refresh('stopped');
                assert.equal((await call('info')).starts, 0);
                return;
            }
            await permit();
            const installing = await refresh('installing');
            assert.equal(launches.length, before);
            if (mode === 'disconnect') {
                const restored = await reconnect(app, render, installing.job, async () => {
                    await call('finish');
                    await waitPhase('checking');
                });
                assert.equal(restored.canceledPlayJob, installing.job.job_id);
                assert.ok(render().contents.some(n => n.props.children === 'pc.install-play-canceled'));
                await compare(restored.data, 'checking');
            } else {
                await call('finish');
                await refresh('checking');
            }
            assert.equal(launches.length, before);
            if (mode === 'mismatch') await call('mismatch');
            await call('confirm');
            if (mode === 'mismatch') {
                const failed = await refresh('repair_required');
                assert.equal(failed.job.reason, 'user_registration');
                assert.equal(launches.length, before);
                return;
            }
            const done = await refresh('completed');
            const info = await call('info');
            const target = product === 'refine' ? 'refine_plus' : product;
            assert.equal(info.applied, target);
            assert.equal(info.installed, release.split('-').pop());
            assert.equal(info.installed, done.job.version);
            assert.equal(info.starts, 1);
            assert.equal(info.reads, (product === 'view' ? 1 : 2) + Number(mode === 'interrupt'));
            if (state === 'standalone') assert.equal(info.standalone, '2.3.9');
            assert.equal(done.trial_releases.length, 0);
            assert.equal(mobile.controlsFor(mobile.forProduct(done, product)).length, 0);
            if (product === 'refine') assert.equal((await software()).find(p => p.product === 'refine_plus').license, 'refine_only');
            if (product === 'gameday') assert.equal((await software(true, false)).find(p => p.product === product).reason, 'dual_display_required');
            if (product !== 'refine') assert.equal((await software(false)).find(p => p.product === product).reason, 'device_disconnected');
            const shouldLaunch = auto && mode !== 'disconnect';
            await waitFor(() => { render(); return checked === 'completed' && (!shouldLaunch || starts.length); }, 'post-install check')
                .catch(e => {
                    const { game, transfer } = render();
                    console.error({ product, state, mode, checked, game, play: transfer.playProduct, starts: starts.length });
                    throw e;
                });
            await Promise.all(starts);
            render();
            assert.equal(launches.length, before + Number(shouldLaunch));
            assert.equal(starts.length, Number(shouldLaunch));
            assert.equal((await read(request)).job.starts, 1);
            log('PASS', product, state, rights, mode, action, info.installed, 'installer=1 launch=' + starts.length);
        } finally {
            app?.stop();
            runtime.unmount();
        }
    }

    try {
        if (process.argv.includes('--sync')) {
            const { productScreens } = await import('./verify-transfer-sync.mjs');
            screens = await productScreens();
        }
        await waitFor(async () => (await owner.devices()).devices[0]?.game_download, 'agent');
        if (multi) {
            await mobile.devices(true);
            await call('init', { queue: true, hold: true });
            const idle = await read();
            assert.equal(idle.queue?.length, 0);
            const batch = mobile.queueRequest(idle, [], 'install', randomUUID);
            assert.equal(batch.items.length, 4);
            const staged = await call('stage', { release_id: batch.items[0].release_id });
            assert.equal(staged.pc_files.length, 1);
            const pcJob = (await read()).queue[0];
            assert.equal(pcJob.job_id, staged.pc_files[0]);
            assert.equal(pcJob.job_action, 'start');
            const control = (action, job) => read({ action, request_key: randomUUID(), job_id: job.job_id,
                ...(action === 'cancel' ? {} : { seq: job.seq }) });
            const paused = await control('pause', pcJob);
            assert.equal(paused.job.phase, 'paused');
            const resumed = await control('resume', paused.job);
            assert.equal((await control('cancel', resumed.job)).job.reason, 'canceled');
            assert.equal((await call('info')).starts, 0);
            log('PASS PC-origin local file, mobile pause, resume and cancel, no install authority');
            await call('init', { queue: true, hold: true });
            const accepted = await read(batch);
            const ids = data => Array.from(data.queue, j => j.job_id);
            assert.equal(new Set(ids(accepted)).size, 4);
            assert.deepEqual(ids(await read(batch)), ids(accepted));
            await waitFor(async () => (await call('info')).reads === 2, 'two downloads');
            const running = await read();
            assert.equal(running.queue.filter(j => j.phase === 'downloading').length, 2);
            if (v8) {
                ids(running).forEach(job => context(job));
                await waitFor(() => { healthy(); return renewed.size === 4; }, 'four independent management renewals');
                log('PASS v8 management renewal per queue job');
            }
            const first = running.queue.find(j => j.phase === 'downloading');
            const legacy = request => fetch(origin + '/v1/devices/' + id + '/gameday-update?catalog=true', {
                headers: { Authorization: 'Bearer ' + account.access_token, 'Client-Id': account.client_id,
                    'Link-Controller-Token': phone, 'Link-Product-Catalog': '1', 'Link-Protocol': '7',
                    'Content-Type': 'application/json' },
                method: request ? 'POST' : 'GET', body: JSON.stringify(request),
            });
            const previous = await (await legacy()).json();
            assert.equal(previous.job, null);
            assert.equal(previous.queue, undefined);
            assert.equal((await legacy({ action: 'cancel', request_key: randomUUID(), job_id: first.job_id })).status, 409);
            assert.equal((await read()).queue.find(j => j.job_id === first.job_id).phase, 'downloading');
            log('PASS legacy v7 phone cannot see or cancel a queue job');
            await call('pause', { job_id: first.job_id, seq: first.seq });
            await waitFor(async () => (await read()).queue.find(j => j.job_id === first.job_id)?.phase === 'paused', 'PC pause');
            clearInterval(timer);
            ws.terminate();
            await restart();
            ws = connect();
            await once(ws, 'open');
            listen();
            send({ type: 'hello', mode: 'launcher', version });
            if (v8) context();
            announce();
            await waitFor(async () => (await owner.devices()).devices[0]?.game_download, 'reconnected Agent');
            assert.deepEqual(ids(await read()), ids(accepted));
            assert.deepEqual(ids(await read(batch)), ids(accepted));
            assert.equal((await call('info')).starts, 0);
            await call('restart');
            instance = randomUUID();
            login = randomUUID();
            if (v8) context();
            announce();
            timer = setInterval(announce, 2500);
            await delay(150);
            const restored = await read();
            assert.deepEqual(ids(restored), ids(accepted));
            assert.ok(restored.queue.every(j => ['interrupted', 'paused'].includes(j.phase)));
            await call('release');
            for (const { job_id, seq } of restored.queue) {
                await read({ action: 'resume', request_key: randomUUID(), job_id, seq });
            }
            await waitFor(async () => (await read()).queue.filter(j => j.phase === 'install_wait').length === 3, 'three waiting');
            for (let n = 0; n < 4; n++) {
                await permit();
                if (n === 0) {
                    await waitFor(async () => (await read()).queue.filter(j => j.phase === 'installing').length === 1, 'one installer');
                    await call('finish');
                    await call('confirm');
                }
            }
            await waitFor(async () => (await read()).queue.filter(j => j.phase === 'completed').length === 4, 'all installed');
            assert.equal((await call('info')).starts, 4);
            log('PASS mobile, Rust, WPF, five licenses, replay, PC pause, server restart, Agent reconnect, WPF restart, four distinct one-use grants');
            return;
        }
        for (const state of ['missing', 'standalone', 'old', 'current']) {
            for (const rights of [0, 1, 2, 3]) await run(rights & 2 ? 'refine_plus' : 'refine', state, rights);
        }
        for (const product of ['view', 'gameday', 'aimy']) {
            for (const state of ['missing', 'old', 'current']) await run(product, state, 1);
        }
        for (const product of Object.keys(products)) {
            const state = product.startsWith('refine') ? 'standalone' : 'missing';
            const rights = product === 'refine_plus' ? 3 : 1;
            await run(product, 'old', rights, 'controls');
            await run(product, state, rights, 'cache');
            await run(product, state === 'standalone' ? state : 'old', rights, 'revoked');
            if (product !== 'refine') await run(product, product === 'refine_plus' ? state : 'old', rights, 'disconnect');
        }
        await run('aimy', 'old', 1, 'interrupt');
        await run('view', 'old', 1, 'cancel');
        await run('gameday', 'old', 1, 'mismatch');
        healthy();
        log('PASS 25 catalogs, five file-only and apply flows, interruption, verification cancel, registration mismatch, five revoked licenses blocked');
    } finally {
        if (pipe) { pipe.close(); process.stdin.pause(); }
        clearInterval(timer);
        ws.terminate();
        await screens?.close();
        await close();
    }
}
