import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { createShotReader, isShotInterpretation, isShotPlan, isShotQuery } from '../packages/mobile-client/src/shot-query.ts';
import cases from '../crates/server/tests/shot-query-cases.json' with { type: 'json' };
import { databases, clubs, load, mobile } from './assistant-app.mjs';
import { account, localAssistant } from './assistant-local.mjs';
import { cleanup } from './processes.mjs';

const units = load('src/utils/units.ts', {});
const now = new Date(2026, 11, 28, 13).getTime();
const start = new Date(2026, 10, 29).getTime();
const ready = (args) => ({ status: 'ready', intent: 'query_shots', args });
const agg = (field, fn = 'avg') => ({ field, function: fn });
const filter = (field, operator, value, unit) => ({ field, operator, value, ...(unit && { unit }) });
const query = (filters = [], aggregations = [agg('carry')], period = { period_days: 30 }) =>
    ({ ...period, filters, aggregations });
const listing = (order_by = 'created_at', direction = 'desc', limit = 10, filters = []) =>
    ({ period_days: 30, filters, list: { order_by, direction, limit } });
const ratio = (numerator_filters, filters = []) => ({ period_days: 30, filters, ratio: { numerator_filters } });

async function setup(t) {
    const { local, scope } = databases();
    await local.setLocalDbAccount('synthetic-A');
    t.after(() => local.setLocalDbAccount(null));
    const db = await local.getDb();
    const session = (id, at, mode = 'range') => db.runAsync(
        'INSERT INTO live_range_sessions(id,started_at,mode) VALUES(?,?,?)', id, at, mode);
    const shot = (carry, extra = {}) => {
        const row = { session_id: 1, created_at: now, club_id: 'DRIVER', carry, ...extra };
        const names = Object.keys(row);
        return db.runAsync(`INSERT INTO live_range_shots (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`, ...Object.values(row));
    };
    await session(1, start - 1);
    const calls = [];
    const ctx = {
        getAccountScope: scope.getAccountScope, getAuthGeneration: () => 1,
        units: () => ({ distance: 'meter', speed: 'm/s' }), now: () => now,
        getDb: async () => {
            const active = await local.getDb();
            return {
                getAllAsync(sql, ...params) {
                    calls.push({ sql, params });
                    return active.getAllAsync(sql, ...params);
                },
            };
        },
    };
    const reader = () => createShotReader(ctx, new AbortController().signal);
    const run = (args) => reader()(args);
    const row = async (...args) => (await run(query(...args))).groups[0].values;
    return { local, db, ctx, session, shot, calls, reader, run, row };
}

test('the Rust and TypeScript validators agree and reject invalid inputs before opening SQLite', async () => {
    let opens = 0;
    const ctx = { getAccountScope: () => 'local', getAuthGeneration: () => 1,
        units: () => ({}), now: () => now, getDb: () => { opens++; throw Error('unexpected DB'); } };
    const read = createShotReader(ctx, new AbortController().signal);
    for (const patch of cases.extended.valid) {
        const raw = { ...cases.extended.base, ...patch };
        assert.ok(isShotInterpretation(ready(raw), 2));
        assert.equal(isShotInterpretation(ready(raw), 1), false);
    }
    const prompt = { status: 'clarify', missing: ['shot_period'], args: { filters: [], list: listing().list } };
    assert.ok(isShotInterpretation(prompt, 2));
    assert.equal(isShotInterpretation(prompt, 1), false);
    for (const { base, valid, invalid } of [cases, cases.extended]) {
        for (const patch of valid) assert.ok(isShotQuery({ ...base, ...patch }), JSON.stringify(patch));
        for (const patch of invalid) {
            const raw = { ...base, ...patch };
            assert.equal(isShotQuery(raw), false, JSON.stringify(patch));
            assert.equal(isShotInterpretation(ready(raw)), false);
            await assert.rejects(read(raw), /Invalid shot query/);
        }
    }
    for (const value of [Infinity, -Infinity, NaN, undefined]) {
        await assert.rejects(read(query([filter('carry', 'gt', value)])), /Invalid shot query/);
    }
    for (const input of [
        null, { ...ready(query()), sql: 'SELECT 1' }, { ...ready(query()), intent: 'create_report' },
        { ...ready(query()), status: 'clarify' }, ready(Object.assign(Object.create({ db: 'x' }), query())),
        ready({ ...query(), filters: new Array(2) }), ready({ ...cases.base }),
        { status: 'clarify', missing: ['shot_period'], args: query() },
        { status: 'clarify', missing: ['distance_metric'], args: cases.base },
    ]) assert.equal(isShotInterpretation(input), false);
    await assert.rejects(read(query([], undefined, { date: { year: 2027, month: 1, day: 2 } })), /future/);
    await assert.rejects(read(query([filter('ball_speed', 'gte', 65, 'display')])), /unit required/);
    const display = [filter('ball_speed', 'gte', 65, 'display')];
    await assert.rejects(read(listing('carry', 'asc', 5, display)), /unit required/);
    await assert.rejects(read(ratio(display)), /unit required/);
    assert.equal(opens, 0);
});

