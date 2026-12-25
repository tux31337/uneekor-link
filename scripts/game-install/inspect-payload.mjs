// Offline, read-only comparison of the two reviewed GameDay 2026.11.9.0 builds.
// No extracted file, installation directory or publisher credential is used.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { open, readFile, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { crc32, createInflateRaw, inflateRawSync } from 'node:zlib';
import { pipeline } from 'node:stream/promises';

export const update = Object.freeze({
    base: fileURLToPath(new URL('../../target/qa-025/GameDay_Update_2026.11.9.0', import.meta.url)),
    suffix: '.bin', length: 7681818592, image: 69864, header: 56320,
    exe: '9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39',
    data: '04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7',
});
const setup = {
    base: 'C:/Uneekor/Download/GameDay/GameDay_Setup_2026.11.9.0',
    suffix: '', length: 7681818749, image: 70664, header: 56832,
    exe: '0E63B6E8289077F0A2EF590E295206C3F12AC06D3DCB90947BEED0E7E057A494',
    data: '653AF65919A3E39FA0C758C7A99C14E0EFBC0FE772C371292C030F29E23E0BAB',
};
const digest = hash => hash.digest('hex').toUpperCase();
const hash = () => createHash('sha256');

export function contentPath(dir, name) {
    const parts = [...(dir ? dir.split('\\') : []), name];
    for (const part of parts) {
        assert.match(part, /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*[a-zA-Z0-9_]$/);
        assert.doesNotMatch(part, /^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i);
    }
    return parts.join('/');
}

// This split NSIS build uses 36-byte entries and 64-bit data offsets. Refuse
// unknown images before decoding any lengths, strings or instruction fields.
async function layout(build, actions = false) {
    const path = build.base + '.exe' + build.suffix;
    const info = await lstat(path);
    assert.ok(info.isFile() && info.size === build.image);
    const exe = await readFile(path);
    assert.equal(digest(hash().update(exe)), build.exe);
    const header = inflateRawSync(exe.subarray(build.header + 44), { maxOutputLength: 32768 });
    assert.equal(header.length, exe.readUInt32LE(build.header + 20));
    const sections = header.readUInt32LE(12);
    const instructions = header.readUInt32LE(20);
    const strings = header.readUInt32LE(28);
    const text = offset => header.toString('utf16le', strings + 2 * offset).split('\0', 1)[0];
    const first = header.readUInt32LE(sections + 12);
    const end = first + header.readUInt32LE(sections + 16);
    assert.equal(text(header.readUInt32LE(sections)), 'MainSection');
    const files = [];
    let dir;
    for (let pc = first; pc < end; ++pc) {
        const op = instructions + pc * 36;
        const code = header.readUInt32LE(op);
        if (code === 11) {
            const operand = text(header.readUInt32LE(op + 4));
            assert.match(operand, /^\x03(?:\u8095$|\u809f(?:\\|$))/);
            dir = operand.slice(3);
        } else if (code === 20) {
            assert.notEqual(dir, undefined);
            files.push({
                path: contentPath(dir, text(header.readUInt32LE(op + 8))),
                offset: Number(header.readBigUInt64LE(op + 12)), crc: header.readUInt32LE(op + 32),
            });
        }
    }
    assert.equal(files.length, 40);
    assert.equal(new Set(files.map(f => f.path.toLowerCase())).size, 40);
    assert.equal(files[0].offset, 7018);
    const uninstallPc = build === update ? 153 : 165;
    const uninstaller = instructions + 36 * uninstallPc;
    assert.equal(header.readUInt32LE(uninstaller), 64);
    const tail = Number(header.readBigUInt64LE(uninstaller + 8));
    assert.equal(tail, 7681769950);
    if (actions) {
        assert.ok(exe.includes(Buffer.from('<requestedExecutionLevel level="requireAdministrator"')));
        const entries = Array.from({ length: header.readUInt32LE(24) }, (_, pc) => {
            const at = instructions + 36 * pc;
            return Array.from({ length: 9 }, (_, k) => header.readInt32LE(at + 4 * k));
        });
        const commands = entries.flatMap(([op, arg], pc) => op === 43 ? [{ pc, command: text(arg) }] : []);
        const writes = entries.flatMap(([op, root, key, name, value], pc) => {
            if (op !== 53) return [];
            assert.equal(root, -2147483647); // HKCU
            const offset = value >= 0 ? value : header.readUInt32LE(header.readUInt32LE(36) + 10 + 4 * (-value - 1));
            return [{ pc, key: text(key), name: text(name), value: text(offset) }];
        });
        assert.deepEqual(commands.map(c => c.pc), build === update ?
            [49, 50, 51, 52, 53, 54, 144, 145, 146, 147] : [11, 12, 13, 14, 15, 16, 155, 156, 157, 158, 159]);
        if (build === setup) {
            assert.equal(commands[6].command, 'cmd /c netsh advfirewall firewall delete rule name="Uneekor GameDay"');
            assert.ok(commands.slice(0, 6).every(c => c.pc < first && c.command.startsWith('TaskKill /F /IM ')));
        }
        assert.ok(commands.slice(-4).every(c => c.pc >= first && c.pc < end &&
            c.command.startsWith('cmd /c netsh advfirewall firewall add rule name="Uneekor GameDay"')));
        assert.deepEqual(writes.map(w => w.name), ['Path', 'Version', 'UninstallString', 'DisplayName',
            'DisplayIcon', 'DisplayVersion', 'URLInfoAbout', 'Publisher']);
        assert.equal(text(entries[uninstallPc][1]), '\x03\u8095\\Uninstall.exe');
        const input = await open(build.base + '.nsisbin' + build.suffix, 'r');
        const block = Buffer.alloc(build.length - tail);
        try {
            assert.equal((await input.stat()).size, build.length);
            assert.equal((await input.read(block, 0, block.length, tail)).bytesRead, block.length);
        } finally { await input.close(); }
        checkBlock(block, block.length);
        const expectedSize = build === update ? 67344 : 67904;
        const image = inflateRawSync(block.subarray(8), { maxOutputLength: expectedSize });
        assert.equal(image.length, expectedSize);
        const sha256 = digest(hash().update(image));
        assert.equal(sha256, build === update ?
            '43427B9A0EE7913983660074FEDB367C3A7654B292BC8FAFEEF25A985335ED88' :
            'C6AA76A5AA8FAA5E609A3E42318E9D2A9EDE3F0A088CDCC45D30EFC8F139599F');
        const inner = inflateRawSync(image.subarray(build.header + 44), { maxOutputLength: 32768 });
        const innerText = offset => inner.toString('utf16le', inner.readUInt32LE(28) + 2 * offset).split('\0', 1)[0];
        const removal = [40, 41, 42, 43].map(pc => {
            const at = inner.readUInt32LE(20) + pc * 36;
            const op = inner.readUInt32LE(at);
            if (op === 25) return { pc, directory: innerText(inner.readUInt32LE(at + 4)), flags: inner.readUInt32LE(at + 8) };
            assert.equal(op, 52);
            assert.equal(inner.readInt32LE(at + 8), -2147483647);
            return { pc, deleteKey: innerText(inner.readUInt32LE(at + 12)) };
        });
        return { files: files.length, commands, writes, uninstaller: { tail, size: image.length, sha256, removal } };
    }
    return { files, tail };
}

