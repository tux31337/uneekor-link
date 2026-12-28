// Called only by the loopback Agent in verify-refine.mjs. The Python parent owns the two WPF pipes.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { waitFor } from '../processes.mjs';
import { mobileInstall } from './mobile-install.mjs';

const require = createRequire(new URL('../../../uneekor-mobileapp/package.json', import.meta.url));
const { load } = require('./scripts/tests/lib/connection-test-harness.cjs');
const { hookRuntime } = require('./scripts/tests/lib/hook-runtime.cjs');

function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.children), ...elements(node.props.trailing)] : [];
}

// Use the app's real button, confirmation, two hooks and HTTP client. Only the native views are placeholders.
export function pcScreen(runtime, mobile, actions, productId) {
    const react = { ...runtime.react, useReducer: (_, initial) => runtime.react.useState(initial) };
    const snapshots = load('src/data/link/link-snapshot.ts', {});
    const manage = load('src/features/agent/model/pc-manage.ts', {});
    const hooks = { react, '@/data/client/link-error': load('src/data/client/link-error.ts', {}) };
    const install = load('src/features/agent/use-game-install.ts', {
        ...hooks, 'expo-crypto': { randomUUID }, '@/utils/auth-utils': { getAuthGeneration: () => 1 },
        '@/data/link/game-install': mobile, '@/data/link/software-policy': load('src/data/link/software-policy.ts', {}),
    });
    const software = load('src/features/agent/use-pc-software.ts', {
        ...hooks, '@/data/link/link-snapshot': snapshots, '@/data/link/link-actions': actions,
        '@/data/link/command-follow': load('src/data/link/command-follow.ts', { './link-snapshot': snapshots }),
        './model/pc-manage': manage,
    });
    const views = {
        react, 'react/jsx-runtime': require('react/jsx-runtime'),
        'react-native': { View: 'View', ActivityIndicator: 'ActivityIndicator' },
        'react-i18next': { useTranslation: () => ({ t: key => key, i18n: { language: 'ko' } }) },
        '@/data/link/game-install': mobile,
        '../model/command-message': load('src/features/agent/model/command-message.ts', {}),
        ...Object.fromEntries(['app-button', 'app-text', 'dialog', 'icon-button', 'list-row', 'section-header', 'status-dot']
            .map(name => ['@/ui/' + name, name])),
    };
    const rows = load('src/features/agent/components/game-install.tsx', {
        ...views, '@/data/link/software-policy': load('src/data/link/software-policy.ts', {}),
        '@/ui/tokens': load('src/ui/tokens.ts', {}),
    });
    const { default: Screen } = load('src/features/agent/components/pc-software.tsx', {
        ...views, 'expo-router/react-navigation': { useIsFocused: () => true },
        '../model/pc-manage': manage, '../use-game-install': install, '../use-pc-software': software,
        './game-install': rows, './command-note': 'Note',
    });
    return (props) => {
        let nodes;
        runtime.render(() => { nodes = elements(Screen(props)); });
        const row = nodes.find(item => item.type === rows.default && item.props.product === productId)?.props;
        const contents = row ? elements(rows.default(row)) : [];
        return {
            transfer: row?.transfer,
            game: row?.software,
            contents,
            button: contents.find(item => item.props.label === 'pc.install-play')?.props,
            dialog: nodes.find(item => item.type === 'dialog' && item.props.visible)?.props,
        };
    };
}

// Reconnect with the app's own protocol negotiation, subscription parser and retry timer.
export function appSubscription(origin, mobile) {
    const { createLinkSocket } = load('src/data/link/link-socket.ts', {
        './link-snapshot': load('src/data/link/link-snapshot.ts', {}),
    });
    const { LINK_ENDPOINTS } = load('src/data/client/link-endpoints.ts', {});
    let socket, snapshot, status;
    const connection = createLinkSocket({
        async readLogin() {
            await mobile.devices(true);
            return mobile.readLinkLogin();
        },
        openSocket() {
            const url = new URL(LINK_ENDPOINTS.EVENTS, origin);
            url.protocol = 'wss:';
            url.searchParams.set('version', mobile.linkProtocol());
            socket = new WebSocket(url);
            return socket;
        },
        onSnapshot(value) { snapshot = value; },
        onStatus(value) { status = value; },
    });
    connection.start();
    return {
        get snapshot() { return snapshot; },
        get live() { return status === 'live'; },
        async disconnect() {
            assert.equal(status, 'live');
            socket.close();
            await waitFor(() => status === 'retrying', 'lost app subscription', 3000);
        },
        stop: connection.stop,
    };
}

