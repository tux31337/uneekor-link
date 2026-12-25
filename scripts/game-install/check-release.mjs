import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { submitWithRetry } from '../account-qr/shared-agent.mjs';
import { scratch, waitFor } from '../processes.mjs';

// Reuse saved API observations without enabling the download endpoint or opening a CDN connection.
export async function replayRelease(ui) {
    const { history } = JSON.parse(await readFile(process.env.LINK_TEST_RELEASE_HISTORY, 'utf8'));
    const done = history.at(-1).job;
    assert.equal(done.phase, 'downloaded');
    const samples = history.map(x => x.job).filter(job => job?.job_id === done.job_id);
    await ui('gameHome');
    for (const job of [
        samples.find(x => x.phase === 'paused'),
        samples.find(x => x.phase === 'downloading' && x.received >= x.total / 2),
        samples.find(x => x.phase === 'verifying'), done,
    ]) {
        const { job_id: jobId, seq, phase, received, total } = job;
        await ui('gameProgress ' + JSON.stringify({ jobId, seq, phase, received, total }));
        let result;
        const { card, external, mutations } = await waitFor(async () => {
            result = JSON.parse(await ui('gameCard'));
            return result.card.remote?.linkPhase === phase && result;
        }, 'WebView2 ' + phase, 3000).catch(error => { console.error(result); throw error; });
        assert.equal(external, 0);
        assert.equal(mutations, 0);
        assert.ok(card.visible && !card.error, JSON.stringify(card));
        assert.match(card.text, /지금 업데이트/);
        assert.equal(card.remote.received, String(received));
        assert.equal(card.remote.total, String(total));
        if (phase === 'paused' || phase === 'downloading')
            assert.equal(card.percent, String(Math.floor(100 * received / total)));
        await ui('gameCapture');
        await copyFile(join(scratch, 'home.png'), join(process.env.LINK_TEST_ARTIFACTS, 'release-' + phase + '.png'));
        console.log('PASS: WebView2', phase, received, 'B, manual action preserved');
    }
}

export function releaseClient(origin, id, app, a) {
    const url = origin + '/v1/devices/' + id + '/gameday-update';
    const total = 7681888456;
    const history = [];
    const send = (body, session = app, token = a) => submitWithRetry(async () => {
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(9000),
            headers: {
                Authorization: 'Bearer ' + session.access_token, 'Client-Id': session.client_id,
                ...(token && { 'Link-Controller-Token': token }),
                ...(body && { 'Content-Type': 'application/json' }),
            },
            body: body && JSON.stringify(body),
        });
        const text = await response.text();
        if (!response.ok) throw Object.assign(Error(response.status + ' ' + text), {
            status: response.status, retryAfterSeconds: Number(response.headers.get('retry-after')),
        });
        const result = JSON.parse(text);
        assert.equal(result.device_id, id);
        assert.equal(result.simulated, false);
        assert.equal(result.install_supported, false);
        assert.equal(result.total, total);
        if (result.job) {
            assert.equal(result.job.starts, 0);
            assert.equal(result.job.version, null);
            assert.equal(result.job.release_id, result.release_id);
            assert.equal(result.job.total, total);
        }
        history.push({ at: Date.now(), body, job: result.job });
        return result;
    });
    const start = { action: 'start', request_key: randomUUID(), release_id: 'gameday-release-update-2026.11.9' };
    const control = (action, job) => ({ action, request_key: randomUUID(), job_id: job.job_id,
        ...(action !== 'cancel' && { seq: job.seq }) });
    return { send, history, start, control, total };
}

// Exercise the normal Owner endpoint and the launcher's real HKCU/product check.
// A machine with a valid previous version needs a separate, authorized test.
export async function checkRegistration({ origin, app, other, id, a, b, ui, device }) {
    const { send, history, start, control } = releaseClient(origin, id, app, a);
    await assert.rejects(send(undefined, app, null), /403.*controller_required/);
    await assert.rejects(send(start, other, b), /403.*owner_required/);
    await assert.rejects(send({ ...start, install_type: 'setup' }), { status: 422 });
    await assert.rejects(send({ ...start, action: 'install' }), { status: 422 });
    await assert.rejects(send(start), /409.*account_mismatch/);
    await ui('gameHome');
    await waitFor(() => device()?.launcher?.state === 'normal', 'WPF sample');
    assert.equal((await send()).job, null);
    const accepted = (await send(start)).job;
    const stopped = await waitFor(async () => {
        const { job } = await send();
        assert.equal(job.job_id, accepted.job_id);
        assert.equal(job.received, 0);
        assert.ok(['downloading', 'stopped'].includes(job.phase));
        return job.phase === 'stopped' && job;
    }, 'local installation check');
    const local = await readFile(join(scratch, 'registration-check.txt'), 'utf8');
    assert.equal(local, stopped.reason + '\n');
    assert.ok(['not_installed', 'check_failed', 'release_changed'].includes(stopped.reason));
    const replay = await send(start);
    assert.deepEqual(replay.job, stopped);
    if (stopped.reason === 'not_installed') assert.equal(replay.install_review, 'publisher_missing');
    await assert.rejects(send(control('resume', stopped)), /409.*state_changed/);
    assert.deepEqual((await send()).job, stopped);
    assert.equal(await readFile(join(scratch, 'registration-check.txt'), 'utf8'), local);
    for (const path of ['unexpected-read.txt', join('gameday', stopped.job_id)])
        await assert.rejects(stat(join(scratch, path)), { code: 'ENOENT' });
    const output = join(process.env.LINK_TEST_ARTIFACTS, 'registration-' + stopped.job_id + '.json');
    await writeFile(output, JSON.stringify({ history, local: stopped.reason, install_review: replay.install_review,
        source_requests: 0 }, null, 2));
    console.log('PASS: current user registration', stopped.reason, 'no setup, source access or installation', output);
}

