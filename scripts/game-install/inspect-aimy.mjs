// Read-only evidence for AIMY 0.1.22. No network, extraction, execution or approval.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { checkBlock } from './inspect-payload.mjs';

const setupHash = 'EAB459E6E9A218290E7B9BAA49BCB9CFFFA8F835D8915DEED5662CCC949DDD5C';
const mainHash = 'E1AF3BCC39BCEEFD85DD195E17CC08567F51B6AE3DFF593DD6E9BEEE44DA672E';
const sha = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();

async function size(file) {
    const info = await lstat(file);
    assert.ok(info.isFile());
    return info.size;
}

// The Update header has not been reviewed. Never interpret it using Setup offsets.
async function inspectSetup(exe, path, bytes) {
    assert.equal(sha(exe), setupHash);
    assert.ok(exe.includes(Buffer.from('<requestedExecutionLevel level="requireAdministrator"')));
    const header = inflateRawSync(exe.subarray(56832 + 44), { maxOutputLength: 99598 });
    assert.equal(header.length, 99598);
    const text = offset => header.toString('utf16le', header.readUInt32LE(28) + 2 * offset).split('\0', 1)[0]
        .replaceAll('\x03\u8095', '$INSTDIR');
    const blocks = new Map(), targets = new Map(), commands = [], registration = [], removals = [];
    for (let i = 0; i < header.readUInt32LE(24); ++i) {
        const pos = header.readUInt32LE(20) + i * 36;
        const arg = n => header.readInt32LE(pos + 4 * n);
        if (arg(0) === 20) {
            const start = Number(header.readBigUInt64LE(pos + 12)), crc = arg(8) >>> 0;
            if (blocks.has(start)) assert.equal(blocks.get(start), crc);
            blocks.set(start, crc);
            const name = text(arg(2));
            if (name === 'AIMY.exe' || name === 'AIMY-Win64-Shipping.exe') targets.set(name, start);
        } else if (arg(0) === 43) commands.push(text(arg(1)));
        else if (arg(0) === 25) removals.push({ path: text(arg(1)), flags: arg(2) });
        else if (arg(0) === 53 && ['Path', 'Version', 'DisplayVersion'].includes(text(arg(3)))) {
            assert.equal(arg(1), -2147483647); // HKCU
            registration.push({ key: text(arg(2)), name: text(arg(3)), value: text(arg(4)) });
        }
    }
    assert.equal(targets.size, 2);
    const starts = [...blocks.keys()].sort((a, b) => a - b);
    const files = [];
    const input = await open(path, 'r');
    try {
        for (const [name, start] of targets) {
            const end = starts[starts.indexOf(start) + 1];
            assert.ok(end > start && end - start <= 256 * 1024 * 1024);
            if (end > bytes) {
                files.push({ name, start, complete: false });
                continue;
            }
            const block = Buffer.alloc(end - start);
            assert.equal((await input.read(block, 0, block.length, start)).bytesRead, block.length);
            checkBlock(block, block.length);
            assert.equal(crc32(block), blocks.get(start));
            const image = inflateRawSync(block.subarray(8), { maxOutputLength: 512 * 1024 * 1024 });
            const hash = sha(image);
            if (name === 'AIMY.exe') assert.equal(hash, mainHash);
            files.push({ name, start, complete: true, size: image.length, sha256: hash });
        }
    } finally {
        await input.close();
    }
    return { executionLevel: 'requireAdministrator', commands, removals, registration, files };
}

export async function inspect(action, root) {
    assert.ok(['setup', 'update', 'partial-setup', 'update-image'].includes(action) && root,
        'Expected setup|update|partial-setup|update-image <directory>');
    const partial = action === 'partial-setup', update = action === 'update' || action === 'update-image';
    const base = update ? 'AIMY_Update_0.1.22.1' : 'AIMY_Setup_0.1.22.1';
    const image = join(root, partial ? 'installer.part' : base + '.exe');
    const data = join(root, partial ? 'data.part' : base + '.nsisbin');
    assert.equal(await size(image), update ? 85024 : 85840);
    const exe = await readFile(image);
    if (action === 'update-image') return { action, imageSha256: sha(exe), dataSha256: null, approved: false };
    const bytes = await size(data), expected = update ? 3529659656 : 3529659807;
    assert.ok(partial ? bytes > 0 && bytes < expected : bytes === expected, 'Incorrect data length');
    const result = { action, imageSha256: sha(exe), dataBytes: bytes, expected, dataSha256: null, approved: false };
    if (!update) result.setup = await inspectSetup(exe, data, bytes);
    if (!partial) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(data)) hash.update(chunk);
        result.dataSha256 = hash.digest('hex').toUpperCase();
    }
    return result;
}

if (import.meta.main) {
    assert.equal(process.argv.length, 4);
    console.log(JSON.stringify(await inspect(...process.argv.slice(2)), null, 2));
}
