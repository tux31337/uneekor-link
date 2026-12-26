import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { root } from '../local-tls.mjs';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { buildSettings } from './shared-web.mjs';
import { preparePending, submitWithRetry } from './shared-agent.mjs';

export async function connect(pipe, host, timeout) {
    const socket = await waitFor(async () => {
        if (host?.output.error) throw host.output.error;
        if (host && host.child.exitCode !== null) throw new Error('WPF startup failed: ' + host.output.text);
        const client = createConnection('\\\\.\\pipe\\' + pipe);
        try {
            await once(client, 'connect');
            return client;
        } catch (error) {
            client.destroy();
            if (error.code !== 'ENOENT' && error.code !== 'EBUSY') throw error;
        }
    }, 'WPF control pipe', timeout);
    const lines = createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
    return async step => {
        socket.write(step + '\n');
        const { done, value } = await lines.next();
        if (step === 'exit') {
            assert.ok(done);
            return;
        }
        if (done) {
            if (host) await waitFor(() => host.child.exitCode !== null, 'WPF exit');
            throw new Error('WPF exited during ' + step + ': ' + (host?.output.text ?? ''));
        }
        return value;
    };
}

async function closeTestWindow(wpf, control) {
    await control('exit');
    // The control pipe closes before WPF drains its worker and child process,
    // removes the temporary service (if present) and releases WebView2.
    await waitFor(() => wpf.child.exitCode !== null || wpf.child.signalCode !== null,
        'VerifyWpf ' + wpf.child.pid + ' shutdown', 35000);
    assert.equal(wpf.child.exitCode, 0, wpf.output.text);
}

