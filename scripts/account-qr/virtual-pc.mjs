import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { waitFor } from '../processes.mjs';
import { agentSocket, pcRequest } from './shared-pc.mjs';

const actions = new Map([
    ['open', 'launcher.open'],
    ['minimize', 'launcher.minimize'],
    ['maximize', 'launcher.maximize'],
    ['launcher_status', 'launcher.status'],
    ['device_status', 'device.status'],
]);

const conditionSteps = new Map([
    ['lock', ['locked', true]], ['unlock', ['locked', false]],
    ['occupy', ['occupied', true]], ['release', ['occupied', false]],
    ['delay_results', ['delay_ms', 10_000]], ['immediate_results', ['delay_ms', 0]],
]);

function virtualAgent(origin, credential, device) {
    const journal = new Map();
    const conditions = { locked: false, occupied: false, delay_ms: 0 };
    let socket, heartbeat, samples, reconnect, offered;
    let launcher = 'tray';
    let monitor = 'connected', monitorAt = 0;
    function send(frame) {
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    }
    function finish(command_id, entry) {
        // A reconnect during the delay must not flush a result before its original timer.
        if (entry.result && !entry.timer && !entry.acknowledged) {
            send({ type: 'finished', command_id, result: entry.result });
        }
    }
    function observeMonitor() {
        // The server ignores equal timestamps, even if a periodic sample raced a switch.
        monitorAt = Math.max(Date.now(), monitorAt + 1);
        send({ type: 'monitor_status', state: monitor, observed_at_ms: monitorAt });
    }
    function observe() {
        send({ type: 'launcher_status', state: launcher, observed_at_ms: Date.now() });
        observeMonitor();
    }
    function execute(action) {
        const observed = kind => ({ kind, observed_at_ms: Date.now() });
        // Keep the two probes available to verify that a blocked control changed nothing.
        if (action === 'launcher.status') return observed('window_' + launcher);
        if (action === 'device.status') return observed('device_' + monitor);
        // A blocked control has no observation timestamp, even when the PC is reporting samples.
        if (conditions.locked) return { kind: 'session_locked' };
        if (conditions.occupied) return { kind: 'simulator_busy' };
        switch (action) {
            case 'launcher.open': launcher = 'normal'; return observed('window_visible');
            case 'launcher.minimize': launcher = 'minimized'; return observed('window_minimized');
            case 'launcher.maximize': launcher = 'maximized'; return observed('window_maximized');
            default: throw new Error('Unsupported virtual command');
        }
    }
    // The socket Offer and the app response can arrive in either order.
    // Match both fields before accepting a Start in this session.
    function receive() {
        if (!offered || offered.received) return;
        const entry = journal.get(offered.command_id);
        if (!entry || entry.action !== offered.action || entry.result) return;
        offered.received = true;
        send({ type: 'received', command_id: offered.command_id });
    }
    function clearSession() {
        clearInterval(heartbeat);
        clearInterval(samples);
        offered = undefined;
    }
    function connect() {
        const ws = socket = agentSocket(origin, credential, device, 4);
        ws.on('open', () => {
            if (socket !== ws) return;
            send({ type: 'hello', mode: 'launcher', version: 4 });
            for (const [command_id, entry] of journal) finish(command_id, entry);
            observe();
            samples = setInterval(observe, 10000);
            heartbeat = setInterval(() => send({ type: 'heartbeat' }), 20000);
        });
        ws.on('close', () => {
            if (socket !== ws) return;
            clearSession();
            reconnect = setTimeout(connect, 1000);
        });
        ws.on('error', () => ws.terminate());
        ws.on('message', data => {
            if (socket !== ws) return;
            const frame = JSON.parse(data);
            const { type, command_id } = frame;
            const entry = journal.get(command_id);
            if (type === 'offer' && !entry?.result) {
                offered = { command_id, action: frame.action, received: false };
                receive();
            } else if (type === 'start' && offered?.received && offered.command_id === command_id && !entry.result) {
                const now = Date.now();
                if (!(frame.remaining_ms > 0 && now < frame.start_by_ms)) return ws.terminate();
                offered = undefined;
                entry.starts++;
                send({ type: 'started', command_id });
                entry.result = execute(entry.action);
                observe();
                if (conditions.delay_ms) {
                    entry.timer = setTimeout(() => {
                        entry.timer = undefined;
                        finish(command_id, entry);
                    }, conditions.delay_ms);
                } else finish(command_id, entry);
            } else if (type === 'result_ack' && entry?.result) {
                entry.acknowledged = true;
            }
        });
    }
    connect();
    return {
        conditions,
        setMonitor(state) {
            if (monitor === state) return false;
            monitor = state;
            observeMonitor();
            return true;
        },
        accept({ id, action }) {
            const existing = journal.get(id);
            if (existing && existing.action !== action) throw new Error('Command action changed');
            if (!existing) journal.set(id, { action, starts: 0, acknowledged: false });
            receive();
            return journal.get(id);
        },
        get connected() { return socket?.readyState === WebSocket.OPEN; },
        connect,
        disconnect() {
            // Detach before close so the old session cannot reconnect or clear
            // the next heartbeat. Keep observations and deduplication records.
            clearTimeout(reconnect);
            for (const entry of journal.values()) clearTimeout(entry.timer);
            clearSession();
            const previous = socket;
            socket = undefined;
            previous?.terminate();
        },
    };
}

