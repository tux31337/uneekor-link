// Offline, non-elevated. Only the Debug service inside this run gets the
// disposable test publisher. Neither Windows services nor the trust store change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observations, verifyInventory } from './review-release.mjs';

assert.equal(process.argv.length, 2);
assert.equal(process.platform, 'win32');
const root = fileURLToPath(new URL('../../', import.meta.url));
const base = join(root, 'target/025-payload');
const expected = await observations();
const body = Buffer.from(JSON.stringify(expected));
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const { x, y } = publicKey.export({ format: 'jwk' });
const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
const signature = sign('sha256', body, { key: privateKey, dsaEncoding: 'ieee-p1363' });
verifyInventory(body, signature, point.toString('hex'), expected);
await mkdir(base, { recursive: true });
const run = await mkdtemp(join(base, 'test-'));
console.log('Offline payload checks:', run);
const inputs = [];
for (const [name, bytes] of Object.entries({
    GameDayPublisherPoint: point, GameDayInventory: body, GameDaySignature: signature,
})) {
    const path = join(run, name);
    await writeFile(path, bytes, { flag: 'wx' });
    inputs.push('-p:' + name + '=' + path);
}
const dotnet = (...args) => execFileSync('dotnet', args, {
    cwd: root, windowsHide: true, stdio: 'inherit',
    env: { ...process.env, DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
        RestoreSources: process.env.NUGET_PACKAGES || join(process.env.USERPROFILE, '.nuget/packages') },
});
const build = (project, artifacts, ...props) => dotnet('build', 'windows/' + project, '-c', 'Debug',
    '--artifacts-path', artifacts, '-p:NuGetAudit=false', ...props);
build('GameInstaller', join(run, 'unsigned'));
build('GameInstaller', join(run, 'signed'), ...inputs);
build('GameUpdateTrial', run);
dotnet(join(run, 'bin/GameUpdateTrial/debug/GameUpdateTrial.dll'), '--payload', run);
