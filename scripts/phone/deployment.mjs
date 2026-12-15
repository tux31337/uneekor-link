import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { sshArgs } from './lte.mjs';

const file = name => readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const original = file('../../deploy/personal/Caddyfile');
const originalHash = createHash('sha256').update(original).digest('hex');
const upstream = '\treverse_proxy 127.0.0.1:8787';
export const caddy = original.replace(upstream, [
    '\thandle_path /phone/* {',
    '\t\treverse_proxy 127.0.0.1:8791',
    '\t}',
    '\thandle {',
    '\t' + upstream,
    '\t}',
].join('\n'));
if (original === caddy) throw Error('프록시 경로 확인 필요');

function remote(command, input) {
    return execFileSync('ssh', [...sshArgs, '-T', 'link-personal', command],
        { timeout: 45000, encoding: 'utf8', stdio: 'pipe', windowsHide: true, input });
}

export async function deployed(run) {
    const name = 'link-phone-' + randomBytes(16).toString('hex');
    const dir = '/run/' + name;
    const files = ['proxy.sh', 'direct.py', 'phone.html', 'phone.js', 'common.js', 'style.css', 'Caddyfile'];
    const input = ['set -euo pipefail', 'umask 022', 'mkdir ' + dir, 'cd ' + dir];
    for (const filename of files) {
        const contents = filename === 'Caddyfile' ? caddy : file(filename);
        input.push("printf '%s' '" + Buffer.from(contents).toString('base64') + "' | base64 -d > " + filename);
    }
    input.push('bash ./proxy.sh install ' + originalHash);
    try {
        remote('sudo -n bash -s', input.join('\n') + '\n');
        return await run(name);
    } finally {
        // The separately scheduled timer remains active if the management connection fails.
        remote('sudo -n bash ' + dir + '/proxy.sh restore');
        console.log('임시 시험 경로 및 프로세스 정리 완료');
    }
}

export function controlPipe(child) {
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.stdin.on('error', () => {});
    child.on('error', () => child.stdout.destroy());
    let tail = Promise.resolve();
    function request(data) {
        const reply = tail.then(async () => {
            const timeout = setTimeout(() => child.kill(), 12000);
            try {
                child.stdin.write(JSON.stringify(data) + '\n');
                const line = await lines.next();
                if (line.done) throw Error('시험 세션 종료');
                return JSON.parse(line.value);
            } finally {
                clearTimeout(timeout);
            }
        });
        tail = reply.catch(() => {});
        return reply;
    }
    return { request, close: () => child.stdin.end('"stop"\n') };
}

export function startSession(name) {
    if (!/^link-phone-[0-9a-f]{32}$/.test(name)) throw Error('시험 ID 오류');
    const command = 'sudo -n systemd-run --quiet --collect --wait --pipe --unit=' + name +
        ' -p DynamicUser=yes -p NoNewPrivileges=yes -p PrivateTmp=yes -p RuntimeMaxSec=510s' +
        ' -p LoadCredential=account:/etc/link-personal/test.env /usr/bin/python3 -IBu /run/' + name + '/direct.py';
    return controlPipe(spawn('ssh', [...sshArgs, '-T', 'link-personal', command],
        { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }));
}
