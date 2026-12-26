import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { openTransferPage } from './launcher.mjs';

const output = resolve(import.meta.dirname, '../../target/025-refine/screens');
await mkdir(output, { recursive: true });
const { browser, page, errors } = await openTransferPage();
try {
    await page.goto('https://launcher.test/launcher/');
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
        const prefix = new URL(page.url()).searchParams.has('refine') ? 'launcher-refine-' : 'launcher-';
        await page.screenshot({ path: join(output, prefix + file + '.png'), animations: 'disabled' });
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
        await checkBoth('파일 검증 중', 'verifying');
        await page.locator('#finish').dispatchEvent('click');
        await checkBoth('다운로드 완료', 'downloaded');
        assert.equal(await page.getByRole('progressbar').count(), 0);
        await page.reload();
        await page.locator('#tile').getByRole('progressbar').waitFor();
        await page.locator('#verify').dispatchEvent('click');
        for (const [phase, label] of [['installing', '설치 중'], ['checking', '설치 버전 확인 중']]) {
            await page.locator('#' + phase).dispatchEvent('click');
            await checkBoth(label, phase);
            assert.equal(await page.getByRole('button', { name: '다운로드 취소' }).count(), 0);
        }
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await page.locator('#tile [role=progressbar] > div').evaluate(node =>
            getComputedStyle(node).animationName), 'none');
        await page.locator('#completed').dispatchEvent('click');
        for (const id of ['tile', 'settings']) {
            await page.locator('#' + id).getByText('2.4.3 · 설치 완료').waitFor();
        }
        await page.locator('#settings').getByText('2.4.3', { exact: false }).first().waitFor();
        await page.waitForFunction(() => !document.querySelector('main').innerText.includes('2.4.2') &&
            !document.querySelector('main').innerText.includes('지금 업데이트') && !document.querySelector('[role=progressbar]'));
        assert.doesNotMatch(await page.locator('main').innerText(), /다운로드 완료|설치 안 함/);
        await page.screenshot({ path: join(output, 'launcher-completed.png'), animations: 'disabled' });
        console.log('PASS refreshed 2.4.3 on home and settings, no Update button');

        const manualButtons = page.locator('main').getByRole('button', { name: /^(?:지금 )?(설치|재설치|업데이트)$/ });
        const idleDisconnected = async () => {
            await manualButtons.first().waitFor({ state: 'detached' });
            assert.equal(await page.getByRole('progressbar').count(), 0);
            assert.ok(await page.locator('#tile [data-slot=software-card-start]').isDisabled());
            assert.equal(await page.locator('body').getAttribute('data-mutation'), null);
        };
        await page.locator('#tile').getByText('2.4.3 · 설치 완료').waitFor({ state: 'detached' });
        await idleDisconnected();

        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.goto('https://launcher.test/launcher/?manual&software=RefinePlus');
        const connectedControls = async () => {
            for (const id of ['tile', 'settings', 'details']) {
                await page.locator('#' + id).getByRole('button', { name: '지금 업데이트' }).waitFor();
            }
            for (const name of ['설치', '재설치'])
                await page.locator('#details').getByRole('button', { name, exact: true }).waitFor();
        };
        await connectedControls();
        await page.locator('#disconnect').dispatchEvent('click');
        await idleDisconnected();
        await page.locator('#connect').dispatchEvent('click');
        await connectedControls();
        await page.locator('#start').dispatchEvent('click');
        for (const id of ['tile', 'settings', 'details']) {
            await page.locator('#' + id).getByRole('progressbar').waitFor();
        }
        await page.locator('#disconnect').dispatchEvent('click');
        await page.locator('#verify').dispatchEvent('click');
        for (const id of ['tile', 'settings', 'details']) {
            await page.locator('#' + id).getByText('파일 검증 중').waitFor();
        }
        assert.equal(await manualButtons.count(), 0);
        assert.equal(await page.locator('body').getAttribute('data-mutation'), null);
        console.log('PASS connected, lost and recovered sensor, manual buttons on home/settings/details, active Link job');

        await page.goto('https://launcher.test/launcher/?refine');
        await page.locator('#settings').getByText('2.3.8', { exact: false }).first().waitFor();
        await idleDisconnected();
        await page.locator('#start').dispatchEvent('click');
        await checkBoth('59%', 'downloading');
        await page.locator('#verify').dispatchEvent('click');
        await checkBoth('파일 검증 중', 'verifying');
        await page.locator('#finish').dispatchEvent('click');
        await checkBoth('2.3.9 · 다운로드 완료', 'downloaded');
        assert.equal(await manualButtons.count(), 0);
        console.log('PASS standalone Refine with no sensor and no install permission');

        // Only one page is mounted. The host drops the first subscribe, the install transition
        // and the final notification, so recovery must use the existing read-only subscription.
        const changePage = async path => {
            const before = Number(await page.locator('body').getAttribute('data-subscriptions'));
            await page.evaluate(next => { location.hash = next; }, path);
            await page.waitForFunction(value => Number(document.body.dataset.subscriptions) > value, before);
        };
        const onlyProgress = async (selector, label, percent = null) => {
            const panel = page.locator(selector);
            await panel.getByText(label, { exact: false }).first().waitFor();
            const bar = panel.getByRole('progressbar');
            await bar.waitFor({ state: 'visible' });
            assert.equal(await page.getByRole('progressbar').count(), 1);
            assert.equal(await bar.getAttribute('aria-valuenow'), percent);
            assert.equal(await page.locator('footer').count(), 0);
            assert.equal(await panel.getByRole('button', { name: /^설치$|지금 설치/ }).count(), 0);
            if (selector === '#tile') {
                assert.ok(await panel.locator('[data-slot=software-card-start]').isDisabled());
            }
        };
        for (const [product, version] of [['view', '2026.7.30'], ['gameday', '2026.11.9']]) {
            await page.goto('https://launcher.test/launcher/?' + product + '#/settings');
            await page.getByRole('heading', { name: 'Settings' }).waitFor();
            await page.waitForFunction(() => Number(document.body.dataset.subscriptions) >= 2);
            await changePage('/home');
            await idleDisconnected();
            await changePage('/settings/software');
            await page.locator('#settings').getByText(product, { exact: false }).first().waitFor();
            assert.equal(await manualButtons.count(), 0);
            await changePage('/settings');
            await page.locator('#start').dispatchEvent('click');
            assert.equal(await page.getByRole('progressbar').count(), 0);
            await changePage('/home');
            await onlyProgress('#tile', '50%', '50');
            await changePage('/settings/software');
            await onlyProgress('#settings', '50%', '50');
            await page.locator('#verify').dispatchEvent('click');
            await onlyProgress('#settings', '파일 검증 중');
            await changePage('/settings');
            await page.locator('#miss-install').dispatchEvent('click');
            await changePage('/home');
            await onlyProgress('#tile', '설치 중');
            assert.doesNotMatch(await page.locator('#tile').innerText(), /%|GiB|MiB/);
            await page.screenshot({ path: join(output, 'launcher-' + product + '-installing.png'), animations: 'disabled' });
            await changePage('/settings/software');
            await onlyProgress('#settings', '설치 중');
            await page.locator('#checking').dispatchEvent('click');
            await onlyProgress('#settings', '설치 버전 확인 중');
            await changePage('/home');
            await onlyProgress('#tile', '설치 버전 확인 중');
            await page.locator('#miss-completion').dispatchEvent('click');
            await page.getByRole('progressbar').waitFor({ state: 'detached', timeout: 6000 });
            await page.locator('#tile').getByText(version + ' · 설치 완료').waitFor();
            await changePage('/settings/software');
            await page.locator('#settings').getByText(version + ' · 설치 완료').waitFor();
            await page.locator('#settings').getByText(version + ' · 설치 완료').waitFor({ state: 'detached' });
            await page.locator('#settings').getByText(version, { exact: false }).first().waitFor();
            assert.equal(await page.getByRole('progressbar').count(), 0);
            assert.equal(await page.getByRole('button', { name: /^설치$|지금 설치/ }).count(), 0);
            await changePage('/home');
            await idleDisconnected();
            assert.doesNotMatch(await page.locator('main').innerText(), /설치 완료/);
            console.log('PASS', product, 'from Settings to Home, dropped subscribe, install and completion, confirmed', version);
        }
        assert.deepEqual(errors, []);
    } catch (error) {
        console.error(errors.slice(0,3), (await page.locator('body').innerText()).slice(0,420));
        throw error;
    }
} finally {
    await browser.close();
}
