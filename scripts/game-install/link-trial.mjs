import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, waitFor } from '../processes.mjs';
import { buildSettings } from '../account-qr/shared-web.mjs';
import { submitWithRetry } from '../account-qr/shared-agent.mjs';
import { buildCard, withWebSnapshot } from './launcher.mjs';
import { remoteUpdater } from './remote-updater.mjs';

// Keep the same compiled UI through a long Android build, even if the
// neighbouring web checkout changes before the WPF host starts.
let updaterPages;
export async function buildHome(transferControls = false) {
    if (remoteUpdater) return updaterPages ??= withWebSnapshot(buildUpdaterPages);
    if (transferControls) return buildPages(undefined, true);
    return withWebSnapshot(buildPages);
}

async function buildUpdaterPages(web) {
    const features = join(web ?? join(import.meta.dirname, '../../../uneekor-launcher-web'), 'src/features');
    for (const [file, symbol] of [
        ['uneekor-link/index.ts', 'LinkSettingsPage'],
        ['software/components/software-task-control.tsx', 'installPhase'],
    ]) {
        const source = await readFile(join(features, file), 'utf8').catch(error => {
            if (error.code === 'ENOENT') return '';
            throw error;
        });
        assert.ok(source.includes(symbol), 'Launcher web must include ' + symbol + ' in src/features/' + file);
    }
    await buildPages(web);
    console.log('PASS isolated launcher settings and GameDay UI ready', web ? 'web snapshot' : 'working tree');
}

async function buildPages(web, transferControls = false) {
    await buildSettings(scratch, { switchAccount: true, web });
    const assets = {};
    let index = 0;
    for (const [path, file] of await buildCard({ wpf: true, web, nativeUpdater: remoteUpdater, linkTransfer: transferControls })) {
        const name = 'home-' + index++;
        await writeFile(join(scratch, name), file.data);
        assets[path] = [name, file.type];
    }
    await writeFile(join(scratch, 'home.json'), JSON.stringify(assets));
}

function client(origin, id, session, token, history, phone) {
    const url = origin + '/v1/dev/devices/' + id + '/gameday-update';
    return body => submitWithRetry(async () => {
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9000),
            headers: {
                Authorization: 'Bearer ' + session.access_token, 'Client-Id': session.client_id,
                ...(token && { 'Link-Controller-Token': token }),
                ...(body && { 'Content-Type': 'application/json' }),
            },
            body: body && JSON.stringify(body),
        });
        const data = await response.text();
        const result = response.headers.get('content-type')?.includes('application/json') ? JSON.parse(data) : null;
        if (history && result) {
            history.push({ phone, method: body ? 'POST' : 'GET', body, status: response.status, response: result });
        }
        if (!response.ok) throw Object.assign(Error(response.status + ' ' + data), {
            status: response.status, result, retryAfterSeconds: Number(response.headers.get('retry-after')),
        });
        assert.equal(result.simulated, true);
        assert.equal(result.device_id, id);
        return result.job;
    });
}

function command(action, job, scenario) {
    return {
        action, request_key: randomUUID(),
        ...(action !== 'start' && { job_id: job?.job_id }),
        ...(['pause', 'resume'].includes(action) && { seq: job?.seq }),
        ...(scenario && { scenario }),
    };
}

async function expectDenied(send, start, status, code) {
    for (const body of [undefined, start]) {
        await assert.rejects(send(body), error => {
            assert.equal(error.status, status);
            assert.deepEqual(error.result, { error: code });
            return true;
        });
    }
}

export async function checkUnsupportedUpdate(origin, id, app, token) {
    await expectDenied(client(origin, id, app, token), command('start'), 409, 'unsupported_action');
}

async function interactive(send) {
    const input = createInterface({ input: process.stdin, output: process.stdout });
    console.log('start [normal|interrupted|corrupt|failed|delayed], pause, resume, cancel, retry [상황], lookup, status, exit');
    console.log('완료 후에는 exit로 종료하세요. 창은 최대 30분간 유지됩니다.');
    try {
        while (true) {
            const [action, scenario] = (await input.question('GameDay > ')).trim().split(/\s+/);
            if (action === 'exit') break;
            try {
                const current = await send();
                console.log(action && action !== 'status' ? await send(command(action, current, scenario)) : current);
            } catch (error) { console.error(error.message); }
        }
    } finally { input.close(); }
}

