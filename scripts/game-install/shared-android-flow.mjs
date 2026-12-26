import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { scratch, waitFor } from '../processes.mjs';

// Compare the accepted actions with the simulated launcher's independent counters.
// Do not export the test DB, keys or raw account and device records.
function gameCommands() {
    const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
    try {
        return db.prepare(`
            SELECT DISTINCT c.rowid, k.owner, json_extract(c.data, '$.action') AS action,
                json_extract(c.data, '$.state') AS state, json_extract(c.data, '$.outcome') AS outcome
            FROM commands AS c JOIN request_keys AS k ON k.command_id = c.id
            WHERE json_extract(c.data, '$.action') != 'software.status' ORDER BY c.rowid
        `).all().map(({ owner, action, state, outcome }) => {
            assert.equal(state, 'succeeded');
            assert.equal(outcome, action === 'view.start' ? 'view_running' : 'game_stopped');
            assert.ok(['account:one', 'account:two'].includes(owner));
            return (owner === 'account:one' ? 'A' : 'B') + ' ' + action;
        });
    } finally {
        db.close();
    }
}

export async function checkPair({ a, b, snapshots, admin, ui, simulatedGame }) {
    const both = fn => Promise.all([a, b].map(fn));
    const capture = name => both(p => p.capture(name));
    const state = async (label, condition) => waitFor(async () => {
        await delay(450);
        const devices = await Promise.all(snapshots.map(read => read()));
        return condition(...devices) && devices;
    }, label, 20000);
    const observe = async (pattern, name, absent) => {
        const start = performance.now();
        await both(p => p.wait(pattern, 22000));
        if (absent) await both(async p => assert.ok(!(await p.read()).some(row => absent.test(row.label)), 'stale control ' + name));
        console.log('PASS Android A+B', name, Math.round(performance.now() - start), 'ms including UI sampling');
        await capture(name);
    };
    const unavailable = /allow shared game control/;
    const action = /^(Start|Stop) VIEW/;
    const missing = /Choose a launch monitor on the PC/;
    const approved = (x, y) => [x, y].every(d => d?.online && d.game_control?.state === 'approved');
    const denied = (x, y) => [x, y].every(d => d?.game_control?.state === 'approval_required' && !d.supported_actions.includes('view.start'));
    console.log('WebView2 settings ready, registering the two apps');
    await a.scan(await ui('register'));
    await a.wait(/^Confirm on your PC$/);
    await ui('claim');
    await ui('confirm');
    await a.choose();
    await b.scan(await ui('share'));
    await b.wait(/^Waiting for the owner$/);
    await ui('registered');
    await state('pending', (x, y) => x?.role === 'owner' && !y);
    await a.tap(/^Manage PCs and access$/);
    await a.wait(/^Approve$/);
    await capture('00-request');
    await a.tap(/^Approve$/);
    await a.wait(/^Remove access$/);
    await a.back();
    await b.choose();
    const [owner, member] = await state('registered', denied);
    assert.equal(owner.role, 'owner');
    assert.equal(member.role, 'member');
    assert.equal(owner.id, member.id);
    console.log('PASS WebView2 C and Android Owner A approved Member B on the same PC');
    await ui('allowOwnerManagement');
    await state('management alone', (x, y) => x?.management?.state === 'approved' && denied(x, y));
    await observe(unavailable, '01-management-only', action);
    await ui('allowDownload');
    await ui('revokeDownload');
    await ui('allowInstall');
    await ui('revokeInstall');
    await ui('allowExit');
    await ui('revokeExit');
    console.log('PASS WebView2 login C separately approved and revoked download, install and exit');
    await ui('allowGames');
    await state('game grant', approved);
    await observe(missing, '02-no-monitor', action);
    await ui('busy');
    await observe(/is in use/, '03-busy', action);
    await ui('idle');
    await observe(/is free/, '04-free', action);
    await ui('otherLauncher');
    await state('changed login', denied);
    await observe(unavailable, '05-other-login', /Choose a launch monitor|is free|is in use/);
    await ui('originalLauncher');
    await state('login restored', approved);
    await observe(missing, '06-login-restored', action);
    await ui('revokeGames');
    await state('revoked game grant', denied);
    await observe(unavailable, '07-revoked', /Choose a launch monitor|is free|is in use/);
    await ui('allowGames');
    await state('renewed game grant', approved);
    await observe(missing, '08-renewed', action);
    assert.deepEqual(gameCommands(), []);
    await ui('gameNavigation');
    console.log('PASS isolated WebView2 launch and home routes from simulated game events');
    const previous = (await snapshots[0]()).launcher.control.software_revision;
    await simulatedGame();
    await state('simulated game on same registration', (x, y) => approved(x, y) && x.id === owner.id &&
        x.launcher?.state === 'normal' && x.launcher.control.software_revision !== previous);
    const start = /^Start VIEW$/;
    const stop = /^Stop VIEW$/;
    const prepare = async (p, running) => {
        await p.tap(running ? stop : start);
        await p.wait(running ? /^Stop VIEW on Link QA/ : /^Start VIEW on Link QA/);
        return p.wait(running ? /^Stop$/ : /^Start$/);
    };
    const count = async (file, times) => {
        const lines = (await readFile(join(scratch, file), 'utf8')).trim().split(/\r?\n/);
        assert.deepEqual(lines, Array(times).fill('view'));
    };
    await observe(start, '09-ready');
    for (const [i, [starter, closer]] of [[a, b], [b, a]].entries()) {
        await starter.touch(await prepare(starter, false));
        await observe(stop, i === 0 ? '10-a-start' : '12-b-start', start);
        await both(p => p.wait(/Selected player/));
        await count('starts', i + 1);
        await closer.touch(await prepare(closer, true));
        await observe(start, i === 0 ? '11-b-stop' : '13-a-stop', stop);
        await count('stops', i + 1);
    }
    for (const running of [false, true]) {
        const [one, two] = await both(p => prepare(p, running));
        await Promise.all([a.touch(one), b.touch(two)]);
        await observe(running ? start : stop, running ? '15-simultaneous-stop' : '14-simultaneous-start');
        await count(running ? 'stops' : 'starts', 3);
    }
    await prepare(b, false);
    await admin.change({game_start:'blocked'});
    await state('admin blocked starts', (x,y) => [x,y].every(d => !d.supported_actions.includes('view.start')));
    const noStart = async p => waitFor(async () => {
        const rows = await p.read();
        return !rows.some(r=>/^Start VIEW|^Start$/.test(r.label));
    }, 'old start confirmation dismissed',20000);
    await both(noStart);
    await capture('16-policy-blocked');
    await admin.change({game_start:'allowed'});
    await a.wait(start);
    await noStart(b);
    await b.tap(/^Manage PCs and access$/);
    await b.tap(/^My permissions$/);
    await b.wait(/^Start games$/);
    assert.ok(!(await b.read()).some(r=>r.label==='Save permissions'));
    await b.capture('17-member-read');
    await b.back();
    async function editStart(step) {
        await a.tap(/^Manage PCs and access$/);
        await a.tap(/^Edit permissions$/);
        const scrollTo = async pattern => {
            for (let i=0;i<3;i++){
                const item = (await a.read()).find(r=>pattern.test(r.label) && r.y<2160);
                if(item) return a.touch(item);
                await a.scroll();
                await delay(550);
            }
            throw Error('Missing ' + pattern);
        };
        await scrollTo(/^Start games$/);
        await delay(450);
        await a.capture(step);
        await scrollTo(/^Save permissions$/);
        await delay(1100);
        await a.back();
    }
    await editStart('18-grant');
    await observe(start,'19-owner-granted');
    await prepare(b,false);
    await editStart('20-revoke');
    await state('owner withdrew start',(x,y)=>x.supported_actions.includes('view.start')&&!y.supported_actions.includes('view.start'));
    await noStart(b);
    await count('starts',3);
    await editStart('21-restore');
    await observe(start,'22-owner-restored');
    console.log('PASS admin block, explicit Owner restoration, read-only Member and dismissal with no extra starts');
    await prepare(b, false);
    await a.tap(/^Manage PCs and access$/);
    await a.tap(/^Remove access$/);
    await a.wait(/^Remove access\?$/);
    await a.tap(/^Remove access$/);
    await state('member removed', (x, y) => x?.role === 'owner' && !y);
    await a.back();
    await b.wait(/^No PC is connected/);
    await a.wait(start);
    assert.ok(!(await b.read()).some(row => action.test(row.label)));
    await capture('23-member-removed');
    await count('starts', 3);
    await count('stops', 3);
    const commands = gameCommands();
    assert.equal(commands.length, 6);
    assert.deepEqual(commands.slice(0, 4), ['A view.start', 'B view.stop', 'B view.start', 'A view.stop']);
    assert.match(commands[4], /^[AB] view\.start$/);
    assert.match(commands[5], /^[AB] view\.stop$/);
    console.log('PASS server accepted', commands.join(', '));
    console.log('PASS both directions, concurrent taps and Member removal while confirming, 3 simulated starts and 3 stops');
}
