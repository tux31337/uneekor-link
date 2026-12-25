// Offline provenance check for the two 2026.11.9 update files. There is no
// installer, signing key, URL or service connection in this tool.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstat, open, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { update } from './inspect-payload.mjs';

const target = fileURLToPath(new URL('../../target/', import.meta.url));
const release = 'gameday-release-update-2026.11.9';
const files = [
    ['GameDay_Update_2026.11.9.0.exe', update.image],
    ['GameDay_Update_2026.11.9.0.nsisbin', update.length],
];

export function inventory(hashes) {
    assert.equal(hashes.length, files.length);
    return {
        release_id: release, product: 'GameDay', channel: 'release', install_type: 'update',
        target: '2026.11.9', signer: 'Uneekor, Inc',
        files: files.map(([name, size], i) => {
            assert.match(hashes[i], /^[0-9a-fA-F]{64}$/);
            return { name, size, sha256: hashes[i].toUpperCase() };
        }),
    };
}

async function inspect(directory, suffix, hash) {
    const hashes = [];
    const checked = [];
    for (const [name, size] of files) {
        const path = join(directory, name + suffix);
        const info = await lstat(path, { bigint: true });
        assert.ok(info.isFile() && info.size === BigInt(size), 'Missing or incorrect file: ' + name);
        if (!hash) continue;
        const file = await open(path, 'r');
        try {
            const digest = createHash('sha256');
            let bytes = 0;
            for await (const chunk of file.createReadStream({ autoClose: false })) {
                bytes += chunk.length;
                digest.update(chunk);
            }
            const after = await file.stat({ bigint: true });
            assert.ok(bytes === size && after.size === info.size && after.mtimeNs === info.mtimeNs &&
                after.ino === info.ino && after.dev === info.dev, 'File changed: ' + name);
            hashes.push(digest.digest('hex'));
            checked.push({ path, info });
        } finally { await file.close(); }
    }
    // Recheck the small EXE after reading the much larger data file.
    for (const { path, info } of checked) {
        const now = await lstat(path, { bigint: true });
        assert.ok(now.isFile() && now.size === info.size && now.mtimeNs === info.mtimeNs &&
            now.ctimeNs === info.ctimeNs && now.ino === info.ino && now.dev === info.dev, 'File changed: ' + path);
    }
    if (hash) return inventory(hashes);
}

// The lab can compare its own copy without receiving this PC's private test logs.
// Equality with our two known files does not attest who published them.
export function localReview(actual) {
    assert.deepEqual(actual, inventory([update.exe, update.data]), 'Unexpected local GameDay update');
    return {
        release_id: release, files: actual.files, local_hashes_match: true, cache_rehashed: true,
        publisher: 'hash_unverified', install_supported: false,
    };
}

export async function observations() {
    const json = async path => JSON.parse(await readFile(join(target, path), 'utf8'));
    const received = await json('025-product/release-0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361.json');
    const recovered = await json('025-recovery-wpf/recovery-a20a4524-b9fb-4927-b3a2-3a724eaf6804.json');
    function check({ history }, record) {
        assert.ok(history.some(({ job }) => job?.phase === 'downloaded' && job.release_id === release &&
            job.received === 7681888456 && job.total === job.received && job.starts === 0 &&
            job.reason === 'hash_unverified' && job.version === null));
        assert.equal(record.InstallerBytes, files[0][1]);
        assert.equal(record.DataBytes, files[1][1]);
        return inventory([record.InstallerHash, record.DataHash]);
    }
    const observed = check(received, received.evidence);
    assert.deepEqual(check(recovered, recovered.files), observed);
    return observed;
}

// The caller obtains this public key independently from the publisher. Neither
// the manifest nor a key shipped alongside the cached bytes can select it.
export function verifyInventory(body, signature, publicPoint, expected) {
    assert.match(publicPoint, /^04[0-9a-fA-F]{128}$/);
    const point = Buffer.from(publicPoint, 'hex');
    const key = createPublicKey({ format: 'jwk', key: {
        kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
    } });
    assert.ok(signature.length === 64 &&
        verify('sha256', body, { key, dsaEncoding: 'ieee-p1363' }, signature), 'Invalid publisher signature');
    // Byte equality also rejects extra commands, duplicate keys and setup substitutions.
    assert.ok(body.equals(Buffer.from(JSON.stringify(expected))), 'Signed inventory differs from this update');
}

async function run(args) {
    if (args[0] === '--local' && (args.length === 1 || args.length === 2)) {
        const local = !args[1];
        const actual = await inspect(local ? join(target, 'qa-025') : args[1], local ? '.bin' : '', true);
        console.log(JSON.stringify(localReview(actual)));
        return;
    }
    if (args.length === 3 && args[0] === '--archive') {
        // Publisher-side only. Run against final signed build outputs before distribution.
        const body = await inspect(args[1], '', true);
        await writeFile(args[2], JSON.stringify(body), { flag: 'wx' });
        console.log('Unsigned inventory written. Publisher signature required.');
        return;
    }
    assert.ok(!args.length || (args[0] === '--verify' && args.length === 4),
        'Usage: review-release.mjs [--local [DIRECTORY] | --archive DIRECTORY NEW_JSON | --verify JSON SIG PUBLIC_POINT_HEX]');
    const observed = await observations();
    const cache = join(target, 'qa-025');
    if (args.length) {
        assert.ok((await lstat(args[1])).size <= 4096 && (await lstat(args[2])).size === 64);
        verifyInventory(await readFile(args[1]), await readFile(args[2]), args[3], observed);
        assert.deepEqual(await inspect(cache, '.bin', true), observed);
    } else await inspect(cache, '.bin', false);
    console.log(JSON.stringify({
        release_id: release, recorded_hashes_match: true, cache_lengths_match: true,
        publisher: args.length ? 'matched_supplied_key' : 'hash_unverified',
        cache_rehashed: Boolean(args.length), install_supported: false,
    }));
}

if (import.meta.main) await run(process.argv.slice(2));