export function checkBlock(prefix, length) {
    assert.ok(Number.isSafeInteger(length) && length > 8);
    assert.equal(prefix.readBigUInt64LE(), (1n << 63n) | BigInt(length - 8));
}

async function compare() {
    const { files, tail } = await layout(update);
    assert.deepEqual(await layout(setup), { files, tail });
    const results = [];
    for (const build of [update, setup]) {
        const path = build.base + '.nsisbin' + build.suffix;
        const info = await lstat(path);
        assert.ok(info.isFile() && info.size === build.length);
        const input = await open(path, 'r');
        try {
            const whole = hash(), payload = hash();
            async function* chunks(start, end) {
                while (start < end) {
                    const block = Buffer.allocUnsafe(Math.min(1024 * 1024, end - start));
                    const { bytesRead } = await input.read(block, 0, block.length, start);
                    assert.equal(bytesRead, block.length, 'Incomplete NSIS block');
                    start += bytesRead;
                    yield block;
                }
            }
            for await (const bytes of chunks(0, files[0].offset)) whole.update(bytes);
            for (const [i, file] of files.entries()) {
                const end = files[i + 1]?.offset ?? tail;
                let crc = 0;
                async function* compressed() {
                    let offset = file.offset;
                    for await (const chunk of chunks(offset, end)) {
                        whole.update(chunk);
                        payload.update(chunk);
                        crc = crc32(chunk, crc);
                        if (offset === file.offset) checkBlock(chunk, end - offset);
                        yield offset === file.offset ? chunk.subarray(8) : chunk;
                        offset += chunk.length;
                    }
                    assert.equal(offset, end);
                    assert.equal(crc, file.crc, file.path);
                }
                if (build === update) {
                    const plain = hash(), inflater = createInflateRaw({ chunkSize: 256 * 1024 });
                    let size = 0;
                    await pipeline(compressed(), inflater, async source => {
                        for await (const piece of source) {
                            size += piece.length;
                            assert.ok(size <= 4 * 1024 ** 3);
                            plain.update(piece);
                        }
                    });
                    assert.equal(inflater.bytesWritten, end - file.offset - 8);
                    file.size = size;
                    file.sha256 = digest(plain);
                } else {
                    for await (const _ of compressed()) { /* compare without a second inflate */ }
                }
            }
            for await (const bytes of chunks(tail, build.length)) whole.update(bytes);
            const after = await input.stat();
            assert.ok(after.ino === info.ino && after.size === info.size && after.mtimeMs === info.mtimeMs);
            results.push({ data: digest(whole), content: digest(payload) });
        } finally { await input.close(); }
    }
    assert.equal(results[0].data, update.data);
    assert.equal(results[0].content, results[1].content);
    assert.equal(results[1].data, setup.data);
    assert.notEqual(results[0].data, results[1].data);
    const reviewed = new URL('../../windows/GameInstaller/GameDay20261109.json', import.meta.url);
    assert.deepEqual(files.map(({ crc, ...entry }) => entry), JSON.parse(await readFile(reviewed, 'utf8')));
    return { update: results[0], setup: results[1], extractedBytes: files.reduce((n, f) => n + f.size, 0),
        tail, files };
}

if (import.meta.main && process.argv.length === 3 && ['--actions', '--setup-actions'].includes(process.argv[2])) {
    const actions = await layout(process.argv[2] === '--actions' ? update : setup, true);
    console.log(JSON.stringify(actions, (_, v) => typeof v === 'string' ? v.replaceAll('\x03\u8095', '$INSTDIR') : v, 2));
} else if (import.meta.main) {
    assert.equal(process.argv.length, 2);
    console.log(JSON.stringify(await compare(), null, 2));
}
