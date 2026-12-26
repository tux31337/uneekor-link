import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, waitFor } from '../processes.mjs';

const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex').toUpperCase();
export const androidUpdater = process.argv[4] === '--remote-updater-android';
export const remoteUpdater = androidUpdater || ['--remote-updater', '--remote-updater-task'].includes(process.argv[4]);

export async function stageUpdater(env, artifacts) {
    const source = join(artifacts, 'updater');
    const hashes = JSON.parse(await readFile(join(source, 'hashes.json'), 'utf8'));
    const temporary = process.argv[4] === '--remote-updater-task';
    assert.match(relative(join(artifacts, '..', '025-approval'), hashes.verifier),
        /^[a-f0-9]{32}\\VerifyGameDaySetup\.exe$/);
    assert.equal(await digest(hashes.verifier), hashes.verifier_sha256);
    assert.equal(await digest(join(env.LINK_WPF_DIR, 'UneekorLauncher.dll')), hashes.wpf);
    const directory = join(scratch, 'updater');
    const name = 'UneekorGameUpdater.exe';
    await mkdir(directory);
    await copyFile(join(source, name), join(directory, name));
    assert.equal(await digest(join(directory, name)), hashes.helper);
    env.LINK_TEST_REMOTE_UPDATER = '1';
    env.LINK_TEST_UPDATER_SHA256 = hashes.helper;
    env.LINK_TEST_DRY_RUN = temporary ? '0' : '1';
    env.LINK_TEST_ADMIN_PROBE = hashes.admin_probe;
    const actionHash = temporary ? hashes.admin_probe : hashes.probe;

    const folder = join(artifacts, 'screens', randomUUID());
    await mkdir(folder, { recursive: true });
    const frames = [];
    const blocked = [];
    console.log('Original launcher UI captures', folder);
    async function checkRegistration(ui, restart, expectBlocked) {
        const file = join(directory, 'registration.json');
        const check = async state => {
            const job = await expectBlocked(state.startsWith('disabled') ? 'update_disabled' : 'prerequisites_required');
            blocked.push({ state, job: job.job_id, reason: job.reason });
            return job;
        };
        await check('absent');
        assert.equal(await ui('updaterInstall'), 'Register');
        assert.equal(await ui('updaterInstall'), 'Keep');
        assert.equal(await ui('updaterDisable'), 'Disable');
        assert.equal(await ui('updaterUpdate'), 'Keep');
        const disabled = await check('disabled');
        await restart(disabled);
        await check('disabled-after-restart');
        assert.equal(await ui('updaterEnable'), 'Restore');

        const valid = JSON.parse(await readFile(file, 'utf8'));
        const foreign = JSON.stringify({ ...valid, Owner: 'other-test-user' });
        await writeFile(file, foreign);
        await check('foreign');
        assert.equal(await ui('updaterRemove'), 'Block');
        assert.equal(await readFile(file, 'utf8'), foreign);
        await writeFile(file, JSON.stringify({ ...valid, Helper: '0'.repeat(64) }));
        await check('damaged');
        assert.equal(await ui('updaterRepair'), 'Restore');
        assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), valid);
        assert.equal(await ui('updaterRemove'), 'Remove');
        await check('removed');
        assert.equal(await ui('updaterRepair'), 'Register');
        assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), valid);
        await verifyRuns();
        console.log('PASS PC registration and recovery, 6 blocked requests without any transfer');
    }
    async function open() {
        assert.equal(await digest(hashes.verifier), hashes.verifier_sha256);
        console.log(temporary ? 'Requesting UAC for VerifyGameDaySetup.exe' : 'Starting non-elevated job listener');
        const child = spawn(hashes.verifier, ['--temporary'], {
            windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, LINK_TEST_UPDATER_SHA256: hashes.helper, LINK_TEST_DRY_RUN: env.LINK_TEST_DRY_RUN,
                LINK_TEST_ANDROID_UPDATE: androidUpdater ? '1' : '0' },
        });
        let output = '';
        for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
        const closed = once(child, 'close').then(async ([code]) => {
            await writeFile(join(folder, 'registration.txt'), output);
            return code;
        });
        try {
            const id = await waitFor(() => {
                if (child.exitCode !== null) throw new Error('Registration not available: ' + output);
                return /Listening UneekorLink025Approval-([a-f0-9]{32})/.exec(output)?.[1];
            }, 'approved mock task', 150000);
            assert.ok(output.includes('Fixture SHA-256 ' + hashes.admin_probe));
            await writeFile(join(directory, 'session'), id, { flag: 'wx' });
        } catch (error) {
            await closed;
            throw error;
        }
        return {
            async finished(...jobs) {
                assert.equal(await closed, 0, output);
                const pairs = [...output.matchAll(/Job ([a-f0-9-]{36}) instance ([a-f0-9-]{36})/g)];
                assert.deepEqual(pairs.map(match => match[1]), jobs.map(job => job.job_id));
                if (temporary) {
                    assert.equal(new Set(pairs.map(match => match[2])).size, 2);
                    assert.equal((output.match(/silent NSIS, elevated, same session and HKCU profile/g) ?? []).length, 2);
                    assert.ok(output.includes('PASS temporary task and protected directory absent'), output);
                } else {
                    assert.ok(output.includes('PASS dry run, no task or elevation'), output);
                    if (output.includes('isolated task requests')) {
                        assert.ok(output.includes('PASS ' + jobs.length + ' isolated task requests, no Windows registration'));
                        assert.equal(new Set(pairs.map(match => match[2])).size, jobs.length);
                        assert.ok(pairs.every(match => match[2] !== '00000000-0000-0000-0000-000000000000'));
                    }
                }
                console.log('PASS correlated Owner jobs and mock runs', jobs.length, 'temporary task =', temporary);
            },
            // The ordinary verifier owns the cleanup signal. Let its bounded
            // wait complete even on a failed assertion instead of killing it.
            async [Symbol.asyncDispose]() { await closed; },
        };
    }
    async function screen(ui, job, phase, label, percent) {
        if (phase === 'checking' && !process.argv.includes('--web-snapshot')) label = '설치 버전 확인 중';
        let current;
        await waitFor(async () => {
            const { card, external, mutations } = JSON.parse(await ui('gameCard'));
            current = card;
            assert.equal(external, 0);
            assert.equal(mutations, 0);
            assert.equal(card.error, undefined);
            if (!card.visible || card.cards !== 3 || card.job !== job?.job_id || card.phase !== phase ||
                !card.settingsText || card.percent !== percent || card.settingsPercent !== percent) return false;
            if (phase === 'completed') return !card.disabled && card.settingsText.includes('2026.11.9') &&
                !card.text.includes('지금 업데이트') && !card.settingsText.includes('지금 업데이트');
            return card.disabled && card.text.includes(label) && card.settingsText.includes(label);
        }, 'native home and settings ' + phase, 9000).catch(error => {
            console.error('Last native state', current);
            throw error;
        });
        await delay(260);
        for (const [panel, action] of [['home', 'gameCapture'], ['settings', 'gameCaptureSettings']]) {
            const { card } = JSON.parse(await ui(action));
            assert.equal(card.phase, phase);
            assert.equal(card.job, job?.job_id);
            const file = panel + '-' + (phase ?? 'initial') + '.png';
            await copyFile(join(scratch, 'home.png'), join(folder, file));
            frames.push({ file, sha256: await digest(join(folder, file)), card });
        }
        console.log('PASS original home and settings', phase ?? 'initial', percent ?? '');
    }

    async function verifyRuns(...jobs) {
        const started = (await readdir(directory, { withFileTypes: true })).filter(file => file.isDirectory());
        const expected = jobs.map(job => job.job_id);
        assert.deepEqual(started.map(file => file.name).sort(), [...expected].sort());
        for (const id of expected) {
            assert.equal((await readFile(join(directory, id, 'started'))).length, 16);
            if (temporary) assert.deepEqual(await readdir(join(directory, id)), ['started']);
            else assert.equal(await digest(join(directory, id, 'Control.exe')), hashes.probe);
        }
        const completed = await readFile(join(scratch, 'updater-completed.txt'), 'utf8')
            .catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
        assert.deepEqual(completed.split('\n').filter(Boolean), expected);
        await writeFile(join(folder, 'observations.json'), JSON.stringify({ hashes, temporary, started: expected, blocked, frames }, null, 2));
        return { hashes, temporary, jobs: expected, folder };
    }
    return { actionHash, screen, verifyRuns, open, checkRegistration };
}
