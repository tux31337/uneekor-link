import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { personalServerIP } from '../ip.mjs';

function ssh(...args) {
    try {
        return execFileSync('ssh', [
            '-F', join(homedir(), '.ssh', 'uneekor-link-test', 'config'),
            '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', ...args,
        ], { encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch {
        throw new Error('테스트 서버 SSH 연결과 전용 키를 확인하세요.');
    }
}

async function personalAccount() {
    const ip = personalServerIP();
    const target = ssh('-G', 'link-personal').split(/\r?\n/);
    if (!['hostname ' + ip, 'user ubuntu', 'port 22'].every(line => target.includes(line))) {
        throw new Error('SSH 대상이 개인 테스트 서버와 다릅니다.');
    }
    const origin = 'https://' + ip;
    const health = await fetch(origin + '/healthz', {
        redirect: 'error', signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (health?.status !== 204) throw new Error('테스트 서버의 HTTPS 상태와 허용망을 확인하세요.');
    const access_token = ssh('link-personal', 'sudo sed -n s/^TEST_ACCESS_TOKEN=//p /etc/link-personal/test.env');
    const client_id = ssh('link-personal', 'sudo sed -n s/^TEST_CLIENT_ID=//p /etc/link-personal/test.env');
    if (!/^[a-f0-9]{64}$/.test(access_token) || !/^[a-f0-9]{32}$/.test(client_id)) {
        throw new Error('모의 계정 인증 정보를 확인하세요.');
    }
    return { origin, access_token, client_id };
}

export async function testAccount() {
    const { origin, access_token, client_id } = process.argv.includes('--personal') ? await personalAccount() : {
        origin: process.env.LINK_ORIGIN, access_token: process.env.LINK_ACCESS_TOKEN, client_id: process.env.LINK_CLIENT_ID,
    };
    if (!origin?.startsWith('https://') || !access_token || !client_id) {
        throw new Error('테스트 계정 환경 변수를 설정하거나 --personal 옵션을 사용하세요.');
    }
    try {
        return { origin: new URL(origin).origin, client: createLinkClient(origin, () => ({ access_token, client_id })) };
    } catch {
        throw new Error('LINK_ORIGIN에 HTTPS 서버 주소만 지정하세요.');
    }
}
