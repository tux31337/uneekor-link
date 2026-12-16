import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publicIPv4 } from '../ip.mjs';
import { assets, output } from './build.mjs';

const state = new URL('../../state/docs-aws/', import.meta.url);
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function officeAddress(text) {
    const candidates = text.split(/\r?\n/).map(line => line.trim()).filter(line => /^\d+\./.test(line));
    if (candidates.length !== 1 || !candidates[0].endsWith('/32') || !publicIPv4(candidates[0].slice(0, -3))) {
        throw new Error('허용할 공인 IPv4 한 개만 /32로 지정하세요.');
    }
    return candidates[0];
}

export function parameters(text, access, email) {
    if (!['closed', 'office'].includes(access)) throw new Error('지원하지 않는 접근 설정입니다.');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('비용 알림 수신처를 확인하세요.');
    return [
        // The closed stack uses an empty WAF set and never needs the office address.
        { ParameterKey: 'OfficeIpv4', ParameterValue: access === 'closed' ? '192.0.2.1/32' : officeAddress(text) },
        { ParameterKey: 'Access', ParameterValue: access },
        ...(email ? [{ ParameterKey: 'AlertEmail', ParameterValue: email }] : []),
    ];
}

export async function verify(domain, access, request = fetch, directory = output) {
    if (!/^d[a-z0-9]+\.cloudfront\.net$/.test(domain)) throw new Error('문서 스택의 CloudFront 도메인을 확인하세요.');
    if (!['office', 'blocked'].includes(access)) throw new Error('검증할 접근 상태를 확인하세요.');
    for (const path of ['', ...assets, 'http.html?op=sendCommand']) {
        const url = 'https://' + domain + '/' + path;
        const options = { redirect: 'error', signal: AbortSignal.timeout(15000) };
        const response = await request(url, options);
        if (access === 'blocked') {
            await response.body?.cancel();
            if (response.status !== 403) throw new Error('차단 응답 불일치. /' + path);
            continue;
        }
        const file = path.split('?')[0] || 'index.html';
        if (response.status !== 200 || response.headers.has('www-authenticate')
            || !response.headers.get('cache-control')?.includes('no-store')
            || !response.headers.get('content-security-policy')?.includes("connect-src 'none'")
            || sha256(new Uint8Array(await response.arrayBuffer())) !== sha256(readFileSync(join(directory, file)))) {
            throw new Error('문서 응답, 보안 헤더 또는 파일 내용 불일치. /' + path);
        }
    }
}

if (import.meta.main) {
    const [, , action = 'check', domain] = process.argv;
    if (action === 'verify' || action === 'blocked') {
        await verify(domain, action === 'verify' ? 'office' : 'blocked');
        console.log(action === 'verify' ? '허용 IP에서 로그인 없이 모든 파일 대조 통과.' : '모든 경로 403 확인.');
    } else {
        const text = action === 'closed' ? '' : readFileSync(new URL('office-ip.txt', state), 'utf8');
        if (action === 'check') {
            officeAddress(text);
            console.log('공인 IPv4 /32 한 개 형식 검사 통과.');
        } else {
            const params = parameters(text, action, process.env.LINK_DOCS_ALERT_EMAIL);
            mkdirSync(state, { recursive: true, mode: 0o700 });
            writeFileSync(new URL('parameters.json', state), JSON.stringify(params), { mode: 0o600 });
            console.log('로컬 배포 매개변수 준비 완료. AWS 변경 없음.');
        }
    }
}
