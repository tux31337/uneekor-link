import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { testAccount } from '../console/account.mjs';
import { publicIPv4 } from '../ip.mjs';
import { page, qrImage, send } from './server.mjs';
import { target, temporary } from './lease.mjs';
import { checkRenewal, idlePort, management, ssh, sshArgs } from './lte.mjs';
import { deployed, startSession } from './deployment.mjs';

export function browserAddress(command, args, ready) {
    return new Promise((resolve, reject) => {
        const child = execFile(command, args, { windowsHide: true, timeout: 30000 }, (error, stdout) => {
            const lines = stdout.trim().split(/\r?\n/);
            const result = /^(\S+) ([1-9]\d{5})$/.exec(lines[1]);
            if (error || lines.length !== 2 || !result) return reject(Error('주소 확인 실패'));
            resolve({ peer: result[1], code: result[2] });
        });
        child.stdin.on('error', () => {});
        createInterface({ input: child.stdout }).once('line', line => {
            const match = /^READY (\d+) ([a-f0-9]{64})$/.exec(line);
            if (match) ready(Number(match[1]), match[2]);
        });
        child.stdin.end(readFileSync(new URL('observe.py', import.meta.url)));
    });
}

async function measure(ready) {
    checkRenewal();
    try {
        return await browserAddress('ssh', [...sshArgs, '-T', 'link-personal',
            'sudo -n timeout -s KILL 18s /usr/bin/python3 -IBu - --browser'], ready);
    } finally {
        ssh('link-personal', idlePort);
    }
}

export function controller({ host, source, device, run, observe = measure, now = Date.now }) {
    let state = { phase: 'ready' };
    let stopped = false;
    let receipt;
    let approved;
    let started;
    const finished = Promise.withResolvers();
    function set(phase, fields = {}) {
        if (phase !== state.phase) console.log('Wireless:', phase);
        state = { phase, ...fields };
    }
    function stop(problem) {
        if (stopped) return;
        stopped = true;
        set('closing', { problem });
    }
    function verify(rules) {
        if (stopped || now() - started > 60000 || now() < started || !rules.has(source + '/32')) {
            throw Error('접근 조건 변경');
        }
    }
    async function interact(pipe, until) {
        const left = Math.min(480000, until - now() - 60000);
        if (left < 30000 || stopped) throw Error('시험 시간 만료');
        const end = now() + left;
        const { invite } = await pipe.request({ host, peer: receipt.peer, device, lifetime: Math.floor(left / 1000) });
        if (!/^[\w-]{43}$/.test(invite)) throw Error('초대 발급 실패');
        const qr = await qrImage('https://' + host + '/phone/#' + invite);
        if (stopped) return;
        const timeout = Math.min(end, now() + 115000);
        set('invite', { qr, until: timeout });
        while (!stopped && now() < state.until) {
            const action = approved ? { approve: approved } : 'status';
            approved = undefined;
            const status = await pipe.request(action);
            if (stopped) break;
            if (status.approved) {
                approved = undefined;
                set('live', { until: end, id: status.id });
            }
            else if (status.code) set('approval', { code: status.code, until: timeout });
            await delay(400);
        }
        stop();
    }
    async function begin() {
        let canRetry = true;
        try {
            receipt = await observe((port, nonce) => {
                if (port !== 80) return;
                started = now();
                qrImage('http://' + host + '/' + nonce).then(qr => {
                    if (state.phase === 'starting') set('address', { qr, until: started + 15000 });
                }).catch(() => stop('QR 생성 실패'));
            });
            if (state.phase !== 'address' || !publicIPv4(receipt.peer)
                || [source, host].includes(receipt.peer)) throw Error('주소 확인 실패');
            set('verify', { until: started + 35000 });
            while (state.phase === 'verify' && now() < state.until) await delay(100);
            if (stopped) return;
            if (state.phase !== 'setting') throw Error('확인 시간 만료');
            canRetry = false;
            await run(receipt.peer, verify, interact);
        } catch (error) {
            console.error('Failed during', state.phase, error.cmd ? 'external process' : error.name);
            if (canRetry && !stopped) {
                set('ready', { problem: 'LTE 주소를 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시작하세요.' });
                return;
            }
            stop('시험을 완료하지 못했습니다. PC 터미널에서 원복 결과를 확인하세요.');
            process.exitCode = 1;
        } finally {
            if (!canRetry || stopped) {
                set('done', { problem: state.problem });
                finished.resolve();
            }
        }
    }
    const pc = page('wireless', (headers, port) => {
        const host = '127.0.0.1:' + port;
        return headers.host === host && !headers['x-forwarded-for'] && !headers['x-forwarded-proto'] && 'http://' + host;
    }, async (req, res, body) => {
        const phase = state.phase;
        if (req.url === '/start' && phase === 'ready') {
            set('starting');
            void begin();
        } else if (req.url === '/verify' && phase === 'verify' && now() < state.until) {
            if (body.code !== receipt.code) stop('번호가 달라서 접근을 허용하지 않았습니다.');
            else set('setting');
        } else if (req.url === '/approve' && phase === 'approval' && now() < state.until && state.code === body.code) {
            approved = body.code;
        } else if (req.url === '/stop') {
            stop();
            if (phase === 'ready') finished.resolve();
        } else if (req.url !== '/status') return send(res, 409);
        const { phase: current, code, problem, qr, until, id } = state;
        send(res, 200, { phase: current, device, code, problem, qr, id, remaining: Math.max(0, (until || 0) - now()) });
    });
    return { pc, done: finished.promise, cancel() {
        if (state.phase === 'ready') finished.resolve();
        stop();
    } };
}

