// Disposable API 31 AVD and offline debug build. No shared test devices or production endpoints.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { databases } from './assistant-app.mjs';
import { localAssistant } from './assistant-local.mjs';
import { mockReports, reportQuestion, result, seedReport } from './assistant-report.mjs';
import { image, video } from './assistant-media-fixtures.mjs';
import { androidAccount } from './game-install/android-account.mjs';
import { buildAndroid, nativeEnv } from './game-install/android-build.mjs';
import { boot, camera, capture, command, installApp, metro, shell, shutdown } from './game-install/android-device.mjs';
import { screen, tap, wait } from './game-install/android-screen.mjs';
import { listen } from './local-tls.mjs';
import { cleanup, scratch, waitFor } from './processes.mjs';

const syncMode = process.argv.includes('--sync');
const uid = syncMode ? 'synthetic027' : 'synthetic024';
if (syncMode) nativeEnv.LINK_CHAT_ANDROID = '1';
const source = syncMode && await import('./game-install/android-device.mjs?source');
const sourceServices = {};
const chatMode = process.argv.includes('--chat');
const resultMode = process.argv.includes('--result');
const mediaMode = process.argv.includes('--media');
const reportMode = syncMode || resultMode || mediaMode || process.argv.includes('--report');
const reports = mockReports();
let summaries = 0,
    details = 0,
    results = 0;
const accounts = new Map(),
    login = androidAccount(accounts, uid);
const services = {},
    servers = [];
const screens = resolve(syncMode ? 'target/027-android' : 'target/024-android', chatMode ? 'chat' : mediaMode ? 'media' : '.');
const photo = join(scratch, 'camera.jpg');
const shotFile = 'uneekor_' + uid + '.db';
const picture = (name) => capture(join(screens, name + '.png'));
let interpretations = 0,
    commands = 0,
    jobs = 0;
