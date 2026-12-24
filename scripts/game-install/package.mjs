// 025 1A only. The two payloads are the text fixtures in verify-game-download.ps1.
import { createHash, sign, verify } from 'node:crypto';

export const names = ['GameDay_Update.exe', 'GameDay_Update.nsisbin'];
export const grantLifetime = 15_000;

export function manifest(now) {
    return {
        release_id: 'mock-1.1.0', product: 'GameDay', channel: 'release', install_type: 'update',
        from: '1.0.0', target: '1.1.0', expires: now + 600_000,
        method: 'record-only', check: 'two-binaries-content-and-user', signer: 'mock-publisher',
        files: [
            { name: names[0], size: 36, sha256: 'c43da69d09927c54c1edd6a64103e658deeb8bac1ce9d10c5924a5d9e61d2155' },
            { name: names[1], size: 40, sha256: '9a564ad17cce8a38748c9cb243237819cfe2ed9d192090d9f9aa4551bed4eb30' },
        ],
    };
}

function sha256(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

export function fingerprint(release) {
    return sha256(JSON.stringify(release.body));
}

export function signed(body, key) {
    return { body, signature: sign('sha256', Buffer.from(JSON.stringify(body)), key).toString('base64') };
}

function valid(envelope, key) {
    return !!envelope?.body && typeof envelope.signature === 'string' &&
        verify('sha256', Buffer.from(JSON.stringify(envelope.body)), key, Buffer.from(envelope.signature, 'base64'));
}

export function checkRelease(release, key, now) {
    if (!valid(release, key)) return 'release_signature';
    const m = release.body;
    if (!Number.isSafeInteger(m.expires) || now >= m.expires) return 'release_expired';
    if (m.product !== 'GameDay' || m.channel !== 'release' || m.install_type !== 'update' ||
        m.from !== '1.0.0' || m.target !== '1.1.0' || m.method !== 'record-only' ||
        m.check !== 'two-binaries-content-and-user' || m.signer !== 'mock-publisher')
        return 'unsupported_package';
    if (!Array.isArray(m.files) || m.files.length !== names.length ||
        names.some((name, i) => m.files[i]?.name !== name || !Number.isSafeInteger(m.files[i].size) ||
            m.files[i].size <= 0 || m.files[i].size > 1024 || !/^[a-f0-9]{64}$/.test(m.files[i].sha256)))
        return 'invalid_file_list';
}

// Verify the service's private copies again just before journaling the start.
export function checkPackage(job, release, key, pc, now) {
    const error = checkRelease(release, key, now);
    if (error) return error;
    if (release.body.release_id !== job.release_id || fingerprint(release) !== job.digest) return 'release_changed';
    if (pc.signer !== release.body.signer) return 'wrong_signer';
    for (const { name, size, sha256: hash } of release.body.files) {
        const bytes = pc.files.get(name);
        if (!bytes) return 'file_missing';
        if (bytes.length !== size) return 'file_size';
        if (sha256(bytes) !== hash) return 'file_corrupt';
    }
}

export function checkGrant(job, grant, key, now) {
    if (!valid(grant, key)) return 'grant_signature';
    const g = grant.body;
    if (g.registration !== job.registration || g.job_id !== job.job_id || g.digest !== job.digest)
        return 'grant_mismatch';
    if (!Number.isSafeInteger(g.expires) || now >= g.expires || g.expires > now + grantLifetime)
        return 'grant_expired';
}

export function outcome(m, exit, observed, user) {
    if (exit === 3010) return { phase: 'reboot_required' };
    if (exit == null) return { phase: 'unknown' };
    if (exit !== 0) return { phase: 'failed', reason: 'installer_failed' };
    if (observed.product !== m.product || observed.main !== m.target || observed.shipping !== m.target ||
        observed.content !== true) return { phase: 'repair_required', reason: 'installed_files' };
    if (observed.user !== user || observed.launcher !== m.target)
        return { phase: 'repair_required', reason: 'user_registration' };
    return { phase: 'completed', version: m.target };
}