export async function checkGameUpdate({ origin, app, other, id, a, b, ui, restart, restartAgent, restartWpf, replacePhone, device, install, source, WebSocket }) {
    const history = [];
    const send = client(origin, id, app, a, history, ['replace', 'revoke', 'granted'].includes(install) ? 'original' : undefined);
    const start = command('start', null, install ? 'normal' : 'interrupted');
    await assert.rejects(client(origin, id, app)(), /403.*controller_required/);
    await assert.rejects(client(origin, id, other, b)(start), /403.*owner_required/);
    await assert.rejects(send({ ...start, url: 'mock:forbidden' }), { status: 422 });
    await assert.rejects(send(start), /409.*account_mismatch/);
    await ui('gameHome');
    await waitFor(() => device()?.launcher?.state === 'normal', 'visible launcher sample');
    assert.equal(await send(), null);
    console.log('PASS: Owner, controller, launcher account and request schema checks');
    if (process.argv.includes('--game-update-console')) return interactive(send);

    const folder = join(process.env.LINK_TEST_ARTIFACTS, 'screens', randomUUID());
    const screens = [];
    await mkdir(folder, { recursive: true });
    console.log('WebView2 PNG · ' + folder);
    async function screen(name, job, label, installed = job?.version ?? '1.0.0') {
        let last;
        const matches = raw => {
            const { card, external, mutations } = JSON.parse(raw);
            last = card;
            assert.equal(external, 0);
            assert.equal(mutations, 0);
            assert.equal(card.error, undefined);
            const total = job?.total ?? 76;
            const received = job ? Number(card.received) : 0;
            if (job && (Number(card.total) !== total || received > total || received < job.received ||
                (Number(card.seq) === job.seq && received !== job.received))) return false;
            const percent = Math.floor(100 * received / total);
            const showProgress = job && !['stopped', 'failed', 'repair_required', 'completed'].includes(job.phase);
            if (['일시 정지됨', '다운로드 중단', '이어받는 중'].includes(label) &&
                card.text?.replace(label, '').includes('다운로드 중')) return false;
            return card.visible && card.cards === 3 && card.disabled === (job?.phase !== 'completed') &&
                card.phase === (job?.phase ?? 'idle') && card.job === job?.job_id &&
                ((!job && install) || card.footer.includes(received + ' / ' + total + ' B')) && card.footer.includes('버전 ' + installed) &&
                card.text.includes(label) && (!job || (Number(card.seq) >= job.seq &&
                (!showProgress || card.percent === String(percent) && card.text.includes(percent + '%'))));
        };
        try {
            await waitFor(async () => matches(await ui('gameCard')), name + ' card', 4000);
            await delay(160);
            assert.ok(matches(await ui('gameCapture')));
            await copyFile(join(scratch, 'home.png'), join(folder, name + '.png'));
            screens.push({ name, label });
        } catch (error) {
            await ui('gameCapture');
            await copyFile(join(scratch, 'home.png'), join(folder, 'error.png'));
            console.error(name, last);
            throw error;
        }
        console.log('PASS: ' + name + ' · ' + label + ' · ' + (last.footer ?? '').replaceAll('\n', ' '));
    }
    async function until(job, phase, { min = 0, minSeq = job.seq, read = send } = {}) {
        let previous = job;
        return waitFor(async () => {
            await delay(400);
            const next = await read();
            assert.equal(next.job_id, job.job_id);
            assert.ok(next.seq >= previous.seq && next.received >= previous.received);
            assert.equal(next.total, install ? job.total : 76);
            assert.equal(next.release_id, job.release_id);
            previous = next;
            if (next.phase === phase && next.received >= min && next.seq >= minSeq) return next;
            assert.ok(!['stopped', 'failed', 'repair_required', 'completed'].includes(next.phase),
                'Unexpected ' + next.phase + ' (' + next.reason + ') while waiting for ' + phase);
        }, phase, 24000);
    }

    await screen('01-idle', null, '지금 업데이트');
    if (install) {
        async function replaceOwner() {
            const { session, token } = await replacePhone();
            return client(origin, id, session, token, history, 'replacement');
        }
        await checkInstallation({ install, send, ui, restart, restartAgent, restartWpf, replaceOwner, device, screen, until, folder, source, WebSocket });
        await writeFile(join(folder, 'ranges.json'), JSON.stringify(source.requests, null, 2));
        await writeFile(join(folder, 'http.json'), JSON.stringify(history, null, 2));
        await writeFile(join(folder, 'index.html'), gallery(screens, true));
        return;
    }
    const first = await send(start);
    assert.equal(first.phase, 'downloading');
    assert.equal((await send(start)).job_id, first.job_id);
    await assert.rejects(send({ ...start, scenario: 'failed' }), /409.*request_key_conflict/);
    const partial = await until(first, 'downloading', { min: 12 });
    await screen('02-downloading', partial, '다운로드 중');
    const pause = command('pause', partial);
    const paused = await send(pause);
    assert.equal(paused.phase, 'paused');
    assert.deepEqual(await send(pause), paused);
    await screen('03-paused', paused, '일시 정지됨');
    await ui('gameReload');
    await screen('04-reloaded', paused, '일시 정지됨');
    await restart();
    await waitFor(() => device()?.online && device().launcher, 'reconnected WPF', 25000);
    await waitFor(async () => {
        try { assert.deepEqual(await send(), paused); return true; }
        catch (error) { if (error.status !== 409) throw error; await delay(450); }
    }, 'paused after reconnection');
    const resumed = await send(command('resume', paused));
    assert.equal(resumed.received, paused.received);
    assert.equal(resumed.phase, 'downloading');
    await assert.rejects(send(command('pause', first)), /409.*state_changed/);
    const progress = await until(resumed, 'downloading', { min: resumed.received + 4 });
    await screen('05-resumed', progress, '이어받는 중');
    const interrupted = await until(progress, 'interrupted');
    assert.equal(interrupted.received, 40);
    assert.equal(interrupted.starts, 0);
    await screen('06-interrupted', interrupted, '다운로드 중단');
    await assert.rejects(send(command('resume', paused)), /409.*state_changed/);
    assert.deepEqual(await send(), interrupted);
    const continued = await send(command('resume', interrupted));
    assert.deepEqual(continued, { ...interrupted, phase: 'downloading', seq: interrupted.seq + 1 });
    const downloaded = await until(continued, 'downloading', { min: interrupted.received + 4 });
    await screen('07-continued', downloaded, '이어받는 중');
    const verifying = await until(downloaded, 'verifying');
    await screen('08-verifying', verifying, '파일 확인 중');
    const canceled = await send(command('cancel', verifying));
    assert.equal(canceled.reason, 'canceled');
    assert.equal(canceled.starts, 0);
    await screen('09-canceled', canceled, '업데이트 취소됨');
    const retry = command('retry', canceled, 'corrupt');
    const second = await send(retry);
    assert.notEqual(second.job_id, first.job_id);
    assert.deepEqual(await send(start), canceled);
    await assert.rejects(send(command('cancel', first)), /409.*state_changed/);
    const corrupt = await until(second, 'stopped');
    assert.equal(corrupt.received, corrupt.total);
    assert.equal(corrupt.reason, 'file_corrupt');
    assert.equal(corrupt.starts, 0);
    assert.equal(corrupt.version, null);
    assert.deepEqual(await send(retry), corrupt);
    await screen('10-corrupt', corrupt, '파일 확인 실패');
    const third = await send(command('retry', corrupt, 'failed'));
    assert.notEqual(third.job_id, second.job_id);
    const failure = await until(third, 'failed');
    assert.equal(failure.starts, 1);
    assert.equal(failure.reason, 'installer_failed');
    assert.equal(failure.version, null);
    await screen('11-failed', failure, '설치 실패');
    const final = await send(command('retry', failure, 'delayed'));
    assert.notEqual(final.job_id, third.job_id);
    const installing = await until(final, 'installing');
    await assert.rejects(send(command('cancel', installing)), /409.*state_changed/);
    await screen('12-installing', installing, '설치 중');
    const unknown = await until(installing, 'unknown');
    await screen('13-unknown', unknown, '결과 미확인');
    await assert.rejects(send(command('retry', unknown)), /409.*state_changed/);
    const done = await send(command('lookup', unknown));
    assert.equal(done.job_id, final.job_id);
    assert.equal(done.phase, 'completed');
    assert.equal(done.version, '1.1.0');
    assert.equal(done.starts, 1);
    assert.deepEqual(await send(), done);
    await screen('14-completed', done, '지금 시작');
    await restart(undefined, { enableGameTrial: false });
    await assert.rejects(send(), { status: 404 });
    await writeFile(join(folder, 'http.json'), JSON.stringify(history, null, 2));
    await writeFile(join(folder, 'index.html'), gallery(screens));
    console.log('PASS: Link HTTP → WSS → Agent → .window → WPF → launcher home, HTTP recovery and final result');
}