// The QA host reads two existing .bin files with a file-only HttpMessageHandler.
// No URL, progress, job ID or recovery ticket is supplied to the replacement WPF.
export async function checkRecovery({ origin, app, other, id, a, b, ui, device, restartWpf }) {
    const { send, history, start, control, total } = releaseClient(origin, id, app, a);
    const saved = JSON.parse(await readFile(new URL(
        '../../target/025-product/release-0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361.json', import.meta.url), 'utf8'));
    const reads = () => readFile(join(scratch, 'cache-reads.txt'), 'utf8');
    const output = join(process.env.LINK_TEST_ARTIFACTS, 'recovery-' + start.request_key + '.json');
    console.log('Recovery log', output);
    await assert.rejects(send(undefined, app, null), /403.*controller_required/);
    await assert.rejects(send(start, other, b), /403.*owner_required/);
    await assert.rejects(send(start), /409.*account_mismatch/);
    await ui('gameHome');
    await waitFor(() => device()?.launcher?.state === 'normal', 'WPF sample');
    assert.equal((await send()).job, null);
    const first = (await send(start)).job;
    const folder = join(scratch, 'gameday', first.job_id);
    const observe = async (phase, min = 0) => waitFor(async () => {
        await delay(700);
        let job;
        try { ({ job } = await send()); }
        catch (error) {
            if (error.status === 409 && /launcher_unavailable|state_changed/.test(error.message)) return;
            throw error;
        }
        assert.equal(job?.job_id, first.job_id);
        assert.ok(job.phase !== 'stopped' || phase === 'stopped', JSON.stringify(job));
        return job.phase === phase && job.received >= min && job;
    }, phase, 180000);
    const active = await observe('downloading', 69864 + 4194304);
    assert.equal(active.received, 69864 + 4194304);
    await restartWpf(active, true);
    const interrupted = await observe('interrupted');
    assert.deepEqual(interrupted, { ...active, phase: 'interrupted', seq: active.seq + 1 });
    assert.deepEqual((await send(start)).job, interrupted);
    assert.equal(await reads(), 'exe 0\ndata 0\n');
    await assert.rejects(send(control('resume', active)), /409.*state_changed/);
    console.log('PASS: WPF terminated during staging, same job interrupted, stale resume refused');
    const resume = control('resume', interrupted);
    assert.equal((await send(resume)).job.phase, 'downloading');
    const done = await observe('downloaded');
    assert.equal(done.received, total);
    assert.equal(done.reason, 'hash_unverified');
    assert.equal((await send()).install_review, 'publisher_missing');
    const { Binding, ...files } = JSON.parse(await readFile(join(folder, 'download.json'), 'utf8'));
    const { Binding: previousBinding, ...expected } = saved.evidence;
    assert.deepEqual(files, expected);
    assert.notEqual(Binding, previousBinding);
    const ranges = await reads();
    assert.equal(ranges, 'exe 0\ndata 0\ndata 4194304\n');
    console.log('PASS: both hashes match prior receipt, local offset 4194304, zero installs');
    await restartWpf(done, true);
    const verified = await observe('downloaded');
    assert.ok(verified.seq > done.seq);
    assert.deepEqual(verified, { ...done, seq: verified.seq });
    assert.deepEqual((await send(resume)).job, verified);
    assert.deepEqual((await send(start)).job, verified);
    assert.equal(await reads(), ranges);
    console.log('PASS: completed cache rechecked after WPF restart, idempotent keys, no source reads');
    // Damage only the disposable staged copy. Even a previous success is not proof on restart.
    await writeFile(join(folder, 'installer.part'), Buffer.alloc(69864));
    await restartWpf(verified, true);
    const stopped = await observe('stopped');
    assert.equal(stopped.reason, 'file_corrupt');
    assert.deepEqual((await send(start)).job, stopped);
    assert.equal(await reads(), ranges);
    await writeFile(output, JSON.stringify({ history, files, ranges }, null, 2));
    console.log('PASS: changed staged EXE rejected on restart, no source reads or installation');
}

