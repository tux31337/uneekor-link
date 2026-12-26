import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { waitFor } from '../processes.mjs';
import { submitWithRetry } from '../account-qr/shared-agent.mjs';

// Called only from the temporary account server in verify-management.mjs.
export async function checkGameControl({ admin, first, second, phone, other, owner, member, origin, sessions, connect, boot, setup }) {
    const { id } = first;
    const a = { client: owner, token: phone };
    const b = { client: member, token: other };
    const denied = { code: 'game_control_required' };
    const stale = { code: 'conditions_changed' };
    const onlyOwner = { code: 'owner_required' };
    const pc = await connect(first, { games: true });
    const bay = await connect(second, { games: true });
    const run = (actor, revision, stop = false) => stop
        ? actor.client.stopSoftware(id, 'view', revision, randomUUID(), actor.token)
        : actor.client.startSoftware(id, 'view', randomUUID(), actor.token, revision);
    const report = (actor) => {
        const key = randomUUID();
        return submitWithRetry(() => actor.client.softwareStatus(id, key, actor.token));
    };
    const detail = (actor, command) => actor.client.command(command.id, actor.token);
    const snapshot = async (actor) => (await actor.client.devices()).devices.find(d => d.id === id);
    async function receive(command, shared = true) {
        const frame = await pc.take('offer');
        assert.equal(frame.command_id, command.id);
        assert.equal(frame.management, undefined);
        const proof = frame.software.game_control;
        if (shared) {
            assert.equal(proof.action, command.action);
            assert.equal(proof.device_id, id);
            assert.equal(proof.instance, pc.instance);
            assert.ok(proof.grant_id && proof.login && proof.account_tag);
        } else assert.equal(proof, undefined);
    }
    async function finish(command, result, occupancy) {
        const command_id = command.id;
        pc.send({ type: 'received', command_id });
        assert.equal((await pc.take('start')).command_id, command_id);
        pc.send({ type: 'started', command_id });
        pc.send({ type: 'finished', command_id, result: { ...result, observed_at_ms: Date.now() }, occupancy });
        assert.equal((await pc.take('result_ack')).command_id, command_id);
    }
    async function query(actor, running = false, shared = true) {
        const cmd = await report(actor);
        await receive(cmd, shared);
        const products = ['gameday', 'view', 'refine_plus', 'aimy'].map(product => ({
            product, state: running && product === 'view' ? 'running' : 'ready', license: 'valid', reason: null,
        }));
        await finish(cmd, { kind: 'software_checked', products }, running
            ? { state: 'busy', product: 'view', players: ['Display name'], stoppable: true }
            : { state: 'free' });
        const { software } = await detail(actor, cmd);
        assert.equal(software.occupancy.state, running ? 'busy' : 'free');
        assert.equal(software.revision, (await snapshot(actor)).launcher.control.software_revision);
        if (running) assert.deepEqual(software.occupancy.players, ['Display name']);
        assert.doesNotMatch(JSON.stringify(software), /account_tag|grant_id|login|requester_tag|access_token|@/);
        return { ...cmd, revision: software.revision };
    }
    await member.devices();
    await pc.signIn('one');
    await query(a, false, false);
    const login = await pc.signIn('shared-c');
    await bay.signIn('shared-d');
    await pc.change(true);
    await assert.rejects(report(a), denied);
    await assert.rejects(report(b), denied);
    await pc.grant(true);
    assert.equal((await bay.snapshot()).game_control.state, 'approval_required');
    await bay.grant(true);
    assert.ok((await bay.snapshot()).supported_actions.includes('view.start'));
    await pc.change(false);
    assert.equal((await pc.snapshot()).management.state, 'approval_required');
    for (const actor of [a, b]) {
        const current = await snapshot(actor);
        for (const action of ['launcher.open', 'launcher.maximize', 'launcher.minimize', 'view.start', 'view.stop', 'software.status'])
            assert.ok(current.supported_actions.includes(action), action);
        assert.ok(!current.game_download && !current.supported_actions.includes('launcher.exit'));
    }
    await assert.rejects(member.softwareDownload(id, other, setup()), onlyOwner);
    await assert.rejects(member.exitLauncher(id, randomUUID(), other), onlyOwner);
    await assert.rejects(owner.softwareStatus(id, randomUUID(), randomUUID()), { code: 'controller_required' });
    const headers = { Authorization: 'Bearer ' + sessions[0].access_token, 'Client-Id': sessions[0].client_id, 'Link-Protocol': '7' };
    const legacy = await (await fetch(origin + '/v1/devices', { headers })).json();
    assert.ok(legacy.devices.every(d => !d.game_control && !d.supported_actions.includes('view.start')));
    await nextWindow();
    const row = async () => (await owner.devices()).access.find(r=>r.device_id===id);
    const edit = (r,allowed) => owner.setMemberPermissions(id,r.id,r.permissions,allowed,phone);
    const original = await row();
    const defaults = original.permissions.allowed;
    assert.deepEqual(defaults,['status','launcher_open','window','game_start','game_stop']);
    await assert.rejects(member.setMemberPermissions(id,original.id,original.permissions,[],other),onlyOwner);
    await assert.rejects(owner.setMemberPermissions(second.id,original.id,original.permissions,[],phone),{status:404});
    await assert.rejects(owner.setMemberPermissions(id,original.id,original.permissions,[],randomUUID()),{code:'controller_required'});
    const revision = (await snapshot(b)).permission_revision;
    const beforeChange = await query(b);
    await edit(original, ['launcher_open', 'window']);
    const hidden = await snapshot(b);
    assert.equal(hidden.status_hidden, true);
    assert.equal(hidden.online, false);
    assert.equal(hidden.last_seen_ms, null);
    assert.equal(hidden.monitor, null);
    assert.equal(hidden.launcher, null);
    assert.ok(hidden.permission_revision && hidden.supported_actions.includes('launcher.open'));
    assert.ok(!hidden.supported_actions.includes('software.status'));
    await edit(await row(), ['status', 'game_stop']);
    await assert.rejects(edit(original, defaults), stale);
    const reduced = await snapshot(b);
    const rejectedKey = randomUUID();
    assert.ok(reduced.supported_actions.includes('view.stop'));
    for(const action of ['view.start','launcher.open','launcher.minimize']) {
        assert.ok(!reduced.supported_actions.includes(action));
        await assert.rejects(member.sendCommand(id, action, action === 'launcher.open' ? rejectedKey : randomUUID(), other), onlyOwner);
    }
    await edit(await row(),defaults);
    await assert.rejects(member.openLauncher(id, randomUUID(), other, revision), stale);
    await assert.rejects(member.openLauncher(id, rejectedKey, other), stale);
    const afterChange=await query(b);
    assert.notEqual(afterChange.revision,beforeChange.revision);
    await assert.rejects(run(b,beforeChange.revision),stale);
    console.log('PASS Member direct PUT, wrong device and controller, independent start and stop, stale edit and command');
    const clients = [owner,member];
    const live = [];
    const cancel = clients.map((client,i)=>client.subscribe(s=>live[i]=s));
    try {
        const match = check => live[0] && live[1] && live.every(s=>check(s.devices.find(d=>d.id===id)));
        await waitFor(()=>match(d=>d.supported_actions.includes('launcher.maximize')),'before policy');
        await admin.change({window:'blocked'});
        await waitFor(()=>match(d=>!d.supported_actions.includes('launcher.maximize')),'both blocked');
        await assert.rejects(edit(await row(),defaults),{code:'policy_blocked'});
        await admin.change({window:'allowed',download:'allowed'});
        await waitFor(()=>live[0].devices.find(d=>d.id===id).supported_actions.includes('launcher.maximize')
            && live[1].access[0].permissions.policy_version===3,'policy expansion');
        assert.ok(!live[1].access[0].permissions.allowed.some(f=>['window','download'].includes(f)));
        await admin.change({download:'owner_choice'});
        await edit(await row(),defaults);
        await waitFor(()=>match(d=>d.supported_actions.includes('launcher.maximize')),'owner restored');
        console.log('PASS both live sockets, blocked override, no automatic expansion and explicit restoration');
    } finally { cancel.forEach(stop=>stop()); }
    await nextWindow();
    const old = await query(b);
    await pc.signIn('personal');
    await pc.grant(true, 'game_control', 409, login);
    await assert.rejects(report(b), denied);
    assert.equal((await detail(b, old)).software, undefined);
    await pc.signIn('shared-c');
    assert.notEqual((await snapshot(b)).launcher.control.software_revision, old.revision);
    await assert.rejects(run(b, old.revision), stale);
    await pc.grant(false);
    await pc.grant(true);
    const fresh = await query(b);
    assert.notEqual(fresh.revision, old.revision);
    await assert.rejects(run(b, old.revision), stale);
    await assert.rejects(run(b), stale);
    console.log('PASS separate PC/login grants, legacy isolation, switch, stale settings and private reports');

    // The local proxy shares a 12-submission window across the two phones.
    async function nextWindow() {
        await delay(10_050);
        pc.report();
        await pc.sync();
    }
    await nextWindow();
    const last = new Map();
    const leave = [a, b].map(actor => actor.client.subscribe(s => last.set(actor, s)));
    let closed;
    try {
        for (const [starter, closer] of [[a, b], [b, a]]) {
            if (starter === b) await nextWindow();
            for (const [actor, peer, stop] of [[starter, closer, false], [closer, starter, true]]) {
                const previous = await query(peer, stop);
                const observation = await query(actor, stop);
                if (stop && closed) await assert.rejects(run(actor, closed, true), stale);
                if (stop) closed = observation.revision;
                const command = await run(actor, observation.revision, stop);
                await receive(command);
                await assert.rejects(run(peer, previous.revision, stop), { code: 'command_in_progress' });
                assert.equal((await detail(peer, previous)).software, undefined);
                await finish(command, { kind: stop ? 'game_stopped' : 'view_running' });
                pc.report();
                await pc.sync();
                for (const [user, sample] of [[actor, observation], [peer, previous]]) {
                    await waitFor(() => {
                        const current = last.get(user)?.devices.find(d => d.id === id)?.launcher?.control?.software_revision;
                        return current && current !== sample.revision;
                    }, 'subscription refresh');
                    assert.doesNotMatch(JSON.stringify(last.get(user)), /Display name|occupancy|account_tag|grant_id|requester_tag|license/);
                }
                assert.deepEqual(pc.frames, []);
            }
        }
    } finally {
        for (const cancel of leave) cancel();
    }
    await nextWindow();
    const final = await query(b);
    const pendingKey = randomUUID();
    const retryPending = () => member.startSoftware(id, 'view', pendingKey, other, final.revision);
    const waiting = await retryPending();
    await receive(waiting);
    await edit(await row(), defaults.filter(f => f !== 'game_start'));
    assert.equal((await detail(b, waiting)).outcome, 'conditions_changed');
    await edit(await row(), defaults);
    const previous = await retryPending();
    assert.equal(previous.id, waiting.id);
    assert.equal(previous.state, 'failed');
    assert.deepEqual(pc.frames, []);
    console.log('PASS Owner withdrew a pending start before Received, regrant and same key never queued a second offer');
    const grant = (await owner.devices()).access.find(row => row.device_id === id);
    await owner.decideAccess(grant.id, 'revoke', phone);
    await assert.rejects(report(b), { status: 404 });
    const { qr } = await first.pc('/qr', { device_id: id, name: first.name });
    await member.previewAccess(qr, other);
    await member.requestAccess(qr, other);
    const next = (await owner.devices()).access.find(row => row.device_id === id);
    await assert.rejects(report(b), { status: 404 });
    await owner.decideAccess(next.id, 'approve', phone);
    await pc.rejectStart(waiting.id);
    console.log('PASS both cross-phone start/stop directions, concurrent exclusion, both subscribers and revoked pending offer');

    // Re-approving the same PC/account must never restore a pending command.
    await boot('ApprovedOwner');
    const pending = await connect(first, { games: true });
    await pending.signIn('shared-c');
    const status = await report(a);
    assert.equal((await pending.take('offer')).command_id, status.id);
    await pending.grant(false);
    await pending.grant(true);
    await pending.rejectStart(status.id);
    console.log('PASS PC consent revocation and reapproval before Received');

    await boot('ApprovedOwner', 'games,downloads,launcher_exit');
    const upgraded=await row();
    assert.equal((await admin.read()).history.length,3);
    assert.deepEqual(upgraded.permissions.allowed,defaults);
    await edit(upgraded,[...defaults,'download','install','launcher_exit']);
    const enabled = await connect(first, { games: true });
    await enabled.signIn('shared-c');
    await enabled.change(true);
    await assert.rejects(member.softwareDownload(id, other, setup()), onlyOwner);
    await enabled.grant(true, 'member_management',409);
    await enabled.grant(true,'member_download');
    const refusedSetup = setup();
    await assert.rejects(member.softwareDownload(id, other, refusedSetup), onlyOwner);
    assert.equal((await snapshot(b)).install_allowed, false);
    const staged = await member.softwareDownload(id, other, { ...setup(), action: 'start' });
    assert.equal(staged.job.phase, 'downloading');
    assert.equal(staged.install_supported, false);
    assert.equal(staged.setup_release, undefined);
    assert.ok(await enabled.renew());
    await enabled.grant(true,'member_install');
    await enabled.grant(true,'member_exit');
    await assert.rejects(member.softwareDownload(id, other, refusedSetup), stale);
    const allowed = await snapshot(b);
    assert.ok(allowed.game_download && allowed.supported_actions.includes('launcher.exit'));
    assert.equal((await member.softwareDownload(id, other, setup())).job.phase, 'downloading');
    assert.ok(await enabled.renew());
    await enabled.grant(false);
    assert.ok(await enabled.renew());
    await enabled.grant(false, 'member_install');
    await enabled.expectRevoked();
    await enabled.grant(true, 'member_install');
    assert.equal(await enabled.permit(), false);
    const install = await member.softwareDownload(id, other, setup());
    assert.equal((await enabled.read()).job.job_id, install.job.job_id);
    assert.equal(await enabled.permit(), true);
    assert.equal(await enabled.permit(), false);
    await enabled.complete();
    await enabled.window(true, false, member, other);
    await enabled.grant(false, 'member_exit');
    await assert.rejects(member.exitLauncher(id, randomUUID(), other), onlyOwner);
    assert.equal(await enabled.describe(), 'approved');
    await enabled.change(false);
    await edit(await row(),defaults);
    console.log('PASS opt-in Member policy, independent PC consent and one-shot install origin after revocation');
}
