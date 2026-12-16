import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { basename, join } from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { host, listen } from '../local-tls.mjs';
import { cleanup, launch, scratch, stop, waitFor } from '../processes.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { checkRegistration } from './first-pc.mjs';

const deploy = fileURLToPath(new URL('../../deploy/first-pc/', import.meta.url));
const caddy = process.env.CADDY ?? 'caddy';
const python = process.platform === 'win32' ? 'python' : 'python3';
const domain = 'link.example.com';
const data = { APPDATA: scratch, XDG_DATA_HOME: scratch, XDG_CONFIG_HOME: scratch };

async function localPorts() {
    const sockets = [net.createServer(), net.createServer(), net.createServer()];
    try {
        return await Promise.all(sockets.map(listen));
    } finally {
        await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))));
    }
}

async function prepare(publicPort, accountPort, serverPort) {
    const unit = await readFile(join(deploy, 'link-first-pc.service'), 'utf8');
    const proxy = await readFile(join(deploy, 'link-first-pc-proxy.service'), 'utf8');
    const env = parseEnv(unit.match(/^Environment=.+$/gm).map(line => line.slice('Environment='.length)).join('\n'));
    assert.equal(env.LINK_MODE, 'first-pc');
    assert.equal(env.LINK_BIND, host);
    assert.equal(env.LINK_PORT, '8787');
    assert.equal(env.LINK_TRUST_PROXY, '1');
    assert.equal(env.LINK_SERVER_DB, '/var/lib/link-first-pc/first-pc.sqlite3');
    assert.equal(env.LINK_ACCOUNT_URL, 'https://localhost:9443/accounts/info');
    assert.equal(env.LINK_API_KEY_FILE, '%d/key');
    assert.equal(env.LINK_ACCOUNT_CA, '%d/ca');
    assert.ok(unit.includes('LoadCredential=key:/etc/link-first-pc/mock/key'));
    assert.ok(unit.includes('LoadCredential=ca:/var/lib/link-first-pc-proxy/caddy/pki/authorities/local/root.crt'));
    assert.ok(proxy.includes('LoadCredential=mock.env:/etc/link-first-pc/mock/mock.env'));
    assert.ok(proxy.includes('Environment=XDG_DATA_HOME=/var/lib/link-first-pc-proxy'));

    const generate = name => spawnSync(python, [join(deploy, 'make-mock.py'), name, 'mock'], {
        cwd: scratch, windowsHide: true, stdio: 'ignore',
    });
    assert.equal(generate('https://localhost:9443').status, 1);
    assert.equal(generate(domain).status, 0, 'Python 3.10+ and fresh mock credentials required');
    assert.equal(generate(domain).status, 1, 'must not replace an existing mock directory');
    const mock = parseEnv(await readFile(join(scratch, 'mock/mock.env'), 'utf8'));
    // Adapt the shipped file before changing its listeners. Never print the private routes.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:LINK|MOCK)_/i.test(key)));
    const adapted = spawnSync(caddy, ['adapt', '--config', join(deploy, 'Caddyfile'), '--envfile', 'mock/mock.env'], {
        cwd: scratch, windowsHide: true, encoding: 'utf8', env: { ...inherited, ...data },
    });
    assert.equal(adapted.status, 0, 'Caddyfile adaptation failed');
    const config = JSON.parse(adapted.stdout);
    assert.ok(config.admin.disabled && !config.admin.config.persist);
    assert.equal(config.apps.pki.certificate_authorities.local.install_trust, false);
    const sites = Object.values(config.apps.http.servers);
    assert.equal(sites.length, 2);
    const api = sites.find(site => site.listen[0] === '0.0.0.0:443');
    const account = sites.find(site => site.listen[0] === '127.0.0.1:9443');
    assert.deepEqual(api.routes[0].match[0].host, [domain]);
    assert.ok(api.strict_sni_host && api.automatic_https.disable_redirects);
    const automation = config.apps.tls.automation;
    const issuer = automation.policies.find(p => p.subjects.includes(domain)).issuers[0];
    assert.equal(issuer.module, 'acme');
    assert.ok(issuer.challenges['tls-alpn'].disabled);
    const local = automation.policies.find(p => p.subjects.includes('localhost'));
    assert.equal(local.issuers[0].module, 'internal');

    // Use the same routes, private authority and two separate TLS listeners on loopback.
    automation.policies = [local];
    api.routes[0].match[0].host = ['localhost'];
    api.listen = [host + ':' + publicPort];
    account.listen = [host + ':' + accountPort];
    const json = JSON.stringify(config, (field, value) => {
        if (field !== 'dial') return value;
        assert.equal(value, host + ':' + env.LINK_PORT);
        return host + ':' + serverPort;
    });
    await writeFile(join(scratch, 'proxy.json'), json, { mode: 0o600 });
    const session = role => ({ access_token: mock['MOCK_' + role + '_TOKEN'], client_id: mock['MOCK_' + role + '_ID'] });
    const root = join(scratch, 'caddy/pki/authorities/local/root.crt');
    return {
        app: session('APP'), launcher: session('PC'), other: session('OTHER'), root,
        origin: 'https://localhost:' + publicPort,
        env: {
            ...env, LINK_PORT: String(serverPort),
            LINK_ACCOUNT_URL: env.LINK_ACCOUNT_URL.replace(':9443', ':' + accountPort),
            LINK_API_KEY_FILE: env.LINK_API_KEY_FILE.replace('%d', join(scratch, 'mock')),
            LINK_ACCOUNT_CA: root, LINK_SERVER_DB: join(scratch, basename(env.LINK_SERVER_DB)),
        },
    };
}

