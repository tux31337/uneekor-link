import { USER_ENDPOINTS, type User } from '@/api/user';
import { isNativeAvailable } from '@/bridge';
import { sessionStore } from '@/lib/auth';
import { env } from '@/lib/env';
import { http } from '@/lib/http';
import type { ApiResult } from '@/types/api';

import { active, report } from './link-account-report';

async function sha256(value: string) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkOwner() {
    if (!active() || !env.isDev || !isNativeAvailable() || location.origin !== 'http://localhost:3004') return;
    if (env.apiEndpoint !== 'https://api-v2.golfsvc.com/v2') return;
    const { clientId, ownerUid, accounts } = sessionStore.getState();
    if (!ownerUid || !accounts[ownerUid]) return;
    const response = await http.postForm<ApiResult<User>>(
        USER_ENDPOINTS.me,
        { fetchSubProfiles: true },
        { accountUid: ownerUid },
    );
    if (response.result !== 'ok') return;
    await report(response.data, ownerUid, clientId, sha256, () => {
        const current = sessionStore.getState();
        return current.ownerUid === ownerUid && current.clientId === clientId &&
            current.accounts[ownerUid] === accounts[ownerUid];
    });
}

// Fast Refresh can load the test after WPF has already restored its owner.
if (typeof window !== 'undefined' && env.isDev) {
    queueMicrotask(() => {
        if (sessionStore.getState().status === 'signedIn') void checkOwner().catch(() => {});
    });
}
