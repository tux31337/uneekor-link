import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSettings } from '../account-qr/shared-web.mjs';
import { cleanup, launch, scratch, waitFor } from '../processes.mjs';

// Isolated WebView2 launcher with a synthetic login. No account server, USB or forwarding.
const here = fileURLToPath(new URL('.', import.meta.url));
const folder = join(here, '../../target/shared-014');
const test = join(here, '../../target/agent012/bin/VerifyWpf/debug');
const Agent = join(folder, 'agent/UneekorLinkAgent.exe');
const Launcher = join(scratch, 'UneekorLauncher.exe');
const config = join(scratch, 'agent.json');
const checkRegistered = process.argv[2] === '--check-registered';
const credential = join(here, '../../state/shared-014', checkRegistered ? 'check-pc.json' : 'phone-pc.json');
async function run() {
    try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command',
            'if (Get-Process -Name UneekorLauncher,UneekorLinkAgent -ErrorAction SilentlyContinue) {exit 1}; exit 0'],
            { windowsHide: true });
    } catch { throw Error('기존 런처와 Agent를 먼저 종료하세요.'); }
    const base = (await readFile(join(folder, 'origin.txt'), 'utf8')).trim();
    const parsed = new URL(base);
    if (process.platform !== 'win32' || parsed.origin !== base || parsed.protocol !== 'https:' || parsed.port)
        throw Error('Check the pinned trial origin');
    const Origin = base + '/shared/';
    const health = await fetch(Origin + 'healthz', { redirect: 'error', signal: AbortSignal.timeout(6000) });
    if (health.status !== 204) throw Error('Trial server unavailable');
    const env = { LINK_WPF_DIR: join(here, '../../../uneekor-launcher/Build/Debug'), UNEEKOR_LINK_AGENT_CONFIG: config };
    await buildSettings(scratch);
    await copyFile(join(here, '../phone/shared-pc.html'), join(scratch, 'index.html'));
    for (const file of await readdir(test)) {
        if (/\.(dll|json)$/.test(file)) await copyFile(join(test, file), join(scratch, file));
    }
    await copyFile(join(test, 'VerifyWpf.exe'), Launcher);
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin, Ca: null, AllowLaunch: false }));
    execFileSync('powershell.exe', ['-NoProfile', '-File', join(here, 'Protect-PC.ps1'), '-Origin', Origin,
        '-Folder', scratch, '-CredentialFile', credential], { windowsHide: true });
    const agent = launch('Agent', [], env, Agent);
    const host = launch('VerifyWpf', ['--phone'], env, Launcher);
    const done = Promise.race([once(host.child, 'exit'), once(agent.child, 'exit'), once(process, 'SIGINT'), once(process, 'SIGTERM')]);
    await waitFor(() => {
        if (agent.output.error || host.output.error || agent.child.exitCode !== null || host.child.exitCode !== null)
            throw Error('Check the external trial Agent and Debug launcher');
        return host.output.text.includes('QR ready');
    }, 'shared PC settings', 35000);
    console.log('서울 외부망 시험 화면 준비 완료 · 창을 닫으면 종료됩니다.');
    if (checkRegistered) await Promise.race([done, new Promise(resolve => setTimeout(resolve, 17000))]);
    else if (process.argv[2] !== '--check') await done;
}
try {
    await run();
} catch (error) {
    console.error('Trial:', error.code ?? error.message);
    process.exitCode = 1;
} finally {
    await cleanup();
}
