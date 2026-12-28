// Two independent mobile clients, a third account, a real shared-pc process and a loopback Power-U.
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID as uuid, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { appClient, databases, load, mobile, reportMedia } from './assistant-app.mjs';
import { localAssistant } from './assistant-local.mjs';
import { mockReports, result } from './assistant-report.mjs';
import { image } from './assistant-media-fixtures.mjs';
import { cleanup, scratch, waitFor } from './processes.mjs';

const owner = 'synthetic027';
const login = new Map(['A', 'B', 'C'].map((id) => ['token-' + id, id]));
const signal = new AbortController().signal;
const crypto = {
    randomUUID: uuid,
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (_, s) => createHash('sha256').update(s).digest('hex'),
};
const wire = load('src/data/link/report.ts', {});
const add = (chat_id = uuid()) => ({
    id: uuid(),
    chat_id,
    turn_id: uuid(),
    at: 1734656400000,
    text: '2024-12-20 7번 아이언 Power-U 만들어줘',
    kind: 'add',
});
function phone(origin, id) {
    const client = appClient(origin);
    const user = id === 'C' ? 'other' : owner;
    Object.assign(client.auth, { token: 'token-' + id, id: user, clientId: id });
    const api = client.linkClient;
    return {
        client,
        api,
        sync: (cursor = 0, ...changes) => api.syncChats(user, { cursor, changes }, signal),
        inbox: () => api.reportRequests(user, signal),
        enable: (v = true) => api.receiveReports(user, v, signal),
        create: (body) => api.requestReport(user, body, signal),
        resolve: (id, decision) => api.resolveReport(user, id, decision, signal),
        job: (body) => api.createReportJob(user, body, signal),
        get: (id) => api.reportJob(user, id, signal),
    };
}

