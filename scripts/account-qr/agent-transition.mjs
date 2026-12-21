import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scratch, stop, waitFor } from '../processes.mjs';
import { checkDownload } from './agent-download.mjs';
import { checkReservations } from './agent-reservation.mjs';
import { checkReservationRecovery } from './agent-reservation-recovery.mjs';
import { preparePending, startLauncher } from './shared-agent.mjs';

function installations() {
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
    try {
        return db.prepare('SELECT count(*) AS total FROM shared_installations').get().total;
    } finally {
        db.close();
    }
}

async function checkRefusals({ env, folder, step, defer }, restart) {
    const config = join(folder, 'agent.json');
    const settings = await readFile(config, 'utf8');
    const pending = join(folder, 'pc.pending.dpapi');
    const active = join(folder, 'pc.dpapi');
    const key = await readFile(pending);
    await rename(config, config + '.disabled');
    await defer('Disabled');
    await unlink(config + '.disabled');
    await defer('InvalidProfile');
    await writeFile(config, settings);
    for (const [change, reason] of [
        [{ Origin: 'https://127.0.0.1:1' }, 'OtherServer'],
        [{ Agent: join(folder, 'other.exe') }, 'InvalidProfile'],
        [{ Launcher: join(folder, 'other.exe') }, 'InvalidProfile'],
        [{ Ca: null }, 'InvalidProfile'],
        [{ AllowLaunch: true }, 'InvalidProfile'],
    ]) {
        await writeFile(config, JSON.stringify({ ...JSON.parse(settings), ...change }));
        await defer(reason);
    }
    await writeFile(config, '{');
    await defer('InvalidProfile');
    await writeFile(config, settings);
    await copyFile(pending, active);
    await defer('BothKeys');
    await unlink(pending);
    // A valid DPAPI envelope is not sufficient. An unknown Bearer must not fall back to LinkSetup.
    await defer('Unauthorized');
    await unlink(active);
    await defer('MissingKey');
    await preparePending(env, 'https://127.0.0.1:1');
    await defer('InvalidKey');
    await writeFile(pending, 'damaged');
    await defer('InvalidKey');
    await writeFile(pending, key);
    await step('qr', 'QR active');
    await defer('RegistrationBusy');
    await step('cancel', 'QR canceled');
    await restart(() => defer('Unavailable'));
    await defer('DeviceMismatch', randomUUID());
    assert.equal(installations(), 0);
    console.log('PASS: invalid settings, keys, authorization, active QR, outage and unexpected ID leave A untouched');
}

