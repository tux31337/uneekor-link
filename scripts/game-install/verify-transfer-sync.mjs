import assert from 'node:assert/strict';
import { waitFor } from '../processes.mjs';
import { openTransferPage } from './launcher.mjs';

const buttons = { pause: '다운로드 일시정지', resume: '다운로드 재개', cancel: '다운로드 취소' };
const active = { verifying: '파일 검증 중', installing: '설치 중', checking: '설치 버전 확인 중' };

async function showJob(page, job, notify = true) {
    await page.evaluate(([snapshot, push]) => window.transfer.receive(snapshot, push), [job, notify]);
    if (!notify) await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(({ job_id, seq }) => {
        const task = window.transfer.current();
        return task?.jobId === job_id && task.seq === seq;
    }, job);
    const pc = await page.evaluate(() => window.transfer.current());
    assert.deepEqual([pc.phase, pc.releaseId, pc.received, pc.total, pc.version],
        [job.phase, job.release_id, job.received, job.total, job.version]);
    if (job.job_action) assert.equal(pc.jobAction, job.job_action);
    return pc;
}

async function clickControl(page, action, before) {
    await page.getByRole('button', { name: buttons[action] }).click();
    if (action === 'cancel') {
        assert.equal(await page.evaluate(() => window.transfer.requests.length), 0);
        await page.getByRole('alertdialog').getByRole('button', { name: buttons.cancel }).click();
    }
    const requests = await page.evaluate(() => window.transfer.requests.splice(0));
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.equal(request.operation, action);
    assert.equal(request.jobId, before.job_id);
    assert.equal(request.seq, before.seq);
    return request;
}

// The fixture host owns the bytes, version and permission. Only mirror its snapshots
// into the browser, with the same job/sequence check for PC actions as the real bridge.
export async function productScreens() {
    const { page, errors, browser } = await openTransferPage();
    let shown;
    async function open(product, state) {
        shown = undefined;
        await page.goto('https://launcher.test/launcher/?' + product + '&sync&trial=' + state + '#/home');
        await page.waitForFunction(() => !!document.body.dataset.subscriptions);
    }
    async function check(job, percent) {
        const pc = await showJob(page, job);
        assert.equal(pc.simulated, true);
        const bar = page.getByRole('progressbar');
        if (percent !== null || active[job.phase]) {
            await bar.waitFor({ state: 'visible' });
            assert.equal(await bar.getAttribute('aria-valuenow'), percent === null ? null : String(percent));
            if (percent === null) {
                assert.ok((await page.locator('main').innerText()).includes(active[job.phase]));
                assert.doesNotMatch(await page.locator('main').innerText(), /%|[KMG]iB/);
            }
            if (job.starts) assert.equal(await page.getByRole('button', { name: buttons.cancel }).count(), 0);
        } else {
            await bar.waitFor({ state: 'detached' });
            if (job.phase === 'completed') await page.getByText(job.version + ' · 설치 완료').waitFor();
            if (job.phase === 'repair_required') assert.doesNotMatch(await page.locator('main').innerText(), /설치 완료/);
        }
        assert.equal(await page.locator('body').getAttribute('data-mutation'), null);
        assert.deepEqual(errors, []);
        shown = job;
    }
    async function settings() {
        await page.evaluate(() => { location.hash = '/settings/software'; });
        await page.locator('#settings').getByRole('progressbar').waitFor();
        const pc = await page.evaluate(() => window.transfer.current());
        assert.deepEqual([pc.jobId, pc.seq, pc.received], [shown.job_id, shown.seq, shown.received]);
    }
    return { open, check, settings, click: action => clickControl(page, action, shown), close: () => browser.close() };
}

