import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createConnection } from 'node:net';
import test from 'node:test';
import { compareSource, observe, observedAccess } from './lte.mjs';

const local = send => observe('python', ['-IBu', '-', '--test'], send);
const marker = nonce => 'HEAD /' + nonce + ' HTTP/1.0\r\n\r\n';

function sendMarker(port, payload, allowReset = false) {
    const socket = createConnection(port, '127.0.0.1');
    // Windows can reset a rejected connection before reading its FIN.
    if (allowReset) socket.on('error', error => assert.equal(error.code, 'ECONNRESET'));
    socket.end(payload);
    return socket;
}

async function readReceipt(port, nonce) {
    const socket = sendMarker(port, marker(nonce));
    let response = '';
    for await (const chunk of socket) response += chunk;
    const prefix = 'HTTP/1.0 204 No Content\r\nX-Link-Receipt: ';
    assert.ok(response.startsWith(prefix) && response.endsWith('\r\n\r\n'));
    return response.slice(prefix.length, -4);
}

async function closed(port) {
    assert.ok(port > 0);
    await assert.rejects(new Promise((resolve, reject) => {
        const socket = createConnection(port, '127.0.0.1', () => {
            socket.destroy();
            resolve();
        });
        socket.on('error', reject);
    }), { code: 'ECONNREFUSED' });
}

test('one matching marker returns the actual peer then closes the port', async () => {
    let used;
    const peer = await local((nonce, port) => {
        used = port;
        return readReceipt(port, nonce);
    });
    assert.equal(peer, '127.0.0.1');
    await closed(used);
});

test('a valid marker without the matching Android receipt cannot authorize a peer', async () => {
    await assert.rejects(local(async (nonce, port) => {
        await readReceipt(port, nonce);
        return '0'.repeat(64);
    }), /확인값 불일치/);
});

test('wrong nonce, extra bytes and incomplete input expire without a result', async () => {
    let used;
    await assert.rejects(local((nonce, port) => {
        used = port;
        sendMarker(port, marker('0'.repeat(64)), true);
        sendMarker(port, marker(nonce) + 'extra', true);
        sendMarker(port, marker(nonce).slice(0, -1), true);
        const stalled = createConnection(port, '127.0.0.1');
        stalled.on('error', () => {});
        return 'SENT';
    }), /시간 초과/);
    await closed(used);
});

test('a failed sender waits for cleanup without exposing error contents', async () => {
    let used;
    await assert.rejects(local((nonce, port) => {
        used = port;
        throw Error(nonce);
    }), { message: '일회성 수신 또는 전송 실패' });
    await closed(used);
});

test('only public mobile addresses yield a comparison, never raw IPs', () => {
    const compare = observed => compareSource('8.8.8.8', observed, '9.9.9.9', '1.1.1.1');
    assert.equal(compare('8.8.8.8'), '일치');
    assert.equal(compare('8.8.4.4'), '불일치');
    for (const value of ['127.0.0.1', '9.9.9.9', '1.1.1.1', '::1', '', 'TIMEOUT', '8.8.8.8/32']) {
        assert.throws(() => compare(value), /미확인/);
    }
});

test('only the newly observed public peer is leased and the lookup remains a consistency check', async () => {
    const checks = [];
    const result = await observedAccess('9.9.9.9', '8.8.8.8', '1.1.1.1', () => '204 401', {
        measure: async () => '8.8.4.4',
        check: ip => checks.push(ip),
        grant: (server, peer, run, verify) => {
            assert.equal(server, '9.9.9.9');
            assert.equal(peer, '8.8.4.4');
            verify(new Set(['1.1.1.1/32']));
            return run();
        },
    });
    assert.equal(result, '204 401');
    assert.deepEqual(checks, ['8.8.8.8', '8.8.8.8']);
});

test('invalid, stale or changed observations stop before opening with no lookup fallback', async () => {
    const attempt = overrides => observedAccess('9.9.9.9', '8.8.8.8', '1.1.1.1', assert.fail, {
        measure: async () => '8.8.4.4', check: () => {}, grant: assert.fail, ...overrides,
    });
    for (const ip of ['127.0.0.1', '9.9.9.9', '1.1.1.1', '']) {
        await assert.rejects(attempt({ measure: async () => ip }), /미확인/);
    }
    await assert.rejects(attempt({ check: () => { throw Error('network changed'); } }), /changed/);
    await assert.rejects(attempt({ grant: (_, __, run, verify) => {
        verify(new Set(['8.8.8.8/32']));
        run();
    } }), /관리망 변경/);
    let time = 0;
    await assert.rejects(attempt({ now: () => time, grant: (_, __, run, verify) => {
        time = 60001;
        verify();
        run();
    } }), /기한 만료/);
});

test('missing and unknown modes cannot fall through to a temporary firewall change', () => {
    for (const args of [[], ['--typo'], ['--compare', '--observed']]) {
        assert.throws(() => execFileSync(process.execPath, ['scripts/phone/lte.mjs', ...args], {
            windowsHide: true, stdio: 'pipe',
        }), error => error.status === 1 && error.stderr.toString().includes('사용법'));
    }
});
