// Two disposable Android apps, one loopback PC. No installed launcher, service, or real account.
import { permissionAdmin } from '../account-qr/permission-admin.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { buildSettings } from '../account-qr/shared-web.mjs';
import { connect } from '../account-qr/shared-wpf.mjs';
import { createCertificates, listen, root, startProxy } from '../local-tls.mjs';
import { cleanup, launch, scratch, stop, waitFor } from '../processes.mjs';
import { androidAccount } from './android-account.mjs';
import { buildAndroid } from './android-build.mjs';
import { screen } from './android-screen.mjs';
import * as first from './android-device.mjs';
// Each module owns one serial, including its install and cleanup commands.
import * as second from './android-device.mjs?second';

const artifacts = process.env.LINK_TEST_ARTIFACTS;
const home = process.env.LINK_WPF_DIR;
const servers = [], phones = [], clients = [];
const apiKey = randomUUID();
const screens = join(artifacts, 'screens', randomUUID());
let tls, origin, admin;

async function endpoint(handle) {
    const server = https.createServer(tls, handle);
    servers.push(server);
    return listen(server);
}

async function backend() {
    const port = await endpoint((req, res) => {
        const user = clients.find(x => x.access_token === req.headers['access-token'] && x.client_id === req.headers['client-id']);
        if (!user || req.url !== '/accounts/info' || req.headers['api-key'] !== apiKey) return res.writeHead(403).end();
        res.end(JSON.stringify({ result: 'ok', data: {
            account_uid: user.uid, client_id: user.client_id, email: user.uid + '@example.com',
        } }));
    });
    const key = join(scratch, 'key.txt');
    await writeFile(key, apiKey);
    admin = await permissionAdmin();
    const server = launch('link-server', [], {
        ...admin.env,
        LINK_MODE: 'shared-pc', LINK_BIND: '127.0.0.1', LINK_PORT: '0', LINK_TRUST_PROXY: '1',
        LINK_ACCOUNT_URL: 'https://127.0.0.1:' + port + '/accounts/info',
        LINK_ACCOUNT_CA: root, LINK_API_KEY_FILE: key, LINK_SERVER_DB: join(scratch, 'link.sqlite3'),
        LINK_GAME_START: '1', LINK_MANAGEMENT_POLICY: 'ApprovedOwner', LINK_MEMBER_PERMISSIONS: 'games',
    });
    const service = await waitFor(() => {
        if (server.output.error) throw server.output.error;
        if (server.child.exitCode !== null) throw Error(server.output.text);
        return server.output.text.match(/127[.]0[.]0[.]1:(\d+)/)?.[1];
    }, 'local shared PC server');
    await admin.connect(server);
    return startProxy(service);
}

async function phone(device, uid) {
    const services = {};
    const photo = join(scratch, uid + '.jpg');
    const accounts = new Map();
    const account = androidAccount(accounts, uid);
    const port = await endpoint((req, res) => {
        if (req.headers['api-key'] !== 'local-android-trial') return res.writeHead(403).end();
        account.handle(req, res).catch(() => res.writeHead(400).end());
    });
    const { shell, command } = device;
    const touch = ({ x, y }) => shell('input', 'tap', x, y);
    async function wait(pattern, timeout = 18000) {
        let rows;
        const until = Date.now() + timeout;
        do {
            rows = await screen(command);
            const close = rows.find(r => r.label === 'Close');
            if (close && rows.some(r => r.label === 'Reload')) {
                await touch(close);
                await delay(500);
                continue;
            }
            const found = rows.find(r => pattern.test(r.label));
            if (found) return found;
            await delay(250);
        } while (Date.now() < until);
        const labels = [...new Set(rows.map(r => r.label))].join(' | ').replace(/[a-f0-9-]{20,}/ig, '…');
        throw Error(uid + ' missing ' + pattern + ' on ' + labels.slice(0, 980));
    }
    async function tap(...args) {
        await touch(await wait(...args));
        await delay(350);
    }
    async function login() {
        await device.installApp(origin, port);
        await tap(/^android.widget.EditText$/, 125000);
        await delay(1500);
        await shell('input', 'text', account.email);
        await delay(800);
        await shell('input', 'keyevent', 'KEYCODE_ENTER');
        await delay(1500);
        await shell('input', 'text', account.password).catch(() => { throw Error('Trial keyboard unavailable'); });
        await delay(1000);
        await shell('input', 'keyevent', 'KEYCODE_ENTER');
        await waitFor(() => accounts.size, uid + ' login');
        const [[access_token, client_id]] = accounts;
        clients.push({ uid, access_token, client_id });
        await tap(/^Agent\b/, 45000);
        await delay(850);
        await shell('input', 'swipe', 820, 1740, 820, 600, 400);
        await wait(/^Scan QR code$/);
    }
    async function scan(qr) {
        await device.camera(photo, qr);
        await tap(/^Scan QR code$/);
        const button = uid === 'one' ? 'Connect this PC' : 'Ask to use this PC';
        const view = await wait(new RegExp('^(' + button + '|Simulated scanner)$'), 30000);
        if (view.label === 'Simulated scanner') {
            await touch(view);
            await delay(700);
            await shell('input', 'text', qr).catch(() => { throw Error('Trial scanner unavailable'); });
        }
        await tap(new RegExp('^' + button + '$'));
        await unlink(photo);
        console.log(uid, view.label === 'Simulated scanner' ? 'simulated scanner' : 'camera QR');
    }
    async function choose() {
        await wait(/^PC connected$/);
        await tap(/^Done$/);
        await tap(/^Choose a PC$/);
        await tap(/^Link QA\b/);
        await tap(/^Link QA,/);
        await wait(/^Software on this PC$/i);
    }
    const user = {
        uid, wait, tap, touch, scan, choose, login,
        back: () => shell('input', 'keyevent', 'KEYCODE_BACK'),
        read: () => screen(command),
        scroll: () => shell('input', 'swipe', 840, 1780, 840, 740, 400),
        capture: name => device.capture(join(screens, name + '-' + uid + '.png')),
        shutdown: () => device.shutdown(services),
    };
    phones.push(user);
    await device.camera(photo);
    await device.boot(services, photo);
    // Keep the software heading and VIEW command visible during the live checks.
    await shell('wm', 'density', '300');
    return user;
}