export async function checkTransitions({ withProfile, origin, owner, app, relay, restart, focus }) {
    if (focus !== '--commands') {
        await withProfile(origin, 'pending', async trial => {
            await checkRefusals(trial, restart);
            await trial.step('transition none', 'Pending Committed');
            assert.deepEqual((await owner.devices()).devices, []);
            assert.deepEqual(relay.devices, []);
            assert.equal(installations(), 0);
        });
        console.log('PASS: unregistered A and B ready for QR, unchanged pending key, no command socket');
    }

    let controller;
    async function unlinkPc(device) {
        const preview = await owner.previewUnlink(device, controller);
        await owner.unlinkDevice(device, preview.confirmation_id, controller);
        assert.deepEqual((await owner.devices()).devices, []);
    }
    const downloads = ['InFlightWithdrawal', 'PolicyStorage', 'WithdrawalLock', 'PolicyReadLock',
        'PolicyLock', 'CandidateLock', 'Scheduled', 'PolicyRestart'];
    const reservationChecks = { ReservationRecovery: checkReservationRecovery, Commands: checkReservations };
    const commandStates = Object.keys(reservationChecks);
    const states = focus === '--commands' ? commandStates : focus === '--activity' ? ['Activity', 'Registered'] :
        [...commandStates, 'Activity', ...downloads, 'Registered', 'Approved', 'Unregistered', 'UnlinkedAfterApproval'];
    for (const state of states) {
        const reservationCheck = reservationChecks[state];
        const downloadOnly = downloads.includes(state);
        const unlinked = state === 'Unregistered' || state === 'UnlinkedAfterApproval';
        const lost = state === 'Approved' || state === 'UnlinkedAfterApproval';
        const before = installations();
        const prior = relay.devices.length;
        let device, current;
        const unsubscribe = owner.subscribe(snapshot => { current = snapshot.devices[0]; });
        await withProfile(origin, 'transition-' + state, async trial => {
            const { step, defer, folder } = trial;
            if (reservationCheck) await writeFile(join(folder, 'count-actions'), '');
            const { host, token } = await startLauncher(trial, 'owner', app, controller);
            controller = token;
            if (!reservationCheck) await stop(host.child);
            device = await waitFor(() => current?.online && current.id, 'A registered before transition');
            await step(device, 'A registered');
            if (downloadOnly) {
                const files = ['app/UneekorLinkAgent.exe', 'agent.json', 'pc.dpapi'];
                const snapshot = () => Promise.all(files.map(async name =>
                    createHash('sha256').update(await readFile(join(folder, name))).digest('hex')));
                const original = await snapshot();
                await checkDownload(trial, device, state);
                assert.deepEqual(await snapshot(), original);
                assert.equal(trial.agent.child.exitCode, null);
                assert.ok(!(await readdir(folder)).includes('update'));
                assert.equal(current?.online, true);
                assert.equal(current.id, device);
                assert.deepEqual(relay.devices.slice(prior), [device]);
                assert.equal(installations(), before + 1);
                return;
            }
            await defer('DeviceMismatch', randomUUID());
            assert.equal(current?.online, true);
            if (lost || unlinked) {
                await step('stop', 'A stopped');
                await waitFor(() => current?.online === false, 'A offline');
            }
            // Reproduce the on-disk state after the server committed but A missed its response.
            if (lost) await rename(join(folder, 'pc.dpapi'), join(folder, 'pc.pending.dpapi'));
            const oldReceipt = join(folder, device, randomUUID() + '.pending');
            const interrupted = JSON.stringify({ kind: 'interrupted' });
            if (unlinked) {
                await writeFile(oldReceipt, interrupted);
                await unlinkPc(device);
            }
            await defer('DeviceMismatch', unlinked ? device : 'none');
            const applyDownload = !!reservationCheck || ['Registered', 'Activity'].includes(state);
            const connections = [device];
            async function restarted() {
                await waitFor(() => relay.devices.length === prior + connections.length + 1 && current?.online,
                    'A reconnected after deferral', 25000);
                connections.push(device);
                assert.deepEqual(relay.devices.slice(prior), connections);
                assert.equal(current.id, device);
            }
            const commands = reservationCheck && (download => reservationCheck({
                folder, step, owner, device, token, relay, restarted, restart, host, ...download,
            }));
            const result = applyDownload ? await checkDownload(trial, device, state, { restarted, commands }) :
                await step('transition ' + (unlinked ? 'none' : device),
                    [state + ' Committed', state + ' WaitingForConnection']);
            if (unlinked) {
                assert.equal(result, 'Committed');
                assert.deepEqual((await owner.devices()).devices, []);
                assert.deepEqual(relay.devices.slice(prior), [device]);
                assert.equal(await readFile(oldReceipt, 'utf8'), interrupted);
            } else {
                connections.push(device);
                await waitFor(() => relay.devices.length === prior + connections.length && current?.online,
                    'B online on same registration');
                if (result === 'WaitingForConnection') await step('recover', 'Committed');
                if (reservationCheck) {
                    const probe = await owner.sendCommand(device, 'device.status', randomUUID(), token);
                    await waitFor(() => readFile(join(folder, device, probe.id + '.done')).catch(() => null),
                        'B acknowledged a new command after release');
                    assert.equal(relay.frames.filter(f => f.type === 'start' && f.command_id === probe.id).length, 1);
                    console.log('PASS: B accepted one fresh command after commit');
                }
                if (applyDownload) {
                    const update = join(folder, 'update');
                    const attempt = join(update, 'attempt.json');
                    const committed = await stat(attempt, { bigint: true });
                    await trial.duplicate();
                    await step('recover', 'Committed');
                    assert.deepEqual((await readdir(update)).sort(), ['attempt.json', 'previous.exe']);
                    const after = await stat(attempt, { bigint: true });
                    assert.equal(after.ino, committed.ino);
                    assert.equal(after.mtimeNs, committed.mtimeNs);
                    console.log('PASS: duplicate blocked at apply and after commit, one live B and one unchanged attempt');
                }
                assert.equal(current.id, device);
                assert.deepEqual(relay.devices.slice(prior), connections);
            }
            assert.equal(installations(), before + 1);
        }).finally(unsubscribe);
        if (!unlinked) await unlinkPc(device);
        // Keep the same database and controller. Each independent case starts with fresh rate windows.
        await restart();
        console.log(downloadOnly ? 'PASS: ' + state + ', same live A, settings, key and PC connection' :
            'PASS: ' + state + ' transition, same encrypted key, expected PC and command connections');
    }
    return controller;
}
