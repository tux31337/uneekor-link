import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { setTimeout as delay } from 'node:timers/promises';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';

const options = ['-F', join(homedir(), '.ssh/uneekor-link-test/config'), '-o', 'StrictHostKeyChecking=yes',
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ExitOnForwardFailure=yes'];
const remote = 'link-personal';
const build = 'f699b0034ff3100cdb405b5887474c8c13dcbeefab6a1e25a69b4927b100beed';
function ssh(...args) {
    return execFileSync('ssh', [...options, ...args], {
        windowsHide: true, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
}

export async function checkDeployment() {
    const host = /^hostname ([0-9.]+)$/m.exec(ssh('-G', remote))?.[1];
    const origin = (await readFile(new URL('../../target/shared-014/origin.txt', import.meta.url), 'utf8')).trim();
    if (!host || origin !== 'https://' + host || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
        process.env.NODE_DEBUG || process.env.DEBUG) throw Error('Check the pinned host and TLS settings');
    const settings = await readFile(new URL('../../deploy/shared/account.conf', import.meta.url));
    const expected = createHash('sha256').update(settings).digest('hex');
    const hashes = ssh(remote, 'systemctl is-active --quiet link-shared && sudo -n sha256sum ' +
        '/proc/$(systemctl show link-shared -p MainPID --value)/exe /etc/systemd/system/link-shared.service.d/015-account.conf');
    const [binary, config] = hashes.split(/\r?\n/).map(line => line.split(' ')[0]);
    if (binary !== build || config !== expected) throw Error('Check the running 019 build and account configuration');
    return origin;
}

async function localPort() {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
}

// The public deployment is never returned as a fallback when a test fails.
export async function withSeoulTest(directory, use) {
    await checkDeployment();
    const unit = 'link-015-' + randomBytes(8).toString('hex');
    const port = await localPort();
    const upstream = randomInt(22000, 32000);
    const script = await readFile(new URL('seoul.sh', import.meta.url), 'utf8');
    const command = ['sudo -n systemd-run --quiet --pipe --wait --collect', '--unit=' + unit,
        '-p DynamicUser=yes -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectHome=yes',
        '-p ProtectSystem=strict -p LimitCORE=0 -p RuntimeMaxSec=1800 -p UMask=0077',
        '-p RuntimeDirectory=' + unit, '-p WorkingDirectory=/run/' + unit,
        '-p LoadCredential=key:/etc/link-shared/account.key',
        '--setenv=QA_BUILD=' + build, '--setenv=QA_PORT=' + upstream, '/bin/bash -se'].join(' ');
    const tunnel = spawn('ssh', [...options, '-T', '-L', '127.0.0.1:' + port + ':127.0.0.1:' + upstream, remote, command],
        { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let error;
    tunnel.on('error', e => { error = e; });
    tunnel.stdin.on('error', e => { error = e; });
    tunnel.stderr.resume();
    tunnel.stdout.setEncoding('utf8').on('data', s => { output += s; });
    tunnel.stdin.end(script.replaceAll('\r', '') + '\n');
    const roots = tls.getCACertificates('default');
    try {
        const deadline = Date.now() + 20000;
        while (!output.includes('-----END CERTIFICATE-----')) {
            if (error || tunnel.exitCode !== null || Date.now() > deadline) throw Error('Isolated Seoul service did not start');
            await delay(100);
        }
        const ca = join(directory, 'qa-ca.pem');
        await writeFile(ca, output, { flag: 'wx' });
        tls.setDefaultCACertificates([...roots, output]);
        const origin = 'https://127.0.0.1:' + port;
        const health = await fetch(origin + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(5000) });
        if (health.status !== 204) throw Error('Isolated TLS check failed');
        await use({ ca, origin, client: login => createLinkClient(origin, login) });
    } finally {
        tls.setDefaultCACertificates(roots);
        try {
            ssh(remote, 'sudo -n systemctl stop ' + unit + ' 2>/dev/null || test ! -d /run/' + unit);
            ssh(remote, 'test ! -d /run/' + unit + ' && systemctl is-active --quiet link-shared');
        } finally {
            if (tunnel.exitCode === null) tunnel.kill();
        }
    }
}