// Both screens observe the same job. Only phone actions go through the HTTP API.
// WebView2 posts operate on the loopback Agent's local copy, without a second POST.
export async function transferScreens({ current, control }, render, advance, ask, submissions, product, operation) {
    const { page, errors, browser } = await openTransferPage();
    const url = 'https://launcher.test/launcher/?' + product + '&sync#/home';
    const labels = { setup: 'pc.install-now', update: 'pc.install-update', pause: 'pc.install-pause', resume: 'pc.install-resume', cancel: 'common.cancel' };
    const phase = { pause: 'paused', resume: 'downloading', cancel: 'stopped', setup: 'downloading', update: 'downloading' };

    async function check(notify = true) {
        const job = current();
        await showJob(page, job, notify);
        // Do not refresh the phone by hand. PC changes must reach it through the normal polling timer.
        await waitFor(() => {
            const seen = render().transfer.data?.job;
            return seen?.job_id === job.job_id && seen.seq === job.seq;
        }, 'phone following PC ' + job.phase, 8000);
        const { transfer, contents } = render();
        assert.deepEqual(transfer.data.job, job);
        const bars = contents.filter(node => node.props.accessibilityRole === 'progressbar');
        const bar = page.getByRole('progressbar');
        if (['stopped', 'completed'].includes(job.phase)) {
            assert.equal(bars.length, 0);
            await bar.waitFor({ state: 'detached' });
            if (job.phase === 'completed') {
                await page.getByText(job.version + ' · 설치 완료').waitFor();
                assert.ok(contents.some(node => node.props.subtitle?.includes('pc.install-finished')));
            } else {
                assert.equal(job.reason, 'canceled');
                assert.ok(contents.some(node => String(node.props.children).includes('pc.install-canceled')));
            }
        } else {
            assert.equal(bars.length, 1);
            await bar.waitFor({ state: 'visible' });
            const amount = !active[job.phase];
            const percent = amount ? Math.floor(100 * job.received / job.total) : undefined;
            assert.equal(bars[0].props.accessibilityValue?.now, percent);
            assert.equal(await bar.getAttribute('aria-valuenow'), amount ? String(percent) : null);
            const phoneText = contents.map(node => [node.props.children].flat().filter(v => typeof v === 'string').join('')).join(' ');
            const pcText = await page.locator('main').innerText();
            if (amount) {
                const size = n => n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + ' GiB' : (n / 1024 ** 2).toFixed(2) + ' MiB';
                const sizes = size(job.received) + ' / ' + size(job.total);
                assert.ok(phoneText.includes(sizes) && pcText.replace(/\s+/g, ' ').includes(sizes), sizes);
            } else {
                assert.ok(pcText.includes(active[job.phase]));
                assert.doesNotMatch(pcText + phoneText, /%|GiB|MiB/);
                if (job.starts) {
                    assert.equal(await page.getByRole('button', { name: buttons.cancel }).count(), 0);
                    assert.ok(!contents.some(node => node.props.icon === 'close'));
                }
            }
        }
        assert.equal(await page.locator('body').getAttribute('data-mutation'), null);
        assert.deepEqual(errors, []);
    }

    async function phone(action) {
        const before = current();
        const button = render().contents.find(({ props }) =>
            props.label === labels[action] || props.accessibilityLabel?.endsWith(' ' + labels[action]))?.props;
        assert.ok(button && !button.disabled, 'phone ' + action);
        button.onPress();
        if (action === 'cancel') {
            assert.equal(current(), before);
            const { dialog } = render();
            assert.equal(dialog.primary.label, 'pc.install-cancel-confirm');
            dialog.primary.onPress();
        }
        await waitFor(() => current() !== before && current()?.phase === phase[action], 'phone ' + action, 8000);
        if (action !== operation) {
            const request = submissions.at(-1);
            assert.equal(request.job_id, before.job_id);
            assert.equal(request.seq, action === 'cancel' ? undefined : before.seq);
        }
    }

    async function launcher(action) {
        const before = current();
        const request = await clickControl(page, action, before);
        control(action, request.jobId, request.seq);
        assert.equal(current().phase, phase[action]);
        await check();
    }

    async function exercise(reconnectTransfer) {
        await page.goto(url);
        await page.waitForFunction(() => !!document.body.dataset.subscriptions);
        await phone(operation);
        const first = current().job_id;
        const large = current().total > 5 * 1024 ** 3;
        advance('downloading', large ? 2 ** 32 : Math.floor(current().total / 2));
        await check();
        await launcher('pause');
        const paused = current();
        const view = await page.evaluate(() => window.transfer.current().viewId);
        await page.reload();
        await page.waitForFunction(() => !!document.body.dataset.subscriptions);
        await check(false);
        assert.notEqual(await page.evaluate(() => window.transfer.current().viewId), view);
        assert.equal(current(), paused);
        await phone('resume');
        advance('downloading', large ? 5 * 1024 ** 3 : Math.floor(current().total * 0.75));
        await check();
        await phone('pause');
        await check();
        await page.evaluate(() => { location.hash = '/settings/software'; });
        await page.locator('#settings').getByRole('progressbar').waitFor();
        await launcher('resume');
        await reconnectTransfer(() => advance('interrupted', current().received));
        await check();
        await phone('resume');
        await check();
        assert.equal(current().job_id, first);
        await launcher('cancel');
        assert.equal(await ask(submissions[0]), false);
        await phone(operation);
        const second = submissions.at(-1);
        assert.notEqual(current().job_id, first);
        advance('verifying');
        await check();
        await phone('cancel');
        await check();
        assert.equal(await ask(second), false);
        assert.deepEqual(submissions.map(req => req.action), [operation, 'resume', 'pause', 'resume', operation, 'cancel']);
        assert.equal(new Set(submissions.map(req => req.request_key)).size, submissions.length);
        await page.evaluate(() => { location.hash = '/home'; });
        await page.locator('#tile').waitFor();
        console.error('PASS', product, operation, 'phone/home/settings: pause, reload, resume, offline interruption, read-only reconnect, two cancellations, zero permits');
    }

    return { check, exercise, close: () => browser.close() };
}