async function seed() {
    const { local, scope } = databases((name) => join(scratch, name));
    scope.setAccountScopeRaw(uid);
    const db = await local.getDb();
    const now = chatMode ? Date.UTC(2024, 11, 20, 10) : Date.now() - 60000;
    const session = (id, at) =>
        db.runAsync('INSERT INTO live_range_sessions(id,started_at,ended_at) VALUES (?,?,?)', id, at - 30000, at);
    session(1, now - 86400000);
    session(2, now);
    for (let i = 0; i < 10; ++i) {
        await db.runAsync(
            'INSERT INTO live_range_shots(session_id,created_at,club_id,carry,total) VALUES (?,?,?,?,?)',
            i === 9 ? 2 : 1,
            i === 9 ? now : now - 86400000 - i,
            'DRIVER',
            i === 9 ? 220 : 200,
            i === 9 ? null : 215,
        );
    }
    if (reportMode) await seedReport(db);
    if (mediaMode) {
        const { id } = await db.getFirstAsync('SELECT min(id) id FROM live_range_shots WHERE session_id=3');
        const dir = 'uneekor/acct-' + uid + '/live-range/3/' + id + '/';
        await db.runAsync('UPDATE live_range_shots SET device_model_id=4520 WHERE id=?', id);
        await local.setShotImages(id,[dir+'impact_00.jpg'],[dir+'club_00.jpg',dir+'club_02.jpg'],false);
        await shell('run-as', 'com.uneekor.app', 'mkdir', '-p', 'files/' + dir);
        for (const [name, payload] of [['impact_00.jpg',image(1)],['club_00.jpg',image(2)],['club_02.jpg',image(3)],['right.mp4',video(1)]]) {
            await writeFile(join(scratch, name),payload);
            await command('push',join(scratch,name),'/data/local/tmp/'+name);
            await shell('run-as','com.uneekor.app','cp','/data/local/tmp/'+name,'files/'+dir+name);
        }
    }
    await local.closeLocalDb();
    await command('push', join(scratch, shotFile), '/data/local/tmp/' + shotFile);
    await shell('run-as', 'com.uneekor.app', 'mkdir', '-p', 'files/SQLite');
    await shell('run-as', 'com.uneekor.app', 'cp', '/data/local/tmp/' + shotFile, 'files/SQLite/' + shotFile);
}
function reportData(req, res) {
    if (req.method !== 'GET') return false;
    const path = req.url.split('?')[0];
    const reply = (value) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    const ready = reports.shots.length === (syncMode ? 12 : 320);
    const summary = ready && {
        id: Number(result.report_id),
        url_key: result.url_key,
        member_id: 1,
        created: new Date().toISOString(),
        name: reports.calls[0].body.name,
        is_deleted: '0',
        user_name: 'Test',
        user_hand: 'R',
        view_cnt: 0,
        comment_count: 0,
    };
    if (path === '/oldmyuneekor/new/report') {
        return reply({ data: ready ? [summary] : [], total: ready ? 1 : 0, current_page: 1, last_page: 1 });
    }
    if (path.startsWith('/chat/members/')) return reply([]);
    if (path.startsWith('/chat/history/')) return reply({ data: [], total: 0, current_page: 1, last_page: 1 });
    if (!ready) return false;
    const sessions = [
        {
            ...reports.calls[1].body,
            id: 1,
            session_id: '1',
            report_id: result.report_id,
            created: summary.created,
            shots: reports.shots.map((shot) => ({ ...shot, session_id: '1' })),
            report: summary,
        },
    ];
    if (path === '/oldmyuneekor/report/summary/' + result.report_id) {
        summaries++;
        return reply({ ...summary, sessions });
    }
    if (path === '/oldmyuneekor/report/' + result.report_id + '/' + result.url_key) {
        details++;
        return reply(sessions);
    }
    return false;
}
const uploaded = [];
async function relay(req,res) {
    if (!mediaMode || !req.url.startsWith('/v2/oldmyuneekor/shot/')) return reports.relay(req,res);
    const form = await new Response(req, {headers:req.headers}).formData();
    const [[name,file]] = [...form];
    const failed = name === 'topview00' && !uploaded.includes(name);
    const expected = {ballimpact:image(1),topview00:image(2),topview02:image(3),right:video(1)};
    assert.equal(req.url, '/v2/oldmyuneekor/shot/1/' + (name === 'right' ? 'videos' : 'images'));
    assert.deepEqual(Buffer.from(await file.arrayBuffer()),expected[name]);
    uploaded.push(name);
    res.end(JSON.stringify(failed ? {uploaded:[],failed:[{name,error:'trial'}]} : {uploaded:[name],failed:[]}));
}
async function endpoints() {
    const { origin, mock } = await localAssistant({ androidAccounts: accounts, relay: reportMode ? relay : undefined,
        chat: syncMode, ownerOf: syncMode ? () => uid : undefined });
    servers.push(mock);
    const tls = { cert: await readFile(join(scratch, 'test.pem')), key: await readFile(join(scratch, 'test.key')) };
    const accountService = session => createServer(tls, (req, res) => {
        if (req.headers['api-key'] !== 'local-android-trial') return res.writeHead(403).end();
        if (reportData(req, res)) return;
        session.handle(req, res).catch(() => res.writeHead(400).end());
    });
    const cloud = accountService(login);
    const otherLogin = androidAccount(accounts,uid);
    const other = accountService(otherLogin);
    const proxy = createServer(tls, (req, res) => {
        if (!req.url.startsWith('/v1/')) return res.writeHead(404).end();
        if (req.url === '/v1/assistant') interpretations++;
        if (req.method === 'POST' && req.url === '/v1/commands') commands++;
        if (req.method === 'POST' && req.url === '/v1/report-jobs') jobs++;
        if (req.method === 'GET' && req.url.startsWith('/v1/report-jobs/')) results++;
        const backend = request(origin + req.url, { method: req.method, headers: req.headers }, (response) => {
            res.writeHead(response.statusCode, response.headers);
            response.pipe(res);
        });
        backend.on('error', () => res.writeHead(502).end());
        req.pipe(backend);
    });
    servers.push(proxy, cloud);
    if (syncMode) servers.push(other);
    return { origin: 'https://localhost:' + (await listen(proxy)), port: await listen(cloud), otherLogin,
        otherPort: syncMode ? await listen(other) : undefined };
}
async function signIn({tap, shell, wait, login}) {
    await tap(/^android.widget.EditText$/, 150000);
    await delay(1200);
    await shell('input', 'text', login.email);
    await delay(800);
    await shell('input', 'keyevent', 'KEYCODE_ENTER');
    await delay(1300);
    await shell('input', 'text', login.password).catch(() => {
        throw Error('Cannot enter mock login');
    });
    await delay(700);
    await shell('input', 'keyevent', 'KEYCODE_ENTER');
    await wait(/^Agent\b/, 50000);
}
async function ask(text) {
    // Use the existing draft route to enter Korean text without installing a keyboard.
    await shell(
        'am',
        'start',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        "'uneekor://agent-chat?draft=" + encodeURIComponent(text) + "'",
        'com.uneekor.app',
    );
    await tap(/^Send$/, 30000);
}
async function nextQuestion(text) {
    await tap(/^Go Back$/);
    await delay(800);
    await ask(text);
}
async function checkAverage() {
    const total = /(?:235 yd|215 m).*9 shots/;
    await tap(/^Stats\b/);
    await tap(/^Average distance by club$/);
    await tap(/^Choose filters$/);
    await tap(/^android.widget.EditText$/);
    await shell('input', 'text', '30');
    await shell('input', 'keyevent', 'KEYCODE_BACK');
    await tap(/^View averages$/);
    await wait(/221 yd|202 m/);
    await wait(total);
    await picture('stats');
    assert.equal(interpretations, 0);
    await tap(/^Agent\b/);
    await ask('최근 30일 드라이버 평균 알려줘');
    await wait(/221 yd|202 m/);
    await wait(total);
    assert.equal(interpretations, 1);
    await picture('average');
    console.log('PASS Android Stats manual filters and Korean average, 10 carry, 9 total');
    await nextQuestion('드라이버 평균 캐리 알려줘');
    await wait(/How many days/);
    await picture('period');
    await tap(/^Last 7 days$/);
    await wait(/221 yd|202 m/);
    assert.ok(!(await screen()).some((n) => total.test(n.label)));
    await nextQuestion('7일 말고 14일 드라이버 평균 캐리 알려줘');
    await wait(/last 14 days/i);
    await picture('correction');
    await tap(/^Cancel$/);
    assert.ok(!(await screen()).some((n) => /221 yd|202 m|View averages/.test(n.label)));
    await nextQuestion('7번 아이언 말고 드라이버로 30일 평균 알려줘');
    await tap(/^View averages$/);
    await wait(/221 yd|202 m/);
    await nextQuestion('최근 7일 드라이버 평균 캐리 알려주고 게임데이 켜줘');
    await wait(/Try asking in Korean/);
    await nextQuestion('최근 7일 7번 아이언 평균 알려줘');
    await wait(/0 valid shots/);
    await tap(/^View last 30 days$/);
    await wait(/Last 30 days/);
    await wait(/0 valid shots/);
    assert.ok(!(await screen()).some((n) => /View last 30 days/.test(n.label)));
    await picture('extended');
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 6, commands: 0, jobs: 0 });
    console.log('PASS Android period, correction, cancellation, refusal and empty club without PC control or creation');
    await nextQuestion('최근 7일 드라이버 총거리 평균');
    await wait(total);
    assert.ok(!(await screen()).some((n) => /View last 30 days|221 yd|202 m/.test(n.label)));
    await picture('nine-shots');
    assert.equal(interpretations, 7);
    await nextQuestion('리포트 만들어줘');
    await wait(/^Which report would you like/);
    await picture('choice');
    await tap(/^Average distance by club$/);
    await wait(/How many days/);
    await tap(/^Last 7 days$/);
    await wait(/221 yd|202 m/);
    assert.equal(interpretations, 8);
    await nextQuestion('리포트 만들어줘');
    await tap(/^Select sessions for Power-U$/);
    await wait(/0 sessions.*0 shots/);
    assert.equal(interpretations, 9);
    await nextQuestion('파워유리포트 생성해줘');
    await wait(/0 sessions.*0 shots/);
    await picture('selection');
    await tap(/^MEDIUM$/);
    await tap(/^Review shots$/);
    await wait(/0 sessions.*0 shots/);
    await tap(/^Today, .*1 shot$/);
    await wait(/1 session.*1 shot$/);
    await wait(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    await picture('selected');
    await nextQuestion('파워유리포트 생성해줘 취소');
    await wait(/Try asking in Korean/);
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 11, commands: 0, jobs: 0 });
    console.log('PASS Android 30-day extension, report choice, no default sessions and no submission');
    await tap(/^Go Back$/);
    await tap(/^Create a report for a specific day$/);
    await tap(/^[A-Z][a-z]{2} \d{1,2}, \d{4}$/);
    await wait(/^Review shots$/);
    await wait(/1 session.*\d+ shot/);
    await picture('date');
    await nextQuestion('게임데이 켜줘');
    await wait(/Connect a PC first/);
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 12, commands: 0, jobs: 0 });
    console.log('PASS Android date picker skips interpretation and the PC request is interpreted once');
}
async function checkChat() {
    await tap(/^Agent\b/);
    await ask('2024년 12월 20일 드라이버 리포트');
    await wait(/^Which report would you like.*Driver/i);
    await picture('choice');
    await tap(/^Average distance by club$/);
    await wait(/(?:241 yd|220 m).*1 shot\b/);
    assert.ok(!(await screen()).some((n) => /View last 30 days/.test(n.label)));
    await picture('average');
    await nextQuestion('2024-12-20 리포트');
    await tap(/^Select sessions for Power-U$/);
    await wait(/1 session.*1 shot/);
    await picture('sessions');
    await nextQuestion('게임데이 켜줘');
    await wait(/Connect a PC first/);
    await nextQuestion('Is anyone using the simulator?');
    await wait(/Connect a PC first/);
    await nextQuestion('게임데이 켜지 마');
    await wait(/answer that yet/);
    await picture('cancelled');
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 5, commands: 0, jobs: 0 });
    console.log('PASS Android calendar day, report choice, PC and occupancy, cancellation without submission');
}
async function checkReport() {
    reports.mode = 'hold';
    await tap(/^Agent\b/);
    await ask(reportQuestion);
    await tap(/^MEDIUM$/);
    await tap(/^Review shots$/);
    const create = mediaMode ? /^Create with files$/ : /^Create report$/;
    await wait(create);
    if (mediaMode) await wait(/Images 3.*Videos 1/);
    await picture('review');
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 1, commands: 0, jobs: 0 });
    assert.equal(reports.calls.length, 0);
    await tap(create);
    await wait(/100 (of|\/) 320/, 14000);
    await picture('progress');
    await tap(/^Stop$/);
    await wait(/Stopping after/, 5000);
    reports.release();
    await wait(/^Continue$/);
    await wait(/200 (of|\/) 320/);
    await picture('paused');
    await tap(/^Continue$/);
    if (mediaMode) {
        await wait(/^Retry failed files$/);
        await wait(/Files sent 3 \/ 4/);
        await picture('partial');
        await tap(/^Retry failed files$/);
    }
    await wait(/Your report is ready/);
    if (mediaMode) {
        await wait(/Files sent 4 \/ 4/);
        assert.deepEqual(uploaded,['ballimpact','topview00','topview02','right','topview00']);
        console.log('PASS native media review, file read, multipart relay and retry');
    }
    await wait(/320 (of|\/) 320/);
    await picture('done');
    assert.deepEqual({ interpretations, commands, jobs }, { interpretations: 1, commands: 0, jobs: 1 });
    assert.deepEqual(
        reports.calls.filter((c) => c.body.shots).map((c) => c.body.shots.length),
        [100, 100, 100, 20],
    );
    assert.equal(new Set(reports.shots.map((s) => s.client_shot_id)).size, 320);
    console.log('PASS Android review, create once, 100/320, stop, 200/320 paused, resume, done');
}
async function checkResult() {
    const before = results;
    await tap(/^Open report$/);
    await waitFor(() => summaries && details, 'local report details');
    await wait(/320 shots/i, 30000);
    await delay(1500);
    await picture('detail');
    assert.equal(results, before + 1);
    console.log('PASS Android native report summary and session with 320 transferred shots');
    await tap(/^Go Back$/);
    await tap(/^Share link$/);
    await waitFor(async () => /ChooserActivity/.test(await shell('dumpsys', 'window', 'windows')), 'Android share sheet');
    await delay(900);
    await picture('share');
    await shell('input', 'keyevent', 'KEYCODE_BACK');
    await wait(/^Share link$/);
    assert.equal(results, before + 2);
    await tap(/^Go Back$/);
    await tap(/^History$/);
    await tap(/7번 아이언 Power-U/);
    await wait(/^Share link$/);
    await picture('history');
    await tap(/^Open report$/);
    await wait(/320 shots/i, 30000);
    assert.equal(results, before + 3);
    assert.equal(interpretations, 1);
    assert.equal(jobs, 1);
    assert.equal(commands, 0);
    console.log('PASS Android share chooser dismissed, opened history without recreating');
}
async function checkSync(endpoints) {
    const aWait = async (pattern, timeout = 35000) =>
        waitFor(
            async () => {
                const nodes = await screen(source.command);
                const close = nodes.find((n) => n.label === 'Close');
                if (close && nodes.some((n) => n.label === 'Reload')) {
                    await source.shell('input', 'tap', close.x, close.y);
                    return;
                }
                return nodes.find((n) => pattern.test(n.label));
            },
            'source ' + pattern,
            timeout,
        );
    const aTap = async (...args) => {
        const node = await aWait(...args);
        await source.shell('input', 'tap', node.x, node.y);
        await delay(450);
    };
    await tap(/^Agent\b/);
    await wait(/Trial shots 0/);
    await tap(/^History$/);
    await tap(/^Turn on chat sync$/);
    await wait(/^This phone/);
    await tap(/^Go Back$/);
    await source.boot(sourceServices, photo);
    await source.installApp(endpoints.origin, endpoints.otherPort);
    await signIn({ tap: aTap, wait: aWait, shell: source.shell, login: endpoints.otherLogin });
    await aTap(/^Agent\b/);
    await aTap(/^Seed trial practice$/i);
    await aWait(/Trial shots 17/);
    await source.restartApp();
    await aTap(/^Agent\b/, 100000);
    await aWait(/Trial shots 17/);
    console.log('PASS Android A recorded and reopened 17 shots through the app; Android B has 0');
    await aTap(/^History$/);
    await aTap(/^Turn on chat sync$/);
    await aTap(/^Receive report requests on this phone$/);
    await aWait(/^Stop receiving report requests$/);
    await aTap(/^Go Back$/);
    await ask('2024-12-20 7번 아이언 Power-U 만들어줘');
    await tap(/^Ask phone /, 40000);
    await wait(/Waiting for the phone/);
    await aTap(/Review practice on this phone/);
    await aTap(/^MEDIUM$/);
    await aTap(/^Review shots$/);
    await aWait(/12 shots/);
    await aWait(/^Create report$/);
    assert.ok(!(await screen(source.command)).some((n) => n.label.includes('no session from')));
    await source.capture(join(screens, 'review.png'));
    assert.equal(jobs, 0);
    assert.equal(reports.calls.length, 0);
    await aTap(/^Create report$/);
    await aWait(/Your report is ready/);
    assert.equal(reports.shots.length, 12);
    for (const [i, s] of reports.shots.entries()) {
        assert.deepEqual(
            [s.client_shot_id, s.carry_distance, s.total_distance, s.side_distance, s.ball_speed, s.club_speed],
            [String(i + 3), 135.25 + i, 147.75 + i, i - 6, 47 + i, 37 + i],
        );
    }
    assert.equal(reports.calls[1].body.club_name, 'IRON7');
    console.log('PASS no shots before approval; 12 matching 7i shots in order and signed SI values');
    await source.shell('am', 'force-stop', 'com.uneekor.app');
    await tap(/^Go Back$/);
    await wait(/Trial shots 0/);
    await tap(/^History$/);
    await tap(/7번 아이언 Power-U/);
    await wait(/^Open report$/, 32000);
    await picture('history');
    await tap(/^Open report$/);
    await waitFor(() => details && summaries, 'report list and details');
    await wait(/12 shots/i, 30000);
    await picture('detail');
    await tap(/^Go Back$/);
    await tap(/^Share link$/);
    await waitFor(async () => /ChooserActivity/.test(await shell('dumpsys', 'window', 'windows')), 'share chooser');
    await shell('input', 'keyevent', 'KEYCODE_BACK');
    await wait(/^Share link$/);
    assert.deepEqual({ jobs, commands, interpretations }, { jobs: 1, commands: 0, interpretations: 1 });
    console.log('PASS Android B opened same chat, report and share chooser with A stopped; one creation, zero PC commands');
    await tap(/^Delete chat$/);
    await tap(/^Delete$/);
    await wait(/^No chats yet$/);
    await tap(/^Go Back$/);
    await wait(/Trial shots 0/);
    await tap(/^Stats\b/);
    const row = /Power U.*12 shots/i;
    await wait(row, 30000);
    await picture('list');
    await tap(row);
    await wait(/12 shots/i, 30000);
    await source.openApp();
    await aTap(/^Agent\b/, 100000);
    await aWait(/Trial shots 17/);
    await aTap(/^History$/);
    await aWait(/^No chats yet$/);
    await source.capture(join(screens, 'deleted.png'));
    await aTap(/^Go Back$/);
    await aTap(/^Stats\b/);
    await aWait(row);
    assert.equal(jobs, 1);
    assert.equal(reports.calls.length, 3);
    console.log('PASS Android offline delete and reconnect; 17 and 0 original shots, both Stats lists retain the report');
}
try {
    await mkdir(screens, { recursive: true });
    const endpointsForPhone = await endpoints();
    await buildAndroid();
    await metro(services);
    await camera(photo);
    await boot(services, photo);
    await installApp(endpointsForPhone.origin, endpointsForPhone.port);
    if (!syncMode) await seed();
    await signIn({tap,shell,wait,login});
    if (syncMode) await checkSync(endpointsForPhone);
    else if (chatMode) await checkChat();
    else if (reportMode) {
        await checkReport();
        if (resultMode) await checkResult();
    } else await checkAverage();
} catch (error) {
    if (services.name) {
        if (sourceServices.name) await source.capture(join(screens, 'source-error.png')).catch(()=>{});
        await picture('error').catch(() => {});
        const nodes = await screen().catch(() => []);
        console.log(
            nodes
                .map((n) => n.label)
                .filter((s) => !s.includes('@') && !s.includes(result.url_key) && !s.includes('http'))
                .slice(0, 25)
                .join(' | ')
                .slice(0, 580),
        );
        if (process.argv.includes('--inspect')) {
            console.log('Inspecting temporary emulator', services.name);
            await delay(180000);
        }
    }
    throw error;
} finally {
    reports.release?.();
    for (const server of servers) {
        server.closeAllConnections();
        server.close();
    }
    if (sourceServices.name) await source.shutdown(sourceServices);
    await shutdown(services).finally(cleanup);
}
