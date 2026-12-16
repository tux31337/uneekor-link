// The test runner substitutes a fresh salt and a role-specific loopback URL for each run.
const salt = '__SALT__';
const url = '__URL__';
const launcherKey = '__LAUNCHER_KEY__';
export const active = () => Date.now() < Number('__EXPIRES__');

export function send(body: string) {
    return fetch(url, {
        method: 'POST',
        headers: launcherKey ? { 'X-Link-Check': launcherKey } : undefined,
        credentials: 'omit',
        redirect: 'error',
        body,
    });
}

export async function report(
    profile: { account_uid: string; client_id?: string },
    uid: string,
    clientId: string,
    digest: (value: string) => Promise<string>,
    isCurrent: () => boolean,
) {
    if (!uid?.trim() || !clientId?.trim() || profile.account_uid !== uid || profile.client_id !== clientId) return;
    const account = await digest(salt + '/account/' + uid);
    const client = await digest(salt + '/client/' + clientId);
    if (!active() || !isCurrent()) return;
    return send(account + ':' + client);
}