async function checkInstallation({ install, send, ui, restart, restartAgent, restartWpf, replaceOwner, device, screen, until, folder, source, WebSocket }) {
    const root = join(scratch, 'install-state');
    const service = install === 'service';
    const serviceRoot = service ? join(process.env.ProgramFiles, 'Link025Lab') : root;
    const restarts = [];
    const versionFile = join(root, 'launcher-version');
    const profile = () => readFile(versionFile, 'utf8');
    const modifiedAt = async () => (await stat(versionFile, { bigint: true })).mtimeNs;
    const calls = step => readFile(join(serviceRoot, 'state', String(step), 'calls.log'), 'utf8')
        .catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
    const keepHost = ['reconnect', 'replace', 'granted'].includes(install);
    const interrupted = ['recorded', 'exited', 'saved'].includes(install);
    const starts = install === 'recorded' ? 0 : 1;
    let previous, firstCheckpoint, resumeRequest;
    const current = join(root, 'current');
    const registration = join(root, 'registration');
    const original = await readFile(registration);
    const initialWrite = await modifiedAt();
    const permission = async () => JSON.parse(await ui('gamePermission'));
    const activity = [];
    async function probe(phase, blocked) {
        const observed = JSON.parse(await ui('gameActivity'));
        assert.deepEqual(observed, {
            busy: blocked ? await ui('gameReservationKind') : null,
            manual: !blocked, start: !blocked,
        }, phase);
        activity.push({ phase, ...observed });
        await writeFile(join(folder, 'activity.json'), JSON.stringify(activity, null, 2));
    }
    const ticketFor = job => join(root, 'lookup-' + job.job_id.replaceAll('-', ''));
    const cache = job => join(root, 'download-' + job.job_id.replaceAll('-', ''));
    const ranges = step => source.requests.filter(r => r.step === step).map(r => [r.name, r.offset, r.sent]);
    async function noStart(start, job, reason, label, approval = null) {
        assert.equal(job.reason, reason);
        assert.equal(job.starts, 0);
        assert.equal(job.phase, 'stopped');
        assert.deepEqual(await send(start), job);
        await assert.rejects(send(command('resume', job)), /409.*state_changed/);
        await assert.rejects(send(command('start')), /409.*state_changed/);
        await screen('1-' + reason, job, label);
        await ui('gameReload');
        await screen('1-reload', job, label);
        assert.deepEqual(await permission(), { approved: approval, signed: false });
        assert.deepEqual(await send(), job);
        for (const path of [current, ticketFor(job)]) await assert.rejects(stat(path), { code: 'ENOENT' });
        assert.deepEqual(await readdir(cache(job)), []);
        assert.deepEqual(await readdir(join(root, 'state')), []);
        assert.equal(await profile(), '1.0.0');
        assert.equal(await modifiedAt(), initialWrite);
        assert.deepEqual(await readFile(registration), original);
        source.offline();
        if (install !== 'manual') await probe(reason, false);
        console.log('PASS: ' + install + ', no grant, installation or profile write, transfer cache removed');
    }
    async function revokeDuringDownload(start, partial) {
        assert.ok(partial.received > 0 && partial.received < partial.total);
        assert.deepEqual(await permission(), { approved: null, signed: false });
        const read = await replaceOwner();
        await expectDenied(send, start, 403, 'controller_required');
        assert.deepEqual(await read(), partial);
        // Even a replay from the replacement must not transfer the original authorization.
        assert.deepEqual(await read(start), partial);
        source.release();
        const verified = await until(partial, 'verifying', { read });
        assert.equal(verified.received, partial.total);
        await screen('1-verified', verified, '파일 확인 중');
        await ui('gameCaptured');
        const stopped = await until(verified, 'stopped', { read });
        assert.deepEqual(stopped, { ...verified, seq: verified.seq + 1, phase: 'stopped',
            reason: 'permit_denied', starts: 0, version: null });
        await screen('1-denied', stopped, '설치 전 중단');
        await expectDenied(send, start, 403, 'controller_required');
        assert.deepEqual(await read(start), stopped);
        await assert.rejects(read(command('retry', stopped)), /409.*state_changed/);
        await ui('gameReload');
        assert.deepEqual(await read(), stopped);
        await screen('1-reload', stopped, '설치 전 중단');
        // A timeout would also stop the job. Require an explicit server denial and no grant.
        assert.deepEqual(await permission(), { approved: false, signed: false });
        await probe('permit_denied', false);
        for (const path of [current, ticketFor(stopped)]) await assert.rejects(stat(path), { code: 'ENOENT' });
        assert.deepEqual(await readdir(join(root, 'state')), []);
        assert.equal(await calls(1), '');
        assert.deepEqual(await readFile(registration), original);
        assert.equal(await profile(), '1.0.0');
        assert.equal(await modifiedAt(), initialWrite);
        console.log('PASS: original phone revoked during download, explicit denial, no grant, start or profile write');
    }
    async function readAfterRestart() {
        return waitFor(async () => {
            try {
                const job = await send();
                assert.ok(job, 'A restarted session must not offer a fresh installation');
                return job;
            } catch (error) {
                if (!/409.*launcher_unavailable/.test(error.message)) throw error;
                await delay(350);
            }
        }, 'VerifyWpf lookup');
    }
    async function rejectRecord(job, file, replacement, label) {
        await rename(file, file + '.original');
        try {
            await writeFile(file, replacement);
            await restartWpf(job);
            await assert.rejects(readAfterRestart(), /409.*state_changed/);
            await assert.rejects(send(command('start')), /409.*state_changed/);
            assert.deepEqual(await readFile(file), replacement);
            console.log('PASS: rejected ' + label + ' after VerifyWpf restart');
        } finally {
            await rename(file + '.original', file);
        }
    }
    async function reconnectAgent(start, checking, from, since) {
        console.log('Holding the signed trial in checking for over 90 seconds before restarting the Agent');
        // Measure real elapsed time after the first checking observation, outside any HTTP request.
        await delay(91_000);
        const elapsed = Math.floor(performance.now() - since);
        assert.ok(elapsed > 90_000);
        assert.deepEqual(await send(), checking);
        const pids = await restartAgent(async () => {
            await assert.rejects(send(), /409.*device_offline/);
            await assert.rejects(send(start), /409.*device_offline/);
            await screen('1-offline', checking, '설치 결과 확인 중', from);
        });
        assert.deepEqual(await send(), checking);
        assert.deepEqual(await send(start), checking);
        await assert.rejects(send(command('start')), /409.*state_changed/);
        await assert.rejects(send({ ...start, scenario: 'failed' }), /409.*request_key_conflict/);
        await screen('1-reconnected', checking, '설치 결과 확인 중', from);
        return { checking_ms_before_restart: elapsed, pids };
    }

    async function checkContinuity(start, checking, from, target, read) {
        const since = performance.now();
        const modified = await modifiedAt();
        const checkpoint = await readFile(current);
        const ticket = await readFile(ticketFor(checking));
        const host = Number(await ui('gameHostPid'));
        assert.ok(host > 0);
        assert.equal(checking.starts, 1);
        assert.equal(await calls(1), target + '\n');
        assert.equal(await profile(), target);

        let reconnect;
        if (install === 'replace') {
            assert.deepEqual(await send(), checking);
            read = await replaceOwner();
            await expectDenied(send, start, 403, 'controller_required');
            assert.deepEqual(await read(), checking);
            await screen('1-replaced', checking, '설치 결과 확인 중', from);
        } else if (install === 'reconnect') {
            reconnect = await reconnectAgent(start, checking, from, since);
        } else {
            await expectDenied(send, start, 403, 'controller_required');
            assert.deepEqual(await read(), checking);
        }
        assert.deepEqual(await readFile(current), checkpoint);
        await ui('gameCaptured');
        // A new phone observes the job by GET without inheriting the old phone's request key.
        const result = await until(checking, 'completed', { read });
        assert.deepEqual(result, { ...checking, seq: checking.seq + 1, phase: 'completed', version: target });
        if (install !== 'reconnect') await expectDenied(send, start, 403, 'controller_required');
        else assert.deepEqual(await send(start), result);
        assert.deepEqual(await read(), result);
        assert.equal(Number(await ui('gameHostPid')), host);
        assert.deepEqual(await readFile(ticketFor(checking)), ticket);
        assert.deepEqual(await readFile(registration), original);
        assert.equal(await modifiedAt(), modified);
        assert.equal(await profile(), target);
        assert.equal(await calls(1), target + '\n');
        if (reconnect) {
            await writeFile(join(folder, 'reconnect.json'), JSON.stringify({
                ...reconnect, checking, result, profile_unchanged: true,
            }, null, 2));
            console.log('PASS: Agent-only restart after ' + reconnect.checking_ms_before_restart + ' ms, same checking job, one start, no profile rewrite');
        } else {
            console.log('PASS: replaced Owner phone, old GET and replay denied during checking and after completion, one start, no profile rewrite');
        }
        return result;
    }
    async function transferControls(start, partial, files) {
        const cachePath = cache(partial);
        const image = join(cachePath, 'installer.part');
        const data = join(cachePath, 'data.part');
        const prefix = async () => JSON.parse(await readFile(join(cachePath, 'download.json'), 'utf8'));
        assert.equal(partial.received, 2048);
        assert.deepEqual(ranges(1), [['installer', 0, 2048]]);
        if (install === 'cancel') {
            const cancel = command('cancel', partial);
            const stopped = await send(cancel);
            assert.deepEqual(await send(cancel), stopped);
            await waitFor(() => !source.pending, 'pending HTTP read canceled');
            await noStart(start, stopped, 'canceled', '업데이트 취소됨');
            return;
        }
        let paused;
        if (install === 'restart') {
            // Kill the actual window with a pending body read, before it can flush on disposal.
            await restartWpf(partial, true);
            paused = await readAfterRestart();
            assert.deepEqual(paused, { ...partial, seq: partial.seq + 1, phase: 'interrupted' });
            await screen('1-crash', paused, '다운로드 중단');
            await rejectRecord(paused, image, Buffer.alloc(2048), 'modified HTTP prefix');
            await restartWpf(paused);
            assert.deepEqual(await readAfterRestart(), paused);
        } else {
            const pause = command('pause', partial);
            paused = await send(pause);
            assert.deepEqual(paused, { ...partial, seq: partial.seq + 1, phase: 'paused' });
            assert.deepEqual(await send(pause), paused);
            await screen('1-paused', paused, '일시 정지됨');
            if (install === 'paused') await probe('paused', false);
            await ui('gameReload');
            await screen('1-reload-paused', paused, '일시 정지됨');
            if (install === 'disconnect') {
                const pids = await restartAgent(() => expectDenied(send, start, 409, 'device_offline'));
                await writeFile(join(folder, 'reconnect.json'), JSON.stringify({ pids, paused }, null, 2));
                assert.deepEqual(await send(pause), paused);
            }
        }
        await waitFor(() => !source.pending, 'HTTP response closed on pause');
        assert.deepEqual(await readFile(image), files.installer.subarray(0, 2048));
        assert.equal((await stat(data)).size, 0);
        assert.equal((await prefix()).InstallerBytes, 2048);
        assert.deepEqual(await send(start), paused);
        if (install === 'tamper') await writeFile(image, Buffer.alloc(2048));
        const resume = command('resume', paused);
        resumeRequest = resume;
        const resumed = await send(resume);
        assert.equal(resumed.job_id, paused.job_id);
        if (install === 'tamper') {
            const stopped = await until(resumed, 'stopped');
            assert.deepEqual(ranges(1), [['installer', 0, 2048]]);
            await noStart(start, stopped, 'file_corrupt', '파일 확인 실패');
            return;
        }
        await assert.rejects(send(command('pause', partial)), /409.*state_changed/);
        const next = await until(resumed, 'downloading', { min: 4096 });
        await screen('1-resumed', next, '이어받는 중');
        source.release();
        if (install !== 'transfer') return next;
        const broken = await until(next, 'interrupted');
        assert.equal(broken.received, files.installer.length + 4);
        assert.equal(broken.starts, 0);
        await screen('1-interrupted', broken, '다운로드 중단');
        assert.deepEqual(await readFile(image), files.installer);
        assert.deepEqual(await readFile(data), files.data.subarray(0, 4));
        assert.equal((await prefix()).DataBytes, 4);
        assert.deepEqual(await send(resume), broken);
        await assert.rejects(send(command('resume', paused)), /409.*state_changed/);
        const continued = await send(command('resume', broken));
        const last = await until(continued, 'downloading', { min: broken.received + 4 });
        await screen('1-continued', last, '이어받는 중');
        source.release();
        return last;
    }
    for (let step = 1; step <= (install === 'pair' || service ? 2 : 1); step++) {
        const from = '1.' + (step - 1) + '.0';
        const target = '1.' + step + '.0';
        assert.equal(await profile(), from);
        const files = source.begin(step);
        const start = command('start');
        if (install === 'manual') {
            assert.equal(await ui('update'), 'ok');
            await assert.rejects(send(start), /409.*state_changed/);
            assert.equal(await send(), null);
            assert.deepEqual(source.requests, []);
            assert.equal(await ui('updated'), 'ok');
            console.log('PASS: manual update before request, no download or job');
        }
        const job = await send(start);
        assert.equal(job.phase, 'downloading');
        assert.match(job.release_id, /^[A-F0-9]{64}$/);
        assert.notEqual(job.job_id, previous?.job_id);
        assert.notEqual(job.release_id, previous?.release_id);
        assert.equal(job.total, files.installer.length + files.data.length);
        assert.equal((await send(start)).job_id, job.job_id);
        await assert.rejects(send(command('start')), /409.*state_changed/);
        if (previous) await assert.rejects(send(command('lookup', previous)), /409.*state_changed/);
        const partial = await until(job, 'downloading', { min: 1 });
        await screen(step + '-download', partial, '다운로드 중', from);
        if (install === 'busy') await ui('busy');
        if (install === 'unknown') await ui('stopInterface');
        if (install === 'manual') {
            assert.equal(await ui('update'), 'ok');
            assert.deepEqual(await send(start), partial);
        }
        if (install === 'revoke') return revokeDuringDownload(start, partial);
        let last = partial;
        if (['transfer', 'cancel', 'tamper', 'restart', 'disconnect', 'paused'].includes(install)) {
            last = await transferControls(start, partial, files);
            if (!last) return;
        } else source.release();
        if (install === 'corrupt') {
            const stopped = await until(last, 'stopped');
            assert.equal(stopped.received, job.total);
            return noStart(start, stopped, 'file_corrupt', '파일 확인 실패');
        }
        const verified = await until(last, 'verifying');
        assert.equal(verified.received, job.total);
        await screen(step + '-verified', verified, '파일 확인 중', from);
        assert.deepEqual(await readFile(join(cache(job), 'installer.part')), files.installer);
        assert.deepEqual(await readFile(join(cache(job), 'data.part')), files.data);
        const resumed = ['transfer', 'restart', 'disconnect', 'paused'].includes(install);
        assert.deepEqual(ranges(step), [
            ...(resumed ? [['installer', 0, 2048], ['installer', 2048, files.installer.length - 2048]]
                : [['installer', 0, files.installer.length]]),
            ...(install === 'transfer' ? [['data', 0, 4], ['data', 4, files.data.length - 4]] : [['data', 0, files.data.length]]),
        ]);
        source.offline();
        if (install === 'handoff') {
            // The network hash already matched. Alter the same-length on-disk copy at handoff.
            const data = Buffer.from(files.data);
            data[0] ^= 1;
            await writeFile(join(cache(job), 'data.part'), data);
            await ui('gameCaptured');
            return noStart(start, await until(verified, 'stopped'), 'file_corrupt', '파일 확인 실패');
        }
        await ui('gameCaptured');
        if (install === 'busy' || install === 'unknown') {
            const stopped = await until(verified, 'stopped');
            await ui(install === 'busy' ? 'idle' : 'startInterface');
            return noStart(start, stopped, install === 'busy' ? 'simulator_busy' : 'occupancy_unknown', '설치 전 중단');
        }
        if (install === 'manual' || install === 'paused') {
            const stopped = await until(verified, 'stopped');
            assert.equal(stopped.seq, verified.seq + 1);
            await noStart(start, stopped, 'reserved', '설치 전 중단');
            if (install === 'manual') {
                assert.equal(JSON.parse(await ui('gameActivity')).busy, 'update_in_progress');
                assert.equal(await ui('updated'), 'ok');
                await probe('manual_released', false);
            }
            return;
        }
        if (['restart', 'disconnect'].includes(install)) {
            const stopped = await until(verified, 'stopped');
            return noStart(start, stopped, 'permit_denied', '설치 전 중단', install === 'restart' ? null : false);
        }
        const permitted = await until(verified, 'permitted');
        assert.deepEqual(await permission(), { approved: true, signed: true });
        await screen(step + '-permitted', permitted, '설치 준비 중', from);
        await probe('permitted', true);
        if (install === 'live' || install === 'locked') {
            const live = install === 'live';
            const client = live && new WebSocket('ws://127.0.0.1:' + await ui('interfacePort'));
            const message = async () => (await once(client, 'message', { signal: AbortSignal.timeout(5000) }))[0].toString();
            if (live) assert.equal(await message(), 'connected');
            else await ui('gameObserveLock');
            await ui('gameCaptured');
            const stopped = await until(permitted, 'stopped');
            assert.equal(stopped.reason, live ? 'simulator_busy' : 'session_locked');
            assert.equal(stopped.starts, 0);
            assert.equal(await calls(step), '');
            assert.equal(await modifiedAt(), initialWrite);
            assert.deepEqual(await send(start), stopped);
            for (const path of [current, ticketFor(job)]) await assert.rejects(stat(path), { code: 'ENOENT' });
            if (live) {
                client.send('still connected');
                assert.equal(await message(), 'still connected');
                client.close();
                await once(client, 'close');
            }
            await screen('1-blocked', stopped, '설치 전 중단');
            await probe('after_block', false);
            console.log('PASS: ' + install + ' after permission, zero starts, manual reservation restored');
            return;
        }
        let read = send;
        if (install === 'granted') {
            read = await replaceOwner();
            await expectDenied(send, start, 403, 'controller_required');
            assert.deepEqual(await read(), permitted);
            assert.equal(await calls(1), '');
            assert.equal(await modifiedAt(), initialWrite);
            console.log('PASS: original phone replaced after grant, before first start');
        }
        // Both the HTTP source and the partial copies are gone before the service starts.
        assert.deepEqual(await readdir(cache(job)), []);
        await ui('gameCaptured');
        let result, restartEvidence;
        if (interrupted) {
            result = await until(permitted, 'unknown');
            assert.equal(result.version, null);
            await screen('2-unknown', result, '결과 미확인');
            await probe('unknown', true);
        } else {
            const active = await until(permitted, 'installing', { read });
            await screen(step + '-install', active, '설치 중', from);
            await probe('installing', true);
            await ui('gameCaptured');
            const checking = await until(active, 'checking', { read });
            assert.equal(checking.version, null);
            await screen(step + '-check', checking, '설치 결과 확인 중', from);
            await probe('checking', true);
            if (keepHost) {
                result = await checkContinuity(start, checking, from, target, read);
            } else if (service) {
                const modified = await modifiedAt();
                const pid = Number(await ui('gameHostPid'));
                assert.ok(pid > 0);
                await ui('gameCaptured');
                result = await until(checking, 'completed');
                const next = Number(await ui('gameHostPid'));
                assert.ok(next > 0 && next !== pid);
                assert.equal(await modifiedAt(), modified);
                restartEvidence = { pid, next, modified };
                console.log('PASS: SCM restarted, recovered by signed lookup', pid, next);
            } else if (step === 2) {
                const modified = await modifiedAt();
                await restartWpf(checking, true);
                await probe('before_lookup', true);
                result = await readAfterRestart();
                assert.deepEqual(result, { ...checking, seq: checking.seq + 2, phase: 'completed', version: target });
                assert.equal(await modifiedAt(), modified);
            } else {
                await ui('gameCaptured');
                result = await until(checking, 'completed');
            }
            assert.equal(result.version, target);
            await screen(step + '-complete', result, '지금 시작');
            await probe('completed', false);
        }
        assert.equal(result.starts, starts);
        assert.equal(await calls(step), starts ? target + '\n' : '');
        assert.equal(await profile(), interrupted ? from : target);
        const id = job.job_id.replaceAll('-', '');
        const ticket = await readFile(ticketFor(job));
        assert.equal(ticket.length, 82);
        assert.equal(ticket[0], 0);
        assert.equal(await readFile(join(serviceRoot, 'state', String(step), 'start'), 'utf8'), id);
        if (service) {
            assert.deepEqual(await send(start), result);
            assert.equal(await calls(step), target + '\n');
            assert.equal(await modifiedAt(), restartEvidence.modified);
            assert.deepEqual(await readFile(ticketFor(job)), ticket);
            assert.deepEqual(await readFile(join(serviceRoot, 'registration')), original);
            restarts.push({ job_id: result.job_id, version: result.version, starts: result.starts,
                before: restartEvidence.pid, after: restartEvidence.next,
                profile_mtime_ns: String(restartEvidence.modified) });
            await writeFile(join(folder, 'restarts.json'), JSON.stringify(restarts, null, 2));
            previous = result;
            continue;
        }
        if (install === 'exclusive') {
            assert.deepEqual(await send(start), result);
            await restartWpf(result, true);
            await probe('before_lookup', true);
            const recovered = await readAfterRestart();
            assert.deepEqual(recovered, { ...result, seq: result.seq + 2 });
            await probe('after_lookup', false);
            await restart(undefined, { enableGameTrial: false });
            await assert.rejects(send(), { status: 404 });
            await probe('disabled', false);
            assert.equal(await calls(step), target + '\n');
            assert.deepEqual(await readFile(registration), original);
            console.log('PASS: remote reserved through result, one start, manual entry restored after completion and disable');
            return;
        }
        if (keepHost) return;
        if (install === 'transfer') {
            assert.deepEqual(await send(start), result);
            await assert.rejects(send(command('cancel', result)), /409.*state_changed/);
            const modified = await modifiedAt();
            await restartWpf(result, true);
            const restored = await readAfterRestart();
            assert.deepEqual(restored, { ...result, seq: result.seq + 2 });
            assert.deepEqual(await send(start), restored);
            assert.deepEqual(await send(resumeRequest), restored);
            await assert.rejects(send({ ...resumeRequest, seq: 1 }), /409.*request_key_conflict/);
            assert.equal((await permission()).signed, false);
            assert.deepEqual(await readFile(ticketFor(job)), ticket);
            assert.equal(await modifiedAt(), modified);
            await screen('1-recovered', restored, '지금 시작');
            assert.equal(await calls(1), target + '\n');
            console.log('PASS: paused EXE, truncated data, only missing ranges resumed, one signed start');
            return;
        }
        const modified = await modifiedAt();
        await ui('gameReload');
        await screen(step + '-reload', result, interrupted ? '결과 미확인' : '지금 시작');
        await restart();
        await waitFor(() => device()?.online && device().launcher, 'reconnected WPF', 25000);
        await waitFor(async () => {
            try { assert.deepEqual(await send(), result); return true; }
            catch (error) { if (error.status !== 409) throw error; await delay(450); }
        }, 'same installation on reconnect');
        assert.deepEqual(await send(start), result);
        if (!interrupted && step === 1) {
            firstCheckpoint = await readFile(current);
        } else {
            await rename(join(root, 'enabled'), join(root, 'disabled'));
            const before = await readFile(current);
            // Exit the actual WPF process without running its shutdown callbacks in the fault cases.
            await restartWpf(result, interrupted);
            await probe('before_lookup', true);
            const restored = await readAfterRestart();
            const saved = install === 'saved';
            const phase = saved ? 'repair_required' : result.phase;
            const label = saved ? '복구 필요' : interrupted ? '결과 미확인' : '지금 시작';
            assert.ok(restored.seq > result.seq);
            assert.deepEqual(restored, { ...result, seq: restored.seq, phase,
                reason: saved ? 'user_registration' : result.reason });
            assert.deepEqual(await send(start), restored);
            await assert.rejects(send({ ...start, scenario: 'failed' }), /409.*request_key_conflict/);
            await assert.rejects(send(command('retry', result)), /409.*state_changed/);
            await assert.rejects(send(command('start')), /409.*state_changed/);
            if (previous) await assert.rejects(send(command('lookup', previous)), /409.*state_changed/);
            assert.deepEqual(await send(), restored);
            await screen('3-restarted', restored, label);
            await probe('restored_' + phase, phase !== 'completed');
            let latest = restored;
            let lookup;
            if (phase === 'unknown') {
                lookup = command('lookup', restored);
                await send(lookup);
                latest = await until(restored, 'unknown', { minSeq: restored.seq + 1 });
                assert.deepEqual(latest, { ...restored, seq: latest.seq });
                assert.deepEqual(await send(lookup), latest);
                await screen('4-lookup', latest, label);
                await probe('lookup_unknown', true);
            }
            if (install === 'pair') {
                await rejectRecord(latest, current, firstCheckpoint, 'previous job');
                await rejectRecord(latest, ticketFor(job), await readFile(ticketFor(previous)), 'previous signed ticket');
            } else if (install === 'recorded') {
                await rejectRecord(latest, current, before, 'older sequence');
            } else if (install === 'exited') {
                await rejectRecord(latest, current, before.subarray(0, 32), 'truncated checkpoint');
                await rejectRecord(latest, ticketFor(job), ticket.subarray(0, 81), 'truncated ticket');
            } else {
                const otherPc = Buffer.from(randomUUID().replaceAll('-', '') + original.toString().slice(32));
                await rejectRecord(latest, registration, otherPc, 'different PC registration');
                await restartWpf(latest);
                await ui('gameOther');
                await assert.rejects(readAfterRestart(), /409.*account_mismatch/);
                assert.equal(JSON.parse(await ui('gameCard')).card.job, undefined);
            }
            await restartWpf(latest);
            const again = await readAfterRestart();
            assert.ok(again.seq > latest.seq);
            assert.deepEqual(again, { ...latest, seq: again.seq });
            assert.deepEqual(await send(lookup ?? start), again);
            await screen('5-recovered', again, label);
        }
        assert.deepEqual(await readFile(ticketFor(job)), ticket);
        assert.deepEqual(await readFile(registration), original);
        assert.equal(await modifiedAt(), modified);
        assert.equal(await profile(), interrupted ? from : target);
        assert.equal(await calls(step), starts ? target + '\n' : '');
        previous = result;
    }
    await assert.rejects(send(command('start')), /409.*state_changed/);
    assert.equal(await calls(1), starts ? '1.1.0\n' : '');
    console.log('PASS: signed trial ' + install + ', stable IDs and sequence, starts per release ' + starts + ', read-only recovery');
}

