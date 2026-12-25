import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { releaseClient } from './check-release.mjs';
import { observations } from './review-release.mjs';

// Only metadata and the two small executable hashes. No network, service
// registration, file transfer, installer invocation or 7.68 GB rehash.
async function inventory() {
    const { files: [image, data] } = await observations();
    const update = fileURLToPath(new URL('../../target/qa-025/', import.meta.url));
    const setup = 'C:\\Uneekor\\Download\\GameDay';
    const binary = async (file, length, sha256) => {
        const info = await lstat(file);
        assert.ok(info.isFile() && info.size === length);
        if (sha256) assert.equal(createHash('sha256').update(await readFile(file)).digest('hex').toUpperCase(), sha256);
    };
    await binary(join(update, image.name + '.bin'), image.size, image.sha256);
    await binary(join(update, data.name + '.bin'), data.size);
    await binary(join(setup, 'GameDay_Setup_2026.11.9.0.exe'), 70664,
        '0E63B6E8289077F0A2EF590E295206C3F12AC06D3DCB90947BEED0E7E057A494');
    await binary(join(setup, 'GameDay_Setup_2026.11.9.0.nsisbin'), 7681818749);
    await writeFile(join(scratch, 'archive.json'), JSON.stringify({
        Binding: 'archive', InstallerBytes: image.size, DataBytes: data.size,
        InstallerHash: image.sha256, DataHash: data.sha256,
    }), { flag: 'wx' });
}

