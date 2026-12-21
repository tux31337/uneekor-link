import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline/promises';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { launch, scratch, stop, waitFor } from '../processes.mjs';
import { makeCatalog } from '../sign-agent-catalog.mjs';
import { prepareProfile } from './agent-update.mjs';
import { startLauncher } from './shared-agent.mjs';

export async function prepareDeployments(admin) {
    const operators = [];
    for (const role of ['dev', 'qa', 'recovery']) {
        const token_file = role + '.key';
        admin[role] = randomBytes(32).toString('hex');
        operators.push({ role, name: 'test-' + role, token_file });
        await writeFile(join(scratch, token_file), admin[role], { mode: 0o600 });
    }
    admin.operators = join(scratch, 'operators.json');
    await writeFile(admin.operators, JSON.stringify(operators));
    for (const id of ['A', 'B']) {
        await copyFile(join(process.env.LINK_TEST_ARTIFACTS, id, 'UneekorLinkAgent.exe'), join(scratch, id + '.exe'));
    }
    // A signed but unlaunchable fixture exercises automatic restoration on a Windows startup failure.
    await writeFile(join(scratch, 'Broken.exe'), 'This is not a Windows executable.');
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const catalog = await makeCatalog(scratch, privateKey, Date.now() + 7200000, ['A', 'B', 'Broken']);
    admin.catalog = join(scratch, 'catalog.json');
    admin.publicKey = catalog.public_key;
}

async function browserCheck(admin, base) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1370, height: 890 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        for (const key of [admin.token, admin.dev]) {
            await page.fill('#key', key);
            await page.click('#login button');
            await page.locator('#release-list .release-card').first().waitFor();
            if (key === admin.token) {
                assert.equal(await page.locator('#release-list .actions button').count(), 0);
                await page.click('#logout');
            }
        }
        await page.getByRole('button', { name: '배포', exact: true }).click();
        await page.selectOption('#release-id', 'B');
        await page.fill('#release-reason', 'browser smoke');
        await page.click('#release-apply');
        await page.getByText(/요청을 기록했습니다/).waitFor();
        await page.getByText('browser smoke', { exact: true }).waitFor();
        if (process.env.LINK_DEPLOYMENT_SCREENSHOT) await page.screenshot({ path: process.env.LINK_DEPLOYMENT_SCREENSHOT });
        await page.setViewportSize({ width: 390, height: 840 });
        assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
        assert.deepEqual(errors, []);
        console.log('PASS: browser roles, deployment preview, confirmation, history and narrow layout');
    } finally { await browser.close(); }
}

function stopProfile(config) {
    // Signal only the exact temporary profile used by this run.
    const suffix = createHash('sha256').update(config.toUpperCase()).digest('hex').toUpperCase();
    execFileSync('powershell.exe', ['-NoProfile', '-Command',
        "try { $event = [Threading.EventWaitHandle]::OpenExisting('Local\\Uneekor.Link.Restart." + suffix +
        "'); [void]$event.Set(); $event.Dispose() } catch [Threading.WaitHandleCannotBeOpenedException] {}"], { windowsHide: true });
}