function gallery(screens, install = false) {
    const items = screens.map(({ name, label }, index) => `
        <a href="${name}.png"><img src="${name}.png" alt="${label}" loading="lazy">
            <span>${String(index + 1).padStart(2, '0')}</span> ${label}</a>`).join('');
    return `<!doctype html><html lang="ko"><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>GameDay · Link 연동 검증</title>
        <style>
        body{max-width:1320px;margin:4vw auto;padding:0 3vw;background:#111214;color:white;font:16px/1.6 "Malgun Gothic",sans-serif}
        h1{margin-bottom:0;letter-spacing:-.04em}p{color:#c0c3c9;margin:6px 0 30px}
        main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,510px),1fr));gap:24px}
        img{width:100%;display:block;margin-bottom:10px;border-radius:12px}
        a{color:inherit;text-decoration:none;font-weight:600}span,p a,a:hover{color:#ffda00}span{margin-right:8px}
        </style><h1>GameDay 업데이트 검증</h1>
        <p>로컬 Link 서버 · C# Agent · 격리 WPF와 WebView2 · ${install ? '로컬 서명 파일 설치 시험' : '모의 설치'}<br>
        화면을 누르면 원본을 볼 수 있습니다. <a href="http.json">요청과 응답 기록 열기</a></p>
        <main>${items}</main></html>`;
}
