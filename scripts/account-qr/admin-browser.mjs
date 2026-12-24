import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export async function virtualPcInBrowser({ base, admin, pending, completed, checkConnection, checkControls, checkDelay, checkMember, check }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        const report = page.locator('#virtual-report');
        const click = name => report.getByRole('button', { name, exact: true }).click();
        const login = async (key, phase = '등록 전') => {
            await page.fill('#key', key);
            await page.click('#login button');
            await report.getByText(phase, { exact: true }).waitFor();
        };
        await login(admin.token);
        assert.equal(await report.locator('button').count(), 0);
        await page.click('#logout');
        await login(admin.virtualPc.token);
        await click('QR 발급');
        await click('모의 앱으로 신청');
        await report.getByText('신청자 확인', { exact: true }).waitFor();
        await pending();
        check(await page.innerText('body'));
        await click('신청 승인');
        const sent = [];
        let latest;
        await page.route('**/virtual-pc', async route => {
            if (route.request().method() !== 'POST') return route.continue();
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            latest = await response.json();
            check(latest);
            sent.push(route.request().postDataJSON().step);
            if (sent.length === 1) return route.abort();
            return route.fulfill({ response });
        });
        await click('런처 열기');
        await report.getByText('모의 결과 일치').waitFor();
        await page.locator('#virtual-message').getByText(/응답을 확인하지 못했습니다/).waitFor();
        assert.deepEqual(sent, ['open']);
        assert.equal(await report.getByText('window_visible').count(), 2);
        check(await page.innerText('body'));
        if (process.env.LINK_ADMIN_VIRTUAL_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_VIRTUAL_SCREENSHOT });
        await page.setViewportSize({ width: 390, height: 840 });
        assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
        await click('같은 요청 키로 재전송');
        await page.locator('#virtual-message:empty').waitFor({ state: 'attached' });
        assert.deepEqual(sent, ['open', 'retry']);
        await click('요청 이력');
        await page.locator('#detail').getByText(/가상 PC의 모의 결과/).waitFor();
        assert.equal(await page.locator('tbody tr').count(), 2);
        await page.click('[data-view=virtual]');
        await report.getByText('모의 결과 일치').waitFor();
        await completed();
        await click('PC 연결 끊기');
        await report.getByText('오프라인', { exact: true }).waitFor();
        assert.equal(await report.getByRole('button', { name: '창 상태 조회' }).count(), 0);
        assert.equal(await report.getByRole('button', { name: /잠금|점유/ }).count(), 0);
        await click('새 요청 키로 열기');
        await report.getByText(/HTTP 409 · device_offline/).waitFor();
        await click('같은 요청 키로 재전송');
        await report.getByText(/기존 명령 ID와 결과 일치/).waitFor();
        await checkConnection(false);
        check(await page.innerText('body'));
        assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
        if (process.env.LINK_ADMIN_VIRTUAL_MOBILE) {
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: process.env.LINK_ADMIN_VIRTUAL_MOBILE, fullPage: true });
        }
        await click('요청 이력');
        await page.locator('tbody tr').filter({ hasText: 'device_offline' }).click();
        await page.locator('#detail').getByText('생성 전 거절').waitFor();
        assert.equal(await page.locator('tbody tr').count(), 4);
        await page.click('[data-view=virtual]');
        await report.getByText(/기존 명령 ID와 결과 일치/).waitFor();
        await page.setViewportSize({ width: 1440, height: 920 });
        if (process.env.LINK_ADMIN_OFFLINE_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_OFFLINE_SCREENSHOT });
        await click('PC 재접속');
        await report.getByText('온라인', { exact: true }).waitFor();
        await click('같은 요청 키로 재전송');
        await page.locator('#virtual-message:empty').waitFor({ state: 'attached' });
        await report.getByText(/모의 실행 1회/).waitFor();
        await checkConnection(true);
        const labels = {
            open: '런처 열기', minimize: '최소화', maximize: '최대화', launcher_status: '창 상태 조회',
            device_status: '장비 상태 조회', retry: '같은 요청 키로 재전송', disconnect: 'PC 연결 끊기',
            offline_open: '새 요청 키로 열기', reconnect: 'PC 재접속',
            lock: '잠금 설정', unlock: '잠금 해제', occupy: '점유 설정', release: '점유 해제',
            disconnect_monitor: '장비 해제', reconnect_monitor: '장비 재연결',
            delay_results: '지연 설정', immediate_results: '지연 해제',
            member_apply: 'Member 신청', member_approve: 'Member 승인', member_reject: 'Member 신청 거절',
            member_revoke: 'Member 권한 회수', member_open: 'Member로 런처 열기', member_check: '접근 차단 확인',
        };
        async function run(step) {
            const count = sent.length;
            await click(labels[step]);
            await page.locator('#virtual-message:empty').waitFor({ state: 'attached' });
            assert.deepEqual(sent.slice(count), [step]);
            return latest;
        }
        await checkControls(async step => {
            if (step === 'disconnect_monitor') await page.setViewportSize({ width: 390, height: 840 });
            if (step === 'reconnect_monitor') await page.setViewportSize({ width: 1440, height: 920 });
            await run(step);
            const { http, conditions, online, monitor } = latest;
            const failed = http.state === 'failed';
            await report.getByText(failed ? '모의 실행 실패 · 결과 일치' : '모의 결과 일치', { exact: true }).waitFor();
            const outcomes = await report.locator('.observation dt:text-is("결과") + dd').allTextContents();
            assert.deepEqual(outcomes, [http.outcome, http.outcome]);
            assert.deepEqual(await report.locator('.entry .badge').allTextContents(),
                [({ connected: '연결됨', disconnected: '연결 해제됨' })[monitor] ?? '미확인',
                    ...[conditions.locked, conditions.occupied].map(active => active ? '설정됨' : '해제됨'), '즉시']);
            assert.equal(await report.getByRole('button', { name: /잠금|점유/ }).count(), online ? 2 : 0);
            assert.deepEqual(await report.getByRole('button', { name: /장비 해제|장비 재연결/ }).allTextContents(),
                online ? [monitor === 'connected' ? '장비 해제' : '장비 재연결'] : []);
            if (http.action === 'device.status') {
                const observedAt = new Date(http.observed_at_ms).toISOString();
                assert.deepEqual(await report.locator('.observation time').evaluateAll(nodes => nodes.map(n => n.dateTime)),
                    [observedAt, observedAt]);
                assert.equal(await report.getByText(/마지막 조회 이후 장비 연결 상태가 바뀌었습니다/).count(),
                    online && http.outcome !== 'device_' + monitor ? 1 : 0);
                if (step === 'device_status' && monitor === 'disconnected' && process.env.LINK_ADMIN_MONITOR_MOBILE) {
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({ path: process.env.LINK_ADMIN_MONITOR_MOBILE, fullPage: true });
                }
                if (step === 'reconnect_monitor' && process.env.LINK_ADMIN_MONITOR_SCREENSHOT) {
                    await page.screenshot({ path: process.env.LINK_ADMIN_MONITOR_SCREENSHOT, fullPage: true });
                }
            }
            if (failed) {
                assert.equal(await report.getByText('관찰 없음', { exact: true }).count(), 2);
                await report.getByText(/모의 실행 1회 · 서버 저장 확인/).waitFor();
                if (step === 'unlock') {
                    // A different failure in the subscription is not a successful comparison.
                    await page.route('**/virtual-pc', route => route.fulfill({ json: {
                        ...latest, subscription: { ...latest.subscription, outcome: 'simulator_busy' },
                    } }), { times: 1 });
                    await page.click('#check-virtual');
                    await report.getByText('모의 결과 불일치').waitFor();
                    await page.click('#check-virtual');
                    await report.getByText('모의 실행 실패 · 결과 일치').waitFor();
                }
                if (step === 'minimize' && conditions.locked && process.env.LINK_ADMIN_LOCK_SCREENSHOT) {
                    await page.screenshot({ path: process.env.LINK_ADMIN_LOCK_SCREENSHOT, fullPage: true });
                }
                if (step === 'open' && conditions.occupied && process.env.LINK_ADMIN_BUSY_MOBILE) {
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({ path: process.env.LINK_ADMIN_BUSY_MOBILE, fullPage: true });
                }
            }
            if (step === 'maximize' && !conditions.locked) await page.setViewportSize({ width: 390, height: 840 });
            if (step === 'device_status' && !conditions.occupied) {
                assert.equal(outcomes[0], 'device_connected');
                await report.getByText('최대화됨', { exact: true }).waitFor();
                await report.getByText('연결됨', { exact: true }).waitFor();
                if (process.env.LINK_ADMIN_CONTROLS_MOBILE) {
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({ path: process.env.LINK_ADMIN_CONTROLS_MOBILE, fullPage: true });
                }
                await page.setViewportSize({ width: 1440, height: 920 });
            }
            if (step === 'launcher_status' && http.outcome === 'window_normal' && !conditions.locked &&
                process.env.LINK_ADMIN_CONTROLS_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_CONTROLS_SCREENSHOT });
            assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
            check(await page.innerText('body'));
            return latest;
        });
        await checkDelay(async step => {
            if (step === 'minimize') await page.setViewportSize({ width: 1440, height: 920 });
            if (step === 'open') await page.setViewportSize({ width: 390, height: 840 });
            const result = await run(step);
            await report.getByText(result.conditions.delay_ms ? '10초 지연' : '즉시', { exact: true }).waitFor();
            if (result.http.state === 'running') {
                await report.getByText('모의 Agent 결과 보고 대기 중').waitFor();
                assert.deepEqual(await report.locator('button').allTextContents(), [labels.retry, '요청 이력']);
                assert.equal(await report.getByText('실행 중', { exact: true }).count(), 2);
                assert.equal(await report.getByText('대기 중', { exact: true }).count(), 2);
                assert.equal(await report.getByText(/실행 중 재전송에서 같은 명령 ID/).count(), step === 'retry' ? 1 : 0);
                assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
                check(await page.innerText('body'));
                if (step === 'retry' && process.env.LINK_ADMIN_DELAY_SCREENSHOT) {
                    await page.screenshot({ path: process.env.LINK_ADMIN_DELAY_SCREENSHOT, fullPage: true });
                }
            }
            return result;
        }, async ({ http }) => {
            // The regular two-second refresh must complete the comparison without a POST.
            const failed = http.state === 'failed';
            await report.getByText(failed ? '모의 실행 실패 · 결과 일치' : '모의 결과 일치', { exact: true }).waitFor();
            assert.equal(await report.getByText(http.outcome, { exact: true }).count(), 2);
            assert.equal(await report.getByText(http.id, { exact: true }).count(), 2);
            await report.getByText(/모의 실행 1회 · 서버 저장 확인/).waitFor();
            if (failed) assert.equal(await report.getByText('관찰 없음', { exact: true }).count(), 2);
        });
        await page.click('#logout');
        await login(admin.token, 'Owner 등록 완료');
        assert.equal(await report.getByText('설정됨', { exact: true }).count(), 2);
        await report.getByText('10초 지연', { exact: true }).waitFor();
        await report.getByText('연결 해제됨', { exact: true }).waitFor();
        assert.deepEqual(await report.locator('button').allTextContents(), ['요청 이력']);
        await page.click('#logout');
        await login(admin.virtualPc.token, 'Owner 등록 완료');
        await checkMember(async step => {
            if (step === 'member_approve') await page.setViewportSize({ width: 1440, height: 920 });
            if (step === 'member_revoke') await page.setViewportSize({ width: 390, height: 840 });
            const result = await run(step);
            const { member } = result;
            if (!member) return result;
            const phase = { pending: '승인 대기', approved: '공유 중', rejected: '신청 거절', revoked: '권한 회수' };
            await report.getByText(phase[member.phase], { exact: true }).waitFor();
            const shared = ['pending', 'approved'].includes(member.phase);
            assert.equal(await report.getByRole('button', { name: '내 시험 초기화' }).count(), shared ? 0 : 1);
            assert.equal(await report.getByRole('button', { name: labels.member_open }).count(),
                member.phase === 'approved' && result.online ? 1 : 0);
            if (member.blocked === 'new') await report.getByText(/새 명령 거절 · HTTP 404/).waitFor();
            if (member.blocked === 'new_and_saved') await report.getByText(/같은 키 재전송 모두 HTTP 404/).waitFor();
            if (step === 'member_open') {
                await report.getByText(/Member 요청 · 모의 실행 1회/).waitFor();
                assert.equal(await report.getByText(result.http.id, { exact: true }).count(), 2);
                if (process.env.LINK_ADMIN_MEMBER_SCREENSHOT) {
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({ path: process.env.LINK_ADMIN_MEMBER_SCREENSHOT, fullPage: true });
                }
                await page.click('#logout');
                await login(admin.token, '공유 중');
                assert.deepEqual(await report.locator('button').allTextContents(), ['요청 이력']);
                await page.click('#logout');
                await login(admin.virtualPc.token, '공유 중');
            }
            if (step === 'member_revoke') {
                await report.getByText(/구독 · PC와 명령 없음/).waitFor();
                assert.equal(await report.locator('.observation').count(), 0);
                assert.equal(await report.getByRole('button', { name: labels.retry }).count(), 0);
            }
            if (step === 'minimize') {
                await report.getByText(/Owner 요청 · 모의 실행 1회/).waitFor();
                if (process.env.LINK_ADMIN_MEMBER_MOBILE) {
                    await page.evaluate(() => window.scrollTo(0, 0));
                    await page.screenshot({ path: process.env.LINK_ADMIN_MEMBER_MOBILE, fullPage: true });
                }
            }
            check(await page.innerText('body'));
            assert.ok(await page.locator('body').evaluate(el => el.scrollWidth <= el.clientWidth));
            return result;
        });
        const beforeReset = sent.length;
        page.once('dialog', dialog => dialog.dismiss());
        await click('내 시험 초기화');
        assert.equal(sent.length, beforeReset);
        page.once('dialog', dialog => dialog.accept());
        await click('내 시험 초기화');
        await report.getByText('등록 전', { exact: true }).waitFor();
        assert.equal(sent.filter(step => step === 'reset').length, 1);
        await page.click('#logout');
        assert.equal(await report.textContent(), '');
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium 1440/390px, read-only, lost reply, v4 actions, lock, occupancy, monitor changes, offline history, reconnect, reset and logout');
    } finally { await browser.close(); }
}