test('actual app schema: shot dates, session cap and metric counts', async (t) => {
    const { db, session, shot, local, run } = await setup(t);
    await shot(200, { total: 230, created_at: start });
    await shot(220, { total: 0 });
    await shot(0, { total: 900 });
    assert.equal((await db.getFirstAsync('SELECT AVG(carry) AS mean FROM live_range_shots')).mean, 140);
    const q = { ...query([], [agg('carry'), agg('total')]), group_by: 'club' };
    const result = await run(q);
    assert.deepEqual(result.groups[0].values.map(v => [v.value, v.count]), [[210, 2], [230, 1]]);
    assert.equal(result.from, start);
    assert.equal(result.to, now);
    await session(2, now, 'putting');
    for (let id = 3; id <= 100; id++) await session(id, now);
    await session(101, start - 2);
    for (const extra of [
        { session_id: 101 }, { is_putt: 1 }, { session_id: 2 }, { club_id: 'PUTTER' }, { club_id: 'unknown' },
        { club_id: null }, { created_at: now + 1 }, { created_at: start - 1 },
    ]) await shot(400, extra);
    for (const value of [null, -5, 'bad', Infinity]) await shot(value);
    await shot(120, { club_id: 'IRON7' });
    const actual = await run(q);
    const groups = actual.groups.map(g => [g.club, ...g.values.map(v => [v.value, v.count])]);
    assert.deepEqual(groups, [['DRIVER', [210, 2], [230, 1]], ['IRON7', [120, 1], [null, 0]]]);
    // Only the older stats reader uses the same shot timestamps. Agent averages use session dates.
    if (existsSync(new URL('../../uneekor-mobileapp/src/features/stats/model/practice-average.ts', import.meta.url))) {
        const { queryPracticeAverage } = load('src/features/stats/model/practice-average.ts', {
            'date-fns': mobile('date-fns'), '@/theme/clubs': clubs,
        });
        const old = await queryPracticeAverage({ period_days: 30, club: 'all', aggregation: 'average', metric: 'summary' },
            range => local.listAverageShots(range, 100), now);
        assert.deepEqual(groups, Array.from(old.clubs,
            g => [g.clubId, [g.carry.meters, g.carry.count], [g.total.meters ?? null, g.total.count]]));
    }
    assert.deepEqual(actual.groups[0].values.map(v => v.value), [210, 230]);
    assert.deepEqual((await run(listing('carry'))).shots.map(s => s.values[0].value), [220, 200, 120]);
    assert.deepEqual((await run(ratio([filter('carry', 'gte', 200)]))).ratios[0],
        { club: null, total_count: 3, matched_count: 2, unmeasured_count: 0, ratio: 2/3, percentage: 2/3 * 100 });
    const legit = Array.from(clubs.CLUBS).filter(c => c.id !== 'PUTTER');
    assert.equal(legit.length, 41);
    for (const club of legit) {
        assert.ok(isShotQuery(query([filter('club', 'eq', club.id)])));
        await shot(100, { club_id: club.id });
    }
    assert.deepEqual((await run(q)).groups.map(g => g.club), legit.map(c => c.id));
});

