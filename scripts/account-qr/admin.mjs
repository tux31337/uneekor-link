import assert from 'node:assert/strict';
import { randomUUID, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline/promises';
import { scratch, waitFor } from '../processes.mjs';

export function diagnostics(admin, origin) {
    const base = 'http://127.0.0.1:' + admin.port;
    const path = join(scratch, 'link.sqlite3.diagnostics');
    const secrets = [admin.token, 'account:one', 'account:two', 'account:three', '@example.com', 'secret-test-input',
        'controller_token', 'token_hash', 'requester_tag', '"request_key"', 'software_revision', '"products"', '"license"',
        'client_hash', 'client_id', 'challenge_id', 'code_mac', 'recipient_hash', 'email_hint', '@example.org'];
    if (admin.reset) secrets.push(admin.reset.token);
    if (admin.phoneReset) secrets.push(admin.phoneReset.token);
    if (admin.memberReset) secrets.push(admin.memberReset.token);
    if (admin.accountReset) secrets.push(admin.accountReset.token);
    if (admin.trialReset) secrets.push(admin.trialReset.token);
    if (admin.virtualPc) secrets.push(admin.virtualPc.token);
    const previewPath = device => '/devices/' + device + '/reset-preview';
    const memberPath = (device, id) => '/devices/' + device + '/members/' + id + '/reset';
    const phonePath = phone => '/phones/' + phone + '/reset-preview';
    const accountPath = account => '/accounts/' + account + '/reset-preview';
    const headers = { Authorization: 'LinkAdmin ' + admin.token };
    async function read(path) {
        const response = await fetch(base + path, { headers });
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return response.json();
    }
    async function system(bucket = '10s') {
        const data = await read('/system?bucket=' + bucket);
        checkPrivate(JSON.stringify(data));
        assert.match(data.trial, /^Trial-[A-F0-9]{10}$/);
        assert.match(data.version, /^\d+\.\d+\.\d+/);
        assert.equal(data.health_http, 204);
        assert.ok(Number.isSafeInteger(data.uptime_s) && data.uptime_s >= 0);
        assert.equal(data.game_start, process.argv.includes('--game-start'));
        assert.equal(data.mock_otp, false);
        const certificate = new X509Certificate(await readFile(join(scratch, 'test.pem')));
        assert.equal(data.test_certificate_expires_ms, certificate.validToDate.getTime());
        const { trend } = data;
        assert.equal(trend.slots, 12);
        assert.equal(trend.step_ms, bucket === '10s' ? 10000 : 300000);
        assert.equal(trend.start_ms, data.at_ms - data.at_ms % trend.step_ms - 11 * trend.step_ms);
        const sum = key => trend.buckets.reduce((n, b) => n + b[key], 0);
        return { data, sum };
    }
    async function trio(cursor, id, ...privateValues) {
        secrets.push(...privateValues);
        const data = await waitFor(async () => {
            const result = await read('/attempts?after=' + cursor);
            if (result.attempts[0]?.http === 409) return result;
        }, 'three attempts');
        assert.equal(data.dropped, 0);
        const rows = data.attempts.reverse();
        assert.equal(new Set(rows.map(row => row.attempt_id)).size, 3);
        assert.deepEqual(rows.map(row => [row.kind, row.command_id, row.http, row.code]), [
            ['new', id, 202, 'window_visible'], ['retry', id, 202, 'window_visible'],
            ['rejected', null, 409, 'device_offline'],
        ]);
        assert.ok(rows.every(r => r.action === 'launcher.open' && r.phone && r.account && r.device_id));
        const detail = await read('/attempts/' + rows[1].attempt_id);
        const { events } = await read('/commands/' + id + '/events');
        assert.deepEqual(detail.events, events);
        assert.deepEqual(events.map(e => e.stage).filter(stage => !['http_response', 'http_request', 'identity', 'controller', 'retry'].includes(stage)),
            ['new', 'offer_queued', 'offer_sent', 'received', 'authorized', 'granted', 'start_sent', 'started', 'running', 'finished', 'saved', 'ack_sent']);
        assert.equal(events.filter(e => e.stage === 'started').length, 1);
        for (const value of privateValues) assert.ok(!JSON.stringify([data, detail]).includes(value));
        assert.deepEqual((await read('/attempts?after=' + data.cursor)).attempts, []);
        const report = await system();
        assert.equal(report.data.pcs.online, 0);
        assert.deepEqual(report.data.pcs.protocols, {});
        assert.equal(report.data.trend.recent[0].attempt_id, rows[2].attempt_id);
        assert.equal(report.data.trend.recent[0].code, 'device_offline');
        console.log('PASS: admin 3 attempts / 1 command / 1 start, retry and offline rejection');
    }
    async function rejections(device_id, app, agent) {
        const route = previewPath(device_id);
        const application = (await read('/devices')).devices.find(d => d.device_id === device_id).members[0].application_id;
        const member = memberPath(device_id, application);
        const memberRoute = member + '-preview';
        const { account, phones } = (await read('/accounts')).accounts[0];
        const phone = phones[0].phone;
        const phoneRoute = phonePath(phone);
        const accountRoute = accountPath(account);
        for (const value of ['', 'Bearer ' + app.access_token, 'Bearer ' + agent, 'LinkAdmin ' + agent]) {
            for (const path of ['/system', '/devices', route, phoneRoute, memberRoute, accountRoute]) {
                const response = await fetch(base + path, { headers: { Authorization: value } });
                assert.equal(response.status, 401);
                assert.equal(response.headers.get('cache-control'), 'no-store');
            }
        }
        assert.equal((await fetch(base + '/attempts', { method: 'POST', headers })).status, 405);
        assert.equal((await fetch(base + '/system', { method: 'POST', headers })).status, 405);
        for (const query of ['bucket=1h', 'bucket=10s&bucket=5m', 'url=invalid']) {
            assert.equal((await fetch(base + '/system?' + query, { headers })).status, 400);
        }
        for (const method of ['POST', 'DELETE']) {
            assert.equal((await fetch(base + route, { method, headers })).status, 405);
            assert.equal((await fetch(base + phoneRoute, { method, headers })).status, 405);
            assert.equal((await fetch(base + memberRoute, { method, headers })).status, 405);
            assert.equal((await fetch(base + accountRoute, { method, headers })).status, 405);
        }
        for (const invalid of [phone, 'A-abcdef1234', 'A-1234', 'account:one']) {
            const response = await fetch(base + accountPath(invalid), { headers });
            assert.equal(response.status, 400);
            assert.deepEqual(await response.json(), { error: 'invalid_account' });
        }
        const absent = account === 'A-0000000000' ? 'A-FFFFFFFFFF' : 'A-0000000000';
        assert.equal((await fetch(base + accountPath(absent), { headers })).status, 404);
        for (const suffix of ['/reset/prepare', '/reset']) {
            const path = '/accounts/' + account + suffix;
            const token = admin.reset?.token ?? admin.memberReset?.token ?? admin.token;
            assert.equal((await fetch(base + path, { method: 'POST', headers: { Authorization: 'LinkAdmin ' + token } })).status, 404);
            assert.equal((await fetch(origin + path, { method: 'POST' })).status, 404);
        }
        for (const path of [member, member + '/prepare']) {
            const key = admin.reset?.token ?? admin.token;
            assert.equal((await fetch(base + path, {
                method: 'POST', headers: { Authorization: 'LinkAdmin ' + key },
            })).status, admin.memberReset ? 403 : 404);
            assert.equal((await fetch(origin + path, { method: 'POST' })).status, 404);
            if (admin.memberReset) {
                for (const token of [agent, app.access_token]) {
                    assert.equal((await fetch(base + path, { method: 'POST',
                        headers: { Authorization: 'LinkAdmin ' + token } })).status, 401);
                }
            }
        }
        for (const path of [memberPath('PC-alias', application), memberPath(device_id, 'invalid')]) {
            assert.equal((await fetch(base + path + '-preview', { headers })).status, 400);
        }
        for (const suffix of ['/reset/prepare', '/reset']) {
            const key = admin.reset?.token ?? admin.token;
            assert.equal((await fetch(base + '/phones/' + phone + suffix, {
                method: 'POST', headers: { Authorization: 'LinkAdmin ' + key },
            })).status, 404);
        }
        assert.equal((await fetch(base + phonePath(randomUUID()), { headers })).status, 400);
        await missingPhone(phone === 'P-0000000000' ? 'P-FFFFFFFFFF' : 'P-0000000000');
        assert.equal((await fetch(base + previewPath('PC-alias'), { headers })).status, 400);
        await missing(randomUUID());
        for (const path of ['/attempts', '/devices', '/accounts', '/admin.js', '/system', '/system.js', '/virtual-pc', '/virtual-pc.js', '/resets', route, phoneRoute, memberRoute, accountRoute]) {
            assert.equal((await fetch(origin + path)).status, 404);
        }
        assert.equal((await fetch(base + '/virtual-pc', { headers })).status, 404);
        assert.equal((await read('/devices')).can_run_virtual_pc, undefined);
        assert.equal((await read('/devices')).can_reset, false);
        assert.equal((await read('/devices')).can_reset_member, false);
        assert.deepEqual(await read('/resets'), { resets: [] });
        for (const suffix of ['/reset/prepare', '/reset']) {
            const path = '/devices/' + device_id + suffix;
            assert.equal((await fetch(origin + path, { method: 'POST' })).status, 404);
            assert.equal((await fetch(base + path, { method: 'POST', headers })).status, admin.reset ? 403 : 404);
            if (admin.reset) {
                for (const token of [agent, app.access_token]) {
                    assert.equal((await fetch(base + path, { method: 'POST',
                        headers: { Authorization: 'LinkAdmin ' + token } })).status, 401);
                }
            }
        }
        const submit = body => fetch(origin + '/v1/commands', {
            method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-test-input' }, body,
        });
        assert.equal((await submit('{')).status, 400);
        assert.equal((await submit('{"secret-test-input":true}')).status, 422);
        const request = JSON.stringify({ device_id, action: 'launcher.open', args: {}, request_key: randomUUID() });
        assert.equal((await submit(request)).status, 401);
        for (let n = 0; n < 12; n++) {
            if ((await submit(request)).status === 429) break;
        }
        await waitFor(async () => (await read('/attempts')).attempts[0]?.code === 'rate_limited', 'rate limit diagnostics');
        console.log('PASS: admin authorization, read-only methods, isolated routes, invalid JSON, auth and quota');
    }
    async function recovery(lost, stale) {
        const events = await waitFor(async () => {
            const { events } = await read('/commands/' + lost + '/events');
            if (events.some(e => e.stage === 'duplicate')) return events;
        }, 'duplicate after recovery');
        const stages = events.filter(e => ['granted', 'disconnected', 'recovered', 'duplicate'].includes(e.stage));
        assert.deepEqual(stages.map(e => e.stage), ['granted', 'disconnected', 'recovered', 'duplicate']);
        assert.equal(stages[1].state, 'unknown');
        assert.equal(stages[2].code, 'gameday_running');
        const before = (await read('/commands/' + stale + '/events')).events;
        assert.ok(before.some(e => e.stage === 'reauth_failed') && before.some(e => e.code === 'disconnected_before_start'));
        assert.ok(!before.some(e => e.stage === 'granted'));
        const { sum } = await system('5m');
        assert.ok(sum('starts') > 1 && sum('failed') >= 1 && sum('unknown') >= 1 && sum('recovered') >= 1);
        console.log('PASS: admin v7 reauthorization, grant, restart, unknown, recovered and duplicate');
    }
    function checkPrivate(data) {
        for (const [index, value] of secrets.entries()) assert.ok(!data.includes(value), 'private diagnostic field #' + index);
    }
    async function missing(device) {
        const response = await fetch(base + previewPath(device), { headers });
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    async function missingPhone(phone) {
        const response = await fetch(base + phonePath(phone), { headers });
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    async function missingMember(device, id) {
        const response = await fetch(base + memberPath(device, id) + '-preview', { headers });
        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { error: 'not_found' });
    }
    async function memberImpact(device, id) {
        const result = await read(memberPath(device, id) + '-preview');
        checkPrivate(JSON.stringify(result));
        assert.equal(result.device_id, device);
        assert.equal(result.application_id, id);
        assert.ok(Number.isSafeInteger(result.at_ms));
        return result;
    }
    async function checkRemovedMember(preview) {
        await missingMember(preview.device_id, preview.application_id);
        const pc = (await read('/devices')).devices.find(d => d.device_id === preview.device_id);
        assert.equal(pc.owner, preview.owner);
        assert.deepEqual(pc.members, preview.remaining_members);
        const account = (await read('/accounts')).accounts.find(a => a.account === preview.account);
        assert.deepEqual(account.phones.map(p => p.phone), preview.phones);
        const after = await accountImpact(preview.account);
        assert.ok(![...after.shared, ...after.pending].some(d => d.device_id === pc.device_id));
        const owner = await accountImpact(preview.owner);
        assert.deepEqual(owner.owned.find(d => d.device_id === pc.device_id).members, pc.members);
        for (const alias of preview.phones) {
            const after = await phoneImpact(alias);
            assert.deepEqual(after.devices, preview.devices);
            assert.deepEqual(after.pending, preview.pending);
        }
        console.log('PASS: member preview matches retained registrations after removal of ' + preview.role);
    }
    async function phoneImpact(phone) {
        const result = await read(phonePath(phone));
        checkPrivate(JSON.stringify(result));
        assert.equal(result.phone, phone);
        assert.ok(Number.isSafeInteger(result.at_ms));
        assert.deepEqual(Object.keys(result).sort(), ['account', 'account_history', 'at_ms', 'devices',
            'otp_configured', 'pending', 'phone', 'remaining_phones']);
        return result;
    }
    async function accountImpact(account) {
        const result = await read(accountPath(account));
        checkPrivate(JSON.stringify(result));
        assert.equal(result.account, account);
        assert.ok(Number.isSafeInteger(result.at_ms));
        assert.deepEqual(Object.keys(result).sort(), ['account', 'account_history', 'at_ms', 'other_history',
            'owned', 'pending', 'phones', 'preserved', 'shared']);
        for (const field of ['commands', 'request_keys']) {
            assert.equal(result.preserved[field], result.account_history[field] + result.other_history[field]);
        }
        return result;
    }
    async function checkPhoneReview(owner, device_id, review) {
        const { accounts } = await read('/accounts');
        for (const { account, phones } of accounts) {
            const impact = await phoneImpact(phones[0].phone);
            assert.deepEqual(impact.account_history.review_commands,
                account === owner ? review.map(cmd => ({ ...cmd, device_id })) : []);
            const result = await accountImpact(account);
            assert.deepEqual(result.account_history, impact.account_history);
            assert.deepEqual(result.other_history.review_commands, []);
        }
    }
    async function impact(device) {
        const result = await read(previewPath(device));
        checkPrivate(JSON.stringify(result));
        assert.equal(result.device_id, device);
        assert.ok(Number.isSafeInteger(result.at_ms));
        assert.deepEqual(Object.keys(result).sort(), ['agent_session', 'at_ms', 'device_id', 'members',
            'name', 'owner', 'preserved', 'qr_active', 'review_commands']);
        return result;
    }
    async function change(device, suffix, body, status) {
        const response = await fetch(base + '/devices/' + device + '/reset' + suffix, {
            method: 'POST', body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', Authorization: 'LinkAdmin ' + admin.reset.token },
        });
        assert.equal(response.status, status, 'reset' + suffix);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const result = await response.json();
        checkPrivate(JSON.stringify(result));
        return result;
    }
    async function prepare(device, status = 200) {
        const data = await change(device, '/prepare', { reason: 'reregister' }, status);
        if (status === 409) {
            assert.equal(data.error, 'review_commands');
            return;
        }
        const current = await impact(device);
        assert.deepEqual(data.preview, { ...current, at_ms: data.preview.at_ms });
        assert.match(data.actor, /^Admin-[A-F0-9]{10}$/);
        assert.equal(data.reason, 'reregister');
        assert.equal(data.expires_in, 60);
        return data.confirmation_id;
    }
    async function execute(device, confirmation_id, status) {
        const data = await change(device, '', { confirmation_id }, status);
        if (status === 409) assert.equal(data.error, 'registration_changed');
        if (status === 503) assert.equal(data.error, 'reset_failed');
        if (status === 200) assert.deepEqual(data, { operation_id: confirmation_id, device_id: device, result: 'removed' });
    }
    async function checkChanges(device, other, issue, reconnect) {
        for (const body of [{}, { reason: 'secret-test-input' }, { reason: 'reregister', other }]) {
            assert.equal((await change(device, '/prepare', body, 400)).error, 'invalid_reset');
        }
        const replaced = await prepare(device);
        const beforeQr = await prepare(device);
        await execute(device, replaced, 409);
        await execute(other, beforeQr, 409);
        const stale = await issue();
        secrets.push(stale);
        await execute(device, beforeQr, 409);
        const beforeReconnect = await prepare(device);
        await reconnect();
        await execute(device, beforeReconnect, 409);
        assert.deepEqual((await read('/resets')).resets.map(row => row.result), ['changed', 'changed']);
        console.log('PASS: reset key required, replacement, wrong PC, new QR and new Agent session rejected');
        return stale;
    }
    async function commitReset(device) {
        let id;
        if (process.env.LINK_ADMIN_BROWSER) {
            const { resetInBrowser } = await import('./admin-browser.mjs');
            id = await resetInBrowser({ base, admin, device, checkPrivate });
        } else {
            id = await prepare(device);
            await execute(device, id, 200);
        }
        await execute(device, id, 409);
        const { resets } = await read('/resets');
        checkPrivate(JSON.stringify(resets));
        assert.deepEqual(resets.map(row => row.result), ['removed', 'failed', 'changed', 'changed', 'changed']);
        assert.ok(resets.every(row => row.device_id === device && row.name.startsWith('PC-') &&
            row.actor === resets[0].actor && row.reason === 'reregister' && Number.isSafeInteger(row.at_ms)));
        assert.equal(resets[0].operation_id, id);
        return resets;
    }
    function historyCounts(device) {
        const db = new DatabaseSync(join(scratch, 'link.sqlite3'), { readOnly: true });
        try {
            const commands = db.prepare('SELECT count(*) AS n FROM commands WHERE device_id=?').get(device).n;
            const keys = db.prepare('SELECT count(*) AS n FROM request_keys WHERE command_id IN (SELECT id FROM commands WHERE device_id=?)').get(device).n;
            return { commands, request_keys: keys };
        } finally { db.close(); }
    }
    async function relations(device, other, access, credentials) {
        secrets.push(...credentials);
        const before = await read('/accounts');
        const { devices } = await read('/devices');
        const pc = devices.find(d => d.device_id === device);
        const kept = devices.find(d => d.device_id === other);
        assert.equal(pc.name, kept.name);
        assert.notEqual(pc.owner, kept.owner);
        assert.equal(pc.members.find(m => m.role === 'member').account, kept.owner);
        assert.ok(pc.members.some(m => m.role === 'pending'));
        assert.ok(pc.online && pc.version === 4);
        assert.ok(before.accounts.length === 3 && before.accounts.every(a => a.phones.length === 1));
        const impacts = new Map();
        for (const { account, phones } of before.accounts) {
            const phone = await phoneImpact(phones[0].phone);
            assert.equal(phone.account, account);
            assert.deepEqual(phone.remaining_phones, []);
            assert.equal(phone.otp_configured, false);
            assert.deepEqual(phone.account_history.review_commands, []);
            impacts.set(account, phone);
        }
        const owned = impacts.get(pc.owner);
        const shared = impacts.get(kept.owner);
        const waiting = impacts.get(pc.members.find(m => m.role === 'pending').account);
        assert.deepEqual(owned.devices, [{ device_id: device, name: pc.name, role: 'owner' }]);
        assert.deepEqual(shared.devices, [
            { device_id: device, name: pc.name, role: 'member' },
            { device_id: other, name: kept.name, role: 'owner' },
        ]);
        assert.deepEqual([...owned.pending, ...shared.pending, ...waiting.devices], []);
        assert.deepEqual(waiting.pending, [{ device_id: device, name: pc.name }]);
        assert.deepEqual(waiting.account_history, { commands: 0, request_keys: 0, review_commands: [] });
        for (const m of pc.members) {
            const request = access.find(r => r.id === m.application_id);
            assert.equal(request.device_id, device);
            assert.equal(request.approved, m.role === 'member');
            await missingMember(other, m.application_id);
            const preview = await memberImpact(device, m.application_id);
            const phone = impacts.get(m.account);
            const { commands, request_keys } = phone.account_history;
            assert.deepEqual(preview, {
                ...m, device_id: device, name: pc.name, owner: pc.owner, at_ms: preview.at_ms,
                remaining_members: pc.members.filter(other => other !== m),
                devices: phone.devices.filter(d => d.device_id !== device), pending: [], phones: [phone.phone],
                preserved: { commands, request_keys }, review_commands: [],
            });
        }
        console.log('PASS: application IDs match app approval state, retained owner PC, phones, peers and scoped history');
        const counts = historyCounts(device);
        for (const field of ['commands', 'request_keys']) {
            assert.equal(owned.account_history[field] + shared.account_history[field], counts[field]);
        }
        assert.deepEqual((await read('/resets')).resets, []);
        console.log('PASS: phone impact separates PC control, pending applications and preserved account history, OTP off');
        assert.ok(counts.request_keys > counts.commands && counts.commands > 0);
        const target = await impact(device);
        assert.deepEqual(target, {
            device_id: device, name: pc.name, owner: pc.owner, members: pc.members, at_ms: target.at_ms,
            qr_active: true, agent_session: true, preserved: counts, review_commands: [],
        });
        const untouched = await impact(other);
        assert.deepEqual(untouched, {
            device_id: other, name: kept.name, owner: kept.owner, members: [], at_ms: untouched.at_ms,
            qr_active: false, agent_session: false, preserved: { commands: 0, request_keys: 0 }, review_commands: [],
        });
        const empty = { commands: 0, request_keys: 0, review_commands: [] };
        const relation = m => ({ device_id: device, name: pc.name, owner: pc.owner, application_id: m.application_id });
        for (const phone of [owned, shared, waiting]) {
            const result = await accountImpact(phone.account);
            assert.deepEqual(result.phones, [phone.phone]);
            assert.deepEqual(result.account_history, phone.account_history);
            assert.deepEqual(result.other_history, phone === owned ? shared.account_history : empty);
            assert.deepEqual(result.owned, [target, untouched].filter(d => d.owner === phone.account)
                .map(({ device_id, name, members, qr_active, agent_session }) => ({ device_id, name, members, qr_active, agent_session })));
            assert.deepEqual(result.shared, pc.members.filter(m => m.account === phone.account && m.role === 'member').map(relation));
            assert.deepEqual(result.pending, pc.members.filter(m => m.account === phone.account && m.role === 'pending').map(relation));
            if (phone === owned) assert.deepEqual(result.preserved, counts);
        }
        console.log('PASS: account preview separates owned, shared and pending PCs, requester history and distinct totals');
        assert.deepEqual(historyCounts(device), counts);
        console.log('PASS: reset preview scoped to registration, active QR and session, preserved ' +
            counts.commands + ' commands / ' + counts.request_keys + ' keys');
        const history = await read('/attempts');
        const { data, sum } = await system('5m');
        assert.deepEqual(data.pcs, { registered: 2, online: 1, protocols: { 4: 1 } });
        assert.equal(data.dropped + sum('gaps'), 0);
        assert.equal(sum('responses'), history.attempts.filter(row => row.http).length);
        assert.equal(sum('rejected'), history.attempts.filter(row => row.http >= 400 && row.http < 500).length);
        assert.equal(sum('server_errors'), history.attempts.filter(row => row.http >= 500).length);
        console.log('PASS: private system health, test certificate expiry, connected protocols and HTTP counts across restarts');
        assert.ok(history.attempts.some(r => r.account === kept.owner && r.phone === before.accounts.find(a => a.account === kept.owner).phones[0].phone));
        assert.deepEqual(await read('/accounts'), before);
        assert.deepEqual((await read('/devices')).devices, devices);
        checkPrivate(JSON.stringify([before, devices, history]));
        console.log('PASS: same-name PCs, Owner, Member, pending and actual phones without touching last use');
        if (process.env.LINK_ADMIN_BROWSER) {
            const { checkBrowser } = await import('./admin-browser.mjs');
            await checkBrowser({ base, admin, checkPrivate, history, device, target, untouched, shared, waiting });
        }
        return { owned, shared, waiting };
    }
    async function preview(send) {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        const heartbeat = send && setInterval(() => send({ type: 'heartbeat' }), 20000);
        try {
            console.log('관리자 페이지 ' + base + '\n조회 키 파일 ' + admin.file);
            if (admin.reset) console.log('시험 PC 등록 변경 키 파일 ' + admin.reset.file);
            if (admin.phoneReset) console.log('시험 휴대폰 해제 키 파일 ' + admin.phoneReset.file);
            if (admin.memberReset) console.log('시험 Member 해제 키 파일 ' + admin.memberReset.file);
            if (admin.accountReset) console.log('시험 계정 초기화 키 파일 ' + admin.accountReset.file);
            if (admin.trialReset) console.log('전체 시험 초기화 키 파일 ' + admin.trialReset.file);
            if (admin.virtualPc) console.log('가상 PC 시험 키 파일 ' + admin.virtualPc.file);
            await input.question('화면 확인을 마치면 Enter를 누르세요. ');
        } finally {
            clearInterval(heartbeat);
            input.close();
        }
    }
    async function verify(execute) {
        const all = await read('/attempts');
        assert.equal(all.dropped + all.gaps, 0);
        const codes = ['invalid_json', 'invalid_payload', 'unauthorized', 'rate_limited', 'device_offline', 'request_key_conflict'];
        if (process.argv.includes('--game-start')) codes.push('owner_required', 'conditions_changed');
        for (const code of codes) {
            const row = all.attempts.find(r => r.code === code && r.state === 'rejected');
            assert.ok(row && !row.command_id, code);
            if (['invalid_json', 'invalid_payload', 'unauthorized', 'rate_limited'].includes(code)) {
                assert.ok(!row.account && !row.phone && !row.device_id && !row.action);
            }
        }
        assert.ok(all.attempts.some(r => r.kind === 'joined' && r.state === 'succeeded'));
        const db = new DatabaseSync(path);
        try {
            checkPrivate(JSON.stringify(db.prepare('SELECT * FROM events').all()));
            // Force an actual write failure in the disposable diagnostics DB only.
            db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events WHEN NEW.stage='http_request' BEGIN SELECT RAISE(FAIL,'test'); END");
            const result = await execute();
            await waitFor(async () => {
                const data = await read('/attempts?after=' + all.cursor);
                return data.dropped > 0 && data.gaps > 0 && data.reset;
            }, 'gap after failed write');
            const { data, sum } = await system();
            assert.ok(data.dropped > 0 && sum('gaps') > 0);
            console.log('PASS: admin rejection metadata, joined attempts, private fields, gap and full refresh');
            return result;
        } finally { db.close(); }
    }
    async function phoneTrial(options) {
        if (admin.trialReset) {
            const { checkTrialReset } = await import('./admin-trial.mjs');
            return checkTrialReset({ base, origin, admin, read, checkPrivate, preview, ...options });
        }
        for (const suffix of ['-preview', '/prepare', '']) {
            const path = '/trial/reset' + suffix;
            assert.equal((await fetch(base + path, { method: suffix === '-preview' ? 'GET' : 'POST', headers })).status, 404);
        }
        if (admin.preview) return preview();
        if (admin.accountReset) {
            const { checkAccountReset } = await import('./admin-account.mjs');
            return checkAccountReset({ base, origin, admin, read, accountImpact, checkPrivate, ...options });
        }
        if (!admin.phoneReset) return;
        const { checkPhoneReset } = await import('./admin-phone.mjs');
        await checkPhoneReset({ base, origin, admin, read, phoneImpact, missingPhone, checkPrivate, ...options });
    }
    async function memberTrial(options) {
        const { checkMemberReset } = await import('./admin-member.mjs');
        await checkMemberReset({ base, admin, read, memberPath, memberImpact, checkRemovedMember, impact, checkPrivate, ...options });
    }
    return { read, checkPrivate, trio, rejections, recovery, relations, preview, verify, impact, missing, historyCounts, phoneTrial, memberTrial,
        accountImpact, phoneImpact, missingPhone, checkPhoneReview, memberImpact, missingMember, checkRemovedMember,
        prepare, execute, checkChanges, commitReset };
}