async function checkReadOnlyMember(page) {
    await page.locator('#detail .member').first().getByText('해제 영향 보기').click();
    await page.locator('#impact .keep').waitFor();
    assert.equal(await page.innerText('#preview-title'), 'Member 해제 영향 미리보기');
    assert.equal(await page.innerText('#preview-access'), '읽기 전용');
    assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
    await page.click('#close-preview');
}

async function openAccountImpact(page, account) {
    if (account) await page.locator('tr[data-id="' + account + '"]').click();
    await page.getByRole('button', { name: 'Link 등록 초기화 영향 보기' }).click();
    await page.locator('#impact .keep').waitFor();
    assert.equal(await page.innerText('#preview-access'), '읽기 전용');
    assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
    assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
    return page.innerText('#impact');
}

export async function resetTrialInBrowser({ base, admin, before, check }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        const open = async token => {
            await page.fill('#key', token);
            await page.click('#login button');
            await page.click('[data-view=resets]');
            await page.click('#trial-preview');
            await page.locator('#impact .keep').waitFor();
            assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        };
        await open(admin.token);
        assert.equal(await page.innerText('#preview-access'), '읽기 전용');
        assert.ok(await page.isHidden('#reset-controls'));
        const text = await page.innerText('#impact');
        for (const value of [before.trial, '휴대폰 3대', '공유 권한 회수', '대기 신청 취소', 'Agent 세션 종료',
            '명령 2건 · 요청 키 2건', ...before.accounts.flatMap(a => [a.account, ...a.phones]),
            ...before.pcs.map(p => p.device_id)]) assert.ok(text.includes(value), value);
        check(text);
        await page.click('#close-preview');
        await page.click('#logout');
        await open(admin.trialReset.token);
        assert.ok(await page.isDisabled('#prepare-reset'));
        if (process.env.LINK_ADMIN_TRIAL_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_TRIAL_SCREENSHOT });
        await page.setViewportSize({ width: 390, height: 840 });
        await page.selectOption('#reason', 'test_cleanup');
        const path = '**/trial/reset';
        const prepared = page.waitForResponse(path + '/prepare');
        await page.click('#prepare-reset');
        const id = (await (await prepared).json()).confirmation_id;
        await page.fill('#confirm-input', before.accounts[0].account);
        assert.ok(await page.isDisabled('#execute-reset'));
        await page.fill('#confirm-input', before.trial);
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        let executions = 0;
        await page.route(path, async route => {
            executions++;
            assert.equal((await route.fetch()).status(), 200);
            await route.abort();
        });
        await page.click('#execute-reset');
        await page.locator('#preview-note').getByText(/완료 여부/).waitFor();
        await page.click('#show-resets');
        await page.locator('#detail').getByText('해제 완료').waitFor();
        const detail = await page.innerText('#detail');
        for (const value of [id, before.trial, '등록 PC', '공유 권한', '대기 신청']) assert.ok(detail.includes(value));
        await page.click('#trial-preview');
        await page.locator('#reset-message').getByText(/해제할 등록이나 QR이 없습니다/).waitFor();
        assert.ok(await page.isHidden('#reset-controls'));
        check(await page.innerText('body'));
        assert.deepEqual(errors, []);
        assert.equal(executions, 1);
        console.log('PASS: Chromium trial permissions, typed alias, lost reply, audit and empty state at 1440/390px');
        return id;
    } finally { await browser.close(); }
}

