import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { localAssistant, account } from './assistant-local.mjs';
import { appClient, clubs, databases, load, mobile, parser } from './assistant-app.mjs';
import { cleanup } from './processes.mjs';

const message = '최근 30일 드라이버 평균 알려줘';
const args = { period_days: 30, club: 'DRIVER', metric: 'summary', aggregation: 'average' };
const now = new Date(2026, 11, 24, 12).getTime();
const from = new Date(2026, 10, 25).getTime();

async function checkIntents(origin) {
    const sdk = createLinkClient(origin, () => account);
    const interpret = (text) => sdk.interpret(text, 'Asia/Seoul');
    for (const [text, filters] of [
        ['파워유리포트 생성해줘', {}],
        ['최근 30일 7번 아이언 Power-U 만들어줘', { period_days: 30, club: 'IRON7' }],
        ['파워 유 드라이버 리포트를 좀 만들어 주세요', { club: 'DRIVER' }],
        ['최근 3주 PowerU 리포트 작성해줘', { period_days: 21 }],
    ]) {
        assert.deepEqual(await interpret(text), { status: 'ready', intent: 'create_report', args: filters }, text);
    }
    assert.deepEqual(await interpret('리포트 만들어줘'), { status: 'clarify', missing: ['report_kind'] });
    assert.deepEqual(await interpret('리포트를 만들어줘 30일치 평균으로'), {
        status: 'ready',
        intent: 'get_report',
        args: { ...args, club: 'all' },
    });
    for (const text of [
        '파워유 리포트 생성해줘 취소',
        'Power-U 리포트 만들지 마',
        '7일 드라이버 평균과 Power-U 만들어줘',
        'Power-U 만들어주고 게임데이 켜줘',
        '최근 91일 Power-U 만들어줘',
    ]) {
        assert.deepEqual(await interpret(text), { status: 'unsupported' }, text);
    }
}

test('024 authenticated shared-pc HTTP → mobile client → account SQLite', async (t) => {
    t.after(cleanup);
    const { origin, mock, server } = await localAssistant();
    t.after(() => {
        mock.closeAllConnections();
        mock.close();
    });
    await t.test('SDK separates Power-U preparation, report choice and averages without a relay', () => checkIntents(origin));
    await t.test('SDK negotiates software independently of the legacy and shot grammars', async () => {
        const sdk = createLinkClient(origin, () => account);
        const zone = 'Asia/Seoul';
        for (const [text, product, action] of [
            ['VIEW 설치해줘', 'view', 'install'],
            ['리파인 플러스 업데이트해 줘', 'refine_plus', 'update'],
            ['에이미 파일만 받아줘', 'aimy', 'download'],
        ]) {
            assert.deepEqual(await sdk.interpret(text, zone), { status: 'unsupported' });
            assert.deepEqual(await sdk.interpretWithSoftware(text, zone),
                { status: 'ready', intent: 'manage_software', args: { product, action } });
        }
        assert.deepEqual(await sdk.interpretWithSoftware('종료해줘', zone),
            { status: 'clarify', missing: ['software_product'], args: { action: 'stop' } });
        const stop = '게임데이 종료해줘';
        assert.deepEqual(await sdk.interpretWithSoftware(stop, zone), await sdk.interpret(stop, zone));
        const post = (software, shots) => fetch(origin + '/v1/assistant', {
            method: 'POST',
            headers: {
                'content-type': 'application/json', 'client-id': account.client_id,
                Authorization: 'Bearer ' + account.access_token, 'Link-Software-Intent': software, 'Link-Shot-Query': shots,
            },
            body: JSON.stringify({ message: 'VIEW 설치', time_zone: zone }),
        });
        for (const [version, shots] of [['2', '1'], ['1, 1', '1'], ['1', '3']]) {
            assert.equal((await post(version, shots)).status, 400);
        }
        const response = await post('1', '1');
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal((await response.json()).intent, 'manage_software');
    });
    await t.test('027 chat and cross-device requests are unavailable by default', async () => {
        const sdk = createLinkClient(origin, () => account);
        await assert.rejects(sdk.syncChats(0, []), { status: 404 });
        await assert.rejects(sdk.reportRequests(), { status: 404 });
        await assert.rejects(sdk.receiveReports(true), { status: 404 });
    });
    // The adjacent app may be on the older stats screen or the Agent chat screen.
    if (existsSync(new URL('../../uneekor-mobileapp/src/features/stats/model/average-request.ts', import.meta.url))) {
        await checkStats(t, origin, server);
    } else {
        await t.test('Agent interprets filters, clarifies and queries only the current account’s session shots',
            t => checkAgent(t, origin, server));
    }
    await checkHttp(t, origin);
});

