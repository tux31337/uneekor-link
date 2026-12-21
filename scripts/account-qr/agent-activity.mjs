import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// This file is the mock observation source for one temporary profile, never a product signal.
const source = folder => join(folder, 'activity.json');
export function observe(folder, changes = {}) {
    return writeFile(source(folder), JSON.stringify({
        ObservedAt: Date.now(), Session: 'Active', Launcher: 'Stopped', Game: 'Stopped',
        LiveRange: 'Disconnected', Bay: 'Free', Registration: 'Idle', Command: 'Idle', ...changes,
    }));
}

export async function checkActivity({ folder, step, paths, verified, duringPolicy, withdrawals, stage, restarted }) {
    const snapshot = () => Promise.all([join(folder, 'app', 'UneekorLinkAgent.exe'), join(folder, 'agent.json'),
        join(folder, 'pc.dpapi'), verified]
        .map(async file => createHash('sha256').update(await readFile(file)).digest('hex')));
    const original = await snapshot();
    async function blocked(reason) {
        const before = paths.length;
        await step('apply-download', reason + ' Deferred');
        assert.equal(paths.length, before, 'No final policy request while busy');
        assert.ok(!(await readdir(folder)).includes('update'));
    }

    for (const [field, values] of [
        ['Launcher', ['Running', 'Minimized', 'Tray']],
        ['Game', ['Preparing', 'Running', 'Saving']],
        ['LiveRange', ['Connected']],
        ['Bay', ['Occupied', 'Unknown']],
        ['Session', ['Locked', 'Switched']],
        ['Registration', ['Approving']],
        ['Command', ['Running', 'AwaitingResult']],
    ]) {
        for (const value of values) {
            await observe(folder, { [field]: value });
            await blocked(field);
        }
    }
    await observe(folder, { Launcher: 'Tray', LiveRange: 'Connected' });
    await blocked('Launcher');
    await observe(folder, { LiveRange: 'Connected' });
    await blocked('LiveRange');
    await observe(folder, { Bay: undefined });
    await blocked('Bay');
    for (const delta of [-61000, 60000]) {
        await observe(folder, { ObservedAt: Date.now() + delta });
        await blocked('Unknown');
    }
    await writeFile(source(folder), '{');
    await blocked('Unknown');
    await unlink(source(folder));
    await blocked('Unknown');
    assert.deepEqual(await snapshot(), original);
    console.log('PASS: launcher, game, Live Range, bay, session, registration, commands and invalid samples kept A');

    await observe(folder);
    await duringPolicy('Game Deferred', () => observe(folder, { Game: 'Running' }));
    assert.deepEqual(await snapshot(), original);
    console.log('PASS: game started during the last policy request, no replacement');

    for (const [reason, withdraw] of withdrawals) {
        await blocked('Game');
        withdraw();
        await observe(folder);
        await duringPolicy(reason);
        await step('apply-download', 'NotVerified');
        await stage();
        await observe(folder, { Game: 'Running' });
    }
    await blocked('Game');
    for (const [when, point] of [['before', 'Prepared'], ['after', 'Stopped']]) {
        await observe(folder);
        const start = paths.length;
        await step('pause-' + when + '-stop', 'Update ' + point);
        await observe(folder, { Game: 'Running' });
        await step('continue', 'Game Deferred');
        assert.deepEqual(paths.slice(start), ['/policy']);
        if (when === 'after') await restarted();
        await blocked('Game');
        console.log('PASS: game started ' + when + ' A shutdown, A online with no pending attempt');
    }
    assert.deepEqual(await snapshot(), original);
    await observe(folder);
    return duringPolicy(['Registered Committed', 'Registered WaitingForConnection']);
}
