import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { publicKey, signedBuild } from './sign-agent-catalog.mjs';

// Independent from the unmanaged Agent replacement fixtures. Both installers
// embed the same one-run key. Only the signed descriptions reach the test PC.
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const output = resolve('target/qa-023-updater');
const expires = Date.now() + 3600000;
const pair = [];
for (const [target, version] of [['install-A', '1.0.0'], ['install-B', '2.0.0']]) {
    execFileSync('dotnet', [
        'publish', 'windows/VerifySetup', '-c', 'Release', '-p:SeoulRelease=true', '-p:ManagedSetupTrial=true',
        '-p:UpdateChannel=DEV', '-p:UpdateAudience=dev', '-p:UpdatePublicKey=' + publicKey(privateKey),
        '-p:PublishSingleFile=true', '-p:UpdaterSwitchTrial=true', '-p:SelfContained=false', '-p:EnableCompressionInSingleFile=false',
        '-p:Version=' + version, '--artifacts-path', resolve(output, 'build-' + target), '-o', resolve(output, target)
    ], { stdio: 'inherit' });
    const bytes = readFileSync(resolve(output, target, 'VerifySetup.exe'));
    pair.push(signedBuild(privateKey, expires, version + '-dev', bytes));
}

const exe = resolve(output, 'install-B/VerifySetup.exe');
const bytes = readFileSync(exe);
const [a, b] = pair;
const invalid = {
    signature: [a, { ...b, signature: '00'.repeat(64) }],
    audience: [a, signedBuild(privateKey, expires, '2.0.0-qa', bytes)],
    mismatch: [a, signedBuild(privateKey, expires, '2.0.0-dev', Buffer.from('wrong executable'))]
};
try {
    invalid['watcher-signature'] = invalid.signature;
    for (const scenario of ['watcher-only', 'active-swap', 'stopped', 'running', 'failed', 'locked', 'prepared', 'paused', 'replaced',
        'ready', 'committed', 'corrupt', 'unknown', 'record', 'busy', ...Object.keys(invalid)]) {
        writeFileSync(exe + '.updates.json', JSON.stringify(invalid[scenario] ?? pair));
        execFileSync(exe, ['--updater', scenario], { stdio: 'inherit', timeout: 90000 });
    }
} finally {
    writeFileSync(exe + '.updates.json', JSON.stringify(pair));
}
