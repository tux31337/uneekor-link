// Read only the matching local 2.4.3 split NSIS pair. Never launch or fetch an installer.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';

const root = process.argv[2] ?? join(process.env.LOCALAPPDATA, 'Uneekor', 'Link', 'GameDay');
const sha = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const setup = process.argv[3] === '--setup' ? process.argv[4] : undefined;
assert.ok(process.argv.length <= 3 || (setup && process.argv.length === 5), 'Expected [cache-root [--setup fixture-dir]]');
const updateImage = '30FFA8E9B0995E6FD36FC47B408B0691AA9D007C825A631B48DA832FB150FC6A';
const imageHash = setup ? 'F0DAED2E6FEB4F5AFE5CC82F60401A00FB316CC0F8A5B28F5D7077C8A181764D' : updateImage;
const candidates = [];
for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[\da-f-]{36}$/i.test(entry.name)) continue;
    const dir = join(root, entry.name);
    const exe = join(dir, 'installer.part');
    const data = join(dir, 'data.part');
    const file = await lstat(exe).catch(() => null);
    if (!file?.isFile() || file.size !== 299360 || sha(await readFile(exe)) !== updateImage) continue;
    const payload = await lstat(data);
    if (payload.isFile() && payload.size === 16571794151) candidates.push({ exe, data });
}
assert.equal(candidates.length, 1, 'Expected exactly one complete Refine+ 2.4.3 local cache');
const { exe, data } = candidates[0];
const image = await readFile(setup ? join(setup, 'refine-setup.exe') : exe);
assert.equal(sha(image), imageHash);
assert.ok(image.includes(Buffer.from('<requestedExecutionLevel level="requireAdministrator"')));
const length = setup ? 1060592 : 1059326;
const table = inflateRawSync(image.subarray(setup ? 56876 : 56364), { maxOutputLength: length });
assert.equal(table.length, length);
function text(n) {
    if (n < 0) n = table.readUInt32LE(table.readUInt32LE(36) + 10 + 4 * (-n - 1));
    const at = table.readUInt32LE(28) + 2 * n;
    return table.toString('utf16le', at, at + 512).split('\0', 1)[0];
}
const blocks = new Map(), commands = [], writes = {};
let count = 0, run, tail;
for (let i = 0; i < table.readUInt32LE(24); ++i) {
    const p = table.readUInt32LE(20) + i * 36;
    const arg = n => table.readInt32LE(p + n * 4);
    if (arg(0) === 20) {
        const offset = Number(table.readBigUInt64LE(p + 12));
        const crc = arg(8) >>> 0;
        if (blocks.has(offset)) assert.equal(blocks.get(offset), crc);
        blocks.set(offset, crc);
        count++;
        if (text(arg(2)) === 'REFINE+_Run.exe') run = offset;
    } else if (arg(0) === 43) commands.push(text(arg(1)));
    else if (arg(0) === 53) {
        assert.equal(arg(1), -2147483647);
        if (text(arg(2)) === 'Software\\Uneekor\\Software\\REFINE+') writes[text(arg(3))] = text(arg(4));
    } else if (arg(0) === 64) tail = Number(table.readBigUInt64LE(p + 8));
}
assert.deepEqual(writes, { Path: '\x03\u8095\\REFINE+_Run.exe', Version: '2.4.3' });
assert.equal(commands.length, setup ? 11 : 9);
assert.equal(blocks.size, 13700);
assert.equal(tail, 16571745508);
assert.equal(run, 14479424);
const offsets = [...blocks.keys()].sort((a, b) => a - b).concat(tail);
assert.equal(offsets[0], 0);
const hash = createHash('sha256');
const common = createHash('sha256');
const setupData = createHash('sha256');
let cursor = 0, i = 0, crc = 0;
for await (const chunk of createReadStream(data, { highWaterMark: 4 * 1024 * 1024 })) {
    hash.update(chunk);
    if (cursor < tail) {
        const prefix = chunk.subarray(0, tail - cursor);
        common.update(prefix);
        setupData.update(prefix);
    }
    let pos = 0;
    while (pos < chunk.length && cursor < tail) {
        const length = Math.min(offsets[i + 1] - cursor, chunk.length - pos);
        crc = crc32(chunk.subarray(pos, pos + length), crc);
        cursor += length;
        pos += length;
        if (cursor === offsets[i + 1]) {
            assert.equal(crc, blocks.get(offsets[i]), 'NSIS CRC at ' + offsets[i]);
            i++;
            crc = 0;
        }
    }
}
assert.equal(i, blocks.size);
let payloadHash = hash.digest('hex').toUpperCase();
assert.equal(payloadHash, 'EDFBB36B8434C2C6C0651DAC357B5A402406290DBD0386160FC05FF9A8DF9B82');
assert.equal(common.digest('hex').toUpperCase(), 'BAFB1B97C1ED1D0633ECBF11D14AC47E1E168EE0E55F29CDE80C09E6BD63839C');
if (setup) {
    const end = await readFile(join(setup, 'setup-tail.bin'));
    assert.equal(end.length, 48792);
    payloadHash = setupData.update(end).digest('hex').toUpperCase();
    assert.equal(payloadHash, '576F0B28B16FA8AFE7EA7295E29B8C0BFBB552E09243DE761152DCB8A8C8F15A');
}
const file = await open(data, 'r');
const bytes = Buffer.alloc(offsets[offsets.indexOf(run) + 1] - run);
try { assert.equal((await file.read(bytes, 0, bytes.length, run)).bytesRead, bytes.length); }
finally { await file.close(); }
assert.equal(crc32(bytes), blocks.get(run));
const runHash = sha(inflateRawSync(bytes.subarray(8), { maxOutputLength: 14037008 }));
assert.equal(runHash, '185A4C4AAB20130F7FAA7AD2B8926B4FC5EE53ECB99E1B08771B4A6625B9B65F');
console.log(JSON.stringify({ files: count, uniqueBlocks: i, imageHash, payloadHash, runHash,
    tasks: commands.slice(0, -3).map(cmd => cmd.split(' ').pop()), firewallChanges: 3,
    registeredVersion: writes.Version, installerStarts: 0, evidence: 'observed' }, null, 2));
