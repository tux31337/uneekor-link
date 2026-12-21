import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launch, waitFor } from '../processes.mjs';
import { Launcher } from './shared-agent.mjs';

// Each invocation starts without an Agent PID. Only the cold-start fixture stays to clean up its child.
export async function checkLogin({ folder, env, origin, config }, relay, device, restart) {
    const prior = relay.devices.length;
    const login = expected => launch('login-host', ['--login'], {
        ...env, LINK_TEST_ORIGIN: origin, ...(expected && { LINK_TEST_REGISTERED_PC: expected }),
    }, Launcher, 'pipe');
    async function finish({ child, output }) {
        child.stdin.end();
        await waitFor(() => child.exitCode !== null || output.error, 'login host exit');
        if (output.error) throw output.error;
        assert.equal(child.exitCode, 0, output.text);
        return output.text.trim();
    }
    const key = device ? 'pc.dpapi' : 'pc.pending.dpapi';
    const snapshot = async () => {
        const files = [config, join(folder, key)];
        if (device) {
            files.push(join(folder, 'update', 'attempt.json'), join(folder, 'actions'));
            for (const name of (await readdir(join(folder, device))).sort())
                if (name !== 'session.lock') files.push(join(folder, device, name));
        }
        return Promise.all(files.map(async file => [file, createHash('sha256').update(await readFile(file)).digest('hex')]));
    };
    const before = await snapshot();
    if (!device) {
        for (const lock of ['updater.lock', 'setup.lock', 'agent.lock']) {
            const held = await open(join(folder, lock), 'a');
            try { assert.equal(await finish(login()), lock === 'updater.lock' ? 'Updater busy' : 'Deferred', lock); }
            finally { await held.close(); }
        }
        await rename(config, config + '.disabled');
        assert.equal(await finish(login()), 'Deferred');
        await rename(config + '.disabled', config);
        await rename(join(folder, key), join(folder, 'saved-key'));
        assert.equal(await finish(login()), 'Deferred');
        await rename(join(folder, 'saved-key'), join(folder, key));
        const update = join(folder, 'update');
        await mkdir(update);
        await writeFile(join(update, 'attempt.json'), '{');
        assert.equal(await finish(login()), 'Deferred');
        await unlink(join(update, 'attempt.json'));
        await rmdir(update);
        console.log('PASS: busy updater or setup, locked Agent without a pipe, disabled profile, missing key and damaged attempt');
    }

    let fixture, pid;
    async function start(status) {
        fixture = login(device);
        const { child, output } = fixture;
        const line = await waitFor(() => {
            if (output.error) throw output.error;
            if (child.exitCode !== null) throw new Error('Login host stopped: ' + output.text);
            return output.text.includes('\n') && output.text.trim();
        }, 'login startup');
        assert.match(line, /^Started [1-9]\d* (Ready|Waiting)$/);
        assert.equal(line.split(' ')[2], status);
        pid = line.split(' ')[1];
    }
    try {
        if (device) {
            // B was committed before logout. Losing the server must not start a second Agent or roll it back.
            await restart(async () => {
                await start('Waiting');
                assert.equal(await finish(login(device)), 'Deferred');
            });
            await waitFor(() => relay.devices.length > prior, 'login reconnected');
            assert.equal(await finish(login(randomUUID())), 'Deferred');
        } else {
            await start('Ready');
        }
        for (let i = 0; i < 2; i++) {
            assert.equal(await finish(login(device)), 'Kept ' + pid);
            assert.equal(fixture.child.exitCode, null);
        }
        assert.deepEqual(relay.devices.slice(prior), device ? [device] : []);
        assert.deepEqual((await readdir(folder)).filter(f => f.endsWith('.dpapi')), [key]);
        assert.deepEqual(await snapshot(), before);
    } finally {
        if (fixture) await finish(fixture);
    }
    console.log('PASS: ' + (device ? 'registered B after offline login' : 'pending A at login') +
        ', one start, two independent probes kept the same PID, profile and command history');
}
