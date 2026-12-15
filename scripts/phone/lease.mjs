import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { firewall, personalPorts, personalServerIP, publicIPv4, requireKey } from '../ip.mjs';

const directory = join(homedir(), '.ssh', 'uneekor-link-test');
const pending = join(directory, 'phone-443.dpapi');
const readPorts = () => personalPorts('get-instance-port-states').portStates;
const wait = () => delay(1500);

export function plan(server, phone, ports, now = Date.now()) {
    if (!publicIPv4(phone) || !publicIPv4(server) || phone === server) throw Error('공인 IPv4 확인 실패');
    const before = firewall(ports);
    const cidr = phone + '/32';
    if (before[443].has(cidr)) throw Error('이미 허용된 주소입니다.');
    if (before[22].size !== 1 || !before[22].isSubsetOf(before[443])) throw Error('관리망 규칙 확인 실패');
    return { server, cidr, ports, id: randomUUID(), owner: process.pid, until: now + 600000 };
}

function matches(record, ports, opened) {
    const expected = firewall(record.ports);
    if (opened) expected[443].add(record.cidr);
    const actual = firewall(ports);
    return [22, 80, 443].every(port => expected[port].size === actual[port].size &&
        expected[port].isSubsetOf(actual[port]));
}

export async function change(record, open, read, write, pause = wait, beforeOpen) {
    const initial = read();
    if (open && (!matches(record, initial, false) || Date.now() >= record.until)) {
        throw Error('추가 전 원본 규칙 또는 기한 변경');
    }
    // If another rule changes during the trial, still remove only our exact source.
    const present = initial.some(p => p.protocol === 'tcp' && p.fromPort === 443 &&
        p.toPort === 443 && p.cidrs?.includes(record.cidr));
    if (open || present) {
        // A failed LTE check must never be treated as a lost AWS write response.
        if (open) beforeOpen?.();
        try { write(open, record.cidr, record.id); } catch { /* Reconcile an ambiguous CLI result by reading AWS. */ }
    }
    for (let i = 0; i < 6; i++) {
        if (i) await pause();
        if (matches(record, read(), open)) return;
    }
    throw Error(open ? '임시 443 추가 미확인' : '방화벽 원복 미확인');
}

function requestFile(id, open) {
    return join(directory, 'phone-' + id + (open ? '-open' : '-close') + '.json');
}

function mutate(open, cidr, id) {
    // Keep the phone address out of process arguments, including AWS CLI arguments.
    const file = requestFile(id, open);
    writeFileSync(file, JSON.stringify({ portInfo: {
        protocol: 'tcp', fromPort: 443, toPort: 443, cidrs: [cidr],
    } }), { flag: 'wx' });
    try {
        personalPorts(open ? 'open-instance-public-ports' : 'close-instance-public-ports',
            '--cli-input-json', 'file://' + file);
    } finally {
        unlinkSync(file);
    }
}

function dpapi(input, protect) {
    const source = 'Add-Type -AssemblyName System.Security; $ErrorActionPreference="Stop"; ' +
        '$b=[Convert]::FromBase64String([Console]::ReadLine()); ' +
        '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' +
        (protect ? 'Protect' : 'Unprotect') + '($b,$null,"CurrentUser"))';
    return Buffer.from(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', source],
        { windowsHide: true, input: input.toString('base64') + '\n', encoding: 'utf8', stdio: 'pipe' }).trim(), 'base64');
}

function load() {
    const record = JSON.parse(dpapi(readFileSync(pending), false));
    const validated = plan(record.server, record.cidr.slice(0, -3), record.ports);
    if (validated.cidr !== record.cidr || !/^[a-f0-9-]{36}$/.test(record.id)) throw Error('복구 기록 오류');
    return record;
}

export function target() {
    requireKey(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
    return personalServerIP();
}

export async function recover(record = load()) {
    if (target() !== record.server || load().id !== record.id) throw Error('회수 대상 불일치');
    // A killed parent may have left the CLI input in the private directory.
    for (const open of [true, false]) {
        const file = requestFile(record.id, open);
        if (existsSync(file)) unlinkSync(file);
    }
    await change(record, false, readPorts, mutate);
    if (load().id !== record.id) throw Error('복구 기록 변경');
    renameSync(pending, join(directory, 'phone-closed-' + record.id + '.dpapi'));
}

export function due(record, alive, now = Date.now()) {
    return now >= record.until || !alive;
}

async function guard() {
    const record = load();
    const ready = pending + '.' + record.id;
    writeFileSync(ready, '', { flag: 'wx' });
    while (existsSync(pending)) {
        let alive = true;
        try { process.kill(record.owner, 0); } catch { alive = false; }
        if (due(record, alive)) {
            // An interrupted CLI call may still be applying the rule.
            if (!alive) await delay(35000);
            for (let i = 0; i < 6 && existsSync(pending); i++) {
                try { await recover(record); return; } catch { await delay(5000); }
            }
            return;
        }
        await delay(1000);
    }
}

export async function withAccess(record, open, run, close) {
    try {
        await open(record);
        return await run(record.until);
    } finally {
        await close(record);
    }
}

export async function temporary(server, phone, run, beforeOpen) {
    if (target() !== server) throw Error('대상 변경');
    const record = plan(server, phone, readPorts());
    const rules = firewall(record.ports);
    if (rules[443].size !== 1) throw Error('기존 443 예외 확인 필요');
    writeFileSync(pending, dpapi(Buffer.from(JSON.stringify(record)), true), { flag: 'wx', flush: true });
    const ready = pending + '.' + record.id;
    return withAccess(record, async () => {
        const child = spawn(process.execPath, [import.meta.filename, 'guard'],
            { windowsHide: true, stdio: 'ignore', detached: true });
        child.unref();
        for (let i = 0; i < 60 && !existsSync(ready); i++) await delay(200);
        if (!existsSync(ready) || child.exitCode !== null) throw Error('독립 회수 준비 실패');
        unlinkSync(ready);
        await change(record, true, readPorts, mutate, wait, () => beforeOpen(rules[22]));
        console.log('AWS 443 +1 /32 verified, all other rules unchanged');
    }, run, async () => {
        if (existsSync(pending)) await recover(record);
        console.log('Original firewall verified');
    });
}

if (import.meta.main) {
    if (process.argv[2] === 'guard') await guard();
    else if (process.argv[2] === 'recover') await recover();
    else throw Error('복구 명령은 recover 입니다.');
}