export async function resetAccountInBrowser({ base, admin, account, other, check }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        await page.fill('#key', admin.accountReset.token);
        await page.click('#login button');
        await page.click('[data-view=accounts]');
        const select = async alias => {
            await page.locator('tr[data-id="' + alias + '"]').click();
            await page.getByRole('button', { name: 'Link 등록 초기화 영향 보기' }).click();
            await page.locator('#impact .keep').waitFor();
        };
        await select(other);
        assert.match(await page.innerText('#reset-message'), /모의 이메일 OTP/);
        assert.ok(await page.isHidden('#reset-controls'));
        await page.click('#close-preview');
        await select(account);
        assert.match(await page.innerText('#preview-access'), /시험 계정 초기화 가능/);
        assert.ok(await page.isDisabled('#prepare-reset'));
        await page.setViewportSize({ width: 390, height: 840 });
        await page.selectOption('#reason', 'reregister');
        const path = '**/accounts/' + account + '/reset';
        const prepared = page.waitForResponse(path + '/prepare');
        await page.click('#prepare-reset');
        const id = (await (await prepared).json()).confirmation_id;
        await page.fill('#confirm-input', other);
        assert.ok(await page.isDisabled('#execute-reset'));
        await page.fill('#confirm-input', account);
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        let executions = 0;
        await page.route(path, async route => {
            executions++;
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            await route.abort();
        });
        await page.click('#execute-reset');
        await page.locator('#preview-note').getByText(/완료 여부/).waitFor();
        await page.click('#show-resets');
        await page.locator('#detail').getByText('해제 완료').waitFor();
        const detail = await page.innerText('#detail');
        for (const text of [account, id, '이메일 OTP', '소유 PC']) assert.ok(detail.includes(text));
        check(await page.innerText('body'));
        assert.deepEqual(errors, []);
        assert.equal(executions, 1);
        console.log('PASS: Chromium account guards, full alias, lost reply and audit without retry at 1440/390px');
        return id;
    } finally { await browser.close(); }
}

