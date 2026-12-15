import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { firewall, personalPorts, publicIPv4 } from '../ip.mjs';
import { target, temporary } from './lease.mjs';

const exec = (command, args, input) => execFileSync(command, args, {
    input, timeout: 25000, windowsHide: true, stdio: 'pipe', encoding: 'utf8',
}).trim();
const adb = (...args) => exec('adb', ['-d', ...args]);
const shell = (...args) => adb('shell', ...args);
const jar = '/data/local/tmp/link-lte007.jar';
const probeArgs = ['CLASSPATH=' + jar, 'app_process', '/system/bin', 'LteProbe'];
const probe = (...args) => shell(...probeArgs, ...args);
export const sshArgs = ['-F', join(homedir(), '.ssh', 'uneekor-link-test', 'config'),
    '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-o', 'ControlPath=none'];

export const ssh = (...args) => exec('ssh', [...sshArgs, ...args]);

export async function management(ip) {
    const config = ssh('-G', 'link-personal').split(/\r?\n/);
    if (!['hostname ' + ip, 'user ubuntu', 'port 22'].every(line => config.includes(line))) throw Error('SSH 대상 불일치');
    const [source, address] = ssh('link-personal',
        'echo "$SSH_CONNECTION" | cut -d" " -f1; sudo cat /etc/link-personal/address.env').split(/\r?\n/);
    const rules = firewall(personalPorts('get-instance-port-states').portStates);
    if (address !== 'LINK_IP=' + ip || rules[22].size !== 1 || rules[443].size !== 1 ||
        !rules[22].has(source + '/32') || !rules[443].has(source + '/32')) throw Error('관리망 규칙 불일치');
    for (const [path, status] of [['/healthz', 204], ['/v1/devices', 401]]) {
        const res = await fetch('https://' + ip + path, {
            headers: { Connection: 'close' }, redirect: 'error', signal: AbortSignal.timeout(8000),
        });
        if (res.status !== status) throw Error('관리망 HTTPS 오류');
        await res.body?.cancel();
    }
    console.log('Management SSH, host, rules, TLS, 204/401 OK');
    return source;
}

export const idlePort = 'listeners=$(ss -H -ltn "sport = :80") && test -z "$listeners"';

export function checkRenewal() {
    // Never take the HTTP-01 port near expiry or during a recent ACME attempt.
    try {
        ssh('link-personal', [
            'systemctl is-active --quiet link-proxy',
            'openssl s_client -connect 127.0.0.1:443 </dev/null 2>/dev/null | openssl x509 -noout -checkend 172800',
            'logs=$(sudo -n journalctl -u link-proxy --since "10 minutes ago" --no-pager -q)',
            '! echo "$logs" | grep -Eiq "acme|challenge|renew|obtaining certificate"',
            idlePort,
        ].join(' && '));
    } catch {
        throw Error('프록시·인증서 갱신 또는 TCP 80 사용 여부 확인 필요. 수신을 시작하지 않았습니다.');
    }
}

export function observe(command, args, send) {
    const source = readFileSync(new URL('./observe.py', import.meta.url), 'utf8');
    return new Promise((resolve, reject) => {
        let reply;
        const child = execFile(command, args, { windowsHide: true, timeout: 30000 }, async (error, output) => {
            const lines = output.trim().split(/\r?\n/);
            const receipt = await reply;
            const result = /^(\S+) ([0-9a-f]{64})$/.exec(lines[1]);
            if (error || !receipt || lines.length !== 2) reject(Error('일회성 수신 또는 전송 실패'));
            else if (lines[1] === 'TIMEOUT') reject(Error('일회성 확인값 수신 시간 초과'));
            else if (!result || result[2] !== receipt) reject(Error('휴대폰과 SSH 수신 확인값 불일치'));
            else resolve(result[1]);
        });
        // Wait for the remote process to close even if the phone fails to send.
        child.stdin.on('error', () => {});
        createInterface({ input: child.stdout }).once('line', line => {
            const ready = /^READY (\d+) ([0-9a-f]{64})$/.exec(line);
            if (!ready) return;
            reply = Promise.resolve().then(() => send(ready[2], Number(ready[1]))).catch(() => null);
        });
        child.stdin.end(source);
    });
}

function requireMobileIP(ip, server, managementIP) {
    if (!publicIPv4(ip) || ip === server || ip === managementIP) {
        throw Error('대조할 LTE 출구 주소 미확인');
    }
}

export function compareSource(phone, observed, server, managementIP) {
    requireMobileIP(phone, server, managementIP);
    requireMobileIP(observed, server, managementIP);
    return phone === observed ? '일치' : '불일치';
}

