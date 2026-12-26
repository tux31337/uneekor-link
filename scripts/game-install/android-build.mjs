import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { root } from '../local-tls.mjs';
import { scratch } from '../processes.mjs';

export const mobile = fileURLToPath(new URL('../../../uneekor-mobileapp/', import.meta.url));
const build = join(scratch, 'android');
export const apk = join(build, 'app/outputs/apk/debug/uneekor-debug.apk');
export const linkPort = 18443, accountPort = 18444;
export const nativeEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^EXPO_PUBLIC_/i.test(key))),
    EXPO_OFFLINE: '1', EXPO_NO_DOTENV: '1', EXPO_NO_TELEMETRY: '1', CI: '1',
};

export async function buildAndroid() {
    const cwd = join(mobile, 'android');
    const manifest = await readFile(join(cwd, 'app/src/debug/AndroidManifest.xml'), 'utf8');
    assert.match(manifest, /<application /);
    assert.doesNotMatch(manifest, /networkSecurityConfig/);
    await mkdir(join(build, 'res/xml'), { recursive: true });
    await mkdir(join(build, 'res/raw'), { recursive: true });
    await copyFile(root, join(build, 'res/raw/link_test_root.pem'));
    await writeFile(join(build, 'AndroidManifest.xml'), manifest.replace('<application ',
        '<application android:networkSecurityConfig="@xml/link_trial" '));
    await writeFile(join(build, 'res/xml/link_trial.xml'), `<network-security-config>
        <base-config cleartextTrafficPermitted="false">
            <trust-anchors><certificates src="@raw/link_test_root"/></trust-anchors>
        </base-config>
        <domain-config cleartextTrafficPermitted="true">
            <domain>localhost</domain><domain>127.0.0.1</domain>
        </domain-config>
    </network-security-config>`);
    const envFile = join(build, 'trial.env');
    await writeFile(envFile, [
        'EXPO_PUBLIC_LINK_API_ENDPOINT=https://localhost:' + linkPort,
        'EXPO_PUBLIC_REST_API_ENDPOINT=https://localhost:' + accountPort,
        'EXPO_PUBLIC_CHAT_WEBSOCKET=https://localhost:' + accountPort,
        'EXPO_PUBLIC_API_KEY=local-android-trial',
    ].join('\n'));
    console.log('Building the loopback-only Android debug client');
    await promisify(execFile)('cmd.exe', ['/d', '/c', 'gradlew.bat', ':app:assembleDebug', '--offline',
        '--max-workers=4', '-PreactNativeArchitectures=x86_64', '-I',
        fileURLToPath(new URL('android.gradle', import.meta.url))], {
        cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
        env: { ...nativeEnv, LINK_ANDROID_BUILD: build, ENVFILE: envFile, NODE_ENV: 'development' },
    }).catch(error => { throw Error(error.stderr?.slice(-2600) || error.message); });
    console.log('Built Android x86_64 debug APK');
}
