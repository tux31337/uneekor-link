import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, waitFor } from '../processes.mjs';
import { apk } from './android-build.mjs';
import { capture, restartApp, shell } from './android-device.mjs';
import { leaveDownloads, openDownloads, tap, wait } from './android-screen.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const local = name => join(scratch, name);

export async function checkInstall({ fixture, ui, artifacts, qrToConnectMs, scanner }) {
    const { operation, release, requests, files, updater } = fixture;
    const start = operation === 'setup' ? /^(GameDay )?Install$/ : /^(GameDay )?Update$/;
    const caption = operation === 'setup' ? /Test package · Install/ : /Test package · Update/;
    const done = /Version 2026\.11\.9 confirmed/;
    const history = [];
    using db = new DatabaseSync(local('link.sqlite3'), { readOnly: true });
    const jobs = () => db.prepare('SELECT snapshot,permit_ms IS NOT NULL approved FROM game_downloads ORDER BY rowid')
        .all().map(row => ({ ...JSON.parse(row.snapshot), approved: !!row.approved }));
    const effects = async () => (await readFile(local('effects.txt'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
    const applied = async () => (await effects()).filter(x => x === 'applying').length;
    const folder = join(artifacts, 'android-' + operation + '-' + scratch.slice(-6));
    await mkdir(folder);
    const binaries = {};
    for (const [key, path] of Object.entries({
        apk, wpf: local('VerifyWpf.dll'), launcher: join(process.env.LINK_WPF_DIR, 'UneekorLauncher.dll'),
        agent: join(artifacts, 'publish/UneekorLinkAgent.exe'),
    })) binaries[key] = hash(await readFile(path));
    const record = async (name, phase, text) => {
        const line = await wait(text);
        assert.match(line.label, caption);
        const job = jobs().at(-1);
        assert.equal(job.phase, phase);
        assert.equal(job.release_id, release);
        const { card, external, mutations, installReads, installActions } = JSON.parse(await ui('gameCapture'));
        assert.equal(external, 0);
        assert.equal(mutations, 0);
        assert.ok(card.visible && !card.error);
        assert.equal(card.job, job.job_id);
        assert.equal(card.phase, phase);
        assert.equal(Number(card.seq), job.seq);
        assert.equal(Number(card.received), job.received);
        assert.equal(Number(card.total), job.total);
        if (updater) {
            assert.ok(card.settingsText.includes(job.version ?? '2026.7.21'));
            if (phase === 'completed') {
                assert.equal(card.version, job.version);
                assert.equal(card.disabled, false);
                assert.ok(!card.settingsText.includes('지금 업데이트'));
            } else if (phase === 'stopped') {
                assert.ok(card.text.includes('지금 업데이트') && card.settingsText.includes('지금 업데이트'));
            }
        } else {
            if (phase === 'paused') assert.ok(card.footer.includes('일시 정지됨'));
            if (job.reason === 'canceled') assert.ok(card.footer.includes(operation === 'setup' ? '신규 설치 취소됨' : '업데이트 취소됨'));
            if (job.reason === 'file_corrupt') assert.ok(card.footer.includes('파일 확인 실패'));
            if (phase === 'completed') {
                assert.equal(card.version, job.version);
                assert.ok(card.footer.includes(job.version));
                assert.ok(card.footer.includes(operation === 'setup' ? '신규 설치 완료' : '업데이트 완료'));
            }
        }
        if (['paused', 'downloading'].includes(phase)) {
            const percent = Math.floor(100 * job.received / job.total);
            assert.ok(job.received > 0 && job.received < job.total && line.label.includes(percent + '%'));
            assert.ok(card.text.includes(percent + '%'));
            if (updater) assert.equal(card.settingsPercent, String(percent));
            else assert.ok(card.footer.includes(operation === 'setup' ? '미설치' : '2026.7.21'));
        }
        await capture(join(folder, name + '-android.png'));
        await copyFile(local('home.png'), join(folder, name + '-wpf.png'));
        history.push({ name, job, label: line.label, card: card.text, settings: card.settingsText,
            footer: card.footer, installReads, installActions });
        console.log('PASS Android and WPF', operation, name, phase, job.received, job.version ?? '');
        return job;
    };
    const returnToPc = async () => {
        await leaveDownloads();
        await delay(2600);
        await tap(/^Agent\b/);
        await openDownloads();
        await wait(caption);
    };

    if (operation === 'setup') await assert.rejects(access(local('GameDay')), { code: 'ENOENT' });
    else await access(local('GameDay/G3_Main.exe'));
    await wait(caption);
    assert.equal(jobs().length, 0);
    await updater?.screen(ui, null, undefined, '지금 업데이트');
    const blockedActions = [];
    if (updater) {
        assert.equal(await ui('updaterInstall'), 'Register');
        assert.equal(await ui('updaterDisable'), 'Disable');
        await tap(start);
        const blocked = await record('00-disabled', 'stopped', /Turn on automatic updates on the PC/);
        assert.equal(blocked.reason, 'update_disabled');
        assert.equal(blocked.received, 0);
        assert.equal(blocked.starts, 0);
        assert.equal(blocked.approved, false);
        assert.equal(requests.length, 0);
        assert.equal(await applied(), 0);
        await updater.verifyRuns();
        blockedActions.push('start');
        assert.equal(await ui('updaterEnable'), 'Restore');
    }
    fixture.pace(true);
    await tap(start);
    const first = await record('01-download', 'downloading', /Downloading 5%/);
    await tap(/^GameDay Pause$/);
    const paused = await record('02-pause', 'paused', /Paused at 5%/);
    assert.equal(paused.job_id, first.job_id);
    await returnToPc();
    const back = await record('03-return', 'paused', /Paused at 5%/);
    assert.deepEqual(back, paused);
    assert.ok(history.at(-1).installReads > history.at(-2).installReads);
    assert.deepEqual(history.at(-1).installActions, [...blockedActions, 'start', 'pause']);
    assert.equal(requests.length, 2);
    await tap(/^GameDay Resume$/);
    const resumed = await record('04-resume', 'downloading', /Downloading 5%/);
    assert.equal(resumed.job_id, first.job_id);
    assert.equal(requests.length, 3);
    await tap(/^GameDay Cancel$/);
    const canceled = await record('05-cancel', 'stopped', /Canceled/);
    assert.equal(canceled.reason, 'canceled');
    assert.equal(canceled.job_id, first.job_id);
    assert.equal(canceled.approved, false);
    assert.equal(await applied(), 0);

    fixture.pace(false);
    fixture.corruptData(true);
    await tap(start);
    const broken = await record('06-corrupt', 'stopped', /The files failed verification/);
    assert.equal(broken.reason, 'file_corrupt');
    assert.equal(broken.approved, false);
    assert.equal(await applied(), 0);
    await updater?.verifyRuns();
    fixture.corruptData(false);
    fixture.pace(true);
    await tap(start);
    const second = await record('07-new', 'downloading', /Downloading 5%/);
    assert.notEqual(second.job_id, broken.job_id);
    if (updater) {
        await updater.screen(ui, second, 'downloading', '다운로드 중', '5');
        for (const phase of ['applying', 'recorded']) await writeFile(local('hold-' + phase), '', { flag: 'wx' });
    }
    await shell('input', 'keyevent', 'KEYCODE_SLEEP');
    await delay(3000);
    assert.match(await shell('dumpsys', 'power'), /mWakefulness=Asleep/);
    await using session = await updater?.open();
    fixture.pace(false);
    if (updater) {
        await waitFor(async () => await applied() === 1, 'updater while phone sleeps', 20000).catch(async error => {
            const { card } = JSON.parse(await ui('gameCard'));
            await writeFile(join(folder, 'interrupted.json'), JSON.stringify({
                jobs: jobs(), card, effects: await effects(), requests,
            }, null, 2), { flag: 'wx' });
            throw error;
        });
        await session.finished(second);
        await updater.screen(ui, second, 'installing', '설치 중', '100');
        await unlink(local('hold-applying'));
    }
    await waitFor(async () => (await effects()).includes('recorded'), 'completion during sleep', 20000);
    if (updater) {
        await updater.screen(ui, second, 'checking', '설치 결과 확인 중', '100');
        await unlink(local('hold-recorded'));
        await updater.screen(ui, second, 'completed');
        assert.match(await shell('dumpsys', 'power'), /mWakefulness=Asleep/);
    }
    await shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await shell('wm', 'dismiss-keyguard');
    await wait(caption);
    const completed = await record('08-wake', 'completed', done);
    assert.equal(completed.job_id, second.job_id);
    assert.equal(completed.version, '2026.11.9');
    assert.equal(completed.starts, 1);
    assert.equal(completed.approved, true);
    await returnToPc();
    assert.deepEqual(await record('09-return', 'completed', done), completed);
    assert.ok(history.at(-1).installReads > history.at(-2).installReads);
    await restartApp();
    await tap(/^Agent\b/, 90000);
    await openDownloads();
    assert.deepEqual(await record('10-restart', 'completed', done), completed);
    assert.ok(history.at(-1).installReads > history.at(-2).installReads);
    assert.deepEqual(history.at(-1).installActions, [...blockedActions, 'start', 'pause', 'resume', 'cancel', 'start', 'start']);
    assert.equal(jobs().length, 3 + blockedActions.length);
    assert.equal(await applied(), 1);
    assert.deepEqual(requests.map(x => x.name), ['/installer', '/data', '/data', '/installer', '/data', '/installer', '/data']);
    assert.equal(files.length, 41);
    for (const file of files) assert.equal(hash(await readFile(join(local('GameDay'), file.path))), file.sha256);
    const delegated = await updater?.verifyRuns(completed);
    await writeFile(join(folder, 'result.json'), JSON.stringify({
        operation, release, binaries, qrToConnectMs, scanner, history, requests, effects: await effects(), files: files.length, delegated,
    }, null, 2), { flag: 'wx' });
    console.log('PASS Android sleep, Agent downloads, app restart, one application and 41 verified files', folder);
}
