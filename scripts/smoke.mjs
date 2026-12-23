import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLinkClient, LinkHttpError } from '../packages/mobile-client/src/index.ts';
import { launch, waitFor, stop, scratch, cleanup } from './processes.mjs';

const appToken = randomBytes(32).toString('hex');
const agentToken = randomBytes(32).toString('hex');
let unsubscribe;

async function startServer(port) {
    const { child, output } = launch('link-server', [], {
        LINK_PORT: String(port),
        LINK_APP_TOKEN: appToken,
        LINK_AGENT_TOKEN: agentToken,
        LINK_SERVER_DB: join(scratch, 'server.sqlite3'),
    });
    const url = await waitFor(() => {
        if (output.error) throw output.error;
        if (child.exitCode !== null) throw new Error(output.text);
        return output.text.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    }, 'server listener');
    return { child, url };
}

try {
    const server = await startServer(0);
    const port = new URL(server.url).port;
    const client = createLinkClient(server.url, () => appToken);
    const initial = await client.devices();
    assert.equal(initial.devices.length, 1);
    const [device] = initial.devices;
    assert.equal(device.online, false);
    assert.equal(device.mode, 'simulator');
    const denied = (status, code) => (error) =>
        error instanceof LinkHttpError && error.status === status && (!code || error.code === code);
    await assert.rejects(createLinkClient(server.url, () => agentToken).devices(), denied(401));
    await assert.rejects(client.openLauncher(device.id, randomUUID()), denied(409, 'device_offline'));
    assert.equal((await client.devices()).recent_commands.length, 0);
    assert.deepEqual(await client.commandHistory(), { commands: [], next_cursor: null });
    await assert.rejects(client.commandHistory({ limit: 101 }), denied(400, 'invalid_page'));
    await assert.rejects(client.commandHistory({ cursor: randomUUID() }), denied(400, 'invalid_page'));
    await assert.rejects(createLinkClient(server.url, () => agentToken).commandHistory(), denied(401));

    let snapshot;
    const connections = [];
    unsubscribe = client.subscribe((next) => { snapshot = next; }, (state) => connections.push(state));
    await waitFor(() => snapshot, 'initial app snapshot');
    const otherPhone = createLinkClient(server.url, () => appToken);
    const empty = { selected_device_id: null };
    const selected = { selected_device_id: device.id };
    assert.equal(snapshot.selected_device_id, null);
    assert.deepEqual(await otherPhone.selectedDevice(), empty);
    await assert.rejects(createLinkClient(server.url, () => agentToken).selectDevice(device.id), denied(401));
    assert.deepEqual(await otherPhone.selectDevice(device.id), selected);
    await waitFor(() => snapshot.selected_device_id === device.id, 'selection from another phone');
    await assert.rejects(otherPhone.selectDevice(randomUUID()), denied(404));
    assert.deepEqual(await client.selectedDevice(), selected);
    assert.equal((await client.devices()).selected_device_id, device.id);
    const deviceEnv = {
        LINK_PORT: port, LINK_AGENT_TOKEN: agentToken, LINK_AGENT_DB: join(scratch, 'agent.sqlite3'),
    };
    const standalone = () => launch('link-windows-agent', ['--simulate'], deviceEnv);
    const waitOnline = ({ child, output }) => waitFor(() => {
        if (output.error) throw output.error;
        if (child.exitCode !== null) throw new Error(output.text);
        return snapshot?.devices.some(d => d.id === device.id && d.online);
    }, 'online device over WebSocket');
    const agent = standalone();
    await waitOnline(agent);

    async function postRaw(action, args) {
        return fetch(server.url + '/v1/commands', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + appToken, 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_id: device.id, action, args, request_key: randomUUID() }),
        });
    }
    assert.equal((await postRaw('arbitrary.start', {})).status, 422);
    assert.equal((await postRaw('gameday.start', { path: 'unexpected' })).status, 422);
    const unsupported = await postRaw('gameday.start', {});
    assert.equal(unsupported.status, 409);
    assert.equal((await unsupported.json()).error, 'unsupported_action');
    assert.equal((await postRaw('launcher.open', { path: 'unexpected' })).status, 422);
    const key = randomUUID();
    const [first, retry] = await Promise.all([
        client.openLauncher(device.id, key), client.openLauncher(device.id, key),
    ]);
    assert.equal(first.id, retry.id);
    const observed = await waitFor(() => snapshot.recent_commands.find(
        (cmd) => cmd.id === first.id && cmd.state === 'succeeded',
    ), 'simulated observation over WebSocket');
    assert.equal(observed.outcome, 'simulated_window_visible');
    assert.ok(observed.observed_at_ms > 0);
    assert.deepEqual(await client.command(first.id), observed);
    await assert.rejects(client.openLauncher('another-pc', key), denied(409, 'request_key_conflict'));
    const second = await client.openLauncher(device.id, randomUUID());
    const latest = await waitFor(() => snapshot.recent_commands.find(
        cmd => cmd.id === second.id && cmd.state === 'succeeded',
    ), 'second command in history');
    const page = await client.commandHistory({ limit: 1 });
    assert.deepEqual(page, { commands: [latest], next_cursor: latest.id });
    await stop(agent.child);
    await waitFor(() => !snapshot.devices[0].online, 'offline event');
    assert.deepEqual(await client.openLauncher(device.id, key), observed);
    await stop(server.child);
    await waitFor(() => connections.includes('disconnected'), 'app disconnect');
    snapshot = undefined;
    await startServer(port);
    await waitFor(() => snapshot, 'automatic app reconnect and snapshot');
    assert.equal(snapshot.selected_device_id, device.id);
    const relogged = createLinkClient(server.url, () => appToken);
    assert.deepEqual(await relogged.selectedDevice(), selected);
    assert.deepEqual(await relogged.clearSelectedDevice(), empty);
    await waitFor(() => snapshot.selected_device_id === null, 'selection cleared on another phone');
    assert.deepEqual(await client.clearSelectedDevice(), empty);
    assert.equal(snapshot.devices[0].online, false);
    assert.deepEqual(snapshot.recent_commands, [latest, observed]);
    assert.deepEqual(await client.commandHistory({ cursor: page.next_cursor, limit: 1 }),
        { commands: [observed], next_cursor: null });
    assert.deepEqual(await client.commandHistory({ cursor: first.id }), { commands: [], next_cursor: null });
    console.log('PASS: mobile HTTP + WebSocket, simulated Windows agent, idempotency, authorization, offline admission and restart recovery');

    if (process.argv.includes('--embedded')) {
        const host = fileURLToPath(new URL('../target/dotnet/bin/Embedded/debug/Embedded.dll', import.meta.url));
        const embedded = launch('dotnet', [host], deviceEnv, 'dotnet');
        await waitOnline(embedded);
        const duplicate = standalone();
        await waitFor(() => duplicate.child.exitCode !== null, 'duplicate host exit');
        assert.notEqual(duplicate.child.exitCode, 0);
        assert.match(duplicate.output.text, /another agent is using this journal/);

        assert.deepEqual(await client.openLauncher(device.id, key), observed);
        const nextKey = randomUUID();
        const next = await client.openLauncher(device.id, nextKey);
        const result = await waitFor(() => snapshot.recent_commands.find(
            cmd => cmd.id === next.id && cmd.state === 'succeeded',
        ), 'embedded result');
        assert.equal(result.outcome, 'simulated_window_visible');
        const callback = 'Simulated window shown inside .NET host';
        await waitFor(() => embedded.output.text.includes(callback), 'C# callback');
        assert.equal(embedded.output.text.split(callback).length - 1, 1);
        await stop(embedded.child);
        await waitFor(() => !snapshot.devices[0].online, 'embedded host offline');
        await assert.rejects(client.openLauncher(device.id, randomUUID()), denied(409, 'device_offline'));
        await waitOnline(standalone());
        assert.deepEqual(await client.openLauncher(device.id, nextKey), result);
        console.log('PASS: standalone to .NET host and back, one device, exclusive journal, one simulated callback');
    }
} finally {
    unsubscribe?.();
    await cleanup();
}
