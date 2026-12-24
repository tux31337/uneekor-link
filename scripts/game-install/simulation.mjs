import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { fixture, request } from './fixtures.mjs';
import { Jobs } from './jobs.mjs';
import { grantLifetime, manifest, names, signed } from './package.mjs';
import { Service } from './service.mjs';

const pair = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const scenarios = ['normal', 'interrupted', 'corrupt', 'failed', 'delayed'];
const chunkMs = 450;

// One simulated PC shared by all tabs. The clock belongs to the PC, not the phone.
export class Simulation {
    constructor() {
        this.reset();
    }

    close() {
        this.jobs.db.close();
        this.service.db.close();
    }

    reset() {
        if (this.jobs) this.close();
        const { auth, pc } = fixture();
        this.source = pc.files;
        pc.files = new Map();
        this.publisher = pair();
        const server = pair();
        this.jobs = new Jobs(':memory:', auth, this.publisher.publicKey, server.privateKey);
        this.service = new Service(':memory:', pc, this.publisher.publicKey, server.publicKey);
        this.token = randomUUID();
        this.id = null;
        this.stage = 'idle';
        this.scenario = 'normal';
        this.next = Infinity;
    }

    snapshot() {
        const job = this.id ? this.jobs.status(this.id) : null;
        const starts = this.service.db.prepare('SELECT count(*) AS n FROM calls WHERE job_id=?').get(this.id).n;
        return { token: this.token, stage: this.stage, scenario: this.scenario, job, starts };
    }

    begin(scenario, now) {
        this.release = signed(manifest(now), this.publisher.privateKey);
        const job = this.jobs.request({ ...request, request_key: this.token }, this.release, now, this.service.blocked());
        this.id = job.job_id;
        this.service.bind(this.jobs.read(this.id));
        this.service.pc.files.clear();
        this.scenario = scenario;
        this.setStage(job.phase, now + chunkMs);
    }

    setStage(stage, next = Infinity) {
        this.stage = stage;
        this.next = next;
        // Ignore delayed taps from a previous screen, including a repeated retry after a failure.
        this.token = randomUUID();
    }

    command({ action, token, scenario, job_id }, now) {
        this.advance(now);
        // A tap during the last chunk may arrive during verification. Cancellation
        // stays valid for that job until the permit is committed.
        const cancelCurrent = action === 'cancel' && this.id && job_id === this.id;
        if (token !== this.token && !cancelCurrent) return this.snapshot();
        const stage = this.stage;
        if (action === 'start' && stage === 'idle' && scenarios.includes(scenario)) {
            this.begin(scenario, now);
        } else if (action === 'pause' && stage === 'downloading') {
            this.setStage('paused');
        } else if (action === 'resume' && ['paused', 'interrupted'].includes(stage)) {
            this.setStage('downloading', now + chunkMs);
        } else if (action === 'cancel' && ['downloading', 'paused', 'interrupted', 'verifying'].includes(stage)) {
            this.setStage(this.jobs.cancel(this.id).phase);
        } else if (action === 'retry' && ['stopped', 'failed'].includes(stage)) {
            this.begin('normal', now);
        } else if (action === 'lookup' && stage === 'unknown') {
            this.publish();
        } else if (action === 'reset' && ['completed', 'stopped', 'failed'].includes(stage)) {
            this.reset();
        }
        return this.snapshot();
    }

    download(at) {
        const { received, total } = this.jobs.status(this.id);
        const firstSize = this.source.get(names[0]).length;
        const name = received < firstSize ? names[0] : names[1];
        const files = this.service.pc.files;
        const partial = files.get(name) ?? Buffer.alloc(0);
        const chunk = this.source.get(name).subarray(partial.length, partial.length + 4);
        files.set(name, Buffer.concat([partial, chunk]));
        const count = received + chunk.length;
        this.jobs.progress(this.id, count);
        if (count === total) {
            if (this.scenario === 'corrupt') files.get(names[1])[0] ^= 1;
            this.setStage('verifying', at + 2200);
        } else if (this.scenario === 'interrupted' && count === firstSize + 4) {
            this.setStage('interrupted');
        } else {
            this.next = at + chunkMs;
        }
    }

    publish() {
        for (const report of this.service.pending()) {
            if (this.jobs.report(report)) this.service.acknowledge(report.job_id);
        }
        this.setStage(this.jobs.status(this.id).phase);
    }

    advance(now) {
        while (this.next <= now) {
            const at = this.next;
            switch (this.stage) {
                case 'downloading':
                    this.download(at);
                    break;
                case 'verifying': {
                    const error = this.service.verify(this.id, this.release, at);
                    this.grant = this.jobs.authorize(this.id, at, error);
                    this.setStage(this.jobs.status(this.id).phase, this.grant ? at + 800 : Infinity);
                    break;
                }
                case 'permitted':
                    // The only installer action is a row in the mock journal. Delay the
                    // result so the phone can observe a start separately from permission.
                    this.service.start(this.id, this.release, this.grant, at,
                        () => this.service.recordCall(this.id, this.scenario === 'failed' ? 1 : 0));
                    if (this.snapshot().starts) this.setStage('installing', at + 2400);
                    else this.publish();
                    break;
                case 'installing':
                    this.setStage('checking', at + 1400);
                    break;
                case 'checking':
                    if (this.scenario === 'delayed') {
                        // Fast-forward past the reply deadline. Keep the original PC result for lookup.
                        this.jobs.reconcile(this.id, at + grantLifetime);
                        this.setStage(this.jobs.status(this.id).phase);
                    } else {
                        this.publish();
                    }
                    break;
                default:
                    throw Error('Unexpected scheduled stage');
            }
        }
    }
}