export async function checkDeployments({ origin, app, owner, admin, restart }) {
    const profile = await prepareProfile(origin, 'managed');
    const { folder, env, Agent, config } = profile;
    const base = () => 'http://127.0.0.1:' + admin.port;
    const digest = async path => createHash('sha256').update(await readFile(path)).digest('hex');
    const updater = resolve(process.env.LINK_TEST_UPDATER);
    await writeFile(join(folder, 'updater.json'), JSON.stringify({
        Origin: origin + '/', Channel: 'DEV', PublicKey: admin.publicKey,
    }));
    await writeFile(join(folder, 'count-actions'), '');
    const agent = launch('trial-agent', ['--run'], env, Agent);
    const http = async (key, change, expected = 200) => {
        const response = await fetch(base() + '/deployments', {
            headers: { Authorization: 'LinkAdmin ' + key, 'Content-Type': 'application/json' },
            method: change ? 'POST' : 'GET', body: JSON.stringify(change),
        });
        assert.equal(response.status, expected, 'deployment response ' + (change?.action ?? 'view'));
        if (expected === 200) return response.json();
    };
    const view = () => http(admin.token);
    const run = async (expected, exit = 0, pcProfile = profile, channel = 'DEV') => {
        const proc = launch('link-updater', ['--once'], pcProfile.env, updater);
        const [code] = await once(proc.child, 'exit');
        await delay(100);
        const result = proc.output.text.trim();
        if (!expected) return console.log('Agent', result);
        assert.equal(code, exit, result);
        assert.equal(result, expected);
        const pc = (await view()).devices.find(d => d.channel === channel);
        assert.equal(pc.state, expected);
        console.log('PASS: managed Agent', expected, pc.running, 'target', pc.target);
        return pc;
    };
    try {
        const { host, token } = await startLauncher({ ...profile, agent }, 'owner', app);
        const id = await waitFor(async () => (await view()).devices.find(d => d.online)?.device_id, 'managed PC');
        const credentials = join(folder, 'pc.dpapi');
        const original = await Promise.all([digest(config), digest(credentials)]);
        const change = (action, release, revision) => ({
            action, release, revision, request_id: randomUUID(), reason: 'smoke', channel: 'DEV', devices: [id],
        });
        assert.equal((await view()).devices[0].device_id, id);
        // Reserve a fresh read window after QR approval. The PC and owner share the same loopback IP.
        await delay(10500);
        assert.equal((await run('ready')).running, 'A');
        if (admin.preview) {
            await stop(host.child);
            const input = createInterface({ input: process.stdin, output: process.stdout });
            console.log('관리자 페이지', base());
            console.log('조회 키 파일', admin.file);
            console.log('DEV 게시 키와 중지·복귀 키는 같은 폴더의 dev.key, recovery.key에 있습니다.');
            try {
                while (await input.question('Enter로 정책 확인 · q로 시험 종료 > ') !== 'q') await run();
            } finally { input.close(); }
            return;
        }
        const firstKey = randomUUID();
        const opened = await owner.openLauncher(id, firstKey, token);
        const journal = command => readFile(join(folder, id, command.id + '.done'), 'utf8');
        const receipt = await waitFor(() => journal(opened).catch(() => null), 'A acknowledged Open');
        const originalResult = await owner.command(opened.id, token);
        assert.equal(originalResult.outcome, 'window_visible');
        const first = change('deploy', 'A', 0);
        await http(admin.token, first, 403);
        await http(admin.recovery, first, 403);
        await http(admin.qa, first, 403);
        await http(admin.dev, { ...first, devices: [] }, 409);
        const res = await http(admin.dev, first);
        assert.deepEqual(await http(admin.dev, first), res);
        await http(admin.dev, { ...first, release: 'B' }, 409);
        assert.equal((await run('verified')).running, 'A');
        if (process.env.LINK_ADMIN_BROWSER) await browserCheck(admin, base());
        else await http(admin.dev, change('deploy', 'B', 1));
        await http(admin.dev, change('deploy', 'B', 1), 409);
        assert.equal((await run('launcher')).running, 'A');
        await http(admin.recovery, change('stop', null, 2));
        await stop(host.child);
        await delay(10500);
        await run('stopped');
        await http(admin.dev, change('deploy', 'B', 3));
        await writeFile(join(scratch, 'B.exe'), 'tampered');
        await run('failed', 1);
        assert.equal(await digest(Agent), await digest(profile.source('A')));
        await copyFile(profile.source('B'), join(scratch, 'B.exe'));
        await delay(10500);
        assert.equal((await run('verified')).running, 'B');
        await restart();
        assert.equal((await view()).history.length, 4);
        await http(admin.recovery, change('rollback', 'A', 4));
        await waitFor(async () => (await view()).devices[0].online, 'B after server restart', 25000);
        assert.equal((await run('verified')).running, 'A');
        await delay(10500);
        await http(admin.dev, change('deploy', 'Broken', 5));
        assert.equal((await run('reverted')).running, 'A');
        await run('blocked');
        await delay(10500);
        await http(admin.dev, change('deploy', 'B', 6));
        assert.equal((await run('verified')).running, 'B');
        assert.deepEqual(await Promise.all([digest(config), digest(credentials)]), original);
        assert.equal(await digest(Agent), await digest(profile.source('B')));
        assert.deepEqual(await owner.openLauncher(id, firstKey, token), originalResult);
        assert.equal(await journal(opened), receipt);
        assert.equal(await readFile(join(folder, 'actions'), 'utf8'), 'Open\n');
        // The launcher is no longer running. Probe the device and wait for the Agent's
        // acknowledgement on disk instead of polling the mobile API at filesystem speed.
        const command = await owner.sendCommand(id, 'device.status', randomUUID(), token);
        await waitFor(() => journal(command).catch(() => null), 'B acknowledged new command');
        assert.equal((await owner.command(command.id, token)).id, command.id);
        console.log('PASS: roles, stale preview, idempotency, file integrity, rollback, retained PC credentials and control');
        const qa = await prepareProfile(origin, 'managed-qa');
        try {
            await writeFile(join(qa.folder, 'updater.json'), JSON.stringify({
                Origin: origin + '/', Channel: 'QA', PublicKey: admin.publicKey,
            }));
            const second = launch('qa-agent', ['--run'], qa.env, qa.Agent);
            const { host: secondHost } = await startLauncher({ ...qa, agent: second }, 'owner', app, token);
            const secondId = await waitFor(async () => (await view()).devices.find(d => d.online && d.device_id !== id)?.device_id,
                'second registered PC', 20000);
            await stop(secondHost.child);
            await delay(10500);
            assert.equal((await run('ready', 0, qa, 'QA')).running, 'A');
            const promote = { ...change('deploy', 'B', 0), channel: 'QA', devices: [secondId] };
            await http(admin.dev, promote, 403);
            await http(admin.qa, { ...promote, release: 'Broken' }, 409);
            await http(admin.qa, promote);
            assert.equal((await run('verified', 0, qa, 'QA')).running, 'B');
            assert.equal((await view()).channels[0].revision, 7);
            console.log('PASS: QA promotion on a second PC requires a healthy DEV release and does not change DEV');
        } finally { stopProfile(qa.config); }
    } finally {
        stopProfile(config);
        await delay(750);
    }
}
