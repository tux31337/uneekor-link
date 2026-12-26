import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { launcherPreview } from './launcher.mjs';

if (!process.env.LINK_ADMIN_BROWSER) throw Error('Set LINK_ADMIN_BROWSER to the installed playwright-core directory');
const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
let now = 0;
const { server, origin } = await launcherPreview(() => now);
let browser;
try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.LINK_TEST_CHROMIUM });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, serviceWorkers: 'block' });
    context.setDefaultTimeout(6000);
    const problems = [];
    const actions = [];
    context.on('weberror', event => problems.push(event.error().message));
    context.on('console', msg => {
        if (msg.type() === 'error') problems.push(msg.text());
    });
    let invalid = true;
    let loseReply = false;
    await context.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin !== origin || (url.pathname !== '/state' && req.method() !== 'GET')) {
            problems.push(req.url());
            return route.abort();
        }
        if (url.pathname === '/state') {
            if (invalid) return route.fulfill({ json: {} });
            if (req.method() === 'POST') {
                actions.push(req.postDataJSON().action);
                if (loseReply) {
                    loseReply = false;
                    await route.fetch();
                    return route.fulfill({ json: null });
                }
            }
        }
        return route.continue();
    });
    const url = origin + '/launcher/';
    const page = await context.newPage();
    const bridge = [];
    await page.exposeFunction('recordSoftware', (action, param) => bridge.push([action, param]));
    await page.addInitScript(() => {
        // Observe the existing launcher's requests across reloads, without replacing its client.
        const chrome = (window.chrome ??= {});
        let mock;
        Object.defineProperty(chrome, 'webview', {
            get: () => mock,
            set(device) {
                mock = device;
                const send = device.postMessage;
                device.postMessage = input => {
                    if (input.module === 'software' && input.action !== 'getSoftwareSettings')
                        window.recordSoftware(input.action, input.param);
                    return send(input);
                };
            },
        });
    });
    const card = page.locator('[data-slot="software-card"]');
    const launch = card.locator('[data-slot="software-card-start"]');
    const button = name => page.getByRole('button', { name, exact: true });
    const click = name => button(name).click();
    const job = () => page.locator('#job').getAttribute('title');
    const expect = async (selector, value) =>
        page.locator(selector).and(page.getByText(value, { exact: true })).waitFor();
    async function status(value, starts = 0) {
        await expect('#status', value);
        await expect('#starts', starts + '회');
        const done = value === '업데이트 완료';
        await expect('#version', done ? '1.1.0' : '1.0.0');
        await card.locator('[data-slot="software-card-start"]' + (done ? ':enabled' : ':disabled')).waitFor();
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    }
    async function start(scenario) {
        await status('업데이트 가능');
        await page.selectOption('#scenario', scenario);
        await click('지금 업데이트');
        await status('다운로드 중');
        return job();
    }

    await page.goto(url);
    await page.getByRole('alert').waitFor();
    assert.equal(await card.count(), 0);
    invalid = false;
    await click('다시 연결');
    const first = await start('normal');
    now += 1350;
    await card.getByText('15%').waitFor();
    await card.getByText('12 B / 76 B').waitFor();
    await click('일시 정지');
    await status('일시 정지됨');
    await card.getByText('15%').waitFor();
    now += 120000;
    await page.reload();
    await status('일시 정지됨');
    await expect('#bytes', '12 / 76 B');
    assert.equal(await job(), first);
    await click('이어받기');
    await status('다운로드 중');
    now += 7200;
    await status('파일 확인 중');
    await card.getByText('파일 확인 중').waitFor();
    await click('다운로드 취소');
    await status('업데이트 취소됨');
    assert.equal(await job(), first);
    const target = { name: 'Gameday', stage: 'release' };
    assert.deepEqual(bridge, [['updateSoftware', target], ['cancelDownload', target]]);
    await click('초기화');

    const interrupted = await start('interrupted');
    now += 6000;
    await status('다운로드 중단');
    await expect('#bytes', '40 / 76 B');
    await click('이어받기');
    await status('다운로드 중');
    now += 450;
    await card.getByText('44 B / 76 B').waitFor();
    now += 6050;
    await status('설치 준비 중');
    assert.equal(await button('다운로드 취소').count(), 0);
    now += 1000;
    await status('설치 중', 1);
    await card.getByText('설치 중...').waitFor();
    await card.getByText('100%').waitFor();
    await card.getByText('다운로드 완료').waitFor();
    await page.reload();
    await status('설치 중', 1);
    now += 2500;
    await status('설치 결과 확인 중', 1);
    await card.getByText('100%').waitFor();
    now += 120000;
    await status('업데이트 완료', 1);
    assert.equal(await job(), interrupted);
    await card.getByText('지금 시작').waitFor();
    await launch.click();
    await expect('#hint', '로컬 시험에서는 게임을 실행하지 않습니다.');
    assert.equal(page.url(), url);
    await click('초기화');

    await start('corrupt');
    now += 20000;
    await status('설치 전 중단');
    await click('초기화');
    const failed = await start('failed');
    now += 20000;
    await status('설치 실패', 1);
    await click('다시 시도');
    await status('다운로드 중');
    assert.notEqual(await job(), failed);
    now += 20000;
    await status('업데이트 완료', 1);
    await click('초기화');

    const delayed = await start('delayed');
    now += 20000;
    await status('결과 미확인', 1);
    assert.equal(await button('초기화').isDisabled(), true);
    assert.equal(await button('다시 시도').count(), 0);
    await click('결과 다시 조회');
    await status('업데이트 완료', 1);
    assert.equal(await job(), delayed);
    await click('초기화');

    // Lose the start reply after commit. Reconnect must read, never repeat, the command.
    await status('업데이트 가능');
    const before = actions.length;
    loseReply = true;
    await click('지금 업데이트');
    await page.getByRole('alert').waitFor();
    await click('다시 연결');
    await status('다운로드 중');
    await click('다운로드 취소');
    await status('업데이트 취소됨');
    assert.deepEqual(actions.slice(before), ['start', 'cancel']);
    await click('초기화');

    await status('업데이트 가능');
    const phone = await context.newPage();
    await phone.goto(origin);
    await phone.getByText('업데이트 가능').waitFor();
    const concurrent = actions.length;
    await Promise.all([phone.locator('#primary').click(), click('지금 업데이트')]);
    await status('다운로드 중');
    await phone.getByText('다운로드 중', { exact: true }).waitFor();
    const shared = await job();
    assert.equal(await phone.locator('#job').getAttribute('title'), shared);
    now += 6750;
    await card.getByText('78%').waitFor();
    await phone.locator('#primary').click();
    await status('일시 정지됨');
    await click('이어받기');
    await status('다운로드 중');
    now += 20000;
    await status('업데이트 완료', 1);
    await phone.getByText('업데이트 완료').waitFor();
    assert.equal(await job(), shared);
    assert.equal(await phone.locator('#starts').innerText(), '1회');
    assert.deepEqual(actions.slice(concurrent), ['start', 'start', 'pause', 'resume']);
    assert(bridge.every(([action, param]) =>
        ['updateSoftware', 'cancelDownload'].includes(action) &&
        param.name === 'Gameday' && param.stage === 'release'));
    assert.equal(context.pages().length, 2);
    await phone.close();

    const native = await context.newPage();
    await native.addInitScript(() => {
        (window.chrome ??= {}).webview = { postMessage() { throw Error('Native message'); } };
    });
    await native.goto(url);
    await native.getByText(/일반 브라우저/).waitFor();
    assert.equal(await native.locator('[data-slot="software-card"]').count(), 0);
    assert.deepEqual(problems, []);
    console.log('PASS GameDay HomeTile · 5 scenarios · lost reply · shared phone · missing data/native blocked · no external requests');
} finally {
    server.close();
    await browser?.close();
}
