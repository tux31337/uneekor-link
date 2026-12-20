import assert from 'node:assert/strict';
import test from 'node:test';
import { cardState } from './launcher/state.mjs';
import { Simulation } from './simulation.mjs';

function trial(t, scenario) {
    const pc = new Simulation();
    t.after(() => pc.close());
    pc.command({ action: 'start', token: pc.token, scenario }, 0);
    return now => {
        pc.advance(now);
        return cardState(pc.snapshot());
    };
}

test('the card uses byte counts and only enables start after the confirmed version', t => {
    const at = trial(t, 'normal');
    assert.deepEqual(at(1350).progress, {
        name: 'Gameday', status: 'Downloading', text: '', percentage: 15,
        downloadedData: '12 B', totalData: '76 B',
    });
    for (const [now, status] of [[8550, 'Initializing'], [10750, 'Initializing'],
        [11550, 'Installing'], [13950, 'Installing'], [15350, 'Completed']]) {
        const { settings, progress } = at(now);
        assert.equal(progress.status, status);
        assert.equal(settings.softwareList[0].updateStatus, status === 'Completed' ? 'none' : 'required');
        assert.equal(settings.softwareList[0].version.installed.version, status === 'Completed' ? '1.1.0' : '1.0.0');
    }
});

test('missing, inconsistent and partial snapshots cannot expose a launchable card', t => {
    const done = trial(t, 'normal')(20000);
    for (const invalid of [null, {}, { ...done, stage: 'other' }, { ...done, token: '' },
        { ...done, job: null }, { ...done, starts: 0 }, { ...done, stage: 'failed' }]) {
        assert.throws(() => cardState(invalid));
    }
    for (const change of [{ version: null }, { phase: 'permitted' }, { total: 0 }, { received: 75 },
        { received: 77 }, { release_id: 'other' }]) {
        assert.throws(() => cardState({ ...done, job: { ...done.job, ...change } }));
    }
});

for (const [scenario, status] of [['corrupt', 'Failed'], ['failed', 'Failed'], ['delayed', 'Installing']]) {
    test(scenario + ' leaves GameDay at the previously confirmed version', t => {
        const { settings, progress } = trial(t, scenario)(20000);
        assert.equal(progress.status, status);
        assert.equal(settings.softwareList[0].version.installed.version, '1.0.0');
        assert.equal(settings.softwareList[0].updateStatus, 'required');
    });
}
