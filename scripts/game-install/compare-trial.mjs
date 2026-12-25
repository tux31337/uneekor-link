import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { scenarios } from './launcher/state.mjs';
import { Simulation } from './simulation.mjs';

// Compare the visible stages, including those that don't change the server journal phase.
const output = execFileSync('dotnet', [
    'run', '--project', 'windows/GameUpdateTrial', '-c', 'Release', '--', '--trace',
], { cwd: new URL('../../', import.meta.url), encoding: 'utf8', windowsHide: true });
const rows = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
let index = 0;
for (const scenario of Object.keys(scenarios)) {
    const pc = new Simulation();
    try {
        const first = pc.command({ action: 'start', token: pc.token, scenario }, 0);
        const id = rows[index].job_id;
        assert.ok(id);
        for (let ms = 0; ms <= 16000; ms += 50) {
            pc.advance(ms);
            const { job, stage, starts, token } = pc.snapshot();
            assert.equal(job.job_id, first.job.job_id);
            assert.deepEqual(rows[index++], {
                scenario, ms, job_id: id, release_id: job.release_id, stage,
                received: job.received, total: job.total, reason: job.reason, version: job.version, starts,
            });
            if (stage === 'interrupted') pc.command({ action: 'resume', token }, ms);
            if (stage === 'unknown') pc.command({ action: 'lookup', token }, ms);
        }
    } finally {
        pc.close();
    }
}
assert.equal(index, rows.length);
console.log(`GameUpdateTrial matches the preview at ${index} checkpoints across ${Object.keys(scenarios).length} scenarios`);
