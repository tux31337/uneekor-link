import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { accountInfo, validHeader } from '../check-account.mjs';

function parse(payload) {
    try {
        return typeof payload === 'string' ? JSON.parse(payload) : payload;
    } catch {
        return null;
    }
}

// Logout is scoped by the signed aud, even when the Client-Id header differs.
// This local check only limits cleanup. The API validates the signature and identity.
function forThisClient(session, clientId) {
    if (session?.client_id !== clientId || !validHeader(session.access_token, 3500)) return false;
    const parts = session.access_token.split('.');
    return parts.length === 3 && parse(Buffer.from(parts[1], 'base64url').toString())?.aud === clientId;
}

async function post({ endpoint, key }, action, label, session, log) {
    const headers = { 'Api-Key': key, 'Client-Id': session.client_id, 'Content-Type': 'application/json' };
    const body = {};
    if (action === 'token') {
        body.account_uid = session.account_uid;
        body.refresh_token = session.refresh_token;
    } else {
        headers['Access-Token'] = session.access_token;
    }
    const response = await fetch(new URL(action, endpoint), {
        method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (!response) throw new Error(label + ' 연결에 실패했습니다.');
    log(label + ' HTTP ' + response.status);
    const result = await response.json().catch(() => null);
    if (response.status !== 200 || result?.result !== 'ok') throw new Error(label + '에 실패했습니다.');
    return result.data;
}

export async function withQrSession(settings, clientId, payload, use, log = console.log) {
    return withAccountSession(settings, clientId, payload, use, log, 'QR 로그인');
}

export async function withAccountSession(settings, clientId, payload, use, log = console.log, label = 'PC SDK 로그인') {
    if (typeof use !== 'function') throw new TypeError('시험 동작이 필요합니다.');
    return runSession(settings, clientId, payload, log, use, label);
}

export async function checkQrSession(settings, clientId, payload, log = console.log) {
    return runSession(settings, clientId, payload, log);
}

async function runSession(settings, clientId, payload, log, use, label = 'QR 로그인') {
    const info = accountInfo(settings, log);
    const first = parse(payload);
    if (!forThisClient(first, clientId)) {
        throw new Error('시험 클라이언트와 일치하는 로그인 응답이 없어 로그아웃을 보내지 않았습니다.');
    }
    let renewed;
    try {
        const uid = await info(label, first);
        if (first.account_uid !== uid || !validHeader(first.refresh_token, 8192)) {
            throw new Error('로그인 계정 또는 갱신 정보를 확인할 수 없습니다.');
        }
        // Keep the login alive until the local test finishes, even if it rejects.
        if (use) return await use({ client_id: clientId, access_token: first.access_token });
        await info('client-id 불일치', { client_id: randomUUID(), access_token: first.access_token },
            { rejection: 'error-invalid-access-token' });
        // Access tokens issued in the same second can be identical.
        await delay(1100);
        const next = await post(settings, 'token', '시험 세션 갱신', first, log);
        if (!forThisClient(next, clientId) || next.access_token === first.access_token) {
            throw new Error('같은 시험 클라이언트의 새 토큰을 확인하지 못했습니다.');
        }
        renewed = next;
        if (next.account_uid !== uid || await info('갱신 후 계정', next) !== uid) {
            throw new Error('갱신 전후 계정이 다릅니다.');
        }
        log('갱신 전후 계정 일치');
    } finally {
        // The original token targets only this run, even if refresh returned an unexpected account.
        const revoked = { rejection: 'error-expired-access-token' };
        const logoutError = await post(settings, 'logout', '시험 세션 로그아웃', first, log)
            .then(() => null, error => error);
        const checks = [info('로그아웃 후 최초 토큰', first, revoked)];
        if (renewed) checks.push(info('로그아웃 후 갱신 토큰', renewed, revoked));
        const results = await Promise.allSettled(checks);
        if (results.some(result => result.status === 'rejected')) {
            throw new Error('시험 세션 종료를 확인하지 못했습니다. 시험 계정의 로그인 상태를 확인하세요.');
        }
        log('시험 세션 종료 확인');
        if (logoutError) throw logoutError;
    }
}