test('metric validation preserves signed values and legitimate zeroes across filters and aggregates', async (t) => {
    const { shot, calls, row, run } = await setup(t);
    for (const [i, n] of [-2, 0, 2, null].entries()) {
        await shot(200 + i * 10, { ball_speed: [65, 66, 0, 67][i], side_spin: n, club_face_angle: n, club_path: n,
            club_lie_angle: n ?? 99999, total_spin: n, smash_factor: [1.45, 1.4, 0, null][i],
            ball_flight_type: ['SLICE', 'FADE', 'UNKNOWN', null][i] });
    }
    await shot(0, { club_path: 500, ball_speed: 500 });
    const values = await row([], [agg('side_spin'), agg('club_path', 'min'), agg('club_face_angle', 'max'),
        agg('total_spin', 'sum'), agg('ball_speed', 'avg'), agg('club_lie_angle'), agg('smash_factor', 'count'), agg('apex')]);
    assert.deepEqual(values.map(v => [v.value, v.count]), [[0,3],[-2,3],[2,3],[2,2],[66,3],[0,3],[2,2],[null,0]]);
    for (const [op, value, count] of [['eq', 0, 1], ['neq', 0, 2], ['gt', 0, 1], ['gte', 0, 2],
        ['lt', 0, 1], ['lte', 0, 2], ['between', [-2, 0], 2], ['in', [-2, 2], 2]]) {
        const [v] = await row([filter('club_path', op, value)], [agg('carry', 'count')]);
        assert.equal(v.value, count, op);
    }
    assert.equal((await row([filter('ball_flight_type','neq','SLICE')]))[0].value, 210);
    const [match] = await row([filter('club', 'in', ['DRIVER', 'IRON7']), filter('ball_flight_type', 'in', ['FADE', 'SLICE']),
        filter('ball_speed', 'gte', 65), filter('carry', 'lt', 210), filter('smash_factor', 'gte', 1.45)]);
    assert.equal(match.value, 200);
    const { sql, params } = calls.at(-1);
    assert.doesNotMatch(sql, /DRIVER|IRON7|SLICE|1\.45|\b210\b|device_key|app_settings|impact_paths|SELECT \*/);
    assert.deepEqual(params.slice(-6), ['FADE', 'SLICE', 65, 210, 1.45, 1]);
    const empty = await run(query([filter('carry', 'gt', 1000)], [agg('carry','count'), agg('total','sum')]));
    assert.deepEqual(empty.groups[0].values.map(v => [v.value,v.count]), [[0,0],[null,0]]);
    for (const patch of cases.valid) await run({ ...cases.base, ...patch });
    for (const patch of cases.extended.valid) await run({ ...cases.extended.base, ...patch });
});

test('user units are normalized before comparison and converted after aggregation without rounding', async (t) => {
    const { ctx, row, shot } = await setup(t);
    ctx.units = () => ({ distance: 'yard', speed: 'mph' });
    await shot(200, { ball_speed: 65 });
    await shot(175, { ball_speed: 60 });
    const [carry, speed] = await row([
        filter('ball_speed', 'gte', 140, 'display'), filter('carry', 'gte', 200, 'display'),
    ], [agg('carry'), agg('ball_speed')]);
    assert.equal(carry.value, 200);
    assert.deepEqual(carry.display, { unit: 'yd', value: units.distanceFromMeters(200, 'yard') });
    assert.deepEqual(speed.display, { unit: 'mph', value: units.speedFromMs(65, 'mph') });
    for (const unit of ['mph', 'km/h', 'yd/s', 'm/s']) {
        ctx.units = () => ({ distance: 'meter', speed: unit });
        const threshold = units.speedFromMs(63, unit);
        const [sample] = await row([filter('ball_speed', 'gt', threshold, unit === 'm/s' ? 'display' : unit)], [agg('ball_speed')]);
        assert.equal(sample.value, 65);
        assert.equal(sample.display.value, units.speedFromMs(65, unit));
    }
    assert.equal((await row([filter('carry', 'gte', 200, 'yd')]))[0].count, 1);
    assert.equal((await row([filter('ball_speed', 'gt', 65)]))[0].count, 0);
});

