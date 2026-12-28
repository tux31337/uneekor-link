import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';

const mobile = resolve(import.meta.dirname, '../../../../uneekor-mobileapp');
const cwd = join(mobile, 'android');
const build = mkdtempSync(resolve(import.meta.dirname, '../../../target/dev-apk-'));
const config = parseEnv(readFileSync(join(mobile, '.env'), 'utf8'));
assert.equal(config.EXPO_PUBLIC_REST_API_ENDPOINT?.replace(/\/$/, ''), 'https://api-v2.golfsvc.com/v2');
assert.ok(config.EXPO_PUBLIC_API_KEY && config.EXPO_PUBLIC_QRLOGIN_WEBSOCKET_SERVER);
assert.ok(Object.keys(config).every(name => name.startsWith('EXPO_PUBLIC_')), 'Only mobile public settings may be bundled');
// Leave the installed apps' HTTPS associations, custom schemes and backups alone.
const source = readFileSync(join(cwd, 'app/src/main/AndroidManifest.xml'), 'utf8');
const manifest = source.replace(/<intent-filter\b[^>]*>[\s\S]*?<\/intent-filter>/g, filter =>
    filter.includes('android.intent.action.MAIN') ? filter : '')
    .replace('android:allowBackup="true"', 'android:allowBackup="false"')
    .replace('android:label="@string/app_name"', 'android:label="Link DEV" tools:replace="android:label"');
assert.ok(!manifest.includes('autoVerify') && manifest.includes('Link DEV') && manifest.includes('android.intent.action.MAIN'));
writeFileSync(join(build, 'AndroidManifest.xml'), manifest);
const env = { ...process.env, LINK_ANDROID_BUILD: build, LINK_ANDROID_QUEUE_TEST: '0', ENVFILE: '.env', EXPO_NO_DOTENV: '1',
    CI: '1', NODE_ENV: 'production', EXPO_NO_TELEMETRY: '1', EXPO_OFFLINE: '1',
    EXPO_OVERRIDE_METRO_CONFIG: join(import.meta.dirname, 'metro-dev.cjs') };
execFileSync('cmd.exe', ['/d', '/c', 'gradlew.bat', ':app:assembleRelease', '--offline', '--max-workers=4',
    '-PreactNativeArchitectures=arm64-v8a,x86_64', '-I', join(import.meta.dirname, 'dev.gradle')],
    { cwd, env, windowsHide: true, stdio: 'inherit' });
console.log(join(build, 'app/outputs/apk/release/uneekor-release.apk'));
