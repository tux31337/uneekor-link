import { once } from 'node:events';
import { copyFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSettings } from '../account-qr/shared-web.mjs';
import { readLauncherEnv, sharedApi } from '../check-account.mjs';
import { createCertificates, root, startAccountServer, startProxy } from '../local-tls.mjs';
import { cleanup, launch, scratch, waitFor } from '../processes.mjs';
import { connectPhones } from './usb.mjs';

// The phone uses the signed-in native app. No app token or QR content passes through this driver.
async function run() {
    const home = process.env.LINK_WPF_DIR;
    if (process.platform !== 'win32' || process.argv[2] !== '--launcher-web' || ![4, 5].includes(process.argv.length) ||
        !home || !isAbsolute(home) || process.env.DEBUG || process.env.NODE_DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
        throw new Error('Check the Windows test build, phone serial and TLS settings');
    }
    const builds = fileURLToPath(new URL('../../target/agent012/', import.meta.url));
    const test = join(builds, 'bin/VerifyWpf/debug');
    const Agent = join(builds, 'publish/UneekorLinkAgent.exe');
    const Launcher = join(scratch, 'UneekorLauncher.exe');
    const config = join(scratch, 'agent.json');
    await stat(join(home, 'UneekorLauncher.dll'));
    await stat(Agent);
    await buildSettings(scratch);
    await copyFile(fileURLToPath(new URL('./shared-pc.html', import.meta.url)), join(scratch, 'index.html'));
    for (const file of await readdir(test)) {
        if (/\.(dll|json)$/.test(file)) await copyFile(join(test, file), join(scratch, file));
    }
    await copyFile(join(test, 'VerifyWpf.exe'), Launcher);

    const { local, web } = await readLauncherEnv();
    const { endpoint, key } = sharedApi(local, web);
    await createCertificates();
    const keyFile = join(scratch, 'account.key');
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    // USB reaches the loopback server directly. Only the Windows Agent goes through the TLS proxy.
    const { server, port } = await startAccountServer({ mode: 'shared-pc', endpoint, keyFile, trustProxy: false })
        .finally(() => unlink(keyFile));
    const Origin = await startProxy(port);
    await writeFile(config, JSON.stringify({ Agent, Launcher, Origin, Ca: root, AllowLaunch: false }));
    const env = { LINK_WPF_DIR: home, UNEEKOR_LINK_AGENT_CONFIG: config };
    const agent = launch('Agent', ['--initialize'], env, Agent);
    await waitFor(async () => {
        if (agent.output.error || agent.child.exitCode !== null) throw new Error('Agent failed to initialize');
        return stat(join(scratch, 'pc.dpapi')).catch(() => false);
    }, 'Agent enrollment');
    const disconnect = connectPhones(process.argv.slice(3), port);
    try {
        const host = launch('VerifyWpf', ['--phone'], env, Launcher);
        const closed = once(host.child, 'exit');
        await waitFor(() => {
            if (host.output.error || host.child.exitCode !== null) throw new Error('WPF settings failed to open');
            return host.output.text.includes('QR ready');
        }, 'WPF QR', 35000);
        console.log('Link QA · PC에서 QR 확인 후 휴대폰으로 스캔하세요. 창을 닫으면 시험이 종료됩니다.');
        await Promise.race([closed, once(agent.child, 'exit'), once(server.child, 'exit'),
            once(process, 'SIGINT'), once(process, 'SIGTERM')]);
    } finally {
        disconnect();
    }
}

try {
    await run();
} catch (error) {
    console.error('Phone test stopped:', error.code ?? error.message);
    process.exitCode = 1;
} finally {
    await cleanup();
}
