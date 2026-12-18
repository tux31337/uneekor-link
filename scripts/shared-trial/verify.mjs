import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSharedTestClient } from '../../packages/mobile-client/src/index.ts';
import { checkSharedPc } from '../account-qr/shared-wpf.mjs';
import { cleanup } from '../processes.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const profile = join(homedir(), '.ssh/uneekor-link-test/config');
const ssh = (...args) => execFileSync('ssh', ['-F', profile, '-o', 'StrictHostKeyChecking=yes',
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', ...args], { encoding: 'utf8', windowsHide: true });
const local = folder => join(here, '../../state/shared-014', folder + '.json');
const agent = join(here, '../../target/shared-014/agent/UneekorLinkAgent.exe');

try {
    if (process.argv[2] !== '--fresh-trial' || process.platform !== 'win32') throw Error('Fresh shared trial only');
    const host = /^hostname ([0-9.]+)$/m.exec(ssh('-G', 'link-personal'))?.[1];
    if (!host || ssh('link-personal', 'systemctl is-active link-shared').trim() !== 'active') throw Error('Check trial server');
    const base = 'https://' + host;
    const origin = base + '/shared/';
    const clients = await Promise.all(['one', 'two', 'three'].map(async role =>
        createSharedTestClient(base, JSON.parse(await readFile(local(role), 'utf8')))));
    for (const c of clients) if ((await c.devices()).devices.length) throw Error('This QA profile has already been used');
    const provision = folder => execFileSync('powershell.exe', ['-NoProfile', '-File', join(here, 'Protect-PC.ps1'),
        '-Origin', origin, '-Folder', folder, '-CredentialFile', local('check-pc')], { windowsHide: true });
    // Only run before handoff. Recovery exercises affect the new trial service, never the legacy services.
    const restart = async during => {
        if (!during) return ssh('link-personal', 'sudo -n systemctl restart link-shared');
        ssh('link-personal', 'sudo -n systemctl stop link-shared');
        try { await during(); } finally { ssh('link-personal', 'sudo -n systemctl start link-shared'); }
    };
    await checkSharedPc({ origin, agentCa: null, trial: { clients, agent, provision }, restart });
} catch (error) {
    console.error('Shared QA:', error.status ?? '', error.code ?? '', String(error.message)
        .replace(/[a-f0-9]{32,}/gi, '[redacted]').slice(0, 400));
    process.exitCode = 1;
} finally {
    await cleanup();
}
