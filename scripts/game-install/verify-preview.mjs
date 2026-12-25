// Optional browser check. Use the same local playwright-core as the admin previews.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { preview } from './preview.mjs';

if (!process.env.LINK_ADMIN_BROWSER) throw Error('Set LINK_ADMIN_BROWSER to the installed playwright-core directory');
const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
const browser = await chromium.launch({ headless: true });
let now = 0;
const { server, origin } = await preview(() => now);
try {
    const context = await browser.newContext({
        viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    });
    const problems = [];
    context.on('weberror', event => problems.push(event.error().message));
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === origin) return route.continue();
        problems.push(url.origin);
        return route.abort();
    });
    context.setDefaultTimeout(5000);
    let page = await context.newPage();
    const text = id => page.locator('#' + id).innerText();
    const tap = id => page.locator('#' + id).tap();
    const job = () => page.locator('#job').getAttribute('title');
    async function expect(title) {
        await page.locator('#status').and(page.getByText(title, { exact: true })).waitFor();
        assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
    }
    async function begin(scenario) {
        await expect('업데이트 가능');
        await page.selectOption('#scenario', scenario);
        await tap('primary');
        await expect('다운로드 중');
        return job();
    }

    await page.goto(origin);
    const first = await begin('normal');
    now += 1350;
    await page.getByText('15%').waitFor();
    await tap('connection');
    await expect('앱 연결 끊김');
    now += 5400;
    await tap('connection');
    await page.getByText('78%').waitFor();
    assert.equal(await job(), first);
    await tap('primary');
    await expect('일시 정지됨');
    now += 120000;
    await page.reload();
    await expect('일시 정지됨');
    assert.equal(await text('bytes'), '60 / 76 B');
    await tap('primary');
    await expect('다운로드 중');
    await tap('connection');
    await expect('앱 연결 끊김');
    now += 2000;
    await tap('primary');
    await expect('파일 확인 중');
    assert.equal(await job(), first);
    await tap('cancel');
    await expect('업데이트 취소됨');
    assert.equal(await text('starts'), '0회');
    await tap('reset');

    await page.setViewportSize({ width: 320, height: 640 });
    const second = await begin('interrupted');
    now += 6000;
    await expect('다운로드 중단');
    assert.equal(await text('bytes'), '40 / 76 B');
    await tap('primary');
    await expect('다운로드 중');
    now += 6500;
    await expect('설치 준비 중');
    assert.equal(await page.locator('#cancel').isVisible(), false);
    assert.equal(await text('starts'), '0회');
    now += 1000;
    await expect('설치 중');
    assert.equal(await text('starts'), '1회');
    now += 2500;
    await expect('설치 결과 확인 중');
    await page.close();
    now += 120000;
    page = await context.newPage();
    await page.goto(origin);
    await expect('업데이트 완료');
    assert.equal(await job(), second);
    assert.equal(await text('to'), '현재 버전');
    assert.match(await text('info'), /1\.1\.0/);
    assert.equal(await text('starts'), '1회');
    await tap('reset');

    await begin('corrupt');
    now += 20000;
    await expect('설치 전 중단');
    assert.equal(await text('starts'), '0회');
    await tap('reset');

    await page.setViewportSize({ width: 430, height: 932 });
    const failed = await begin('failed');
    now += 20000;
    await expect('설치 실패');
    assert.equal(await text('from'), '현재 버전');
    await tap('primary');
    await expect('다운로드 중');
    assert.notEqual(await job(), failed);
    now += 20000;
    await expect('업데이트 완료');
    assert.equal(await text('starts'), '1회');
    await tap('reset');

    const late = await begin('delayed');
    now += 20000;
    await expect('결과 미확인');
    assert.equal(await page.locator('#reset').isDisabled(), true);
    assert.equal(await text('primary'), '결과 다시 조회');
    await tap('primary');
    await expect('업데이트 완료');
    assert.equal(await job(), late);
    assert.equal(await text('starts'), '1회');
    assert.deepEqual(problems, []);
    console.log('PASS 5 scenarios · mobile widths 320/375/430 · no external requests');
} finally {
    server.close();
    await browser.close();
}
