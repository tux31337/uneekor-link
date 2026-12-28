import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rmdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { inspect } from './inspect-aimy.mjs';

test('Update EXE measurement cannot authorize installation or stand in for a complete pair', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'link-aimy-'));
    const file = join(dir, 'AIMY_Update_0.1.22.1.exe');
    const data = join(dir, 'AIMY_Update_0.1.22.1.nsisbin');
    t.after(async () => {
        await rm(file, { force: true });
        await rm(data, { force: true });
        await rmdir(dir);
    });
    const bytes = Buffer.alloc(85024, 1);
    await writeFile(file, bytes);
    assert.deepEqual(await inspect('update-image', dir), {
        action: 'update-image', imageSha256: createHash('sha256').update(bytes).digest('hex').toUpperCase(),
        dataSha256: null, approved: false,
    });
    await writeFile(data, Buffer.alloc(16));
    await assert.rejects(inspect('update', dir), /Incorrect data length/);
    assert.deepEqual(await readFile(file), bytes);
});

test('partial Setup rejects a different image of the right length before decoding', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'link-aimy-'));
    t.after(async () => {
        await rm(join(dir, 'installer.part'), { force: true });
        await rm(join(dir, 'data.part'), { force: true });
        await rmdir(dir);
    });
    await writeFile(join(dir, 'installer.part'), Buffer.alloc(85840));
    await writeFile(join(dir, 'data.part'), Buffer.alloc(20));
    await assert.rejects(inspect('partial-setup', dir), { code: 'ERR_ASSERTION' });
});
