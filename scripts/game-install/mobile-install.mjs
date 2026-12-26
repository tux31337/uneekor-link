import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { submitWithRetry } from '../account-qr/shared-agent.mjs';

// Use the adjacent app's real type checks, controller-token plumbing and client.
// Only device storage, login and React Native's XHR transport are substituted.
export function mobileInstall(origin, identity, transport) {
    assert.equal(new URL(origin).hostname, 'localhost');
    const require = createRequire(import.meta.url);
    const { load } = require('../../../uneekor-mobileapp/scripts/tests/lib/connection-test-harness.cjs');
    const auth = {
        getAuthGeneration: () => 1,
        getAuthCredentials: async () => ({ authData: { access_token: identity().owner.access_token, expires_at: 1000 } }),
        nowInSeconds: () => 1, getClientId: async () => identity().owner.client_id,
    };
    const errors = load('src/data/client/link-error.ts', {});
    const api = transport ?? {
        request: ({ method, url, data, headers }) => submitWithRetry(async () => {
            assert.ok(url === '/v1/devices' || /^\/v1\/devices\/[a-f0-9-]+\/gameday-(install|update\?catalog=true)$/.test(url) ||
                /^\/v1\/commands(\/[a-f0-9-]+)?$/.test(url));
            if (url !== '/v1/devices') assert.equal(headers['Link-Controller-Token'], identity().token);
            const reply = await fetch(origin + url, {
                method, headers: { ...headers, 'Content-Type': 'application/json' },
                redirect: 'error', signal: AbortSignal.timeout(9000),
                body: data && JSON.stringify(data),
            });
            if (!reply.ok) throw Object.assign(Error(String(reply.status)), {
                status: reply.status, retryAfterSeconds: Number(reply.headers.get('retry-after')),
                response: { status: reply.status, data: await reply.json() },
            });
            return { data: await reply.json(), headers: reply.headers };
        }),
    };
    const client = load('src/data/client/link.ts', {
        axios: { __esModule: true, default: { create: () => api }, isAxiosError: e => !!e.response },
        '@/utils/auth-utils': auth, '@/utils/config': { __esModule: true, default: { LINK_API_ENDPOINT: origin } },
        './http-client': {}, './link-endpoints': load('src/data/client/link-endpoints.ts', {}), './link-error': errors,
    });
    const mobile = load('src/data/link/game-install.ts', {
        '@/utils/auth-utils': auth, '../client/link-error': errors, '../client/link': client,
        './controller-token': { requireControllerToken: async () => identity().token },
    });
    const { devices, sendCommand, command } = client.linkClient;
    return { ...mobile, devices, sendCommand, command, linkProtocol: client.linkProtocol, readLinkLogin: client.readLinkLogin };
}
