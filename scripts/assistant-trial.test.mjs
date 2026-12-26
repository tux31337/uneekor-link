import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { localAssistant } from './assistant-local.mjs';
import { mockReports } from './assistant-report.mjs';
import { cleanup, stop, waitFor } from './processes.mjs';

test('027 trial keeps its owner and one-report limit across relay activation and restart', async t => {
    const options = { chat: true, trialOwner: 'local-A' };
    let env = await localAssistant(options);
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
    const a = login('local-A'), b = login('local-B');
    assert.equal((await a.syncChats(0, [])).cursor, 0);
    const inbox = await a.reportRequests();
    assert.equal(inbox.receiving, false);
    assert.equal(inbox.trial_creation, 'disabled');
    await assert.rejects(b.syncChats(0, []), { status: 404 });
    await assert.rejects(b.reportRequests(), { status: 404 });
    await assert.rejects(a.createReportJob({}), { status: 404 });

    const mock = mockReports();
    const enable = async () => {
        await close();
        env = await localAssistant({ ...options, relay: mock.relay });
        return login('local-A');
    };
    const enabled = await enable();
    const active = await enabled.reportRequests();
    assert.equal(active.device_id, inbox.device_id);
    assert.equal(active.trial_creation, 'available');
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
    assert.equal(mock.calls.filter(call => !call.path).length, 1);
});
