import { names } from './package.mjs';

export const request = {
    device_id: 'test-pc', product: 'GameDay', install_type: 'update',
    release_id: 'mock-1.1.0', request_key: 'first',
};

// Each trial owns its buffers. A corruption test must never change the next download.
export function fixture() {
    const auth = {
        device: 'test-pc', registration: 'reg-1', owner: 'alice', phone: 'first-phone',
        registered: true, role: 'owner', online: true,
    };
    const pc = {
        registration: 'reg-1', allowedUser: 'user-1', user: 'user-1', session: 'session-1',
        enabled: true, owner: 'alice', login: 'alice', licensed: true, unlocked: true,
        bay: 'free', game: false, liveRange: false, manualUpdate: false, agentUpdate: false,
        launcherClosing: false, connected: true, withdrawn: false, installed: '1.0.0', channel: 'release',
        spaceAvailable: true, signer: 'mock-publisher',
        files: new Map(names.map(name => [name, Buffer.from('Mock update 1.1.0 ' + name)])),
        observed: { product: 'GameDay', main: '1.1.0', shipping: '1.1.0', content: true, user: 'user-1', launcher: '1.1.0' },
    };
    return { auth, pc };
}
