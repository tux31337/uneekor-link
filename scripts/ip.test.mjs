import assert from 'node:assert/strict';
import test from 'node:test';
import { allowCurrentIP, requireKey, updateAccess } from './ip.mjs';

const management = '1.1.1.1/32';
const other = '8.8.8.8';
const rule = (port, ...cidrs) => ({
    protocol: 'tcp', fromPort: port, toPort: port, state: 'open', cidrs,
    ipv6Cidrs: [], cidrListAliases: [],
});
const rules = () => [rule(22, management), rule(80, '0.0.0.0/0'), rule(443, management)];
const readOnly = action => {
    assert.equal(action, 'get-instance-port-states');
    return { portStates: rules() };
};

test('missing, empty and invented keys are rejected', () => {
    for (const file of ['', 'LINK_IP_KEY=', 'LINK_IP_KEY=' + 'a'.repeat(64)]) {
        assert.throws(() => requireKey(file), /LINK_IP_KEY/);
    }
});

test('unexpected command, account or instance stops before IP lookup or mutations', async () => {
    await assert.rejects(updateAccess('remove', assert.fail), /사용법/);
    await assert.rejects(updateAccess('add', () => ({ Account: 'wrong' })), /계정/);
    const Account = '0'.repeat(8) + '4606';
    const call = (service, action) => {
        if (service === 'sts') return { Account };
        assert.equal(action, 'get-instance');
        return { instance: {
            name: 'uneekor-link-test', location: { regionName: 'ap-northeast-2' }, state: { name: 'running' },
            publicIpAddress: other, arn: 'arn:aws:lightsail:ap-northeast-2:' + Account + ':Instance/other',
        } };
    };
    await assert.rejects(updateAccess('add', call, assert.fail), /인스턴스/);
});

test('private, reserved, malformed and non-IPv4 responses cannot become rules', async () => {
    for (const value of ['10.1.2.3', '127.0.0.1', '169.254.0.1', '100.64.0.1', '0.0.0.0/0',
        '::1', '192.0.2.1', '224.0.0.1', '255.255.255.255', '8.8.8.8,1.1.1.1', '']) {
        await assert.rejects(allowCurrentIP('add', assert.fail, value), /공인 IPv4/);
    }
});

test('status and duplicate add never write', async () => {
    assert.match(await allowCurrentIP('status', readOnly, other), /미등록/);
    assert.match(await allowCurrentIP('add', readOnly, '1.1.1.1'), /변경 없음/);
});

test('add only requests a single HTTPS source and rechecks existing rules', async () => {
    let added = false;
    const calls = [];
    const lightsail = (action, ...args) => {
        calls.push(action);
        if (action === 'get-instance-port-states') {
            const portStates = rules();
            if (added) portStates[2].cidrs.push(other + '/32');
            return { portStates };
        }
        assert.deepEqual(args, ['--port-info', 'protocol=tcp,fromPort=443,toPort=443,cidrs=8.8.8.8/32']);
        added = true;
    };
    assert.match(await allowCurrentIP('add', lightsail, other), /추가했습니다/);
    assert.deepEqual(calls, ['get-instance-port-states', 'open-instance-public-ports', 'get-instance-port-states']);
});

test('wide sources, ranges, aliases, IPv6 and missing SSH fail closed', async () => {
    for (const change of [
        p => p[2].cidrs.push('0.0.0.0/0'), p => p[2].toPort++, p => p[0].cidrListAliases.push('lightsail-connect'),
        p => p[2].ipv6Cidrs.push('::/0'), p => p.shift(),
    ]) {
        await assert.rejects(allowCurrentIP('add', action => {
            const result = readOnly(action);
            change(result.portStates);
            return result;
        }, other), /예상과 다른/);
    }
});

test('a lost management rule after a write is not reported as success', async () => {
    let added = false;
    await assert.rejects(allowCurrentIP('add', action => {
        if (action === 'open-instance-public-ports') {
            added = true;
            return;
        }
        const result = readOnly(action);
        if (added) result.portStates[2] = rule(443, other + '/32');
        return result;
    }, other), /달라졌습니다/);
});
