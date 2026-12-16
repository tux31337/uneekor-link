import { active, report, send } from './link-account-report';

const target = __TARGET__;
let started = false;
let canLogout: (() => boolean) | undefined;
let loggingOut = false;
let finished = false;

// Only the existing single-device logout path calls these hooks.
export function beginLogout() {
    loggingOut = canLogout?.() === true;
    canLogout = undefined;
}

export function endLogout() {
    finished = loggingOut;
}

// Bypass automatic refresh and session cleanup on 401. Never send credentials to the comparison server.
async function probe(uid: string, clientId: string, token: string, key: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const response = await fetch('https://api-v2.golfsvc.com/v2/accounts/info', {
            method: 'POST',
            headers: { 'Api-Key': key, 'Client-Id': clientId, 'Access-Token': token, 'Content-Type': 'application/json' },
            credentials: 'omit',
            redirect: 'error',
            signal: controller.signal,
            body: '{}',
        });
        const result = await response.json();
        if (response.status === 200 && result?.result === 'ok' &&
            result.data?.account_uid === uid && result.data?.client_id === clientId) return 'valid';
        if (response.status === 401) {
            const reason = result?.data?.errors?.key;
            if (reason === 'error-expired-access-token') return 'revoked';
            if (reason === 'error-invalid-expired-access-token') return 'expired';
            return 'rejected';
        }
        return 'unexpected';
    } catch {
        return 'failed';
    } finally {
        clearTimeout(timer);
    }
}

export async function watch(
    uid: string, clientId: string, token: string, key: string | undefined,
    digest: (value: string) => Promise<string>, current: () => boolean,
) {
    if (started || !active() || !uid || !clientId || !token || !key || !current()) return;
    started = true;
    if ((await probe(uid, clientId, token, key)) !== 'valid' || !current()) {
        await send('unavailable');
        return;
    }
    if (target) canLogout = current;
    try {
        const ready = await report({ account_uid: uid, client_id: clientId }, uid, clientId, digest, current);
        if (ready?.status !== 204) return;
        while (active()) {
            if (!loggingOut && !current()) {
                await send('changed');
                return;
            }
            const response = await send(finished ? 'logout' : 'wait');
            if (response.status === 202 && active()) {
                const status = await probe(uid, clientId, token, key);
                if (active()) await send(!target && !current() ? 'changed' : status);
                return;
            }
            if (response.status !== 204) return;
            await new Promise<void>((resolve) => setTimeout(resolve, 1500));
        }
    } finally {
        canLogout = undefined;
    }
}
