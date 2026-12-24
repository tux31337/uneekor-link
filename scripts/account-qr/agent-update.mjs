import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { host, listen, root } from '../local-tls.mjs';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { Launcher, preparePending, startLauncher } from './shared-agent.mjs';
import { checkTransitions } from './agent-transition.mjs';
import { checkLogin } from './agent-login.mjs';
import { reservationRelay } from './agent-reservation-recovery.mjs';

// Caddy still terminates TLS. The phone and PC registration bypass both trial relays.
export async function startRelay(port) {
    const reservations = reservationRelay(port);
    const server = createServer(reservations.handle);
    const relay = attachAgentSockets(server, port);
    const upstream = host + ':' + await listen(server);
    relay.route = '\n\treverse_proxy /v1/agent ' + upstream + '\n\treverse_proxy ' + reservations.path + ' ' + upstream;
    relay.reservations = reservations;
    return relay;
}

export function attachAgentSockets(server, port, observe, protocol = 6) {
    const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false });
    const frames = [], devices = [];
    let drop, blocked = false, hold, held, offline;
    sockets.on('headers', headers => headers.push('Link-Protocol: ' + protocol));
    server.on('upgrade', (request, socket, head) => {
        socket.on('error', () => socket.destroy());
        const device = request.headers['link-device-id'];
        if (blocked || (offline && offline === device) || request.url !== '/v1/agent') return socket.destroy();
        const headers = { 'x-forwarded-for': host };
        for (const name of ['authorization', 'link-device-id', 'link-protocol', 'link-game-start', 'link-policy-notifications']) {
            if (request.headers[name]) headers[name] = request.headers[name];
        }
        const upstream = new WebSocket('ws://' + host + ':' + port + '/v1/agent', {
            headers, handshakeTimeout: 5000, perMessageDeflate: false,
        });
        upstream.on('error', () => socket.destroy());
        upstream.on('close', () => socket.destroy());
        socket.on('close', () => upstream.terminate());
        upstream.on('upgrade', response => assert.equal(response.headers['link-protocol'], String(protocol)));
        upstream.on('open', () => sockets.handleUpgrade(request, socket, head, agent => {
            devices.push(device);
            agent.device = device;
            agent.on('error', () => upstream.terminate());
            function forward(to, data) {
                const frame = JSON.parse(data);
                if (frame.type === 'hello') assert.equal(frame.version, protocol);
                observe?.(device, frame);
                if (frame.command_id) frames.push(frame);
                if (drop === frame.type) {
                    drop = undefined;
                    blocked = true;
                    agent.terminate();
                    upstream.terminate();
                } else if (hold === frame.type) {
                    hold = undefined;
                    held = () => to.send(data, { binary: false });
                } else if (to.readyState === WebSocket.OPEN) to.send(data, { binary: false });
            }
            agent.on('message', data => forward(upstream, data));
            upstream.on('message', data => forward(agent, data));
        }));
    });
    return {
        devices, frames,
        dropNext(type) { drop = type; },
        get blocked() { return blocked; },
        pauseConnections() { blocked = true; },
        disconnect(device) {
            const clients = [...sockets.clients].filter(agent => agent.device === device);
            assert.equal(clients.length, 1);
            offline = device;
            clients[0].terminate();
        },
        resume(delayAck = false) {
            if (delayAck) this.holdNext('result_ack');
            blocked = false;
            offline = undefined;
        },
        holdNext(type) {
            assert.equal(hold, undefined);
            held = undefined;
            hold = type;
        },
        get held() { return held; },
        reconnect() {
            assert.equal(sockets.clients.size, 1);
            for (const agent of sockets.clients) agent.terminate();
        },
        close() {
            for (const agent of sockets.clients) agent.terminate();
            sockets.close();
            server.close();
            server.closeAllConnections();
        },
    };
}

const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const read = path => readFile(path, 'utf8');

export async function prepareProfile(origin, name) {
    const folder = join(scratch, name);
    const config = join(folder, 'agent.json');
    // The local Caddy fixture binds only 127.0.0.1. Avoid spending the short lease on
    // repeated IPv6 connection attempts when Windows resolves localhost to ::1 first.
    const env = { UNEEKOR_LINK_AGENT_CONFIG: config, DOTNET_SYSTEM_NET_DISABLEIPV6: '1' };
    const Agent = join(folder, 'app', 'UneekorLinkAgent.exe');
    const source = build => join(process.env.LINK_TEST_ARTIFACTS, build, 'UneekorLinkAgent.exe');
    await mkdir(join(folder, 'app'), { recursive: true });
    await copyFile(source('A'), Agent);
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: false }));
    await preparePending(env, origin);
    return { folder, env, origin, Agent, config, source };
}

