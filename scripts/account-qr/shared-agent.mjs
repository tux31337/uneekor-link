import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { scratch, launch, stop, waitFor } from '../processes.mjs';
import { root } from '../local-tls.mjs';

const exe = path => process.env.LINK_TEST_ARTIFACTS ? join(process.env.LINK_TEST_ARTIFACTS, 'bin', path)
    : fileURLToPath(new URL('../../target/agent012/bin/' + path, import.meta.url));
export const Launcher = exe('VerifyShared/debug/UneekorLauncher.exe');

// The simulated phones share one IP. Retry once with the original key after the server's wait.
export async function submitWithRetry(send) {
    try { return await send(); }
    catch (error) {
        if (error.status !== 429 || !(error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 10)) throw error;
        await delay(error.retryAfterSeconds * 1000);
        return send();
    }
}

export async function preparePending(env, origin) {
    const setup = launch('prepare-pc', ['--pending'], { ...env, LINK_TEST_ORIGIN: origin }, Launcher);
    assert.equal((await once(setup.child, 'exit'))[0], 0);
}

export async function startLauncher({ env, origin, agent, folder = scratch, onHost }, role, session, controller) {
    const host = launch('mock-launcher', [role], {
        ...env, LINK_TEST_CA: root, LINK_TEST_ORIGIN: origin, LINK_TEST_LOGIN: session.access_token,
        LINK_TEST_CLIENT: session.client_id,
        ...(controller && { LINK_TEST_CONTROLLER: controller }),
    }, Launcher, onHost ? 'pipe' : 'ignore');
    onHost?.(host.child);
    const token = await waitFor(async () => {
        for (const child of [agent, host]) {
            if (child.output.error) throw child.output.error;
            if (child.child.exitCode !== null) throw new Error(role + ' exit ' + child.child.exitCode + ' ' + child.output.text);
        }
        return readFile(join(folder, role + '.test'), 'utf8').catch(() => null);
    }, 'PC settings and QR ' + role, 35000);
    return { host, token };
}

