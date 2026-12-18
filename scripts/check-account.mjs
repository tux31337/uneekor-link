import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { sharedApi, validHeader } from './launcher-api.mjs';
export { sharedApi, validHeader };

const steps = new Map([
    ['launcher', ''],
    ['same-account', ''],
    ['identity', ''],
    ['logout-app', '앱에서만 로그아웃'],
    ['logout-launcher', '런처에서 이 기기만 로그아웃'],
    ['logout-all', '런처에서 시험 계정의 모든 기기 로그아웃'],
    ['expire-app', '로그아웃 없이 처음 조회한 앱 토큰이 만료될 때까지 대기'],
]);

function check(condition, message) {
    if (!condition) throw new Error(message);
}

export function launcherSettings(local, web) {
    const session = name => ({
        client_id: local['LINK_TEST_' + name + '_CLIENT_ID'],
        access_token: local['LINK_TEST_' + name + '_ACCESS_TOKEN'],
    });
    return { ...sharedApi(local, web), app: session('APP'), launcher: session('LAUNCHER'), other: session('OTHER') };
}

export async function readLauncherEnv() {
    const readEnv = path => readFile(new URL(path, import.meta.url), 'utf8').then(parseEnv).catch(() => null);
    const local = await readEnv('../.env');
    const web = await readEnv('../../uneekor-launcher-web/.env');
    check(local && web, 'Link와 런처 웹 루트의 .env 파일을 확인하세요.');
    return { local, web };
}

async function loadSettings(launcherWeb) {
    if (launcherWeb) {
        const { local, web } = await readLauncherEnv();
        return launcherSettings(local, web);
    }
    const { LINK_ACCOUNT_URL: endpoint, LINK_API_KEY_FILE: keyFile, LINK_ACCOUNT_SESSIONS_FILE: sessionsFile } = process.env;
    check(endpoint && keyFile && sessionsFile, 'LINK_ACCOUNT_URL, LINK_API_KEY_FILE, LINK_ACCOUNT_SESSIONS_FILE 설정이 필요합니다.');
    const key = await readFile(keyFile, 'utf8').catch(() => null);
    const sessions = await readFile(sessionsFile, 'utf8').then(JSON.parse).catch(() => null);
    check(key && sessions, 'API 키 파일과 시험 세션 JSON 파일을 확인하세요.');
    return { ...sessions, endpoint, key: key.trim() };
}

// Compare the PC's masked applicant with accounts/info without passing the address to the UI test.
export function applicantHint({ account_uid, login_id, email }) {
    const address = login_id ?? email;
    const match = typeof address === 'string' && /^([^@\s\p{Cc}]+)@([a-zA-Z0-9.-]{1,128})$/u.exec(address);
    if (match) {
        const local = Array.from(match[1]);
        return local.slice(0, Math.min(2, local.length - 1)).join('') + '****@' + match[2];
    }
    return 'Link · ' + createHash('sha256').update(account_uid).digest('hex').slice(0, 6);
}

export function accountInfo({ endpoint, key }, log) {
    const url = URL.parse(endpoint);
    check(url?.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash &&
        url.pathname.endsWith('/accounts/info'), 'LINK_ACCOUNT_URL에 HTTPS accounts/info 주소가 필요합니다.');
    check(validHeader(key, 8192), 'API 키 형식을 확인하세요.');
    return async function info(label, session, { rejection, form, hint } = {}) {
        const headers = { 'Api-Key': key, 'Client-Id': session.client_id, 'Access-Token': session.access_token };
        let body = '{}';
        if (form) {
            body = new FormData();
            body.set('client_id', session.client_id);
            body.set('fetchSubProfiles', 'true');
        } else {
            headers['Content-Type'] = 'application/json';
        }
        const response = await fetch(url, {
            method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        check(response, '계정 API 연결 실패. 주소, 인증서, 리디렉션 또는 응답 시간을 확인하세요.');
        log(label + ' HTTP ' + response.status);
        const result = await response.json().catch(() => null);
        if (rejection) {
            check(response.status === 401 && result?.data?.errors?.key === rejection,
                label + '에서 예상한 세션 거절을 확인하지 못했습니다.');
            return;
        }
        const data = result?.data;
        check(response.ok && result?.result === 'ok' && data?.client_id === session.client_id &&
            typeof data.account_uid === 'string' && data.account_uid.trim(),
            label + '에서 계정 또는 client_id를 확인하지 못했습니다.');
        return hint ? applicantHint(data) : data.account_uid;
    };
}

// Keep the original credentials in memory across the manual action. Refreshing would hide revocation.
export async function checkAccount(step, { endpoint, key, app, launcher, other }, pause, log = console.log) {
    check(steps.has(step), '검사 항목을 확인하세요.');
    const info = accountInfo({ endpoint, key }, log);
    const required = [];
    if (step !== 'launcher') required.push(['앱', app]);
    if (step !== 'expire-app') required.push(['런처', launcher]);
    if (step === 'identity') required.push(['다른 계정', other]);
    for (const [name, session] of required) {
        check(validHeader(session?.access_token, 3500) && validHeader(session?.client_id, 256),
            name + ' 시험 세션의 Access-Token과 Client-Id를 확인하세요.');
    }

    if (step === 'expire-app') {
        await info('앱', app);
        await pause(steps.get(step));
        await info('만료된 앱 토큰', app, { rejection: 'error-invalid-expired-access-token' });
        return;
    }
    const uid = await info('런처 JSON', launcher);
    if (step === 'launcher' || step === 'identity') {
        check(await info('런처 폼', launcher, { form: true }) === uid, '요청 형식별 계정이 다릅니다.');
        log('JSON·폼 계정 일치');
        if (step === 'launcher') return;
    }
    check(app.client_id !== launcher.client_id && app.access_token !== launcher.access_token,
        '앱과 런처는 각각 로그인한 세션이 필요합니다.');
    check(await info('앱', app) === uid, '앱과 런처의 계정이 다릅니다.');
    log('앱·런처 계정 일치');
    if (step === 'same-account') return;
    if (step === 'identity') {
        check(await info('다른 계정', other) !== uid, '다른 시험 계정이 필요합니다.');
        await info('client-id 불일치', { ...app, client_id: launcher.client_id }, { rejection: 'error-invalid-access-token' });
        return;
    }

    await pause(steps.get(step));
    const revoked = { rejection: 'error-expired-access-token' };
    // Report both statuses even if the first client is unexpectedly still signed in.
    const results = await Promise.allSettled([
        info('기존 앱 토큰', app, step === 'logout-launcher' ? undefined : revoked),
        info('기존 런처 토큰', launcher, step === 'logout-app' ? undefined : revoked),
    ]);
    for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        if (result.value !== undefined) check(result.value === uid, '남은 세션의 계정이 바뀌었습니다.');
    }
}

async function confirmAction(action) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
        await prompt.question(action + ' 후 Enter를 누르세요. ');
    } finally {
        prompt.close();
    }
}

if (import.meta.main) {
    const step = process.argv[2];
    const launcherWeb = process.argv[3] === '--launcher-web';
    try {
        check(process.argv.length === (launcherWeb ? 4 : 3) && steps.has(step),
            '사용법 node scripts/check-account.mjs ' + [...steps.keys()].join('|') + ' [--launcher-web]');
        await checkAccount(step, await loadSettings(launcherWeb), confirmAction);
        console.log('PASS ' + step);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