export async function createVirtualTrial({ origin, app, other, mail }) {
    if (!/^https:\/\/localhost:\d+$/.test(origin)) throw new Error('Local trial only');
    const owner = createLinkClient(origin, () => app);
    const member = createLinkClient(origin, () => other);
    await Promise.all([owner.devices(), member.devices()]);
    let snapshot, agent, device, ticket, phone, intent, offline;
    let memberSnapshot, memberPhone, sharing;
    let credential = randomBytes(32).toString('hex');
    let revision = randomUUID(), busy = false, resetPending = false, memberRotated = false;
    const stop = owner.subscribe(value => { snapshot = value; }, state => {
        if (state !== 'live') snapshot = undefined;
    });
    const stopMember = member.subscribe(value => { memberSnapshot = value; }, state => {
        if (state !== 'live') memberSnapshot = undefined;
    });
    const pc = (path, body, status) => pcRequest(origin, (device ? 'Bearer ' : 'LinkSetup ') + credential, path, body, status);
    const ownerDevice = () => snapshot?.devices.find(d => d.id === device && d.role === 'owner');
    const online = () => !!agent?.connected && ownerDevice()?.online === true;
    const ready = () => online() && ownerDevice().launcher && ownerDevice().monitor;
    const sender = () => intent.requester === 'member' ? [member, memberPhone] : [owner, phone];
    const observed = id => (intent.requester === 'member' ? memberSnapshot : snapshot)
        ?.recent_commands.find(c => c.id === id && c.device_id === device);
    const shared = () => sharing?.phase === 'pending' || sharing?.phase === 'approved';
    const visible = view => view.devices.some(d => d.id === device) ||
        view.recent_commands.some(c => c.device_id === device);
    // A disconnected subscription is never evidence that access was removed.
    function subscribed() {
        return memberSnapshot && visible(memberSnapshot);
    }
    function report() {
        if (!busy && ticket && Date.now() >= ticket.expires) {
            ticket = undefined;
            revision = randomUUID();
        }
        const pc = online() ? ownerDevice() : undefined;
        return {
            revision, busy, online: !!pc, submitted: !!intent, reset_pending: resetPending,
            conditions: agent?.conditions, requester: intent?.requester,
            member: sharing && { phase: sharing.phase, subscribed: subscribed(), blocked: sharing.blocked },
            launcher: pc?.launcher?.state, monitor: pc?.monitor?.state, action: intent?.action,
            phase: device ? 'registered' : ticket?.claim ? 'pending' : ticket ? 'issued' : 'empty',
            expires_at_ms: ticket?.expires, device_id: device,
            starts: intent?.entry?.starts ?? 0, acknowledged: intent?.entry?.acknowledged ?? false,
            retried_while_running: !!intent?.retriedWhileRunning,
            http: intent?.http, subscription: intent?.id && observed(intent.id), offline,
        };
    }
    async function apply() {
        const preview = await owner.previewAccess(ticket.qr, phone, 'Virtual phone');
        if (preview.intent !== 'claim' || preview.device_id !== null) throw new Error('Expected first claim');
        ticket.phone = preview.controller_token ?? phone;
        const response = await owner.requestAccess(ticket.qr, ticket.phone);
        const pending = await pc();
        if (response.state !== 'awaiting_pc' || !pending.claim_id || pending.applicant_hint !== 'on****@example.com') {
            throw new Error('Unexpected applicant');
        }
        ticket.claim = pending.claim_id;
    }
    async function approve() {
        // Recover an approval whose reply was lost without issuing another QR.
        const current = await pc();
        if (!current.device_id && current.claim_id !== ticket.claim) throw new Error('Applicant changed');
        const registered = current.device_id ? current : await pc('/confirm', { claim_id: ticket.claim });
        if (!registered.device_id || registered.owner_hint !== 'on****@example.com') throw new Error('Unexpected owner');
        device = registered.device_id;
        phone = ticket.phone;
        ticket = undefined;
        agent = virtualAgent(origin, credential, device);
        await waitFor(ready, 'virtual Agent and initial Owner observations', 3000);
    }
    function matchingAccess(id) {
        const request = memberSnapshot?.access.find(r => r.device_id === device && !r.can_manage);
        if (!request || (id && request.id !== id)) return;
        const managing = snapshot?.access.find(r => r.device_id === device && r.can_manage && r.id === request?.id);
        if (managing && managing.applicant_hint === 'tw****@example.com' &&
            request.approved === managing.approved) return request;
    }
    async function confirmChange(send, confirmed) {
        // A lost app response can follow a committed change. Never submit it twice.
        try { await send(); } catch (error) {
            if (error.status) throw error;
            await waitFor(confirmed, 'committed Member change after lost reply', 3000);
        }
    }
    async function applyMember() {
        const { qr } = await pc('/qr', { name: 'Virtual PC', device_id: device });
        const preview = await member.previewAccess(qr, memberPhone, 'Virtual member phone');
        if (preview.intent !== 'request' || preview.device_id !== device || preview.owner_hint !== 'on****@example.com') {
            throw new Error('Unexpected shared registration');
        }
        const token = preview.controller_token ?? memberPhone;
        const pending = () => matchingAccess()?.approved === false && subscribed() === false;
        await confirmChange(() => member.requestAccess(qr, token), pending);
        // Preview credentials are provisional until the application is accepted.
        memberPhone = token;
        sharing = { phase: 'pending' };
        await waitFor(pending, 'pending on both apps', 3000);
        sharing.id = matchingAccess().id;
    }
    async function decideMember(decision) {
        const request = matchingAccess(sharing.id);
        if (!request || request.approved !== (decision === 'revoke')) return 409;
        const confirmed = decision === 'approve'
            ? () => matchingAccess(request.id)?.approved && memberSnapshot.devices.some(d =>
                d.id === device && d.role === 'member' && d.online)
            : () => snapshot && memberSnapshot && !snapshot.access.some(r => r.id === request.id) &&
                !memberSnapshot.access.some(r => r.id === request.id) && subscribed() === false;
        await confirmChange(() => owner.decideAccess(request.id, decision, phone), confirmed);
        sharing.phase = { approve: 'approved', reject: 'rejected', revoke: 'revoked' }[decision];
        sharing.id = request.id;
        sharing.blocked = undefined;
        // Keep only the private evidence needed to test the old key, never retry it as Owner.
        if (decision === 'revoke' && intent?.requester === 'member') intent = undefined;
        await waitFor(confirmed, 'Member decision on both apps', 3000);
        return 200;
    }
    async function checkMemberBlocked() {
        async function denied(request) {
            try { await request; } catch (error) {
                if (error.status === 404 && error.code === 'not_found') return;
                throw error;
            }
            throw new Error('Unexpected Member access');
        }
        sharing.blocked = undefined;
        if (visible(await member.devices())) throw new Error('Member can still see this PC');
        await denied(member.openLauncher(device, randomUUID(), memberPhone));
        if (sharing.saved) {
            await denied(member.command(sharing.saved.id, memberPhone));
            await denied(member.openLauncher(device, sharing.saved.key, memberPhone));
        }
        if (subscribed() !== false) throw new Error('Missing removal from Member subscription');
        sharing.blocked = sharing.saved ? 'new_and_saved' : 'new';
    }
    async function changeMember(step) {
        const phase = sharing?.phase;
        if (step === 'member_apply' && !shared()) {
            await applyMember();
        } else if (phase === 'pending' && (step === 'member_approve' || step === 'member_reject')) {
            return decideMember(step === 'member_approve' ? 'approve' : 'reject');
        } else if (step === 'member_revoke' && phase === 'approved') {
            return decideMember('revoke');
        } else if (step === 'member_open' && phase === 'approved' && matchingAccess(sharing.id)?.approved) {
            await submit('launcher.open', 'member');
        } else if (step === 'member_check' && sharing && phase !== 'approved' && subscribed() === false) {
            await checkMemberBlocked();
        } else return 409;
        return 200;
    }
    async function checkOffline(retry) {
        if (retry) {
            offline.replayed = false;
            const [client, token] = sender();
            const previous = await client.sendCommand(device, intent.action, intent.requestKey, token);
            if (!isDeepStrictEqual(previous, intent.http)) throw new Error('Offline retry changed the result');
            offline.replayed = true;
            return;
        }
        // The rejection probe must never consume or replace the real intent's key.
        offline.rejected = false;
        try {
            await owner.openLauncher(device, randomUUID(), phone);
        } catch (error) {
            if (error.status !== 409 || error.code !== 'device_offline') throw error;
            offline.rejected = true;
            return;
        }
        throw new Error('Offline command accepted');
    }
    async function submit(action, requester = 'owner') {
        // Keep the key even if the app loses the response to this new intent.
        const previous = intent;
        if (action) intent = { action, requester, requestKey: randomUUID() };
        const [client, token] = sender();
        let submitted;
        try {
            submitted = await client.sendCommand(device, intent.action, intent.requestKey, token);
        } catch (error) {
            // A definite admission rejection did not create a command.
            if (action && error.status >= 400 && error.status < 500) intent = previous;
            throw error;
        }
        if (submitted.device_id !== device || submitted.action !== intent.action ||
            (intent.id && submitted.id !== intent.id)) throw new Error('Unexpected command');
        if (intent.entry?.acknowledged && ['succeeded', 'failed'].includes(intent.http?.state) &&
            !isDeepStrictEqual(submitted, intent.http)) {
            throw new Error('Retry changed the saved result');
        }
        if (intent.id && submitted.state === 'running') intent.retriedWhileRunning = true;
        intent.id = submitted.id;
        if (client === member) sharing.saved = { id: intent.id, key: intent.requestKey };
        intent.entry = agent.accept(submitted);
        try {
            await waitFor(() => {
                const result = observed(submitted.id);
                // Release the admin request while Finished is held so the same key can be retried.
                if (intent.entry.timer && result?.state === 'running') return true;
                // An Agent failure is journaled and acknowledged just like a success.
                return result?.outcome && (!intent.entry.starts || intent.entry.acknowledged);
            }, 'delayed start or result and ack', 3000);
        } finally {
            intent.http = await client.command(submitted.id, token);
        }
    }
    async function refreshResult() {
        // Fetch the final HTTP evidence on the next status read, even if no one retried.
        if (busy || !intent?.entry?.acknowledged || ['succeeded', 'failed'].includes(intent.http?.state)) return;
        const before = revision;
        const [client, token] = sender();
        const saved = await client.command(intent.id, token);
        if (busy || before !== revision) return;
        intent.http = saved;
        revision = randomUUID();
    }
    async function privateRegistration() {
        const impact = await owner.previewUnlink(device, phone);
        if (impact.member_count || impact.pending_count) throw new Error('Not a private PC');
        return impact.confirmation_id;
    }
    async function reset() {
        // Each phone replacement and the unlink commit separately. Resume at the first unfinished step.
        if (!resetPending) {
            await privateRegistration();
            phone = await mail.replacePhone(owner, phone);
            resetPending = true;
        }
        if (memberPhone && !memberRotated) {
            memberPhone = await mail.replacePhone(member, memberPhone);
            memberRotated = true;
        }
        const current = await pc();
        if (current.device_id) {
            if (current.device_id !== device) throw new Error('Registration changed');
            await owner.unlinkDevice(device, await privateRegistration(), phone);
        }
        agent.disconnect();
        credential = randomBytes(32).toString('hex');
        agent = device = intent = offline = sharing = undefined;
        resetPending = memberRotated = false;
    }
    async function change(input) {
        const current = report();
        if (busy || input.revision !== revision) return 409;
        const { step } = input;
        if (resetPending && step !== 'reset') return 409;
        const idle = !intent || (current.acknowledged && current.http?.state === 'succeeded') ||
            ((!current.starts || current.acknowledged) && ['failed', 'expired'].includes(current.http?.state));
        busy = true;
        try {
            if (step === 'issue' && !device && !ticket) {
                const now = Date.now();
                const { qr, expires_in } = await pc('/qr', { name: 'Virtual PC', device_id: null });
                ticket = { qr, expires: now + expires_in * 1000 };
            } else if (step === 'cancel' && ticket) {
                await pc('/cancel', { qr: ticket.qr }, 204);
                ticket = undefined;
            } else if (step === 'apply' && current.phase === 'issued') {
                await apply();
            } else if (step === 'approve' && current.phase === 'pending') {
                await approve();
            } else if (current.online && idle && step.startsWith('member_')) {
                return await changeMember(step);
            } else if (step === 'disconnect' && current.online && idle) {
                agent.disconnect();
                offline = { rejected: false, replayed: false };
                await waitFor(() => ownerDevice()?.online === false, 'offline Owner snapshot', 3000);
            } else if (step === 'reconnect' && offline) {
                offline = undefined;
                agent.connect();
                await waitFor(ready, 'reconnected Agent and fresh Owner observations', 3000);
            } else if (offline && (step === 'offline_open' || (step === 'retry' && intent))) {
                if (ownerDevice()?.online !== false) return 409;
                await checkOffline(step === 'retry');
            } else if (current.online && idle && conditionSteps.has(step)) {
                const [field, value] = conditionSteps.get(step);
                if (agent.conditions[field] === value) return 409;
                agent.conditions[field] = value;
            } else if (current.online && idle && (step === 'disconnect_monitor' || step === 'reconnect_monitor')) {
                const state = step === 'disconnect_monitor' ? 'disconnected' : 'connected';
                if (!current.monitor || current.monitor === state || !agent.setMonitor(state)) return 409;
                await waitFor(() => online() && ownerDevice().monitor?.state === state, 'Owner monitor update', 3000);
            } else if (current.online && idle && actions.has(step)) {
                await submit(actions.get(step));
            } else if (step === 'retry' && intent) {
                await submit();
            } else if (step === 'reset' && device && idle && !shared()) {
                await reset();
            } else return 409;
            return 200;
        } finally {
            revision = randomUUID();
            busy = false;
        }
    }
    async function handle(req, res) {
        try {
            if (req.method === 'POST') {
                const chunks = [];
                let length = 0;
                for await (const part of req) {
                    length += part.length;
                    if (length > 512) return res.writeHead(413).end();
                    chunks.push(part);
                }
                const status = await change(JSON.parse(Buffer.concat(chunks)));
                if (status !== 200) return res.writeHead(status).end();
            } else if (req.method === 'GET') await refreshResult();
            else return res.writeHead(405).end();
            res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(report()));
        } catch (error) {
            res.writeHead(error.status === 429 ? 429 : error.status === 404 ? 409 : 503).end();
        }
    }
    return {
        handle,
        close() { stop(); stopMember(); agent?.disconnect(); },
        // In-process regression checks only. The HTTP handler serializes report().
        credentials: () => ({ credential, phone: ticket?.phone ?? phone, qr: ticket?.qr, claim: ticket?.claim,
            memberPhone, memberKey: sharing?.saved?.key, requestKey: intent?.requestKey }),
    };
}
