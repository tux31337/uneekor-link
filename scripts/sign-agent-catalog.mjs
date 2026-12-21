import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function publicKey(privateKey) {
    if (privateKey.asymmetricKeyType !== 'ec' || privateKey.asymmetricKeyDetails.namedCurve !== 'prime256v1')
        throw new Error('Expected a P-256 key');
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' });
    return '04' + [jwk.x, jwk.y].map(x => Buffer.from(x, 'base64url').toString('hex')).join('');
}

export function signedBuild(privateKey, expires, id, file) {
    if (!Number.isSafeInteger(expires) || expires <= Date.now() || !/^[a-z0-9][a-z0-9_.-]{0,47}$/i.test(id))
        throw new Error('Invalid release ID or expiry');
    const size = file.length;
    if (!size || size > 268435456) throw new Error('Invalid file size');
    const sha256 = createHash('sha256').update(file).digest('hex').toUpperCase();
    const data = ['UneekorLinkAgent/win-x64', id, size, sha256, expires].join('\n');
    const signature = sign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('hex');
    return { id, size, sha256, expires, signature };
}

export async function makeCatalog(folder, privateKey, expires, ids) {
    if (!ids.length || ids.length > 64) throw new Error('Expected 1–64 builds');
    const public_key = publicKey(privateKey);
    const builds = [];
    for (const id of ids) {
        if (!/^[a-z0-9][a-z0-9_.-]{0,47}$/i.test(id)) throw new Error('Invalid release ID');
        const build = signedBuild(privateKey, expires, id, await readFile(join(folder, id + '.exe')));
        if (builds.some(b => b.sha256 === build.sha256 || b.id.toLowerCase() === id.toLowerCase()))
            throw new Error('Duplicate release');
        builds.push(build);
    }
    const catalog = { public_key, builds };
    await writeFile(join(folder, 'catalog.json'), JSON.stringify(catalog, null, 2), { flag: 'wx' });
    return catalog;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [, , folder, keyPath, expiry, ...ids] = process.argv;
    if (!ids.length) throw new Error('node scripts/sign-agent-catalog.mjs DIRECTORY PRIVATE_KEY_PEM EXPIRES_ISO ID ...');
    const key = createPrivateKey(await readFile(resolve(keyPath)));
    const result = await makeCatalog(resolve(folder), key, Date.parse(expiry), ids);
    console.log('Updater public key', result.public_key);
}
