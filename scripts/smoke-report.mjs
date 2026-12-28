import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { createLinkClient } from '../packages/mobile-client/src/index.ts';
import { createCertificates, listen, root } from './local-tls.mjs';
import { launch, scratch, waitFor, stop, cleanup } from './processes.mjs';

const report = { report_id: '123', url_key: 'abcdefgh1234', report_cnt: 8,
    url: 'https://my.uneekor.com/power-u-report?id=123&key=abcdefgh1234' };
const shot = { id: 1, clubId: 'DRIVER', isPutt: false, ballFlightType: 'PULL_HOOK',
    ballSpeed: 70, clubSpeed: 50, clubFaceAngle: 0, sideSpin: -50, backSpin: 2000, sideAngle: -2,
    launchAngle: 12, dynamicLoft: 15, attackAngle: 4, impactPositionX: 7.7, impactPositionY: 5.3,
    clubPath: -1, clubLieAngle: 6, carry: 170, total: 185, sideCarry: -3, descentAngle: 40, apex: 26, flightTime: 7 };
const input = (shots = [shot]) => ({ request_key: randomUUID(), name: 'Test',
    sessions: [{ id: 5, date: '2026-12-23', ball: 'MEDIUM', shots }] });
let mock, server, mode, release, port, client, other;
const calls = [];
const files = [];
let session = 0, next = 0;
async function start() {
    const key = join(scratch, 'account-key'), relay = join(scratch, 'relay-key');
    await writeFile(key, 'account');
    await writeFile(relay, 'relay');
    server = launch('link-server', [], { LINK_MODE: 'shared-pc', LINK_PORT: '0',
        LINK_ACCOUNT_URL: 'https://127.0.0.1:' + port + '/accounts/info', LINK_API_KEY_FILE: key,
        LINK_ACCOUNT_CA: root, LINK_REPORT_KEY_FILE: relay, LINK_SERVER_DB: join(scratch, 'test.sqlite') });
    const origin = await waitFor(() => {
        if (server.child.exitCode !== null) throw Error(server.output.text);
        return server.output.text.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    }, 'server');
    [client, other] = ['A','B'].map(id => createLinkClient(origin, () => ({ client_id: id, access_token: 'token-' + id })));
}

async function until(id, state) {
    return waitFor(async () => {
        const v = await client.reportJob(id);
        return v.state === state && v;
    }, state);
}