async function withProfile(origin, name, check) {
    const profile = await prepareProfile(origin, name);
    const { folder, env, Agent, config, source } = profile;
    const original = await digest(config);
    const key = await digest(join(folder, 'pc.pending.dpapi'));
    const a = await digest(source('A')), b = await digest(source('B'));
    assert.notEqual(a, b);
    // The parent owns A independently so an updater crash cannot stop it or orphan it on test failure.
    const agent = launch('trial-agent', ['--run'], env, Agent);
    const startUpdater = device => launch('update-host', ['--update'], {
        ...env, LINK_TEST_ORIGIN: origin, LINK_TEST_AGENT_PID: String(agent.child.pid),
        ...(device && { LINK_TEST_REGISTERED_PC: device }),
    }, Launcher, 'pipe');
    let updater = startUpdater();
    async function duplicate() {
        const { child, output } = startUpdater();
        child.stdin.end();
        await waitFor(() => child.exitCode !== null || output.error, 'duplicate updater exit', 5000);
        assert.equal(child.exitCode, 0, output.text);
        assert.equal(output.text.trim(), 'Updater busy');
    }
    async function restartUpdater(device, waitForPause, command = 'download') {
        const before = updater.output.text.length;
        if (waitForPause) {
            updater.child.stdin.write(command + '\n');
            await waitForPause();
        }
        await duplicate();
        assert.equal(updater.child.exitCode, null);
        assert.equal(updater.output.text.slice(before), '', 'Updater must still be paused');
        await stop(updater.child);
        assert.equal(agent.child.exitCode, null);
        updater = startUpdater(device);
        await step(null, 'A attached');
    }
    async function step(input, expected) {
        const { child, output } = updater;
        const offset = input ? output.text.length : 0;
        if (input) child.stdin.write(input + '\n');
        const response = await waitFor(() => {
            if (output.error) throw output.error;
            if (child.exitCode !== null) throw new Error('Update host stopped: ' + output.text);
            const response = output.text.slice(offset).trim();
            if (!response) return false;
            if (Array.isArray(expected)) assert.ok(expected.includes(response), 'Unexpected transition: ' + response);
            else assert.equal(response, expected);
            return response;
        }, String(expected), 35000);
        const phase = response.split(' ').at(-1);
        if (phase === 'Committed' || phase === 'WaitingForConnection') {
            await waitFor(() => agent.child.exitCode !== null, 'A exited');
            assert.equal(agent.child.exitCode, 0, agent.output.text);
            assert.equal(JSON.parse(await read(join(folder, 'update', 'attempt.json'))).Phase, phase);
            assert.equal(await digest(Agent), b);
            assert.equal(await digest(join(folder, 'update', 'previous.exe')), a);
            assert.equal(await digest(config), original);
            const file = response.startsWith('Pending ') ? 'pc.pending.dpapi' : 'pc.dpapi';
            assert.deepEqual((await readdir(folder)).filter(f => f.endsWith('.dpapi')), [file]);
            assert.equal(await digest(join(folder, file)), key);
        }
        return phase;
    }
    async function defer(reason, device = 'none') {
        const snapshot = async () => Promise.all((await readdir(folder)).sort()
            .filter(f => f.startsWith('agent.json') || f.endsWith('.dpapi'))
            .map(async f => [f, await digest(join(folder, f))]));
        const before = await snapshot();
        await step('transition ' + device, reason + ' Deferred');
        assert.deepEqual(await snapshot(), before);
        assert.equal(await digest(Agent), a);
        assert.ok(!(await readdir(folder)).includes('update'), 'No candidate or attempt on refusal');
    }
    try {
        await step(null, 'A ready');
        await check({ env, folder, agent, origin, step, defer, restartUpdater, duplicate });
    } finally {
        const { child, output } = updater;
        child.stdin.end();
        await waitFor(() => child.exitCode !== null || child.signalCode || output.error, 'graceful shutdown');
        assert.equal(child.exitCode, 0, output.text);
        await stop(agent.child);
    }
    return profile;
}

