import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { openTransferPage } from './launcher.mjs';

const output = resolve(process.env.LINK_TEST_SCREENS || resolve(import.meta.dirname, '../../target/025-refine/screens'));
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
        await page.goto('https://launcher.test/launcher/?sync&view#/settings/software');
        await page.waitForFunction(() => Number(document.body.dataset.subscriptions) > 0);
        const publish = (seq, phase, received) => page.evaluate(status => window.transfer.receive(status, true), {
            job_id: 'ccdb80e2-dfb2-470c-9551-7af5fdf87032', release_id: 'view-release-setup-2026.7.30',
            job_action: 'setup', seq, phase, received, total: 1380713424,
        });
        await publish(1, 'downloading', 650000000);
        await page.getByText('다운로드 후 자동 설치', { exact: false }).first().waitFor();
        await page.waitForTimeout(1150); // Two real samples at least one second apart.
        await publish(2, 'downloading', 690356712);
        await onlyProgress('#settings', '50%', '50');
        await page.getByText(/초 · 약/).first().waitFor({ timeout: 3500 });
        await page.screenshot({ path: join(output, 'launcher-planned.png'), animations: 'disabled' });
        await page.getByRole('button', { name: '다운로드 취소' }).click();
        await page.getByRole('alertdialog').waitFor();
        await page.screenshot({ path: join(output, 'launcher-cancel.png'), animations: 'disabled' });
        await publish(3, 'verifying', 1380713424);
        await onlyProgress('#settings', '파일 검증 중');
        await page.getByRole('alertdialog').waitFor({ state: 'detached', timeout: 3000 });
        assert.doesNotMatch(await page.locator('main').innerText(), /초 · 약/);
        assert.deepEqual(await page.evaluate(() => window.transfer.requests), []);
        console.log('PASS planned action, sampled speed and ETA, stale cancel confirmation dismissed');
        for (const [action, total] of [['setup', 3529745647], ['update', 3529744680]]) {
            await page.goto('https://launcher.test/launcher/?sync&aimy&' + action + '#/settings/software');
            await page.waitForFunction(() => Number(document.body.dataset.subscriptions) > 0);
            const send = (seq, phase, version) => page.evaluate(status => window.transfer.receive(status, true), {
                job_id: 'ccdb80e2-dfb2-470c-9551-7af5fdf87032', release_id: 'aimy-release-' + action + '-0.1.22',
                job_action: action, seq, phase, received: total, total, version,
            });
            await send(1, 'verifying');
            await onlyProgress('#settings', '파일 검증 중');
            await send(2, 'installing');
            await onlyProgress('#settings', '설치 중');
            await page.screenshot({ path: join(output, 'aimy-' + action + '.png'), animations: 'disabled' });
            await changePage('/home');
            await send(3, 'checking');
            await onlyProgress('#tile', '설치 버전 확인 중');
            await send(4, 'completed', '0.1.22');
            await page.locator('#tile').getByText('0.1.22 · 설치 완료').waitFor({ timeout: 6000 });
            assert.deepEqual(await page.evaluate(() => window.transfer.requests), []);
            console.log('PASS AIMY', action, 'verified installation phases and version on settings and home');
        }
        await page.goto('https://launcher.test/launcher/?queue');
        await page.locator('#Aimy').getByText('다운로드 대기').waitFor({timeout:6000});
        await page.locator('#View').getByText('설치 대기').waitFor();
        await page.screenshot({path:join(output,'queue.png'),animations:'disabled'});
        await page.locator('#View').getByRole('button',{name:'다운로드 일시정지'}).click();
        await page.locator('#View').getByText('일시정지됨').waitFor();
        await page.locator('#Aimy').getByText('다운로드 대기').waitFor();
        await page.getByText('전체 일시정지').click();
        await page.waitForFunction(()=>document.querySelectorAll('button[aria-label="다운로드 재개"]').length===3);
        await page.getByText('전체 재개').click();
        await page.waitForFunction(()=>document.querySelectorAll('button[aria-label="다운로드 일시정지"]').length===3);
        await page.getByText('전체 취소').click();
        await page.getByRole('alertdialog').getByText('그대로 두기').click();
        await page.getByRole('alertdialog').waitFor({state:'hidden'});
        assert.equal(await page.getByRole('button',{name:'다운로드 일시정지'}).count(),3);
        await page.getByText('전체 취소').click();
        await page.getByRole('alertdialog').getByRole('button',{name:'전체 취소'}).click();
        await page.waitForFunction(()=>document.querySelectorAll('button[aria-label="다운로드 일시정지"]').length===0);
        await page.getByRole('button',{name:'파일만 다운로드'}).click();
        await page.getByRole('button',{name:/2026\.11\.9/}).click();
        await page.waitForFunction(()=>document.body.dataset.fileAction==='stageFile');
        console.log('PASS queue, installation wait, per-job and all controls, native file picker');
        assert.deepEqual(errors, []);
    } catch (error) {
        console.error(errors.slice(0,3), (await page.locator('body').innerText()).slice(0,420));
        throw error;
    }
} finally {
    await browser.close();
}