async function checkAgent(t, origin, server) {
    const { local } = databases();
    await local.setLocalDbAccount('local-A');
    t.after(() => local.setLocalDbAccount(null));
    const db = await local.getDb();
    const add = async (id, at, club, distance) => {
        await db.runAsync("INSERT INTO live_range_sessions(id,started_at,mode) VALUES(?,?,'range')", id, at);
        await db.runAsync('INSERT INTO live_range_shots(session_id,created_at,carry,total,club_id,is_putt) VALUES(?,?,?,?,?,0)',
            id, at, distance, distance + 10, club);
    };
    await add(1, from - 1, 'DRIVER', 900);
    await add(2, from, 'DRIVER', 200);
    await add(3, now - 1, 'DRIVER', 220);
    await add(4, now - 1, 'IRON7', 130);
    const software = load('src/features/agent/model/software-chat.ts', {});
    const { requestFromAssistant, clarifyChoices } = load('src/features/agent/model/assistant-request.ts',
        { './agent-request': parser, './software-chat': software });
    const { averagesByClub } = load('src/features/agent/model/practice-average.ts', { '@/theme/clubs': clubs, './agent-request': parser });
    const { linkClient, calls, auth } = appClient(origin);
    const date = new Date(now);
    const read = async text => requestFromAssistant(await linkClient.interpret(text, 'Asia/Seoul', true), date);
    const averages = async request => averagesByClub(await local.listBagShots(100), request, date);
    const query = await read(message);
    assert.equal(query.kind, 'average');
    const rows = await averages(query);
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0].carry }, { value: 210, count: 2 });
    assert.deepEqual({ ...rows[0].total }, { value: 220, count: 2 });
    const prompt = await read('드라이버 평균 캐리 알려줘');
    assert.equal(prompt.need, 'period');
    const choice = clarifyChoices(prompt).find(c => c.days === 30);
    assert.equal((await averages(choice.request))[0].carry.value, 210);
    const change = await read('드라이버 말고 7번 아이언으로 30일 평균 알려줘');
    assert.equal(change.need, 'confirm');
    assert.equal((await averages(clarifyChoices(change)[0].request))[0].carry.value, 130);
    for (const text of ['91일 평균', '최근 30일 드라이버 평균 취소', '7일 캐리 알려주고 게임데이 켜줘']) {
        assert.equal((await read(text)).kind, 'unknown');
    }
    await local.setLocalDbAccount('local-B');
    auth.generation++;
    auth.id = 'local-B';
    auth.token = 'synthetic-local-B';
    assert.equal((await averages(await read(message))).length, 0);
    assert.equal(calls.length, 7);
    assert.ok(calls.every(c => c.url === '/v1/assistant' && c.headers['Link-Software-Intent'] === '1'));
    assert.ok(!server.output.text.includes(message) && !server.output.text.includes(account.access_token));
}

