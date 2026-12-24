import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mock } from 'node:test';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { scratch, waitFor } from '../processes.mjs';

// Only this process knows the mailbox. There is no endpoint that reads a code.
export function mockMail(accounts, verified = false) {
    let fail = false;
    const codes = new Map();
    const notices = new Map();
    const deliveries = new Map();
    const recipient = uid => verified ? 'inbox-' + uid + '@example.org' : undefined;

    async function receive(req, res) {
        const chunks = [];
        for await (const part of req) chunks.push(part);
        const mail = JSON.parse(Buffer.concat(chunks));
        assert.equal(req.headers['access-token'], undefined);
        assert.ok(mail.account_uid === 'one' || (mail.account_uid === 'two' &&
            (process.argv.includes('--allow-trial-reset') || process.argv[2] === '--virtual-pc')));
        if (mail.type === 'otp') {
            if (fail) return res.writeHead(503).end();
            const expected = createHash('sha256').update(recipient(mail.account_uid)).digest();
            assert.ok(expected.equals(Buffer.from(mail.recipient_hash)));
            assert.ok(/^\d{6}$/.test(mail.code));
            codes.set(mail.challenge_id, mail.code);
        } else {
            assert.equal(mail.type, 'registered');
            assert.equal(mail.screen, 'controllers');
            assert.ok(mail.registered_at_ms > 0 && !mail.code && !mail.controller_token);
            deliveries.set(mail.challenge_id, (deliveries.get(mail.challenge_id) ?? 0) + 1);
            if (!notices.has(mail.challenge_id)) notices.set(mail.challenge_id, mail);
            else assert.deepEqual(notices.get(mail.challenge_id), mail);
        }
        res.writeHead(204).end();
    }

    function newOwnerSession() {
        const session = { access_token: randomUUID(), client_id: randomUUID() };
        accounts.set(session.access_token, session.client_id);
        return session;
    }

    async function check({ origin, owner, member, a, b, device_id, credential, issue, restart, access, diagnostics }) {
        const session = newOwnerSession();
        const phone = createLinkClient(origin, () => session);
        const old = await owner.controllers(a);
        assert.equal(old.controllers.length, 1);
        assert.equal(old.controllers[0].name, 'Original');
        assert.ok(old.controllers[0].last_used_ms > 0);
        assert.equal(old.current_id, old.controllers[0].id);
        assert.equal((await phone.controllers(a)).current_id, null);
        assert.equal((await phone.devices()).devices[0].role, 'owner');
        const ownerAccount = async () => {
            const { devices } = await diagnostics.read('/devices');
            const { accounts } = await diagnostics.read('/accounts');
            return accounts.find(account => account.account === devices[0].owner);
        };
        let originalAlias;
        if (diagnostics) {
            originalAlias = (await ownerAccount()).phones[0].phone;
            const preview = await diagnostics.phoneImpact(originalAlias);
            assert.ok(preview.otp_configured && !(await phone.controllers()).otp_available);
            assert.deepEqual(preview.remaining_phones, []);
            assert.deepEqual(preview.devices.map(pc => [pc.device_id, pc.role]), [[device_id, 'owner']]);
            for (const value of [old.current_id, 'Original', session.client_id, a, b]) {
                assert.ok(!JSON.stringify(preview).includes(value));
            }
        }
        assert.equal(codes.size, 0);
        const replace = { purpose: 'replace', target_id: old.current_id, name: 'New phone' };
        const request = () => phone.requestControllerChallenge(replace);
        await assert.rejects(request(), { status: 403, code: 'verified_email_required' });
        verified = true;
        assert.equal((await phone.controllers()).otp_available, true);
        await assert.rejects(member.requestControllerChallenge(replace), { status: 404 });
        await assert.rejects(phone.requestControllerChallenge({ ...replace, email: 'other@example.org' }), { status: 422 });
        await assert.rejects(owner.requestControllerChallenge({ purpose: 'register', name: 'Original' }),
            { code: 'controller_exists' });
        fail = true;
        await assert.rejects(request(), { status: 503, code: 'otp_unavailable' });
        fail = false;
        assert.equal(codes.size, 0);
        assert.equal((await owner.controllers(a)).current_id, old.current_id);

        // No test clock, mailbox or reset control is exposed by the Link server.
        const nextWindow = () => restart(() => {
            const db = new DatabaseSync(join(scratch, 'link.sqlite3'));
            try {
                db.exec("UPDATE controller_accounts SET resend_at_ms=0 WHERE owner='account:one'");
            } finally {
                db.close();
            }
        });
        await nextWindow();
        const cancelled = await request();
        await assert.rejects(owner.cancelControllerChallenge(cancelled.challenge_id), { status: 404 });
        await phone.cancelControllerChallenge(cancelled.challenge_id);
        await assert.rejects(phone.controllerChallenge(cancelled.challenge_id), { status: 404 });
        await assert.rejects(request(), error => error.code === 'otp_resend_wait' && error.retryAfterSeconds > 0);
        await nextWindow();
        const challenge = await request();
        const { challenge_id: id, controller_token: token } = challenge;
        const code = codes.get(id);
        assert.ok(code && token && token !== a);
        assert.equal(challenge.email_hint, 'in****@example.org');
        assert.deepEqual(Object.keys(challenge).sort(),
            ['challenge_id', 'controller_token', 'email_hint', 'expires_in', 'resend_after']);
        assert.equal(challenge.expires_in, 300);
        assert.equal(challenge.resend_after, 60);
        assert.equal((await phone.controllers(token)).current_id, null);
        for (const override of [{ purpose: 'unlink' }, { target_id: randomUUID() }]) {
            const res = await fetch(origin + '/v1/controllers/challenges/' + id + '/confirm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token,
                    'Client-Id': session.client_id },
                body: JSON.stringify({ ...override, code, controller_token: token }),
            });
            assert.equal(res.status, 422);
        }
        await assert.rejects(phone.openLauncher(device_id, randomUUID(), token), { status: 403 });
        for (const other of [owner, member]) {
            await assert.rejects(other.controllerChallenge(id), { status: 404 });
            await assert.rejects(other.confirmControllerChallenge(id, code, token), { status: 404 });
        }
        await assert.rejects(phone.confirmControllerChallenge(id, code, a), { status: 404 });
        const wrong = code === '000000' ? '111111' : '000000';
        await assert.rejects(phone.confirmControllerChallenge(id, wrong, token), { code: 'invalid_code' });
        await restart();
        accounts.delete(session.access_token);
        session.access_token = randomUUID();
        accounts.set(session.access_token, session.client_id);
        assert.deepEqual(await phone.controllerChallenge(id), { confirmed: false, controller_id: null });
        console.log('PASS: verified mailbox only, delivery failure, cancellation, resend, client and account binding');

        const preview = await owner.previewUnlink(device_id, a);
        const pendingPc = 'LinkSetup ' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
        async function pending(path = '', input) {
            const res = await fetch(origin + '/v1/pc' + path, {
                method: input ? 'POST' : 'GET',
                headers: { Authorization: pendingPc, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            });
            assert.equal(res.status, 200);
            return res.json();
        }
        const { qr } = await pending('/qr', { name: 'Other PC' });
        await owner.previewAccess(qr, a);
        await owner.requestAccess(qr, a);
        assert.ok((await pending()).claim_id);
        const socket = new WebSocket(origin.replace('https:', 'wss:') + '/v1/agent', {
            headers: { Authorization: 'Bearer ' + credential, 'Link-Device-Id': device_id, 'Link-Protocol': '6' },
        });
        const frames = [];
        const key = randomUUID();
        socket.on('message', data => frames.push(JSON.parse(data)));
        try {
            await once(socket, 'open');
            const send = message => socket.send(JSON.stringify(message));
            send({ type: 'hello', mode: 'launcher', version: 6 });
            send({ type: 'launcher_status', state: 'normal', observed_at_ms: Date.now(), control: {
                allow_launch: true, installed: true, instance: randomUUID(), software_revision: randomUUID(),
            } });
            await waitFor(async () => (await owner.devices()).devices[0].supported_actions.includes('software.status'),
                'owner software checks enabled');
            const report = await owner.softwareStatus(device_id, randomUUID(), a);
            await waitFor(() => frames.length, 'software offer');
            assert.equal(frames.shift().command_id, report.id);
            send({ type: 'received', command_id: report.id });
            await waitFor(() => frames.length, 'software start');
            assert.equal(frames.shift().type, 'start');
            const products = ['gameday', 'view', 'refine_plus', 'aimy'].map(product =>
                ({ product, license: 'valid', state: 'ready', reason: null }));
            send({ type: 'finished', command_id: report.id, result: {
                kind: 'software_checked', observed_at_ms: Date.now(), products,
            } });
            await waitFor(() => frames.length, 'software receipt');
            assert.deepEqual(frames.shift(), { type: 'result_ack', command_id: report.id });
            assert.deepEqual((await owner.command(report.id, a)).software.products, products);
            await assert.rejects(owner.command(report.id), { status: 403 });
            await assert.rejects(phone.command(report.id, a), { status: 403 });
            const offer = await owner.openLauncher(device_id, key, a);
            await waitFor(() => frames.length, 'offer pending before phone replacement');
            assert.equal(frames.shift().command_id, offer.id);
            const fetch = globalThis.fetch;
            let lost = 0;
            const dropped = mock.method(globalThis, 'fetch', async (...args) => {
                const res = await fetch(...args);
                if (res.status === 204) {
                    lost++;
                    throw new TypeError('simulated lost reply');
                }
                return res;
            });
            try {
                const results = await Promise.allSettled([1, 2].map(() => phone.confirmControllerChallenge(id, code, token)));
                assert.equal(lost, 1);
                assert.equal(results.filter(r => r.reason?.status === 404).length, 1);
            } finally {
                dropped.mock.restore();
            }
            // The original Agent session is still live. Replacement must not transfer its private report.
            await assert.rejects(owner.command(report.id, a), { status: 403 });
            const recovered = await phone.command(report.id, token);
            assert.equal(recovered.outcome, 'software_checked');
            assert.equal(recovered.software, undefined);
            assert.ok((await phone.devices()).devices[0].supported_actions.includes('software.status'));
            console.log('PASS: replacement phone keeps PC rights without inheriting a live private report');
            const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) });
            socket.send(JSON.stringify({ type: 'received', command_id: offer.id }));
            await closed;
            assert.deepEqual(frames, []);
            assert.equal((await pending()).claim_id, null);
            await assert.rejects(owner.openLauncher(device_id, key, a), { status: 403 });
            await assert.rejects(owner.decideAccess(access, 'revoke', a), { status: 403 });
            await assert.rejects(owner.unlinkDevice(device_id, preview.confirmation_id, a), { status: 403 });
            await assert.rejects(owner.previewUnlink(device_id, a), { status: 403 });
            assert.equal((await owner.command(offer.id)).outcome, 'disconnected_before_start');
        } finally {
            socket.terminate();
        }
        const receipt = await phone.controllerChallenge(id);
        assert.ok(receipt.confirmed && receipt.controller_id && receipt.controller_id !== old.current_id);
        assert.equal((await phone.controllers(token)).current_id, receipt.controller_id);
        assert.equal((await owner.controllers(a)).current_id, null);
        assert.equal((await member.devices()).devices[0].role, 'member');
        assert.ok((await member.controllers(b)).current_id);
        assert.equal((await phone.previewUnlink(device_id, token)).member_count, 1);
        await waitFor(() => notices.has(id), 'replacement notice');
        assert.deepEqual(notices.get(id).operation, replace);
        await restart();
        assert.deepEqual(await phone.controllerChallenge(id), receipt);
        await assert.rejects(phone.confirmControllerChallenge(id, code, token), { status: 404 });
        console.log('PASS: concurrent confirmation, lost response, one replacement, revoked offer blocked and PC rights retained');

        await nextWindow();
        const unlink = await phone.requestControllerChallenge({ purpose: 'unlink', target_id: receipt.controller_id });
        assert.equal(unlink.controller_token, null);
        let replacedAlias;
        if (diagnostics) {
            await diagnostics.missingPhone(originalAlias);
            replacedAlias = (await ownerAccount()).phones[0].phone;
            const preview = await diagnostics.phoneImpact(replacedAlias);
            assert.deepEqual(preview.remaining_phones, []);
            assert.ok(!JSON.stringify(preview).includes(unlink.challenge_id));
            assert.equal((await phone.controllerChallenge(unlink.challenge_id)).confirmed, false);
        }
        await phone.confirmControllerChallenge(unlink.challenge_id, codes.get(unlink.challenge_id), null);
        const empty = await phone.controllers(token);
        assert.ok(empty.registered_before && empty.controllers.length === 0);
        await assert.rejects(phone.previewAccess(await issue()), { status: 403 });
        await assert.rejects(phone.previewAccess(await issue(), token), { status: 403 });
        assert.equal((await phone.devices()).devices[0].id, device_id);
        if (diagnostics) {
            await diagnostics.missingPhone(replacedAlias);
            const account = await ownerAccount();
            assert.deepEqual(account.phones, []);
            const impact = await diagnostics.accountImpact(account.account);
            assert.deepEqual(impact.phones, []);
            assert.deepEqual(impact.owned.map(pc => pc.device_id), [device_id]);
            assert.deepEqual(impact.preserved, { commands: 2, request_keys: 2 });
        }
        await nextWindow();
        const back = await phone.requestControllerChallenge({ purpose: 'register', name: 'New phone' });
        await phone.confirmControllerChallenge(back.challenge_id, codes.get(back.challenge_id), back.controller_token);
        assert.ok((await phone.controllers(back.controller_token)).current_id);
        assert.equal((await phone.controllers(token)).current_id, null);
        assert.equal((await phone.previewAccess(await issue(), back.controller_token)).intent, 'owner');
        await waitFor(() => notices.has(back.challenge_id), 'new phone notice');
        assert.equal(notices.size, 2);
        assert.equal(deliveries.get(id), 1);
        assert.equal(deliveries.get(back.challenge_id), 1);
        console.log('PASS: last unlink, QR bypass refused, re-registration, durable notifications');
        if (diagnostics) {
            const kept = (await ownerAccount()).phones[0].phone;
            assert.notEqual(kept, replacedAlias);
            await nextWindow();
            const extra = await owner.requestControllerChallenge({ purpose: 'register', name: 'New phone' });
            await owner.confirmControllerChallenge(extra.challenge_id, codes.get(extra.challenge_id), extra.controller_token);
            const before = await ownerAccount();
            assert.equal(before.phones.length, 2);
            const impact = await diagnostics.accountImpact(before.account);
            assert.deepEqual(impact.phones, before.phones.map(p => p.phone));
            assert.deepEqual(impact.owned[0].members.map(m => m.application_id), [access]);
            assert.deepEqual(impact.account_history, { commands: 2, request_keys: 2, review_commands: [] });
            for (const value of [key, a, b, extra.controller_token, extra.challenge_id, 'New phone', receipt.controller_id]) {
                assert.ok(!JSON.stringify(impact).includes(value));
            }
            console.log('PASS: account preview follows zero and two phones, preserving PC and member registration');
            const added = before.phones.find(p => p.phone !== kept).phone;
            for (const [target, remaining] of [[kept, added], [added, kept]]) {
                const preview = await diagnostics.phoneImpact(target);
                assert.deepEqual(preview.remaining_phones, [remaining]);
                assert.equal(preview.account, before.account);
                assert.deepEqual(preview.devices.map(pc => [pc.device_id, pc.role]), [[device_id, 'owner']]);
                assert.deepEqual(preview.account_history, { commands: 2, request_keys: 2, review_commands: [] });
                assert.ok(preview.otp_configured && !JSON.stringify(preview).includes('New phone'));
            }
            assert.deepEqual(await ownerAccount(), before);
            assert.ok((await owner.controllers(extra.controller_token)).current_id);
            assert.ok((await phone.controllers(back.controller_token)).current_id);
            assert.ok((await member.controllers(b)).current_id);
            console.log('PASS: phone preview before verification, retired aliases, OTP re-enrollment and two intact phones');
            await diagnostics.phoneTrial({
                owner, phone, member, device: device_id, agent: credential, pending, restart, nextWindow, ownerAccount, issue,
                kept, added, key, memberToken: b, keptToken: back.controller_token, extraToken: extra.controller_token,
                async enroll(operation, client = owner) {
                    const challenge = await client.requestControllerChallenge({ ...operation, name: 'New phone' });
                    const { challenge_id: id, controller_token: token } = challenge;
                    await client.confirmControllerChallenge(id, codes.get(id), token);
                    await waitFor(() => notices.has(id), 'registration notice');
                    return token;
                },
            });
        }
    }
    async function replacePhone(client, current, phone = client) {
        const { current_id } = await client.controllers(current);
        assert.ok(current_id);
        const { challenge_id, controller_token } = await phone.requestControllerChallenge({
            purpose: 'replace', target_id: current_id, name: 'Virtual phone',
        });
        const code = codes.get(challenge_id);
        codes.delete(challenge_id);
        try {
            await phone.confirmControllerChallenge(challenge_id, code, controller_token);
        } catch (error) {
            // A lost confirmation can leave the original credential revoked.
            if (!(await phone.controllerChallenge(challenge_id)).confirmed) throw error;
        }
        return controller_token;
    }
    return { check, receive, recipient, replacePhone, newOwnerSession };
}