async function compare(server, phone, source) {
    requireMobileIP(phone, server, source);
    samePhone(phone);
    checkRenewal();
    try {
        const observed = await observe('ssh', [...sshArgs, '-T', 'link-personal',
            'sudo -n timeout -s KILL 18s /usr/bin/python3 -IBu - --compare'], (nonce, port) => {
            if (port !== 80) throw Error('수신 포트 불일치');
            return exec('adb', ['-d', 'shell', '-T', ...probeArgs, server, 'compare'], nonce + '\n');
        });
        samePhone(phone);
        console.log('LTE IP 조회와 대상 TCP 80 출구 주소:', compareSource(phone, observed, server, source));
        return observed;
    } finally {
        try { ssh('link-personal', idlePort); } catch { throw Error('TCP 80 수신 종료 미확인'); }
        console.log('TCP 80 listener absent');
    }
}

function mobile() {
    const net = shell('dumpsys', 'connectivity');
    const id = net.match(/Active default network: (\d+)/)?.[1];
    const active = net.split('\n').find(line => line.includes('NetworkAgentInfo{network{' + id + '}'));
    return !!active?.includes('MOBILE[LTE] CONNECTED') && !net.includes('VPN CONNECTED') &&
        shell('settings', 'get', 'global', 'wifi_on') === '0' &&
        !/rndis|ncm/.test(shell('getprop', 'sys.usb.config')) &&
        !/ - TetheredState/.test(shell('dumpsys', 'tethering')) && !adb('reverse', '--list');
}

function samePhone(ip) {
    if (!mobile() || probe() !== ip) throw Error('LTE 출구 주소 또는 연결 상태 변경');
}

async function blocked(server, phone) {
    samePhone(phone);
    if (probe(server) !== 'TCP_TIMEOUT') throw Error('휴대폰 TCP 차단 미확인');
    samePhone(phone);
    console.log('LTE lookup unchanged, fresh TCP 443 timed out');
}

export async function observedAccess(server, phone, source, run, {
    measure = compare, grant = temporary, check = samePhone, now = Date.now,
} = {}) {
    const started = now();
    const observed = await measure(server, phone, source);
    requireMobileIP(observed, server, source);
    const verify = (managementRules) => {
        if (managementRules && !managementRules.has(source + '/32')) throw Error('관리망 변경');
        check(phone);
        const age = now() - started;
        if (age < 0 || age > 60000) throw Error('출구 주소 관찰 기한 만료');
    };
    verify();
    return grant(server, observed, run, verify);
}

async function trial(mode) {
    const server = target();
    const source = await management(server);
    const wifi = shell('settings', 'get', 'global', 'wifi_on');
    if (!['0', '1'].includes(wifi) || adb('reverse', '--list')) throw Error('Wi-Fi 또는 USB 중계 확인 필요');
    try {
        if (wifi === '1') shell('svc', 'wifi', 'disable');
        for (let i = 0; i < 10 && !mobile(); i++) await delay(1000);
        if (!mobile()) throw Error('휴대폰 LTE 기본 경로 미확인');
        const phone = probe();
        if (!publicIPv4(phone)) throw Error('휴대폰 IPv4 미확인');
        if (mode === '--compare') {
            await compare(server, phone, source);
            return;
        }
        await blocked(server, phone);
        try {
            await observedAccess(server, phone, source, async () => {
                const end = Date.now() + 75000;
                for (;;) {
                    samePhone(phone);
                    const result = probe(server);
                    console.log('Android probe:', result);
                    if (result === '204 401') break;
                    if (result !== 'TCP_TIMEOUT' || Date.now() > end) throw Error('Android HTTPS 응답 불일치');
                    await delay(4000);
                }
                samePhone(phone);
                console.log('Android LTE direct TLS 204/401 OK');
            });
        } finally {
            try { await management(server); } finally { await blocked(server, phone); }
        }
    } finally {
        if (wifi === '1') shell('svc', 'wifi', 'enable');
        for (let i = 0; i < 10 && shell('settings', 'get', 'global', 'wifi_on') !== wifi; i++) await delay(500);
        if (shell('settings', 'get', 'global', 'wifi_on') !== wifi) throw Error('Wi-Fi 설정 복구 미확인');
        console.log('Wi-Fi setting restored');
        if (mode === '--compare' && await management(server) !== source) throw Error('관리망 변경');
    }
}

async function run() {
    const mode = process.argv[2];
    if (process.argv.length !== 3 || !['--observed', '--compare'].includes(mode)) {
        throw Error('사용법: node scripts/phone/lte.mjs --compare 또는 --observed');
    }
    const local = 'target/lte007/probe.jar';
    const expected = createHash('sha256').update(readFileSync(local)).digest('hex');
    const matches = () => shell('sha256sum', jar).split(' ')[0] === expected;
    shell('test', '!', '-e', jar);
    adb('push', local, jar);
    try {
        shell('chmod', '444', jar);
        if (!matches()) throw Error('휴대폰 검사 파일 불일치');
        await trial(mode);
    } finally {
        if (matches()) shell('unlink', jar);
    }
}

if (import.meta.main) {
    run().catch(error => {
        console.error(error.cmd ? '외부 도구 실행 실패' : error.message);
        process.exitCode = 1;
    });
}
