import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { LinkHttpError } from '../../packages/mobile-client/src/index.ts';
import { testAccount } from './account.mjs';

const files = new Map([
    ['/', ['text/html', 'index.html']],
    ['/console.css', ['text/css', 'console.css']],
    ['/console.js', ['text/javascript', 'console.js']],
].map(([path, [type, file]]) => [path, [type, readFileSync(new URL(file, import.meta.url))]]));
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const controls = new Set(['launcher.minimize', 'launcher.maximize', 'device.status', 'gameday.status', 'gameday.start']);

// Only the app's public display fields may cross the loopback boundary.
function command({ id, device_id, action, state, outcome, observed_at_ms, updated_at_ms }) {
    return { id, device_id, action, state, outcome, observed_at_ms, updated_at_ms };
}

function snapshot({ devices, recent_commands }) {
    return {
        devices: devices.map(({ id, name, mode, online, last_seen_ms, supported_actions, monitor }) => ({
            id, name, mode, online, last_seen_ms, supported_actions,
            monitor: online && monitor ? { state: monitor.state, observed_at_ms: monitor.observed_at_ms } : null,
        })),
        recent_commands: recent_commands.map(command),
    };
}

function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

async function submit(req, res, client) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > 2048) return json(res, 413, {});
        chunks.push(chunk);
    }
    let data;
    try {
        data = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
        return json(res, 400, {});
    }
    const { name, code, device_id, request_key, action } = data ?? {};
    if (req.url === '/approve' && typeof name === 'string' && name && name.trim() === name
        && [...name].length <= 64 && !/\p{Cc}/u.test(name) && typeof code === 'string' && /^[A-F0-9]{12}$/.test(code)) {
        await client.approvePairing(name, code);
        return json(res, 200, { approved: true });
    }
    if (typeof device_id === 'string' && uuid.test(device_id)
        && typeof request_key === 'string' && uuid.test(request_key)) {
        if (req.url === '/open' && Object.keys(data).length === 2)
            return json(res, 200, command(await client.openLauncher(device_id, request_key)));
        if (req.url === '/control' && Object.keys(data).length === 3 && controls.has(action))
            return json(res, 200, command(await client.sendCommand(device_id, action, request_key)));
    }
    json(res, 400, {});
}

export function consoleServer(client) {
    const streams = new Set();
    let unsubscribe;
    let latest;
    function publish(data) {
        latest = 'data: ' + JSON.stringify(data) + '\n\n';
        for (const res of streams) res.write(latest);
    }

    // All tabs share a single AWS subscription. A new session must wait for a fresh snapshot.
    function events(res) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        streams.add(res);
        res.on('close', () => {
            streams.delete(res);
            if (!streams.size) {
                unsubscribe?.();
                unsubscribe = latest = undefined;
            }
        });
        if (latest) res.write(latest);
        unsubscribe ??= client.subscribe(
            value => publish({ state: 'live', ...snapshot(value) }),
            state => { if (state !== 'live') publish({ state }); },
        );
    }

    const server = createServer(async (req, res) => {
        const host = '127.0.0.1:' + server.address().port;
        const origin = req.headers.origin;
        const site = req.headers['sec-fetch-site'];
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
        if (req.headers.host !== host || (site && !['none', 'same-origin'].includes(site))
            || ((origin || req.method === 'POST') && origin !== 'http://' + host)) {
            return json(res, 403, {});
        }
        if (req.method === 'GET' && files.has(req.url)) {
            const [type, content] = files.get(req.url);
            res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
            return res.end(content);
        }
        if (req.method === 'GET' && req.url === '/events') return events(res);
        if (req.method !== 'POST' || !['/approve', '/open', '/control'].includes(req.url)) return json(res, 404, {});
        if (req.headers['content-type'] !== 'application/json') return json(res, 415, {});
        try {
            await submit(req, res, client);
        } catch (error) {
            if (error instanceof LinkHttpError) {
                const allowed = ['not_found', 'invalid_name', 'device_offline', 'request_key_conflict',
                    'pairing_limit', 'rate_limited', 'server_busy', 'unauthorized', 'command_in_progress', 'unsupported_action'];
                return json(res, error.status, {
                    error: allowed.includes(error.code) ? error.code : 'request_failed',
                    retryAfterSeconds: error.retryAfterSeconds,
                });
            }
            json(res, 502, {});
        }
    });
    return server;
}

if (import.meta.main) {
    try {
        const { client } = await testAccount();
        const server = consoleServer(client);
        server.on('error', () => {
            console.error('로컬 서버를 시작할 수 없습니다. 8790 포트를 확인하세요.');
            process.exitCode = 1;
        });
        server.listen(8790, '127.0.0.1', () => console.log('Uneekor Link  http://127.0.0.1:8790/  (Ctrl+C 종료)'));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
