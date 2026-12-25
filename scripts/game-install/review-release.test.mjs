import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { inventory, localReview, verifyInventory } from './review-release.mjs';
import { update } from './inspect-payload.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { x, y } = publicKey.export({ format: 'jwk' });
const point = '04' + [x, y].map(v => Buffer.from(v, 'base64url').toString('hex')).join('');
const expected = inventory(['a'.repeat(64), 'b'.repeat(64)]);
const body = Buffer.from(JSON.stringify(expected));
const signed = bytes => sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' });

test('local review compares both observed hashes without claiming publisher approval', () => {
    const result = localReview(inventory([update.exe, update.data]));
    assert.equal(result.local_hashes_match, true);
    assert.equal(result.publisher, 'hash_unverified');
    assert.equal(result.install_supported, false);
    for (const hashes of [[update.data, update.exe], [update.exe, '0'.repeat(64)], ['0'.repeat(64), update.data]])
        assert.throws(() => localReview(inventory(hashes)), /Unexpected local/);
});

test('a detached signature authenticates the exact two-file inventory under a separate key', () => {
    verifyInventory(body, signed(body), point, expected);
    assert.throws(() => verifyInventory(body, signed(Buffer.from('wrong')), point, expected), /signature/);
    assert.throws(() => verifyInventory(body, Buffer.alloc(0), point, expected), /signature/);
    assert.throws(() => inventory(['a'.repeat(64), 'etag']));
});

for (const [name, change] of Object.entries({
    setup: m => { m.install_type = 'setup'; },
    alpha: m => { m.channel = 'alpha'; },
    extra: m => { m.args = '/S'; },
    wrongData: m => { m.files[1].sha256 = m.files[0].sha256; },
    missing: m => { m.files.pop(); },
    wrongSize: m => { m.files[1].size -= 1; },
    renamed: m => { m.files[0].name = '../other.exe'; },
})) {
    test('reject signed substitution: ' + name, () => {
        const value = structuredClone(expected);
        change(value);
        const bytes = Buffer.from(JSON.stringify(value));
        assert.throws(() => verifyInventory(bytes, signed(bytes), point, expected), /differs/);
        const local = inventory([update.exe, update.data]);
        change(local);
        assert.throws(() => localReview(local), /Unexpected local/);
    });
}