async function windows() {
    const config = join(scratch, 'agent.json');
    const env = { LINK_WPF_DIR: home, UNEEKOR_LINK_AGENT_CONFIG: config, LINK_TEST_ORIGIN: origin,
        LINK_TEST_PHONE_PAIR: '1', LINK_TEST_PIPE: randomUUID() };
    const bin = join(artifacts, 'bin/VerifyWpf/debug');
    const Launcher = join(scratch, 'VerifyWpf.exe');
    const Agent = join(artifacts, 'publish/UneekorLinkAgent.exe');
    for (const file of await readdir(bin)) {
        if (/\.(dll|json)$/.test(file) || file === 'VerifyWpf.exe') await copyFile(join(bin, file), join(scratch, file));
    }
    const configure = (Agent, Launcher) => writeFile(config, JSON.stringify({ Agent, Launcher, Origin: origin, Ca: root, AllowLaunch: false }));
    await configure(Agent, Launcher);
    const agent = launch('Agent', ['--initialize'], env, Agent);
    const host = launch('VerifyWpf', [], env, Launcher);
    const ui = await connect(env.LINK_TEST_PIPE, host, 30000);
    await ui('settings');
    async function simulatedGame() {
        // Replace the isolated test host only, preserving the PC registration and C's game consent.
        await ui('exit');
        await waitFor(() => host.child.exitCode !== null, 'WPF exit');
        assert.equal(host.child.exitCode, 0);
        await stop(agent.child);
        const mock = join(artifacts, 'bin/VerifyShared/debug/UneekorLauncher.exe');
        const debug = join(artifacts, 'bin/UneekorLinkAgent/debug/UneekorLinkAgent.exe');
        await configure(debug, mock);
        for (const name of ['test-management', 'test-management-games', 'count-actions']) await writeFile(join(scratch, name), '');
        const game = launch('mock', ['--registered-launcher'], env, mock, 'pipe');
        await waitFor(() => {
            if (game.child.exitCode !== null) throw Error(game.output.text);
            return game.output.text.includes('launcher ready');
        }, 'simulated game host');
        launch('Agent', [], env, debug);
    }
    return { ui, simulatedGame };
}

const services = {};
try {
    assert.ok(isAbsolute(artifacts) && isAbsolute(home));
    await mkdir(screens, { recursive: true });
    console.log('Android QA screens', screens);
    await createCertificates();
    tls = { cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) };
    await buildSettings(scratch, { switchAccount: true, gameEvents: true });
    await buildAndroid();
    origin = await backend();
    await first.metro(services);
    const a = await phone(first, 'one');
    const b = await phone(second, 'two');
    await Promise.all([a.login(), b.login()]);
    assert.notEqual(clients[0].client_id, clients[1].client_id);
    const snapshots = phones.map(p => {
        const account = clients.find(c => c.uid === p.uid);
        const client = createLinkClient(origin, () => account);
        return async () => (await client.devices()).devices[0];
    });
    const { checkPair } = await import('./shared-android-flow.mjs');
    try {
        await checkPair({ a, b, snapshots, admin, ...await windows() });
    } catch (error) {
        await Promise.allSettled(phones.map(p => p.capture('failed')));
        throw error;
    }
} finally {
    services.metro?.child.kill();
    const closed = await Promise.allSettled(phones.map(p => p.shutdown()));
    for (const server of servers) { server.closeAllConnections(); server.close(); }
    await cleanup();
    const error = closed.find(outcome => outcome.status === 'rejected');
    if (error) throw error.reason;
}