try {
    await createCertificates();
    mock = createServer({ cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) }, async (req,res) => {
        const id = req.headers['client-id'];
        assert.equal(req.headers['access-token'], 'token-' + id);
        const player = req.url === `/v2/oldmyuneekor/report/${report.report_id}/user-info`;
        assert.equal(req.method, player ? 'PUT' : 'POST');
        if (req.url === '/accounts/info') {
            assert.equal(req.headers['api-key'], 'account');
            return res.end(JSON.stringify({ result: 'ok', data: { account_uid: id, client_id: id } }));
        }
        assert.equal(req.headers['api-key'], 'relay');
        assert.equal(req.headers.authorization, undefined);
        if (player) {
            const form = await new Response(req, { headers: req.headers }).formData();
            calls.push(Object.fromEntries(form));
            if (mode === 'player-expired') return res.writeHead(401).end();
            if (mode === 'player-lost') return res.destroy();
            return res.end(JSON.stringify({ report_id: mode === 'wrong-player-report' ? '987' : report.report_id }));
        }
        if (req.url.endsWith('/images/mini')) {
            const form = await new Response(req, { headers: req.headers }).formData();
            const field = [...form.keys()][0];
            files.push([req.url, field, Buffer.from(await form.get(field).arrayBuffer())]);
            return res.end(JSON.stringify({ uploaded: [field], failed: [] }));
        }
        assert.match(req.url, /^\/v2\/oldmyuneekor\/report(\/session(\/shots)?)?$/);
        let text = '';
        for await (const chunk of req) text += chunk;
        const body = JSON.parse(text);
        calls.push(body);
        if (mode === 'hold') await new Promise(resolve => { release = resolve; });
        if (mode === 'lost') return res.destroy();
        if (mode === 'expired') return res.writeHead(401).end();
        if (mode === 'missing') return res.writeHead(404).end(JSON.stringify({key:'error-oldmyuneekor-member-not-found'}));
        if (mode === 'no-profile' || mode === 'no-session') {
            const key = mode === 'no-profile' ? 'error-oldmyuneekor-member-not-found' : 'error-oldmyuneekor-session-not-found';
            return res.writeHead(404).end(JSON.stringify({data:{errors:{key}}}));
        }
        const value = req.url.endsWith('/shots') ? { shot_ids: body.shots.map(() => mode === 'duplicate' ? '1' : String(++next)) }
            : req.url.endsWith('/session') ? { session_id: String(++session) } : report;
        res.writeHead(201).end(JSON.stringify(value));
    });
    port = await listen(mock);
    await start();
    // Submit the published example unchanged, then exercise the optional Power-U
    // fields without deriving any value from a mobile club or sensor catalog.
    const guide = await readFile(new URL('../docs/integration/mobile.md', import.meta.url), 'utf8');
    const sample = JSON.parse(guide.split('### Power-U 생성 요청 예시')[1].split('```json')[1].split('```')[0]);
    const original = sample.sessions[0];
    const { shots, ...sessionFields } = original;
    const submitted = await client.createReportJob(sample);
    assert.deepEqual((await until(submitted.job_id,'done')).result, report);
    assert.deepEqual(calls.splice(0), [
        { name: sample.name, swingoptix: 'X' },
        { user_name: '김하늘', user_hand: 'L', user_gender: 'F' },
        { ...sessionFields, report_id: report.report_id },
        { session_id: String(session), shots },
    ]);
    assert.equal((await client.createReportJob(sample)).job_id, submitted.job_id);
    await assert.rejects(client.createReportJob({ ...sample, user_hand: 'R' }), { status: 409 });
    for (const [field, bad] of [['user_hand', 'LEFT'], ['user_gender', null], ['user_gender', 'X'],
        ['user_name', '   '], ['user_name', 'A\nB'], ['user_name', '가'.repeat(256)]]) {
        await assert.rejects(client.createReportJob({ ...sample, [field]: bad }), { status: 422, field });
    }
    assert.equal(calls.length, 0);
    await stop(server.child);
    await start();
    mode = 'player-expired';
    const withPlayer = { ...input(), user_gender: 'N' };
    const pending = await client.createReportJob(withPlayer);
    assert.equal((await until(pending.job_id, 'auth_required')).phase, 'report');
    assert.deepEqual(calls.splice(0), [{ name: 'Test' }, { user_gender: 'N' }]);
    await stop(server.child);
    await start();
    mode = '';
    await client.resumeReportJob(pending.job_id);
    await until(pending.job_id, 'done');
    assert.equal(calls.length, 3);
    assert.deepEqual(calls.shift(), { user_gender: 'N' });
    assert.equal(calls.shift().report_id, report.report_id);
    assert.equal(calls.shift().session_id, String(session));
    for (mode of ['wrong-player-report', 'player-lost']) {
        const data = { ...input(), user_name: '  Pat  ', user_hand: 'R', user_gender: 'M' };
        const { job_id } = await client.createReportJob(data);
        assert.equal((await until(job_id, 'unknown')).phase, 'report');
        assert.equal((await client.resumeReportJob(job_id)).state, 'unknown');
        assert.equal((await client.createReportJob(data)).state, 'unknown');
        assert.deepEqual(calls.splice(0), [{ name: 'Test' }, { user_name: 'Pat', user_hand: 'R', user_gender: 'M' }]);
    }
    mode = '';
    await stop(server.child);
    await start();
    const jpeg = Buffer.from('ffd8ff01ffd9','hex');
    const file = { endpoint: 'images/mini', field: 'sideview34', sha256: createHash('sha256').update(jpeg).digest('hex') };
    const sid = '9007199254740993';
    const full = { ...shots[0], show: 0, client_shot_id: '9223372036854775807', client_session_id: sid,
        optix_x: '0.21', optix_y: '-3', lie_angle: '3.0', type: 'Fade', sensor_name: 'EYEMINI' };
    const group = { ...sessionFields, client_session_id: sid, ball_type: '8', ball_name: 'Test', show: 0 };
    const input2 = { request_key: randomUUID(), uid: 'test-device', webcam: 'A', swingoptix: 'O',
        sessions: [{ ...group, shots: [{ ...full, media: { files: [file] } }] }] };
    for (const invalid of [
        { ...full, impact_x: null }, { ...full, clubId: 'IRON7' }, { ...full, session_id: '1' },
        { ...full, client_session_id: '3' }, { ...full, optix_x: 1 },
        { ...full, media: { files: [{ ...file, field: 'topview00' }] } },
    ]) {
        await assert.rejects(client.createReportJob({ ...input2, sessions: [{ ...group, shots: [invalid] }] }), { status: 422 });
    }
    assert.equal(calls.length,0);
    const mediaJob = await client.createReportJob(input2);
    await until(mediaJob.job_id, 'files');
    assert.deepEqual(calls.splice(0), [
        { uid: input2.uid, webcam: 'A', swingoptix: 'O' },
        { ...group, report_id: report.report_id },
        { session_id: String(session), shots: [full] },
    ]);
    const finished = await client.uploadReportFile(mediaJob.job_id, 0, Uint8Array.from(jpeg).buffer);
    assert.equal(finished.state, 'done');
    assert.deepEqual(files, [[`/v2/oldmyuneekor/shot/${next}/images/mini`, 'sideview34', jpeg]]);
    assert.deepEqual(await client.createReportJob(input2), finished);
    await stop(server.child);
    await start();
    await assert.rejects(client.createReportJob(input([{...shot, impactPositionX:null}])), {status:422,field:'sessions[0].shots[0].impactPositionX'});
    await assert.rejects(client.createReportJob(input([shot,shot])), {status:422});
    await assert.rejects(client.createReportJob({...input(),report_id:'1'}), {status:422});
    assert.equal(calls.length,0);
    mode = 'hold';
    const data = input([shot,{...shot,id:2,clubId:'IRON7'}, {...shot,id:3}]);
    const [a,b] = await Promise.all([client.createReportJob(data),client.createReportJob(data)]);
    assert.equal(a.job_id,b.job_id);
    const id = a.job_id;
    assert.equal((await client.reportJobByKey(data.request_key)).job_id,id);
    await assert.rejects(other.reportJobByKey(data.request_key),{status:404});
    await waitFor(()=>release,'held');
    await assert.rejects(other.reportJob(id),{status:404});
    await assert.rejects(other.resumeReportJob(id),{status:404});
    await assert.rejects(client.createReportJob({...data,name:'different'}),{status:409});
    assert.equal((await client.stopReportJob(id)).state,'stopping');
    mode = ''; release();
    assert.equal((await until(id,'paused')).result,undefined);
    await client.resumeReportJob(id);
    const done = await until(id,'done');
    assert.deepEqual(done.result,report);
    assert.equal(done.sent,3);
    assert.equal(calls.length,5);
    assert.deepEqual(calls[0],{name:'Test'});
    assert.equal(calls[1].club,'0');
    assert.equal(calls[3].club,'24');
    assert.equal(calls[1].client_session_id,'500');
    assert.equal(calls[3].client_session_id,'524');
    assert.equal(calls[4].shots[0].client_session_id,'524');
    assert.equal(calls[3].club_type,'3');
    assert.deepEqual(calls[2].shots.map(s=>s.client_shot_id),['1','3']);
    assert.deepEqual(calls[2].shots[0],{client_session_id:calls[1].client_session_id,client_shot_id:'1',show:1,type:'pullhook',shot_type:'normal',
        ball_speed: shot.ballSpeed,
        club_speed: shot.clubSpeed,
        club_face_angle: shot.clubFaceAngle,
        side_spin: shot.sideSpin,
        back_spin: shot.backSpin,
        side_angle: shot.sideAngle,
        launch_angle: shot.launchAngle,
        dynamic_loft: shot.dynamicLoft,
        attack_angle: shot.attackAngle,
        impact_x: shot.impactPositionX,
        impact_y: shot.impactPositionY,
        club_path: shot.clubPath,
        club_lie: shot.clubLieAngle,
        carry_distance: shot.carry,
        total_distance: shot.total,
        side_distance: shot.sideCarry,
        decent_angle: shot.descentAngle,
        apex: shot.apex,
        flight_time: shot.flightTime,
    });
    await stop(server.child);
    await start();
    assert.deepEqual(await client.createReportJob(data),done);
    const boundary = input();
    boundary.sessions.push({...boundary.sessions[0],id:Number.MAX_SAFE_INTEGER,shots:[{...shot,id:2,clubId:'PUTTER',isPutt:true}]});
    await until((await client.createReportJob(boundary)).job_id,'done');
    assert.equal(calls.at(-4).client_session_id,'500');
    assert.equal(calls.at(-2).client_session_id,'900719925474099140');
    assert.equal(calls.at(-1).shots[0].client_session_id,calls.at(-2).client_session_id);
    mode='expired';
    const big = input(Array.from({length:101},(_,i)=>({...shot,id:i+1,isPutt:true,clubId:'PUTTER'})));
    const job = await client.createReportJob(big);
    await until(job.job_id,'auth_required');
    mode='';
    await client.resumeReportJob(job.job_id);
    await until(job.job_id,'done');
    assert.equal(calls.at(-2).shots.length,100);
    assert.equal(calls.at(-1).shots.length,1);
    assert.equal(calls.at(-1).shots[0].shot_type,'putting');
    for (mode of ['missing','no-profile','no-session']) {
        await until((await client.createReportJob(input())).job_id,mode === 'no-session' ? 'failed' : 'profile_missing');
    }
    // Isolate the crash/replay cases from the 12 submissions per 10 seconds above.
    await stop(server.child);
    await start();
    for (mode of ['lost','duplicate','hold']) {
        release=undefined;
        const body=input([shot,{...shot,id:2}]);
        const submitted=await client.createReportJob(body);
        if(mode==='hold'){
            await waitFor(()=>release,'in flight');
            await stop(server.child);
            release();
            await start();
        }
        await until(submitted.job_id,'unknown');
        const count=calls.length;
        assert.equal((await client.resumeReportJob(submitted.job_id)).state,'unknown');
        assert.equal((await client.createReportJob(body)).state,'unknown');
        assert.equal(calls.length,count);
    }
    console.log('Report relay mock passed');
} finally {
    mock?.closeAllConnections();
    mock?.close();
    await cleanup();
}