async function checkRoutes({ origin, env, app, launcher }) {
    const health = await fetch(origin + '/healthz');
    assert.equal(health.status, 204);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(origin + '/v1/devices')).status, 401);
    const mismatch = createLinkClient(origin, () => ({ ...app, client_id: launcher.client_id }));
    await assert.rejects(mismatch.devices(), { status: 401 });
    const headers = {
        'Api-Key': (await readFile(env.LINK_API_KEY_FILE, 'utf8')).trim(),
        'Access-Token': app.access_token, 'Client-Id': app.client_id,
    };
    const post = (url, values) => fetch(url, { method: 'POST', redirect: 'error', headers: values });
    assert.equal((await post(env.LINK_ACCOUNT_URL, { ...headers, 'Api-Key': 'invalid' })).status, 401);
    assert.equal((await post(env.LINK_ACCOUNT_URL, headers)).status, 200);
    assert.equal((await post(origin + '/accounts/info', headers)).status, 404);
    console.log('PASS: dedicated service settings, HTTPS, private mock sessions and public route isolation');
}

async function checkProxy({ origin, app, launcher, other }, server, proxy) {
    for (let i = 1; i <= 5; i++) {
        const response = await fetch(origin + '/v1/first-pc', {
            method: 'POST', headers: { 'X-Forwarded-For': '192.0.2.' + i, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'PC' }),
        });
        assert.equal(response.status, i <= 4 ? 401 : 429);
    }
    // A down upstream distinguishes an edge rejection from the server's own 404.
    await stop(server.child);
    for (const path of ['/docs/', '/http.html', '/openapi.yaml', '/openapi.json', '/spec.js', '/console/',
        '/config/', '/accounts/info', '/v1/pairings', '/v1/devices/example']) {
        assert.equal((await fetch(origin + path)).status, 404);
    }
    const marker = randomUUID();
    const failed = await fetch(origin + '/v1/devices', { headers: {
        'Link-Account-Token': marker, 'Link-Controller-Token': marker, 'Client-Id': marker,
    } });
    assert.equal(failed.status, 502);
    await waitFor(() => proxy.output.text.includes('"status":502'), 'redacted proxy error');
    const secrets = [marker, app.access_token, launcher.access_token, other.access_token];
    assert.ok(secrets.every(value => !proxy.output.text.includes(value)), 'proxy leaked login headers');
    console.log('PASS: forwarded IP limit, blocked non-API routes and redacted proxy errors');
}

