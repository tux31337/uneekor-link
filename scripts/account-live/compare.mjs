import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const launcherOrigin = 'http://localhost:3004';
const digestPair = /^[0-9a-f]{64}:[0-9a-f]{64}$/;

const outcomes = new Map([
    ['valid', '200 기존 계정 유지'], ['revoked', '401 로그아웃'],
    ['expired', '401 자연 만료'], ['rejected', '401 기타 사유'],
    ['unexpected', '예상 밖 응답'], ['failed', '통신 또는 응답 해석 실패'],
]);

export async function compare({ timeoutMs = 300_000, log = console.log, logout } = {}) {
    if (logout && logout !== 'app' && logout !== 'launcher') throw new Error('잘못된 로그아웃 대상');
    const paths = { app: '/' + randomUUID(), launcher: '/' + randomUUID() };
    const launcherKey = randomUUID();
    const reports = new Map();
    const results = new Map();
    let recheck = false;
    const { promise, resolve } = Promise.withResolvers();
    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        const role = req.url === paths.app ? 'app' : req.url === paths.launcher ? 'launcher' : null;
        const origin = req.headers.origin;
        if (!role || req.headers.host !== host || (origin !== undefined &&
            (role !== 'launcher' || origin !== launcherOrigin))) {
            res.writeHead(404).end();
            return;
        }
        if (role === 'launcher' && origin === launcherOrigin) {
            res.setHeader('Access-Control-Allow-Origin', launcherOrigin);
            if (req.method === 'OPTIONS') {
                res.setHeader('Access-Control-Allow-Methods', 'POST');
                res.setHeader('Access-Control-Allow-Headers', 'X-Link-Check');
                res.writeHead(204).end();
                return;
            }
        }
        // WPF WebView2 can omit Origin. Require a separate per-run header on every launcher POST.
        if (req.method !== 'POST' || (role === 'launcher' && req.headers['x-link-check'] !== launcherKey)) {
            res.writeHead(404).end();
            return;
        }
        const length = Number(req.headers['content-length']);
        if (length !== 129 && !(logout && length > 0 && length <= 11)) {
            log('비교 요청 길이 불일치');
            res.writeHead(400).end();
            return;
        }
        let data = '';
        try {
            for await (const chunk of req) data += chunk;
        } catch {
            return;
        }
        const name = role === 'app' ? 'Android 앱' : 'WPF 런처 오너';
        if (logout && length !== 129) {
            if (data === 'unavailable' || data === 'changed') {
                log(name + ' 초기 조회 실패 또는 세션 변경');
                res.writeHead(204).end();
                resolve(data);
            } else if (reports.has(role) && data === 'wait') {
                res.writeHead(recheck ? 202 : 204).end();
            } else if (role === logout && reports.size === 2 && !recheck && data === 'logout') {
                recheck = true;
                log(name + ' 로그아웃 처리 완료, 양쪽 기존 토큰 재조회');
                res.writeHead(202).end();
            } else if (recheck && outcomes.has(data) && !results.has(role)) {
                results.set(role, data);
                log(name + ' ' + outcomes.get(data));
                res.writeHead(204).end();
                if (results.size === 2) {
                    const peer = logout === 'app' ? 'launcher' : 'app';
                    resolve(results.get(logout) === 'revoked' && results.get(peer) === 'valid' ? 'isolated' : 'failed');
                }
            } else {
                res.writeHead(409).end();
            }
            return;
        }
        if (!digestPair.test(data)) {
            log('비교 요청 형식 불일치');
            res.writeHead(400).end();
            return;
        }
        if (reports.has(role)) {
            res.writeHead(409).end();
            if (logout || reports.get(role).join(':') !== data) resolve('changed');
            return;
        }
        reports.set(role, data.split(':'));
        log(name + ' 계정 조회 확인' +
            (role === 'launcher' && !origin ? ' (Origin 생략)' : ''));
        res.writeHead(204).end();
        if (reports.size === 2) {
            const [account, client] = reports.get('app');
            const [owner, pc] = reports.get('launcher');
            if (client === pc) resolve('same-client');
            else if (account !== owner) resolve('mismatch');
            else if (!logout) resolve('match');
            else log('계정 일치 확인. ' + (logout === 'app' ? '앱에서만 로그아웃하세요.' : '런처에서 이 기기만 로그아웃하세요.'));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const host = '127.0.0.1:' + port;
    const timer = setTimeout(() => resolve('timeout'), timeoutMs);
    return {
        port, launcherKey, salt: randomUUID(), expires: Date.now() + timeoutMs, logout,
        app: 'http://' + host + paths.app,
        launcher: 'http://' + host + paths.launcher,
        result: promise.finally(() => {
            clearTimeout(timer);
            reports.clear();
            server.close();
            server.closeAllConnections();
        }),
        close: () => resolve('cancelled'),
    };
}
