import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createLinkClient } from '../../packages/mobile-client/src/index.ts';
import { waitFor } from '../processes.mjs';
import { pcRequest } from './pc-request.mjs';

export async function checkSelection(origin, first, second, other, newLogin, restart) {
    const [owner, phone, member] = [first, second, other].map(session => createLinkClient(origin, () => session));
    let token;
    async function register(name) {
        const key = randomBytes(32).toString('hex');
        const setup = (path, body) => pcRequest(origin, 'LinkSetup ' + key, path, body);
        const { qr } = await setup('/qr', { name, device_id: null });
        const claim = await owner.previewAccess(qr, token);
        token ??= claim.controller_token;
        await owner.requestAccess(qr, token);
        const { claim_id } = await setup('');
        const { device_id } = await setup('/confirm', { claim_id });
        return { device_id, invite: () => pcRequest(origin, 'Bearer ' + key, '/qr', { name, device_id }) };
    }
    const home = await register('Home');
    const work = await register('Work');
    const initial = await phone.devices();
    assert.equal(initial.devices.length, 2);
    assert.ok(initial.devices.every(pc => !pc.online));
    assert.equal(initial.selected_device_id, null);
    let current, shared;
    const close = phone.subscribe(value => { current = value; });
    const closeMember = member.subscribe(value => { shared = value; });
    try {
        await waitFor(() => current && shared, 'both account snapshots');
        await owner.selectDevice(home.device_id);
        await waitFor(() => current.selected_device_id === home.device_id, 'second phone sees Home');
        await owner.selectDevice(work.device_id);
        await waitFor(() => current.selected_device_id === work.device_id, 'second phone sees Work');
        assert.equal((await member.selectedDevice()).selected_device_id, null);
        await assert.rejects(member.selectDevice(work.device_id), { status: 404 });
        const { qr } = await work.invite();
        const { controller_token } = await member.previewAccess(qr);
        await member.requestAccess(qr, controller_token);
        await assert.rejects(member.selectDevice(work.device_id), { status: 404 });
        const request = (await owner.devices()).access[0];
        await owner.decideAccess(request.id, 'approve', token);
        await member.selectDevice(work.device_id);
        await waitFor(() => shared.selected_device_id === work.device_id, 'approved member selects Work');
        await owner.decideAccess(request.id, 'revoke', token);
        await waitFor(() => shared.selected_device_id === null && !shared.devices.length, 'revoked selection');
        await restart();
        assert.equal((await phone.devices()).selected_device_id, work.device_id);
        const relogged = createLinkClient(origin, () => newLogin);
        assert.equal((await relogged.devices()).selected_device_id, work.device_id);
        const preview = await relogged.previewUnlink(work.device_id, token);
        await relogged.unlinkDevice(work.device_id, preview.confirmation_id, token);
        await waitFor(() => current.devices.length === 1 && current.selected_device_id === null, 'no fallback');
        assert.equal(current.devices[0].id, home.device_id);
        console.log('PASS: account selection across phones, offline PCs, membership, restart and unlink');
    } finally {
        close();
        closeMember();
    }
}
