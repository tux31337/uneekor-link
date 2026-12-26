// R7. Never connect to an installed Agent. Simulate launcher.open through the full WS exchange.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { account, localAssistant } from '../assistant-local.mjs';
import { cleanup, waitFor } from '../processes.mjs';
import { pcRequest } from './pc-request.mjs';

const seconds = process.argv.includes('--quick') ? 2 : 300;
const now = () => performance.now();
const p95 = (a) => a.sort((a, b) => a - b)[Math.ceil(a.length * 0.95) - 1];
let mock, socket, heartbeat;
const request = globalThis.fetch;
try {
    const { origin, server, mock: peer } = await localAssistant({ proxy: true });
    mock = peer;
    // Model a local reverse proxy with one phone for PC control and ten independent readers.
    const forwarded = { 'X-Forwarded-For': '192.0.2.100' };
    globalThis.fetch = (url, init) => {
        assert.equal(new URL(url).origin, origin);
        return request(url, { ...init, headers: { ...forwarded, ...init.headers } });
    };
    const client = createLinkClient(origin, () => account);
    const { agent_token } = await pcRequest(origin, null, '/enroll', {}, 201);
    const auth = 'Bearer ' + agent_token;
    const { qr } = await pcRequest(origin, auth, '/qr', { name: 'R7', device_id: null });
    const { controller_token } = await client.previewAccess(qr);
    await client.requestAccess(qr, controller_token);
    const { claim_id } = await pcRequest(origin, auth);
    const { device_id } = await pcRequest(origin, auth, '/confirm', { claim_id });
    socket = new WebSocket(origin.replace('http:', 'ws:') + '/v1/agent', {
        headers: { ...forwarded, Authorization: auth, 'Link-Device-Id': device_id },
    });
    const send = (frame) => socket.send(JSON.stringify(frame));
    let ack;
    socket.on('message', (data) => {
        const { type, command_id } = JSON.parse(data);
        if (type === 'offer') send({ type: 'received', command_id });
        if (type === 'start') {
            send({ type: 'started', command_id });
            send({ type: 'finished', command_id, result: { kind: 'window_visible', observed_at_ms: Date.now() } });
        }
        if (type === 'result_ack') ack(command_id);
    });
    await once(socket, 'open');
    send({ type: 'hello', mode: 'launcher', version: 4 });
    heartbeat = setInterval(() => send({ type: 'heartbeat' }), 15000);
    await waitFor(async () => (await client.devices()).devices[0]?.online, 'PC online');
    async function command() {
        const start = now();
        const reply = new Promise((resolve) => {
            ack = resolve;
        });
        const { id } = await client.openLauncher(device_id, randomUUID(), controller_token);
        let timer;
        try {
            assert.equal(
                await Promise.race([
                    reply,
                    new Promise((resolve) => {
                        timer = setTimeout(resolve, 5000);
                    }),
                ]),
                id,
            );
        } finally {
            clearTimeout(timer);
        }
        return now() - start;
    }
    async function read(i) {
        const start = now();
        const res = await fetch(origin + '/v1/assistant', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + account.access_token,
                'Client-Id': account.client_id,
                'X-Forwarded-For': '192.0.2.' + (1 + (i % 10)),
            },
            body: JSON.stringify({ message: '최근 일주일 드라이버 평균 캐리 알려줘', time_zone: 'Asia/Seoul' }),
        });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).args.period_days, 7);
        return now() - start;
    }
    await command();
    await read(0);
    let baseline;
    for (const rate of [0, 1, 5, 20]) {
        const start = now(),
            pc = [],
            assistant = [];
        const period = 1000 / (rate || 1);
        for (let i = 0; i < seconds * (rate || 1); ++i) {
            await wait(Math.max(0, start + i * period - now()));
            if (rate) assistant.push(read(i));
            if (i % (rate || 1) === 0) pc.push(wait(23).then(command));
        }
        await wait(Math.max(0, start + seconds * 1000 - now()));
        const pcMs = p95(await Promise.all(pc)),
            assistantMs = p95(await Promise.all(assistant)) ?? 0;
        baseline ??= pcMs;
        const increase = (pcMs / baseline - 1) * 100;
        assert.equal(server.child.exitCode, null);
        assert.equal(socket.readyState, WebSocket.OPEN);
        console.log(
            JSON.stringify({
                rate,
                seconds,
                commands: pc.length,
                reads: assistant.length,
                pcMs,
                assistantMs,
                increase,
            }),
        );
        if (seconds === 300 && (increase > 10 || assistantMs > 300)) process.exitCode = 1;
    }
} finally {
    globalThis.fetch = request;
    clearInterval(heartbeat);
    socket?.terminate();
    mock?.closeAllConnections();
    mock?.close();
    await cleanup();
}
