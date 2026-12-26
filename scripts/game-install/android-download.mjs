import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scratch, waitFor } from '../processes.mjs';
import { capture } from './android-device.mjs';
import { leaveDownloads, openDownloads, tap, wait } from './android-screen.mjs';

export async function checkDownload({ ui, artifacts, qrToConnectMs, scanner, transferControls = false }) {
    const folder = join(artifacts, 'download-' + scratch.slice(-6));
    await mkdir(folder);
    using db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
    const latest = db.prepare('SELECT snapshot,permit_ms FROM game_downloads ORDER BY rowid DESC LIMIT 1');
    const history = [];
    async function record(name, phase, pattern) {
        const { label } = await wait(pattern, phase === 'downloaded' ? 300000 : 90000).catch(async error => {
            await capture(join(folder, name + '-error.png'));
            console.error('Last PC state', latest.get()?.snapshot, JSON.parse(await ui('gameCard')).card.text);
            throw error;
        });
        const row = latest.get();
        const job = JSON.parse(row.snapshot);
        assert.equal(row.permit_ms, null);
        assert.equal(job.phase, phase);
        assert.equal(job.total, 7681888456);
        assert.equal(job.starts, 0);
        assert.equal(job.version, null);
        await waitFor(async () => {
            const { card } = JSON.parse(await ui('gameCard'));
            return card.linkPhase === phase && card.job === job.job_id;
        }, phase);
        const { card, external, mutations } = JSON.parse(await ui('gameCapture'));
        assert.equal(external, 0);
        assert.equal(mutations, 0);
        assert.equal(card.linkPhase, phase);
        assert.equal(card.job, job.job_id);
        const percent = Math.floor(100 * job.received / job.total);
        assert.equal(card.error, undefined);
        assert.ok(card.view);
        assert.equal(card.footer, undefined);
        assert.equal(Number(card.total), job.total);
        if (phase === 'paused' || phase === 'downloading') {
            assert.equal(card.percent, String(Math.floor(100 * Number(card.received) / job.total)));
            assert.equal(card.settingsPercent, card.percent);
            if (phase === 'paused') {
                assert.match(card.text, /일시정지됨/);
                assert.match(card.settingsText, /일시정지됨/);
                assert.ok(label.includes('Paused at ' + percent + '%'));
                const unit = job.received >= 1024 ** 3 ? 'GiB' : 'MiB';
                const amount = (job.received / 1024 ** (unit === 'GiB' ? 3 : 2)).toFixed(2) + ' ' + unit;
                // The amounts are a separate accessibility node beneath the status text.
                await wait(new RegExp(amount.replace('.', '\\.')));
                for (const text of [card.text, card.settingsText]) assert.ok(text.includes(amount));
            }
        } else {
            assert.equal(card.percent, undefined);
            assert.equal(card.settingsPercent, undefined);
            if (phase === 'downloaded') {
                assert.match(card.text, /다운로드 완료/);
                assert.match(card.settingsText, /다운로드 완료/);
            }
        }
        if (phase === 'paused' || phase === 'downloaded') {
            assert.equal(Number(card.received), job.received);
            assert.ok(job.received > 0);
        }
        await capture(join(folder, name + '-android.png'));
        await copyFile(join(scratch, 'home.png'), join(folder, name + '-wpf.png'));
        history.push({ name, label, job, card });
        await writeFile(join(folder, 'result.json'), JSON.stringify({ qrToConnectMs, scanner, history }, null, 2));
        console.log('PASS Android + WPF', name, job.received, 'bytes');
        return job;
    }
    const start = /^(GameDay )?Download$/;
    await tap(start);
    const first = await record('01-start', 'downloading', /Downloading [1-9]\d*%/);
    if (transferControls) {
        await ui('transferPause');
        const held = await record('01a-home-pause', 'paused', /Paused at \d+%/);
        assert.equal(held.job_id, first.job_id);
        const view = history.at(-1).card.view;
        await leaveDownloads();
        await ui('gameReload');
        await tap(/^Agent\b/);
        await openDownloads();
        const restored = await record('01b-reopen', 'paused', /Paused at \d+%/);
        assert.notEqual(history.at(-1).card.view, view);
        assert.deepEqual(restored, held);
        await tap(/^GameDay Resume$/);
        const continued = await record('01c-phone-resume', 'downloading', /Downloading \d+%/);
        assert.equal(continued.job_id, first.job_id);
        assert.ok(continued.received >= held.received);
    }
    await tap(/^GameDay Pause$/);
    const paused = await record('02-pause', 'paused', /Paused at \d+%/);
    assert.equal(paused.job_id, first.job_id);
    if (transferControls) await ui('transferResume');
    else await tap(/^GameDay Resume$/);
    const resumed = await record('03-resume', 'downloading', /Downloading \d+%/);
    assert.equal(resumed.job_id, first.job_id);
    assert.ok(resumed.received >= paused.received);
    if (transferControls) await ui('transferCancel');
    else await tap(/^GameDay Cancel$/);
    const canceled = await record('04-cancel', 'stopped', /Canceled/);
    assert.equal(canceled.job_id, first.job_id);
    assert.equal(canceled.reason, 'canceled');
    if (transferControls) {
        await tap(start);
        const second = await record('04a-new', 'downloading', /Downloading \d+%/);
        assert.notEqual(second.job_id, first.job_id);
        await tap(/^GameDay Cancel$/);
        const stopped = await record('04b-phone-cancel', 'stopped', /Canceled/);
        assert.equal(stopped.job_id, second.job_id);
        assert.equal(stopped.reason, 'canceled');
    }
    await writeFile(join(scratch, 'full-speed'), '');
    await tap(start);
    const done = await record('05-downloaded', 'downloaded', /Downloaded .* Not installed/);
    assert.notEqual(done.job_id, first.job_id);
    assert.equal(done.received, done.total);
    assert.equal(done.reason, 'hash_unverified');
    const receipt = JSON.parse(await readFile(join(scratch, 'gameday', done.job_id, 'download.json'), 'utf8'));
    const { evidence } = JSON.parse(await readFile(new URL(
        '../../target/025-product/release-0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361.json', import.meta.url), 'utf8'));
    const { Binding, ...files } = receipt;
    const { Binding: prior, ...original } = evidence;
    assert.notEqual(Binding, prior);
    assert.deepEqual(files, original);
    const ranges = await readFile(join(scratch, 'cache-reads.txt'), 'utf8');
    assert.match(ranges, /data [1-9]\d*\n/);
    await writeFile(join(folder, 'receipt.json'), JSON.stringify({ files, ranges }, null, 2));
    console.log('PASS resumed data range, both original digests, no install permission');
}
