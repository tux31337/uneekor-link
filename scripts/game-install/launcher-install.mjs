import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateRawSync } from 'node:zlib';
import { listen } from '../local-tls.mjs';
import { scratch, waitFor } from '../processes.mjs';
import { submitWithRetry } from '../account-qr/shared-agent.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { mobileInstall } from './mobile-install.mjs';
import { remoteUpdater, stageUpdater } from './remote-updater.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const local = name => join(scratch, name);
const old = '2026.7.21', goal = '2026.11.9';

export async function fixture(env, artifacts, operation) {
    assert.ok(artifacts && ['setup', 'update'].includes(operation));
    if (remoteUpdater) assert.equal(operation, 'update');
    const updater = remoteUpdater ? await stageUpdater(env, artifacts) : null;
    for (const version of [old, goal]) {
        await mkdir(local(version));
        await copyFile(join(artifacts, version, 'Version.dll'), join(local(version), 'Version.dll'));
    }
    const release = 'fixture-gameday-' + operation + '-' + goal;
    const paths = JSON.parse(await readFile(new URL('../../windows/GameInstaller/GameDay20261109.json', import.meta.url)))
        .map(x => x.path).concat('Uninstall.exe');
    const placeholder = await readFile(join(local(goal), 'Version.dll'));
    const data = Buffer.alloc(262144);
    let position = 0;
    const files = paths.map(path => {
        const bytes = path === 'Uninstall.exe' ? Buffer.from(operation + '-removal-fixture') :
            path.endsWith('.exe') ? placeholder : Buffer.from(path + goal);
        const chunk = deflateRawSync(bytes);
        position += chunk.copy(data, position);
        assert.ok(position < data.length);
        return { path, size: bytes.length, compressed: chunk.length, sha256: hash(bytes) };
    });
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const payload = Buffer.from(JSON.stringify({
        release, sha256: hash(data), files, probe_sha256: updater?.actionHash,
    }).padEnd(16384 - 64));
    const image = Buffer.concat([sign('sha256', payload, { key: privateKey, dsaEncoding: 'ieee-p1363' }), payload]);
    assert.equal(image.length, 16384);
    await writeFile(local('manifest.bin'), image, { flag: 'wx' });

    let waitData = false, corrupt = false, paced = false;
    const requests = [];
    const server = createServer((req, res) => {
        const header = req.url === '/installer';
        const file = header ? image : Buffer.from(data);
        const tag = header ? '"manifest"' : '"body"';
        const start = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1]);
        assert.ok(header || req.url === '/data');
        assert.equal(req.headers['if-range'], tag);
        assert.equal(req.headers.range, 'bytes=' + start + '-' + (file.length - 1));
        requests.push({ name: req.url, start });
        if (!header && corrupt) file[0] ^= 1;
        res.writeHead(206, {
            ETag: tag, Connection: 'close', 'Content-Length': file.length - start,
            'Content-Range': 'bytes ' + start + '-' + (file.length - 1) + '/' + file.length,
        });
        if (paced && !header) {
            // Deliver bytes while Android renders. The durable reader still reports 5%
            // until the data file is complete, and a silent connection expires in 10s.
            let at = start;
            const tick = () => {
                if (!paced || at + 4096 >= file.length) {
                    clearInterval(timer);
                    res.end(file.subarray(at));
                } else {
                    res.write(file.subarray(at, at + 4096));
                    at += 4096;
                }
            };
            const timer = setInterval(tick, 2000);
            res.once('close', () => clearInterval(timer));
            tick();
        } else if (waitData && !header) res.flushHeaders();
        else res.end(file.subarray(start));
    });
    const port = await listen(server);
    Object.assign(env, {
        UNEEKOR_LINK_GAMEDAY_DOWNLOAD: '1', LINK_TEST_GAMEDAY_SOURCE: 'registration',
        LINK_TEST_LAUNCHER_INSTALL: '1', LINK_TEST_DOWNLOAD_PORT: String(port),
        LINK_TEST_INSTALL_PUBLIC: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    });
    return {
        operation, release, files, requests, updater,
        pace(enabled) { paced = enabled; },
        corruptData(enabled) { corrupt = enabled; },
        async [Symbol.asyncDispose]() { server.closeAllConnections(); await server[Symbol.asyncDispose](); },
        async check({ origin, app, other, id, a, b, ui, device, restartWpf, restartAgent, restart, replacePhone }) {
            using db = new DatabaseSync(local('link.sqlite3'), { readOnly: true });
            const history = [];
            let owner = app, token = a;
            const mobile = mobileInstall(origin, () => ({ owner, token }));
            const sdk = createLinkClient(origin, () => owner);
            const viaPhone = async body => {
                const value = await mobile.gameInstall(id, body);
                assert.equal(value.operation, operation);
                assert.equal(value.release_id, release);
                history.push(value.job);
                return value;
            };
            const send = (body, account = owner, credential = token) => submitWithRetry(async () => {
                const response = await fetch(origin + '/v1/devices/' + id + '/gameday-install', {
                    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9000),
                    headers: { Authorization: 'Bearer ' + account.access_token, 'Client-Id': account.client_id,
                        'Link-Controller-Token': credential, 'Content-Type': 'application/json' },
                    body: body && JSON.stringify(body),
                });
                const text = await response.text();
                if (!response.ok) throw Object.assign(Error(response.status + ' ' + text), {
                    status: response.status, retryAfterSeconds: Number(response.headers.get('retry-after')),
                });
                const value = JSON.parse(text);
                assert.ok(value.simulated && value.install_supported && value.device_id === id);
                assert.equal(value.operation, operation);
                assert.equal(value.release_id, release);
                history.push(value.job);
                return value.job;
            });
            const hold = phase => writeFile(local('hold-' + phase), '', { flag: 'wx' });
            const free = phase => unlink(local('hold-' + phase));
            const effects = async () => (await readFile(local('effects.txt'), 'utf8').catch(() => '')).trim().split('\n');
            const count = async phase => (await effects()).filter(x => x === phase).length;
            const start = () => ({ action: 'start', request_key: randomUUID(), release_id: release });
            const control = (action, job) => ({ action, request_key: randomUUID(), job_id: job.job_id,
                ...(action !== 'cancel' && { seq: job.seq }) });
            const status = (phase, reason) => waitFor(async () => {
                await delay(170);
                const job = await send();
                if (['completed', 'failed', 'stopped', 'repair_required'].includes(job?.phase)) {
                    assert.equal(job.phase, phase, JSON.stringify(job));
                    if (reason) assert.equal(job.reason, reason, JSON.stringify(job));
                }
                return job?.phase === phase && job;
            }, phase, 22000);
            const granted = job => db.prepare('SELECT permit_ms FROM game_downloads WHERE job=?').get(job.job_id).permit_ms;
            const prepare = async () => {
                const before = await count('prepared');
                await hold('prepared');
                const request = start();
                const job = await send(request);
                await waitFor(async () => await count('prepared') > before, 'prepared');
                return { request, job };
            };
            const reconnect = async () => {
                await restart();
                await waitFor(() => device()?.online && device().launcher?.state === 'normal', 'launcher reconnect', 25000);
            };
            await assert.rejects(send(start(), other, b), { status: 403 });
            await assert.rejects(send({ ...start(), path: 'remote' }), { status: 422 });
            await assert.rejects(send({ ...start(), release_id: 'gameday-release-update-2026.11.9' }), { status: 409 });
            await ui('gameHome');
            await waitFor(() => device()?.launcher?.state === 'normal', 'launcher sample');
            assert.equal((await mobile.devices()).devices.find(pc => pc.id === id)?.game_install, true);
            assert.equal((await createLinkClient(origin, () => other).devices()).devices[0].game_install, undefined);
            const available = await viaPhone();
            assert.equal(available.job, null);
            await updater?.screen(ui, null, undefined, '지금 업데이트');
            assert.deepEqual(await sdk.gameInstall(id, token), available);
            await assert.rejects(send({ ...start(), release_id: release.replace(operation, operation === 'update' ? 'setup' : 'update') }), { status: 409 });

            await updater?.checkRegistration(ui, restartWpf, async reason => {
                const job = await send(start());
                const denied = await status('stopped', reason);
                assert.equal(job.job_id, denied.job_id);
                assert.equal(denied.received, 0);
                assert.equal(denied.starts, 0);
                assert.equal(granted(job), null);
                assert.equal(requests.length, 0);
                assert.deepEqual((await viaPhone()).job, denied);
                return denied;
            });
            if (operation === 'setup') {
                for (const [check, reason] of Object.entries({
                    terms: 'terms_required', license: 'license_required', components: 'prerequisites_required',
                    firewall: 'firewall_required', destination: 'permission_denied',
                })) {
                    await hold(check);
                    const blocked = (await viaPhone(mobile.installControl(available, 'start', randomUUID()))).job;
                    const result = await status('stopped', reason);
                    assert.equal(result.job_id, blocked.job_id);
                    assert.deepEqual((await viaPhone()).job, result);
                    assert.equal(granted(blocked), null);
                    assert.equal(requests.length, 0);
                    await free(check);
                }
                console.log('PASS setup phone received five preparation reasons before any transfer');
            }
            waitData = true;
            const original = mobile.installControl(available, 'start', randomUUID());
            const active = (await viaPhone(original)).job;
            await waitFor(() => requests.length === 2, 'manifest received');
            const current = await viaPhone();
            const partial = current.job;
            assert.equal(partial.received, image.length);
            await updater?.screen(ui, active, 'downloading', '다운로드 중', '5');
            assert.equal((await send(start())).job_id, active.job_id);
            const pause = await viaPhone(mobile.installControl(current, 'pause', randomUUID()));
            const paused = pause.job;
            assert.equal(paused.phase, 'paused');
            await assert.rejects(send(control('pause', partial)), { status: 409 });
            waitData = false;
            await hold('prepared');
            await viaPhone(mobile.installControl(pause, 'resume', randomUUID()));
            await waitFor(async () => await count('prepared') === 1, 'held permission');
            assert.deepEqual(requests.map(x => x.name), ['/installer', '/data', '/data']);
            const cancel = mobile.installControl(await viaPhone(), 'cancel', randomUUID());
            const canceled = (await viaPhone(cancel)).job;
            assert.equal(canceled.reason, 'canceled');
            assert.deepEqual(await send(cancel), canceled);
            assert.deepEqual(await send(original), canceled);
            assert.equal(granted(active), null);
            await free('prepared');
            console.log('PASS', operation, 'Owner, pause, resume, concurrent request and cancellation before permission');

            corrupt = true;
            const broken = await send(start());
            await status('stopped', 'file_corrupt');
            assert.equal(granted(broken), null);
            corrupt = false;
            if (updater) {
                const waiting = await prepare();
                assert.equal(await ui('updaterDisable'), 'Disable');
                await free('prepared');
                const disabled = await status('stopped', 'update_disabled');
                assert.equal(disabled.received, disabled.total);
                assert.equal(disabled.starts, 0);
                assert.equal(granted(waiting.job), null);
                assert.equal(await count('applying'), 0);
                assert.equal(await ui('updaterEnable'), 'Restore');
                console.log('PASS PC disabled after download, no permit or updater launch');
            }
            const abandoned = await prepare();
            const beforeKill = await status('verifying');
            await restartWpf(beforeKill, true);
            await free('prepared');
            const stopped = await status('stopped', 'interrupted');
            assert.equal(granted(abandoned.job), null);
            assert.deepEqual(await send(abandoned.request), stopped);
            assert.equal(await count('recovered-interrupted'), 1);
            assert.equal(await count('applying'), 0);
            console.log('PASS', operation, 'WPF killed before permission, no application or grant on replay');
            const stale = await prepare();
            await reconnect();
            await free('prepared');
            await status('stopped', 'permit_denied');
            assert.equal(granted(stale.job), null);
            const detached = await prepare();
            await restartAgent(async () => {
                await assert.rejects(send(), { status: 409 });
                assert.equal(granted(detached.job), null);
            });
            await free('prepared');
            const denied = await status('stopped', 'permit_denied');
            assert.deepEqual(await send(detached.request), denied);
            assert.equal(granted(detached.job), null);
            console.log('PASS', operation, 'new Agent connection cannot inherit the initial Owner request');
            const revoked = await prepare();
            const phone = await replacePhone();
            owner = phone.session;
            token = phone.token;
            await free('prepared');
            await assert.rejects(send(revoked.request, app, a), { status: 403 });
            await status('stopped', 'permit_denied');
            assert.equal(granted(revoked.job), null);
            assert.equal(await count('applying'), 0);
            await updater?.verifyRuns();
            console.log('PASS', operation, 'corrupt package, changed server session and revoked phone, zero applications');

            await using session = await updater?.open();
            await hold('registered');
            const crashed = start();
            const interrupted = await send(crashed);
            await waitFor(async () => await count('registered') === 1, 'first registry write');
            const installing = await status('installing');
            assert.ok(granted(interrupted));
            await assert.rejects(send(control('cancel', installing)), { status: 409 });
            await restartWpf(installing, true);
            await free('registered');
            const restored = await status('failed', 'interrupted');
            assert.deepEqual(await send(crashed), restored);
            assert.equal(await count('recovered-interrupted'), 2);
            assert.equal(await count('applying'), 1);
            await updater?.verifyRuns(interrupted);
            console.log('PASS', operation, 'WPF killed during registration, rolled back once, no replay');

            await hold('recorded');
            if (updater) await hold('applying');
            const final = mobile.installControl(await viaPhone(), 'start', randomUUID());
            const accepted = (await viaPhone(final)).job;
            if (updater) {
                // The phone sends no GET between start and the two UI observations.
                await waitFor(async () => await count('applying') === 2, 'dedicated updater completion');
                await updater.verifyRuns(interrupted, accepted);
                await session.finished(interrupted, accepted);
                await updater.screen(ui, accepted, 'installing', '설치 중', '100');
                await free('applying');
            }
            await waitFor(async () => await count('recorded') > 0 && granted(accepted) &&
                (await effects()).at(-1) === 'recorded', 'durable result');
            await updater?.screen(ui, accepted, 'checking', '설치 결과 확인 중', '100');
            assert.equal((await viaPhone()).job.phase, 'checking');
            const received = requests.length;
            await restartAgent(async () => assert.ok(granted(accepted)));
            assert.equal((await send(final)).job_id, accepted.job_id);
            await reconnect();
            assert.equal((await send(final)).job_id, accepted.job_id);
            if (!updater) await restartWpf(accepted, true);
            await free('recorded');
            if (updater) {
                await updater.screen(ui, accepted, 'completed');
                await restartWpf(accepted, true);
            }
            const done = await status('completed');
            assert.equal(done.starts, 1);
            assert.equal(done.version, goal);
            assert.deepEqual((await viaPhone()).job, done);
            assert.deepEqual((await sdk.gameInstall(id, token, final)).job, done);
            assert.deepEqual(await send(final), done);
            assert.equal(requests.length, received);
            assert.equal(await count('applying'), 2);
            assert.equal(await count('recovered-completed'), updater ? 0 : 1);
            for (const file of files) assert.equal(hash(await readFile(join(local('GameDay'), file.path))), file.sha256);
            assert.equal(await ui('gameInstallPc'), goal);
            assert.equal(requests.length, received + 2, 'PC replay must not download another package');
            for (const file of files) assert.equal(hash(await readFile(join(local('desktop/GameDay'), file.path))), file.sha256);
            const delegated = await updater?.verifyRuns(interrupted, accepted);
            console.log('PASS', operation, 'PC and phone produced matching 41 files, one desktop consent and one application');
            const evidence = join(artifacts, operation + '-' + done.job_id + '.json');
            await writeFile(evidence, JSON.stringify({ operation, history, requests, delegated, effects: await effects(),
                approved: db.prepare('SELECT count(*) AS n FROM game_downloads WHERE permit_ms IS NOT NULL').get().n,
                source_requests: 0, files: files.length }, null, 2), { flag: 'wx' });
            console.log('PASS', operation, 'signed fixture, 41 files, version, reconnect, committed crash and replay', evidence);
        },
    };
}
