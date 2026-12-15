import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const keyHash = '8e2367cca798a23f1c29d872666ce1c0b3139f70cbccbc4973a138880240e617';
const instance = 'uneekor-link-test';
const region = 'ap-northeast-2';
// Pin the resource, including the account, without committing the account number.
const instanceHash = '9dc822462ce84319917d01f50317ab26d93dca15567af43ba750d0bfae9e7f0b';

function digest(value) {
    return createHash('sha256').update(value).digest('hex');
}

// This local check only gates this CLI. AWS enforces permissions independently.
export function requireKey(contents) {
    const { LINK_IP_KEY: key } = parseEnv(contents);
    if (!/^[a-f0-9]{64}$/.test(key ?? '') || digest(key) !== keyHash) {
        throw new Error('scripts/.env의 LINK_IP_KEY가 올바르지 않습니다.');
    }
}

function aws(service, action, ...args) {
    try {
        const output = execFileSync('aws', [
            service, action, ...args, '--profile', 'uneekor-link-personal', '--region', region,
            '--no-cli-pager', '--output', 'json', '--cli-connect-timeout', '5', '--cli-read-timeout', '10',
        ], {
            windowsHide: true, timeout: 30000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true', AWS_MAX_ATTEMPTS: '1' },
        });
        return JSON.parse(output);
    } catch (error) {
        if (error.code === 'ENOENT') throw new Error('AWS CLI v2를 설치하세요.');
        // AWS errors can include account IDs and the requested source IP.
        if (action === 'get-caller-identity') {
            throw new Error('개인 AWS 로그인 확인 실패. aws login --profile uneekor-link-personal 명령으로 로그인하세요.');
        }
        throw new Error(action + ' 실패. 개인 AWS 권한과 네트워크를 확인하세요.');
    }
}

const reserved = new BlockList();
for (const subnet of [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
    '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
    '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
]) {
    const [address, prefix] = subnet.split('/');
    reserved.addSubnet(address, Number(prefix));
}

export function publicIPv4(ip) {
    return isIPv4(ip) && !reserved.check(ip);
}

function currentIP() {
    return new Promise((resolve, reject) => {
        const fail = () => reject(new Error('공인 IPv4를 확인하지 못했습니다.'));
        const request = get('https://checkip.amazonaws.com/', { family: 4, signal: AbortSignal.timeout(8000) }, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => {
                body += chunk;
                if (body.length > 64) request.destroy(new Error());
            });
            res.on('error', fail);
            res.on('end', () => res.statusCode === 200 ? resolve(body.trim()) : fail());
        });
        request.on('error', fail);
    });
}

export function firewall(ports) {
    const rules = { 22: new Set(), 80: new Set(), 443: new Set() };
    const unexpected = new Error('예상과 다른 방화벽 규칙입니다. Lightsail에서 확인하세요.');
    for (const port of ports) {
        const { fromPort, toPort, protocol, state, cidrs, ipv6Cidrs, cidrListAliases } = port;
        if (state !== 'open' || protocol !== 'tcp' || fromPort !== toPort || ![22, 80, 443].includes(fromPort)
            || ipv6Cidrs?.length || cidrListAliases?.length || !Array.isArray(cidrs) || !cidrs.length) throw unexpected;
        for (const cidr of cidrs) {
            const singleIP = cidr.endsWith('/32') && publicIPv4(cidr.slice(0, -3));
            if (fromPort === 80 ? cidr !== '0.0.0.0/0' : !singleIP) throw unexpected;
            rules[fromPort].add(cidr);
        }
    }
    if (!rules[80].size || !rules[22].size || !rules[443].size) throw unexpected;
    return rules;
}

export function personalServerIP(call = aws) {
    const { Account } = call('sts', 'get-caller-identity');
    if (!/^\d{8}4606$/.test(Account)) throw new Error('개인 AWS 계정을 확인하세요.');
    const { instance: target } = call('lightsail', 'get-instance', '--instance-name', instance);
    if (target.name !== instance || target.location.regionName !== region || target.state.name !== 'running'
        || target.arn.split(':')[4] !== Account || digest(target.arn) !== instanceHash
        || target.ipv6Addresses?.length || !publicIPv4(target.publicIpAddress)) {
        throw new Error('지정된 서울 테스트 인스턴스와 일치하지 않습니다.');
    }
    return target.publicIpAddress;
}

export function personalPorts(action, ...args) {
    if (!['get-instance-port-states', 'open-instance-public-ports', 'close-instance-public-ports'].includes(action)) {
        throw new Error('지원하지 않는 방화벽 작업입니다.');
    }
    return aws('lightsail', action, '--instance-name', instance, ...args);
}

export async function updateAccess(mode, call, lookup) {
    if (!['status', 'add'].includes(mode)) throw new Error('사용법: node scripts/ip.mjs [status|add]');
    personalServerIP(call);
    const lightsail = (action, ...args) => call('lightsail', action, '--instance-name', instance, ...args);
    return allowCurrentIP(mode, lightsail, await lookup());
}

export async function allowCurrentIP(mode, lightsail, ip) {
    if (!publicIPv4(ip)) throw new Error('유효한 공인 IPv4가 아닙니다.');
    const cidr = ip + '/32';
    const read = () => firewall(lightsail('get-instance-port-states').portStates);
    const before = read();
    if (before[443].has(cidr)) return '현재 IP는 이미 허용되어 있습니다. 변경 없음.';
    if (mode !== 'add') return '현재 IP는 미등록입니다. 추가 명령은 node scripts/ip.mjs add 입니다.';

    // Open only the additional source. Replacing the full port list could close SSH.
    lightsail('open-instance-public-ports', '--port-info', 'protocol=tcp,fromPort=443,toPort=443,cidrs=' + cidr);
    for (let i = 0; i < 5; i++) {
        if (i) await delay(1000);
        const after = read();
        if (!before[22].isSubsetOf(after[22]) || before[22].size !== after[22].size
            || !before[443].isSubsetOf(after[443])) throw new Error('기존 방화벽 규칙이 달라졌습니다. 직접 확인하세요.');
        if (after[443].has(cidr)) return '현재 IP를 HTTPS/WSS(443)에 추가했습니다. 기존 규칙 유지 확인.';
    }
    throw new Error('추가 요청 후 반영을 확인하지 못했습니다. status로 다시 확인하세요.');
}

if (import.meta.main) {
    try {
        let contents;
        try {
            contents = readFileSync(new URL('./.env', import.meta.url), 'utf8');
        } catch {
            throw new Error('scripts/.env 키 파일이 없거나 읽을 수 없습니다.');
        }
        requireKey(contents);
        if (process.argv.length > 3) throw new Error('IP나 포트를 직접 입력할 수 없습니다.');
        console.log(await updateAccess(process.argv[2] ?? 'status', aws, currentIP));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
