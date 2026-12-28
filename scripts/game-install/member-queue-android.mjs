import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { listen, root } from '../local-tls.mjs';
import { scratch } from '../processes.mjs';
import { accountPort, linkPort, mobile, nativeEnv } from './android-build.mjs';
import { screen } from './android-screen.mjs';

const pkg = 'com.uneekor.app.linkqueue';
const run = promisify(execFile);
const build = join(process.env.LINK_TEST_ARTIFACTS, 'android');

async function buildApp() {
    const cwd = join(mobile, 'android');
    const source = await readFile(join(cwd, 'app/src/main/AndroidManifest.xml'), 'utf8');
    const manifest = source.replace(/<intent-filter\b[^>]*>[\s\S]*?<\/intent-filter>/g,
        filter => filter.includes('android.intent.action.MAIN') ? filter : '')
        .replace('android:allowBackup="true"', 'android:allowBackup="false"')
        .replace('android:usesCleartextTraffic="true"', 'android:networkSecurityConfig="@xml/link_queue"')
        .replace('android:label="@string/app_name"', 'android:label="Link USB QA" tools:replace="android:label"');
    assert.ok(!manifest.includes('autoVerify') && manifest.includes('@xml/link_queue') && manifest.includes('Link USB QA'));
    for (const name of ['xml', 'raw']) await mkdir(join(build, 'res', name), { recursive: true });
    await writeFile(join(build, 'AndroidManifest.xml'), manifest);
    await copyFile(root, join(build, 'res/raw/link_queue_root.pem'));
    await writeFile(join(build, 'res/xml/link_queue.xml'), `<network-security-config>
        <base-config cleartextTrafficPermitted="false">
            <trust-anchors><certificates src="@raw/link_queue_root"/></trust-anchors>
        </base-config>
    </network-security-config>`);
    const envFile = join(build, 'trial.env');
    await writeFile(envFile, 'EXPO_PUBLIC_REST_API_ENDPOINT=https://localhost:' + accountPort + '\nEXPO_PUBLIC_API_KEY=local-android-trial\n');
    await run('cmd.exe', ['/d', '/c', 'gradlew.bat', ':app:assembleRelease', '--offline', '--max-workers=4',
        '-PreactNativeArchitectures=arm64-v8a', '-I', join(import.meta.dirname, 'android/dev.gradle')], {
        cwd, windowsHide: true, maxBuffer: 24 * 1024 * 1024,
        env: { ...nativeEnv, NODE_ENV: 'production', LINK_ANDROID_BUILD: build, LINK_ANDROID_QUEUE_TEST: '1',
            ENVFILE: envFile, EXPO_OVERRIDE_METRO_CONFIG: join(import.meta.dirname, 'android/metro-queue.cjs') },
    }).catch(error => {
        const log = [error.stdout, error.stderr].join('\n').replace(/\0+/g, '');
        throw Error(log.split(/\r?\n/).filter(line => /[Ee]rror|[Ff]ailed|[Cc]annot|[Uu]nable|^> /.test(line))
            .map(line => line.slice(0, 320)).slice(-12).join('\n') || log.slice(-1200));
    });
    const apk = join(build, 'app/outputs/apk/release/uneekor-release.apk');
    const sdk = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA, 'Android/Sdk');
    const { stdout } = await run(join(sdk, 'build-tools/36.0.0/aapt.exe'), ['dump', 'badging', apk], { windowsHide: true });
    assert.ok(stdout.includes("package: name='" + pkg + "'") && stdout.includes("application-label:'Link USB QA'"));
    return apk;
}