test('shot date and calendar month use local midnights including DST, year rollover and leap day', async (t) => {
    const { ctx, run, shot } = await setup(t);
    const previous = process.env.TZ;
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
    for (const [zone, month, day] of [['Asia/Seoul', 2, 8], ['America/New_York', 2, 8], ['Europe/Berlin', 9, 25]]) {
        process.env.TZ = zone;
        ctx.now = () => new Date(2026, month, day + 1, 12).getTime();
        const got = await run(query([], undefined, { date: { month: month + 1, day } }));
        assert.equal(got.from, new Date(2026, month, day).getTime());
        assert.equal(got.to + 1, new Date(2026, month, day + 1).getTime());
        assert.equal((got.to + 1 - got.from) / 3_600_000, { 'Asia/Seoul': 24, 'America/New_York': 23, 'Europe/Berlin': 25 }[zone]);
        assert.equal((await run(query([], undefined, { period_days: 2 }))).from, got.from);
        const previousDay = await run({ relative_day: 'yesterday', filters: [], list: listing().list });
        assert.equal(previousDay.from, got.from);
        assert.equal(previousDay.to, got.to);
    }
    ctx.now = () => new Date(2027, 0, 3).getTime();
    const boundary = new Date(2027, 0, 1).getTime();
    await shot(220, { created_at: boundary - 1 });
    await shot(240, { created_at: boundary });
    const last = await run(query([], undefined, { calendar_month: 'previous' }));
    assert.equal(last.to, boundary - 1);
    assert.equal(last.groups[0].values[0].value, 220);
    const current = await run(query([], undefined, { calendar_month: 'current' }));
    assert.equal(current.from, boundary);
    assert.equal(current.groups[0].values[0].value, 240);
    const leap = await run(query([], undefined, { date: { month: 2, day: 29 } }));
    assert.equal(leap.from, new Date(2024, 1, 29).getTime());
});

test('lists use a deterministic cutoff, local detail keys and only measured sort values', async t => {
    const { shot, session, ctx, calls, run } = await setup(t);
    ctx.units = () => ({ distance: 'yard', speed: 'mph' });
    await session(2, now);
    await shot(200, { id: 8, session_id: 2, ball_speed: 65, total: 0, club_path: -1, ball_flight_type: 'SLICE' });
    await shot(200, { id: 9, created_at: now - 1, ball_speed: 65, club_path: 0 });
    await shot(205, { id: 2, ball_speed: 65, club_path: -2, ball_flight_type: 'UNKNOWN' });
    await shot(210, { id: 3, ball_speed: 0, club_path: Infinity });
    await shot(220, { id: 4, ball_speed: null });
    await shot(0, { id: 5, ball_speed: 90 });
    await shot(190, { id: 6, ball_speed: 60 });
    const ids = async q => (await run(q)).shots.map(s => s.shot_id);
    const args = listing('ball_speed', 'desc', 2, [filter('ball_speed', 'gte', 140, 'display')]);
    const got = await run(args);
    assert.deepEqual(got.shots.map(s => s.shot_id), [8, 2]);
    assert.equal(got.shots[1].ball_flight_type, null);
    const { values, ...identity } = got.shots[0];
    assert.deepEqual(identity, { shot_id: 8, session_id: 2, created_at: now, club: 'DRIVER', ball_flight_type: 'SLICE' });
    assert.deepEqual(values.map(v => v.field), ['carry', 'total', 'ball_speed', 'smash_factor']);
    assert.equal(values[0].display.value, units.distanceFromMeters(200, 'yard'));
    assert.equal(values[1].value, null);
    assert.equal(values[2].display.value, units.speedFromMs(65, 'mph'));
    assert.deepEqual(await ids(args), [8, 2]);
    assert.deepEqual(await ids(listing('ball_speed', 'asc')), [6, 8, 2, 9]);
    assert.deepEqual(await ids(listing('created_at', 'asc')), [9, 8, 6, 4, 3, 2]);
    assert.deepEqual(await ids(listing('total')), []);
    const path = await run(listing('club_path', 'asc'));
    assert.deepEqual(path.shots.map(s => s.values.at(-1).value), [-2, -1, 0]);
    assert.doesNotMatch(calls[0].sql, /140|SELECT \*|device_|impact_|image_|app_settings|SLICE/);
    assert.match(calls[0].sql, /ORDER BY ball_speed DESC, created_at DESC, shot_id DESC LIMIT \?/);
    assert.deepEqual(calls[0].params.slice(-2), [140 * 0.44704, 2]);
    for (let i = 10; i <= 60; ++i) await shot(200, { id: i });
    assert.deepEqual(await ids(listing('created_at', 'desc', 50)), Array.from({ length: 50 }, (_, i) => 60 - i));
});

