import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { LinkHttpError } from '../../packages/mobile-client/src/index.ts';
import { testAccount } from '../console/account.mjs';

const cookie = '__Host-link-phone';
const token = () => randomBytes(32).toString('base64url');
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const file = name => readFileSync(new URL(name, import.meta.url));
const css = file('style.css');
const common = file('common.js');

export function send(res, status, data = {}, type = 'application/json') {
    res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
}

export function page(name, allowed, post) {
    const html = file(name + '.html');
    const script = file(name + '.js');
    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
        const origin = allowed(req.headers, server.address()?.port);
        const site = req.headers['sec-fetch-site'];
        // Android opens external links as cross-site navigations, including QR scans.
        const landing = req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate'
            && req.headers['sec-fetch-dest'] === 'document';
        if (!origin || (!landing && site && !['same-origin', 'none'].includes(site))
            || ((req.method === 'POST' || req.headers.origin) && req.headers.origin !== origin)) {
            return send(res, 403);
        }
        if (req.method === 'GET') {
            if (req.url === '/') return send(res, 200, html, 'text/html');
            if (req.url === '/page.js') return send(res, 200, script, 'text/javascript');
            if (req.url === '/common.js') return send(res, 200, common, 'text/javascript');
            if (req.url === '/style.css') return send(res, 200, css, 'text/css');
        }
        if (req.method !== 'POST') return send(res, 404);
        if (req.headers['content-type'] !== 'application/json') return send(res, 415);
        let body;
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                if ((size += chunk.length) > 512) return send(res, 413);
                chunks.push(chunk);
            }
            body = JSON.parse(Buffer.concat(chunks).toString());
            if (!body || typeof body !== 'object' || Array.isArray(body)) return send(res, 400);
        } catch {
            return send(res, 400);
        }
        try {
            await post(req, res, body);
        } catch (error) {
            if (error instanceof LinkHttpError && error.code === 'device_offline') return send(res, 409, { offline: true });
            if (error instanceof LinkHttpError && error.status === 429) return send(res, 429);
            send(res, 502);
        }
    });
    return server;
}

export async function qrImage(url) {
    const { default: qrCode } = await import('qrcode-generator');
    const qr = qrCode(0, 'M');
    qr.addData(url);
    qr.make();
    return 'data:image/svg+xml;base64,' + Buffer.from(qr.createSvgTag(6)).toString('base64');
}

function display({ id, state, outcome, observed_at_ms, updated_at_ms }) {
    return { id, state, outcome, observed_at_ms, updated_at_ms };
}

