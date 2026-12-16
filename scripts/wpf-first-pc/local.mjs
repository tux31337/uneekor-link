import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { readLauncherEnv, sharedApi } from '../check-account.mjs';
import { createCertificates, root, startAccountServer, startProxy } from '../local-tls.mjs';
import { cleanup, scratch } from '../processes.mjs';

// Use a separate entry point so a smoke-test flag can never select real accounts.
export async function startFirstPc() {
    if (process.env.DEBUG || process.env.NODE_DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
        throw new Error('디버그 출력과 TLS 검증 우회 설정을 해제하세요.');
    }
    const { local, web } = await readLauncherEnv();
    const { endpoint, key } = sharedApi(local, web);
    await createCertificates();
    const keyFile = join(scratch, 'account.key');
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    // The server reads its key before binding. Remove the copy before starting the proxy.
    const { port } = await startAccountServer({ mode: 'first-pc', endpoint, keyFile })
        .finally(() => unlink(keyFile));
    return {
        UNEEKOR_LINK_FIRST_PC_ORIGIN: await startProxy(port),
        UNEEKOR_LINK_FIRST_PC_CA: root,
    };
}

if (import.meta.main) {
    const controller = process.argv[3] === '--controller';
    const input = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(15 * 60_000)]);
    if (!controller) input.once('line', () => stop.abort());
    input.once('close', () => stop.abort());
    process.once('SIGINT', () => stop.abort());
    process.once('SIGTERM', () => stop.abort());
    try {
        if (process.argv.length !== (controller ? 4 : 3) || process.argv[2] !== '--launcher-web') {
            throw new Error('사용법 node scripts/wpf-first-pc/local.mjs --launcher-web [--controller]');
        }
        if (controller && (process.platform !== 'win32' || !process.stdin.isTTY || !process.stdout.isTTY)) {
            throw new Error('제어 시험은 Windows 대화형 터미널에서 실행하세요.');
        }
        const env = await startFirstPc();
        if (!signal.aborted) {
            console.log('공유 계정 API · 첫 등록 전용 로컬 서버 · 15분 제한');
            console.log('Debug 런처 전용 PowerShell에만 다음 두 줄을 설정하세요.');
            for (const [name, value] of Object.entries(env)) {
                console.log("$env:%s = '%s'", name, value.replaceAll("'", "''"));
            }
            if (controller) {
                const { runController } = await import('./controller.mjs');
                await runController(env.UNEEKOR_LINK_FIRST_PC_ORIGIN, input, signal);
            } else {
                console.log('Enter를 누르면 종료합니다.');
                await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
            }
        }
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        input.close();
        await cleanup();
    }
}
