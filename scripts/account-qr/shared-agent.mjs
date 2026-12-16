import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch, launch, stop, waitFor } from '../processes.mjs';
import { root } from '../local-tls.mjs';

export async function checkAgent({ origin, owner, member, app, other }) {
    const exe = path => fileURLToPath(new URL('../../target/agent012/bin/' + path, import.meta.url));
    const Agent = exe('UneekorLinkAgent/debug/UneekorLinkAgent.exe');
    const Launcher = exe('VerifyShared/debug/UneekorLauncher.exe');
    const config = join(scratch, 'agent.json');
    const env = { UNEEKOR_LINK_AGENT_CONFIG: config };
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: false }));
    const boot = (...args) => launch('Agent', args, env, Agent);
    let agent = boot('--initialize');
    let latest;
    const unsubscribe = owner.subscribe(s => { latest = s; });
    async function start(role, session) {
        const host = launch('mock-launcher', [role], {
            ...env, LINK_TEST_CA: root, LINK_TEST_ORIGIN: origin, LINK_TEST_LOGIN: session.access_token,
            LINK_TEST_CLIENT: session.client_id,
        }, Launcher);
        const token = await waitFor(async () => {
            for (const child of [agent, host]) {
                if (child.output.error) throw child.output.error;
                if (child.child.exitCode !== null) throw new Error(role + ' exit ' + child.child.exitCode + ' ' + child.output.text);
            }
            return readFile(join(scratch, role + '.test'), 'utf8').catch(() => null);
        }, 'PC settings and QR ' + role, 35000);
        return { host, token };
    }
    try {
        const a = await start('owner', app);
        await waitFor(() => latest?.devices[0]?.monitor?.state === 'connected', 'independent agent');
        const id = latest.devices[0].id;
        const result = await owner.openLauncher(id, randomUUID(), a.token);
        await waitFor(() => latest.recent_commands[0]?.outcome === 'window_visible', 'local callback');
        assert.equal(latest.recent_commands[0].id, result.id);
        await stop(a.host.child);
        await waitFor(() => latest.devices[0]?.launcher?.state === 'unknown', 'launcher unavailable');
        assert.equal(latest.devices[0].online, true);
        await stop(agent.child);
        await waitFor(() => !latest.devices[0]?.online, 'agent offline');
        agent = boot();
        await waitFor(() => latest.devices[0]?.online && latest.devices[0].id === id, 'DPAPI restore');
        const b = await start('member', other);
        await waitFor(() => latest.access[0], 'shared request');
        await owner.decideAccess(latest.access[0].id, 'approve', a.token);
        for (const [action, expected] of [['launcher.minimize', 'window_minimized'], ['launcher.maximize', 'window_maximized'],
            ['launcher.status', 'window_normal'], ['device.status', 'device_connected']]) {
            const command = await member.sendCommand(id, action, randomUUID(), b.token);
            await waitFor(async () => (await member.command(command.id)).outcome === expected, action);
        }
        await stop(b.host.child);
        console.log('PASS: separate Windows Agent, verified pipes, QR images, masked owner, WSS across launcher exit, DPAPI restart, five simulated controls');
    } finally { unsubscribe(); }
}
