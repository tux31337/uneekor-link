import { createSharedTestClient, type SharedTestSession } from '../../packages/mobile-client/src/index';

const origin = '@@ORIGIN@@';

export interface ControllerStore {
    read(key: string): Promise<string | null>;
    write(key: string, value: string): Promise<void>;
}

/** Pass an OS-backed secure store and a dedicated test session obtained outside the bundle. */
export function connectTrial(session: SharedTestSession, store: ControllerStore) {
    const client = createSharedTestClient(origin, session);
    const key = 'link.shared.' + new URL(origin).hostname + '.' + session.test_client_id;
    async function requireController() {
        const saved = await store.read(key);
        if (!saved) throw Error('controller_required');
        return saved;
    }
    return {
        devices: client.devices,
        subscribe: client.subscribe,
        command: client.command,
        async preview(qr: string) {
            const current = await store.read(key);
            const { controller_token, ...info } = await client.previewAccess(qr, current ?? undefined);
            return {
                info,
                // Invoke only after the user has verified the PC and confirmed the intent.
                async request() {
                    if (info.intent !== 'claim' && info.intent !== 'request') throw Error('already_requested');
                    if (controller_token) await store.write(key, controller_token);
                    return client.requestAccess(qr, await requireController());
                },
            };
        },
        async decide(id: string, decision: 'approve' | 'reject' | 'revoke') {
            await client.decideAccess(id, decision, await requireController());
        },
        async send(deviceId: string, action: 'launcher.open' | 'launcher.status' | 'launcher.minimize'
            | 'launcher.maximize' | 'device.status', requestKey: string) {
            return client.sendCommand(deviceId, action, requestKey, await requireController());
        },
    };
}
