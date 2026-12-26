// Default to fixture replies. With LINK_ASSISTANT_LOCAL=1 use a fresh authenticated server.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../../uneekor-mobileapp/package.json', import.meta.url));
const { load } = require('./scripts/tests/lib/connection-test-harness.cjs');
const account = load('src/data/account-scope.ts', {});
account.setAccountScopeRaw('mock');
const clubs = load('src/theme/clubs.ts', { './club-colors': load('src/theme/club-colors.ts', {}) });
const { parseRequest } = load('src/features/agent/model/agent-request.ts', {});
const average = load('src/features/stats/model/practice-average.ts', { 'date-fns': require('date-fns'), '@/theme/clubs': clubs });
const { createAverageRequest } = load('src/features/stats/model/average-request.ts', {
    '@/data/account-scope': account,
    '@/utils/auth-utils': { getAuthGeneration: () => 1 },
    './practice-average': average,
});

// Keep the final evaluation set separate from these repeatable checks.
const cases = ['assistant-cases', 'assistant-dev-cases', 'assistant-question-cases'].flatMap(name => {
    const groups = JSON.parse(readFileSync(new URL('../crates/server/tests/' + name + '.json', import.meta.url), 'utf8'));
    return groups.flatMap(group => group.cases ?? group.messages.map(message => ({ message, expected: group.expected })));
});
const replies = new Map(cases.map(({ message, expected }) => [message, expected]));
let client;
if (process.env.LINK_ASSISTANT_LOCAL === '1') {
    const { localAssistant } = await import('./assistant-local.mjs');
    const { appClient } = await import('./assistant-app.mjs');
    const { cleanup } = await import('./processes.mjs');
    const { origin, mock, server } = await localAssistant({ proxy:true });
    test.after(async () => {
        mock.closeAllConnections();
        mock.close();
        await cleanup();
        assert.equal(client.calls.length, cases.length);
        assert.equal(client.logs.length, 0);
        assert.ok(!server.output.text.includes('드라이버'));
    });
    let sent = 0;
    client = appClient(origin, (request, execute) => {
        request.headers['X-Forwarded-For'] = '192.0.2.' + (1 + sent++ % 10);
        return execute();
    });
}
const now = new Date(2026, 11, 24, 12).getTime();
const shots = clubs.CLUBS.flatMap(({ id }, index) => Array.from({ length: 10 }, (_, n) => ({
    mode: 'range', isPutt: false, clubId: id, createdAt: now - n, carry: 200 - index, total: 215 - index,
})));
function expectedClubs({ club, metric }) {
    const rows = [];
    for (const [index, { id }] of clubs.CLUBS.entries()) {
        if (id === 'PUTTER' || (club !== 'all' && club !== id)) continue;
        const row = { clubId: id };
        if (metric !== 'total') row.carry = { kind: 'average', count: 10, meters: 200 - index };
        if (metric !== 'carry') row.total = { kind: 'average', count: 10, meters: 215 - index };
        rows.push(row);
    }
    return rows;
}

