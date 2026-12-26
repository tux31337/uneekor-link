import assert from 'node:assert/strict';
import { join } from 'node:path';
import { unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, waitFor } from '../processes.mjs';
import { boot, camera, installApp, metro, shell, shutdown } from './android-device.mjs';
import { agentRow, openDownloads, tap, wait } from './android-screen.mjs';
import { checkInstall } from './android-install.mjs';

export async function checkAndroid({ origin, android, ui, device, fixture, artifacts }) {
    const services = {};
    const photo = join(scratch, 'camera.jpg');
    console.log('Preparing the local Android device and QR');
    try {
        await metro(services);
        // Boot needs an image path. Issue the single-use QR only when the
        // signed-in phone is about to open its camera, without extending its TTL.
        await camera(photo);
        await boot(services, photo);
        await installApp(origin, android.port);
        console.log('Android installed, opening the app');
        await tap(/^android.widget.EditText$/, 120000);
        // A cold emulator may still be attaching its keyboard to the first input.
        await delay(1500);
        await shell('input', 'text', android.email);
        await delay(800);
        await shell('input', 'keyevent', 'KEYCODE_ENTER');
        await delay(1500);
        await shell('input', 'text', android.password);
        await delay(1000);
        await shell('input', 'keyevent', 'KEYCODE_ENTER');
        await tap(/^Agent\b/, 35000);
        await agentRow(/^Scan QR code$/);
        const requestedAt = performance.now();
        const claim = await ui('register');
        await camera(photo, claim);
        await tap(/^Scan QR code$/);
        const scan = await wait(/^(Connect this PC|Simulated scanner)$/, 25000);
        const simulated = scan.label === 'Simulated scanner';
        if (simulated) {
            await shell('input', 'tap', scan.x, scan.y);
            await delay(700);
            await shell('input', 'text', claim).catch(() => { throw Error('Trial scanner unavailable'); });
        }
        await tap(/^Connect this PC$/, 25000);
        const qrToConnectMs = Math.round(performance.now() - requestedAt);
        await unlink(photo);
        await wait(/^Confirm on your PC$/);
        await ui('claim');
        await ui('confirm');
        await waitFor(() => device()?.launcher?.state === 'tray', 'WPF registration');
        assert.equal(device().role, 'owner');
        assert.equal(device().name, 'Link QA');
        await ui('gameHome');
        await waitFor(() => device()?.launcher?.state === 'normal', 'home');
        console.log('PASS Android', simulated ? 'simulated QR scanner' : 'camera QR', 'controller registration and WPF Owner approval');
        await tap(/^Done$/);
        // Registration grants access. Selecting the command destination is a separate owner action.
        await tap(/^Choose a PC$/);
        await tap(/^Link QA\b/);
        await wait(/^Link QA,/);
        await openDownloads();
        const registration = { qrToConnectMs, scanner: simulated ? 'simulated' : 'camera' };
        if (fixture) await checkInstall({ fixture, ui, artifacts, ...registration });
        else {
            const { checkDownload } = await import('./android-download.mjs');
            await checkDownload({ ui, artifacts, ...registration, transferControls: android.transferControls });
        }
    } finally {
        await shutdown(services);
    }
}
