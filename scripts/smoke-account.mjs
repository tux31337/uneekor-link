import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import { join } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { cleanup, launch, scratch, stop, waitFor } from './processes.mjs';

const remote = process.argv.includes('--remote');
const waitRestart = remote && process.argv.includes('--wait-restart');
const app = { access_token: randomUUID(), client_id: randomUUID() };
const other = { access_token: randomUUID(), client_id: randomUUID() };
const accounts = new Map([[app.access_token, app.client_id], [other.access_token, other.client_id]]);
const apiKey = randomUUID();
const root = join(scratch, 'root.pem');
const keyFile = join(scratch, 'key.txt');
const host = '127.0.0.1';
let authServer, server, origin, port, unsubscribe, otherUnsubscribe, registered, client;

async function listen(server) {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
    return server.address().port;
}

async function startServer(binary) {
    server = launch('link-server', [], {
        LINK_MODE: 'account', LINK_PORT: String(port ?? 0),
        LINK_ACCOUNT_URL: 'https://' + host + ':' + authServer.address().port + '/accounts/info',
        LINK_ACCOUNT_CA: root, LINK_API_KEY_FILE: keyFile, LINK_SERVER_DB: join(scratch, 'link.sqlite3'),
    }, binary);
    port = await waitFor(() => {
        if (server.output.error) throw server.output.error;
        if (server.child.exitCode !== null) throw new Error(server.output.text);
        return server.output.text.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    }, 'account server');
}

async function localTLS() {
    const openssl = (...args) => execFileSync(process.env.OPENSSL ?? 'openssl', args, {
        cwd: scratch, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Test Root',
        '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'root.key', '-out', 'root.pem');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'test.key', '-out', 'test.csr');
    await writeFile(join(scratch, 'ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n');
    openssl('x509', '-req', '-in', 'test.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial',
        '-days', '1', '-extfile', 'ext', '-out', 'test.pem');
    tls.setDefaultCACertificates([await readFile(root, 'utf8')]);
    await writeFile(keyFile, apiKey);
    authServer = https.createServer({
        cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')),
    }, (req, res) => {
        const id = accounts.get(req.headers['access-token']);
        if (!id || req.url !== '/accounts/info' || req.method !== 'POST' ||
            req.headers['api-key'] !== apiKey || req.headers['client-id'] !== id) {
            res.writeHead(401).end();
            return;
        }
        res.end(JSON.stringify({ result: 'ok', data: { account_uid: id === app.client_id ? 'one' : 'two', client_id: id } }));
    });
    await listen(authServer);
    await startServer();
    const temp = net.createServer();
    const proxyPort = await listen(temp);
    await new Promise(resolve => temp.close(resolve));
    origin = 'https://localhost:' + proxyPort;
    const config = await readFile(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
    await writeFile(join(scratch, 'Caddyfile'), config.replace('admin off', 'admin off\n\tauto_https off\n\tskip_install_trust')
        .replace('{$LINK_DOMAIN} {', '{$LINK_DOMAIN} {\n\tbind 127.0.0.1\n\ttls test.pem test.key'));
    const proxy = launch('caddy', ['run', '--config', 'Caddyfile'], {
        LINK_DOMAIN: origin, LINK_UPSTREAM: host + ':' + port,
        APPDATA: scratch, XDG_DATA_HOME: scratch, XDG_CONFIG_HOME: scratch,
    }, process.env.CADDY ?? 'caddy');
    await waitFor(async () => {
        if (proxy.output.error) throw proxy.output.error;
        if (proxy.child.exitCode !== null) throw new Error(proxy.output.text);
        return (await fetch(origin + '/healthz').catch(() => null))?.status === 204;
    }, 'Caddy HTTPS');
}

async function pair(path, body, status) {
    const response = await fetch(origin + '/v1/pairings' + path, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    return response.json();
}

async function rejectedUpgrade(token) {
    await new Promise((resolve, reject) => {
        const req = https.get(origin + '/v1/agent', { headers: {
            Authorization: 'Bearer ' + token, Connection: 'Upgrade', Upgrade: 'websocket',
            'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
        } }, res => {
            res.resume();
            if (res.statusCode === 401) resolve();
            else reject(new Error('Expected 401, got ' + res.statusCode));
        });
        req.once('upgrade', (_, socket) => { socket.destroy(); reject(new Error('Unexpected upgrade')); });
        req.once('error', reject);
    });
}

try {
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
    await client.approvePairing(name, code);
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
    const agent = launch('link-windows-agent', ['--simulate'], {
        LINK_AGENT_TOKEN: token, LINK_AGENT_DB: join(scratch, 'agent.sqlite3'), LINK_ORIGIN: origin,
        ...remote ? {} : { LINK_AGENT_CA: root },
    });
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
    if (!remote) {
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
        await assert.rejects(second.approvePairing(name, code), { status: 429 });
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
        accounts.delete(app.access_token);
        await assert.rejects(client.devices(), { status: 401 });
        await waitFor(() => disconnected, 'revalidation of revoked app session', 40000);
    }
    console.log('PASS: ' + (remote ? 'remote HTTPS' : 'local Caddy HTTPS, mock accounts, isolation, server restart') +
        ', pairing, WSS simulator, result, reconnect, revocation');
} finally {
    unsubscribe?.();
    otherUnsubscribe?.();
    if (registered) await client.revokeDevice(registered.device_id).catch(() => console.error('Revoke test device', registered.device_id));
    authServer?.close();
    authServer?.closeAllConnections();
    await cleanup();
}
