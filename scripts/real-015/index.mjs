import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { qrSettings, waitForLogin } from '../account-qr/index.mjs';
import { withDesktopLogin } from './login.mjs';
import { withQrSession } from '../account-qr/session.mjs';
import { accountInfo, launcherSettings, readLauncherEnv, validHeader } from '../check-account.mjs';
import { cleanup, scratch } from '../processes.mjs';
import { checkDeployment, withSeoulTest } from './seoul.mjs';
import { checkIsolated, checkPublic } from './verify.mjs';
import { prepareWindows } from './windows.mjs';

async function preflight() {
    const origin = await checkDeployment();
    await withSeoulTest(scratch, async qa => {
        const pc = await prepareWindows(scratch, qa, origin);
        try {
            await pc.start();
            const first = await pc.issue();
            await pc.cancel();
            const second = await pc.issue();
            await pc.cancel();
            if (first.qr === second.qr) throw Error('Repeated PC registration QR');
            console.log('PASS isolated Debug QR issue, cancel and reissue without an applicant');
        } finally {
            await pc.restore();
        }
    });
}

export async function run015(settings, credentials, origin, controls, log = console.log, member) {
    const info = accountInfo(settings, log);
    const hint = await info('accounts/info', credentials, { hint: true });
    const login = async () => credentials;
    await checkPublic(origin, login, log);
    if (!controls) return;
    let second;
    if (member) {
        if (await info('Owner', credentials) === await info('Member', member)) {
            throw Error('Expected a different account for Member');
        }
        second = { login: async () => member, hint: await info('Member identity', member, { hint: true }) };
        await checkPublic(origin, second.login, log);
    }
    await withSeoulTest(scratch, async qa => {
        const windows = await prepareWindows(scratch, qa, origin, hint);
        await checkIsolated(qa, login, windows, log, second);
    });
    await checkPublic(origin, login, log);
    if (second) await checkPublic(origin, second.login, log);
}

async function desktop(flag, log) {
    const origin = await checkDeployment();
    const { local, web } = await readLauncherEnv();
    const { endpoint, key } = launcherSettings(local, web);
    const settings = { endpoint, key };
    const sharing = flag === '--members';
    log(sharing ? '1 / 2   Owner 로그인' : 'Ready for PC sign-in');
    await withDesktopLogin(settings, async credentials => {
        if (!sharing) return run015(settings, credentials, origin, flag === '--isolated', log);
        log('2 / 2   Member 로그인 (첫 계정과 다른 계정)');
        await withDesktopLogin(settings, member => run015(settings, credentials, origin, true, log, member), log);
    }, log);
}

export async function withLogin(controls, show) {
    const origin = await checkDeployment();
    const settings = qrSettings(await readLauncherEnv());
    const client = randomUUID();
    const payload = await waitForLogin(settings, client, AbortSignal.timeout(180000), show);
    await withQrSession(settings, client, payload, credentials => run015(settings, credentials, origin, controls));
}

async function configured(controls) {
    const { local, web } = await readLauncherEnv();
    const { endpoint, key, app } = launcherSettings(local, web);
    if (!validHeader(app.client_id, 256) || !validHeader(app.access_token, 3500) ||
        /^[a-f0-9]{64}$/i.test(app.access_token)) throw Error('A valid dedicated app session is required');
    // Never sign out the app's existing session.
    await run015({ endpoint, key }, app, await checkDeployment(), controls);
}

if (import.meta.main) {
    const [, , flag, login] = process.argv;
    const directory = new URL('../../target/real-015/', import.meta.url);
    const report = new URL('verification-' + process.pid + '.log', directory);
    // Only explicit status lines and command results go to the report. Never capture the console.
    const log = (...items) => {
        console.log(...items);
        if (login === '--pc-login') appendFileSync(report, items.join(' ') + '\n');
    };
    try {
        if (login === '--pc-login') mkdirSync(directory, { recursive: true });
        if (flag === '--preflight' && process.argv.length === 3) {
            await preflight();
        } else if (process.argv.length === 4 && flag === '--members' && login === '--pc-login') {
            await desktop(flag, log);
        } else if (process.argv.length === 4 && ['--read-only', '--isolated'].includes(flag) &&
            ['--app-session', '--qr-login', '--pc-login'].includes(login)) {
            if (login === '--app-session') await configured(flag === '--isolated');
            else if (login === '--pc-login') await desktop(flag, log);
            else await withLogin(flag === '--isolated');
        } else {
            throw Error('Expected --preflight, --members --pc-login or (--read-only | --isolated) (--app-session | --qr-login | --pc-login)');
        }
        log('PASS 015');
    } catch (error) {
        const reason = /^(PC 로그인|회사 로그인|Windows verification failed|Timeout:|Isolated |Check the |Expected |시험 세션 |로그아웃 |로그인 계정|A valid dedicated|accounts\/info|PC SDK 로그인)/.test(error.message)
            ? error.message.split('\n')[0].slice(0, 128) : 'verification failed';
        if (login === '--pc-login') log('STOP', error.status ?? '', error.code ?? '', reason);
        else console.error('015 stopped', error.status ?? '', error.code ?? '', reason);
        process.exitCode = 1;
    } finally { await cleanup(); }
}
