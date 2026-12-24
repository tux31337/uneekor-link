import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mobileInstall } from './mobile-install.mjs';

// A QA dev client can keep the old JS bundle after a PC reboot. The APK version
// alone cannot tell us whether it negotiates either installation capability.
const view = 'view-release-setup-2026.7.30';
const refine = 'refine_plus-release-update-2.4.3';
const headers = ['Link-View-Setup', 'Link-Refine-Update'];
const device = randomUUID();
const token = randomUUID();
const mobile = mobileInstall('https://localhost', () => ({ owner: { access_token: 'fixture', client_id: 'fixture' }, token }), {
    async request({ method, url, headers: sent, data }) {
        assert.equal(url, '/v1/devices/' + device + '/gameday-update?catalog=true');
        assert.equal(sent['Link-Controller-Token'], token);
        for (const header of headers) assert.equal(sent[header], '1', header);
        assert.equal(method, data ? 'post' : 'get');
        if (data) assert.equal(data.action, data.release_id === view ? 'setup' : 'update');
        const release = data?.release_id ?? refine;
        const size = release === view ? 1380713424 : 16572093511;
        return { headers: {}, data: {
            device_id: device, simulated: false, install_supported: true,
            setup_release: view, update_release: refine, release_id: release,
            catalog: { pending: false, products: [
                { product: 'gameday', state: 'current', version: '2026.11.9', release_id: null },
                { product: 'view', state: 'setup', version: '2026.7.30', release_id: view },
                ...['refine_plus', 'refine'].map(product => ({ product, state: 'update', version: '2.4.3', release_id: refine })),
            ] },
            job: { job_id: randomUUID(), seq: 1, release_id: release, received: size, total: size,
                phase: data ? 'verifying' : 'downloaded', starts: 0, version: null, reason: data ? null : 'hash_unverified' },
        } };
    },
});

const status = await mobile.gameInstall(device, undefined, true);
for (const [product, release, action] of [['view', view, 'setup'], ['refine_plus', refine, 'update']]) {
    const card = mobile.forProduct(status, product);
    const key = randomUUID();
    const request = mobile.installControl(card, 'start', key);
    assert.deepEqual({ ...request }, { action, release_id: release, request_key: key });
    const reply = await mobile.gameInstall(device, request, true);
    assert.equal(reply.job.phase, 'verifying');
    const stopped = { ...reply, job: { ...reply.job, phase: 'stopped', reason: 'disk_full' } };
    assert.equal(mobile.storageBlocked(stopped.job), true);
    assert.equal(mobile.installSpaceGiB(stopped), release === view ? 6 : 20);
    assert.equal(mobile.installSpaceGiB({ ...stopped, job: { ...stopped.job, received: 0 } }), undefined);
    assert.equal(mobile.installSpaceGiB({ ...stopped, job: { ...stopped.job, reason: 'license_required' } }), undefined);
    const retry = mobile.installControl(mobile.forProduct(stopped, product), 'start', randomUUID());
    assert.equal(retry.action, action);
    assert.notEqual(retry.request_key, key);
    const unsupported = { ...card, [action + '_release']: undefined };
    assert.equal(mobile.installControl(unsupported, 'start', key).action, 'start');
    console.log(product, action, 'OK (simulated transport)');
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
    for (const marker of [...headers, 'setup_release', 'update_release', view, refine]) {
        assert.ok(bundle.includes(marker), 'Missing ' + marker + ' in Link QA. Reload the current Android development bundle.');
    }
    console.log('Link QA cached bundle contains both installation capabilities and release IDs.');
}