// Only the test account/entitlement and PC profile are disposable. The WPF
// handler, HTTPS download, Range validation and two full-file reads are real.
export async function checkRelease({ origin, app, other, id, a, b, ui, device, restart, WebSocket }) {
    const { send, history, start, control, total } = releaseClient(origin, id, app, a);
    await assert.rejects(send(undefined, app, null), /403.*controller_required/);
    await assert.rejects(send(start, other, b), /403.*owner_required/);
    await assert.rejects(send({ ...start, url: 'forbidden' }), { status: 422 });
    await assert.rejects(send({ ...start, release_id: 'alpha' }), /409.*release_changed/);
    await assert.rejects(send(start), /409.*account_mismatch/);
    await ui('gameHome');
    await waitFor(() => device()?.launcher?.state === 'normal', 'WPF sample');
    assert.equal((await send()).job, null);
    await ui('busy');
    await assert.rejects(send(start), /409.*simulator_busy/);
    await ui('idle');
    const client = new WebSocket('ws://127.0.0.1:' + await ui('interfacePort'));
    const message = async () => (await once(client, 'message', { signal: AbortSignal.timeout(5000) }))[0].toString();
    assert.equal(await message(), 'connected');
    await assert.rejects(send(start), /409.*simulator_busy/);
    client.send('still connected');
    assert.equal(await message(), 'still connected');
    client.close();
    await once(client, 'close');
    await ui('stopInterface');
    await assert.rejects(send(start), /409.*occupancy_unknown/);
    await ui('startInterface');
    await ui('update');
    await assert.rejects(send(start), /409.*update_in_progress/);
    await ui('updated');
    assert.equal((await send()).job, null);
    console.log('PASS: Owner, release, busy game, live client preserved, unknown occupancy, manual activity');
    const untilBytes = async (first, min) => waitFor(async () => {
        await delay(500);
        const { job } = await send();
        assert.equal(job.job_id, first.job_id);
        assert.equal(job.phase, 'downloading', JSON.stringify(job));
        return job.received >= min && job;
    }, 'official payload', 60000);
    const folder = job => join(scratch, 'gameday', job.job_id);
    const first = (await send(start)).job;
    assert.equal((await send(start)).job.job_id, first.job_id);
    assert.equal((await send({ ...start, request_key: randomUUID() })).job.job_id, first.job_id);
    await untilBytes(first, 1024 * 1024);
    const canceled = (await send(control('cancel', first))).job;
    assert.equal(canceled.reason, 'canceled');
    await waitFor(async () => stat(folder(first)).then(() => false, e => e.code === 'ENOENT'), 'canceled cache removed');
    console.log('PASS: cancel and remove ' + canceled.received + ' B');
    const pending = (await send({ ...start, request_key: randomUUID() })).job;
    assert.notEqual(pending.job_id, first.job_id);
    assert.deepEqual((await send(start)).job, canceled);
    const active = await untilBytes(pending, 4 * 1024 * 1024);
    const pause = control('pause', active);
    const paused = (await send(pause)).job;
    assert.equal(paused.phase, 'paused');
    assert.deepEqual((await send(pause)).job, paused);
    const saved = async () => JSON.parse(await readFile(join(folder(paused), 'download.json'), 'utf8'));
    let remaining = paused;
    await waitFor(async () => (await saved().catch(() => null))?.DataBytes === paused.received - 69864, 'flushed prefix');
    await restart();
    await waitFor(() => device()?.online && device().launcher, 'Agent reconnected', 25000);
    await waitFor(async () => {
        try { assert.deepEqual((await send()).job, paused); return true; }
        catch (error) { if (error.status !== 409) throw error; await delay(450); }
    }, 'same pause after server restart');
    remaining = (await send(control('resume', paused))).job;
    assert.equal(remaining.received, paused.received);
    assert.equal(remaining.phase, 'downloading');
    await assert.rejects(send(control('pause', active)), /409.*state_changed/);
    console.log('PASS: durable pause, reconnect, HTTP resume from nsisbin byte ' + (paused.received - 69864));
    let percent = -1;
    await waitFor(async () => {
        await delay(1500);
        const { job } = await send();
        assert.equal(job.job_id, remaining.job_id);
        assert.ok(job.seq >= remaining.seq && job.received >= remaining.received);
        assert.ok(['downloading', 'verifying', 'downloaded'].includes(job.phase), JSON.stringify(job));
        remaining = job;
        const progress = Math.floor(100 * job.received / total);
        if (progress >= percent + 5 || (progress === 100 && percent !== 100)) {
            percent = progress;
            console.log(job.phase, job.received, progress + '%');
        }
        return job.phase === 'downloaded';
    }, 'complete release payload', 1500000);
    assert.equal(remaining.reason, 'hash_unverified');
    const evidence = await saved();
    assert.equal(evidence.InstallerHash, '9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39');
    assert.equal(evidence.DataHash, '04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7');
    assert.equal(evidence.InstallerBytes + evidence.DataBytes, total);
    await writeFile(join(process.env.LINK_TEST_ARTIFACTS, 'release-' + remaining.job_id + '.json'),
        JSON.stringify({ history, evidence }, null, 2));
    console.log('PASS: both observed hashes, downloaded only, zero starts', remaining.job_id);
}