export async function checkAgent({ origin, owner, member, app, other, restart }) {
    const Agent = exe('UneekorLinkAgent/debug/UneekorLinkAgent.exe');
    const config = join(scratch, 'agent.json');
    const env = { UNEEKOR_LINK_AGENT_CONFIG: config };
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: false }));
    const boot = (...args) => launch('Agent', args, env, Agent);
    const auto = process.argv.includes('--auto-setup');
    const pending = join(scratch, 'pc.pending.dpapi');
    const active = join(scratch, 'pc.dpapi');
    if (auto) await preparePending(env, origin);
    const encrypted = auto && await readFile(pending);
    let agent = auto ? boot() : boot('--initialize');
    let latest, shared;
    if (process.argv.includes('--game-start')) await owner.devices();
    const unsubscribe = owner.subscribe(s => { latest = s; });
    const leave = member.subscribe(s => { shared = s; });
    const start = (...args) => startLauncher({ env, origin, agent }, ...args);
    try {
        const a = await start('owner', app);
        await waitFor(() => latest?.devices[0]?.monitor?.state === 'connected', 'independent agent');
        const id = latest.devices[0].id;
        assert.ok(!latest.devices[0].supported_actions.includes('launcher.exit'), 'old WPF does not advertise exit');
        await assert.rejects(owner.softwareStatus(id, randomUUID(), a.token), { code: 'unsupported_action' });
        await assert.rejects(owner.exitLauncher(id, randomUUID(), a.token), { code: 'unsupported_action' });
        const result = await owner.openLauncher(id, randomUUID(), a.token);
        await waitFor(() => latest.recent_commands[0]?.outcome === 'window_visible', 'local callback');
        assert.equal(latest.recent_commands[0].id, result.id);
        for (const [scenario, reason] of [['locked', 'session_locked'], ['lost', 'launcher_exit_unconfirmed'],
            ['tray', 'launcher_exit_unconfirmed']]) {
            await writeFile(join(scratch, 'test-exit'), scenario);
            await waitFor(() => latest.devices[0].supported_actions.includes('launcher.exit'), 'exit support');
            const exit = await owner.exitLauncher(id, randomUUID(), a.token);
            const failed = await waitFor(() => latest.recent_commands.find(c => c.id === exit.id && c.outcome), scenario);
            assert.equal(failed.outcome, reason);
            assert.equal(failed.state, scenario === 'locked' ? 'failed' : 'unknown');
            assert.equal(failed.observed_at_ms, null);
            assert.equal(a.host.child.exitCode, null);
            assert.ok(latest.devices[0].online);
        }
        console.log('PASS: simulated Windows lock, pipe loss and tray-only reply never report exit');
        await writeFile(join(scratch, 'test-exit'), 'abnormal');
        const ended = once(a.host.child, 'exit');
        const abnormal = await owner.exitLauncher(id, randomUUID(), a.token);
        const failed = await waitFor(() => latest.recent_commands.find(c => c.id === abnormal.id && c.outcome),
            'abnormal process exit');
        assert.equal(failed.state, 'unknown');
        assert.equal(failed.outcome, 'launcher_exit_unconfirmed');
        assert.equal(failed.observed_at_ms, null);
        assert.equal((await ended)[0], 7);
        await stop(a.host.child);
        await waitFor(() => latest.devices[0]?.launcher?.state === 'stopped', 'launcher unavailable');
        assert.equal(latest.devices[0].monitor, null);
        assert.equal(latest.devices[0].online, true);
        console.log('PASS: nonzero process exit leaves the command unconfirmed, PC online and launcher stopped');
        await stop(agent.child);
        await waitFor(() => !latest.devices[0]?.online, 'agent offline');
        if (auto) {
            assert.deepEqual(await readFile(active), encrypted);
            // Recreate a crash between confirmation on the server and local activation.
            await rename(active, pending);
        }
        agent = boot();
        await waitFor(() => latest.devices[0]?.online && latest.devices[0].id === id, 'DPAPI restore');
        if (auto) {
            assert.deepEqual(await readFile(active), encrypted);
            console.log('PASS: automatic QR approval and lost confirmation recovery without re-enrollment');
        }
        const b = await start('member', other);
        await waitFor(() => latest.access[0], 'shared request');
        await owner.decideAccess(latest.access[0].id, 'approve', a.token);
        await waitFor(() => shared?.devices[0]?.online, 'member device');
        async function control(action, expected) {
            const command = await member.sendCommand(id, action, randomUUID(), b.token);
            const result = await waitFor(() => shared.recent_commands.find(c => c.id === command.id && c.outcome), action);
            assert.equal(result.outcome, expected);
            assert.equal(result.state, 'succeeded');
            assert.ok(result.observed_at_ms > 0);
        }
        for (const [action, expected] of [['launcher.minimize', 'window_minimized'], ['launcher.maximize', 'window_maximized'],
            ['launcher.status', 'window_normal'], ['device.status', 'device_connected']]) {
            await control(action, expected);
        }
        await writeFile(join(scratch, 'hold-sample'), 'test');
        await waitFor(() => readFile(join(scratch, 'sampling')).catch(() => null), 'slow sensor sample');
        await control('launcher.minimize', 'window_minimized');
        console.log('PASS: minimize while WPF is sampling the sensor');
        await writeFile(join(scratch, 'test-software'), 'enabled');
        const revision = await waitFor(() => shared.devices[0]?.launcher?.control?.software_revision, 'v6 software');
        assert.ok(shared.devices[0].supported_actions.includes('software.status'));
        const key = randomUUID();
        const query = await member.softwareStatus(id, key, b.token);
        await waitFor(() => shared?.recent_commands.find(c => c.id === query.id && c.outcome === 'software_checked'),
            'private software observation');
        const detail = await member.command(query.id, b.token);
        assert.equal(detail.software.revision, revision);
        assert.deepEqual(detail.software.products.map(p => p.reason), [null, 'update_required', 'refine_only', 'check_failed']);
        assert.ok(!JSON.stringify(shared).includes('products') && !JSON.stringify(latest).includes('software_checked'));
        assert.equal((await member.softwareStatus(id, key, b.token)).software, undefined);
        await assert.rejects(member.command(query.id), { code: 'controller_required' });
        await assert.rejects(member.command(query.id, a.token), { code: 'controller_required' });
        await assert.rejects(owner.command(query.id, a.token), { status: 404 });
        const receipt = await waitFor(() => readFile(join(scratch, id, query.id + '.done'), 'utf8').catch(() => null), 'receipt');
        assert.deepEqual(JSON.parse(receipt), { kind: 'software_checked', observed_at_ms: detail.observed_at_ms });
        await writeFile(join(scratch, 'changed-software'), 'changed');
        await waitFor(() => shared.devices[0]?.launcher?.control?.software_revision !== revision, 'invalidate');
        assert.equal((await member.command(query.id, b.token)).software, undefined);
        console.log('PASS: v6 Agent, requester binding, four private results, receipt-only journal and invalidation');
        if (process.argv.includes('--game-start')) {
            // The regular v7 Agent never advertises the Debug-only update capability.
            await restart(() => { latest = shared = undefined; }, { enableGameTrial: true });
            await writeFile(join(scratch, 'test-games'), 'enabled');
            await waitFor(() => latest?.devices[0]?.supported_actions.includes('gameday.stop'), 'v8 Agent');
            const { checkUnsupportedUpdate } = await import('../game-install/link-trial.mjs');
            await checkUnsupportedUpdate(origin, id, app, a.token);
            console.log('PASS: regular v7 Agent rejects GameDay update GET and POST as unsupported_action');
            const products = ['gameday', 'view', 'refine_plus', 'aimy'];
            for (const product of products) {
                const read = async () => {
                    const requestKey = randomUUID();
                    const query = await submitWithRetry(() => owner.softwareStatus(id, requestKey, a.token));
                    await waitFor(() => latest.recent_commands.find(c => c.id === query.id && c.outcome === 'software_checked'), 'ready');
                    const detail = await owner.command(query.id, a.token);
                    const receipt = await waitFor(() => readFile(join(scratch, id, query.id + '.done'), 'utf8').catch(() => null), 'private receipt');
                    assert.doesNotMatch(receipt, /Selected player|occupancy|products/);
                    assert.doesNotMatch(JSON.stringify(latest), /Selected player|occupancy/);
                    return detail.software;
                };
                assert.equal((await read()).occupancy.state, 'free');
                const key = randomUUID();
                const start = () => owner.startSoftware(id, product, key, a.token);
                const command = await submitWithRetry(start);
                const complete = await waitFor(() => latest.recent_commands.find(c => c.id === command.id && c.outcome), product);
                assert.equal(complete.state, 'succeeded');
                assert.equal(complete.outcome, product + '_running');
                assert.ok(complete.observed_at_ms > 0);
                assert.equal((await submitWithRetry(start)).id, command.id);
                assert.equal((await owner.command(command.id, a.token)).outcome, complete.outcome);
                const report = await read();
                assert.deepEqual(report.occupancy, { state: 'busy', product, players: ['Selected player'], stoppable: true });
                const stopKey = randomUUID();
                const close = () => owner.stopSoftware(id, product, report.revision, stopKey, a.token);
                const closing = await submitWithRetry(close);
                const closed = await waitFor(() => latest.recent_commands.find(c => c.id === closing.id && c.outcome), product + ' stop');
                assert.equal(closed.outcome, 'game_stopped');
                assert.equal((await submitWithRetry(close)).id, closing.id);
                assert.equal((await owner.command(closing.id, a.token)).state, 'succeeded');
            }
            assert.equal(await readFile(join(scratch, 'starts'), 'utf8'), products.join('\n') + '\n');
            assert.equal(await readFile(join(scratch, 'stops'), 'utf8'), products.join('\n') + '\n');
            console.log('PASS: v8 Windows Agent, private players, verified pipe and simulated WPF, four starts/stops exactly once');
            await restart(() => { latest = shared = undefined; });
            await waitFor(() => latest?.devices[0]?.online && shared?.devices[0]?.online, 'game history recovery');
            assert.ok(!JSON.stringify(shared).includes('.start'));
        }
        await stop(b.host.child);
        console.log('PASS: separate Windows Agent, verified pipes, QR images, masked owner, WSS across launcher exit, DPAPI restart, five simulated controls');

        const retained = await readFile(active);
        const pendingResult = join(scratch, id, randomUUID() + '.pending');
        const report = JSON.stringify({ kind: 'interrupted' });
        await writeFile(pendingResult, report);
        if (auto) {
            // Only the pending file survived the first approval. The owner then
            // unlinked while the Agent was offline, before it could see a PC ID.
            await stop(agent.child);
            await rename(active, pending);
            await waitFor(() => latest.devices[0]?.online === false, 'offline with only pending key');
        }
        const preview = await owner.previewUnlink(id, a.token);
        assert.equal(preview.member_count, 1);
        await owner.unlinkDevice(id, preview.confirmation_id, a.token);
        await waitFor(() => latest.devices.length === 0 && shared.devices.length === 0, 'no old access');
        if (auto) {
            await restart();
            agent = boot();
            await waitFor(() => readFile(active).catch(() => null), 'recover unlinked pending key');
        }
        const fresh = await start('reclaim', other, b.token);
        await waitFor(() => shared?.devices[0]?.monitor?.state === 'connected', 're-registered Agent', 25000);
        const next = shared.devices[0];
        assert.notEqual(next.id, id);
        assert.equal(next.role, 'owner');
        assert.deepEqual(shared.recent_commands, []);
        assert.deepEqual((await owner.devices()).devices, []);
        assert.deepEqual(await readFile(active), retained);
        const opened = await member.openLauncher(next.id, randomUUID(), b.token);
        await waitFor(() => shared.recent_commands[0]?.outcome === 'window_visible', 'new Owner control');
        await waitFor(() => readFile(join(scratch, next.id, opened.id + '.done')).catch(() => null), 'new journal');
        await stop(agent.child);
        await waitFor(() => !shared.devices[0]?.online, 'new registration offline');
        agent = boot();
        await waitFor(() => shared.devices[0]?.online && shared.devices[0].id === next.id, 'new registration restored');
        assert.equal(await readFile(pendingResult, 'utf8'), report);
        // The deployed window-only policy does not negotiate v5. The same Agent must reconnect as v4.
        await waitFor(() => shared.devices[0]?.supported_actions.includes('launcher.exit'), 'new Owner exit support');
        await restart(() => { shared = undefined; }, { windowControlsOnly: true });
        const legacy = await waitFor(() => shared?.devices[0]?.launcher?.state === 'normal' && shared.devices[0],
            'v4 after disabling exit', 30000);
        assert.equal(legacy.id, next.id);
        assert.equal(legacy.supported_actions.length, 5);
        assert.equal(legacy.launcher.control, undefined);
        await assert.rejects(member.exitLauncher(next.id, randomUUID(), b.token), { code: 'unsupported_action' });
        const show = await member.openLauncher(next.id, randomUUID(), b.token);
        await waitFor(() => shared.recent_commands.find(c => c.id === show.id)?.outcome === 'window_visible', 'v4 Show');
        await stop(fresh.host.child);
        await waitFor(() => shared.devices[0]?.launcher?.state === 'unknown', 'v4 after launcher stopped');
        const disabled = await member.openLauncher(next.id, randomUUID(), b.token);
        await waitFor(() => shared.recent_commands.find(c => c.id === disabled.id)?.outcome === 'occupancy_unknown',
            'v4 launch refusal');
        console.log('PASS: same Agent and registration negotiated v4, retained Show and mapped launch refusal');
        console.log('PASS: ' + (auto ? 'unlinked pending key after restart' : 'live unlink') +
            ', same installation, new owner, separate journal and control after re-registration');
    } finally {
        unsubscribe();
        leave();
    }
}
