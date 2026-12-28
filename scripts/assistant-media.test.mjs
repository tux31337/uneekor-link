// Synthetic SQLite and files. Only the loopback Link process can reach this HTTPS peer.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { appClient, databases, load, mobile, reportMedia } from './assistant-app.mjs';
import { account, localAssistant } from './assistant-local.mjs';
import { mockReports, result, seedReport } from './assistant-report.mjs';
import { image, video } from './assistant-media-fixtures.mjs';
import { cleanup, scratch, waitFor, stop } from './processes.mjs';

const wire = load('src/data/link/report.ts', {});
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const crypto = { randomUUID, CryptoDigestAlgorithm: { SHA256: 'sha256' }, digestStringAsync: async (_, text) => hash(text) };
const root = (id) => 'uneekor/acct-local-A/live-range/3/' + id + '/';
const bytes = (buf) => Uint8Array.from(buf).buffer;
const stored = new Map();
class LocalFile {
    constructor(base, path) {
        assert.equal(base, 'file:///sandbox/');
        assert.match(path, /^uneekor\/acct-local-A\/live-range\/3\/\d+\/(?:(?:impact|club)_\d\d\.jpg|(?:left|right)\.mp4)$/);
        this.path = join(scratch, path);
    }
    get exists() {
        return existsSync(this.path);
    }
    get size() {
        return statSync(this.path).size;
    }
    async arrayBuffer() {
        return bytes(await readFile(this.path));
    }
}

function phone(app, local, scope) {
    const outcomes = [];
    const media = reportMedia(local, scope, LocalFile);
    const deps = {
        'expo-crypto': crypto,
        '@/data/account-scope': scope,
        '@/data/link/report': wire,
        '@/utils/auth-utils': app.utils,
    };
    const transfer = load('src/features/agent/model/report-transfer.ts', {
        ...deps,
        'date-fns': mobile('date-fns'),
        '@/data/local-db': local,
        './report-media': media,
    });
    const store = load('src/features/agent/report-job-store.ts', {
        ...deps,
        './model/report-transfer': transfer,
        './model/report-media': media,
        react: { useSyncExternalStore: (_, snapshot) => snapshot() },
        '@/data/client/link': app,
        '@/data/client/link-error': app.errors,
        '@/utils/async-storage': {
            __esModule: true,
            default: {
                getItem: async (key) => stored.get(key),
                setItem: async (key, value) => stored.set(key, value),
                removeItem: async (key) => stored.delete(key),
            },
        },
        './agent-chats-store': { setTurnOutcome: (...args) => outcomes.push(args) },
    });
    return { transfer, store, outcomes, media };
}

