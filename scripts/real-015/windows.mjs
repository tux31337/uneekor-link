import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { until } from './verify.mjs';

const script = fileURLToPath(new URL('Windows.ps1', import.meta.url));
const decoder = fileURLToPath(new URL('../wpf-first-pc/ReadRegistration.ps1', import.meta.url));
const launcher = fileURLToPath(new URL('../../../uneekor-launcher/Build/Debug/UneekorLauncher.exe', import.meta.url));
const agent = fileURLToPath(new URL('../../target/shared-014/Uneekor-Link-Shared/agent/UneekorLinkAgent.exe', import.meta.url));

async function powershell(file, args, env = {}) {
    const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-File', file, ...args],
        { windowsHide: true, timeout: 45000, maxBuffer: 4096, env: { ...process.env, ...env } });
    return result.stdout.trim();
}

export async function scanRegistration(pid, read = powershell) {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Expected an isolated Debug process');
    // Retry the same image during focus/paint transitions, never issue another ticket.
    for (let attempt = 1; ; attempt++) {
        try { return await read(decoder, ['-Shared', '-ExpectedId', String(pid)]); }
        catch (error) {
            // Never propagate PowerShell output or the QR itself into the report.
            const stage = /registration QR \((decoder|launcher|settings|image|clipped|covered|capture|decode|format)\)/.exec(error.stderr)?.[1];
            if (attempt >= 4 || !['covered', 'decode'].includes(stage)) {
                throw Error('Windows verification failed at QR scan ' + (stage ?? 'process'));
            }
            console.log('Retrying QR scan', stage);
            await delay(750);
        }
    }
}

const ui = (step, pid = 0, name, env) => powershell(script, [step, String(pid), ...(name ? [name] : [])], env)
    .catch(() => { throw Error('Windows verification failed at ' + step); });

export async function observe() {
    const [state, id] = (await ui('Observe')).split(' ');
    if (state === 'stopped') return { state };
    if (!['normal', 'minimized', 'maximized', 'tray'].includes(state) || !Number(id)) throw Error('Check Debug window');
    return { state, pid: Number(id) };
}

async function exit(pid) {
    if (!pid) throw Error('Expected one Debug PID before exit');
    await ui('Exit', pid);
    await until(async () => (await observe()).state === 'stopped', 'normal Debug shutdown');
}

function start(exe, config, args = [], detached = false) {
    const proc = spawn(exe, args, { cwd: dirname(exe), env: { ...process.env, UNEEKOR_LINK_AGENT_CONFIG: config },
        stdio: 'ignore', windowsHide: exe === agent, detached });
    proc.on('error', () => {});
    if (!proc.pid) throw Error('Failed to start launcher or Agent');
    return proc;
}

export async function prepareWindows(directory, qa, origin, applicant) {
    if (process.platform !== 'win32' || !/^https:\/\/127\.0\.0\.1:\d+$/.test(qa.origin) ||
        qa.ca !== join(directory, 'qa-ca.pem')) throw Error('Check the isolated Windows profile');
    const original = join(process.env.LOCALAPPDATA, 'Uneekor', 'LinkSharedTrial', 'agent.json');
    const old = JSON.parse(await readFile(original, 'utf8'));
    if (old.Origin !== origin + '/shared/' || old.Launcher !== launcher || old.Agent !== agent ||
        old.Ca || !old.AllowLaunch) throw Error('Unexpected public profile');
    const initial = await observe();
    if (!initial.pid) throw Error('Open the regular Debug Link settings first');
    await ui('Ready', initial.pid);
    const config = join(directory, 'agent.json');
    await writeFile(config, JSON.stringify({ Agent: agent, Launcher: launcher, Origin: qa.origin + '/',
        Ca: qa.ca, AllowLaunch: true }), { flag: 'wx' });
    let worker;
    let changed = false;
    let pid;
    const name = 'Link Debug 015 ' + randomBytes(4).toString('hex');

    async function disconnect() {
        if (worker?.exitCode === null && !worker.signalCode) {
            const stopped = once(worker, 'exit', { signal: AbortSignal.timeout(10000) });
            worker.kill();
            await stopped;
        }
    }
    async function connect(first = false) {
        worker = start(agent, config, first ? ['--initialize'] : []);
        await until(async () => {
            if (worker.exitCode !== null) throw Error('Isolated Agent exited ' + worker.exitCode);
            return access(join(directory, 'pc.dpapi')).then(() => true, () => false);
        }, 'isolated PC enrollment', 15000);
        await delay(1000);
    }
    async function duplicate() {
        const second = start(agent, config);
        try {
            const [code] = await once(second, 'exit', { signal: AbortSignal.timeout(8000) });
            if (code !== 1 || worker.exitCode !== null) throw Error('Agent lock failed');
        } finally {
            if (second.exitCode === null) second.kill();
        }
        console.log('PASS one Agent per isolated profile');
    }
    return {
        observe, exit, disconnect, reconnect: () => connect(), home: id => ui('Home', id),
        async enroll() {
            await connect(true);
            await duplicate();
        },
        async start() {
            await this.enroll();
            await ui('Ready', initial.pid);
            await exit(initial.pid);
            changed = true;
            pid = start(launcher, config).pid;
            await delay(3500);
            await ui('Settings', pid);
        },
        async issue() {
            await ui('Issue', pid, name);
            return { name, qr: await scanRegistration(pid) };
        },
        async share() {
            await ui('Share', pid, name);
            return scanRegistration(pid);
        },
        async cancel() {
            await ui('Cancel', pid);
        },
        async confirm() {
            if (!applicant) throw Error('A verified login is required to confirm a claim');
            await ui('Confirm', pid, name, { LINK_QA_APPLICANT: applicant });
        },
        async restore() {
            await disconnect();
            if (!changed) return;
            const win = await observe();
            if (win.state === 'tray') throw Error('Restore the isolated Debug window first');
            if (win.pid) await exit(win.pid);
            // The regular launcher must outlive the test runner and its console.
            const home = start(launcher, original, [], true);
            home.unref();
            await delay(3500);
            await ui('Settings', home.pid);
            await ui('Ready', home.pid);
            console.log('PASS regular Debug launcher restored on original unregistered profile');
        },
    };
}
