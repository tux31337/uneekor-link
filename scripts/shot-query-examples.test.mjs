import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { createShotReader, isShotInterpretation } from '../packages/mobile-client/src/shot-query.ts';
import { databases } from './assistant-app.mjs';
import { account, localAssistant } from './assistant-local.mjs';
import { cleanup } from './processes.mjs';

test('offline examples reproduce the authenticated HTTP replies and account-local SQLite results', async t => {
    t.after(cleanup);
    const html = await readFile(new URL('../docs/integration/shot-query-examples.html', import.meta.url), 'utf8');
    const { fixture, cases } = JSON.parse(html.match(/<script id="samples" type="application\/json">([\s\S]*?)<\/script>/)[1]);
    const previous = process.env.TZ;
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
    process.env.TZ = fixture.time_zone;
    const { origin, mock } = await localAssistant();
    t.after(() => { mock.closeAllConnections(); mock.close(); });
    const sdk = createLinkClient(origin, () => account);
    const { local, scope } = databases();
    await local.setLocalDbAccount('synthetic-examples');
    t.after(() => local.setLocalDbAccount(null));
    const db = await local.getDb();
    assert.deepEqual(fixture.columns, ['created_at', 'club_id', 'carry', 'total', 'ball_speed',
        'back_spin', 'club_path', 'ball_flight_type', 'smash_factor']);
    const sessions = new Map();
    for (const [i, [at, ...values]] of fixture.rows.entries()) {
        const day = at.slice(0, 10);
        if (!sessions.has(day)) {
            sessions.set(day, sessions.size + 1);
            await db.runAsync("INSERT INTO live_range_sessions(id, started_at, mode) VALUES(?, ?, 'range')",
                sessions.get(day), Date.parse(at));
        }
        await db.runAsync(`INSERT INTO live_range_shots(id, session_id, ${fixture.columns.join(',')})
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, i + 1, sessions.get(day), Date.parse(at), ...values);
    }
    let reads = 0;
    const ctx = {
        getAccountScope: scope.getAccountScope, getAuthGeneration: () => 1,
        getDb: async () => { reads++; return db; },
        now: () => Date.parse(fixture.now), units: () => fixture.units,
    };
    for (const item of cases) {
        const { id, headers, body: { message, time_zone } } = item;
        const signal = new AbortController().signal;
        const read = createShotReader(ctx, signal);
        assert.equal(time_zone, fixture.time_zone);
        const version = headers['Link-Shot-Query'];
        const response = version ? await sdk.interpretWithShots(message, time_zone, signal, Number(version))
            : await sdk.interpret(message, time_zone);
        assert.deepEqual(response, item.response, id + ' ' + message);
        const before = reads;
        let result;
        if (response.intent === 'query_shots' || ['shot_period', 'distance_metric'].includes(response.missing?.[0])) {
            assert.ok(isShotInterpretation(response, Number(version)), id);
            if (response.status === 'ready') result = await read(response.args);
            else if (response.args) await assert.rejects(read(response.args), /Invalid shot query/);
        }
        assert.equal(reads - before, response.intent === 'query_shots' ? 1 : 0, id);
        assert.deepEqual(result, item.localResult, id + ' ' + message);
    }
});