export async function verifyInstallPlay({ origin, account, phone, id, ws, send, instance, ask, advance, reconnect, sync,
    productId, action: operation, release, version }) {
    const launch = productId + '.start';
    const mobile = mobileInstall(origin, () => ({ owner: account, token: phone }));
    const app = appSubscription(origin, mobile);
    const runtime = hookRuntime();
    const submissions = [], starts = [], frames = [];
    let holdRead, screens;
    const sendLinkCommand = (device_id, action) => mobile.sendCommand({ device_id, action, request_key: randomUUID() }, phone);
    const screen = pcScreen(runtime, {
        ...mobile, async gameInstall(device, request, download) {
            if (request) submissions.push(request);
            const hold = !request && holdRead;
            holdRead = undefined;
            const response = await mobile.gameInstall(device, request, download);
            if (hold) await hold(response);
            return response;
        },
    }, { sendLinkCommand, fetchSoftwareCommand: key => mobile.command(key, phone) }, productId);
    const device = () => app.snapshot?.devices.find(item => item.id === id);
    const render = () => screen({
        device: device(), snapshot: app.snapshot, controllerId: account.client_id, live: app.live, busy: false,
        startCommand: null, startMessage: null, onStart(action) {
            assert.equal(action, launch);
            starts.push(sendLinkCommand(id, action));
        },
    });
    const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const replies = lines[Symbol.asyncIterator]();
    const capture = data => {
        const frame = JSON.parse(data);
        if (['offer', 'start', 'result_ack'].includes(frame.type)) frames.push(frame);
    };
    ws.on('message', capture);
    async function announce() {
        const software_revision = randomUUID();
        send({ type: 'launcher_status', state: 'normal', observed_at_ms: Date.now(),
            control: { allow_launch: true, installed: true, instance, software_revision, game_start: true } });
        await waitFor(() => device()?.launcher?.control?.software_revision === software_revision, 'launcher revision');
    }
    async function perform(action) {
        const offer = await waitFor(() => frames.shift(), action, 12000);
        assert.equal(offer.type, 'offer');
        assert.equal(offer.action, action);
        const { command_id, software } = offer;
        assert.equal(software.revision, device().launcher.control.software_revision);
        if (action === launch) assert.equal(software.instance, instance);
        send({ type: 'received', command_id });
        const start = await waitFor(() => frames.shift(), 'start');
        assert.equal(start.type, 'start');
        assert.equal(start.command_id, command_id);
        assert.ok(start.remaining_ms > 0);
        send({ type: 'started', command_id });
        process.stdout.write(JSON.stringify({ action, command_id, ...software }) + '\n');
        const reply = await replies.next();
        assert.ok(!reply.done, 'The WPF probe closed before returning ' + action);
        const result = JSON.parse(reply.value);
        result.observed_at_ms = Date.now();
        send({ type: 'finished', command_id, result });
        assert.deepEqual(await waitFor(() => frames.shift(), 'ack'), { type: 'result_ack', command_id });
        await waitFor(() => app.snapshot.recent_commands.some(c => c.id === command_id && c.outcome === result.kind), result.kind);
        return command_id;
    }
    async function step(phase) {
        advance(phase);
        render().transfer.send();
        await waitFor(() => render().transfer.data?.job?.phase === phase, phase, 5000);
        await screens?.check();
    }
    async function reconnectTransfer(interrupt) {
        const before = render().transfer.data.job;
        assert.equal(before.phase, 'downloading');
        const count = submissions.length;
        await app.disconnect();
        assert.equal(render().transfer, undefined);
        interrupt();
        await waitFor(() => app.live, 'app resubscribed during transfer', 5000);
        const restored = await waitFor(() => render().transfer?.data?.job, 'interrupted job after reconnect', 5000);
        assert.deepEqual(restored, { ...before, seq: before.seq + 1, phase: 'interrupted' });
        await perform('software.status');
        assert.equal(submissions.length, count);
        assert.equal(starts.length, 0);
    }
    async function recover(jobId) {
        const installing = render().transfer.data.job;
        assert.equal(installing.job_id, jobId);
        assert.equal(installing.starts, 1);
        let delayed;
        const release = Promise.withResolvers();
        holdRead = result => {
            delayed = result.job;
            return release.promise;
        };
        render().transfer.send();
        assert.deepEqual(await waitFor(() => delayed, 'held installing response', 5000), installing);
        await app.disconnect();
        assert.equal(render().transfer, undefined);
        advance('checking');
        await waitFor(() => app.live, 'app resubscribed', 5000);
        const restored = await waitFor(() => render().transfer?.data?.job, 'automatic GET after reconnect', 5000);
        assert.deepEqual(restored, { ...installing, seq: installing.seq + 1, phase: 'checking' });
        release.resolve();
        await new Promise(resolve => setImmediate(resolve));
        const { transfer, contents } = render();
        assert.equal(transfer.data.job, restored);
        assert.equal(transfer.playJob, undefined);
        assert.equal(transfer.canceledPlayJob, jobId);
        assert.ok(contents.some(item => item.props.children === 'pc.install-play-canceled'));
        assert.ok(!contents.some(item => item.props.children === 'pc.install-play-hint'));
        assert.equal(submissions.length, 1);
        assert.equal(starts.length, 0);
    }
    try {
        if (sync) {
            const { transferScreens } = await import('./verify-transfer-sync.mjs');
            screens = await transferScreens(sync, render, advance, ask, submissions, productId, operation);
        }
        send({ type: 'monitor_status', state: 'connected', observed_at_ms: Date.now() });
        await announce();
        assert.ok(device().game_download && device().supported_actions.includes(launch));
        assert.equal(device().monitor.state, 'connected');
        render();
        await perform('software.status');
        await waitFor(() => render().button?.disabled === false, 'install and play button', 5000);
        assert.equal(render().game.reason, operation === 'setup' ? 'not_installed' : 'update_required');
        await screens?.exercise(reconnectTransfer);
        const previous = submissions.length;
        render().button.onPress();
        const confirm = render().dialog.primary;
        confirm.onPress();
        confirm.onPress();
        const jobId = await waitFor(() => render().transfer.playJob, operation + ' accepted', 5000);
        assert.equal(render().transfer.playProduct, productId);
        assert.equal(submissions.length, previous + 1);
        const request = submissions[previous];
        assert.equal(request.action, operation);
        assert.equal(request.release_id, release);
        await step('verifying');
        assert.equal(await ask(request), true);
        assert.equal(await ask(request), false);
        await step('installing');
        if (reconnect) await recover(jobId);
        else await step('checking');
        assert.equal(starts.length, 0);
        // A fresh launcher revision can arrive while the app still shows "checking".
        // Even a ready response here must not stand in for the post-completion query.
        if (!reconnect) await announce();
        render();
        await perform('software.status');
        await waitFor(() => render().game?.state === 'ready', 'early product check', 5000);
        assert.equal(starts.length, 0);
        await step('completed');
        assert.equal(render().transfer.data.job.job_id, jobId);
        assert.equal(starts.length, 0);
        await perform('software.status');
        if (reconnect) {
            await waitFor(() => render().game?.state === 'ready', 'fresh product check after reconnect', 5000);
            const { transfer, contents } = render();
            assert.equal(transfer.data.job.starts, 1);
            assert.equal(transfer.data.job.version, version);
            assert.equal(transfer.playJob, undefined);
            assert.ok(contents.some(item => item.props.subtitle?.includes('pc.install-finished')));
            assert.equal(submissions.length, 1);
            assert.equal(starts.length, 0);
            assert.equal(app.snapshot.recent_commands.filter(c => c.action.endsWith('.start')).length, 0);
            assert.deepEqual(frames, []);
            console.error('PASS', release, 'subscription loss: same job, checking restored by GET, late reply ignored, one install, no start');
            return;
        }
        await waitFor(() => { render(); return starts.length; }, 'automatic ' + launch, 5000);
        const command = await starts[0];
        assert.equal(await perform(launch), command.id);
        const result = await mobile.command(command.id, phone);
        assert.equal(result.state, 'succeeded');
        assert.equal(result.outcome, productId + '_running');
        render();
        render();
        assert.equal(submissions.length, previous + 1);
        assert.equal(starts.length, 1);
        assert.equal(app.snapshot.recent_commands.filter(c => c.action.endsWith('.start')).length, 1);
        assert.deepEqual(frames, []);
        console.error('PASS', release, 'app → local server → simulated PC/WPF: double tap, one grant, fresh check, one start and notice,', result.outcome);
    } finally {
        runtime.unmount();
        app.stop();
        lines.close();
        ws.off('message', capture);
        await screens?.close();
    }
}
