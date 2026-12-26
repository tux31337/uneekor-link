import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import qrCode from '../phone/node_modules/qrcode-generator/dist/qrcode.mjs';
import { scratch, waitFor } from '../processes.mjs';
import { accountPort, apk, linkPort, mobile, nativeEnv } from './android-build.mjs';

const require = createRequire(join(mobile, 'package.json'));
const sdk = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA, 'Android/Sdk');
let serial;
const metroPort = 18081;
const adb = async (...args) => (await promisify(execFile)(join(sdk, 'platform-tools/adb.exe'), args, {
    windowsHide: true, timeout: args[2] === 'install' ? 180000 : 30000, maxBuffer: 16 * 1024 * 1024, encoding: 'buffer',
})).stdout;
export const command = async (...args) => {
    assert.ok(serial, 'No trial emulator selected');
    return (await adb('-s', serial, ...args)).toString().trim();
};
export const shell = (...args) => command('shell', ...args);
export const capture = path => adb('-s', serial, 'exec-out', 'screencap', '-p').then(bytes => writeFile(path, bytes));
const pkg = 'com.uneekor.app';

export async function camera(path, claim) {
    if (claim !== undefined) assert.ok(/^uneekor-link:register:v2:[0-9a-f]{64}$/.test(claim));
    const code = qrCode(0, 'M');
    code.addData(claim ?? 'Link QA');
    code.make();
    // With this API 31 camera and portrait display, the square preview is
    // centred on source pixel (180, 240). Keep the full quiet zone in view.
    const width = 640, height = 480, scale = 6, n = code.getModuleCount();
    const data = Buffer.alloc(width * height * 4, 255);
    for (let row = 0; row < n; row++) for (let col = 0; col < n; col++) {
        if (claim === undefined || !code.isDark(row, col)) continue;
        const x = 180 - n * scale / 2 + col * scale;
        const y = (height - n * scale) / 2 + row * scale;
        for (let offset = 0; offset < scale; offset++) {
            const pixel = ((y + offset) * width + x) * 4;
            data.fill(0, pixel, pixel + scale * 4);
        }
    }
    await writeFile(path, require('jpeg-js').encode({ width, height, data }, 100).data);
}

function service(binary, args, cwd, env) {
    const child = spawn(binary, args, { windowsHide: true, cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let logs = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs = (logs + chunk).slice(-1200); });
    child.on('error', e => { logs = e.message; });
    return {
        child,
        get startupLog() { return logs; },
        check() {
            if (!child.pid || child.exitCode !== null) throw Error('Startup failed: ' + logs);
        },
    };
}

export async function boot(services, photo) {
    // A camera check can occupy the first pair while Gradle is building.
    // Never send setup or shutdown commands to an existing device.
    const devices = (await adb('devices')).toString();
    serial = ['emulator-5580', 'emulator-5582'].find(id => !devices.includes(id));
    assert.ok(serial, 'Both trial emulator ports are occupied');
    const avd = 'Link025_' + scratch.slice(-6) + '_' + serial.split('-')[1];
    const folder = join(scratch, avd + '.avd');
    await mkdir(folder);
    await writeFile(join(scratch, avd + '.ini'), 'avd.ini.encoding=UTF-8\npath=' + folder + '\ntarget=android-31\n');
    await writeFile(join(folder, 'config.ini'), [
        'avd.ini.encoding=UTF-8', 'abi.type=x86_64', 'hw.cpu.arch=x86_64', 'hw.cpu.ncore=4',
        'hw.ramSize=3072', 'hw.lcd.width=1080', 'hw.lcd.height=2340', 'hw.lcd.density=420',
        'hw.device.name=pixel_5', 'hw.mainKeys=no', 'hw.keyboard=yes', 'hw.camera.back=emulated',
        'hw.camera.front=emulated', 'disk.dataPartition.size=4G', 'tag.id=google_apis',
        'image.sysdir.1=system-images/android-31/google_apis/x86_64/',
    ].join('\n'));
    services.emulator = service(join(sdk, 'emulator/emulator.exe'), [
        '-avd', avd, '-port', serial.split('-')[1], '-no-window', '-no-snapshot', '-no-audio',
        '-no-boot-anim', '-gpu', 'swiftshader_indirect', '-camera-back', 'imagefile:' + photo,
        '-dns-server', '127.0.0.1', '-http-proxy', 'http://127.0.0.1:9',
    ], process.cwd(), { ...process.env, ANDROID_AVD_HOME: scratch });
    services.name = avd;
    await waitFor(async () => {
        services.emulator.check();
        await delay(750);
        return await shell('getprop', 'sys.boot_completed').catch(() => '') === '1';
    }, 'fresh Android device', 300000);
    assert.equal(await shell('getprop', 'ro.boot.qemu.avd_name'), avd);
    console.log('Android emulator ready');
    await shell('settings', 'put', 'system', 'screen_off_timeout', '1200000');
    await shell('wm', 'dismiss-keyguard');
}

