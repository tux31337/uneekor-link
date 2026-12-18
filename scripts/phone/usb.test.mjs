import assert from 'node:assert/strict';
import test from 'node:test';
import { connectPhones } from './usb.mjs';

function devices() {
    const ports = new Map();
    const missing = new Set();
    function run(serial, command, operation, port, target) {
        if (missing.has(serial)) throw new Error('unplugged');
        if (command === 'get-state') return 'device';
        assert.equal(command, 'reverse');
        if (operation === '--list') {
            const line = ports.has(serial) ? '\r\nUsbFfs tcp:8787 ' + ports.get(serial) : '';
            return 'UsbFfs tcp:8081 tcp:8081' + line;
        }
        assert.equal(port, 'tcp:8787');
        if (operation === '--remove') return ports.delete(serial);
        assert.equal(operation, '--no-rebind');
        if (ports.has(serial)) throw new Error('occupied');
        ports.set(serial, target);
    }
    return { ports, missing, run };
}

test('one or two independent USB forwards preserve a mapping replaced by another session', () => {
    const { ports, run } = devices();
    for (const phones of [['A'], ['A', 'B']]) {
        const close = connectPhones(phones, 18788, run);
        assert.deepEqual([...ports], phones.map(id => [id, 'tcp:18788']));
        if (phones.length === 2) ports.set('B', 'tcp:9000');
        close();
        assert.equal(ports.has('A'), false);
    }
    assert.equal(ports.get('B'), 'tcp:9000');
});

test('invalid or occupied phones never overwrite a reverse mapping', () => {
    const { ports, run } = devices();
    ports.set('B', 'tcp:18788');
    for (const phones of [[], ['A', 'A'], ['A', 'B'], ['A', 'B', 'C'], ['--list']]) {
        assert.throws(() => connectPhones(phones, 18788, run));
    }
    assert.deepEqual([...ports], [['B', 'tcp:18788']]);
});

test('a race on the second phone rolls back the first phone only', () => {
    const { ports, run } = devices();
    assert.throws(() => connectPhones(['A', 'B'], 18788, (...args) => {
        if (args[0] === 'B' && args[2] === '--no-rebind') ports.set('B', 'tcp:9000');
        return run(...args);
    }), /occupied/);
    assert.deepEqual([...ports], [['B', 'tcp:9000']]);
});

test('unplugging one phone does not prevent cleanup on the second phone', () => {
    const { missing, ports, run } = devices();
    const close = connectPhones(['A', 'B'], 18788, run);
    missing.add('A');
    assert.throws(close, /USB/);
    assert.equal(ports.has('B'), false);
});
