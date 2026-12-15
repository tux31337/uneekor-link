import assert from 'node:assert/strict';
import test from 'node:test';
import { plan, change, due, withAccess } from './lease.mjs';

const server = '9.9.9.9';
const phone = '8.8.8.8';
const management = '1.1.1.1/32';
const ports = [22, 80, 443].map(port => ({
    protocol: 'tcp', state: 'open', fromPort: port, toPort: port,
    cidrs: [port === 80 ? '0.0.0.0/0' : management],
}));

function mock(lost = false) {
    const current = structuredClone(ports);
    const writes = [];
    function write(open, cidr) {
        writes.push([open, cidr]);
        const rule = current[2];
        if (open) rule.cidrs.push(cidr);
        else rule.cidrs = rule.cidrs.filter(c => c !== cidr);
        if (lost) throw Error('lost response');
    }
    return { current, writes, set: (r, on) => change(r, on, () => current, write, async () => {}) };
}

test('no private, server, malformed, existing phone or unexpected rule', () => {
    for (const ip of ['192.168.1.1', server, '1.1.1.1', '::1', '8.8.8.8/32', '']) {
        assert.throws(() => plan(server, ip, ports));
    }
    assert.throws(() => plan(server, phone, ports.slice(1)));
});

for (const reason of ['cancel', 'timeout', 'killed', 'lost reply', 'network changed']) {
    test(reason + ' removes only original 443 source, including repeated cleanup', async () => {
        const aws = mock(reason === 'lost reply');
        const r = plan(server, phone, ports);
        assert(!due(r, true));
        if (reason === 'timeout' || reason === 'killed') {
            await aws.set(r, true);
            const recovered = structuredClone(r);
            const timeout = reason === 'timeout';
            if (due(recovered, timeout, timeout ? r.until : Date.now())) await aws.set(recovered, false);
        } else {
            let currentPhone = phone;
            const run = withAccess(r, item => aws.set(item, true), () => {
                assert.deepEqual(aws.current[2].cidrs, [management, phone + '/32']);
                if (reason === 'network changed') currentPhone = '8.8.4.4';
                if (currentPhone !== phone || reason === 'cancel') throw Error('abort');
            }, item => aws.set(item, false));
            if (reason === 'lost reply') await run;
            else await assert.rejects(run, /abort/);
        }
        assert.deepEqual(aws.current, ports);
        await aws.set(r, false);
        assert.deepEqual(aws.current, ports);
        assert.deepEqual(aws.writes, [[true, phone + '/32'], [false, phone + '/32']]);
    });
}

test('cleanup runs even when post-open verification throws', async () => {
    const aws = mock();
    await assert.rejects(withAccess(plan(server, phone, ports), async r => {
        await aws.set(r, true);
        throw Error('read failure');
    }, assert.fail, r => aws.set(r, false)), /read failure/);
    assert.deepEqual(aws.current, ports);
});

test('a failed final LTE check prevents the write after the AWS rule read', async () => {
    const aws = mock();
    const record = plan(server, phone, ports);
    const events = [];
    await assert.rejects(change(record, true, () => {
        events.push('read');
        return ports;
    }, () => events.push('write'), assert.fail, () => {
        events.push('verify');
        throw Error('stale');
    }), /stale/);
    await aws.set(record, false);
    assert.deepEqual(events, ['read', 'verify']);
    assert.deepEqual(aws.writes, []);
});

test('concurrent updates are preserved and reported, never overwritten', async () => {
    const aws = mock();
    const r = plan(server, phone, ports);
    await aws.set(r, true);
    aws.current[2].cidrs.push('8.8.4.4/32');
    await assert.rejects(aws.set(r, false), /원복/);
    assert.deepEqual(aws.current[2].cidrs, [management, '8.8.4.4/32']);
    await assert.rejects(aws.set(r, true), /원본/);
    await assert.rejects(mock().set(plan(server, phone, ports, 0), true), /기한/);
});
