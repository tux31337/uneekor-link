import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { withAccountSession } from '../account-qr/session.mjs';
import { accountUrl, validHeader } from '../launcher-api.mjs';

// Use a separate interactive console. Neither input is a CLI argument, an environment variable or a file.
async function signInFields() {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Use an interactive console for sign-in');
    let hidden = false;
    const output = new Writable({
        write(data, _encoding, done) {
            if (!hidden) process.stdout.write(data);
            done();
        },
    });
    const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
    const stop = new AbortController();
    prompt.once('SIGINT', () => stop.abort());
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(600000)]);
    try {
        process.title = 'Uneekor Link 015 - SDK login';
        console.log('\nUneekor Link 015   |   개발용 SDK 로그인\n');
        console.log('아이디와 비밀번호는 https://api-v2.golfsvc.com/v2/accounts/authorize 로만 보냅니다.');
        console.log('개인 AWS 서울 Link는 이 검증 세션의 액세스 토큰과 단말 ID로 계정을 확인합니다.');
        console.log('이메일은 이 창에서만 확인할 수 있습니다. 비밀번호는 표시하지 않습니다.');
        console.log('취소하려면 Ctrl+C를 누르세요.\n');
        let email;
        do {
            email = (await prompt.question('Uneekor 이메일  ', { signal })).trim().toLowerCase();
            if (!email) throw Error('Empty sign-in');
            if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) break;
            console.log('전체 이메일 주소로 입력해 주세요.');
        } while (true);
        hidden = true;
        process.stdout.write('비밀번호 입력 후 Enter  ');
        const password = await prompt.question('', { signal });
        if (!password) throw Error('Empty sign-in');
        return { email, password };
    } catch {
        throw Error('PC 로그인을 취소했거나 입력 시간이 지났습니다.');
    } finally {
        prompt.close();
        process.stdout.write('\n');
    }
}

export async function authorize(settings, clientId, fields = signInFields) {
    if (settings.endpoint !== accountUrl || !validHeader(settings.key, 8192)) throw Error('Check the company login endpoint');
    const { email, password } = await fields();
    const body = new FormData();
    body.set('email', email);
    body.set('password', password);
    body.set('remember', 'false');
    body.set('client_id', clientId);
    const response = await fetch(new URL('authorize', accountUrl), {
        method: 'POST', body, headers: { 'Api-Key': settings.key, 'Client-Id': clientId },
        redirect: 'error', signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!response) throw Error('회사 로그인 API에 연결하지 못했습니다.');
    const json = await response.json().catch(() => null);
    if (!response.ok || json?.result !== 'ok' || !json.data) {
        const key = json?.data?.errors?.key;
        const known = ['error-user-not-found-or-wrong-endpoint', 'error-incorrect-user-or-password',
            'error-need-login-provider', 'error-email-not-verified', 'error-old-myuneekor-account-exists'];
        throw Error('회사 로그인 거절 HTTP ' + response.status + (known.includes(key) ? ' ' + key : ''));
    }
    const { client_id, access_token, refresh_token, account_uid } = json.data;
    return { client_id, access_token, refresh_token, account_uid };
}

export async function withDesktopLogin(settings, use, log = console.log) {
    const clientId = randomUUID();
    const payload = await authorize(settings, clientId);
    console.log('검증을 진행하고 있습니다. 로그아웃이 끝날 때까지 이 창을 닫지 마세요.');
    await withAccountSession(settings, clientId, payload, use, log);
}
