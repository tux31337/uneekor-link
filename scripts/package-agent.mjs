import { createPrivateKey, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { publicKey, signedBuild } from './sign-agent-catalog.mjs';

// Only the publisher holds the signing key. The server pins its public part at startup.
export function makePackage(key, expires, id, file, audience, notes) {
    if (!['dev', 'qa', 'user'].includes(audience) || !notes.trim() || Buffer.byteLength(notes) > 2048 || notes.includes('\0'))
        throw new Error('Expected dev, qa or user and release notes up to 2048 UTF-8 bytes');
    const build = signedBuild(key, expires, id, file);
    const message = ['UneekorLinkSetup/v1', build.signature, audience, notes].join('\n');
    const signature = sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }).toString('hex');
    return Buffer.concat([Buffer.from(JSON.stringify({ build, audience, notes, signature }) + '\n'), file]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [, , keyPath, exe, version, audience, expiry, notes, output] = process.argv;
    const key = createPrivateKey(await readFile(keyPath));
    if (!exe) console.log(publicKey(key));
    else {
        const bytes = makePackage(key, Date.parse(expiry), version, await readFile(exe), audience, await readFile(notes, 'utf8'));
        await writeFile(output, bytes, { flag: 'wx' });
    }
}