export async function resetPhoneInBrowser({ base, admin, account, target, kept, check }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        await page.fill('#key', admin.phoneReset.token);
        await page.click('#login button');
        await page.click('[data-view=accounts]');
        const impact = await openAccountImpact(page, account);
        assert.ok(impact.includes(target) && impact.includes(kept));
        await page.click('#close-preview');
        await page.click('[data-view=devices]');
        assert.equal(await page.innerText('#access'), '휴대폰 해제 가능');
        await checkReadOnlyMember(page);
        await page.getByRole('button', { name: '등록 초기화 영향 보기' }).click();
        await page.locator('#impact .keep').waitFor();
        assert.equal(await page.innerText('#preview-access'), '읽기 전용');
        assert.ok(await page.isHidden('#reset-controls'));
        await page.click('#close-preview');
        async function selectPhone(alias) {
            await page.click('[data-view=accounts]');
            await page.locator('tr[data-id="' + account + '"]').click();
            await page.locator('#detail .phone').filter({ hasText: alias }).getByText('해제 영향 보기').click();
            await page.locator('#impact .keep').waitFor();
        }
        await selectPhone(target);
        assert.ok((await page.innerText('#impact')).includes(kept));
        assert.ok(await page.locator('#reason option[value=owner_change]').evaluate(el => el.hidden));
        assert.ok(await page.isDisabled('#prepare-reset'));
        await page.selectOption('#reason', 'test_cleanup');
        const preparePath = '**/phones/' + target + '/reset/prepare';
        await page.route(preparePath, async route => {
            const response = await route.fetch();
            const data = await response.json();
            data.preview.phone = kept;
            await route.fulfill({ response, json: data });
        }, { times: 1 });
        await page.click('#prepare-reset');
        await page.locator('#preview-note').getByText(/대상과 변경 내용/).waitFor();
        assert.ok(await page.isHidden('#confirmation'));
        await page.click('#recheck');
        await page.setViewportSize({ width: 390, height: 840 });
        await page.selectOption('#reason', 'reregister');
        const prepared = page.waitForResponse(preparePath);
        await page.click('#prepare-reset');
        const id = (await (await prepared).json()).confirmation_id;
        await page.locator('#confirmation').waitFor();
        await page.fill('#confirm-input', kept);
        assert.ok(await page.isDisabled('#execute-reset'));
        await page.fill('#confirm-input', target);
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        if (process.env.LINK_ADMIN_PHONE_CONFIRM_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_PHONE_CONFIRM_SCREENSHOT });
        await page.click('#execute-reset');
        await page.locator('#preview-note').getByText(/제어 자격을 해제했습니다/).waitFor();
        await page.click('#show-resets');
        await page.locator('#detail').getByText('해제 완료').waitFor();
        const detail = await page.innerText('#detail');
        for (const text of [id, target, account, '재등록 시험', '이메일 OTP']) assert.ok(detail.includes(text), text);
        assert.equal(await page.locator('tbody tr').count(), 1);
        check(await page.innerText('body'));
        await selectPhone(kept);
        assert.match(await page.innerText('#reset-message'), /마지막 휴대폰/);
        assert.equal(await page.innerText('#preview-access'), '해제 불가');
        assert.ok(await page.isHidden('#reset-controls'));
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium phone key, wrong preview, full alias, confirmation, audit and protected last phone at 1440/390px');
        return id;
    } finally {
        await browser.close();
    }
}

