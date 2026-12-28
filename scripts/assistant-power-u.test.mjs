// Exercise the published Power-U request independently of the mobile app and its rate window.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { localAssistant } from './assistant-local.mjs';
import { mockReports, result } from './assistant-report.mjs';
import { cleanup, waitFor } from './processes.mjs';

test('Power-U session and shot fields keep the requested club, date and receiving device', async t => {
    const reports = mockReports();
    const env = await localAssistant({ chat: true, ownerOf: () => 'synthetic', relay: reports.relay });
    t.after(async () => {
        env.mock.closeAllConnections();
        env.mock.close();
        await cleanup();
    });
    const [sender, receiver] = ['local-A', 'local-B'].map(client_id =>
        createLinkClient(env.origin, () => ({ client_id, access_token: 'synthetic-' + client_id })));
    const target_id = (await receiver.receiveReports(true)).device_id;
    const chat_id = randomUUID(), turn_id = randomUUID(), request_id = randomUUID();
    await sender.syncChats(0, [{ kind: 'add', id: randomUUID(), chat_id, turn_id,
        at: Date.now(), text: '7번 아이언 연습' }]);
    await sender.requestReport({ request_id, target_id, chat_id, turn_id, date: '2026-12-27', club: 'IRON7' });
    const guide = await readFile(new URL('../docs/integration/mobile.md', import.meta.url), 'utf8');
    const data = JSON.parse(guide.split('### Power-U 생성 요청 예시')[1].split('```json')[1].split('```')[0]);
    data.report_request_id = request_id;
    const session = data.sessions[0];
    session.ended_date = '2026-12-27';
    await assert.rejects(sender.createReportJob(data), { status: 404 });
    for (const change of [{ club: '0' }, { club_type: '5' }, { club_name: 'DRIVER' },
        { ended_date: '2026-12-26' }, { shots: [{ ...session.shots[0], shot_type: 'putting' }] }]) {
        await assert.rejects(receiver.createReportJob({ ...data, sessions: [{ ...session, ...change }] }), { status: 409 });
    }
    assert.equal(reports.calls.length, 0);
    const { job_id } = await receiver.createReportJob(data);
    await waitFor(async () => (await sender.reportJob(job_id)).state === 'done', 'Power-U request');
    const { ended_date, shots, ...fields } = session;
    assert.deepEqual(reports.calls[0].body, { name: data.name, swingoptix: 'X' });
    assert.deepEqual(reports.calls[1], { path: `/${result.report_id}/user-info`,
        body: { user_hand: 'L', user_gender: 'F', user_name: '김하늘' } });
    assert.deepEqual(reports.calls[2].body, { ...fields, report_id: result.report_id });
    assert.deepEqual(reports.calls[3].body, { session_id: '1', shots });
    assert.equal(reports.calls.length, 4);
    assert.equal((await sender.reportRequests()).requests[0].state, 'done');
    const outcome = (await sender.syncChats(0, [])).changes.at(-1).outcome;
    assert.equal(outcome.job_id, job_id);
    assert.equal(outcome.name, data.name);
    assert.ok(!JSON.stringify(outcome).includes(data.user_name));
});
