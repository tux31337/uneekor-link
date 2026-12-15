import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { cleanup, launch, scratch, stop } from '../processes.mjs';
import { testAccount } from './account.mjs';

const mode = process.argv[2];
const launcher = mode === 'launcher';
const name = (launcher ? 'CSharp-' : 'Sim-') + randomUUID().slice(0, 6);
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });

async function register(origin) {
    async function post(path, body) {
        return fetch(origin + '/v1/pairings' + path, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
    }
    const start = Date.now();
    const response = await post('', { name, mode });
    if (response.status !== 200) throw new Error('pairing');
    const { code, secret, expires_in } = await response.json();
    const deadline = start + expires_in * 1000;
    console.log('5분 안에 로컬 페이지에서 승인하세요. PC 이름 %s / 등록 코드 %s', name, code);
    let seconds = 3;
    while (!stopping && Date.now() + seconds * 1000 < deadline) {
        await delay(seconds * 1000);
        if (stopping) return;
        const exchange = await post('/exchange', { secret });
        if (exchange.status === 201) return exchange.json();
        await exchange.body?.cancel();
        if (![202, 429, 503].includes(exchange.status)) throw new Error('exchange');
        seconds = Math.max(3, Number(exchange.headers.get('retry-after')) || 0);
    }
    if (!stopping) throw new Error('expired');
}

async function run() {
    const binary = fileURLToPath(new URL(launcher ? '../../target/dotnet/bin/Launcher/debug/Launcher.dll'
        : '../../target/debug/link-windows-agent' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
    await access(binary);
    const { origin, client } = await testAccount();
    await client.devices(); // Verify cleanup credentials before creating a temporary PC.
    const registration = await register(origin);
    if (!registration) return;
    const { device_id, agent_token } = registration;
    try {
        console.log('임시 기기 %s · Ctrl+C 또는 10분 후 등록 해제', device_id);
        const { child, output } = launch(mode, launcher ? [binary] : ['--simulate'], {
            LINK_DEVICE_ID: device_id, LINK_AGENT_TOKEN: agent_token, LINK_ORIGIN: origin,
            LINK_AGENT_DB: join(scratch, 'agent.sqlite3'), LINK_JOURNAL_DIR: scratch,
        }, launcher ? 'dotnet' : binary);
        const deadline = Date.now() + 600000;
        let ack;
        while (!stopping && Date.now() < deadline) {
            if (output.error || child.exitCode !== null) throw new Error('agent');
            if (!ack && output.text.includes(launcher ? 'Received launcher.open' : 'Simulator recorded ')) {
                const id = /Server acknowledged "?([a-f0-9-]{36})/.exec(output.text)?.[1];
                if (id) {
                    const result = await client.command(id);
                    if (result.device_id !== device_id) throw new Error('target');
                    console.log('launcher.open 수신 및 서버 저장 확인', id, result.state, result.outcome, result.observed_at_ms);
                    ack = Date.now();
                }
            }
            if (ack && process.argv.includes('--once') && Date.now() - ack > 45000) break;
            await delay(250);
        }
        await stop(child);
        if (process.argv.includes('--once') && !ack) throw new Error('no result');
    } finally {
        try {
            await client.revokeDevice(device_id);
            if ((await client.devices()).devices.some(pc => pc.id === device_id)) throw new Error('registered');
            console.log('임시 등록 해제 확인', device_id);
        } catch {
            console.error('임시 기기 등록 해제를 확인하세요.', device_id);
            process.exitCode = 1;
        }
    }
}

try {
    if (!['launcher', 'simulator'].includes(mode)) {
        console.error('node scripts/console/test-pc.mjs simulator|launcher [--personal] [--once]');
        process.exitCode = 1;
    } else {
        await run();
    }
} catch {
    console.error('시험 실패. 예제 빌드, 서버 연결, 계정 자격과 승인 기한을 확인하세요.');
    process.exitCode = 1;
} finally {
    await cleanup();
}
