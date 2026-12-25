import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, scratch } from '../processes.mjs';

// Exercise the helper directly, with no listener, no registration and no real package.
const source = fileURLToPath(new URL('../../target/025-remote-updater/updater/', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();

async function check(session, sid) {
    assert.ok(Number.isInteger(session) && session > 0);
    assert.match(sid, /^S-1-[0-9-]+$/);
    const hashes = JSON.parse(await readFile(join(source, 'hashes.json'), 'utf8'));
    const cwd = join(scratch, 'updater');
    const exe = join(cwd, 'UneekorGameUpdater.exe');
    await mkdir(cwd);
    await copyFile(join(source, 'UneekorGameUpdater.exe'), exe);
    assert.equal(sha(await readFile(exe)), hashes.helper);
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const env = { ...process.env, LINK_TEST_DRY_RUN: '1', LINK_TEST_REMOTE_UPDATER: '1',
        LINK_TEST_INSTALL_PUBLIC: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    const job = randomBytes(16);
    const data = Buffer.alloc(262144, 1);
    const fields = { release: 'fixture-gameday-update-2026.11.9', sha256: sha(data), probe_sha256: hashes.probe };
    function frame({ id = job, user = sid, current = session, change = {}, body = data, invalid = false } = {}) {
        const context = Buffer.alloc(5);
        context.writeInt32LE(current);
        assert.ok(user.length < 128);
        context[4] = user.length;
        const payload = Buffer.from(JSON.stringify({ ...fields, ...change }).padEnd(16384 - 64));
        const signature = sign('sha256', payload, { key: privateKey, dsaEncoding: 'ieee-p1363' });
        if (invalid) signature[0] ^= 1;
        return Buffer.concat([id, context, Buffer.from(user), signature, payload, body]);
    }
    let count = 0;
    const run = async (input, args = []) => {
        const child = spawn(exe, args, { cwd, env, windowsHide: true, timeout: 8000 });
        const closed = once(child, 'close');
        const failure = [];
        child.stderr.on('data', chunk => failure.push(chunk));
        child.stdout.resume();
        // Header rejection is allowed to close stdin before the rest of the frame is written.
        child.stdin.on('error', error => assert.ok(['EPIPE', 'EOF', 'ECONNRESET'].includes(error.code)));
        child.stdin.end(input);
        const [code] = await closed;
        assert.equal(code, args.length ? 2 : 1);
        count++;
        return Buffer.concat(failure).toString().trim();
    };
    const valid = frame();
    await run(Buffer.alloc(0), ['--install']);
    for (const input of [
        frame({ id: Buffer.alloc(16) }), frame({ user: sid + '-1' }), frame({ current: session + 1 }),
        frame({ invalid: true }), frame({ change: { release: 'fixture-gameday-setup-2026.11.9' } }),
        frame({ change: { release: 'fixture-gameday-update-2026.7.21' } }),
        frame({ change: { release: 'gameday-release-update-2026.11.9' } }),
        frame({ change: { probe_sha256: '0'.repeat(64) } }), frame({ body: Buffer.alloc(data.length) }),
        valid.subarray(0, -1), Buffer.concat([valid, Buffer.from([0])]),
    ]) {
        assert.equal(await run(input), 'InvalidDataException');
    }
    assert.deepEqual(await readdir(cwd), ['UneekorGameUpdater.exe']);
    // A valid request with no registered channel must stop after the claim,
    // and a replay must never re-enter the channel or extract the control.
    assert.equal(await run(valid), 'FileNotFoundException');
    assert.equal(await run(valid), 'IOException');
    const jobs = (await readdir(cwd, { withFileTypes: true })).filter(file => file.isDirectory());
    assert.equal(jobs.length, 1);
    assert.deepEqual(await readdir(join(cwd, jobs[0].name)), ['started']);
    assert.deepEqual(await readFile(join(cwd, jobs[0].name, 'started')), job);
    console.log('PASS', count, 'updater rejection checks with zero probe launches');
}

try {
    await check(Number(process.argv[2]), process.argv[3]);
} finally {
    await cleanup();
}
