import { once } from 'node:events';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { accountUrl, sharedApi } from '../launcher-api.mjs';
import { host, startAccountServer } from '../local-tls.mjs';
import { connectPhones } from '../phone/usb.mjs';
import { cleanup, launch, scratch, waitFor } from '../processes.mjs';

const kit = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://localhost:18787';
const phonePort = 18788;
const appOrigin = 'http://' + host + ':' + phonePort;
const caPath = state => join(state, 'tls', 'pki', 'authorities', 'local', 'root.crt');

async function checkRegistration(state) {
    // A missing server profile must not silently turn a registered machine into a fresh trial.
    const file = async path => stat(path).then(s => s.isFile() && s.size > 0, error => {
        if (error.code !== 'ENOENT') throw error;
        return false;
    });
    const agent = join(state, '..', 'LinkAgent');
    if (await file(join(agent, 'pc.dpapi')) &&
        (!await file(join(state, 'shared-pc.sqlite3')) || !await file(caPath(state)))) {
        throw new Error('기존 PC 자격에 대응하는 공유 서버 DB와 인증서를 확인하세요.');
    }
}

async function ready(state) {
    const ca = await readFile(caPath(state));
    const pcStatus = path => new Promise((resolve, reject) => {
        https.get(origin + path, { ca, family: 4, signal: AbortSignal.timeout(2000) }, response => {
            response.resume();
            resolve(response.statusCode);
        }).on('error', reject);
    });
    const appStatus = async (path, method = 'GET') => {
        const response = await fetch(appOrigin + path, { method, redirect: 'error', signal: AbortSignal.timeout(2000) });
        await response.body?.cancel();
        return response.status;
    };
    return await pcStatus('/healthz') === 204 && await pcStatus('/v1/pc') === 401 &&
        await pcStatus('/v1/devices') === 404 && await appStatus('/healthz') === 204 &&
        await appStatus('/v1/devices') === 401 && await appStatus('/v1/pc/enroll', 'POST') === 404;
}

export async function startKit(directory, state, { endpoint, key, ca }) {
    await mkdir(state, { recursive: true });
    const database = join(state, 'shared-pc.sqlite3');
    const keyFile = join(scratch, 'account.key');
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    const { server, port } = await startAccountServer({
        mode: 'shared-pc', database, endpoint, ca, keyFile, trustProxy: false,
        binary: join(directory, 'server', 'link-server.exe'),
    }).finally(() => unlink(keyFile));

    const proxy = launch('caddy', ['run', '--config', join(directory, 'scripts', 'shared-pc', 'Caddyfile')], {
        LINK_STORAGE: join(state, 'tls').replaceAll('\\', '/'), LINK_UPSTREAM: host + ':' + port,
        APPDATA: scratch, XDG_DATA_HOME: scratch, XDG_CONFIG_HOME: scratch,
    }, join(directory, 'server', 'caddy.exe'));
    await waitFor(() => {
        if (proxy.output.error || proxy.child.exitCode !== null) {
            throw new Error('로컬 HTTPS 실행 실패. 18787·18788 포트와 Caddy 파일을 확인하세요.');
        }
        return ready(state).catch(() => false);
    }, 'shared-pc HTTPS and USB');
    return { server, proxy, origin, appOrigin, agentCa: caPath(state) };
}

async function webAccount() {
    const path = join(kit, '..', 'uneekor-launcher-web', '.env');
    const source = await readFile(path, 'utf8').catch(() => '');
    const account = sharedApi({ LINK_ACCOUNT_URL: accountUrl }, parseEnv(source));
    // The launcher reads the same public setting on a cold start, without inheriting a shell.
    const keys = [...source.matchAll(/^\s*NEXT_PUBLIC_API_KEY\s*=\s*(['"]?)([A-Za-z0-9_.=+/-]+)\1\s*(?:#.*)?$/gm)];
    if (keys.length !== 1 || keys[0][2] !== account.key) throw new Error('런처 웹 .env의 API 키 형식을 확인하세요.');
    const web = await fetch('http://localhost:3004/settings/link/', {
        redirect: 'error', signal: AbortSignal.timeout(30000),
    }).catch(() => null);
    if (web?.status !== 200 || !(await web.text()).includes('Uneekor Launcher')) {
        throw new Error('같은 PC에서 런처 웹의 Link 설정 페이지를 먼저 실행하세요.');
    }
    return account;
}

async function main([mode, ...serials], signal) {
    if (process.platform !== 'win32' || !process.env.LOCALAPPDATA || process.env.DEBUG ||
        process.env.NODE_DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
        throw new Error('Windows 사용자와 디버그·TLS 설정을 확인하세요.');
    }
    const state = join(process.env.LOCALAPPDATA, 'Uneekor', 'LinkSharedPc');
    if (mode === '--check' && !serials.length) {
        await startKit(kit, scratch, { endpoint: 'https://127.0.0.1:1/accounts/info', key: 'check-only' });
        console.log('PASS · 임시 DB, HTTPS, 모바일 경로 분리 및 미인증 거절');
        return;
    }
    if (mode === '--ready' && !serials.length) {
        if (!await ready(state)) throw new Error('시험 서버의 상태를 확인하세요.');
        return;
    }
    if (mode !== '--serve' || ![1, 2].includes(serials.length)) {
        throw new Error('node scripts/shared-pc/server.mjs --check 또는 --serve <기기 번호> [두 번째 기기 번호]');
    }
    await checkRegistration(state);
    const { server, proxy } = await startKit(kit, state, await webAccount());
    if (signal.aborted) return;
    const disconnect = connectPhones(serials, phonePort);
    try {
        console.log('Link 공유 서버 실행 중 · Android ' + serials.length + '대 · 종료하려면 Ctrl+C');
        await Promise.race([once(server.child, 'exit'), once(proxy.child, 'exit'), once(signal, 'abort')]);
        if (!signal.aborted) throw new Error('시험 서버 또는 HTTPS 프로세스가 종료됐습니다.');
    } finally { disconnect(); }
}

if (import.meta.main) {
    // Finish startup cleanup even when Ctrl+C arrives while the temporary key is being read.
    const shutdown = new AbortController();
    process.once('SIGINT', () => shutdown.abort());
    process.once('SIGTERM', () => shutdown.abort());
    try {
        await main(process.argv.slice(2), shutdown.signal);
    } catch (error) {
        console.error('시험 중단 ·', error.code ?? error.message);
        process.exitCode = 1;
    } finally {
        await cleanup();
    }
}
