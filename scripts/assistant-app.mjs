// Exercise the app's own network and SQL implementations with loopback HTTP and disposable SQLite.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';

export const mobile = createRequire(new URL('../../uneekor-mobileapp/package.json', import.meta.url));
export const { load } = mobile('./scripts/tests/lib/connection-test-harness.cjs');
// The phone's v2 client is a separate checkout. Older clients still exercise the original API.
export const shotChat = existsSync(new URL('../../uneekor-mobileapp/src/features/agent/model/shot-chat.ts', import.meta.url))
    ? mobile('./scripts/tests/lib/shot-chat.cjs').chat : undefined;
export const clubs = load('src/theme/clubs.ts', { './club-colors': load('src/theme/club-colors.ts', {}) });
export const parser = load('src/features/agent/model/agent-request.ts', { '@/theme/clubs': clubs });

// Use the native app's path checks, selection, digest and read logic with a disposable document directory.
export function reportMedia(local, scope, File) {
    return load('src/features/agent/model/report-media.ts', {
        'expo-crypto': {
            CryptoDigestAlgorithm: { SHA256: 'sha256' },
            digest: async (algorithm, data) => Uint8Array.from(createHash(algorithm).update(data).digest()).buffer,
        },
        'expo-file-system': { File, Paths: { document: 'file:///sandbox/' } },
        '@/data/account-scope': scope,
        '@/data/local-db': local,
        '@/features/stats/model/report-camera': load('src/features/stats/model/report-camera.ts', {}),
        '@/utils/constants': { IS_WEB: !File },
        '@/utils/local-data': { LOCAL_DATA_ROOT: 'uneekor' },
    }, { ArrayBuffer, Uint8Array });
}

export function databases(file = () => ':memory:') {
    const scope = load('src/data/account-scope.ts', {});
    let db;
    const openDatabaseAsync = async (name) => {
        db = new DatabaseSync(file(name));
        const adapter = {
            execAsync: (sql) => db.exec(sql),
            getAllAsync: (sql, ...params) => db.prepare(sql).all(...params),
            getFirstAsync: (sql, ...params) => db.prepare(sql).get(...params),
            runAsync: (sql, ...params) => {
                const result = db.prepare(sql).run(...params.map(value => value ?? null));
                return { ...result, lastInsertRowId: result.lastInsertRowid };
            },
            withExclusiveTransactionAsync: (callback) => callback(adapter),
            closeAsync: () => db.close(),
        };
        return adapter;
    };
    const local = load('src/data/local-db.ts', {
        'expo-sqlite': { openDatabaseAsync },
        '@/data/account-scope': scope,
        '@/utils/async-storage': {},
        '@/utils/local-data': {},
    });
    return {
        scope,
        local,
        get db() {
            return db;
        },
    };
}

export function appClient(origin, hook = (_options, execute) => execute(), rest = origin) {
    const calls = [],
        logs = [];
    const auth = { token: 'synthetic-local-A', id: 'local-A', generation: 1, refresh: () => false };
    const utils = {
        getAuthGeneration: () => auth.generation,
        getAuthCredentials: async () => ({ authData: { access_token: auth.token, expires_at: 123, account_uid: auth.id } }),
        nowInSeconds: () => 1,
        getClientId: async () => auth.clientId ?? auth.id,
    };
    const errors = load('src/data/client/link-error.ts', {});
    const axios = mobile('axios');
    const client = load(
        'src/data/client/link.ts',
        {
            axios: {
                __esModule: true,
                default: {
                    create(config) {
                        const http = axios.create({ ...config, adapter: 'http', proxy: false, maxRedirects: 0 });
                        return {
                            request(input) {
                                assert.match(input.url, /^\/v1\/(assistant|report-jobs|report-devices|report-requests|chats)(\/|$)/);
                                assert.equal(input.headers['Link-Controller-Token'], undefined);
                                calls.push(input);
                                return hook(input, () => {
                                    // A non-local configuration can exercise the guard with a stub only.
                                    assert.match(config.baseURL, /^http:\/\/127\.0\.0\.1:\d+$/);
                                    return http.request(input);
                                });
                            },
                        };
                    },
                },
                isAxiosError: axios.isAxiosError,
            },
            '@/utils/config': { __esModule: true, default: { LINK_API_ENDPOINT: origin, REST_API_ENDPOINT: rest } },
            './http-client': { refreshSession: () => auth.refresh() },
            './link-endpoints': load('src/data/client/link-endpoints.ts', {}),
            './link-error': errors,
            '@/utils/auth-utils': utils,
        },
        { console: { warn: (...args) => logs.push(args) } },
    );
    return { ...client, utils, errors, auth, logs, calls };
}