// Require a named device. Never replace a package or USB mapping on the handset.
export async function prepareAndroid(serial, origin) {
    assert.match(serial, /^[A-Za-z0-9_-]+$/);
    const adb = async (...args) => (await run('adb', ['-s', serial, ...args], {
        windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 120000, encoding: 'buffer',
    })).stdout;
    const command = async (...args) => (await adb(...args)).toString().trim();
    const shell = (...args) => command('shell', ...args);
    assert.equal(await command('get-state'), 'device');
    assert.equal(await shell('pm', 'list', 'packages', pkg), '');
    console.log('Building a separate arm64 USB test app with the temporary test CA');
    const apk = await buildApp();
    let pending;
    const client = Promise.withResolvers();
    const server = https.createServer({ cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) },
        (req, res) => {
            const id = req.headers['client-id'];
            if (pending || req.url !== '/session' || req.method !== 'GET' || !/^[a-f0-9-]{36}$/i.test(id))
                return res.writeHead(404).end();
            pending = res;
            client.resolve(id);
        });
    const mappings = [];
    let installed = false;
    const focused = async () => assert.ok((await shell('dumpsys', 'window')).split('\n')
        .some(line => line.includes('mCurrentFocus=') && line.includes(pkg + '/')), 'USB test app must be in the foreground');
    const rows = async () => {
        await focused();
        return screen(command);
    };
    const capture = async name => {
        await focused();
        await writeFile(join(build, name + '.png'), await adb('exec-out', 'screencap', '-p'));
    };
    async function tap(pattern, scroll = false) {
        for (let n = 0; n < 5; n++) {
            const items = await rows();
            const match = items.find(item => pattern.test(item.label));
            if (match) {
                await focused();
                await shell('input', 'tap', match.x, match.y);
                await delay(350);
                return;
            }
            if (scroll) {
                await focused();
                await shell('input', 'swipe', 450, 1580, 450, 780, 350);
            }
            await delay(500);
        }
        await capture('failure');
        throw Error('Missing USB queue control ' + pattern);
    }
    return {
        async connect() {
            for (const [from, to] of [[linkPort, new URL(origin).port], [accountPort, await listen(server)]]) {
                await command('reverse', '--no-rebind', 'tcp:' + from, 'tcp:' + to);
                mappings.push(from);
            }
            assert.match(await command('install', '--no-incremental', apk), /Success/);
            installed = true;
            await shell('input', 'keyevent', 'KEYCODE_WAKEUP');
            await shell('am', 'start', '-W', '-n', pkg + '/com.uneekor.app.MainActivity');
            return Promise.race([client.promise, delay(18000, null, { ref: false }).then(() => {
                throw Error('USB client did not request its temporary session');
            })]);
        },
        async request(session, controller) {
            pending.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            pending.end(JSON.stringify({ auth: { account_uid: session.uid, access_token: session.access_token,
                client_id: session.client_id, permissions: [1], expires_at: Math.floor(Date.now() / 1000) + 600 }, controller }));
            await delay(1100);
            await tap(/^대기열 보기$/);
            await tap(/^AIMY$/);
            await tap(/^GameDay$/);
            await capture('selection');
            await tap(/^선택한 제품 다운로드$/);
            await delay(700);
            await tap(/^Refine\+?$/, true);
            await tap(/^VIEW$/, true);
            await capture('files');
            await tap(/^선택한 제품 다운로드 및 설치$/, true);
        },
        async check() {
            await delay(2500);
            await focused();
            await shell('input', 'swipe', 450, 600, 450, 1640, 350);
            await delay(500);
            if ((await rows()).some(item => item.label === '대기열 보기')) await tap(/^대기열 보기$/);
            await capture('result');
            // A ListRow exposes the combined accessible label and each text child.
            // Compare the ordered titles and captions, not substring counts.
            const done = '다운로드 완료 · 설치 안 함';
            const stopped = '작업이 중단됐습니다. PC 연결과 제어 권한을 확인해 주세요.';
            const state = (await rows()).sort((a, b) => a.y - b.y);
            const labels = state.map(row => row.label);
            assert.ok(labels.includes('진행 중 0개 · 설치 대기 0개'));
            const statuses = labels.filter(label => label === done || label === stopped);
            assert.deepEqual(statuses, [done, done, stopped, stopped]);
            const names = ['GameDay', 'AIMY', 'VIEW', 'Refine+ · Refine'];
            const order = names.map(name => labels.indexOf(name));
            assert.ok(order.every((index, i) => index >= 0 && (!i || index > order[i - 1])));
            for (const [i, start] of order.entries())
                assert.ok(labels.slice(start + 1, order[i + 1]).includes(statuses[i]), names[i]);
            console.log('PASS Android USB Member queue, per-product file completion and permission guidance');
        },
        async close() {
            server.closeAllConnections();
            server.close();
            for (const from of mappings) await command('reverse', '--remove', 'tcp:' + from);
            if (installed) assert.match(await command('uninstall', pkg), /Success/);
        },
    };
}