export async function phoneTest(client, { origin, phoneIp, deviceId, usb = false, checkOnly = false },
    now = Date.now, renderQr = qrImage) {
    if (checkOnly && (usb || client || deviceId)) throw new Error('접속 확인은 계정 없이 사설망에서만 실행하세요.');
    if (usb) origin = 'http://localhost:8791';
    const url = new URL(origin);
    const privateIp = isIPv4(phoneIp) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(phoneIp);
    if ((!checkOnly && !uuid.test(deviceId)) || (!usb && (url.protocol !== 'https:' || url.origin !== origin || !privateIp))) {
        throw new Error('전용 HTTPS 주소, 휴대폰 사설 IPv4와 런처 ID를 확인하세요.');
    }
    const target = snapshot => snapshot.devices.find(d => d.id === deviceId && d.mode === 'launcher');
    if (!checkOnly && !target(await client.devices())) throw new Error('등록된 launcher 기기 ID를 지정하세요.');

    let session;
    function current() {
        if (session && now() >= session.until) session = undefined;
        return session;
    }

    // Only this local listener may issue an invitation or approve the phone.
    const pc = page('pc', (headers, port) => {
        const host = '127.0.0.1:' + port;
        return headers.host === host && !headers['x-forwarded-for'] && !headers['x-forwarded-proto'] && 'http://' + host;
    }, async (req, res, body) => {
        const s = current();
        switch (req.url) {
            case '/issue': {
                if (s) return send(res, 409);
                const invite = token();
                const qr = usb ? undefined : await renderQr(origin + '/#' + invite);
                if (current()) return send(res, 409);
                session = { invite, qr, until: now() + 120000 };
                break;
            }
            case '/approve':
                if (!s?.code || body.code !== s.code) return send(res, 403);
                delete s.code;
                s.until = now() + 900000;
                if (!checkOnly) {
                    s.key = randomUUID();
                    s.paused = false;
                }
                break;
            case '/pause':
            case '/resume':
                if (!s?.key || s.sending) return send(res, 409);
                s.paused = req.url === '/pause';
                break;
            case '/revoke':
                session = undefined;
                break;
            case '/status':
                break;
            default:
                return send(res, 404);
        }
        send(res, 200, { deviceId, usb, checkOnly, qr: session?.qr, code: session?.code, paused: session?.paused,
            remaining: session ? session.until - now() : 0 });
    });

    // The private HTTPS proxy must overwrite the forwarding headers and preserve Host.
    function phoneOrigin(headers) {
        if (headers.host !== url.host) return false;
        if (usb) return !headers['x-forwarded-for'] && !headers['x-forwarded-proto'] && origin;
        return headers['x-forwarded-for'] === phoneIp && headers['x-forwarded-proto'] === 'https' && origin;
    }
    const phone = page('phone', phoneOrigin, async (req, res, body) => {
        const s = current();
        const fields = Object.keys(body);
        if (req.url === '/exchange') {
            if (fields.length !== 1 || !s?.invite || body.invite !== (usb ? 'usb' : s.invite)) return send(res, 403);
            delete s.invite;
            delete s.qr;
            s.code = String(randomInt(100000, 1000000));
            s.secret = token();
            res.setHeader('Set-Cookie', cookie + '=' + s.secret + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=1020');
            return send(res, 200, { code: s.code });
        }
        if (!s?.secret || !req.headers.cookie?.split(/;\s*/).includes(cookie + '=' + s.secret)) return send(res, 403);
        if (req.url === '/status' && fields.length === 0) {
            if (s.code) return send(res, 200, { code: s.code });
            if (checkOnly) return send(res, 200, { checked: true });
            if (s.paused) return send(res, 200, { paused: true, key: s.key, command: s.command });
            const snapshot = await client.devices();
            if (current() !== s || s.paused) return send(res, 403);
            const device = target(snapshot);
            if (!device) return send(res, 410);
            const previous = s.command;
            if (previous) {
                let latest = snapshot.recent_commands.find(c => c.id === previous.id);
                // A busy account may push our command out of the most recent 20.
                if (!latest && ['accepted', 'delivered', 'running', 'unknown'].includes(previous.state)) {
                    latest = await client.command(previous.id);
                    if (current() !== s || s.paused) return send(res, 403);
                }
                if (latest?.device_id === deviceId && latest.id === previous.id && s.command === previous
                    && latest.updated_at_ms >= previous.updated_at_ms) s.command = display(latest);
            }
            return send(res, 200, { online: device.online, key: s.key, retry: s.retry, command: s.command });
        }
        if (checkOnly) return send(res, 403);
        if (req.url !== '/open' || fields.length !== 1 || !s.key || body.key !== s.key) return send(res, 400);
        if (s.paused) return send(res, 503, { paused: true });
        if (s.sending) return send(res, 409);
        s.sending = true;
        try {
            // Keep the same intent across an ambiguous response, even on a browser reload.
            const command = await client.openLauncher(deviceId, s.key);
            if (current() !== s || command.device_id !== deviceId) return send(res, 403);
            s.command = display(command);
            s.key = randomUUID();
            s.retry = false;
            send(res, 200, { command: s.command });
        } catch (error) {
            s.retry = !(error instanceof LinkHttpError && error.code === 'device_offline');
            throw error;
        } finally {
            s.sending = false;
        }
    });
    return { pc, phone };
}

if (import.meta.main) {
    try {
        const args = process.argv.slice(2);
        const checkOnly = args.includes('--check');
        const usb = args.includes('--usb');
        if (args.some(arg => !['--personal', '--usb', '--check'].includes(arg)) || (checkOnly && args.length !== 1)) {
            throw new Error();
        }
        const { LINK_PHONE_ORIGIN: origin, LINK_PHONE_IP: phoneIp } = process.env;
        const deviceId = checkOnly ? undefined : process.env.LINK_LAUNCHER_ID;
        if ((!checkOnly && !deviceId) || (!usb && (!origin || !phoneIp))) throw new Error();
        const client = checkOnly ? undefined : (await testAccount()).client;
        const { pc, phone } = await phoneTest(client, { origin, phoneIp, deviceId, usb, checkOnly });
        for (const server of [pc, phone]) server.on('error', () => {
            console.error('로컬 포트 8791, 8792를 확인하세요.');
            pc.close();
            phone.close();
            process.exitCode = 1;
        });
        phone.listen(8791, '127.0.0.1', () => {
            pc.listen(8792, '127.0.0.1', () => console.log('PC 승인 화면  http://127.0.0.1:8792/  (Ctrl+C 종료)'));
        });
    } catch {
        console.error(process.argv.includes('--check') ?
            '접속 확인은 --check 옵션만 사용하세요. 전용 HTTPS 주소와 휴대폰 사설 IPv4를 확인하세요.' :
            '실행 옵션, 시험 계정, 전용 HTTPS 주소, 휴대폰 사설 IPv4, 등록된 launcher ID를 확인하세요.');
        process.exitCode = 1;
    }
}