async function checkRecovery({ phone, connect, id, token }, { launcher, restart }) {
    let snapshot;
    const unsubscribe = phone.subscribe(value => { snapshot = value; }, state => {
        if (state === 'disconnected') snapshot = undefined;
    });
    const result = command => snapshot?.recent_commands.find(c => c.id === command && c.state === 'succeeded');
    const firstKey = randomUUID();
    let first;
    try {
        for (const key of [firstKey, randomUUID()]) {
            const ws = connect(launcher);
            const frames = [];
            ws.on('message', data => frames.push(JSON.parse(data)));
            const send = frame => ws.send(JSON.stringify(frame));
            const next = type => waitFor(() => frames.shift(), type);
            try {
                await once(ws, 'open');
                send({ type: 'hello', mode: 'launcher', version: 1 });
                await waitFor(() => snapshot?.devices.some(d => d.id === id && d.online), 'registered launcher online');
                if (first) {
                    assert.deepEqual(result(first.id), first);
                    assert.deepEqual(await phone.openLauncher(id, firstKey, token), first);
                }
                const { id: command_id } = await phone.openLauncher(id, key, token);
                assert.notEqual(command_id, first?.id);
                assert.deepEqual(await next('offer'), { type: 'offer', command_id, action: 'launcher.open' });
                send({ type: 'received', command_id });
                const start = await next('start');
                assert.equal(start.type, 'start');
                assert.equal(start.command_id, command_id);
                send({ type: 'started', command_id });
                const observed_at_ms = Date.now();
                send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms } });
                assert.deepEqual(await next('ack'), { type: 'result_ack', command_id });
                const saved = await waitFor(() => result(command_id), 'WSS command result');
                assert.equal(saved.outcome, 'window_visible');
                assert.equal(saved.observed_at_ms, observed_at_ms);
                assert.deepEqual(await phone.command(command_id), saved);
                if (!first) {
                    first = saved;
                    await restart();
                    await waitFor(() => snapshot?.devices.some(d => d.id === id && !d.online), 'restored offline device');
                    assert.deepEqual(result(first.id), first);
                    assert.deepEqual(await phone.command(first.id), first);
                    assert.deepEqual(await phone.openLauncher(id, firstKey, token), first);
                }
            } finally { ws.terminate(); }
        }
    } finally { unsubscribe(); }
    console.log('PASS: mock launcher WSS, HTTP result, restart, same-key replay and fresh command');
}

try {
    assert.equal(process.argv.length, 2, 'This check only runs on loopback');
    const settings = await prepare(...await localPorts());
    const { root, env, origin } = settings;
    const proxy = launch('caddy', ['run', '--config', 'proxy.json'], data, caddy);
    const ca = await waitFor(async () => {
        if (proxy.output.error) throw proxy.output.error;
        if (proxy.child.exitCode !== null) throw new Error('Caddy failed to start');
        return readFile(root, 'utf8').catch(() => null);
    }, 'private Caddy CA');
    tls.setDefaultCACertificates([ca]);
    let server;
    settings.restart = async () => {
        if (server) await stop(server.child);
        server = launch('link-server', [], env);
        await waitFor(async () => {
            if (server.output.error) throw server.output.error;
            if (server.child.exitCode !== null) throw new Error(server.output.text);
            return (await fetch(origin + '/healthz').catch(() => null))?.status === 204;
        }, 'first PC server');
    };
    await settings.restart();
    await checkRoutes(settings);
    await checkRecovery(await checkRegistration(settings), settings);
    await checkProxy(settings, server, proxy);
} finally {
    await cleanup();
}