for (const [kind, group] of Object.entries(Object.groupBy(cases, c => c.expected.reason ?? c.expected.status))) {
    test(`024 R1·R2 모바일 ${client ? '로컬 API' : '모의 응답'} ${kind} ${group.length}건`, async t => {
        const messages = [];
        const reads = [];
        const proposals = [];
        const request = createAverageRequest({
            now: () => now,
            onReport: proposal => proposals.push(proposal),
            interpret: async message => {
                messages.push(message);
                if (!client) return structuredClone(replies.get(message));
                const reply = await client.linkClient.interpret(message);
                assert.deepEqual(reply, replies.get(message));
                return reply;
            },
            readShots: async range => {
                reads.push({ ...range });
                return shots;
            },
        });
        t.after(request.dispose);
        for (const { message, expected } of group) {
            request.reset();
            messages.length = reads.length = 0;
            if (expected.status !== 'unsupported') assert.equal(parseRequest(message).kind, 'interpret', message);
            await Promise.all([request.submit(message), request.submit(message)]);
            assert.deepEqual(messages, [message]);
            assert.deepEqual(proposals, [], message);
            if (expected.status !== 'ready') assert.equal(reads.length, 0, message);
            if (expected.status === 'unsupported') {
                assert.equal(request.state.kind, 'unsupported', message);
                continue;
            }
            let args = expected.args;
            if (expected.status === 'clarify') {
                if (expected.missing?.[0] === 'report_kind') {
                    assert.equal(request.state.kind, 'report-kind', message);
                    request.chooseKind(request.state, 'average');
                    assert.equal(reads.length, 0);
                }
                const prompt = request.state;
                if (expected.reason === 'confirm_change') {
                    assert.equal(prompt.kind, 'confirm', message);
                    args = expected.candidate;
                    assert.deepEqual({ ...prompt.candidate }, args, message);
                    await Promise.all([request.confirm(prompt), request.confirm(prompt)]);
                } else {
                    assert.equal(prompt.kind, 'period', message);
                    const filters = expected.args ?? { aggregation: 'average', club: 'all', metric: 'summary' };
                    assert.deepEqual({ ...prompt.filters }, filters, message);
                    args = { ...filters, period_days: 30 };
                    await Promise.all([request.choosePeriod(prompt, 30), request.choosePeriod(prompt, 30)]);
                }
            }
            assert.equal(request.state.kind, 'result', message);
            const { report } = request.state;
            if (args.date) args = { ...args, date: { year: 2026, ...args.date } };
            assert.deepEqual(structuredClone(report.args), args, message);
            const from = args.date
                ? new Date(args.date.year, args.date.month - 1, args.date.day).getTime()
                : new Date(2026, 11, 24 - args.period_days + 1).getTime();
            const range = { from, to: now, club: args.club };
            assert.deepEqual(reads, [range], message);
            assert.deepEqual(structuredClone(report.clubs), expectedClubs(args), message);
            request.reset();
            await request.select(args);
            assert.deepEqual(reads, [range, range], message);
            assert.deepEqual(request.state.report, report, message);
            assert.deepEqual(messages, [message]);
        }
    });
}

test('024 R3·R4 서울·뉴욕·베를린의 연도 경계와 서머타임 전후에 현지 날짜로 1~90일을 센다', async t => {
    const original = process.env.TZ;
    t.after(() => {
        if (original === undefined) delete process.env.TZ;
        else process.env.TZ = original;
    });
    const driver = { mode: 'range', clubId: 'DRIVER', isPutt: false, carry: 200, total: 215 };
    for (const zone of ['Asia/Seoul', 'America/New_York', 'Europe/Berlin']) {
        process.env.TZ = zone;
        assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, zone);
        for (const [month, day] of [[3, 8], [3, 29], [10, 25], [11, 1]]) {
            const from = new Date(2026, month - 1, day).getTime();
            const to = new Date(2026, month - 1, day + 1).getTime() - 1;
            const args = { date: { year: 2026, month, day }, aggregation: 'average', club: 'DRIVER', metric: 'carry' };
            const report = await average.queryPracticeAverage(args, async range => {
                assert.deepEqual({ ...range }, { from, to, club: 'DRIVER' });
                return [from - 1, from, to, to + 1].map(createdAt => ({ ...driver, createdAt }));
            }, new Date(2026, 11, 24).getTime());
            assert.deepEqual({ ...report.clubs[0].carry }, { kind: 'average', count: 2, meters: 200 });
        }
        for (const [month, day] of [[1, 1], [3, 10], [4, 1], [11, 3], [12, 24]]) {
            const to = new Date(2026, month - 1, day, 12).getTime();
            for (let days = 1; days <= 90; days++) {
                const from = new Date(2026, month - 1, day - days + 1).getTime();
                const args = { period_days: days, aggregation: 'average', club: 'DRIVER', metric: 'summary' };
                const report = await average.queryPracticeAverage(args, async range => {
                    assert.deepEqual({ ...range }, { from, to, club: 'DRIVER' });
                    return [
                        { ...driver, createdAt: from - 1, carry: 290 },
                        ...Array.from({ length: 9 }, (_, n) => ({ ...driver, createdAt: from + n })),
                        { ...driver, createdAt: to, carry: 220, total: null },
                        { ...driver, createdAt: to + 1 },
                    ];
                }, to);
                assert.deepEqual(structuredClone(report.clubs), [{
                    clubId: 'DRIVER',
                    carry: { kind: 'average', count: 10, meters: 202 },
                    total: { kind: 'average', count: 9, meters: 215 },
                }]);
            }
        }
    }
});