export async function wirelessTrial(host, source, { client, origin }, requestedId) {
    if (origin !== 'https://' + host) throw Error('AWS 대상 불일치');
    const snapshot = await client.devices();
    const online = snapshot.devices.filter(d => d.mode === 'launcher' && d.online);
    const device = requestedId || (online.length === 1 && online[0].id);
    if (!device || !online.some(d => d.id === device)) {
        throw Error('온라인 런처의 LINK_LAUNCHER_ID를 확인하세요.');
    }
    const trial = controller({ host, source, device, async run(peer, verify, interact) {
        try {
            await temporary(host, peer, until => deployed(async name => {
                const pipe = startSession(name);
                try { await interact(pipe, until); } finally { pipe.close(); }
            }), verify);
        } finally {
            if (await management(host) !== source) throw Error('관리망 변경');
            ssh('link-personal', idlePort);
            const result = await fetch(origin + '/phone/', { redirect: 'error', signal: AbortSignal.timeout(8000) });
            await result.body?.cancel();
            if (result.status !== 404) throw Error('시험 경로 원복 미확인');
            console.log('기존 규칙, 관리망 HTTPS 및 80번 수신 종료 확인');
        }
    } });
    trial.pc.listen(8792, '127.0.0.1');
    await once(trial.pc, 'listening');
    console.log('PC 승인 화면 http://127.0.0.1:8792/ · 대상 ID를 확인하고 휴대폰은 USB 없이 LTE로 연결하세요.');
    return trial;
}

async function main() {
    if (process.argv.length !== 3 || process.argv[2] !== '--personal') throw Error('실행 옵션 확인 필요');
    const host = target();
    const trial = await wirelessTrial(host, await management(host), await testAccount(), process.env.LINK_LAUNCHER_ID);
    process.on('SIGINT', trial.cancel);
    process.on('SIGTERM', trial.cancel);
    await trial.done;
    await delay(2000);
    trial.pc.close();
    if (process.exitCode) console.error('시험 실패. 방화벽 회수 기록과 프록시 원복을 확인하세요.');
}

if (import.meta.main) main().catch(error => {
    console.error(error.cmd ? 'AWS와 SSH 접근 상태를 확인하세요.' : error.message);
    process.exitCode = 1;
});