export async function productReview(env, artifacts) {
    await inventory();
    const binary = join(artifacts, 'bin/UneekorGameInstaller/debug/UneekorGameInstaller.exe');
    const registered = Boolean(process.env.LINK_TEST_PRODUCT_SESSION);
    const signal = action => Number(execFileSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL('product-signal.ps1', import.meta.url)), action],
        { windowsHide: true, timeout: 25000, encoding: 'utf8' }).trim());
    const records = registered ? join(process.env.ProgramFiles, 'UneekorGameInstaller/Reviews') : join(scratch, 'reviews');
    const startHost = () => {
        if (registered) {
            env.UNEEKOR_LINK_GAMEDAY_REVIEW = '1';
            const pid = signal(env.LINK_TEST_REVIEW_LOOKUP ? 'start' : 'inspect');
            assert.ok(Number.isSafeInteger(pid) && pid > 0);
            return { pid };
        }
        env.LINK_TEST_REVIEW_PIPE = randomUUID();
        const host = launch('GameInstaller', ['--review', env.LINK_TEST_REVIEW_PIPE], {}, binary);
        assert.ok(host.child.pid);
        env.LINK_TEST_REVIEW_PID = String(host.child.pid);
        return host.child;
    };
    const service = startHost();
    if (!registered) env.LINK_TEST_REVIEW_CANCEL = '1';
    const snapshot = async () => {
        const files = (await readdir(records)).sort();
        assert.equal(files.length, 2);
        const entries = [];
        for (const name of files) {
            const bytes = await readFile(join(records, name));
            const { Job, Action, Reason, Files } = JSON.parse(bytes);
            assert.equal(Reason, 'publisher_missing');
            assert.equal(Boolean(Files), Action === 'review');
            entries.push({ Job, Action, Reason, hash: createHash('sha256').update(bytes).digest('hex'),
                modified: (await lstat(join(records, name))).mtimeMs });
        }
        return entries;
    };
    return { async check({ origin, app, other, id, a, b, ui, device, restartWpf }) {
        const { send, start, control } = releaseClient(origin, id, app, a);
        await assert.rejects(send(undefined, app, null), /403.*controller_required/);
        await assert.rejects(send(start, other, b), /403.*owner_required/);
        await assert.rejects(send({ ...start, install_type: 'setup' }), { status: 422 });
        await assert.rejects(send({ ...start, action: 'install' }), { status: 422 });
        await assert.rejects(send(start), /409.*account_mismatch/);
        await ui('gameHome');
        await waitFor(() => device()?.launcher?.state === 'normal', 'WPF sample');
        assert.equal((await send()).job, null);
        using database = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
        let canceled;
        if (!registered) {
            const pending = (await send({ ...start, request_key: randomUUID() })).job;
            await waitFor(() => lstat(join(scratch, 'cancel-check.txt')).catch(() => false), 'held eligibility');
            const cancel = control('cancel', pending);
            const intent = () => database.prepare('SELECT cancel_key FROM game_downloads WHERE device=? AND job=?')
                .get(id, pending.job_id).cancel_key;
            await assert.rejects(send(cancel, other, b), /403.*owner_required/);
            assert.equal(intent(), null);
            canceled = (await send(cancel)).job;
            assert.equal(canceled.reason, 'canceled');
            assert.equal(canceled.received, 0);
            assert.deepEqual((await send(cancel)).job, canceled);
            assert.equal(intent(), cancel.request_key);
            delete env.LINK_TEST_REVIEW_CANCEL;
            console.log('PASS: only Owner cancellation persisted, replay kept the same stopped job');
        }
        const accepted = (await send(start)).job;
        const done = await waitFor(async () => {
            const result = await send();
            assert.equal(result.job.job_id, accepted.job_id);
            assert.equal(result.job.received, 0);
            return result.job.phase === 'stopped' && result;
        }, 'service requirements');
        assert.equal(done.job.reason, 'not_installed');
        assert.equal(done.install_review, 'publisher_missing');
        assert.deepEqual(await send(start), done);
        const before = await snapshot();
        const saved = () => database.prepare('SELECT request_key, snapshot, denial, context_lost FROM game_downloads WHERE device=? AND job=?')
            .get(id, done.job.job_id);
        assert.equal(saved().request_key, start.request_key);
        assert.deepEqual(JSON.parse(saved().snapshot), done.job);
        assert.equal(saved().denial, done.install_review);
        assert.equal(saved().context_lost, 0);
        assert.ok(before.some(x => x.Job === done.job.job_id && x.Action === 'requirements'));
        assert.ok(before.some(x => x.Job === '0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361' && x.Action === 'review'));
        if (registered) assert.equal(signal('stop'), 0);
        else await stop(service);
        const unavailable = await send();
        assert.equal(unavailable.install_review, 'service_unavailable');
        assert.deepEqual(unavailable.job, done.job);
        env.LINK_TEST_REVIEW_LOOKUP = '1';
        const next = startHost();
        assert.notEqual(next.pid, service.pid);
        await restartWpf(done.job, true);
        assert.deepEqual(await send(), done);
        assert.deepEqual(await send(start), done);
        assert.deepEqual(await snapshot(), before);
        assert.equal(saved().context_lost, 1);
        assert.equal(saved().denial, done.install_review);
        // Start a new isolated launcher with an empty profile directory. Leave
        // the original journal intact and exercise the server's replay binding.
        env.LINK_TEST_REVIEW_EMPTY = '1';
        await restartWpf(done.job);
        assert.equal((await send()).job, null);
        await assert.rejects(send(start), /409.*state_changed/);
        assert.equal((await send()).job, null);
        assert.deepEqual(await snapshot(), before);
        assert.deepEqual(JSON.parse(saved().snapshot), done.job);
        assert.equal(await readFile(join(scratch, 'archive-results.txt'), 'utf8'), 'publisher_missing\n'.repeat(2));
        assert.equal(await readFile(join(scratch, 'registration-check.txt'), 'utf8'), 'not_installed\n');
        for (const path of ['unexpected-read.txt', join('gameday', done.job.job_id)])
            await assert.rejects(lstat(join(scratch, path)), { code: 'ENOENT' });
        const file = join(artifacts, 'review-' + done.job.job_id + '.json');
        await writeFile(file, JSON.stringify({ done, canceled, before, service_pids: [service.pid, next.pid],
            offline: unavailable.install_review, same_records_after_restart: true, source_requests: 0,
            setup_checked: 'exe_hash_and_lengths_only', archive_checked: 'recorded_hashes_exe_hash_and_lengths',
            server_record: 'original_request_retained_context_lost', replay_without_journal: 'state_changed',
            registered_service: registered }, null, 2), { flag: 'wx' });
        console.log('PASS: real WPF +', registered ? 'SCM' : 'foreground', 'service, no install, lookup after process loss', file);
    } };
}
