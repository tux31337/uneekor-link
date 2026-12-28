import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { localAssistant } from './assistant-local.mjs';
import { mockReports } from './assistant-report.mjs';
import { cleanup, scratch, stop, waitFor } from './processes.mjs';

test('DEV requires explicit approval, preserves owner isolation and allows successive reports', async t => {
    const options = { chat: true, trialOwner: 'local-A' };
    const dev = { chat: true, devAccounts: ['local-A', 'local-B'] };
    const mock = mockReports();
    const enabledDev = { ...dev, relay: mock.relay, live: true };
    let env = await localAssistant(enabledDev);
    const close = async () => {
        await stop(env.server.child);
        env.mock.closeAllConnections();
        env.mock.close();
    };
    t.after(async () => {
        await close();
        await cleanup();
    });
    const login = id => createLinkClient(env.origin, () => ({ client_id: id, access_token: 'synthetic-' + id }));
    const fresh = login('local-A');
    assert.equal((await fresh.reportRequests()).trial_creation, 'disabled');
    await assert.rejects(fresh.createReportJob({}), { status: 404 });
    await assert.rejects(fresh.resumeReportJob(randomUUID()), { status: 404 });
    await close();

    // Exercise the old single-use workflow with synthetic shots, then open the same DB in DEV.
    await assert.rejects(localAssistant({ ...dev, relay: mock.relay }), /DEV relay requires both/);
    await assert.rejects(localAssistant({ ...dev, live: true }), /DEV relay requires both/);
    await assert.rejects(localAssistant({ ...enabledDev, ...options }), /exclude single-owner trials/);
    await assert.rejects(localAssistant({ ...dev, devAccounts: [] }), /invalid DEV chat accounts/);
    env = await localAssistant(options);
    let a = login('local-A'), b = login('local-B');
    assert.equal((await a.syncChats(0, [])).cursor, 0);
    const inbox = await a.reportRequests();
    assert.equal(inbox.receiving, false);
    assert.equal(inbox.trial_creation, 'disabled');
    await assert.rejects(b.syncChats(0, []), { status: 404 });
    await assert.rejects(b.reportRequests(), { status: 404 });
    await assert.rejects(a.createReportJob({}), { status: 404 });

    const enable = async () => {
        await close();
        env = await localAssistant({ ...options, relay: mock.relay });
        return login('local-A');
    };
    const enabled = await enable();
    const active = await enabled.reportRequests();
    assert.equal(active.device_id, inbox.device_id);
    assert.equal(active.trial_creation, 'available');
    assert.equal(active.report_media, true);
    const shot = {
        id: 3, clubId: 'IRON7', isPutt: false, ballFlightType: 'PULL_HOOK',
        ballSpeed: 47, clubSpeed: 37, clubFaceAngle: 0, sideSpin: -50, backSpin: 5000, sideAngle: -2,
        launchAngle: 15, dynamicLoft: 15, attackAngle: 4, impactPositionX: 7.7, impactPositionY: 5.3,
        clubPath: -1, clubLieAngle: 6, carry: 135.25, total: 147.75, sideCarry: -6, descentAngle: 40, apex: 26, flightTime: 6,
    };
    const input = { request_key: randomUUID(), name: 'Trial', sessions: [{ id: 2, date: '2026-12-20', ball: 'MEDIUM', shots: [shot] }] };
    await assert.rejects(login('local-B').createReportJob(input), { status: 404 });
    const { job_id } = await enabled.createReportJob(input);
    await waitFor(async () => (await enabled.reportJob(job_id)).state === 'done', 'report');
    const restarted = await enable();
    assert.equal((await restarted.reportRequests()).trial_creation, 'used');
    assert.equal((await restarted.createReportJob(input)).job_id, job_id);
    await assert.rejects(restarted.createReportJob({ ...input, request_key: randomUUID() }), { status: 409 });
    await close();
    env = await localAssistant(dev);
    a = login('local-A');
    b = login('local-B');
    assert.equal((await a.reportRequests()).trial_creation, 'disabled');
    assert.equal((await b.reportRequests()).trial_creation, 'disabled');
    assert.equal((await a.reportJob(job_id)).state, 'done');
    assert.equal((await a.reportJobByKey(input.request_key)).job_id, job_id);
    await assert.rejects(b.reportJob(job_id), { status: 404 });
    await assert.rejects(b.reportJobByKey(input.request_key), { status: 404 });
    await assert.rejects(a.createReportJob(input), { status: 404 });
    await assert.rejects(a.resumeReportJob(job_id), { status: 404 });
    await close();

    const db = new DatabaseSync(join(scratch, 'test.sqlite'));
    const digest = createHash('sha256').update(await readFile(join(scratch, 'dev-accounts'))).digest();
    db.prepare('INSERT INTO dev_report_relay VALUES(1, ?)').run(digest);
    db.close();
    env = await localAssistant(enabledDev);
    a = login('local-A');
    b = login('local-B');
    assert.equal((await a.reportRequests()).trial_creation, 'available');
    assert.equal((await b.reportRequests()).trial_creation, 'available');
    assert.equal((await a.createReportJob(input)).job_id, job_id);
    const second = { ...input, request_key: randomUUID() };
    const next = await a.createReportJob(second);
    assert.notEqual(next.job_id, job_id);
    await waitFor(async () => (await a.reportJob(next.job_id)).state === 'done', 'second report');
    assert.equal((await a.createReportJob(second)).job_id, next.job_id);
    await assert.rejects(b.reportJob(next.job_id), { status: 404 });
    await assert.rejects(b.resumeReportJob(next.job_id), { status: 404 });
    await close();

    env = await localAssistant(enabledDev);
    a = login('local-A');
    assert.equal((await a.reportRequests()).trial_creation, 'available');
    const third = await a.createReportJob({ ...input, request_key: randomUUID() });
    await waitFor(async () => (await a.reportJob(third.job_id)).state === 'done', 'third report');
    await close();
    env = await localAssistant({ ...enabledDev, ownerOf: id => id === 'local-B' ? 'other' : id });
    await assert.rejects(login('local-B').createReportJob(input), { status: 404 });
    await close();
    env = await localAssistant({ ...enabledDev, devAccounts: ['local-B'] });
    a = login('local-A');
    b = login('local-B');
    await assert.rejects(a.syncChats(0, []), { status: 404 });
    await assert.rejects(a.reportJob(job_id), { status: 404 });
    assert.equal((await b.syncChats(0, [])).cursor, 0);
    assert.equal((await b.reportRequests()).trial_creation, 'disabled');
    await assert.rejects(b.createReportJob(input), { status: 404 });
    assert.equal(mock.calls.filter(call => !call.path).length, 3);
});