test('027 same-clock, replay, account separation, phones, approval, one Power-U and offline delete', async (t) => {
    const reports = mockReports();
    const frame = Uint8Array.from(image(1));
    let uploaded = 0;
    const env = await localAssistant({
        androidAccounts: login,
        ownerOf: (id) => (id === 'C' ? 'other' : owner),
        chat: true,
        relay: async (req, res) => {
            if (req.url !== '/v2/oldmyuneekor/shot/1/images') return reports.relay(req,res);
            const form = await new Response(req, { headers: req.headers }).formData();
            assert.deepEqual(new Uint8Array(await form.get('ballimpact').arrayBuffer()), frame);
            uploaded++;
            res.end(JSON.stringify({uploaded:['ballimpact'],failed:[]}));
        },
    });
    const { origin } = env;
    const { scope, local } = databases((name) => join(scratch, name));
    t.after(async () => {
        env.mock.closeAllConnections();
        env.mock.close();
        await local.closeLocalDb();
        await cleanup();
    });
    const [a, b, c] = ['A', 'B', 'C'].map((id) => phone(origin, id));
    const sdk = createLinkClient(origin, () => ({ client_id: 'B', access_token: 'token-B' }));
    const invalid = createLinkClient(origin, () => ({ client_id: 'C', access_token: 'token-B' }));
    await assert.rejects(invalid.syncChats(0, []), { status: 401 });
    await assert.rejects(invalid.reportRequests(), { status: 401 });
    const message = add();
    const { chat_id, turn_id } = message;
    const second = add(chat_id);
    const cursor = (await b.sync(0, message)).cursor;
    assert.equal((await a.sync(cursor, second)).changes.length, 1);
    assert.equal((await sdk.syncChats(0, [message])).changes.length, 2);
    assert.equal((await c.sync()).changes.length, 0);
    assert.equal((await a.sync(999999)).reset, true);
    await assert.rejects(a.sync(0, { ...message, text: 'other' }));
    for (const extra of [{ action: 'launcher.open' }, { text: 'Bearer secret' }, { shots: [] }, { url_key: 'private' }])
        await assert.rejects(a.sync(0, { ...add(), ...extra }));
    const target_id = (await a.enable()).device_id;
    assert.deepEqual((await b.inbox()).targets, [target_id]);
    assert.deepEqual((await c.inbox()).targets, []);
    const spec = { request_id: uuid(), chat_id, turn_id, target_id, date: '2024-12-20', club: 'IRON7' };
    await assert.rejects(c.create(spec));
    await assert.rejects(b.create({ ...spec, url: 'https://invalid' }));
    await b.create(spec);
    assert.deepEqual(await sdk.requestReport(spec), { request_id: spec.request_id });
    assert.equal((await a.inbox()).requests.length, 1);
    await assert.rejects(b.resolve(spec.request_id, 'decline'));
    await assert.rejects(a.resolve(spec.request_id, 'cancel'));
    assert.equal(reports.calls.length, 0);
    scope.setAccountScopeRaw(owner);
    const start = new Date(2024, 11, 19, 23, 59, 0).getTime();
    const sid = await local.createSession(start);
    for (let i = 0; i < 15; i++) {
        await local.insertShot({
            sessionId: sid,
            createdAt: start + 1000 * i,
            clubId: i < 12 ? 'IRON7' : 'DRIVER',
            isPutt: false,
            ballSpeed: 50 + i,
            clubSpeed: 40 + i,
            clubFaceAngle: 0,
            sideSpin: -30,
            backSpin: 5000,
            sideAngle: 2,
            launchAngle: 15,
            dynamicLoft: 18,
            attackAngle: 4,
            impactPositionX: -2,
            impactPositionY: 3,
            clubPath: 1,
            clubLieAngle: 6,
            carry: 140 + i,
            total: 150 + i,
            sideCarry: i - 6,
            descentAngle: 40,
            apex: 23,
            flightTime: 5,
            ballFlightType: 'PULL_HOOK',
        });
    }
    await local.finalizeSession(sid, start + 90000);
    await local.closeLocalDb();
    const transfer = load('src/features/agent/model/report-transfer.ts', {
        './report-media': reportMedia(local, scope),
        'expo-crypto': crypto,
        'date-fns': mobile('date-fns'),
        '@/data/account-scope': scope,
        '@/utils/auth-utils': a.client.utils,
        '@/data/link/report': wire,
        '@/data/local-db': local,
    });
    const selection = {
        name: '7i',
        asked: { chatId: chat_id, turnId: turn_id },
        requestId: spec.request_id,
        requestedDate: spec.date,
        ball: 'MEDIUM',
        clubIds: ['IRON7'],
        rows: [{ id: sid, startedAt: start, shots: 12, mode: 'range' }],
    };
    const review = await transfer.reviewReport(selection);
    assert.equal(review.payload.sessions[0].date, '2024-12-19');
    assert.equal(review.payload.sessions[0].ended_date, '2024-12-20');
    const input = { ...review.payload, request_key: uuid() };
    input.sessions[0].shots[0].media = {
        model_id: 4110, files: [{ kind: 'impact', sha256: createHash('sha256').update(frame).digest('hex') }],
    };
    await assert.rejects(b.job(input));
    await assert.rejects(c.job(input));
    const bad = structuredClone(input);
    bad.sessions[0].shots[0].clubId = 'DRIVER';
    await assert.rejects(a.job(bad));
    assert.equal(reports.calls.length, 0);
    const receipt = await a.job(input);
    const id = receipt.job_id;
    assert.equal((await a.job(input)).job_id, id);
    await assert.rejects(a.job({ ...input, request_key: uuid() }));
    await waitFor(async () => (await b.get(id)).state === 'files', 'await original phone');
    const progress = await b.inbox();
    assert.equal(progress.report_media, true);
    assert.deepEqual(progress.requests[0].files,{sent:0,total:1,failed:0,next:0});
    assert.doesNotMatch(JSON.stringify(progress), /sha256|url_key|https:|impact/);
    assert.equal((await b.get(id)).result,undefined);
    await a.api.uploadReportFile(owner, id, 0, frame.buffer, signal);
    await waitFor(async () => (await b.get(id)).state === 'done', 'done');
    assert.equal(uploaded,1);
    await assert.rejects(c.get(id));
    assert.equal((await c.inbox()).requests.length, 0);
    assert.equal(reports.calls.filter((c) => !c.path).length, 1);
    assert.equal(reports.calls[1].body.client_created_date, '2024-12-19');
    assert.deepEqual(
        reports.shots.map((s) => s.side_distance),
        Array.from({ length: 12 }, (_, i) => i - 6),
    );
    const completed = (await sdk.reportRequests()).requests[0];
    assert.equal(completed.state, 'done');
    assert.equal(completed.files.sent, 1);
    const complete = await b.sync();
    assert.equal(complete.changes.at(-1).outcome.job_id, id);
    assert.doesNotMatch(JSON.stringify(complete), /url_key|\/\/|ballSpeed|carry_distance/);
    assert.equal((await b.get(id)).result.url, result.url);
    for (const action of ['cancel', 'decline', 'no_records', 'expire']) {
        const next = add(chat_id);
        await b.sync(0, next);
        const request = { ...spec, request_id: uuid(), turn_id: next.turn_id };
        await b.create(request);
        if (action === 'expire') {
            const db = new DatabaseSync(join(scratch, 'test.sqlite'));
            db.prepare('UPDATE report_requests SET expires=0 WHERE id=?').run(request.request_id);
            db.close();
        } else await (action === 'cancel' ? b : a).resolve(request.request_id, action);
        await assert.rejects(a.job({ ...input, request_key: uuid(), report_request_id: request.request_id }));
    }
    await b.sync(0, { kind: 'delete', id: uuid(), chat_id });
    const late = await a.sync(cursor, { kind: 'answer', id: uuid(), chat_id, turn_id, outcome: { kind: 'average', text: '7i 150 m' } });
    assert.deepEqual(late.deleted, [chat_id]);
    assert.deepEqual(
        late.changes.map((x) => x.kind),
        ['delete'],
    );
    assert.equal((await a.inbox()).requests.length, 0);
    assert.equal((await a.get(id)).state, 'done');
    assert.equal(reports.calls.length, 3);
    assert.equal((await local.getSessionShots(sid)).length, 15);
    assert.deepEqual(a.client.logs, []);
});