test('ratios separate population, missing measurements and matches in a single SQLite read', async t => {
    const { shot, calls, run, ctx } = await setup(t);
    for (const [i, label] of ['SLICE', 'PUSH_SLICE', 'PULL_SLICE', 'HOOK', 'UNKNOWN', null].entries()) {
        await shot(200 + i, { ball_flight_type: label, ball_speed: [65, 60, null, 66, 0, 67][i], smash_factor: [1.45, 1.44, 1.5, null, 0, 1.48][i] });
    }
    await shot(199, { club_id: 'IRON7', ball_flight_type: 'DRAW' });
    await shot(160, { club_id: 'IRON9' });
    await shot(0, { ball_flight_type: 'SLICE' });
    const driver = filter('club', 'eq', 'DRIVER');
    const slice = filter('ball_flight_type', 'eq', 'SLICE');
    const row = (club, total_count, matched_count, unmeasured_count, ratio) =>
        ({ club, total_count, matched_count, unmeasured_count, ratio, percentage: ratio === null ? null : ratio * 100 });
    const all = await run({ ...ratio([slice]), group_by: 'club' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /CAST\(matched_count AS REAL\) \/ NULLIF\(total_count, 0\)/);
    assert.deepEqual(all.ratios, [row('DRIVER', 4, 1, 2, .25), row('IRON7', 1, 0, 0, 0), row('IRON9', 0, 0, 1, null)]);
    const result = async (filters, base = [driver]) => (await run(ratio(filters, base))).ratios[0];
    assert.deepEqual(await result([{ ...slice, operator: 'neq' }]), row(null, 4, 3, 2, .75));
    assert.deepEqual(await result([filter('ball_flight_type', 'in', ['SLICE', 'PUSH_SLICE', 'PULL_SLICE'])]), row(null, 4, 3, 2, .75));
    assert.deepEqual(await result([slice], [filter('carry', 'gt', 500)]), row(null, 0, 0, 0, null));
    ctx.units = () => ({ distance: 'yard', speed: 'mph' });
    const fast = filter('ball_speed', 'gte', 140, 'display');
    const smash = filter('smash_factor', 'gte', 1.45);
    assert.deepEqual(await result([fast, smash], [driver, filter('carry', 'between', [210, 225], 'yd')]), row(null, 3, 2, 3, 2/3));
    assert.deepEqual(await result([smash], [driver, fast]), row(null, 2, 2, 1, 1));
    assert.deepEqual(await result([fast, slice]), row(null, 3, 1, 3, 1/3));
    assert.doesNotMatch(calls.at(-1).sql, /DRIVER|SLICE|140|SELECT \*/);
});

test('list and ratio queries snapshot nested fields and discard late results', async t => {
    const { shot, ctx, reader, local } = await setup(t);
    await shot(200, { ball_flight_type: 'SLICE' });
    const getDb = ctx.getDb;
    for (const input of [listing(), ratio([filter('ball_flight_type', 'in', ['SLICE', 'HOOK'])])]) {
        ctx.getDb = getDb;
        const copy = structuredClone(input);
        const pending = reader()(input);
        if (input.list) input.list.limit = 1;
        else input.ratio.numerator_filters[0].value.pop();
        assert.deepEqual((await pending).args, copy);
        const stale = reader();
        await local.setLocalDbAccount('synthetic-B');
        assert.equal(await stale(input), undefined);
        await local.setLocalDbAccount('synthetic-A');
        for (const reason of ['abort', 'relogin']) {
            const cancel = new AbortController();
            let generation = 1;
            ctx.getAuthGeneration = () => generation;
            ctx.getDb = async () => ({ getAllAsync: async () => {
                if (reason === 'abort') cancel.abort();
                else generation++;
                return [{}];
            } });
            assert.equal(await createShotReader(ctx, cancel.signal)(input), undefined);
        }
    }
});

test('late interpretation, DB open, rows and errors are discarded after cancellation or login change', async (t) => {
    const { local, ctx, calls, reader } = await setup(t);
    let generation = 1;
    ctx.getAuthGeneration = () => generation;
    const response = query();
    const stale = reader();
    await local.setLocalDbAccount('synthetic-B');
    assert.equal(await stale(response), undefined);
    await local.setLocalDbAccount('synthetic-A');
    generation++;
    assert.equal(await stale(response), undefined);
    const pending = reader();
    await local.setLocalDbAccount(null);
    assert.equal(await pending(response), undefined);
    assert.equal(await reader()(response), undefined);
    await local.setLocalDbAccount('synthetic-B');
    const before = new AbortController();
    const read = createShotReader(ctx, before.signal);
    before.abort();
    assert.equal(await read(response), undefined);
    assert.equal(calls.length, 0);
    ctx.getDb = async () => { generation++; return { getAllAsync: () => assert.fail('obsolete DB') }; };
    assert.equal(await reader()(response), undefined);
    for (const reason of ['abort', 'relogin', 'error']) {
        const cancel = new AbortController();
        const gate = Promise.withResolvers();
        const rows = Promise.withResolvers();
        ctx.getDb = async () => ({ getAllAsync: () => { gate.resolve(); return rows.promise; } });
        const result = createShotReader(ctx, cancel.signal)(response);
        await gate.promise;
        if (reason === 'abort') cancel.abort();
        else generation++;
        if (reason === 'error') rows.reject(Error('closed database'));
        else rows.resolve([{ v0: 999, n_carry: 1 }]);
        assert.equal(await result, undefined);
    }
});

test('authenticated loopback → validated plan → local SQLite, with legacy requests unchanged', async (t) => {
    t.after(cleanup);
    const { origin, mock, server } = await localAssistant();
    t.after(() => { mock.closeAllConnections(); mock.close(); });
    const sdk = createLinkClient(origin, () => account);
    const { shot, calls, reader, run } = await setup(t);
    await shot(200, { ball_speed: 65, back_spin: 2450 });
    await shot(220, { ball_speed: 69, back_spin: 2550 });
    await shot(100, { ball_speed: 60 });
    await shot(0, { ball_speed: 75 });
    await shot(120, { club_id: 'IRON7', ball_speed: 66, back_spin: 3500 });
    const text = '최근 30일 동안 드라이버 볼스피드가 65m/s 이상인 샷들의 평균 캐리 알려줘';
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const read = reader();
    assert.deepEqual(await sdk.interpret(text, zone), { status: 'unsupported' });
    const parsed = await sdk.interpretWithShots(text, zone);
    assert.deepEqual(parsed, ready({ ...cases.base, ...cases.valid[0] }));
    assert.ok(isShotInterpretation(parsed));
    const result = await read(parsed.args);
    assert.deepEqual(result.groups[0].values.map(v => v.value), [210, 2]);
    assert.deepEqual(await run(parsed.args), result);
    const prompt = await sdk.interpretWithShots('클럽별 평균 백스핀 보여줘', zone);
    assert.deepEqual(prompt.missing, ['shot_period']);
    assert.ok(isShotInterpretation(prompt));
    assert.ok(isShotPlan(prompt.args));
    await assert.rejects(read(prompt.args), /Invalid shot query/);
    assert.equal(calls.length, 2);
    const stats = await run({ ...prompt.args, period_days: 7 });
    assert.deepEqual(stats.groups.map(g => [g.club, g.values[0].value]), [['DRIVER', 2500], ['IRON7', 3500]]);
    await t.test('all 24 metric names select the intended column on the app schema', async () => {
        const metrics = [
            ['캐리', 'carry'], ['총거리', 'total'], ['클럽스피드', 'club_speed'], ['볼스피드', 'ball_speed'],
            ['발사각', 'launch_angle'], ['사이드앵글', 'side_angle'], ['백스핀', 'back_spin'], ['사이드스핀', 'side_spin'],
            ['총스핀', 'total_spin'], ['스매시팩터', 'smash_factor'], ['어택앵글', 'attack_angle'], ['다이내믹 로프트', 'dynamic_loft'],
            ['클럽패스', 'club_path'], ['페이스앵글', 'club_face_angle'], ['페이스투패스', 'face_to_path'], ['스핀축', 'spin_axis'],
            ['낙하각', 'descent_angle'], ['라이각', 'club_lie_angle'], ['최고 높이', 'apex'], ['정점 거리', 'apex_distance'],
            ['비행시간', 'flight_time'], ['좌우 편차', 'side_total'], ['착지 편차', 'side_carry'], ['런거리', 'run'],
        ];
        const sample = Object.fromEntries(metrics.map(([, field], i) => [field, i + 1]));
        await shot(sample.carry, { ...sample, created_at: new Date(2026, 11, 27, 15).getTime() });
        for (let i = 0; i < metrics.length; i += 4) {
            const group = metrics.slice(i, i + 4);
            const question = '12월 27일 평균 ' + group.map(([name]) => name).join(' ') + ' 알려줘';
            const response = await sdk.interpretWithShots(question, zone);
            assert.ok(isShotInterpretation(response) && response.status === 'ready', question);
            const result = await run(response.args);
            assert.deepEqual(result.groups[0].values.map(v => [v.field, v.function, v.value]),
                group.flatMap(([, field]) => [[field, 'avg', sample[field]], [field, 'count', 1]]));
        }
    });
    for (const other of ['7일 평균 캐리', '파워유리포트 생성해줘', '게임데이 켜줘', '7일 평균 캐리 취소']) {
        assert.deepEqual(await sdk.interpretWithShots(other, zone), await sdk.interpret(other, zone));
    }
    const post = (version, extra = {}, token = account.access_token) => fetch(origin + '/v1/assistant', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Link-Shot-Query': version,
            'Client-Id': account.client_id, Authorization: 'Bearer ' + token },
        body: JSON.stringify({ message: text, time_zone: zone, ...extra }),
    });
    const http = await post('1');
    assert.equal(http.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await http.json(), parsed);
    assert.equal((await post('1', {}, 'expired')).status, 401);
    assert.deepEqual(await (await post('2')).json(), parsed);
    for (const bad of ['0', '3', '1, 1', '1, 2', '2, 2', '']) assert.equal((await post(bad)).status, 400);
    for (const question of ['오늘 슬라이스 비율', '오늘 캐리가 가장 긴 샷 5개 보여줘']) {
        assert.deepEqual(await sdk.interpretWithShots(question, zone), { status: 'unsupported' });
        assert.deepEqual(await sdk.interpret(question, zone), { status: 'unsupported' });
        assert.ok(isShotInterpretation(await sdk.interpretWithShots(question, zone, undefined, 2)));
    }
    for (const extra of [{ args: parsed.args }, { shots: [] }, { db_path: 'other.db' }, { account: 'B' }, { sql: 'SELECT 1' }]) {
        assert.equal((await post('1', extra)).status, 400);
    }
    assert.ok(!server.output.text.includes(text));
});