export async function resetMemberInBrowser({ base, admin, target, checkPrivate }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const { device_id, application_id, role, account } = target;
        const approved = role === 'member';
        const action = approved ? '공유 권한 회수' : '대기 신청 취소';
        const path = '**/devices/' + device_id + '/members/' + application_id + '/reset';
        const page = await browser.newPage({ viewport: approved ? { width: 390, height: 840 } : { width: 1440, height: 920 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        await page.fill('#key', admin.memberReset.token);
        await page.click('#login button');
        await page.click('#pause');
        await page.click('[data-view=accounts]');
        assert.ok((await openAccountImpact(page, account)).includes(application_id));
        await page.click('#close-preview');
        await page.click('[data-view=devices]');
        assert.equal(await page.innerText('#access'), 'Member 해제 가능');
        await page.locator('tr[data-id="' + device_id + '"]').click();
        await page.getByRole('button', { name: '등록 초기화 영향 보기' }).click();
        await page.locator('#impact .keep').waitFor();
        assert.equal(await page.innerText('#preview-access'), '읽기 전용');
        assert.ok(await page.isHidden('#reset-controls'));
        await page.click('#close-preview');
        await page.locator('#detail .member').filter({ hasText: account }).getByText('해제 영향 보기').click();
        await page.locator('#reset-controls').waitFor();
        assert.ok(await page.isDisabled('#prepare-reset'));
        assert.deepEqual(await page.locator('#reason option:not([hidden])').allTextContents(),
            ['사유 선택', '공유 재신청 시험', '시험 종료 후 정리']);
        if (!approved) {
            await page.route(path + '-preview', route => route.fulfill({ json: { ...target, role: 'member' } }), { times: 1 });
            await page.click('#recheck');
            await page.locator('#reset-message').getByText(/다시 선택/).waitFor();
            assert.ok(await page.isHidden('#reset-controls'));
            await page.click('#recheck');
            await page.locator('#reset-controls').waitFor();
        }
        await page.selectOption('#reason', 'test_cleanup');
        await page.route(path + '/prepare', async route => {
            const response = await route.fetch();
            const data = await response.json();
            if (approved) data.preview.application_id = device_id;
            else data.preview.role = 'member';
            await route.fulfill({ response, json: data });
        }, { times: 1 });
        await page.click('#prepare-reset');
        await page.locator('#preview-note').getByText(/대상과 변경 내용/).waitFor();
        assert.ok(await page.isHidden('#confirmation'));
        await page.click('#recheck');
        await page.locator('#reset-controls').waitFor();
        await page.selectOption('#reason', 'reapply');
        const prepared = page.waitForResponse(path + '/prepare');
        await page.click('#prepare-reset');
        const id = (await (await prepared).json()).confirmation_id;
        await page.locator('#confirmation').waitFor();
        assert.equal(await page.innerText('#execute-reset'), action);
        assert.equal(await page.innerText('#confirm-label strong'), application_id.slice(-8));
        await page.fill('#confirm-input', 'xxxxxxxx');
        assert.ok(await page.isDisabled('#execute-reset'));
        await page.fill('#confirm-input', application_id.slice(-8));
        await page.locator('#execute-reset').scrollIntoViewIfNeeded();
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        let commits = 0;
        await page.route(path, async route => {
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            assert.deepEqual(await response.json(), { operation_id: id, device_id, application_id, role, result: 'removed' });
            commits++;
            if (approved) await route.abort('failed');
            else await route.fulfill({ response });
        });
        await page.click('#execute-reset');
        await page.locator('#preview-note').getByText(approved ? /완료 여부/ : /신청을 취소했습니다/).waitFor();
        await page.click('#show-resets');
        await page.locator('#detail').getByText('해제 완료').waitFor();
        const detail = await page.innerText('#detail');
        for (const text of [id, device_id, application_id, account, action, '공유 재신청 시험']) assert.ok(detail.includes(text), text);
        assert.equal(commits, 1);
        assert.equal(await page.locator('tbody tr').count(), 1);
        checkPrivate(await page.innerText('body'));
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium member key, pinned role, ID confirmation and audit for ' + role);
        return id;
    } finally {
        await browser.close();
    }
}

// The action goes to the real disposable DB. Drop just its response to exercise recovery.
export async function resetInBrowser({ base, admin, device, checkPrivate }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(8000);
        await page.goto(base);
        await page.fill('#key', admin.reset.token);
        await page.click('#login button');
        await page.click('[data-view=accounts]');
        await openAccountImpact(page);
        await page.click('#close-preview');
        await page.getByRole('button', { name: '해제 영향 보기' }).click();
        await page.locator('#impact .keep').waitFor();
        assert.equal(await page.innerText('#preview-access'), '읽기 전용');
        assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
        await page.click('#close-preview');
        await page.click('[data-view=devices]');
        await page.locator('tr[data-id="' + device + '"]').click();
        await checkReadOnlyMember(page);
        await page.getByRole('button', { name: '등록 초기화 영향 보기' }).click();
        await page.locator('#reset-controls').waitFor();
        assert.ok(await page.isDisabled('#prepare-reset'));
        await page.selectOption('#reason', 'reregister');
        await page.click('#prepare-reset');
        await page.locator('#confirmation').waitFor();
        await page.fill('#confirm-input', 'xxxxxxxx');
        assert.ok(await page.isDisabled('#execute-reset'));
        await page.click('#recheck');
        assert.equal(await page.inputValue('#confirm-input'), '');
        await page.locator('#reset-controls').waitFor();
        await page.selectOption('#reason', 'reregister');
        const prepared = page.waitForResponse('**/reset/prepare');
        await page.click('#prepare-reset');
        const id = (await (await prepared).json()).confirmation_id;
        await page.fill('#confirm-input', device.slice(-8));
        await page.locator('#execute-reset').scrollIntoViewIfNeeded();
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        if (process.env.LINK_ADMIN_CONFIRM_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_CONFIRM_SCREENSHOT });
        let commits = 0;
        await page.route('**/devices/' + device + '/reset', async route => {
            const response = await route.fetch();
            assert.equal(response.status(), 200);
            assert.deepEqual(await response.json(), { operation_id: id, device_id: device, result: 'removed' });
            commits++;
            await route.abort('failed');
        });
        await page.click('#execute-reset');
        await page.locator('#preview-note').getByText(/완료 여부/).waitFor();
        await page.click('#show-resets');
        await page.locator('#detail').getByText('해제 완료').waitFor();
        assert.equal(await page.inputValue('#search'), id);
        assert.equal(await page.locator('tbody tr').count(), 1);
        assert.match(await page.innerText('#detail'), /재등록 시험/);
        assert.ok((await page.innerText('#detail')).includes(device));
        assert.equal(commits, 1);
        checkPrivate(await page.innerText('body'));
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium change key, reason, confirmation, lost response and operation history at 390px');
        return id;
    } finally {
        await browser.close();
    }
}

async function checkSystem(page, checkPrivate) {
    const report = page.locator('#report');
    const path = '**/system?bucket=*';
    const response = page.waitForResponse(path);
    await page.click('[data-view=system]');
    const data = await (await response).json();
    await report.locator('.issue').first().waitFor();
    const text = await report.innerText();
    checkPrivate(text);
    for (const value of [data.trial, 'link-server ' + data.version, 'HTTP 204', 'v4 · 1대', '미보고', 'KST 만료']) {
        assert.ok(text.includes(value), value);
    }
    assert.equal(await report.locator('.slot').count(), 12);
    assert.ok(await report.locator('.slot rect.rejected').count());
    assert.ok(await page.isHidden('.workspace'));
    if (process.env.LINK_ADMIN_SYSTEM_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_SYSTEM_SCREENSHOT, fullPage: true });
    await page.setViewportSize({ width: 390, height: 840 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.LINK_ADMIN_SYSTEM_MOBILE_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_SYSTEM_MOBILE_SCREENSHOT, fullPage: true });
    const issue = data.trend.recent[0];
    await report.locator('.issue').first().click();
    assert.equal(await page.inputValue('#search'), issue.attempt_id ?? issue.command_id);
    await page.locator('#detail .timeline').waitFor();
    await page.click('[data-view=system]');
    await report.locator('.issue').first().waitFor();
    await page.route(path, route => route.fulfill({ json: {
        ...data, health_http: null, pcs: null, dropped: 2, trend: null,
        test_certificate_expires_ms: data.at_ms - 1,
    } }), { times: 1 });
    await page.click('#check-system');
    await report.getByText('만료됨').waitFor();
    assert.equal(await report.locator('.slot, .issue, .pc-total').count(), 0);
    assert.match(await report.innerText(), /응답 없음/);
    assert.match(await page.innerText('#notice'), /누락/);
    await page.route(path, route => route.fulfill({ status: 503 }), { times: 1 });
    await page.click('#check-system');
    await report.getByText(/서버 상태를 확인할 수 없습니다/).waitFor();
    const longer = page.waitForResponse('**/system?bucket=5m');
    await page.selectOption('#bucket', '5m');
    assert.equal((await (await longer).json()).trend.step_ms, 300000);
    await report.locator('.issue').first().waitFor();
    assert.ok(await page.isHidden('#notice'));
    assert.equal(await page.innerText('#pause'), '갱신 재개');
    await page.setViewportSize({ width: 1440, height: 920 });
    await report.getByText(/등록 PC 보기/).click();
    await page.locator('#detail .member').first().waitFor();
    await page.click('[data-view=requests]');
    assert.equal(await page.innerText('#status'), '갱신 정지');
    console.log('PASS: Chromium server health, error chart, drill-down and failed checks at 1440/390px');
}