test('mobile review → Link → Power-U files survive a stop, reconnect, partial response and retry', async (t) => {
    const data = databases(),
        { local, scope } = data;
    const reports = mockReports(),
        uploads = [];
    let release,
        lost = true,
        rejectFrame = true,
        expire = true;
    const relay = async (req, res) => {
        if (!req.url.startsWith('/v2/oldmyuneekor/shot/')) return reports.relay(req, res);
        assert.equal(req.headers.authorization, undefined);
        assert.equal(req.headers['client-id'], account.client_id);
        assert.match(req.headers['content-type'], /^multipart\/form-data; boundary=/);
        const form = await new Response(req, { headers: req.headers }).formData();
        assert.equal([...form.keys()].length, 1);
        const [[field, file]] = [...form];
        const isVideo = req.url.endsWith('/videos');
        assert.equal(file.type, isVideo ? 'video/mp4' : 'image/jpeg');
        assert.equal(file.name, field + (isVideo ? '.mp4' : '.jpg'));
        uploads.push([req.url.split('/shot/')[1], field, Buffer.from(await file.arrayBuffer())]);
        if (uploads.length === 1)
            await new Promise((resolve) => {
                release = resolve;
            });
        if (field === 'right' && expire) {
            expire = false;
            return res.writeHead(401).end();
        }
        const fail = field === 'topview02' && rejectFrame;
        res.writeHead(200).end(
            JSON.stringify(fail ? { uploaded: [], failed: [{ name: field, error: 'refused' }] } : { uploaded: [field], failed: [] }),
        );
    };
    let env = await localAssistant({ relay });
    t.after(async () => {
        release?.();
        scope.setAccountScopeRaw(null);
        env.mock.closeAllConnections();
        env.mock.close();
        await local.closeLocalDb();
        await cleanup();
    });
    const app = appClient(env.origin, async (input, send) => {
        const reply = await send();
        if (lost && input.method === 'put' && input.url.endsWith('/files/1')) {
            lost = false;
            throw Error('lost acknowledgement');
        }
        return reply;
    });
    const { transfer, store, outcomes, media } = phone(app, local, scope);
    scope.setAccountScopeRaw(account.client_id);
    const db = await local.getDb();
    await seedReport(db, 3);
    data.db.exec(
        "UPDATE live_range_shots SET device_model_id=4520; UPDATE live_range_shots SET club_id='DRIVER',device_model_id=5010 WHERE id=2; UPDATE live_range_shots SET device_model_id=999 WHERE id=4",
    );
    const selection = {
        name: 'Media',
        rows: [{ ...(await local.getSession(3)), shots: 4 }],
        asked: { chatId: 'test', turnId: 1 },
        clubIds: [],
        ball: 'MEDIUM',
    };
    const write = async (id, name, body) => {
        await mkdir(join(scratch, root(id)), { recursive: true });
        const path = root(id) + name;
        await writeFile(join(scratch, path), body);
        return path;
    };
    const first = await write(1, 'impact_00.jpg', image(1));
    const gap = await write(1, 'club_02.jpg', image(2));
    const zero = await write(1, 'club_00.jpg', image(0));
    const huge = await write(1, 'club_04.jpg', Buffer.alloc(5000 * 1024 + 1));
    await local.setShotImages(
        1,
        [first],
        [gap, zero, huge, root(1) + 'club_35.jpg', root(2) + 'club_03.jpg', root(1) + '../club_01.jpg'],
        false,
    );
    await local.setShotImages(2, [await write(2, 'impact_00.jpg', image(3))], [await write(2, 'club_23.jpg', image(4))], true);
    await local.setShotImages(3, [], [await write(3, 'club_34.jpg', image(5))], false);
    await local.setShotImages(4, [], [await write(4, 'club_00.jpg', image(6))], false);
    for (const [i, side] of ['left', 'right'].entries()) await write(2, side + '.mp4', video(i));
    const review = await transfer.reviewReport(selection);
    assert.equal(review.attachments.skipped, 5);
    assert.equal(review.attachments.videos, 2);
    assert.deepEqual(
        Array.from(review.attachments.files, (f) => f[3]),
        ['impact', 'club00', 'club02', 'impact', 'club23', 'left', 'right', 'club34'],
    );
    assert.equal(app.calls.length, 0);
    const job = () => store.useReportJob();
    const state = (expected) => waitFor(() => job()?.state === expected && job(), expected);
    assert.ok(store.startReportJob(review));
    assert.equal(store.startReportJob(review), false);
    await waitFor(() => release, 'first upload');
    const id = job().id;
    const sdk = createLinkClient(env.origin, () => account);
    const other = createLinkClient(env.origin, () => ({ client_id: 'local-B', access_token: 'synthetic-local-B' }));
    const input = app.calls.find((c) => c.url === '/v1/report-jobs').data;
    assert.doesNotMatch(JSON.stringify(input), /acct-|\.jpg|\.mp4|file:|shot_id|url_key/);
    assert.doesNotMatch([...stored.values()].join(''), /acct-|ballSpeed|file:|url_key/);
    assert.equal((await sdk.createReportJob(input)).job_id, id);
    const conflict = structuredClone(input);
    conflict.sessions[0].shots[0].media.files[0].sha256 = hash(image(8));
    await assert.rejects(sdk.createReportJob(conflict), { status: 409, code: 'request_key_conflict' });
    conflict.request_key = randomUUID();
    conflict.sessions[0].shots[0].media.files[0].kind = 'club35';
    await assert.rejects(sdk.createReportJob(conflict), { status: 422, code: 'invalid_report' });
    await assert.rejects(other.uploadReportFile(id, 0, bytes(image(1))), { status: 404 });
    await assert.rejects(other.finishReportJob(id), { status: 404 });
    assert.equal((await sdk.uploadReportFile(id, 0, bytes(image(1)))).state, 'sending');
    assert.equal(uploads.length, 1);
    store.stopReportJob(job());
    release();
    const paused = await state('paused');
    assert.equal(paused.files.sent, 1);
    assert.equal((await sdk.reportJob(id)).result, undefined);
    assert.equal(uploads.length, 1);
    await assert.rejects(sdk.uploadReportFile(id, 1, bytes(image(0))), { status: 409 });
    await assert.rejects(sdk.uploadReportFile(id, 1, new ArrayBuffer(5120001)), { status: 413 });
    assert.equal((await sdk.uploadReportFile(id, 0, bytes(image(1)))).files.sent, 1);
    await assert.rejects(sdk.createReportJob({ ...input, request_key: randomUUID() }), { status: 409, code: 'report_active' });
    store.resumeReportJob(paused);
    await state('disconnected');
    assert.equal(uploads.length, 2);
    scope.setAccountScopeRaw('local-B');
    assert.equal(job(), null);
    await write(3, 'club_34.jpg', image(7));
    scope.setAccountScopeRaw('local-A');
    const auth = await state('auth_required');
    assert.equal(auth.files.next, 6);
    store.resumeReportJob(auth);
    const partial = await state('partial');
    assert.equal(partial.files.sent, 6);
    assert.equal(partial.files.failed, 2);
    assert.equal(outcomes.length, 0);
    assert.equal((await sdk.reportJob(id)).result, undefined);
    assert.deepEqual(uploads, [
        ['1/images', 'ballimpact', image(1)],
        ['1/images', 'topview00', image(0)],
        ['1/images', 'topview02', image(2)],
        ['3/images/mini', 'ballimpact', image(3)],
        ['3/images/mini', 'sideview23', image(4)],
        ['3/videos', 'left', video(0)],
        ['3/videos', 'right', video(1)],
        ['3/videos', 'right', video(1)],
    ]);
    await write(3, 'club_34.jpg', image(5));
    rejectFrame = false;
    store.resumeReportJob(partial);
    const completed = await state('done');
    assert.equal(completed.files.sent, 8);
    assert.deepEqual(uploads.slice(8), [
        ['1/images', 'topview02', image(2)],
        ['2/images', 'topview34', image(5)],
    ]);
    assert.equal(reports.calls.length, 5);
    assert.equal(reports.calls[0].body.swingoptix, 'O');
    assert.deepEqual(
        reports.shots.map((s) => [s.client_shot_id, s.sensor_name]),
        [
            ['1', '4520'],
            ['3', '4520'],
            ['2', '5010'],
            ['4', undefined],
        ],
    );
    assert.equal(outcomes.length, 1);
    assert.equal(stored.size, 0);
    assert.deepEqual((await sdk.reportJobByKey(input.request_key)).result, result);
    assert.equal((await sdk.uploadReportFile(id, 0, bytes(image(1)))).state, 'done');
    assert.equal(uploads.length, 10);
    assert.equal(app.logs.length, 0);
    const inspect = new DatabaseSync(join(scratch, 'test.sqlite'), { readOnly: true });
    assert.equal(inspect.prepare('SELECT count(*) n FROM report_files').get().n, 0);
    assert.equal(inspect.prepare('SELECT payload FROM report_jobs').get().payload, null);
    inspect.close();

    // A direct MINI has a device image source even on older rows without a model.
    data.db.exec("UPDATE live_range_shots SET device_model_id = NULL, image_src_path = 'device/shot/' WHERE id = 2");
    const another = { ...selection, asked: { ...selection.asked, turnId: 2 } };
    const optOut = await transfer.reviewReport(another);
    assert.equal(optOut.attachments.files.find((f) => f[1] === 2 && f[3] === 'club23')[2], 5010);
    assert.equal((await transfer.reviewReport(another, false)).attachments.files.length, 0);
    assert.ok(store.startReportJob(optOut, false));
    const measurements = await state('done');
    assert.equal(measurements.files, undefined);
    const sent = app.calls.filter((c) => c.method === 'post' && c.url === '/v1/report-jobs').at(-1).data;
    assert.notEqual(sent.request_key, input.request_key);
    assert.ok(sent.sessions.every((s) => s.shots.every((shot) => !shot.media)));
    assert.equal(uploads.length, 10);
    assert.equal(reports.calls.length, 10);
    assert.equal(reports.calls[5].body.swingoptix, undefined);

    // Start a new job, then interrupt an attachment across a process restart.
    await stop(env.server.child);
    env.mock.closeAllConnections();
    env.mock.close();
    env = await localAssistant({ relay });
    const next = createLinkClient(env.origin, () => account);
    const files = structuredClone(review.attachments.files.slice(0, 2));
    const small = image(0);
    const largest = Buffer.concat([small.subarray(0, -2), Buffer.alloc(5120000 - small.length, 255), small.subarray(-2)]);
    files[1][4] = hash(largest);
    const one = media.attachFiles(review.payload, files);
    const pending = await next.createReportJob({ ...one, request_key: randomUUID() });
    await waitFor(async () => (await next.reportJob(pending.job_id)).state === 'files', 'files');
    const wrong = await next.uploadReportFile(pending.job_id, 0, bytes(image(9)));
    assert.equal(wrong.files.failed, 1);
    assert.equal(uploads.length, 10);
    await stop(env.server.child);
    env.mock.closeAllConnections();
    env.mock.close();
    env = await localAssistant({ relay });
    const restarted = createLinkClient(env.origin, () => account);
    const recovered = await restarted.reportJob(pending.job_id);
    assert.equal(recovered.files.next, 1);
    assert.equal(recovered.state, 'files');
    const last = await restarted.uploadReportFile(pending.job_id, 1, bytes(largest));
    assert.equal(uploads.at(-1)[1], 'topview00');
    assert.equal(hash(uploads.at(-1)[2]), hash(largest));
    assert.equal(last.state, 'partial');
    const finished = await restarted.finishReportJob(pending.job_id);
    assert.deepEqual(finished.result, result);
    assert.equal(finished.files.sent, 1);
    assert.equal(finished.files.failed, 1);
    assert.equal(reports.calls.length, 15);
    assert.equal(uploads.length, 11);
    assert.equal(reports.calls[10].body.swingoptix, undefined);
});
