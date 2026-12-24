import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { buildCard } from './launcher.mjs';

const web = resolve(import.meta.dirname, '../../../uneekor-launcher-web');
const require = createRequire(join(web, 'package.json'));
const { chromium } = require('@playwright/test');
const assets = await buildCard({ web, linkTransfer: true });
const output = resolve(import.meta.dirname, '../../target/025-refine/screens');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.LINK_TEST_CHROMIUM });
try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
        const uri = new URL(route.request().url());
        const asset = uri.origin === 'https://launcher.test' && assets.get(uri.pathname);
        if (!asset) return route.abort();
        return route.fulfill({ contentType: asset.type, body: typeof asset.data === 'string' ? asset.data : Buffer.from(asset.data) });
    });
    await page.goto('https://launcher.test/launcher/');
    page.setDefaultTimeout(4000);
    async function checkBoth(text, file) {
        for (const id of ['tile', 'settings']) {
            await page.locator('#' + id).getByText(text, { exact: false }).first().waitFor({ state: 'visible' });
        }
        const transfer = ['downloading', 'paused', 'interrupted'].includes(file);
        if (file !== 'downloaded') {
            assert.match(await page.locator('#settings').innerText(),
                transfer ? /휴대폰에서 시작한 다운로드/ : /휴대폰에서 요청한 작업/);
            for (const id of ['tile', 'settings']) {
                const card = page.locator('#' + id);
                const bar = card.getByRole('progressbar');
                assert.equal(await bar.count(), 1);
                if (transfer) {
                    assert.equal(await bar.getAttribute('aria-valuenow'), '59');
                    assert.match(await card.innerText(), /59%/);
                    assert.match(await card.innerText(), /9\.16 GiB\s*\/\s*15\.43 GiB/);
                } else {
                    assert.equal(await bar.getAttribute('aria-valuenow'), null);
                    assert.match(await bar.getAttribute('aria-label'), new RegExp(text));
                    assert.doesNotMatch(await card.innerText(), /%|\b(?:B|KB|MB|GB|GiB)\b/);
                    assert.equal(await bar.locator('div').evaluate(node => getComputedStyle(node).animationName),
                        'progress-indeterminate');
                }
            }
        }
        if (file === 'paused') assert.doesNotMatch(await page.locator('main').innerText(), /다운로드 중/);
        await page.screenshot({ path: join(output, 'launcher-' + file + '.png'), animations: 'disabled' });
        console.log('PASS home and settings', file);
    }
    try {
        await checkBoth('59%', 'downloading');
        await page.locator('#tile').getByRole('button', { name: '다운로드 일시정지' }).click();
        await checkBoth('일시정지됨', 'paused');
        await page.locator('#settings').getByRole('button', { name: '다운로드 재개' }).click();
        await page.locator('#tile').getByRole('button', { name: '다운로드 일시정지' }).waitFor();
        await page.locator('#interrupt').dispatchEvent('click');
        await checkBoth('전송 중단', 'interrupted');
        await page.locator('#tile').getByRole('button', { name: '다운로드 재개' }).click();
        await page.locator('#settings').getByRole('button', { name: '다운로드 일시정지' }).waitFor();
        await page.locator('#verify').dispatchEvent('click');
        await checkBoth('파일 확인 중', 'verifying');
        await page.locator('#finish').dispatchEvent('click');
        await checkBoth('다운로드 완료', 'downloaded');
        assert.equal(await page.getByRole('progressbar').count(), 0);
        await page.reload();
        await page.locator('#tile').getByRole('progressbar').waitFor();
        await page.locator('#verify').dispatchEvent('click');
        for (const [phase, label] of [['installing', '설치 중'], ['checking', '설치 결과 확인 중']]) {
            await page.locator('#' + phase).dispatchEvent('click');
            await checkBoth(label, phase);
            assert.equal(await page.getByRole('button', { name: '다운로드 취소' }).count(), 0);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await page.locator('#tile [role=progressbar] > div').evaluate(node =>
            getComputedStyle(node).animationName), 'none');
        await page.locator('#completed').dispatchEvent('click');
        await page.locator('#settings').getByText('2.4.3', { exact: false }).first().waitFor();
        await page.waitForFunction(() => !document.querySelector('main').innerText.includes('2.4.2') &&
            !document.querySelector('main').innerText.includes('지금 업데이트') && !document.querySelector('[role=progressbar]'));
        assert.doesNotMatch(await page.locator('main').innerText(), /다운로드 완료|설치 안 함/);
        await page.screenshot({ path: join(output, 'launcher-completed.png'), animations: 'disabled' });
        console.log('PASS refreshed 2.4.3 on home and settings, no Update button');
        assert.deepEqual(errors, []);
    } catch (error) {
        console.error(errors.slice(0,3), (await page.locator('body').innerText()).slice(0,420));
        throw error;
    }
} finally {
    await browser.close();
}