async function checkStats(t, origin, server) {
    const { scope, local } = databases();
    await local.setLocalDbAccount('local-A');
    const db = await local.getDb();
    t.after(() => local.setLocalDbAccount(null));
    const session = (id, at, mode = 'range') =>
        db.runAsync('INSERT INTO live_range_sessions(id,started_at,mode) VALUES (?,?,?)', id, at, mode);
    const insert = (id, at, carry, total, club = 'DRIVER', putt = 0) =>
        db.runAsync(
            'INSERT INTO live_range_shots(session_id,created_at,carry,total,club_id,is_putt) VALUES(?,?,?,?,?,?)',
            id,
            at,
            carry,
            total,
            club,
            putt,
        );
    session(1, from - 1);
    session(2, from + 86400000);
    session(3, now - 1, 'putting');
    insert(1, from - 1, 290, 310);
    for (let i = 0; i < 9; ++i) insert(1, from + i, 200, 215);
    insert(2, from + 86400000, 220, null);
    insert(2, now + 1, 999, 999);
    insert(2, now, 111, 111, 'IRON7');
    insert(2, now, 111, 111, 'DRIVER', 1);
    insert(2, now, 0, 222);
    insert(3, now, 222, 222);
    // 101 sessions. Only the oldest (including its otherwise matching shot) lies beyond the cap.
    for (let i = 4; i <= 101; ++i) session(i, i === 101 ? from - 2000 : from + 1000);
    insert(101, from, 400, 400);
    let mode, unblock;
    const { linkClient, utils, auth, calls, logs } = appClient(origin, async (input, run) => {
        assert.deepEqual(Object.keys(input.data).sort(), ['message', 'time_zone']);
        if (mode === 'malformed')
            return { data: { status: 'ready', intent: 'get_report', args: { ...args, url: 'invalid' } } };
        if (mode === 'timeout') throw new (mobile('axios').AxiosError)('Timed out', 'ECONNABORTED');
        if (mode === 'limited')
            throw new (mobile('axios').AxiosError)('Busy', null, {}, null, {
                status: 429,
                headers: { 'retry-after': '10' },
                data: { error: 'rate_limited' },
            });
        if (mode === 'held')
            await new Promise((resolve) => {
                unblock = resolve;
            });
        return run();
    });
    const model = load('src/features/stats/model/practice-average.ts', {
        'date-fns': mobile('date-fns'),
        '@/theme/clubs': clubs,
    });
    const { createAverageRequest } = load('src/features/stats/model/average-request.ts', {
        '@/data/account-scope': scope,
        '@/utils/auth-utils': utils,
        './practice-average': model,
    });
    let reads = 0;
    const r = createAverageRequest({
        now: () => now,
        interpret: linkClient.interpret,
        readShots: (range) => {
            reads++;
            return local.listAverageShots(range, 100);
        },
    });
    t.after(r.dispose);
    const submit = async (text) => {
        r.reset();
        reads = 0;
        const before = calls.length;
        await Promise.all([r.submit(text), r.submit(text)]);
        assert.equal(calls.length - before, 1);
        return r.state;
    };
    await t.test('R1–R4 equivalent requests, clarification, confirmation, cancellation and midnight', async () => {
        for (const text of [message, '드라이버 30일 평균', '최근30일드라이버평균알려줘']) {
            assert.equal(parser.parseRequest(text).kind, 'interpret');
            const state = await submit(text);
            assert.equal(state.kind, 'result');
            assert.equal(reads, 1);
            assert.deepEqual({ ...state.report.args }, args);
            const [row] = state.report.clubs;
            assert.equal(state.report.clubs.length, 1);
            assert.deepEqual({ ...row.carry }, { kind: 'average', count: 10, meters: 202 });
            assert.deepEqual({ ...row.total }, { kind: 'average', count: 9, meters: 215 });
        }
        for (const period of ['일주일', '7일']) {
            const state = await submit('최근 ' + period + ' 드라이버 평균 캐리 알려줘');
            assert.equal(state.report.args.period_days, 7);
            assert.equal(state.report.clubs.length, 0);
            assert.equal(reads, 1);
            const before = calls.length;
            await Promise.all([r.extendPeriod(state), r.extendPeriod(state)]);
            assert.equal(calls.length, before);
            assert.equal(reads, 2);
            assert.deepEqual({ ...r.state.report.args }, { ...args, metric: 'carry' });
            assert.equal(r.state.report.clubs[0].carry.meters, 202);
            assert.equal(r.state.report.clubs[0].total, undefined);
        }
        for (const text of [
            '0일 평균',
            '91일 평균',
            '최근 30일 드라이버 평균 취소',
            '7일 캐리 알려주고 게임데이 켜줘',
            '다른 계정 7일 평균',
            'https://example.invalid 30일 평균',
        ]) {
            assert.equal((await submit(text)).kind, 'unsupported');
            assert.equal(reads, 0);
        }
        const period = await submit('드라이버 평균 캐리 알려줘');
        assert.equal(period.kind, 'period');
        assert.equal(reads, 0);
        await Promise.all([r.choosePeriod(period, 30), r.choosePeriod(period, 30)]);
        assert.equal(reads, 1);
        assert.equal(r.state.report.clubs[0].total, undefined);
        const correction = '드라이버 말고 7번 아이언으로 30일 평균 알려줘';
        const stale = await submit(correction);
        assert.equal(stale.kind, 'confirm');
        r.reset();
        await r.confirm(stale);
        assert.equal(reads, 0);
        const prompt = await submit(correction);
        assert.equal(reads, 0);
        await Promise.all([r.confirm(prompt), r.confirm(prompt)]);
        assert.equal(reads, 1);
        assert.equal(r.state.report.clubs[0].carry.count, 1);
        assert.equal(r.state.report.clubs[0].clubId, 'IRON7');
    });
    await t.test('R6 rejects malformed replies, timeout and expired login, keeps manual selection', async () => {
        for (mode of ['malformed', 'timeout', 'expired']) {
            if (mode === 'expired') auth.token = 'expired';
            assert.equal((await submit(message)).kind, mode === 'malformed' ? 'unsupported' : 'failed');
            assert.equal(reads, 0);
            await r.select(args);
            assert.equal(r.state.report.clubs[0].carry.meters, 202);
        }
        mode = null;
        auth.refresh = () => {
            auth.token = account.access_token;
            return true;
        };
        r.reset();
        await r.submit(message);
        assert.equal(r.state.kind, 'result');
        assert.equal(logs.length, 0);
        assert.ok(!server.output.text.includes(message) && !server.output.text.includes(account.access_token));
        const external = appClient('https://example.invalid/shared');
        await assert.rejects(external.linkClient.interpret(message), { kind: 'unsupported' });
        assert.equal(external.calls.length, 0);
    });
    await t.test('R5 no PC, 100 sessions, late result on account switch, empty new account', async () => {
        assert.equal((await local.pruneSessions(100))[0], 101);
        mode = 'held';
        r.reset();
        reads = 0;
        const pending = r.submit(message);
        while (!unblock) await new Promise((resolve) => setImmediate(resolve));
        auth.generation++;
        await local.setLocalDbAccount('local-B');
        unblock();
        await pending;
        assert.equal(reads, 0);
        assert.equal(r.state.kind, 'idle');
        mode = null;
        auth.id = 'local-B';
        auth.token = 'synthetic-local-B';
        assert.equal((await submit(message)).report.clubs.length, 0);
        assert.ok(calls.every((c) => c.url === '/v1/assistant'));
    });
    await t.test('R6 rate limit blocks repeated network requests but not manual selection', async () => {
        mode = 'limited';
        assert.equal((await submit(message)).kind, 'limited');
        const count = calls.length;
        r.reset();
        await r.submit(message);
        assert.equal(r.state.kind, 'limited');
        assert.equal(calls.length, count);
        await r.select(args);
        assert.equal(r.state.kind, 'result');
    });
}

