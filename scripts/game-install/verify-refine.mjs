// Loopback only. No installed launcher, task, production account or real package is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import https from 'node:https';
import { createRequire } from 'node:module';
import { launch as launchServer, scratch, cleanup, waitFor, stop } from '../processes.mjs';
import { createCertificates, startProxy, listen, root } from '../local-tls.mjs';
import { pcRequest } from '../account-qr/shared-pc.mjs';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
const WebSocket = createRequire(new URL('../account-qr/package.json', import.meta.url))('ws');
const sessions = ['one', 'two'].map((uid) => ({ access_token: randomUUID(), client_id: randomUUID(), uid }));
const apiKey = randomUUID(),
    key = join(scratch, 'account.key');
let auth, ws;
async function verify() {
    // In the optional probe, stdout carries only JSON to the headless WPF copy.
    const play = process.argv.includes('--install-play');
    const products = process.argv.includes('--products');
    const aimy = process.argv.includes('--aimy-setup') ? 'setup' : process.argv.includes('--aimy-update') ? 'update' : null;
    const log = play ? console.error : console.log;
    if (play) assert.ok(!(process.argv.includes('--gameday') && process.argv.includes('--view')) &&
        !process.stdin.isTTY && !process.stdout.isTTY, 'Run check_starts.py with --install-play');
    await createCertificates();
    await writeFile(key, apiKey);
    auth = https.createServer(
        { cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) },
        (req, res) => {
            const session = sessions.find(
                (s) => s.access_token === req.headers['access-token'] && s.client_id === req.headers['client-id'],
            );
            if (!session || req.headers['api-key'] !== apiKey) return res.writeHead(401).end();
            res.end(
                JSON.stringify({
                    result: 'ok',
                    data: {
                        account_uid: session.uid,
                        client_id: session.client_id,
                        email: session.uid + '@example.com',
                    },
                }),
            );
        },
    );
    const api = await listen(auth);
    const serverEnv = {
        LINK_MODE: 'shared-pc',
        LINK_BIND: '127.0.0.1',
        LINK_PORT: '0',
        LINK_TRUST_PROXY: '1',
        LINK_ACCOUNT_URL: 'https://127.0.0.1:' + api + '/accounts/info',
        LINK_API_KEY_FILE: key,
        LINK_ACCOUNT_CA: root,
        LINK_SERVER_DB: join(scratch, 'link.sqlite3'),
        LINK_GAME_START: '1',
        ...(process.argv.includes('--queue-v8') && { LINK_MANAGEMENT_POLICY: 'ApprovedOwner' }),
        LINK_GAME_DOWNLOAD: '1',
        LINK_REFINE_UPDATE: '1',
        LINK_REFINE_SETUP: '1',
        LINK_VIEW_SETUP: '1',
        LINK_GAMEDAY_SETUP: '1',
        LINK_AIMY_SETUP: aimy === 'setup' ? '1' : '0',
        LINK_AIMY_UPDATE: aimy === 'update' ? '1' : '0',
        ...(products && { LINK_TEST_GAME_UPDATE: '1', LINK_TEST_PRODUCT_INSTALL: '1' }),
    };
    let server = launchServer('link-server', [], serverEnv);
    const port = await waitFor(
        () => {
            if (server.output.error) throw server.output.error;
            if (server.child.exitCode !== null) throw Error(server.output.text);
            return server.output.text.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
        },
        'shared',
        5000,
    );
    const origin = await startProxy(port);
    const [owner, member] = sessions.map((s) => createLinkClient(origin, () => s));
    const token = (await pcRequest(origin, null, '/enroll', {}, 201)).agent_token;
    const pc = (...args) => pcRequest(origin, 'Bearer ' + token, ...args);
    const issue = (device_id = null) => pc('/qr', { device_id, name: 'Catalog QA' });
    const { qr } = await issue();
    const a = (await owner.previewAccess(qr)).controller_token;
    await owner.requestAccess(qr, a);
    const { device_id: id } = await pc('/confirm', { claim_id: (await pc()).claim_id });
    const next = (await issue(id)).qr;
    const b = (await member.previewAccess(next)).controller_token;
    await member.requestAccess(next, b);
    await owner.decideAccess((await owner.devices()).access[0].id, 'approve', a);
    if (products) {
        const { verifyProducts } = await import('./verify-products.mjs');
        const restart = async () => {
            // Reopen only this run's temporary database and preserve the TLS proxy.
            await stop(server.child);
            server = launchServer('link-server', [], { ...serverEnv, LINK_PORT: port });
            await waitFor(() => {
                if (server.child.exitCode !== null) throw Error(server.output.text);
                return server.output.text.includes('http://127.0.0.1:' + port);
            }, 'restart same loopback server');
        };
        return verifyProducts({ origin, account: sessions[0], phone: a, owner, id, token, WebSocket, restart });
    }
    const view = process.argv.includes('--view');
    const gameday = process.argv.includes('--gameday');
    const both = gameday && view;
    const basic = process.argv.includes('--refine-setup');
    const unified = basic || process.argv.includes('--plus-setup');
    const alias = basic ? 'refine' : 'refine_plus';
    const viewSetup = 'view-release-setup-2026.7.30';
    const [release, total, version, header, offer, sessionField, productId] = aimy
        ? ['aimy-release-' + aimy + '-0.1.22', aimy === 'setup' ? 3529745647 : 3529744680, '0.1.22',
            aimy === 'setup' ? 'Link-Aimy-Setup' : 'Link-Aimy-Update', 'aimy_' + aimy + '_release', 'aimy_' + aimy + '_session', 'aimy']
        : unified
        ? [alias + '-release-setup-2.4.3', 16572094484, '2.4.3', 'Link-Refine-Setup', 'refine_setup_release', 'refine_setup_session', alias]
        : gameday
        ? ['gameday-release-setup-2026.11.9', 7681889413, '2026.11.9', 'Link-GameDay-Setup', 'gameday_setup_release', 'gameday_setup_session', 'gameday']
        : view
          ? [viewSetup, 1380713424, '2026.7.30', 'Link-View-Setup', 'setup_release', 'setup_session', 'view']
          : ['refine_plus-release-update-2.4.3', 16572093511, '2.4.3', 'Link-Refine-Update', 'update_release', 'update_session', 'refine_plus'];
    const action = aimy ?? (gameday || view || unified ? 'setup' : 'update');
    const catalog = {
        pending: false,
        products: ['gameday', 'view', 'refine', 'refine_plus', ...(aimy ? ['aimy'] : [])].map((product) =>
            (product === productId || (productId === 'refine_plus' && product === 'refine'))
                ? { product, state: action, release_id: release, version }
                : { product, state: 'license_required', release_id: null, version: null },
        ),
    };
    if (basic) catalog.products.find((p) => p.product === 'refine').state = 'update'; // standalone migration
    if (both) Object.assign(catalog.products.find((p) => p.product === 'view'), {
        state: 'setup', release_id: viewSetup, version: '2026.7.30',
    });
    const launch = { action, release_id: release, request_key: randomUUID() };
    const blocked = async () => {
        for (const req of [undefined, launch])
            await assert.rejects(member.softwareDownload(id, b, req), { status: 403, code: 'owner_required' });
    };
    await blocked();
    log('PASS authorized Member GET/POST catalog 403 owner_required, including offline');
    await assert.rejects(owner.gameInstall(id, a), { status: 404 });
    await assert.rejects(owner.softwareDownload(id, a), { status: 409, code: 'device_offline' });
    ws = new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
        headers: {
            Authorization: 'Bearer ' + token,
            'Link-Device-Id': id,
            'Link-Protocol': '7',
            'Link-Game-Download': '1',
            ...(aimy && { 'Link-Product-Catalog': '1', 'Link-Aimy-Setup': '1', 'Link-Aimy-Update': '1' }),
            ...(both && { 'Link-View-Setup': '1', 'Link-Product-Catalog': '1', 'Link-Product-Trial': '1' }),
            [header]: '1',
        },
    });
    const send = (value) => ws.send(JSON.stringify(value));
    const instance = randomUUID();
    let job = null,
        calls = 0;
    let session;
    const failures = [];
    let omitOffer = false;
    let setupBlock;
    function control(action, id, seq) {
        assert.equal(id, job.job_id);
        assert.equal(job.starts, 0);
        if (action !== 'cancel') assert.equal(seq, job.seq);
        if (action === 'pause') assert.equal(job.phase, 'downloading');
        if (action === 'resume') assert.ok(['paused', 'interrupted'].includes(job.phase));
        const phase = { pause: 'paused', resume: 'downloading', cancel: 'stopped' }[action];
        assert.ok(phase);
        job = { ...job, seq: job.seq + 1, phase, reason: action === 'cancel' ? 'canceled' : null };
    }
    ws.on('message', (data) => {
        const frame = JSON.parse(data);
        if (frame.type !== 'game_download') return;
        calls++;
        const legacy = (both && !frame.gameday_setup_session) || (unified && !frame.refine_setup_session) || (aimy && !frame[sessionField]);
        const fields = both ? (legacy ? ['setup_session'] : [sessionField, 'setup_session']) : legacy ? [] : [sessionField];
        assert.ok(frame.catalog && fields.every((key) => frame[key]));
        assert.deepEqual(Object.keys(frame).filter((key) => key.endsWith('_session')).sort(), fields);
        if (!legacy) session = frame[sessionField];
        const req = frame.request;
        if (failures.length) {
            const error = failures.shift();
            const result = error === 'other-job' ? { catalog, job: { ...job, job_id: randomUUID() }, new_job: false }
                : error === 'existing-job' ? { catalog, job, new_job: false } : { error };
            send({ type: 'game_download_reply', call_id: frame.call_id, result });
            return;
        }
        const fresh = !!(req?.release_id && !frame.replay_job_id);
        if (fresh)
            job = {
                job_id: randomUUID(),
                release_id: req.release_id,
                seq: 1,
                received: 0,
                total,
                phase: 'downloading',
                starts: 0,
                reason: null,
                version: null,
            };
        if (req?.job_id) control(req.action, req.job_id, req.seq);
        if (frame.replay_job_id) assert.equal(frame.replay_job_id, job.job_id);
        const result = { catalog, job, new_job: fresh };
        if (!aimy && frame.product_catalog) result.catalog = { ...catalog, products: [...catalog.products,
            { product: 'aimy', state: 'update', release_id: 'aimy-release-update-1.0.1', version: '1.0.1' }] };
        if (both) result.setup_release = viewSetup;
        if (setupBlock) result.refine_setup_blocked = setupBlock;
        else if (!legacy && !omitOffer && job?.phase !== 'completed') result[offer] = release;
        send({ type: 'game_download_reply', call_id: frame.call_id, result });
    });
    await once(ws, 'open');
    send({ type: 'hello', mode: 'launcher', version: 7 });
    send({
        type: 'launcher_status',
        state: 'normal',
        observed_at_ms: Date.now(),
        control: { allow_launch: true, installed: true, instance, software_revision: randomUUID() },
    });
    await waitFor(async () => (await owner.devices()).devices[0]?.game_download, 'capability', 1800);
    assert.equal((await member.devices()).devices[0].game_download, undefined);
    await blocked();
    assert.equal(calls, 0);
    log('PASS online Member GET/POST denied, zero Agent calls, install 404');
    const read = async (body) => {
        try {
            return await owner.softwareDownload(id, a, body);
        } catch (err) {
            if (err.status !== 429 || !(err.retryAfterSeconds > 0)) throw err;
            await new Promise((resolve) => setTimeout(resolve, 1000 * err.retryAfterSeconds + 150));
            return owner.softwareDownload(id, a, body);
        }
    };
    const ask = async (req) => {
        const target = { request_key: req.request_key, session, instance, release_id: release, job_id: job.job_id };
        const replies = on(ws, 'message', { signal: AbortSignal.timeout(3000) });
        send({ type: 'game_install_check', target });
        for await (const [data] of replies) {
            const decision = JSON.parse(data);
            if (decision.type !== 'game_install_decision') continue; // A polling GET may arrive first.
            assert.deepEqual(decision.target, target);
            return decision.approved;
        }
        assert.fail('Missing game install decision');
    };
    if (play) {
        const { verifyInstallPlay } = await import('./verify-install-play.mjs');
        return verifyInstallPlay({
            origin, account: sessions[0], phone: a, id, ws, send, instance, ask, productId, action, release, version,
            reconnect: process.argv.includes('--reconnect'),
            sync: process.argv.includes('--sync') && { current: () => job, control },
            advance(phase, received = total) {
                const starts = ['installing', 'checking', 'completed'].includes(phase) ? 1 : 0;
                job = { ...job, seq: job.seq + 1, phase, received, starts };
                if (phase === 'completed') {
                    job.version = version;
                    for (const item of catalog.products.filter(p => p.release_id === release))
                        Object.assign(item, { state: 'current', release_id: null });
                }
            },
        });
    }
    const oldPhone = (request) => fetch(origin + '/v1/devices/' + id + '/gameday-update?catalog=true', {
        headers: {
            Authorization: 'Bearer ' + sessions[0].access_token,
            'Client-Id': sessions[0].client_id,
            'Link-Controller-Token': a,
            'Link-View-Setup': '1',
            ...(aimy && { 'Link-Product-Catalog': '1' }),
            'Content-Type': 'application/json',
        },
        method: request ? 'POST' : 'GET',
        body: JSON.stringify(request),
    });
    const offers = await read();
    assert.equal(offers[offer], release);
    assert.equal(offers.simulated, false);
    assert.equal(offers.trial_releases, undefined);
    assert.equal(offers.catalog.products.length, both || aimy ? 5 : 4);
    if (aimy) {
        assert.equal((await (await oldPhone()).json())[offer], undefined);
        assert.equal((await oldPhone(launch)).status, 409);
        const opposite = action === 'setup' ? 'update' : 'setup';
        await assert.rejects(read({ ...launch, action: opposite }), { status: 409 });
        await assert.rejects(read({ ...launch, action: opposite, release_id: release.replace(action, opposite) }),
            { status: 409, code: 'unsupported_action' });
        await assert.rejects(read({ ...launch, release_id: release.replace('0.1.22', '1.0.1') }), { status: 409 });
        const row = catalog.products.find(p => p.product === 'aimy');
        row.storage = { total: total + 1, reusable: 0, download_required: total + 1 + 256 * 1024 * 1024,
            download_free: 10_000_000_000, same_volume: true };
        await assert.rejects(read(), { status: 502, code: 'invalid_download_status' });
        delete row.storage;
        omitOffer = true;
        const unoffered = { ...launch, request_key: randomUUID() };
        await assert.rejects(read(unoffered), { status: 502, code: 'invalid_download_status' });
        assert.equal(await ask(unoffered), false);
        omitOffer = false;
        job = null;
    }
    if (both) {
        assert.equal(offers.setup_release, viewSetup);
        await assert.rejects(read({ ...launch, action: 'update', release_id: 'aimy-release-update-1.0.1' }), { status: 409 });
        const previous = await (await oldPhone()).json();
        assert.equal(previous.catalog.products.length, 4);
        assert.equal(previous.setup_release, viewSetup);
        assert.equal(previous.gameday_setup_release, undefined);
        const denied = await oldPhone(launch);
        assert.equal(denied.status, 409);
        assert.equal((await denied.json()).error, 'unsupported_action');
    }
    if (gameday) {
        if (!both) await assert.rejects(read({ ...launch, release_id: viewSetup }), { status: 409, code: 'unsupported_action' });
        await assert.rejects(read({ ...launch, release_id: 'gameday-release-update-2026.11.9' }), { status: 409 });
        await assert.rejects(read({ ...launch, action: 'update' }), { status: 409 });
    }
    if (unified) {
        assert.equal((await oldPhone(launch)).status, 409);
        await assert.rejects(read({ ...launch, action: 'update' }), { status: 409 });
        await assert.rejects(read({ ...launch, release_id: alias + '-release-setup-2.4.4' }), { status: 409 });
        for (const reason of ['service_unavailable', 'previous_install', 'software_running', 'install_conflict', 'release_changed']) {
            setupBlock = reason;
            const blocked = await read();
            assert.equal(blocked.refine_setup_blocked, reason);
            assert.equal(blocked.refine_setup_release, undefined);
            assert.equal(blocked.install_supported, false);
        }
        setupBlock = undefined;
        log('PASS separate Refine setup capability, distinct PC blockers, old client denied');
    } else await assert.rejects(read({ ...launch, release_id: 'refine_plus-release-setup-2.4.3' }), { status: 409 });
    const stage = { ...launch, action: 'start', request_key: randomUUID() };
    await read(stage);
    assert.equal(await ask(stage), false);
    const canceled = { ...launch, request_key: randomUUID() };
    await read(canceled);
    await read({ action: 'cancel', job_id: job.job_id, request_key: randomUUID() });
    assert.equal(await ask(canceled), false);
    const task = (await read(launch)).job;
    assert.equal((await read(launch)).job.job_id, task.job_id);
    if (aimy) {
        const change = async (action) => (await read({
            action, job_id: task.job_id, seq: job.seq, request_key: randomUUID(),
        })).job;
        job = { ...job, seq: job.seq + 1, received: 12345 };
        assert.equal((await change('pause')).phase, 'paused');
        assert.equal((await read()).job.received, 12345);
        assert.equal((await change('resume')).phase, 'downloading');
        job = { ...job, seq: job.seq + 1, phase: 'interrupted' };
        const restored = (await read()).job;
        assert.equal(restored.job_id, task.job_id);
        assert.equal(restored.phase, 'interrupted');
        assert.equal(restored.starts, 0);
        assert.equal((await change('resume')).received, 12345);
    }
    failures.push('other-job');
    await assert.rejects(read({ action: 'pause', job_id: task.job_id, seq: task.seq, request_key: randomUUID() }),
        { status: 409, code: 'state_changed' });
    // A second screen must never arm automatic launch for an existing setup or update.
    failures.push('existing-job');
    await assert.rejects(read({ ...launch, request_key: randomUUID() }), { status: 409, code: 'state_changed' });
    assert.equal((await read()).job.job_id, task.job_id);
    if (gameday) {
        let before = calls;
        failures.push('unavailable');
        await assert.rejects(read(), { status: 409, code: 'launcher_unavailable' });
        assert.equal(calls - before, 1);
        job = { ...job, seq: 2, phase: 'verifying', received: total };
        assert.equal((await read()).job.phase, 'verifying');
        before = calls;
        failures.push('unavailable');
        assert.equal((await read()).job.job_id, task.job_id);
        assert.equal(calls - before, 2);
        before = calls;
        failures.push('unavailable', 'other-job');
        await assert.rejects(read(), { status: 409, code: 'state_changed' });
        assert.equal(calls - before, 2);
        before = calls;
        failures.push('unavailable', 'unavailable');
        await assert.rejects(read(), { status: 409, code: 'launcher_unavailable' });
        assert.equal(calls - before, 2);
        before = calls;
        failures.push('unavailable', 'state_changed');
        await assert.rejects(read(launch), { status: 409, code: 'launcher_unavailable' });
        await assert.rejects(read(), { status: 409, code: 'state_changed' });
        assert.equal(calls - before, 2);
    }
    job = { ...job, seq: job.seq + 1, starts: 1, phase: 'installing', received: total };
    await assert.rejects(read(), { status: 409 });
    assert.equal(await ask(launch), true);
    assert.equal(await ask(launch), false);
    const afterGrant = calls;
    for (const action of ['pause', 'resume', 'cancel']) {
        await assert.rejects(read({ action, job_id: task.job_id, request_key: randomUUID(),
            ...(action === 'cancel' ? {} : { seq: task.seq }) }), { status: 409, code: 'state_changed' });
    }
    assert.equal(calls, afterGrant, 'late controls must not reach the PC');
    if (gameday) {
        const before = calls;
        failures.push('unavailable');
        await assert.rejects(read(), { status: 409, code: 'launcher_unavailable' });
        assert.equal(calls - before, 1);
        console.log('PASS one pre-grant GameDay status retry only, no control or post-grant retry');
    }
    assert.equal((await read()).job.phase, 'installing');
    job = { ...job, seq: job.seq + 1, phase: 'checking' };
    assert.equal((await read()).job.phase, 'checking');
    job = { ...job, seq: job.seq + 1, phase: 'installing' };
    await assert.rejects(read(), { status: 409, code: 'state_changed' });
    job = { ...job, seq: job.seq + 1, phase: 'completed', version: '2.4.2' };
    await assert.rejects(read(), { status: 502 });
    job.version = version;
    for (const product of catalog.products.filter((item) => item.release_id === release)) Object.assign(product, { state: 'current', release_id: null });
    const done = await read();
    assert.equal(done.job.version, version);
    assert.equal(done.job.starts, 1);
    assert.equal(done.job.job_id, task.job_id);
    assert.equal(done.catalog.products.find((item) => item.product === productId).state, 'current');
    if (aimy) assert.equal((await (await oldPhone()).json()).job, null);
    if (unified) {
        const previous = await (await oldPhone()).json();
        assert.equal(previous.job, null);
        assert.equal(previous.refine_setup_release, undefined);
    }
    if (both) {
        const previous = await (await oldPhone()).json();
        assert.equal(previous.setup_release, viewSetup);
        assert.equal(previous.job, null);
        console.log('PASS concurrent VIEW and GameDay offers, VIEW-only phone cannot authorize or misread GameDay');
    }
    console.log('PASS', release, 'staging, cancellation, replay, one Owner grant, version mismatch and completion');
}

try {
    await verify();
} finally {
    ws?.terminate();
    auth?.closeAllConnections();
    auth?.close();
    await cleanup();
}