export async function metro(services) {
    const status = async () => fetch('http://127.0.0.1:' + metroPort + '/status',
        { signal: AbortSignal.timeout(1500) }).then(r => r.text()).catch(() => '');
    assert.equal(await status(), '', 'Metro port occupied');
    services.metro = service(process.execPath, ['node_modules/expo/bin/cli', 'start', '--dev-client',
        '--localhost', '--port', String(metroPort), '--max-workers', '3'], mobile, {
        ...nativeEnv, EXPO_OVERRIDE_METRO_CONFIG: join(import.meta.dirname, 'android/metro.config.cjs'),
    });
    await waitFor(async () => {
        services.metro.check();
        await delay(500);
        return (await status()).includes('packager-status:running');
    }, 'local Expo server', 180000).catch(error => {
        // A cold file map can take longer than the emulator itself. Keep only
        // the startup stage in diagnostics, never the development environment.
        const stages = services.metro.startupLog.split(/\r?\n/).filter(line =>
            /^(Starting project|Starting Metro|Metro waiting|Waiting on|CommandError|Error:)/.test(line));
        throw new Error(error.message + ' ' + stages.at(-1)?.slice(0, 140), { cause: error });
    });
    console.log('Metro ready');
}

export async function openApp() {
    const url = 'exp+uneekor-app://expo-development-client/?disableOnboarding=1&disableFab=1&url='
        + encodeURIComponent('http://127.0.0.1:' + metroPort);
    await shell('am', 'start', '-a', 'android.intent.action.VIEW', '-d', "'" + url + "'", pkg);
}

export async function installApp(origin, port) {
    assert.match(origin, /^https:\/\/localhost:\d+$/);
    for (const [from, to] of [[linkPort, new URL(origin).port], [accountPort, port], [metroPort, metroPort]]) {
        await command('reverse', '--no-rebind', 'tcp:' + from, 'tcp:' + to);
    }
    assert.match(await command('install', '-t', apk), /Success/);
    await shell('pm', 'grant', pkg, 'android.permission.CAMERA');
    await openApp();
}

export async function restartApp() {
    const pid = await shell('pidof', pkg);
    await shell('am', 'force-stop', pkg);
    await openApp();
    await waitFor(async () => {
        const current = await shell('pidof', pkg).catch(() => '');
        return current && current !== pid;
    }, 'new Android process');
}

export async function shutdown(services) {
    services.metro?.child.kill();
    if (services.name && (await command('emu', 'avd', 'name').catch(() => '')).split(/[\r\n]/)[0] === services.name) {
        await command('emu', 'kill');
        await waitFor(async () => {
            await delay(300);
            return services.emulator.child.exitCode !== null && !(await adb('devices')).toString().includes(serial);
        }, 'emulator closed', 20000);
    }
}
