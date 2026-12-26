import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { appClient, clubs, databases, load, mobile, parser } from './assistant-app.mjs';
import { localAssistant } from './assistant-local.mjs';
import { mockReports, reportQuestion, result, seedReport } from './assistant-report.mjs';
import { cleanup, waitFor } from './processes.mjs';

const wire = load('src/data/link/report.ts', {});
const crypto = {
    randomUUID,
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (_, text) => createHash('sha256').update(text).digest('hex'),
};
const id = randomUUID();
test('027 trial routes require the exact DEV path and company origin', async () => {
    const link = 'https://54.180.163.150/shared/027';
    const rest = 'https://api-v2.golfsvc.com/v2';
    const stub = async () => ({ data: {} });
    const signal = new AbortController().signal;
    for (const suffix of ['', '/']) {
        const app = appClient(link + suffix, stub, rest + suffix);
        assert.equal(app.localReportsEnabled, true);
        assert.equal(app.pcInterpretationEnabled, false);
        await app.linkClient.syncChats('local-A', { cursor: 0, changes: [] }, signal);
        await app.linkClient.reportRequests('local-A', signal);
        await app.linkClient.reportJob('local-A', id, signal);
        assert.ok(app.calls.every(c => c.baseURL === link));
        assert.equal(app.pcApiEndpoint, 'https://54.180.163.150/shared');
    }
    for (const [base, api] of [[link + '-test', rest], [link, rest + '/other'], [link, 'https://localhost'],
        [link.replace('https:', 'http:'), rest]]) {
        const app = appClient(base, stub, api);
        await assert.rejects(app.linkClient.reportRequests('local-A', signal), { kind: 'unsupported' });
        assert.equal(app.calls.length, 0);
    }
});
test('Seoul DEV permits text interpretation only with the matching account service', async () => {
    const link = 'https://54.180.163.150/shared';
    const rest = 'https://api-v2.golfsvc.com/v2';
    const { signal } = new AbortController();
    const message = '파워유리포트 생성해줘';
    const data = { status: 'ready', intent: 'create_report', args: {} };
    const stub = async () => ({ data });
    for (const suffix of ['', '/']) {
        const app = appClient(link + suffix, stub, rest + suffix);
        assert.equal(app.localReportsEnabled, false);
        assert.equal(app.pcInterpretationEnabled, false);
        assert.deepEqual(await app.linkClient.interpret(message, signal), data);
        const { linkClient: client } = app;
        for (const request of [
            () => client.createReportJob('local-A', {}, signal),
            () => client.reportJobByKey('local-A', id, signal),
            () => client.reportJob('local-A', id, signal),
            () => client.stopReportJob('local-A', id, signal),
            () => client.resumeReportJob('local-A', id, signal),
            () => client.syncChats('local-A', { cursor: 0, changes: [] }, signal),
            () => client.receiveReports('local-A', true, signal),
            () => client.reportRequests('local-A', signal),
            () => client.requestReport('local-A', {}, signal),
            () => client.resolveReport('local-A', id, 'cancel', signal),
        ]) await assert.rejects(request(), { kind: 'unsupported' });
        assert.equal(app.calls.length, 1);
        const [input] = app.calls;
        assert.equal(input.method, 'post');
        assert.equal(input.url, '/v1/assistant');
        assert.deepEqual(Object.keys(input.data).sort(), ['message', 'time_zone']);
        assert.equal(input.data.message, message);
    }
    for (const [base, account] of [[link, 'http://localhost'], [link + '/other', rest], [link.replace('https:', 'http:'), rest],
        [link.replace('/shared', '.example.invalid/shared'), rest], [link, rest + '/test']]) {
        const app = appClient(base, stub, account);
        await assert.rejects(app.linkClient.interpret(message), { kind: 'unsupported' });
        assert.equal(app.calls.length, 0);
    }
});
test('unrecognized endpoints are blocked and local jobs require the current account', async () => {
    const local = 'http://127.0.0.1:1234';
    const other = 'https://localhost.example.invalid';
    const { signal } = new AbortController();
    for (const [link, rest] of [[other, local], [local, other], [other, other]]) {
        const app = appClient(link, undefined, rest);
        assert.equal(app.localReportsEnabled, false);
        assert.equal(app.pcInterpretationEnabled, false);
        await assert.rejects(app.linkClient.interpret('평균'), { kind: 'unsupported' });
        await assert.rejects(app.linkClient.createReportJob('local-A', {}, signal), { kind: 'unsupported' });
        await assert.rejects(app.linkClient.reportJob('local-A', id), { kind: 'unsupported' });
        assert.equal(app.calls.length, 0);
    }
    const app = appClient(local);
    await assert.rejects(app.linkClient.createReportJob('local-B', {}, signal), { kind: 'cancelled' });
    await assert.rejects(app.linkClient.reportJob('local-B', id), { kind: 'cancelled' });
    assert.equal(app.calls.length, 0);
});
async function checkQuestions(t, origin, scope, local) {
    const app = appClient(origin);
    const { createAverageRequest } = load('src/features/stats/model/average-request.ts', {
        '@/data/account-scope': scope,
        '@/utils/auth-utils': app.utils,
        './practice-average': load('src/features/stats/model/practice-average.ts', {
            'date-fns': mobile('date-fns'),
            '@/theme/clubs': clubs,
        }),
    });
    let reads = 0;
    const cards = [];
    const request = createAverageRequest({
        now: () => new Date(2026, 11, 24, 12).getTime(),
        interpret: app.linkClient.interpret,
        onReport: (card) => cards.push(structuredClone(card)),
        readShots: (range) => {
            reads++;
            return local.listAverageShots(range, 100);
        },
    });
    t.after(request.dispose);
    const ask = async (text) => {
        request.reset();
        const before = app.calls.length;
        assert.equal(parser.parseRequest(text).kind, 'interpret', text);
        await Promise.all([request.submit(text), request.submit(text)]);
        assert.equal(app.calls.length, before + 1);
        const { url, data } = app.calls.at(-1);
        assert.equal(url, '/v1/assistant');
        assert.deepEqual(Object.keys(data).sort(), ['message', 'time_zone']);
        assert.equal(data.message, text);
        return request.state;
    };
    for (const text of [
        'Power-U 리포트 생성 취소',
        'Power-U 리포트 두 개 만들어줘',
        '7일 드라이버 평균과 Power-U 만들어줘',
        'Power-U 만들어주고 게임데이 켜줘',
        '0일 Power-U 만들어줘',
        '최근 91일 Power-U 만들어줘',
        '최근 13주 Power-U 만들어줘',
        '7일 리포트 저장해줘',
        '최근 한 달 7번 아이언 리포트는 필요 없어',
        '30일 리포트 account_id=123',
        '지난달 -3일 리포트 생성해줘',
        '파워유 보여줘',
    ]) {
        assert.equal((await ask(text)).kind, 'unsupported', text);
    }
    const prompt = await ask('리포트 만들어줘');
    assert.equal(prompt.kind, 'report-kind');
    request.reset();
    request.chooseKind(prompt, 'report');
    assert.equal(reads, 0);
    assert.equal((await ask('리포트를 만들어줘 30일치 평균으로')).kind, 'result');
    assert.equal(reads, 1);
    assert.equal(cards.length, 0);
    await ask('파워유리포트 생성해줘');
    await ask('최근 3주 7번 아이언 파워유 만들어줘');
    await ask(reportQuestion);
    assert.deepEqual(cards, [
        { kind: 'report', scope: { type: 'choose' }, clubIds: [] },
        { kind: 'report', scope: { type: 'days', days: 21 }, clubIds: ['IRON7'] },
        { kind: 'report', scope: { type: 'days', days: 30 }, clubIds: ['IRON7'] },
    ]);
    assert.equal(reads, 1);
    const relative = cards.at(-1);
    const dated = await ask('12월 20일 리포트');
    assert.equal(dated.kind, 'report-kind');
    assert.equal(reads, 1);
    assert.equal(cards.length, 3);
    await request.chooseKind(dated, 'report');
    assert.equal(reads, 1);
    const day = { type: 'date', year: 2026, month: 12, day: 20 };
    assert.deepEqual(cards.at(-1), { kind: 'report', scope: day, clubIds: [] });
    await ask('2026-12-20 7번 아이언 파워유 만들어줘');
    assert.deepEqual(cards.at(-1), { kind: 'report', scope: day, clubIds: ['IRON7'] });
    const { planRows } = load('src/features/agent/model/report-plan.ts', { '@/theme/clubs': clubs, './agent-request': parser });
    const midnight = new Date(2026, 11, 20).getTime();
    const next = new Date(2026, 11, 21).getTime();
    const records = [midnight - 1, midnight, next - 1, next].map((endedAt, id) => ({
        id, endedAt, startedAt: endedAt - 60_000, mode: 'range', shotCount: 1, clubIds: ['IRON7'],
    }));
    const bag = records.map(({ id }) => ({ sessionId: id, clubId: 'IRON7' }));
    const rows = planRows(records, bag, cards.at(-1).scope, cards.at(-1).clubIds, new Date());
    assert.deepEqual(Array.from(rows, (row) => row.id), [2, 1]);
    for (const text of ['2027년 1월 1일 파워유 만들어줘', '2월 30일 리포트', '12월 20일 리포트 취소']) {
        assert.equal((await ask(text)).kind, 'unsupported');
    }
    assert.equal(cards.length, 5);
    assert.equal(reads, 1);
    return relative;
}
test('rejects incorrect job identity, totals, statuses and mismatched completion URLs', () => {
    const done = { job_id: id, state: 'done', phase: 'done', sent: 10, total: 10, result };
    assert.equal(wire.readReportStatus(done, id, 10).result.url, result.url);
    for (const patch of [
        { job_id: randomUUID() },
        { total: 11 },
        { sent: 11 },
        { sent: 9 },
        { state: 'sending' },
        { phase: 'shots' },
        { result: null },
        { result: { ...result, report_id: '124' } },
        { result: { ...result, url_key: 'abcdefgh1235' } },
        { result: { ...result, url: result.url + '&other=1' } },
        { result: { ...result, url: result.url.replace('my.', 'x.') } },
    ]) {
        assert.throws(() => wire.readReportStatus({ ...done, ...patch }, id, 10));
    }
});
test('report actions ignore legacy cards, unfinished jobs, screen exit and stale login', async () => {
    const data = databases();
    data.scope.setAccountScopeRaw('local-A');
    const events = [];
    let generation = 1;
    let read = async () => ({ job_id: id, phase: 'shots', state: 'sending', sent: 9, total: 10 });
    const actions = load('src/features/agent/model/report-result.ts', {
        'react-native': { Share: { share: (value) => events.push(value) } },
        'expo-router': { router: { push: (value) => events.push(value) } },
        '@/data/account-scope': data.scope,
        '@/data/client/link': { localReportsEnabled: true, linkClient: { reportJob: () => read() } },
        '@/data/link/report': wire,
        '@/utils/auth-utils': { getAuthGeneration: () => generation },
    });
    const card = { jobId: id, name: 'Test', shots: 10 };
    const controller = new AbortController();
    const invoke = () => actions.performReportAction(card, 'open', controller.signal);
    await assert.rejects(actions.performReportAction({ ...card, jobId: undefined }, 'share', controller.signal));
    await assert.rejects(invoke(), /incomplete/);
    const completed = { job_id: id, phase: 'done', state: 'done', sent: 10, total: 10, result };
    read = async () => ({ ...completed, result: { ...result, url: result.url.replace('123', '124') } });
    await assert.rejects(actions.performReportAction(card, 'share', controller.signal));
    read = async () => {
        generation++;
        return completed;
    };
    await invoke();
    read = async () => {
        data.scope.setAccountScopeRaw('local-B');
        return completed;
    };
    await invoke();
    read = async () => {
        controller.abort();
        return completed;
    };
    await invoke();
    assert.equal(events.length, 0);
});
test('mobile SQLite → authenticated Link jobs → local Power-U, including interruption and recovery', async (t) => {
    const data = databases(),
        { scope, local } = data;
    const mock = mockReports(),
        saved = new Map(),
        outcomes = [];
    const env = await localAssistant({ relay: mock.relay });
    t.after(async () => {
        mock.release?.();
        scope.setAccountScopeRaw(null);
        env.mock.closeAllConnections();
        env.mock.close();
        await local.closeLocalDb();
        await cleanup();
    });
    let network = 'ok',
        storageFailure = false,
        subscribed = false;
    const app = appClient(env.origin, async (input, execute) => {
        if (input.method === 'post' && input.url === '/v1/report-jobs') {
            const ticket = JSON.parse(saved.get('agent-report:local-A'));
            assert.equal(ticket.key, input.data.request_key);
            if (network === 'before') throw Error('offline');
            const response = await execute();
            if (network === 'after') throw Error('receipt lost');
            return response;
        }
        if (network === 'status') throw Error('offline');
        return execute();
    });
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
    });
    const store = load('src/features/agent/report-job-store.ts', {
        ...deps,
        './model/report-transfer': transfer,
        react: {
            useSyncExternalStore(subscribe, snapshot) {
                if (!subscribed) {
                    subscribed = true;
                    subscribe(() => {});
                }
                return snapshot();
            },
        },
        '@/data/client/link': app,
        '@/data/client/link-error': app.errors,
        '@/utils/async-storage': {
            __esModule: true,
            default: {
                getItem: async (key) => saved.get(key),
                removeItem: async (key) => saved.delete(key),
                setItem: async (key, value) => {
                    if (!storageFailure) saved.set(key, value);
                },
            },
        },
        './agent-chats-store': { setTurnOutcome: (...args) => outcomes.push(args) },
    });
    scope.setAccountScopeRaw('local-A');
    const db = await local.getDb();
    await seedReport(db);
    const cardRequest = await checkQuestions(t, env.origin, scope, local);
    const { planRows } = load('src/features/agent/model/report-plan.ts', { '@/theme/clubs': clubs, './agent-request': parser });
    const sessions = await local.listSessions();
    const rows = planRows(sessions, await local.listBagShots(100), cardRequest.scope, cardRequest.clubIds, new Date());
    assert.equal(rows.length, 1);
    assert.equal(rows[0].selected, true);
    assert.equal(rows[0].shots, 320);
    const job = store.useReportJob;
    const state = async (expected) => {
        try {
            return await waitFor(() => job()?.state === expected && job(), expected, 6500);
        } catch {
            throw Error(
                'Expected ' +
                    expected +
                    ' but got ' +
                    job()?.state +
                    ' after ' +
                    app.calls.length +
                    ' requests and ' +
                    mock.calls.length +
                    ' upstream calls',
            );
        }
    };
    const posts = () => app.calls.filter((c) => c.url === '/v1/report-jobs' && c.method === 'post');
    const selection = {
        name: 'Synthetic 7i',
        rows: rows.map(({ id, mode, shots }) => ({ id, mode, shots, startedAt: sessions.find((s) => s.id === id).startedAt })),
        clubIds: cardRequest.clubIds,
        ball: 'MEDIUM',
        asked: { chatId: 'test', turnId: 1 },
    };
    let turnId = 1;
    const prepare = () => transfer.reviewReport({ ...selection, asked: { chatId: 'test', turnId: turnId++ } });
    assert.equal(job(), null);
    const review = await prepare();
    const submitted = review.payload.sessions[0].shots;
    assert.equal(submitted.length, 320);
    assert.ok(submitted.every((s) => s.clubId === 'IRON7'));
    assert.deepEqual(Object.keys(submitted[0]), [...wire.shotFields]);
    await assert.rejects(transfer.reviewReport({ ...selection, clubIds: [] }));
    data.db.exec('UPDATE live_range_shots SET total=NULL WHERE id=1');
    await assert.rejects(prepare(), /Missing/);
    data.db.exec('UPDATE live_range_shots SET total=185 WHERE id=1');
    assert.equal(app.calls.length, 0);
    assert.equal(mock.calls.length, 0);
    storageFailure = true;
    assert.equal(store.startReportJob(await prepare()), true);
    await state('rejected');
    assert.equal(posts().length, 0);
    storageFailure = false;
    const stale = await prepare();
    data.db.exec('UPDATE live_range_shots SET total=184 WHERE id=1');
    assert.equal(store.startReportJob(stale), true);
    await state('changed');
    assert.equal(posts().length, 0);
    assert.equal(mock.calls.length, 0);
    data.db.exec('UPDATE live_range_shots SET total=185 WHERE id=1');
    for (const status of ['cancelled', 'expired', 'declined', 'no_records', 'done', 'unknown']) {
        const requestId = randomUUID();
        const remote = await transfer.reviewReport({
            ...selection,
            asked: { chatId: randomUUID(), turnId: randomUUID() },
            requestId,
            requestedDate: review.payload.sessions[0].date,
        });
        app.linkClient.reportRequests = async () => ({
            device_id: 'A',
            receiving: true,
            requests: [
                {
                    request_id: requestId,
                    state: status,
                    target_id: 'A',
                    expires_at_ms: Date.now() + 5000,
                    chat_id: remote.selection.asked.chatId,
                    turn_id: remote.selection.asked.turnId,
                    date: remote.selection.requestedDate,
                    club: 'IRON7',
                },
            ],
        });
        assert.equal(store.startReportJob(remote), true);
        await state('changed');
        assert.equal(posts().length, 0);
    }
    network = 'after';
    mock.mode = 'hold';
    assert.ok(store.startReportJob(review));
    assert.equal(store.startReportJob(review), false);
    await waitFor(() => job()?.sent === 100 && mock.release, 'first batch');
    const running = job();
    assert.equal(running.shots, 320);
    assert.equal(posts().length, 1);
    assert.ok(app.calls.some((c) => c.url.includes('by-key')));
    assert.ok(![...saved.values()].some((s) => s.includes('ballSpeed') || s.includes('url_key')));
    await delay(1100);
    assert.equal(job().sent, 100);
    store.stopReportJob(job());
    store.stopReportJob(running);
    await waitFor(() => app.calls.some((c) => c.url.endsWith('/stop')), 'stop');
    await delay(100);
    mock.release();
    const paused = await state('paused');
    assert.equal(paused.sent, 200);
    assert.equal(mock.shots.length, 200);
    scope.setAccountScopeRaw('local-B');
    assert.equal(job(), null);
    store.resumeReportJob(paused);
    network = 'status';
    scope.setAccountScopeRaw('local-A');
    await state('disconnected');
    network = 'ok';
    store.checkReportJob(job());
    const restored = await state('paused');
    assert.equal(restored.id, running.id);
    assert.equal(restored.sent, 200);
    store.resumeReportJob(restored);
    store.resumeReportJob(restored);
    const done = await state('done');
    assert.equal(done.sent, 320);
    assert.equal(done.id, running.id);
    assert.equal(store.startReportJob(review), false);
    assert.equal(saved.size, 0);
    assert.equal(posts().length, 1);
    for (const action of ['/stop', '/resume']) assert.equal(app.calls.filter((c) => c.url.endsWith(action)).length, 1);
    assert.deepEqual(
        mock.calls.filter((c) => c.body.shots).map((c) => c.body.shots.length),
        [100, 100, 100, 20],
    );
    assert.deepEqual(
        mock.shots.map((s) => Number(s.client_shot_id)),
        submitted.map((s) => s.id),
    );
    assert.equal(mock.calls.filter((c) => !c.path).length, 1);
    assert.equal(outcomes[0][2].jobId, done.id);
    assert.ok(!JSON.stringify(outcomes).includes(result.url_key));
    const history = load('src/features/agent/model/agent-chats.ts', {});
    const chat = history.withTurn([], 'test', {
        id: 1,
        at: 1,
        text: reportQuestion,
        request: cardRequest,
    });
    const card = history.parseChats(JSON.stringify(history.withOutcome(chat, ...outcomes[0])))[0].turns[0].outcome;
    const screens = [],
        shares = [];
    const actions = load('src/features/agent/model/report-result.ts', {
        ...deps,
        '@/data/client/link': app,
        'react-native': { Share: { share: (value) => shares.push(value) } },
        'expo-router': { router: { push: (value) => screens.push(value) } },
    });
    for (const action of ['open', 'share']) await actions.performReportAction(card, action, new AbortController().signal);
    assert.deepEqual(structuredClone(screens), [
        { pathname: '/power-u-report', params: { id: result.report_id, key: result.url_key, name: selection.name } },
    ]);
    assert.deepEqual(structuredClone(shares), [{ message: result.url, title: selection.name }]);
    assert.equal(posts().length, 1);
    network = 'before';
    assert.ok(store.startReportJob(await prepare()));
    await state('retry');
    data.db.exec('UPDATE live_range_shots SET total=180 WHERE id=1');
    store.retryReportJob(job());
    await state('changed');
    assert.equal(posts().length, 2);
    assert.ok(store.startReportJob(await prepare()));
    await state('retry');
    mock.mode = 'failed';
    network = 'ok';
    store.retryReportJob(job());
    await state('failed');
    assert.equal(posts()[2].data.request_key, posts()[3].data.request_key);
    assert.deepEqual(posts()[2].data, posts()[3].data);
    for (const [mode, status] of [
        ['missing', 'profile_missing'],
        ['expired', 'auth_required'],
    ]) {
        mock.mode = mode;
        assert.ok(store.startReportJob(await prepare()));
        await state(status);
    }
    mock.mode = 'ok';
    store.resumeReportJob(job());
    await state('done');
    mock.mode = 'lost';
    assert.ok(store.startReportJob(await prepare()));
    const unknown = await state('unknown');
    const count = app.calls.length;
    store.resumeReportJob(unknown);
    assert.equal(store.startReportJob(await prepare()), false);
    assert.equal(app.calls.length, count);
    assert.equal(app.logs.length, 0);
    assert.equal(outcomes.length, 2);
});