export async function checkSharedPc({ origin, appOrigin = origin, agentCa = root, directory, app, other, launcher, restart, trial, gameUpdate, mail, android }) {
    assert.equal(process.platform, 'win32');
    const home = directory ? join(directory, 'launcher') : process.env.LINK_WPF_DIR;
    assert.ok(home && isAbsolute(home), 'Set LINK_WPF_DIR to an isolated launcher build');
    const artifacts = process.env.LINK_TEST_ARTIFACTS ?? fileURLToPath(new URL('../../target/agent012/', import.meta.url));
    const test = join(artifacts, 'bin/VerifyWpf/debug');
    const Agent = trial?.agent ?? (directory ? join(directory, 'agent/UneekorLinkAgent.exe') : join(artifacts, 'publish/UneekorLinkAgent.exe'));
    // Exercise the sanitized Seoul launcher with a fixture web key and the separate verification host.
    const kit = directory || process.env.LINK_TEST_KIT === '1';
    const bin = kit ? join(scratch, 'kit', 'launcher') : scratch;
    const separate = !directory && !trial && process.env.LINK_TEST_ARTIFACTS;
    const Launcher = join(bin, separate ? 'VerifyWpf.exe' : 'UneekorLauncher.exe');
    const config = join(scratch, 'agent.json');
    const env = { LINK_WPF_DIR: home, UNEEKOR_LINK_AGENT_CONFIG: config, LINK_TEST_PIPE: randomUUID() };
    const extended = !trial && !directory && !gameUpdate;
    let product;
    const engine = gameUpdate && /^--game-download-(engine|setup)$/.test(process.argv[3]);
    await using fixture = engine ? await (await import('../game-install/launcher-install.mjs')).fixture(
        env, artifacts, process.argv[3].endsWith('setup') ? 'setup' : 'update') : null;
    if (gameUpdate) {
        assert.ok(separate && !kit && new URL(origin).hostname === 'localhost');
        env.LINK_TEST_GAME_UPDATE = '1';
        if (['--game-download-registration', '--game-download-review'].includes(process.argv[3])) {
            env.UNEEKOR_LINK_GAMEDAY_DOWNLOAD = '1';
            env.LINK_TEST_GAMEDAY_SOURCE = 'registration';
            if (process.argv[3] === '--game-download-review') {
                const { productReview } = await import('../game-install/product-review.mjs');
                product = await productReview(env, artifacts);
            }
        } else if (process.argv[3] === '--game-download-cache') {
            env.UNEEKOR_LINK_GAMEDAY_DOWNLOAD = '1';
            if (android) env.LINK_TEST_ANDROID_DOWNLOAD = '1';
            env.LINK_TEST_GAMEDAY_CACHE = fileURLToPath(new URL('../../target/qa-025/', import.meta.url));
        } else if (process.argv[3] === '--game-download-release') {
            env.UNEEKOR_LINK_GAMEDAY_DOWNLOAD = '1';
            env.LINK_TEST_GAMEDAY_SOURCE = 'release';
        }
        if (process.argv[3].startsWith('--game-install-')) {
            env.LINK_TEST_INSTALL_TRIAL = process.argv[3].slice('--game-install-'.length);
            if (env.LINK_TEST_INSTALL_TRIAL === 'service') {
                assert.equal(process.env.LINK_TEST_PC_SERVICE, 'register-restart-remove');
                env.LINK_TEST_PC_SERVICE = process.env.LINK_TEST_PC_SERVICE;
            }
            for (const name of ['Trial.exe', 'Trial.sig']) {
                await copyFile(join(test, name), join(scratch, name));
            }
        }
        const { buildHome } = await import('../game-install/link-trial.mjs');
        await buildHome(!!env.LINK_TEST_ANDROID_DOWNLOAD);
    }
    const games = extended && process.argv.includes('--game-start');
    if (!gameUpdate) await buildSettings(scratch, { switchAccount: true, gameEvents: games });
    if (kit) {
        // Cold starts have no parent web shell. Use a synthetic sibling .env and a conflicting environment value.
        await mkdir(bin, { recursive: true });
        const web = join(scratch, 'uneekor-launcher-web');
        await mkdir(web);
        await writeFile(join(web, '.env'), 'NEXT_PUBLIC_API_KEY="shared-pc-fixture"\r\n');
        env.NEXT_PUBLIC_API_KEY = 'unexpected';
        env.LINK_TEST_KIT = '1';
    }
    // Only the temporary test host can be started by this Agent, even during the cold start test.
    for (const file of await readdir(test, { withFileTypes: true })) {
        if (file.isFile() && /\.(dll|json)$/.test(file.name)) {
            await copyFile(join(test, file.name), join(bin, file.name));
        }
    }
    await copyFile(join(test, 'VerifyWpf.exe'), Launcher);
    async function boot(allowLaunch, args = []) {
        await writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: agentCa, AllowLaunch: allowLaunch }));
        return launch('Agent', args, env, Agent);
    }
    const [owner, member, third] = trial?.clients ?? [app, other, launcher].map(session => createLinkClient(appOrigin, () => session));
    const empty = await boot(false);
    const exitCode = async child => (await once(child, 'exit', { signal: AbortSignal.timeout(10000) }))[0];
    assert.equal(await exitCode(empty.child), 3, 'ordinary startup without credentials');
    if (extended) {
        const offline = launch('VerifyWpf', [], env, Launcher);
        const ui = await connect(env.LINK_TEST_PIPE, offline);
        await ui('settingsOffline');
        await ui('exit');
        await waitFor(() => offline.child.exitCode !== null, 'offline WPF shutdown');
        assert.equal(offline.child.exitCode, 0);
        console.log('PASS: sign-in fixture opens settings without an Agent and shows an error without a QR');
    }
    if (trial) {
        const blocked = await boot(false, ['--initialize']);
        assert.equal(await exitCode(blocked.child), 3, 'no public enrollment');
        await trial.provision(scratch);
    }
    const auto = !trial && !directory && process.argv.includes('--auto-setup');
    if (games) await Promise.all([owner.devices(), member.devices()]);
    if (auto) await preparePending(env, origin);
    let agent = await boot(false, trial || auto ? [] : ['--initialize']);
    let snapshot, shared;
    const unsubscribe = owner.subscribe(value => { snapshot = value; }, state => {
        if (state === 'disconnected') snapshot = undefined;
    });
    const leave = member.subscribe(value => { shared = value; }, state => {
        if (state === 'disconnected') shared = undefined;
    });
    await using source = env.LINK_TEST_INSTALL_TRIAL &&
        await (await import('../game-install/download-source.mjs')).downloadSource(test, env.LINK_TEST_INSTALL_TRIAL);
    if (source) env.LINK_TEST_DOWNLOAD_PORT = source.port;
    // A failed assertion must still signal the elevated manager to remove the lab service.
    let closeServiceWindow;
    try {
        const host = launch('VerifyWpf', [], env, Launcher);
        const startupTimeout = env.LINK_TEST_INSTALL_TRIAL === 'service' ? 120000 :
            env.LINK_TEST_INSTALL_TRIAL ? 45000 : undefined;
        const ui = await connect(env.LINK_TEST_PIPE, host, startupTimeout);
        if (env.LINK_TEST_INSTALL_TRIAL === 'service') {
            closeServiceWindow = () => closeTestWindow(host, ui);
        }
        await ui('settings');
        const cancelled = await ui('register');
        if (extended) {
            await ui('settingsGuards');
            console.log('PASS: WebView2 rejects foreign origin, page and owner, drops replies after navigation and account switch');
        }
        await ui('cancel');
        await assert.rejects(owner.previewAccess(cancelled), { status: 404 });
        if (android) {
            assert.ok((fixture || env.LINK_TEST_ANDROID_DOWNLOAD) && !trial && !directory && !kit);
            const { checkAndroid } = await import('../game-install/android-trial.mjs');
            try {
                await checkAndroid({ origin, android, ui, device: () => snapshot?.devices[0], fixture, artifacts });
            } finally {
                if (host.child.exitCode === null) await closeTestWindow(host, ui);
            }
            return;
        }
        const claim = await ui('register');
        const first = await owner.previewAccess(claim);
        assert.equal(first.intent, 'claim');
        const a = first.controller_token;
        assert.equal((await owner.requestAccess(claim, a)).state, 'awaiting_pc');
        await ui('claim');
        assert.equal((await owner.devices()).devices.length, 0);
        await ui('confirm');
        const device = () => snapshot?.devices[0];
        await waitFor(() => device()?.launcher?.state === 'tray', 'WPF hidden window');
        if (extended) {
            const revision = device().launcher.control.software_revision;
            await ui('sameAccount');
            await waitFor(() => device()?.launcher?.control?.software_revision &&
                device().launcher.control.software_revision !== revision, 'new login revision');
            console.log('PASS: same-account sign-in drops the old settings reply and invalidates product checks');
        }
        let id = device().id;
        assert.equal(device().role, 'owner');
        assert.equal(device().name, 'Link QA');
        const duplicate = launch('Agent', [], env, Agent);
        assert.equal(await exitCode(duplicate.child), 1, 'second Agent blocked by installation lock');
        assert.ok(device().online);
        console.log('PASS: ordinary startup requires enrollment, only one Agent per installation');
        console.log('PASS: WebView2 v2 QR cancellation, masked applicant, PC confirmation, registered owner');

        const invite = await ui('share');
        const preview = await member.previewAccess(invite);
        assert.equal(preview.intent, 'request');
        assert.equal(preview.owner_hint, 'on****@example.com');
        const b = preview.controller_token;
        assert.equal((await member.requestAccess(invite, b)).state, 'pending');
        await ui('registered');
        await assert.rejects(member.openLauncher(id, randomUUID(), b), { status: 404 });
        let request = await waitFor(() => snapshot.access[0], 'pending member');
        await owner.decideAccess(request.id, 'approve', a);
        await waitFor(() => shared?.devices[0]?.role === 'member', 'member access');
        if (gameUpdate) {
            const { checkGameUpdate } = await import('../game-install/link-trial.mjs');
            let wpf = host;
            let control = ui;
            async function restartAgent(whileOffline) {
                assert.ok((engine || ['reconnect', 'disconnect'].includes(env.LINK_TEST_INSTALL_TRIAL)) && separate && !kit);
                const previous = agent.child;
                const observed = device().launcher.observed_at_ms;
                const window = wpf.child;
                const installPid = engine ? window.pid : Number(await control('gameHostPid'));
                assert.ok(installPid > 0);
                assert.equal(previous.exitCode, null);
                await stop(previous);
                await waitFor(() => device()?.id === id && device().online === false, 'trial Agent offline');
                await whileOffline();
                // Reuse the existing configuration and PC credential without enrollment.
                agent = launch('Agent', [], env, Agent);
                await waitFor(() => {
                    if (agent.output.error) throw agent.output.error;
                    assert.equal(agent.child.exitCode, null, 'Trial Agent exited on reconnect');
                    const pc = device();
                    return pc?.id === id && pc.online && pc.launcher?.state === 'normal' &&
                        pc.launcher.observed_at_ms > observed;
                }, 'same PC and fresh launcher sample after Agent restart', 25000);
                assert.equal(device().role, 'owner');
                assert.notEqual(agent.child.pid, previous.pid);
                assert.equal(wpf.child, window);
                assert.equal(window.exitCode, null);
                if (!engine) assert.equal(Number(await control('gameHostPid')), installPid);
                return { agent_before: previous.pid, agent_after: agent.child.pid, wpf: window.pid, host: installPid };
            }
            async function restartWpf({ job_id, release_id, seq }, crash = false) {
                assert.ok((env.LINK_TEST_INSTALL_TRIAL || env.LINK_TEST_GAMEDAY_CACHE || product || engine) && separate && !kit);
                const previous = wpf.child;
                if (crash) await stop(previous);
                else await closeTestWindow(wpf, control);
                // Keep the Agent, server, registration and scratch directory. Only the
                // test window gets the last job observed by the owner (no lookup ticket).
                const pipe = randomUUID();
                wpf = launch('VerifyWpf', [], {
                    ...env, LINK_TEST_PIPE: pipe, ...(env.LINK_TEST_INSTALL_TRIAL
                        ? { LINK_TEST_INSTALL_RESUME: JSON.stringify({ job_id, release_id, seq }) } : {}),
                }, Launcher);
                control = await connect(pipe, wpf, startupTimeout);
                assert.notEqual(wpf.child.pid, previous.pid);
                await control('gameHome');
                await waitFor(() => device()?.id === id && device().online && device().launcher?.state === 'normal',
                    'same PC after VerifyWpf restart');
                assert.equal(agent.child.exitCode, null);
            }
            async function replacePhone() {
                const session = mail.newOwnerSession();
                const phone = createLinkClient(appOrigin, () => session);
                assert.equal((await phone.controllers(a)).current_id, null);
                const token = await mail.replacePhone(owner, a, phone);
                assert.equal((await owner.controllers(a)).current_id, null);
                assert.ok((await phone.controllers(token)).current_id);
                assert.ok((await phone.devices()).devices.some(pc => pc.id === id && pc.role === 'owner' && pc.online));
                return { session, token };
            }
            if (fixture) {
                await fixture.check({ origin, app, other, id, a, b, ui: step => control(step), device, restartWpf, restartAgent, restart, replacePhone });
            } else if (process.argv.includes('--game-download-replay')) {
                const { replayRelease } = await import('../game-install/check-release.mjs');
                await replayRelease(ui);
            } else if (product) {
                await product.check({ origin, app, other, id, a, b, ui, device, restartWpf });
            } else if (env.LINK_TEST_GAMEDAY_SOURCE === 'registration') {
                const { checkRegistration } = await import('../game-install/check-release.mjs');
                await checkRegistration({ origin, app, other, id, a, b, ui, device });
            } else if (env.LINK_TEST_GAMEDAY_CACHE) {
                const { checkRecovery } = await import('../game-install/check-release.mjs');
                await checkRecovery({ origin, app, other, id, a, b, ui, device, restartWpf });
            } else if (process.argv[3] === '--game-download-release') {
                const { checkRelease } = await import('../game-install/check-release.mjs');
                await checkRelease({ origin, app, other, id, a, b, ui, device, restart, WebSocket });
            } else await checkGameUpdate({ origin, app, other, id, a, b, replacePhone, WebSocket, ui: step => control(step),
                restart, restartAgent, restartWpf, device, source, install: env.LINK_TEST_INSTALL_TRIAL });
            if (!closeServiceWindow) await closeTestWindow(wpf, control);
            return;
        }
        assert.equal((await third.devices()).devices.length, 0);
        await assert.rejects(third.openLauncher(id, randomUUID(), a), { status: 403 });
        assert.equal(await ui('observe'), 'tray');
        if (extended) {
            assert.ok(device().supported_actions.includes('launcher.exit'));
            assert.ok(device().supported_actions.includes('software.status'));
            const { software_revision, ...control } = device().launcher.control;
            assert.ok(software_revision);
            assert.deepEqual(control, { allow_launch: false, installed: true });
            assert.ok(!shared.devices[0].supported_actions.includes('launcher.exit'));
            await assert.rejects(member.exitLauncher(id, randomUUID(), b), { status: 403, code: 'owner_required' });
        }
        console.log('PASS: masked owner before and during sharing, pending blocked, A approved B, launcher C denied');

        function submit(client, token, action, key) {
            return submitWithRetry(() => client.sendCommand(id, action, key, token));
        }
        async function control(client, token, action, expected, state) {
            const key = randomUUID();
            const command = await submit(client, token, action, key);
            const result = await waitFor(() => {
                const current = client === owner ? snapshot : shared;
                return current?.recent_commands.find(c => c.id === command.id && c.outcome);
            }, action, 25000);
            assert.equal(result.outcome, expected, action + ' returned ' + result.outcome);
            assert.equal(result.state, state ? 'succeeded' : 'failed');
            if (state) {
                assert.ok(result.observed_at_ms > 0);
                assert.equal(await ui('observe'), state);
            }
            return { key, id: command.id };
        }
        async function software(client, token, reason, window) {
            const command = await control(client, token, 'software.status', 'software_checked', window);
            const detail = await client.command(command.id, token);
            assert.equal(detail.software.revision, device().launcher.control.software_revision);
            assert.deepEqual(detail.software.products.map(p => p.product), ['gameday', 'view', 'refine_plus', 'aimy']);
            assert.ok(detail.software.products.every(p => p.license === 'unknown' && p.reason === reason && p.state === 'blocked'));
            assert.ok(!JSON.stringify(snapshot).includes(reason) && !JSON.stringify(shared).includes(reason));
            return detail;
        }
        if (extended) await software(owner, a, 'account_mismatch', 'tray');
        if (games) {
            // This account has no product report cached by WPF. A late release must
            // still reach the phone without polling, opening the launcher or starting a game.
            const revision = () => device()?.launcher?.control?.software_revision;
            const before = revision();
            await ui('busy');
            await waitFor(() => revision() && revision() !== before, 'WPF occupancy change');
            const occupied = revision();
            await ui('idle');
            await waitFor(() => revision() && revision() !== occupied, 'WPF release after game close');
            const released = await software(owner, a, 'account_mismatch', 'tray');
            assert.notEqual(released.software.revision, occupied);
            console.log('PASS: WPF occupancy and release reach the app subscription without a cached product check');
            const starts = ['gameday.start', 'view.start', 'refine_plus.start', 'aimy.start'];
            assert.deepEqual(device().supported_actions.filter(a => a.endsWith('.start')), starts);
            assert.ok(!shared.devices[0].supported_actions.some(a => a.endsWith('.start')));
            for (const action of starts)
                await assert.rejects(submit(owner, a, action, randomUUID()), { code: 'conditions_changed' });
            assert.equal(await ui('observe'), 'tray');
            console.log('PASS: WPF v7 capability, wrong launcher account prevents every start, tray preserved');
            await ui('gameNavigation');
            assert.equal(await ui('observe'), 'tray');
            console.log('PASS: WPF confirmed starts route four games once, exit returns home, tray preserved');
        }
        await control(owner, a, 'launcher.status', 'window_tray', 'tray');
        const opened = await control(member, b, 'launcher.open', 'window_visible', 'normal');
        await control(owner, a, 'launcher.minimize', 'window_minimized', 'minimized');
        const previous = device().launcher.observed_at_ms;
        await restart();
        await waitFor(() => device()?.launcher?.state === 'minimized' &&
            device().launcher.observed_at_ms > previous && shared?.devices[0]?.online, 'live state after server restart');
        assert.equal((await member.openLauncher(id, opened.key, b)).id, opened.id);
        assert.equal(await ui('observe'), 'minimized');
        const scan = await ui('share');
        const c = (await third.previewAccess(scan)).controller_token;
        await third.requestAccess(scan, c);
        await ui('registered');
        const pending = await waitFor(() => snapshot?.access.find(r => !r.approved), 'launcher user request');
        assert.equal(pending.applicant_hint, 'th****@example.com');
        await assert.rejects(third.openLauncher(id, randomUUID(), c), { status: 404 });
        await owner.decideAccess(pending.id, 'reject', a);
        await assert.rejects(third.openLauncher(id, randomUUID(), c), { status: 404 });
        console.log('PASS: WSS after server restart, replay without restoring, pending and rejected C denied');
        const stale = await ui('share');
        assert.equal((await third.previewAccess(stale, c)).intent, 'request');
        const initialRevision = device().launcher?.control?.software_revision;
        await ui('switchAccount');
        if (extended) {
            await waitFor(() => device()?.launcher?.control?.software_revision &&
                device().launcher.control.software_revision !== initialRevision, 'launcher account invalidation');
            await software(member, b, 'device_not_configured', 'minimized');
            console.log('PASS: private software results for mismatched Owner and matching Member, window unchanged');
        }
        await assert.rejects(third.requestAccess(stale, c), { status: 404 });
        await assert.rejects(third.previewAccess(stale, c), { status: 404 });
        assert.equal((await owner.devices()).devices[0].id, id);
        assert.equal((await member.devices()).devices[0].role, 'member');
        await control(owner, a, 'launcher.open', 'occupancy_unknown');
        if (extended) await control(owner, a, 'launcher.exit', 'occupancy_unknown');
        assert.equal(await ui('observe'), 'minimized');
        await ui('startInterface');
        if (extended) {
            const client = new WebSocket('ws://127.0.0.1:' + await ui('interfacePort'));
            const message = async () => (await once(client, 'message', { signal: AbortSignal.timeout(5000) }))[0].toString();
            assert.equal(await message(), 'connected');
            await control(owner, a, 'launcher.exit', 'simulator_busy');
            client.send('still connected');
            assert.equal(await message(), 'still connected');
            client.close();
            await once(client, 'close');
            await ui('update');
            await control(owner, a, 'launcher.exit', 'update_in_progress');
            await ui('updated');
            assert.equal(await ui('observe'), 'minimized');
            console.log('PASS: Owner-only exit, missing interface, live client preserved, update rejected');
        }
        await control(member, b, 'launcher.maximize', 'window_maximized', 'maximized');
        await control(owner, a, 'launcher.minimize', 'window_minimized', 'minimized');
        await control(member, b, 'device.status', 'device_not_configured', 'minimized');
        await waitFor(() => device()?.monitor?.state === 'not_configured', 'WPF device observation');
        console.log('PASS: launcher account switch cancelled the old QR, kept PC roles and blocked restore until ready');
        if (!trial && !directory) {
            // Unlink only a PC created in the local, disposable account server.
            const stale = await ui('share');
            assert.equal((await third.previewAccess(stale, c)).intent, 'request');
            const preview = await owner.previewUnlink(id, a);
            assert.equal(preview.member_count, 1);
            await owner.unlinkDevice(id, preview.confirmation_id, a);
            await waitFor(() => snapshot?.devices.length === 0 && shared?.devices.length === 0, 'both accounts unlinked');
            await assert.rejects(third.requestAccess(stale, c), { status: 404 });
            await assert.rejects(member.command(opened.id), { status: 404 });
            const again = await ui('register');
            assert.notEqual(again, stale);
            assert.equal((await owner.previewAccess(again, a)).intent, 'claim');
            await owner.requestAccess(again, a);
            await ui('claim');
            await ui('confirm');
            await waitFor(() => device()?.online && device().id !== id, 'new registration after WPF confirmation');
            id = device().id;
            assert.deepEqual(snapshot.recent_commands, []);
            assert.deepEqual(snapshot.access, []);
            await assert.rejects(member.openLauncher(id, opened.key, b), { status: 404 });
            const rejoin = await ui('share');
            assert.equal((await member.previewAccess(rejoin, b)).intent, 'request');
            await member.requestAccess(rejoin, b);
            await ui('registered');
            const replacement = await waitFor(() => snapshot.access[0], 'new PC membership');
            assert.notEqual(replacement.id, request.id);
            request = replacement;
            await owner.decideAccess(request.id, 'approve', a);
            await waitFor(() => shared?.devices[0]?.id === id, 'reapproved on new PC');
            await assert.rejects(member.openLauncher(id, opened.key, b), { code: 'request_key_conflict' });
            console.log('PASS: WebView2 cleared sharing QR, fresh Owner approval, new membership and no command replay');
        }
        const beforeLogout = await ui('share');
        assert.equal((await third.previewAccess(beforeLogout, c)).intent, 'request');
        const beforeSignOut = extended && await software(member, b, 'device_not_configured', 'minimized');
        await ui('logout');
        if (extended) {
            await waitFor(() => device()?.launcher?.control?.software_revision &&
                device().launcher.control.software_revision !== beforeSignOut.software.revision, 'sign-out invalidation');
            assert.equal((await member.command(beforeSignOut.id, b)).software, undefined);
            await software(owner, a, 'login_required', 'minimized');
        }
        await ui('busy');
        await control(owner, a, 'launcher.open', 'simulator_busy');
        if (extended) await control(owner, a, 'launcher.exit', 'simulator_busy');
        await assert.rejects(third.requestAccess(beforeLogout, c), { status: 404 });
        assert.equal(await ui('observe'), 'minimized');
        await ui('idle');
        // Windows restores the last non-minimized state, including a previously maximized window.
        await control(owner, a, 'launcher.open', 'window_visible', 'maximized');
        await control(member, b, 'launcher.minimize', 'window_minimized', 'minimized');
        await owner.decideAccess(request.id, 'revoke', a);
        await waitFor(() => shared?.devices.length === 0, 'revoked access');
        await assert.rejects(member.openLauncher(id, randomUUID(), b), { status: 404 });
        assert.equal(await ui('observe'), 'minimized');
        console.log('PASS: WPF window observations, unconfigured device, unavailable interface, busy, logout and revocation');

        async function resultFor(command, outcome, state = 'succeeded') {
            const result = await waitFor(() => snapshot?.recent_commands.find(c => c.id === command.id && c.outcome),
                outcome, 26000);
            assert.equal(result.outcome, outcome);
            assert.equal(result.state, state);
            assert.equal(result.observed_at_ms > 0, state === 'succeeded');
            assert.equal((await owner.command(command.id)).outcome, outcome);
        }
        async function stopped() {
            await waitFor(() => device()?.launcher?.state === 'stopped' && device().monitor === null, 'process stopped');
            assert.equal(device().id, id);
            assert.equal(device().online, true);
        }
        if (extended) {
            // A rate-limit retry could outlast the two-second exit and test a later Show instead.
            // Start this group in a fresh submission window shared by all three test accounts.
            await delay(10000);
            await ui('delayExit');
            const key = randomUUID();
            const exit = await owner.exitLauncher(id, key, a);
            assert.equal((await submit(owner, a, 'launcher.exit', key)).id, exit.id);
            assert.equal((await submit(owner, a, 'launcher.exit', randomUUID())).id, exit.id);
            await assert.rejects(owner.openLauncher(id, randomUUID(), a), { code: 'command_in_progress' });
            assert.equal(host.child.exitCode, null);
            assert.equal((await owner.command(exit.id)).outcome, null);
            await resultFor(exit, 'launcher_exited');
            await stopped();
            await resultFor(await submit(owner, a, 'launcher.status', randomUUID()), 'launcher_stopped');
            await resultFor(await submit(owner, a, 'launcher.exit', randomUUID()), 'launcher_already_stopped');
            console.log('PASS: delayed process exit, duplicate taps, concurrent Show blocked, already stopped and same PC online');
        } else await ui('exit');
        await waitFor(() => host.child.exitCode !== null, 'WPF shutdown');
        assert.equal(host.child.exitCode, 0);
        if (!extended) await waitFor(() => device()?.launcher?.state === 'unknown' && device()?.monitor?.state === 'unknown',
            'window and device cleared after WPF exit');
        assert.equal(device().online, true);
        await control(owner, a, 'launcher.open', extended ? 'launch_disabled' : 'occupancy_unknown');
        await stop(agent.child);
        await waitFor(() => device()?.online === false, 'Agent offline');
        await assert.rejects(submit(owner, a, 'launcher.open', randomUUID()), { code: 'device_offline' });
        // Allow the Agent's first three-second status request to fail before starting the server.
        await restart(async () => {
            const early = await boot(true);
            await delay(3500);
            assert.equal(early.child.exitCode, null, 'Agent exited while waiting for the server');
            const second = launch('Agent', [], env, Agent);
            assert.equal(await exitCode(second.child), 1, 'startup lock while server is down');
        });
        await waitFor(() => device()?.online && device().id === id && shared?.devices.length === 0, 'Agent reconnect', 30000);
        assert.equal(snapshot.devices.length, 1);
        assert.equal(device().role, 'owner');
        await assert.rejects(member.openLauncher(id, randomUUID(), b), { status: 404 });
        console.log('PASS: offline command denied, single Agent before server startup, same PC and revoked membership');
        if (extended) {
            await rename(Launcher, Launcher + '.absent');
            await waitFor(() => device()?.launcher?.control?.installed === false, 'missing installation');
            await control(owner, a, 'launcher.open', 'launcher_not_installed');
            await rename(Launcher + '.absent', Launcher);
            await waitFor(() => device()?.launcher?.control?.installed && device().launcher.control.allow_launch, 'restored launch');
        }
        const key = randomUUID();
        const opening = await submit(owner, a, 'launcher.open', key);
        assert.equal((await submit(owner, a, 'launcher.open', key)).id, opening.id);
        const cold = await connect(env.LINK_TEST_PIPE);
        try {
            const result = await waitFor(() => snapshot?.recent_commands.find(c => c.id === opening.id && c.outcome),
                'WPF cold start');
            assert.equal(result.outcome, 'window_visible');
            assert.equal(result.state, 'succeeded');
            assert.ok(result.observed_at_ms > 0);
            assert.equal(await cold('observe'), 'normal');
            assert.equal((await submit(owner, a, 'launcher.open', key)).id, opening.id);
            if (extended) {
                await cold('tray');
                await waitFor(() => device()?.launcher?.state === 'tray', 'tray before Exit');
                await resultFor(await submit(owner, a, 'launcher.exit', randomUUID()), 'launcher_exited');
                await stopped();
                await resultFor(await submit(owner, a, 'launcher.open', randomUUID()), 'window_visible');
                const again = await connect(env.LINK_TEST_PIPE);
                assert.equal(await again('observe'), 'normal');
                await waitFor(() => device()?.launcher?.state === 'normal', 'restored launcher');
                await resultFor(await submit(owner, a, 'launcher.exit', randomUUID()), 'launcher_exited');
                await stopped();
                console.log('PASS: isolated tray Exit, Show, visible Exit, same Agent and registration');
            }
        } finally { if (!extended) await cold('exit'); }
        console.log('PASS: launcher exit, disabled launch, Agent restart and isolated WPF cold start');
    } finally {
        unsubscribe();
        leave();
        if (closeServiceWindow) await closeServiceWindow();
    }
}