export async function checkUpdate({ origin, owner, app, relay, restart, focus }) {
    assert.ok(process.env.LINK_TEST_ARTIFACTS, 'Build the local trial with verify-agent-update.ps1 -Connection');
    if (focus !== '--commands') await checkLogin(await prepareProfile(origin, 'login'), relay);
    const controller = await checkTransitions({ withProfile, origin, owner, app, relay, restart, focus });
    if (focus === '--commands') return;
    const prior = relay.devices.length;

    const profile = await withProfile(origin, 'registered', async trial => {
        const { folder, step } = trial;
        await writeFile(join(folder, 'count-actions'), '');
        const { host: launcher, token } = await startLauncher(trial, 'owner', app, controller);
        let latest;
        const unsubscribe = owner.subscribe(snapshot => { latest = snapshot; });
        try {
            const online = () => latest?.devices[0]?.online;
            await waitFor(() => online() && latest.devices[0].monitor?.state === 'connected', 'registered A');
            const device = latest.devices[0].id;
            await step(device, 'A registered');
            const journal = (id, suffix) => join(folder, device, id + '.' + suffix);
            const done = id => waitFor(() => read(journal(id, 'done')).catch(() => null), 'Agent result ack');
            const send = (action, key) => owner.sendCommand(device, 'launcher.' + action, key, token);
            const baseline = await send('open', randomUUID());
            const receipt = await done(baseline.id);
            for (const [drop, action, outcome] of [
                ['finished', 'minimize', 'window_minimized'],
                ['result_ack', 'maximize', 'window_maximized'],
            ]) {
                relay.dropNext(drop);
                const key = randomUUID();
                const { id } = await send(action, key);
                await waitFor(() => relay.blocked && latest?.devices[0]?.online === false, 'lost ' + drop);
                const pending = await read(journal(id, 'pending'));
                const result = JSON.parse(pending);
                assert.equal(result.kind, outcome);
                const before = await owner.command(id, token);
                assert.equal(before.state, drop === 'finished' ? 'unknown' : 'succeeded');
                assert.equal((await send(action, key)).id, id);
                await assert.rejects(send(action, randomUUID()), { code: 'device_offline' });
                if (drop === 'finished') {
                    await restart(async () => {
                        latest = undefined;
                        await step('apply-offline', 'WaitingForConnection');
                    });
                    await waitFor(() => latest?.devices[0]?.online === false, 'server restored before WSS');
                    await step('recover', 'WaitingForConnection');
                    assert.equal(await read(journal(id, 'pending')), pending);
                }
                relay.resume(drop === 'finished');
                await waitFor(online, 'same PC reconnected', 25000);
                assert.equal(latest.devices[0].id, device);
                if (drop === 'finished') {
                    const release = await waitFor(() => relay.held, 'held acknowledgement');
                    await step('recover', 'WaitingForConnection');
                    assert.equal(await read(journal(id, 'pending')), pending);
                    release();
                }
                assert.equal(await done(id), pending);
                const recovered = await owner.command(id, token);
                assert.equal(recovered.state, 'succeeded');
                assert.equal(recovered.outcome, outcome);
                assert.equal(recovered.observed_at_ms, result.observed_at_ms);
                if (drop === 'result_ack') assert.deepEqual(recovered, before);
                assert.deepEqual(await send(action, key), recovered);
                await step('recover', 'Committed');
                const messages = relay.frames.filter(frame => frame.command_id === id);
                assert.equal(messages.filter(f => f.type === 'started').length, 1);
                assert.deepEqual(messages.filter(f => f.type === 'finished').map(f => f.result), [result, result]);
                console.log('PASS: lost ' + drop + ', same PC, command, observation and one execution');
            }
            // The server persisted the grant but the Agent never received it. Nothing can be replayed.
            relay.dropNext('start');
            const key = randomUUID();
            const granted = await send('open', key);
            await waitFor(() => relay.blocked && latest?.devices[0]?.online === false, 'lost start');
            relay.resume();
            await waitFor(online, 'reconnect after lost start', 25000);
            const unknown = await send('open', key);
            assert.equal(unknown.id, granted.id);
            assert.equal(unknown.state, 'unknown');
            assert.equal(unknown.outcome, 'interrupted');
            assert.ok(!(await readdir(join(folder, device))).some(name => name.startsWith(granted.id)));
            assert.deepEqual(relay.frames.filter(f => f.command_id === granted.id).map(f => f.type),
                ['offer', 'received', 'start']);
            assert.deepEqual(relay.devices.slice(prior), [device, device, device, device]);
            console.log('PASS: undelivered start, unknown outcome, no execution after same-key retry');
            assert.equal(await done(baseline.id), receipt);
            assert.equal(relay.frames.filter(f => f.command_id === baseline.id && f.type === 'finished').length, 1);
            assert.equal(await read(join(folder, 'actions')), 'Open\nMinimize\nMaximize\n');
            console.log('PASS: A backup retained through HTTP and WSS outages, B committed, completed journal not replayed');
        } finally {
            unsubscribe();
            await stop(launcher.child);
        }
    });
    await checkLogin(profile, relay, relay.devices[prior], restart);
}
