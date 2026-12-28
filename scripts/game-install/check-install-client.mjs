import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mobileInstall } from './mobile-install.mjs';

// A QA dev client can keep the old JS bundle after a PC reboot. The APK version
// alone cannot tell us whether it negotiates each installation capability.
const game = 'gameday-release-setup-2026.11.9';
const view = 'view-release-setup-2026.7.30';
const refine = 'refine_plus-release-update-2.4.3';
const aimy = 'aimy-release-update-1.0.1';
const aimySetup = 'aimy-release-setup-0.1.22';
const aimyUpdate = 'aimy-release-update-0.1.22';
const headers = ['Link-Download-Queue', 'Link-Download-Details', 'Link-Refine-Setup', 'Link-View-Setup', 'Link-Refine-Update', 'Link-GameDay-Setup',
    'Link-Product-Catalog', 'Link-Aimy-Setup', 'Link-Aimy-Update'];
const device = randomUUID();
const token = randomUUID();
let unified;
let aimyAction;
const mobile = mobileInstall('https://localhost', () => ({ owner: { access_token: 'fixture', client_id: 'fixture' }, token }), {
    async request({ method, url, headers: sent, data }) {
        assert.equal(url, '/v1/devices/' + device + '/gameday-update?catalog=true');
        assert.equal(sent['Link-Controller-Token'], token);
        for (const header of headers) assert.equal(sent[header], '1', header);
        assert.equal(method, data ? 'post' : 'get');
        if (data) assert.equal(data.action, [refine, aimyUpdate].includes(data.release_id) ? 'update' : 'setup');
        const aimyRelease = aimyAction === 'setup' ? aimySetup : aimyUpdate;
        const release = data?.release_id ?? unified ?? refine;
        const size = release === aimySetup ? 3529745647 : release === aimyUpdate ? 3529744680 :
            release === game ? 7681889413 : release === view ? 1380713424 : unified ? 16572094484 : 16572093511;
        return { headers: {}, data: {
            device_id: device, simulated: false, install_supported: true,
            gameday_setup_release: game, setup_release: view, release_id: release,
            ...(unified ? { refine_setup_release: unified } : { update_release: refine }),
            ...(aimyAction && { ['aimy_' + aimyAction + '_release']: aimyRelease }),
            catalog: { pending: false, products: [
                { product: 'gameday', state: 'setup', version: '2026.11.9', release_id: game },
                { product: 'view', state: 'setup', version: '2026.7.30', release_id: view },
                { product: 'aimy', state: aimyAction ?? 'update', version: aimyAction ? '0.1.22' : '1.0.1',
                    release_id: aimyAction ? aimyRelease : aimy },
                ...['refine_plus', 'refine'].map(product => ({
                    product, state: unified ? 'setup' : 'update', version: '2.4.3', release_id: unified ?? refine,
                })),
            ] },
            job: { job_id: randomUUID(), seq: 1, release_id: release, received: size, total: size,
                phase: data ? 'verifying' : 'downloaded', starts: 0, version: null, reason: data ? null : 'hash_unverified' },
        } };
    },
});

const status = await mobile.gameInstall(device, undefined, true);
const stageKey = randomUUID();
assert.deepEqual({ ...mobile.installControl(mobile.forProduct(status, 'aimy'), 'start', stageKey) },
    { action: 'start', release_id: aimy, request_key: stageKey });
for (const [product, release, action] of [['gameday', game, 'setup'], ['view', view, 'setup'], ['refine_plus', refine, 'update']]) {
    const card = mobile.forProduct(status, product);
    const key = randomUUID();
    const request = mobile.installControl(card, 'start', key);
    assert.deepEqual({ ...request }, { action, release_id: release, request_key: key });
    const reply = await mobile.gameInstall(device, request, true);
    assert.equal(reply.job.phase, 'verifying');
    const stopped = { ...reply, job: { ...reply.job, phase: 'stopped', reason: 'disk_full' } };
    assert.equal(mobile.storageBlocked(stopped.job), true);
    assert.equal(mobile.installSpaceGiB(stopped), release === game ? 17 : release === view ? 6 : 20);
    assert.equal(mobile.installSpaceGiB({ ...stopped, job: { ...stopped.job, received: 0 } }), undefined);
    assert.equal(mobile.installSpaceGiB({ ...stopped, job: { ...stopped.job, reason: 'license_required' } }), undefined);
    const retry = mobile.installControl(mobile.forProduct(stopped, product), 'start', randomUUID());
    assert.equal(retry.action, action);
    assert.notEqual(retry.request_key, key);
    const unsupported = { ...card, [release === game ? 'gameday_setup_release' : action + '_release']: undefined };
    assert.equal(mobile.installControl(unsupported, 'start', key).action, 'start');
    console.log(product, action, 'OK (simulated transport)');
}

for (const name of ['refine', 'refine_plus']) {
    unified = name + '-release-setup-2.4.3';
    const ready = await mobile.gameInstall(device, undefined, true);
    for (const product of ['refine', 'refine_plus']) {
        const card = mobile.forProduct(ready, product);
        const request = mobile.installControl(card, 'start', randomUUID());
        assert.equal(request.action, 'setup');
        assert.equal(request.release_id, unified);
        const response = await mobile.gameInstall(device, request, true);
        assert.equal(mobile.installSpaceGiB({ ...response, job: { ...response.job, phase: 'stopped', reason: 'disk_full' } }), 36);
    }
    console.log(unified, 'OK (simulated transport)');
}

for (const [action, release_id] of [['setup', aimySetup], ['update', aimyUpdate]]) {
    aimyAction = action;
    const ready = await mobile.gameInstall(device, undefined, true);
    const card = mobile.forProduct(ready, 'aimy');
    const request_key = randomUUID();
    const request = mobile.installControl(card, 'start', request_key);
    assert.deepEqual({ ...request }, { action, release_id, request_key });
    const response = await mobile.gameInstall(device, request, true);
    assert.equal(response.job.release_id, release_id);
    assert.equal(response.job.phase, 'verifying');
    const files = { ...card, ['aimy_' + action + '_release']: undefined };
    assert.equal(mobile.installControl(files, 'start', request_key).action, 'start');
    console.log(release_id, 'OK (simulated transport)');
}

const args = process.argv.slice(2);
if (args.length) {
    assert.ok(args.length === 2 && args[0] === '--android' && /^[\w.:-]+$/.test(args[1]), 'Expected --android SERIAL');
    let bundle;
    try {
        bundle = execFileSync('adb', ['-s', args[1], 'exec-out', 'run-as', 'com.uneekor.app.linkqa', 'cat',
            'files/DevLauncherApp-BridgelessReactNativeDevBundle.js'], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 });
    } catch {
        throw new Error('Cannot read the Link QA development bundle. Check the USB connection and app.');
    }
    const installMessages = ['pc.install-play-canceled', 'pc.install-finished'];
    const management = ['pc.management-approval-required', 'pc.management-approved', 'pc.management-check-account', 'approval_required'];
    for (const marker of [...headers, 'setup_release', 'update_release', 'gameday_setup_release', 'refine_setup_release',
        'refine_setup_blocked', 'aimy_setup_release', 'aimy_update_release', aimySetup, aimyUpdate,
        view, refine, game, ...installMessages, ...management]) {
        assert.ok(bundle.includes(marker), 'Missing ' + marker + ' in Link QA. Reload the current Android development bundle.');
    }
    console.log('Link QA cached bundle contains installation capabilities, release IDs, GameDay messages and management states.');
}