// Optional local test. Use an existing playwright-core installation and its matching Chromium.
export async function checkBrowser({ base, admin, checkPrivate, history, device, target, untouched, shared, waiting }) {
    const { chromium } = createRequire(import.meta.url)(resolve(process.env.LINK_ADMIN_BROWSER));
    const browser = await chromium.launch({ headless: true });
    try {
        const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
        const page = await context.newPage();
        const errors = [];
        page.setDefaultTimeout(8000);
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base);
        const login = async value => {
            await page.fill('#key', value);
            await page.click('#login button');
        };
        await login('wrong');
        await page.locator('#error').getByText(/접근 거부/).waitFor();
        await page.route('**/attempts?after=*', route => route.fulfill({ status: 503 }), { times: 1 });
        await page.route('**/system?bucket=*', async route => {
            const data = await (await route.fetch()).json();
            await route.fulfill({ json: { ...data, trend: null, test_certificate_expires_ms: null } });
        }, { times: 1 });
        await login(admin.token);
        await page.locator('#report').getByText(/진단 기록을 읽을 수 없어/).waitFor();
        assert.match(await page.innerText('#report'), /만료 시각 미확인/);
        await page.locator('#report .slot').first().waitFor();
        await page.click('#logout');
        assert.equal(await page.textContent('#report'), '');
        console.log('PASS: Chromium authenticated fallback on failed diagnostics, automatic retry and logout');
        await login(admin.token);
        await page.locator('tbody tr').first().waitFor();
        await page.locator('#detail .timeline').waitFor();
        if (process.env.LINK_ADMIN_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_SCREENSHOT });
        await page.click('#pause');
        await checkSystem(page, checkPrivate);
        const row = history.attempts.find(item => item.kind === 'retry' && item.code === 'window_visible');
        await page.fill('#search', row.command_id);
        assert.equal(await page.locator('tbody tr').count(), 2);
        await page.locator('tbody tr').last().click();
        await page.getByText(/같은 명령의 요청/).waitFor();
        const detail = await page.innerText('#detail');
        assert.ok(detail.includes('허가 저장') && detail.includes('휴대폰 수신·표시') && detail.includes('미확인'));
        assert.equal(await page.inputValue('#search'), row.command_id);
        await page.fill('#search', 'device_offline');
        await page.selectOption('#state', 'rejected');
        await page.getByText(/PC에 전달되지 않았습니다/).waitFor();
        checkPrivate(await page.innerText('body'));
        // Capture only the browser's test copy. Leave the system clipboard untouched.
        await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: async text => { window.testCopy = text; } },
        }));
        await page.getByText('진단 요약 복사').click();
        const download = page.waitForEvent('download');
        await page.getByText('JSON 다운로드').click();
        const saved = await readFile(await (await download).path(), 'utf8');
        assert.equal(saved, await page.evaluate(() => window.testCopy));
        assert.equal(JSON.parse(saved).mobile_display, 'unconfirmed');
        assert.ok(!/account|phone|device_id|attempt_id|command_id|A-[A-F0-9]{10}|P-[A-F0-9]{10}/.test(saved));
        checkPrivate(saved);
        await page.fill('#search', 'no such command');
        await page.locator('#empty').waitFor();
        await page.click('#filters button');
        await page.check('#hide');
        assert.ok(!(await page.innerText('tbody')).includes('software.status'));
        await page.click('[data-view=devices]');
        assert.equal(await page.locator('tbody tr').count(), 2);
        await page.locator('tr[data-id="' + device + '"]').click();
        assert.match(await page.innerText('#detail'), /승인 대기/);
        await checkMemberDialog(page, target, shared, waiting, row.command_id, checkPrivate);
        const openPreview = page.getByRole('button', { name: '등록 초기화 영향 보기' });
        await openPreview.click();
        await page.locator('#impact').getByText(device).waitFor();
        const impact = await page.innerText('#preview');
        for (const text of [target.name, target.owner, ...target.members.map(m => m.account),
            '승인된 Member · 1', '승인 대기 · 1', '유효한 QR 무효화', '현재 세션 종료',
            '명령 ' + target.preserved.commands + '건', '요청 키 ' + target.preserved.request_keys + '건']) {
            assert.ok(impact.includes(text), text);
        }
        checkPrivate(impact);
        assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
        if (process.env.LINK_ADMIN_IMPACT_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_IMPACT_SCREENSHOT });
        // Simulate a changed response, then a retired registration while the dialog stays open.
        const path = '**/devices/' + device + '/reset-preview';
        await page.route(path, route => route.fulfill({ json: untouched }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(/등록 ID와 응답이 다릅니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(untouched.device_id));
        const review_commands = [
            { command_id: row.command_id, action: 'launcher.open', state: 'unknown', code: 'interrupted' },
        ];
        await page.route(path, route => route.fulfill({ json: { ...target, review_commands } }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText('interrupted').waitFor();
        assert.match(await page.innerText('#impact'), /실행이 취소되지 않습니다/);
        await page.setViewportSize({ width: 390, height: 840 });
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.route(path, route => route.fulfill({ status: 404 }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(/더 이상 존재하지 않습니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(target.owner));
        await page.keyboard.press('Escape');
        await page.locator('#preview').waitFor({ state: 'hidden' });
        assert.equal(await page.textContent('#impact'), '');
        await page.locator('tr[data-id="' + untouched.device_id + '"]').click();
        await page.click('#pause');
        await openPreview.click();
        await page.locator('#impact').getByText(untouched.device_id).waitFor();
        assert.match(await page.innerText('#preview'), /명령 0건 · 중복 방지용 요청 키 0건/);
        assert.ok(!(await page.innerText('#impact')).includes(target.owner));
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.route('**/devices/' + untouched.device_id + '/reset-preview',
            route => route.fulfill({ status: 503 }), { times: 1 });
        await page.locator('#impact').getByText(/영향 범위를 확인할 수 없습니다/).waitFor();
        await page.locator('#impact .keep').waitFor();
        assert.ok((await page.innerText('#impact')).includes(untouched.device_id));
        await page.click('#close-preview');
        await page.click('#pause');
        await page.setViewportSize({ width: 1440, height: 920 });
        await page.locator('tr[data-id="' + device + '"]').click();
        console.log('PASS: Chromium reset preview, review warning, retired registration and same-name PC at mobile width');
        await page.locator('#detail .entry button').first().click();
        assert.equal(await page.innerText('#title'), '계정과 휴대폰');
        await checkAccountDialog(page, target, shared, waiting, row.command_id, checkPrivate);
        await checkPhoneDialog(page, shared, waiting, row.command_id, checkPrivate);
        await page.locator('#detail .entry').first().getByText('요청 이력').click();
        assert.match(await page.inputValue('#search'), /^P-/);
        await page.setViewportSize({ width: 390, height: 840 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await context.setOffline(true);
        await page.click('#pause');
        await page.getByText(/수집 중단/).waitFor();
        await context.setOffline(false);
        await page.getByText(/수집 중 ·/).waitFor();
        await page.route('**/attempts?after=*', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...await response.json(), dropped: 1 } });
        });
        await page.locator('#notice').getByText(/누락/).waitFor();
        await page.click('#logout');
        assert.equal(await page.inputValue('#key'), '');
        assert.equal(await page.locator('tbody tr').count(), 0);
        assert.deepEqual(errors, []);
        console.log('PASS: Chromium login, filters, detail, export, PC and phone, pause, reconnect, gap and mobile width');
    } finally {
        await browser.close();
    }
}

async function checkAccountDialog(page, pc, shared, waiting, commandId, checkPrivate) {
    const path = '**/accounts/' + pc.owner + '/reset-preview';
    const response = page.waitForResponse(path);
    const owner = await openAccountImpact(page, pc.owner);
    const data = await (await response).json();
    for (const value of [pc.owner, data.phones[0], pc.name, pc.device_id, '공유 QR 무효화', 'Agent 세션 종료',
        '공유 권한 회수', '대기 신청 취소', ...pc.members.flatMap(m => [m.account, m.application_id]),
        '명령 ' + pc.preserved.commands + '건 · 요청 키 ' + pc.preserved.request_keys + '건',
        '회사 계정과 제품 사용권']) assert.ok(owner.includes(value), value);
    assert.ok(!owner.includes(shared.phone) && !owner.includes(waiting.phone));
    checkPrivate(owner);
    if (process.env.LINK_ADMIN_ACCOUNT_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_ACCOUNT_SCREENSHOT });
    await page.route(path, route => route.fulfill({ json: { ...data, account: waiting.account } }), { times: 1 });
    await page.click('#recheck');
    await page.locator('#impact').getByText(/선택한 계정과 응답이 다릅니다/).waitFor();
    assert.ok(!(await page.innerText('#impact')).includes(pc.device_id));
    await page.setViewportSize({ width: 390, height: 840 });
    const review = { command_id: commandId, device_id: pc.device_id, action: 'launcher.open', state: 'unknown', code: 'interrupted' };
    await page.route(path, route => route.fulfill({ json: {
        ...data, other_history: { ...data.other_history, review_commands: [review] },
    } }), { times: 1 });
    await page.click('#recheck');
    await page.locator('#impact .warning').getByText(/소유 PC의 다른 계정/).waitFor();
    assert.ok((await page.innerText('#impact .warning')).includes(commandId));
    assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
    for (const status of [503, 404]) {
        await page.route(path, route => route.fulfill({ status }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(status === 503 ? /영향 범위를 확인할 수 없습니다/ : /계정 등록을 확인할 수 없습니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(commandId));
    }
    await page.click('#recheck');
    await page.locator('#impact .keep').waitFor();
    assert.equal(await page.locator('#impact .warning').count(), 0);
    await page.click('#close-preview');
    const member = await openAccountImpact(page, shared.account);
    for (const value of ['소유 PC · 1대', '회수되는 공유 권한 · 1건', shared.phone, pc.owner,
        ...shared.devices.map(d => d.device_id)]) assert.ok(member.includes(value), value);
    assert.ok(!member.includes(waiting.account));
    await page.click('#close-preview');
    const pending = await openAccountImpact(page, waiting.account);
    assert.ok(pending.includes('소유 PC · 0대') && pending.includes('취소되는 대기 신청 · 1건'));
    assert.ok(pending.includes(pc.device_id) && !pending.includes(shared.account));
    await page.keyboard.press('Escape');
    await page.locator('#preview').waitFor({ state: 'hidden' });
    assert.equal(await page.textContent('#impact'), '');
    await page.setViewportSize({ width: 1440, height: 920 });
    console.log('PASS: Chromium read-only account preview, owner/member/pending, mismatch, warning and retry at 1440/390px');
}

async function checkMemberDialog(page, target, shared, waiting, commandId, checkPrivate) {
    const approved = target.members.find(m => m.role === 'member');
    const pending = target.members.find(m => m.role === 'pending');
    const path = m => '**/devices/' + target.device_id + '/members/' + m.application_id + '/reset-preview';
    async function open(m) {
        const response = page.waitForResponse(path(m));
        await page.locator('#detail .member').filter({ hasText: m.account }).getByText('해제 영향 보기').click();
        await page.locator('#impact .keep').waitFor();
        assert.equal(await page.innerText('#preview-access'), '읽기 전용');
        assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
        assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
        checkPrivate(await page.innerText('#preview'));
        return (await response).json();
    }
    assert.equal(await page.locator('#detail .member').count(), 2);
    await page.fill('#search', approved.application_id);
    assert.equal(await page.locator('tbody tr').count(), 1);
    const data = await open(approved);
    const text = await page.innerText('#impact');
    const other = shared.devices.find(d => d.device_id !== target.device_id);
    for (const value of [target.device_id, target.owner, approved.application_id, '공유 권한만 회수',
        pending.account, '승인 대기', shared.phone, other.device_id, '명령 ' + data.preserved.commands + '건']) {
        assert.ok(text.includes(value), value);
    }
    assert.ok(!text.includes(waiting.phone));
    if (process.env.LINK_ADMIN_MEMBER_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_MEMBER_SCREENSHOT });
    for (const mismatch of [{ device_id: other.device_id }, { application_id: pending.application_id },
        { account: pending.account }, { role: 'owner' }]) {
        await page.route(path(approved), route => route.fulfill({ json: { ...data, ...mismatch } }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(/신청과 응답이 다릅니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(shared.phone));
    }
    await page.click('#close-preview');
    await page.setViewportSize({ width: 390, height: 840 });
    const applicant = await open(pending);
    const before = await page.innerText('#impact');
    assert.ok(before.includes('대기 신청만 취소') && before.includes(waiting.phone) && before.includes('권한 · 0대'));
    assert.ok(!before.includes(other.device_id) && !before.includes(shared.phone));
    if (process.env.LINK_ADMIN_PENDING_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_PENDING_SCREENSHOT });
    await page.route(path(pending), route => route.fulfill({ json: {
        ...applicant, role: 'member', phones: [waiting.phone, 'P-0000000001'],
        pending: [{ name: other.name, device_id: other.device_id }],
        preserved: { commands: 1, request_keys: 1 },
        review_commands: [{ command_id: commandId, action: 'launcher.open', state: 'delivered', code: null }],
    } }), { times: 1 });
    await page.click('#recheck');
    await page.locator('#impact').getByText(/신청 상태가 변경/).waitFor();
    const after = await page.innerText('#impact');
    for (const value of ['공유 권한만 회수', 'P-0000000001', other.device_id, '다른 PC의 대기 신청', commandId]) {
        assert.ok(after.includes(value), value);
    }
    assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
    for (const status of [404, 503]) {
        await page.route(path(pending), route => route.fulfill({ status }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(status === 404 ? /해당 신청을 찾을 수 없습니다/ : /영향 범위를 확인할 수 없습니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(waiting.phone));
    }
    await page.click('#recheck');
    await page.locator('#impact').getByText(/대기 신청만 취소/).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#preview').waitFor({ state: 'hidden' });
    assert.equal(await page.textContent('#impact'), '');
    await page.fill('#search', '');
    await page.setViewportSize({ width: 1440, height: 920 });
    console.log('PASS: Chromium pinned membership, current role, retained phones and PCs, mismatches and retry at 1440/390px');
}

async function checkPhoneDialog(page, shared, waiting, commandId, checkPrivate) {
    const open = async account => {
        await page.locator('tr[data-id="' + account + '"]').click();
        await page.getByRole('button', { name: '해제 영향 보기' }).click();
        await page.locator('#impact .keep').waitFor();
    };
    await open(shared.account);
    const dialog = await page.innerText('#preview');
    for (const text of [shared.account, shared.phone, '마지막 등록 휴대폰', 'QR만으로는', 'OTP가 꺼져',
        'Owner', '승인된 Member', '로그인하면 PC 목록', ...shared.devices.map(d => d.device_id)]) {
        assert.ok(dialog.includes(text), text);
    }
    checkPrivate(dialog);
    assert.deepEqual(await page.locator('#preview button:visible').allTextContents(), ['다시 조회', '닫기']);
    if (process.env.LINK_ADMIN_PHONE_SCREENSHOT) await page.screenshot({ path: process.env.LINK_ADMIN_PHONE_SCREENSHOT });
    const path = '**/phones/' + shared.phone + '/reset-preview';
    for (const mismatch of [{ phone: waiting.phone }, { account: waiting.account }]) {
        await page.route(path, route => route.fulfill({ json: { ...shared, ...mismatch } }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(/계정과 응답이 다릅니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(shared.devices[0].device_id));
    }
    await page.setViewportSize({ width: 390, height: 840 });
    const review = { command_id: commandId, device_id: shared.devices[0].device_id, action: 'launcher.open', state: 'accepted' };
    await page.route(path, route => route.fulfill({ json: {
        ...shared, remaining_phones: ['P-0000000001'], otp_configured: true,
        account_history: { ...shared.account_history, review_commands: [review] },
    } }), { times: 1 });
    await page.click('#recheck');
    await page.locator('#impact').getByText('P-0000000001').waitFor();
    const multiple = await page.innerText('#impact');
    assert.ok(multiple.includes('다른 휴대폰에서 보낸 명령') && multiple.includes(commandId));
    assert.ok(multiple.includes('모의 OTP') && !multiple.includes('마지막 등록 휴대폰'));
    assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
    for (const status of [503, 404]) {
        await page.route(path, route => route.fulfill({ status }), { times: 1 });
        await page.click('#recheck');
        await page.locator('#impact').getByText(status === 503 ? /영향 범위를 확인할 수 없습니다/ : /휴대폰 등록을 찾을 수 없습니다/).waitFor();
        assert.ok(!(await page.innerText('#impact')).includes(commandId));
    }
    await page.click('#recheck');
    await page.locator('#impact .keep').waitFor();
    assert.ok((await page.innerText('#impact')).includes(shared.devices[1].device_id));
    await page.click('#close-preview');
    await page.click('#pause');
    await open(waiting.account);
    const pending = await page.innerText('#impact');
    assert.ok(pending.includes('PC · 0대') && pending.includes('유지되는 신청 · 1건'));
    assert.ok(pending.includes(waiting.pending[0].device_id) && !pending.includes(shared.phone));
    assert.ok(await page.locator('#preview').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.route('**/phones/' + waiting.phone + '/reset-preview',
        route => route.fulfill({ status: 503 }), { times: 1 });
    await page.locator('#impact').getByText(/영향 범위를 확인할 수 없습니다/).waitFor();
    assert.ok(!(await page.innerText('#impact')).includes(waiting.pending[0].device_id));
    await page.locator('#impact').getByText(waiting.pending[0].device_id).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#preview').waitFor({ state: 'hidden' });
    await page.click('#pause');
    assert.equal(await page.textContent('#impact'), '');
    console.log('PASS: Chromium last and additional phones, retained applications, mismatch and retry at 1440px / 390px');
}
