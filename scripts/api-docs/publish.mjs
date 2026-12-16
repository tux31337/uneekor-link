import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assets, build, output } from './build.mjs';
import { contentType } from './serve.mjs';

const stackName = 'uneekor-link-docs';
const checksum = bytes => createHash('sha256').update(bytes).digest('base64');

export function checkContents(name, bytes) {
    const text = bytes.toString();
    const privateData = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|[A-Z]:\\(?:Users|work)\\|office-ip\.txt|pilot-(?:app|pc)\.json/i;
    const credential = /\b(?:Bearer|Basic)\s+[A-Za-z0-9_+/=-]{20,}|\beyJ[\w-]{12,}\.[\w-]{12,}\.[\w-]{8,}/i;
    // Link's sample device tokens and QR secrets repeat one hex digit 64 times.
    const tokens = text.match(/(?<![a-f0-9])[a-f0-9]{64}(?![a-f0-9])/gi) ?? [];
    if (!bytes.length || privateData.test(text) || credential.test(text) || tokens.some(value => value !== value[0].repeat(64))) {
        throw new Error('게시 전 파일 내용을 확인하세요. ' + name);
    }
}

export async function bundle(directory = output) {
    const stat = await lstat(directory).catch(error => {
        if (error.code !== 'ENOENT') throw error;
    });
    if (stat) {
        if (!stat.isDirectory()) throw new Error('문서 출력 경로를 확인하세요.');
        // Refuse stale files and links before the build can overwrite anything through a link.
        for (const item of await readdir(directory, { withFileTypes: true })) {
            if (!item.isFile() || !assets.includes(item.name)) throw new Error('문서 폴더에 허용되지 않은 파일이 있습니다.');
        }
    }
    await build(directory);
    const files = [];
    // Publish the landing page last. Never sync or delete the whole bucket.
    for (const name of [...assets.filter(n => n !== 'index.html'), 'index.html']) {
        const path = join(directory, name);
        const bytes = await readFile(path);
        checkContents(name, bytes);
        files.push({ name, path, hash: checksum(bytes) });
    }
    return files;
}

export function publish(files, account, aws, stage = false) {
    if (!/^\d{12}$/.test(account) || aws('sts', 'get-caller-identity').Account !== account) {
        throw new Error('배포 대상 AWS 계정을 확인하세요.');
    }
    const { Stacks: [stack] } = aws('cloudformation', 'describe-stacks', '--stack-name', stackName);
    if (stack.StackName !== stackName || !stack.StackId.startsWith('arn:aws:cloudformation:us-east-1:' + account + ':stack/' + stackName + '/')
        || !['CREATE_COMPLETE', 'UPDATE_COMPLETE'].includes(stack.StackStatus)) {
        throw new Error('문서 스택의 계정, 리전 또는 적용 상태를 확인하세요.');
    }
    const config = Object.fromEntries(stack.Outputs.map(o => [o.OutputKey, o.OutputValue]));
    if (config.PlanStatus !== 'ACTIVE' || config.PlanTier !== 'FREE' || config.Access !== (stage ? 'closed' : 'office')
        || !/^uneekor-link-docs-bucket-[a-z0-9]+$/.test(config.BucketName)) {
        throw new Error('문서 스택의 Free 플랜, 접근 모드와 버킷을 확인하세요.');
    }
    for (const { name, path, hash } of files) {
        const result = aws('s3api', 'put-object', '--bucket', config.BucketName, '--expected-bucket-owner', account,
            '--key', 'site/' + name, '--body', path, '--content-type', contentType(name), '--cache-control', 'no-store',
            '--checksum-algorithm', 'SHA256', '--checksum-sha256', hash);
        if (result.ChecksumSHA256 !== hash) throw new Error('S3 체크섬 불일치. ' + name);
    }
}

function upload(files, profile, stage) {
    const ci = process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF === 'refs/heads/main';
    if (stage && process.env.GITHUB_ACTIONS === 'true') throw new Error('차단 상태의 업로드는 관리 PC 전용입니다.');
    if (ci ? profile : (!profile || profile === 'default')) throw new Error('로컬 배포에는 전용 AWS 프로필이 필요합니다.');
    const account = ci ? process.env.LINK_DOCS_ROLE_ARN?.split(':')[4] : process.env.LINK_DOCS_ACCOUNT;
    publish(files, account, (service, action, ...args) => {
        try {
            return JSON.parse(execFileSync('aws', [
                service, action, ...args, ...(ci ? [] : ['--profile', profile]),
                '--region', 'us-east-1', '--output', 'json', '--no-cli-pager',
            ], {
                windowsHide: true, timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: 'true' },
            }));
        } catch {
            // The AWS error and CLI arguments can contain the full account number.
            throw new Error(action + ' 실패. AWS 로그인, 권한과 연결을 확인하세요.');
        }
    }, stage);
}

if (import.meta.main) {
    const [, , mode, profile] = process.argv;
    if (mode && (!['--stage', '--publish'].includes(mode) || process.argv.length > 4)) {
        throw new Error('사용법: publish.mjs [--stage profile | --publish [profile]]');
    }
    const files = await bundle();
    const fingerprint = checksum(files.map(f => f.name + ':' + f.hash).join('\n'));
    console.log(files.length + '개 정적 파일 검사 완료. SHA-256 목록 지문 ' + fingerprint);
    if (mode) {
        if (process.env.GITHUB_ACTIONS === 'true' && process.env.LINK_DOCS_FINGERPRINT !== fingerprint) {
            throw new Error('검사 단계와 게시 단계의 산출물이 다릅니다.');
        }
        upload(files, profile, mode === '--stage');
        console.log(mode === '--stage' ? '비공개 업로드와 S3 체크섬 확인 완료.' : '문서 게시와 S3 체크섬 확인 완료.');
    } else if (process.env.GITHUB_OUTPUT) {
        await appendFile(process.env.GITHUB_OUTPUT, 'fingerprint=' + fingerprint + '\n');
    }
}
