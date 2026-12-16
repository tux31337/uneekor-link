import assert from 'node:assert/strict';
import test from 'node:test';
import { registerAndOpen, runController } from './controller.mjs';

function fixture(answers, saved = {}) {
    const calls = [];
    const log = [];
    const result = {
        id: 'command', device_id: 'first', state: 'succeeded', outcome: 'window_visible',
        observed_at_ms: 100, updated_at_ms: 110,
    };
    let publish;
    const phone = {
        async previewFirstPc(qr) {
            calls.push('preview');
            assert.equal(qr, 'private-qr');
            return { name: 'Studio', controller_token: 'private-controller' };
        },
        async confirmFirstPc(qr, token) {
            calls.push('confirm');
            assert.deepEqual([qr, token], ['private-qr', 'private-controller']);
            return { default_device_id: 'first' };
        },
        async controllerStatus(token) {
            assert.equal(token, 'private-controller');
            return { device_id: 'first' };
        },
        subscribe(callback) {
            publish = callback;
            callback({ devices: [{ id: 'first', online: true }], recent_commands: [] });
            return () => calls.push('stop');
        },
        async openLauncher(device, key, token) {
            calls.push('open');
            assert.deepEqual([device, token], ['first', 'private-controller']);
            assert.match(key, /^[0-9a-f-]{36}$/);
            publish({ recent_commands: [{ ...result, id: 'older' }, result] });
            return { id: result.id };
        },
        async command(id) {
            calls.push('lookup');
            assert.equal(id, result.id);
            return { ...result, ...saved };
        },
    };
    const run = () => registerAndOpen(phone, 'private-qr', async () => answers.shift(),
        AbortSignal.timeout(2000), line => log.push(line));
    return { calls, log, run };
}

test('do not start a real account test on an external origin', async () => {
    await assert.rejects(runController('https://example.org', null, null), /전용 로컬/);
});

test('require explicit consent for both registration and opening', async () => {
    for (const [answers, expected] of [
        [[''], ['preview']],
        [['register', ''], ['preview', 'confirm', 'stop']],
        [['register', 'open'], ['preview', 'confirm', 'open', 'lookup', 'stop']],
    ]) {
        const { run, calls, log } = fixture(answers);
        await run();
        assert.deepEqual(calls, expected);
        assert.match(log.join(' '), /Studio/);
        assert.doesNotMatch(log.join(' '), /private/);
    }
});

test('a different stored observation fails and unsubscribes', async () => {
    const { run, calls } = fixture(['register', 'open'], { observed_at_ms: 200 });
    await assert.rejects(run(), /다릅니다/);
    assert.equal(calls.at(-1), 'stop');
});