async function checkHttp(t, origin) {
    await t.test('HTTP authentication, strict input, independent limit and no reflected text', async () => {
        const sdk = createLinkClient(origin, () => account);
        assert.deepEqual(await sdk.interpret(message, 'Asia/Seoul'), { status: 'ready', intent: 'get_report', args });
        const post = (data, headers = {}) =>
            fetch(origin + '/v1/assistant', {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    'client-id': account.client_id,
                    Authorization: 'Bearer ' + account.access_token,
                    ...headers,
                },
                body: JSON.stringify(data),
            });
        const body = { message, time_zone: 'Asia/Seoul' };
        assert.equal((await post(body, { 'client-id': '' })).status, 401);
        assert.equal((await post(body, { authorization: '' })).status, 401);
        for (const data of [
            { ...body, account: 'B' },
            { ...body, time_zone: '' },
            { message },
            { ...body, message: 'a'.repeat(5000) },
        ]) {
            const response = await post(data);
            assert.equal(response.status, 400);
            assert.ok(!(await response.text()).includes(message));
        }
        let res = await post(body);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        for (let i = 0; i < 41 && res.status === 200; i++) {
            await res.text();
            res = await post(body);
        }
        assert.equal(res.status, 429);
        assert.ok(Number(res.headers.get('retry-after')) > 0);
    });
}
