import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import { basename, join } from 'node:path';
import { listen } from '../local-tls.mjs';
import { launch, scratch, waitFor } from '../processes.mjs';
import { checkActivity, observe } from './agent-activity.mjs';
import { Launcher } from './shared-agent.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();
const json = value => Buffer.from(JSON.stringify(value));

function signer() {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const signature = bytes => sign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64');
    return {
        key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
        signature,
        signed(value) {
            const bytes = json(value);
            return json({ Payload: bytes.toString('base64'), Signature: signature(bytes) });
        },
    };
}

// Serve only the local B fixture. No private signing key or PC credential crosses this boundary.
export async function checkDownload({ folder, env, origin, step, restartUpdater, duplicate }, device, scenario, { restarted, commands } = {}) {
    const agent = await readFile(join(process.env.LINK_TEST_ARTIFACTS, 'B', 'UneekorLinkAgent.exe'));
    const digest = hash(agent);
    const tag = '"' + digest + '"';
    const cache = join(folder, 'download');
    const receiving = join(cache, 'policy.receiving');
    const saved = join(cache, 'policy.json');
    const pending = join(cache, 'policy.pending');
    const withdrawal = join(cache, 'policy.withdrawal');
    const pendingWithdrawal = join(cache, 'policy.withdrawal.pending');
    const partial = join(cache, digest + '.part');
    const verified = join(cache, digest + '.verified');
    const deployment = signer(), release = signer(), code = signer();
    const installation = randomUUID();
    // Scheduled checks advance past ten hours. Expiry cases set their own earlier deadlines.
    const expires = Date.now() + (scenario === 'Scheduled' ? 12 * 3600000 : 300000);
    const manifest = {
        Product: 'UneekorLinkAgent', Platform: 'win-x64', Release: 'trial-B', Version: '2.0.0.0',
        Size: agent.length, Sha256: digest, FileSignature: code.signature(agent), Expires: expires,
    };
    const valid = release.signed(manifest);
    let sequence = 0, policy, metadata, mode, heldPolicy;
    function publish(changes = {}, body = valid, authority = deployment) {
        metadata = body;
        policy = authority.signed({
            Installation: installation, Channel: 'DEV', Sequence: ++sequence, Expires: expires,
            Release: manifest.Release, ManifestHash: hash(body), ...changes,
        });
    }

    // A is already installed. A signed target switch must never request the old B endpoint.
    const installed = await readFile(join(folder, 'app', 'UneekorLinkAgent.exe'));
    const currentManifest = release.signed({
        ...manifest, Release: 'trial-A', Version: '1.0.0.0', Size: installed.length,
        Sha256: hash(installed), FileSignature: code.signature(installed),
    });
    const withdrawals = [
        ['Stopped', () => publish({ Stopped: true, Release: null, ManifestHash: null })],
        ['TargetChanged', () => publish({ Release: 'trial-A' }, currentManifest)],
    ];

    const requests = [], paths = [];
    const cut = 1024 * 1024 + 17;
    const server = createServer({
        key: await readFile(join(scratch, 'test.key')), cert: await readFile(join(scratch, 'test.pem')),
    }, (req, res) => {
        assert.equal(req.method, 'GET');
        for (const header of ['authorization', 'cookie', 'link-device-id']) assert.equal(req.headers[header], undefined);
        paths.push(req.url);
        if (req.url === '/policy') {
            if (mode === 'hold-policy') {
                assert.equal(heldPolicy, undefined);
                heldPolicy = res;
                return;
            }
            return policy ? res.end(policy) : res.writeHead(503).end();
        }
        if (req.url === '/manifest') return res.end(metadata);
        assert.equal(req.url, '/agent.exe');
        const offset = req.headers.range ? cut : 0;
        requests.push([req.headers.range, req.headers['if-range']]);
        if (mode === 'unavailable') return res.writeHead(503).end();
        if (mode === 'forbidden') return res.writeHead(403).end();
        res.setHeader('ETag', mode === 'etag' ? '"other"' : tag);
        res.setHeader('Content-Length', agent.length - offset);
        if (offset) {
            res.statusCode = 206;
            res.setHeader('Content-Range', 'bytes ' + (mode === 'range' ? offset - 1 : offset) +
                '-' + (agent.length - 1) + '/' + agent.length);
        }
        if (mode === 'stall') return res.write(agent.subarray(0, cut));
        if (mode === 'interrupt') {
            res.setHeader('Connection', 'close');
            return res.end(agent.subarray(0, cut));
        }
        if (mode === 'damage') {
            res.write(agent.subarray(offset, -1));
            return res.end(Buffer.from([agent.at(-1) ^ 1]));
        }
        res.end(agent.subarray(offset));
    });

    async function reject(reason, command = 'download') {
        const before = requests.length;
        await step(command, reason);
        assert.equal(requests.length, before, 'No binary request on ' + reason);
    }
    async function checkCannotApply() {
        const before = paths.length;
        await step('apply-download', 'NotVerified');
        assert.equal(paths.length, before, 'Withdrawn candidate must be rejected locally');
        assert.ok(!(await readdir(folder)).includes('update'));
    }
    async function checkWithdrawn() {
        assert.deepEqual(await readdir(cache), ['policy.json']);
        assert.deepEqual(await readFile(saved), policy);
        await checkCannotApply();
    }
    async function transfer(fault, expected, resume = false) {
        mode = fault;
        const before = requests.length;
        await step('download', expected);
        assert.deepEqual(requests.slice(before), [resume ? ['bytes=' + cut + '-', tag] : [undefined, undefined]]);
        if (expected === 'Interrupted') {
            assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        } else assert.ok(!(await readdir(cache)).includes(digest + '.part'));
        if (expected !== 'Verified') assert.ok(!(await readdir(cache)).includes(digest + '.verified'));
    }

    async function poll(status, command = 'download') {
        const start = paths.length;
        await step(command, status);
        assert.deepEqual(paths.slice(start), ['/policy']);
    }
    async function duringPolicy(expected, change) {
        const start = paths.length;
        if (change) mode = 'hold-policy';
        const applying = step('apply-download', expected);
        try {
            if (change) {
                await Promise.race([applying, waitFor(() => heldPolicy, 'final policy check', 4000)]);
                assert.ok(heldPolicy);
                await change();
                heldPolicy.end(policy);
            }
            const result = await applying;
            assert.deepEqual(paths.slice(start), ['/policy']);
            return result;
        } finally {
            heldPolicy?.destroy();
            heldPolicy = undefined;
            mode = undefined;
        }
    }
    async function withLockedFile(file, check, mode = file === saved ? '--hold-policy' : '--hold-candidate') {
        const name = basename(file);
        const { child, output } = launch(name + '-reader', [mode],
            { ...env, LINK_TEST_ORIGIN: origin }, Launcher, 'pipe');
        try {
            await waitFor(() => {
                if (output.error) throw output.error;
                if (child.exitCode !== null) throw new Error(name + ' reader stopped: ' + output.text);
                return output.text.includes('\n');
            }, name + ' reader');
            assert.equal(output.text.trim(), name);
            await check();
        } finally {
            child.stdin.end();
            await waitFor(() => child.exitCode !== null || output.error, name + ' reader exit');
            assert.equal(child.exitCode, 0, output.text);
        }
    }
    function withUnreadablePolicy(file, check) {
        const mode = file === pendingWithdrawal ? '--lock-pending-withdrawal' :
            file === saved ? '--lock-policy' : '--lock-pending';
        return withLockedFile(file, check, mode);
    }
    function withBlockedWithdrawal(record, check) {
        return withUnreadablePolicy(record, () => withLockedFile(withdrawal, check, '--hold-withdrawal'));
    }
    function withoutFileCreation(check) {
        return withLockedFile(cache, async () => {
            await assert.rejects(writeFile(join(cache, 'probe'), 'x', { flag: 'wx' }),
                error => ['EACCES', 'EPERM'].includes(error.code));
            await check();
        }, '--deny-create');
    }
    async function denyCreationDuringRequest(request, check) {
        // Wait for the actual GET, then prove the deny rule is active before sending a single byte.
        mode = 'hold-policy';
        const result = request();
        try {
            await Promise.race([result, waitFor(() => heldPolicy, 'policy request in flight', 4000)]);
            assert.ok(heldPolicy, 'Updater must have requested the policy');
            await withoutFileCreation(async () => {
                assert.equal((await stat(receiving)).size, 16 * 1024);
                assert.equal(heldPolicy.destroyed, false);
                mode = undefined;
                heldPolicy.end(policy);
                await result;
                await check();
            });
        } finally {
            heldPolicy?.destroy();
            heldPolicy = undefined;
            mode = undefined;
        }
    }
    async function localOnly(reason, command = 'download') {
        const before = paths.length;
        await step(command, reason);
        assert.equal(paths.length, before, 'No HTTPS request on ' + reason);
        await checkCannotApply();
    }
    async function prepareWithdrawal(withdraw, file) {
        publish();
        const old = policy;
        if (file === verified) await transfer('full', 'Verified');
        else await transfer('interrupt', 'Interrupted');
        const expected = file === verified ? digest : hash(agent.subarray(0, cut));
        withdraw();
        const latest = policy;
        async function intact(stored = latest) {
            assert.deepEqual(await readFile(saved), stored);
            assert.equal(hash(await readFile(file)), expected);
        }
        return { old, latest, intact, command: file === verified ? 'apply-download' : 'download' };
    }
    async function checkPolicyReplay(old, latest) {
        policy = null;
        await poll('Unavailable');
        policy = old;
        await poll('OlderPolicy');
        publish({ Sequence: sequence });
        await poll('ConflictingPolicy');
        policy = latest;
    }
    async function checkInFlightWithdrawal(connect) {
        async function interrupt(command, status, locked, old) {
            const response = policy;
            const exercise = () => denyCreationDuringRequest(() => poll(status, command), async () => {
                assert.deepEqual(await readFile(receiving), response);
                await checkCannotApply();
                policy = old;
                await restartUpdater(device);
                await connect();
                await localOnly('PolicyStorageBlocked');
                assert.deepEqual(await readFile(receiving), response);
            });
            if (locked) await withUnreadablePolicy(locked, exercise);
            else await exercise();
        }

        const failures = [
            [pendingWithdrawal, 'PolicyReadBlocked'],
            [null, 'PolicySaveBlocked'],
            [saved, 'WithdrawalSaveBlocked'],
        ];
        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                for (const [locked, status] of failures) {
                    // A pending withdrawal older than B cannot by itself prevent a replay of B.
                    if (locked === pendingWithdrawal) withdraw();
                    const earlier = policy;
                    const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);
                    if (locked === pendingWithdrawal) await writeFile(locked, earlier);
                    await interrupt(command, status, locked, old);
                    if (locked === pendingWithdrawal) assert.deepEqual(await readFile(locked), earlier);

                    await intact(old);
                    mode = 'interrupt';
                    await checkPolicyReplay(old, latest);
                    assert.deepEqual(await readFile(pendingWithdrawal), latest);
                    await intact(old);
                    await checkCannotApply();
                    if (locked) {
                        // A higher reissue must discard B even if the original withdrawal never returns.
                        publish();
                        await transfer('full', 'Verified');
                        assert.equal(hash(await readFile(verified)), digest);
                        withdraw();
                    }
                    await poll(reason);
                    await checkWithdrawn();
                    console.log('PASS: in-flight ' + reason + ' survived ' + status +
                        ' and restart, refused replay for ' + (file === verified ? 'verified' : 'partial') + ' B');
                }
            }
        }

        // The server can also replay a stop older than the locked target change.
        const [[, stop], [, changeTarget]] = withdrawals;
        const { old, latest: stopped, intact, command } = await prepareWithdrawal(stop, partial);
        changeTarget();
        const changed = policy;
        await writeFile(pendingWithdrawal, changed);
        policy = stopped;
        await interrupt(command, 'PolicyReadBlocked', pendingWithdrawal, old);
        policy = stopped;
        await poll('OlderPolicy');
        await checkPolicyReplay(old, changed);
        assert.deepEqual(await readFile(pendingWithdrawal), changed);
        await intact(old);
        await poll('TargetChanged');
        await checkWithdrawn();
        console.log('PASS: locked target change outranked an older in-flight stop after restart');
    }
    async function checkPolicyStorage(connect) {
        await mkdir(cache);
        publish({ Installation: randomUUID() });
        const otherInstallation = policy;
        publish();
        await withoutFileCreation(() => localOnly('PolicyStorageBlocked'));
        assert.deepEqual(await readdir(cache), []);
        console.log('PASS: first policy check deferred locally with no writable policy slot');

        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                const { old, intact, command } = await prepareWithdrawal(withdraw, file);
                await withoutFileCreation(async () => {
                    await localOnly('PolicyStorageBlocked', command);
                    await restartUpdater(device);
                    await connect();
                    await localOnly('PolicyStorageBlocked');
                    await intact(old);
                    assert.deepEqual((await readdir(cache)).sort(), [basename(file), 'policy.json']);
                });
                await poll(reason);
                await checkWithdrawn();
                console.log('PASS: no file creation, no requests or apply across restart, ' + reason +
                    ' cleared ' + (file === verified ? 'verified' : 'partial') + ' B after access returned');
            }
        }

        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);
                await poll('Policy Writing', 'pause-during-write ' + command);
                await restartUpdater(device);
                await connect();
                const torn = await readFile(receiving);
                const split = Math.floor(latest.length / 2);
                assert.equal(torn.length, 16 * 1024);
                assert.deepEqual(torn.subarray(0, split), latest.subarray(0, split));
                assert.ok(torn.subarray(split).every(byte => byte === 0));
                policy = old;
                await localOnly('PolicyRecoveryRequired');
                policy = latest;
                await localOnly('PolicyRecoveryRequired');
                await intact(old);
                assert.deepEqual(await readFile(receiving), torn);

                // Simulate an operator restoring the exact original envelope. Another installation
                // or a corrupted copy must not turn an unknown sequence into permission to resume.
                await writeFile(receiving, otherInstallation);
                await localOnly('PolicyRecoveryRequired');
                await writeFile(receiving, latest);
                await checkPolicyReplay(old, latest);
                assert.deepEqual(await readFile(pendingWithdrawal), latest);
                await intact(old);
                await poll(reason);
                await checkWithdrawn();
                console.log('PASS: torn ' + reason + ' blocked all requests for ' +
                    (file === verified ? 'verified' : 'partial') + ' B until signed recovery and fresh confirmation');
            }

            // A complete response can establish the sequence without operator intervention.
            const { old, latest, intact, command } = await prepareWithdrawal(withdraw, verified);
            await poll('Policy Flushed', 'pause-after-flush ' + command);
            await restartUpdater(device);
            await connect();
            assert.deepEqual(await readFile(receiving), latest);
            await checkPolicyReplay(old, latest);
            await intact(old);
            await checkCannotApply();
            publish();
            await transfer('full', 'Verified');
            assert.equal(hash(await readFile(verified)), digest);
            withdraw();
            await poll(reason);
            await checkWithdrawn();
            console.log('PASS: flushed ' + reason + ' survived before rename, replay refused, full B on reissue');
        }

        publish();
        const prior = policy;
        await transfer('interrupt', 'Interrupted');
        publish();
        const offered = policy;
        await poll('Policy Flushed', 'pause-after-flush download');
        await restartUpdater(device);
        await connect();
        policy = prior;
        await poll('OlderPolicy');
        assert.deepEqual(await readFile(pending), offered);
        policy = offered;
        await transfer('resume', 'Verified', true);
        assert.equal(hash(await readFile(verified)), digest);
        assert.deepEqual(await readFile(saved), offered);
        console.log('PASS: flushed offer refused rollback, fresh confirmation allowed exact resume');

        const [, stop] = withdrawals[0];
        stop();
        mode = 'hold-policy';
        const before = paths.length;
        await restartUpdater(device, () => waitFor(() => heldPolicy, 'policy request in flight'));
        assert.deepEqual(paths.slice(before), ['/policy']);
        assert.deepEqual(await readFile(receiving), Buffer.alloc(16 * 1024));
        await connect();
        await localOnly('PolicyRecoveryRequired');
        assert.deepEqual(await readFile(saved), offered);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: reserved space survived termination with policy response outstanding, no automatic recovery');
    }
    async function checkPolicyReadLocks(connect, firstWithdrawal) {
        for (const [reason, withdraw] of withdrawals) {
            for (const record of [saved, pending]) {
                for (const file of [partial, verified]) {
                    publish();
                    const earlier = policy;
                    const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);
                    if (!firstWithdrawal) {
                        // The withdrawal was already saved before the lock. The server now replays B.
                        await writeFile(record, latest);
                        policy = old;
                    } else if (record === pending) {
                        // Both records still offer B. Only the HTTPS response contains the withdrawal.
                        await writeFile(saved, earlier);
                        await writeFile(pending, old);
                    }
                    await withUnreadablePolicy(record, async () => {
                        await poll('PolicyReadBlocked', command);
                        await checkCannotApply();
                        if (firstWithdrawal) assert.deepEqual(await readFile(withdrawal), latest);
                        await restartUpdater(device);
                        await connect();
                        policy = old;
                        await poll('PolicyReadBlocked');
                        if (!firstWithdrawal) {
                            policy = latest;
                            await poll('PolicyReadBlocked');
                        }
                        await checkCannotApply();
                    });
                    await checkPolicyReplay(old, latest);
                    const files = [basename(file), 'policy.json', 'policy.withdrawal'];
                    if (record === pending) files.push('policy.pending');
                    assert.deepEqual((await readdir(cache)).sort(), files.sort());
                    assert.deepEqual(await readFile(withdrawal), latest);
                    if (record === pending) {
                        await intact(firstWithdrawal ? earlier : old);
                        assert.deepEqual(await readFile(pending), firstWithdrawal ? old : latest);
                    } else await intact(firstWithdrawal ? old : latest);
                    await checkCannotApply();
                    await poll(reason);
                    await checkWithdrawn();
                    console.log('PASS: ' + (firstWithdrawal ? 'first ' : 'stored ') + reason +
                        ', unreadable ' + basename(record) + ' blocked ' +
                        (file === verified ? 'verified' : 'partial') + ' B across restart, replay refused after unlock');
                }
            }
        }
    }
    async function checkWithdrawalLocks(connect) {
        for (const [reason, withdraw] of withdrawals) {
            for (const record of [saved, pending]) {
                for (const file of [partial, verified]) {
                    // An earlier withdrawal predates B. It cannot by itself block a replay of B.
                    withdraw();
                    const earlier = policy;
                    const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);
                    if (record === pending) await writeFile(pending, old);
                    await writeFile(withdrawal, earlier);
                    await withBlockedWithdrawal(record, async () => {
                        await poll('WithdrawalSaveBlocked', command);
                        await checkCannotApply();
                        assert.deepEqual(await readFile(withdrawal), earlier);
                        assert.deepEqual(await readFile(pendingWithdrawal), latest);
                        await restartUpdater(device);
                        await connect();
                        policy = old;
                        await poll('WithdrawalSaveBlocked');
                        await checkCannotApply();
                    });
                    await checkPolicyReplay(old, latest);
                    assert.deepEqual(await readFile(withdrawal), earlier);
                    assert.deepEqual(await readFile(pendingWithdrawal), latest);
                    if (record === pending) assert.deepEqual(await readFile(pending), old);
                    await intact(old);
                    await checkCannotApply();
                    await poll(reason);
                    await checkWithdrawn();
                    console.log('PASS: ' + reason + ', unreadable ' + basename(record) +
                        ' and blocked withdrawal replacement, replay refused for ' +
                        (file === verified ? 'verified' : 'partial') + ' B after restart');
                }
            }
        }
    }
    async function checkWithdrawalOrder(connect, record) {
        const [[, stop], [, changeTarget]] = withdrawals;
        const blocked = record === pendingWithdrawal;
        const hold = blocked ? withBlockedWithdrawal : withUnreadablePolicy;
        const status = blocked ? 'WithdrawalSaveBlocked' : 'PolicyReadBlocked';
        stop();
        const earlier = policy;
        const { old, latest: stopped, intact } = await prepareWithdrawal(stop, partial);
        if (blocked) await writeFile(withdrawal, earlier);
        let changed;
        await hold(saved, async () => {
            await poll(status);
            changeTarget();
            changed = policy;
            await poll(status);
            policy = stopped;
            await poll(status);
            publish();
            await poll(status);
            assert.deepEqual(await readFile(record), changed);
            await restartUpdater(device);
            await connect();
        });
        const reissued = policy;
        policy = stopped;
        await poll('OlderPolicy');
        policy = reissued;
        assert.deepEqual(await readFile(record), changed);
        await writeFile(record, '{');
        await poll('PolicySignature');
        await writeFile(record, old);
        await poll('InvalidPolicy');
        await intact(old);
        await checkCannotApply();
        await writeFile(record, changed);
        await transfer('full', 'Verified');
        assert.equal(hash(await readFile(verified)), digest);
        assert.deepEqual(await readFile(saved), reissued);
        assert.deepEqual((await readdir(cache)).sort(), [digest + '.verified', 'policy.json']);
        stop();
        await poll('Stopped');
        await checkWithdrawn();
        console.log('PASS: newest ' + basename(record) +
            ' survived replay and reissue, damaged or wrong record blocked full transfer until restored');
    }
    async function checkPolicyLocks(connect) {
        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);
                async function stillBlocked() {
                    await checkCannotApply();
                    await intact(old);
                    assert.deepEqual(await readFile(pending), latest);
                    assert.deepEqual((await readdir(cache)).sort(), [basename(file), 'policy.json', 'policy.pending']);
                }
                await withLockedFile(saved, async () => {
                    await poll('PolicySaveBlocked', command);
                    await stillBlocked();
                    await restartUpdater(device);
                    await connect();
                    policy = old;
                    await poll('OlderPolicy');
                    policy = latest;
                    await poll('PolicySaveBlocked');
                    await stillBlocked();
                });
                await checkPolicyReplay(old, latest);
                await stillBlocked();
                // The pending record must be authenticated again before completing the rename.
                await writeFile(pending, '{');
                await poll('PolicySignature');
                await intact(old);
                await checkCannotApply();
                await writeFile(pending, latest);
                await poll(reason);
                await checkWithdrawn();
                console.log('PASS: ' + reason + ', locked policy kept old policy and ' +
                    (file === verified ? 'verified' : 'partial') + ' B, fresh policy saved and B cleared after unlock');
            }
        }
    }
    async function checkCandidateLocks(connect) {
        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                const { old, intact, command } = await prepareWithdrawal(withdraw, file);
                async function stillBlocked() {
                    await intact();
                    await checkCannotApply();
                }
                await withLockedFile(file, async () => {
                    await poll('CandidateLocked', command);
                    await stillBlocked();
                    publish();
                    await poll('CandidateLocked');
                    await stillBlocked();
                    await restartUpdater(device);
                    await connect();
                    await poll('CandidateLocked');
                    await stillBlocked();
                });
                // Releasing the handle does not authorize reuse or bypass a fresh policy check.
                const reissued = policy;
                policy = null;
                await poll('Unavailable');
                policy = old;
                await poll('OlderPolicy');
                await stillBlocked();
                policy = reissued;
                const start = paths.length;
                await transfer('full', 'Verified');
                assert.deepEqual(paths.slice(start), ['/policy', '/manifest', '/agent.exe']);
                assert.deepEqual(await readFile(saved), reissued);
                assert.equal(hash(await readFile(verified)), digest);
                withdraw();
                await poll(reason);
                await checkWithdrawn();
                console.log('PASS: ' + reason + ', locked ' + (file === verified ? 'verified' : 'partial') +
                    ' B blocked apply and reissue across restart, fresh policy and full transfer after unlock');
            }
        }
    }

    async function checkPolicyRestart(connect) {
        async function interruptWithdrawal(withdraw, file) {
            const { old, latest, intact, command } = await prepareWithdrawal(withdraw, file);

            // Stop at the atomic policy rename, before either stale file can be deleted.
            const before = paths.length;
            await step('pause-after-save ' + command, 'Policy Saved');
            assert.deepEqual(paths.slice(before), ['/policy']);
            await intact();
            await restartUpdater(device);
            await connect();
            await checkCannotApply();
            await intact();

            await checkPolicyReplay(old, latest);
            await checkCannotApply();
            await intact();
        }

        for (const [reason, withdraw] of withdrawals) {
            for (const file of [partial, verified]) {
                await interruptWithdrawal(withdraw, file);
                await poll(reason);
                await checkWithdrawn();
                await poll(reason);
                await checkWithdrawn();

                // The feed may already offer B again before the updater sees the withdrawal twice.
                await interruptWithdrawal(withdraw, file);
                publish();
                await transfer('interrupt', 'Interrupted');
                assert.deepEqual(await readFile(saved), policy);
                withdraw();
                await poll(reason);
                await checkWithdrawn();
                console.log('PASS: ' + reason + ' persisted across updater crash, replay refused, stale ' +
                    (file === verified ? 'verified' : 'partial') + ' B discarded on refresh or immediate reissue');
            }
        }
    }

    async function checkSchedule(feed) {
        const minute = 60000;
        const poll = ['/policy'];
        const policyAndManifest = [...poll, '/manifest'];
        const download = [...policyAndManifest, '/agent.exe'];
        async function tick(ms, expected, calls = []) {
            const network = expected === 'Offline' ? 'offline' : 'online';
            const input = ms === 0 ? 'schedule ' + JSON.stringify(feed) : 'tick ' + ms + ' ' + network;
            await step(input, expected);
            assert.deepEqual(paths.splice(0), calls, 'HTTPS requests at ' + ms + ' ms');
        }
        async function at(minutes, ...args) {
            await tick(minutes * minute - 1, 'Idle');
            await tick(minutes * minute, ...args);
        }

        publish({ Expires: Date.now() + 70 * minute });
        mode = 'interrupt';
        await tick(0, 'Interrupted', download);
        await duplicate();
        mode = 'unavailable';
        await at(1, 'Interrupted', download);
        await at(6, 'Interrupted', download);
        await at(15, 'PolicyOnly', poll);
        await at(21, 'Interrupted', download);
        await at(30, 'PolicyOnly', poll);
        assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        mode = 'resume';
        await at(36, 'Verified', download);
        const range = ['bytes=' + cut + '-', tag];
        assert.deepEqual(requests, [[undefined, undefined], range, range, range, range]);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: login poll, 1/5/15/15 minute retries, independent 15-minute polls, exact byte resume');

        await tick(40 * minute, 'Offline');
        await tick(45 * minute, 'Offline');
        await tick(47 * minute, 'Verified', policyAndManifest);
        await tick(47 * minute, 'Idle');
        await tick(60 * minute, 'Idle');
        await at(62, 'Verified', policyAndManifest);
        await at(77, 'PolicyExpired', poll);
        await tick(78 * minute, 'Idle');
        console.log('PASS: offline pause, one immediate recovery poll, new 15-minute cadence and signed expiration');

        publish();
        await writeFile(verified, 'damaged cached file');
        await at(92, 'FileDigest', policyAndManifest);
        await tick(93 * minute, 'Idle');
        await at(107, 'PolicyOnly', poll);
        publish();
        mode = 'forbidden';
        await at(122, 'Rejected', download);
        await tick(123 * minute, 'Idle');
        await at(137, 'PolicyOnly', poll);
        const blocked = policy;
        policy = null;
        await at(152, 'Interrupted', poll);
        policy = blocked;
        await at(153, 'PolicyOnly', poll);
        await tick(153 * minute, 'Idle');
        console.log('PASS: no retry of expired, corrupt or forbidden update, even after a policy outage');

        publish();
        mode = 'interrupt';
        await at(167, 'Interrupted', download);
        await tick(167 * minute + 1, 'Offline');
        await tick(167 * minute + 2, 'PolicyOnly', poll);
        mode = 'resume';
        await at(168, 'Verified', download);
        assert.deepEqual(requests.slice(5), [[undefined, undefined], [undefined, undefined], range]);
        assert.deepEqual((await readdir(cache)).sort(), [digest + '.verified', 'policy.json']);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: retry delay reset to 1 minute, reconnect checked policy without an early file request');

        let start = 169;
        for (const [reason, withdraw] of withdrawals) {
            // A verified B is waiting. A reconnect discovers the change before the next poll.
            const old = policy;
            withdraw();
            const latest = policy;
            await tick(start * minute - 1, 'Offline');
            await tick(start * minute, reason, poll);
            await checkWithdrawn();
            await at(start + 15, reason, poll);
            policy = old;
            await at(start + 30, 'OlderPolicy', poll);
            publish({ Sequence: sequence });
            await at(start + 45, 'ConflictingPolicy', poll);
            assert.deepEqual(await readFile(saved), latest);

            // Only a higher sequence can offer B again. Withdraw it during the first retry delay.
            publish();
            mode = 'interrupt';
            const interrupted = start + 60;
            await at(interrupted, 'Interrupted', download);
            assert.deepEqual(requests.at(-1), [undefined, undefined]);
            assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
            withdraw();
            await tick(interrupted * minute + 1, 'Offline');
            await tick(interrupted * minute + 2, reason, poll);
            await checkWithdrawn();
            await tick((interrupted + 1) * minute, 'Idle');
            await tick((interrupted + 15) * minute + 2, reason, poll);
            await checkWithdrawn();

            publish();
            mode = 'full';
            await tick((interrupted + 16) * minute - 1, 'Offline');
            await tick((interrupted + 16) * minute, 'Verified', download);
            assert.deepEqual(requests.at(-1), [undefined, undefined]);
            assert.equal(hash(await readFile(verified)), digest);
            console.log('PASS: ' + reason + ' cleared verified and partial B, blocked replay and apply, canceled retry');
            start = interrupted + 17;
        }

        // Neither a blocked save nor a blocked deletion should let the old retry run.
        const [reason, withdraw] = withdrawals[0];
        for (const [file, status] of [[partial, 'CandidateLocked'], [saved, 'PolicySaveBlocked']]) {
            withdraw();
            await tick(start * minute - 1, 'Offline');
            await tick(start * minute, reason, poll);
            await checkWithdrawn();
            publish();
            const old = policy;
            mode = 'interrupt';
            await at(start + 15, 'Interrupted', download);
            const retry = (start + 16) * minute;
            const lockedAt = retry - 1;
            withdraw();
            const latest = policy;
            await withLockedFile(file, async () => {
                await tick(lockedAt - 1, 'Offline');
                await tick(lockedAt, status, poll);
                await tick(retry, 'Idle');
                await checkCannotApply();
                publish();
                await tick(lockedAt + 15 * minute, status, poll);
                assert.deepEqual(await readFile(saved), file === saved ? old : latest);
                if (file === saved) assert.deepEqual(await readFile(pending), latest);
                assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
                await checkCannotApply();
            });
            let next = lockedAt + 30 * minute;
            if (file === saved) {
                // The actual pending withdrawal still outranks the installed policy after the save lock is gone.
                await withUnreadablePolicy(pending, async () => {
                    await tick(next, 'PolicyReadBlocked', poll);
                    await checkCannotApply();
                });
                assert.deepEqual(await readFile(saved), old);
                assert.deepEqual(await readFile(pending), latest);
                assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
                next += 15 * minute;
            }
            // The next regular poll can fetch the same reissue without a new sequence.
            mode = 'full';
            await tick(next - 1, 'Idle');
            await tick(next, 'Verified', download);
            assert.deepEqual(requests.at(-1), [undefined, undefined]);
            assert.deepEqual(await readFile(saved), policy);
            assert.deepEqual((await readdir(cache)).sort(), [digest + '.verified', 'policy.json']);
            assert.equal(hash(await readFile(verified)), digest);
            console.log('PASS: ' + status + ' canceled retry, reissue fetched from byte zero after unlock');
            start = Math.ceil(next / minute) + 1;
        }

        // A read failure alone must not discard a resumable transfer or allow its retry to run early.
        withdraw();
        await tick(start * minute - 1, 'Offline');
        await tick(start * minute, reason, poll);
        await checkWithdrawn();
        publish();
        mode = 'interrupt';
        await at(start + 15, 'Interrupted', download);
        const retry = (start + 16) * minute;
        await withUnreadablePolicy(saved, async () => {
            await tick(retry - 2, 'Offline');
            await tick(retry - 1, 'PolicyReadBlocked', poll);
            await tick(retry, 'Idle');
            await checkCannotApply();
        });
        assert.deepEqual(await readFile(saved), policy);
        assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        mode = 'resume';
        await tick(retry + 15 * minute - 2, 'Idle');
        await tick(retry + 15 * minute - 1, 'Verified', download);
        assert.deepEqual(requests.at(-1), range);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: policy read locks blocked scheduled downloads, full reissue or exact resume after unlock');

        // The first withdrawal may expire before the next poll. Its sequence must still prevent replay.
        let lockedAt = retry + 16 * minute;
        let earlier;
        for (const [hold, status, record] of [
            [withUnreadablePolicy, 'PolicyReadBlocked', withdrawal],
            [withBlockedWithdrawal, 'WithdrawalSaveBlocked', pendingWithdrawal],
        ]) {
            const old = policy;
            if (earlier) await writeFile(withdrawal, earlier);
            await tick(lockedAt - 1, 'Offline');
            publish({ Stopped: true, Release: null, ManifestHash: null, Expires: Date.now() + lockedAt + minute });
            const stopped = policy;
            await hold(saved, async () => {
                await tick(lockedAt, status, poll);
                await checkCannotApply();
            });
            policy = old;
            await tick(lockedAt + 15 * minute, 'OlderPolicy', poll);
            await checkCannotApply();
            assert.deepEqual(await readFile(record), stopped);
            assert.deepEqual(await readFile(saved), old);
            assert.equal(hash(await readFile(verified)), digest);
            publish();
            await tick(lockedAt + 30 * minute, 'Verified', download);
            assert.deepEqual(requests.at(-1), [undefined, undefined]);
            assert.equal(hash(await readFile(verified)), digest);
            assert.deepEqual(await readFile(saved), policy);
            assert.deepEqual((await readdir(cache)).sort(), [digest + '.verified', 'policy.json']);
            console.log('PASS: expired ' + basename(record) +
                ' still blocked replay, a higher reissue replaced the entire verified B');
            earlier = stopped;
            lockedAt += 31 * minute;
        }

        withdraw();
        await tick(lockedAt - 1, 'Offline');
        await tick(lockedAt, reason, poll);
        publish();
        mode = 'interrupt';
        await tick(lockedAt + 15 * minute, 'Interrupted', download);
        const blockedAt = lockedAt + 16 * minute - 1;
        await withoutFileCreation(async () => {
            await tick(blockedAt - 1, 'Offline');
            await tick(blockedAt, 'PolicyStorageBlocked');
            await tick(blockedAt + 1, 'Idle');
            await tick(blockedAt + 15 * minute, 'PolicyStorageBlocked');
            await checkCannotApply();
            assert.deepEqual(await readFile(saved), policy);
            assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        });
        mode = 'resume';
        await tick(blockedAt + 30 * minute - 1, 'Idle');
        await tick(blockedAt + 30 * minute, 'Verified', download);
        assert.deepEqual(requests.at(-1), range);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: unwritable cache canceled retry before HTTPS, exact resume at next writable poll');

        // Reconnect just before a retry, then lose permission while the withdrawal is in flight.
        const resetAt = blockedAt + 30 * minute + 1;
        withdraw();
        await tick(resetAt, 'Offline');
        await tick(resetAt + 1, reason, poll);
        publish();
        const offered = policy;
        mode = 'interrupt';
        await tick(resetAt + 1 + 15 * minute, 'Interrupted', download);
        const lostAt = resetAt + 16 * minute;
        await tick(lostAt - 1, 'Offline');
        withdraw();
        const stopped = policy;
        await denyCreationDuringRequest(() => tick(lostAt, 'PolicySaveBlocked', poll), async () => {
            await tick(lostAt + 1, 'Idle');
            await checkCannotApply();
            assert.deepEqual(await readFile(receiving), stopped);
        });
        policy = offered;
        await tick(lostAt + 15 * minute, 'OlderPolicy', poll);
        assert.deepEqual(await readFile(pendingWithdrawal), stopped);
        assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        publish();
        mode = 'full';
        await tick(lostAt + 30 * minute - 1, 'Idle');
        await tick(lostAt + 30 * minute, 'Verified', download);
        assert.deepEqual(requests.at(-1), [undefined, undefined]);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: in-flight stop canceled retry, refused replay and fetched reissued B from byte zero');
    }

    try {
        const feed = { Port: await listen(server), Installation: installation, CandidateRelease: manifest.Release,
            PolicyKey: deployment.key, ManifestKey: release.key, FileKey: code.key };
        if (scenario === 'Scheduled') return await checkSchedule(feed);
        const connect = async () => {
            await observe(folder);
            await step('feed ' + JSON.stringify(feed), 'Feed ready');
        };
        await connect();
        if (commands) {
            publish();
            await transfer('full', 'Verified');
            async function restartDuringReserve(waitForReservation) {
                const start = paths.length;
                await restartUpdater(device, waitForReservation, 'apply-download');
                await connect();
                await step('apply-download', 'NotVerified');
                await step('download', 'Verified');
                assert.deepEqual(paths.slice(start), ['/policy', '/policy', '/manifest']);
            }
            return await commands({ duringPolicy, restartDuringReserve });
        }
        if (scenario === 'Activity') {
            const stage = async () => {
                publish();
                await transfer('full', 'Verified');
            };
            await observe(folder, { Launcher: 'Tray' });
            await stage();
            return await checkActivity({ folder, step, paths, verified, duringPolicy, withdrawals, stage, restarted });
        }
        if (scenario === 'InFlightWithdrawal') return await checkInFlightWithdrawal(connect);
        if (scenario === 'PolicyStorage') return await checkPolicyStorage(connect);
        if (scenario === 'WithdrawalLock') {
            await checkWithdrawalLocks(connect);
            return await checkWithdrawalOrder(connect, pendingWithdrawal);
        }
        if (scenario === 'PolicyReadLock') {
            await checkPolicyReadLocks(connect, true);
            await checkPolicyReadLocks(connect, false);
            return await checkWithdrawalOrder(connect, withdrawal);
        }
        if (scenario === 'PolicyLock') return await checkPolicyLocks(connect);
        if (scenario === 'CandidateLock') return await checkCandidateLocks(connect);
        if (scenario === 'PolicyRestart') return await checkPolicyRestart(connect);
        assert.equal(scenario, 'Registered');
        publish({}, valid, release);
        await reject('PolicySignature');
        publish({ Installation: randomUUID() });
        await reject('PolicyScope');
        publish({ Channel: 'QA' });
        await reject('PolicyScope');
        publish({ Expires: Date.now() });
        await reject('PolicyExpired');
        publish({ Stopped: true });
        await reject('InvalidPolicy');
        publish({ Release: null, ManifestHash: null });
        await reject('InvalidPolicy');
        publish({}, deployment.signed(manifest));
        await reject('ManifestSignature');
        publish({ ManifestHash: hash(valid) }, release.signed({ ...manifest, Release: 'other' }));
        await reject('ManifestMismatch');
        publish({}, release.signed({ ...manifest, Expires: Date.now() }));
        await reject('ManifestExpired');
        publish({}, release.signed({ ...manifest, Product: 'Launcher' }));
        await reject('WrongBuild');
        publish({}, release.signed({ ...manifest, FileSignature: release.signature(agent) }));
        await reject('FileSignature');
        console.log('PASS: scoped policy, manifest binding, independent signatures and expiration before file request');

        publish({}, release.signed({ ...manifest, Size: agent.length - 1 }));
        await transfer('size', 'FileSize');
        publish();
        const previous = policy;
        publish();
        const current = policy;
        await transfer('interrupt', 'Interrupted');
        assert.deepEqual(await readFile(saved), current);
        await reject('NotVerified', 'apply-download');
        policy = previous;
        await reject('OlderPolicy');
        publish({ Sequence: sequence, Release: 'other' });
        await reject('ConflictingPolicy');
        policy = current;
        assert.deepEqual(await readFile(saved), current);
        await writeFile(saved, '{');
        await reject('PolicySignature');
        await writeFile(saved, current);
        await transfer('range', 'InvalidRange', true);
        await transfer('interrupt', 'Interrupted');
        await transfer('etag', 'FileIdentity', true);
        await transfer('damage', 'FileDigest');
        await transfer('full', 'Verified');
        console.log('PASS: persisted policy order, bad range, ETag, size and digest rejected');

        policy = null;
        await reject('Unavailable', 'apply-download');
        publish({ Expires: Date.now() });
        await reject('PolicyExpired', 'apply-download');
        policy = previous;
        await reject('OlderPolicy', 'apply-download');
        for (const [reason, withdraw] of withdrawals) {
            withdraw();
            const before = paths.length;
            await reject(reason, 'apply-download');
            assert.deepEqual(paths.slice(before), ['/policy']);
            await checkWithdrawn();
            publish();
            await transfer('full', 'Verified');
        }
        console.log('PASS: stop and target switch at final policy check prevented replacement and cleared B');
        await writeFile(verified, 'damaged after verification');
        await reject('FileDigest', 'apply-download');
        await reject('NotVerified', 'apply-download');
        await transfer('interrupt', 'Interrupted');
        await transfer('resume', 'Verified', true);
        assert.equal(hash(await readFile(verified)), digest);
        console.log('PASS: unavailable, expired or changed policy and damaged cache refused, exact byte resume');

        // Leave the HTTP response open. Only terminating the updater should interrupt this transfer.
        await unlink(verified);
        publish();
        const persisted = policy;
        const before = requests.length;
        mode = 'stall';
        await restartUpdater(device, () => waitFor(async () => {
            try { return (await stat(partial)).size === cut; }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
        }, 'in-flight partial file', 10000));
        assert.deepEqual(requests.slice(before), [[undefined, undefined]]);
        assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        assert.deepEqual(await readFile(saved), persisted);
        await connect();
        await reject('NotVerified', 'apply-download');
        policy = previous;
        await reject('OlderPolicy');
        publish({ Sequence: sequence, Release: 'other' });
        await reject('ConflictingPolicy');
        policy = persisted;
        assert.deepEqual(await readFile(saved), persisted);
        assert.deepEqual(await readFile(partial), agent.subarray(0, cut));
        await transfer('resume', 'Verified', true);
        assert.equal((await stat(verified)).size, agent.length);
        assert.equal(hash(await readFile(verified)), digest);
        assert.ok(!(await readdir(folder)).includes('update'));
        console.log('PASS: duplicate blocked mid-transfer, restarted updater attached to A and resumed at byte ' + cut);

        // Race a second process against the final policy check, before the short setup lock is held.
        const result = await duringPolicy(['Registered Committed', 'Registered WaitingForConnection'], duplicate);
        assert.equal(requests.length, before + 2);
        return result;
    } finally {
        server.close();
        server.closeAllConnections();
    }
}
