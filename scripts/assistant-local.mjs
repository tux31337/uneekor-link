// Loopback only. The authenticated Rust endpoint gets synthetic identities from this HTTPS peer.
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:https';
import { join, resolve } from 'node:path';
import { createCertificates, listen, root } from './local-tls.mjs';
import { launch, scratch, waitFor } from './processes.mjs';

export const account = { client_id: 'local-A', access_token: 'synthetic-local-A' };
export async function localAssistant({ relay, proxy = false, androidAccounts, chat = false, ownerOf = id => id, trialOwner, devAccounts, live = false } = {}) {
    await createCertificates();
    const mock = createServer(
        {
            cert: await readFile(join(scratch, 'test.pem')),
            key: await readFile(join(scratch, 'test.key')),
        },
        (req, res) => {
            const id = req.headers['client-id'];
            const recognized = androidAccounts
                ? id && androidAccounts.get(req.headers['access-token']) === id
                : ['local-A', 'local-B'].includes(id) && req.headers['access-token'] === 'synthetic-' + id;
            const player = req.method === 'PUT' && /^\/v2\/oldmyuneekor\/report\/\d+\/user-info$/.test(req.url);
            if (!recognized || (req.method !== 'POST' && !player)) return res.writeHead(401).end();
            if (req.url === '/accounts/info' && req.headers['api-key'] === 'account') {
                return res.end(JSON.stringify({ result: 'ok', data: { account_uid: ownerOf(id), client_id: id } }));
            }
            if (relay && req.headers['api-key'] === 'relay') return relay(req, res);
            res.writeHead(404).end();
        },
    );
    const port = await listen(mock);
    try {
        const key = join(scratch, 'account'),
            report = join(scratch, 'relay');
        await writeFile(key, 'account');
        if (relay) await writeFile(report, 'relay');
        const ownerFile = join(scratch, 'trial-owner');
        if (trialOwner) await writeFile(ownerFile, createHash('sha256').update('account:' + trialOwner).digest());
        const accounts = join(scratch, 'dev-accounts');
        if (devAccounts) await writeFile(accounts, Buffer.concat(devAccounts.map(id => createHash('sha256').update('account:' + id).digest())));
        const name = process.platform === 'win32' ? 'link-server.exe' : 'link-server';
        const binary = join(scratch, name);
        await copyFile(resolve(process.env.CARGO_TARGET_DIR || 'target', 'debug', name), binary);
        const server = launch(
            'link-server',
            [],
            {
                LINK_MODE: 'shared-pc',
                LINK_BIND: '127.0.0.1',
                LINK_PORT: '0',
                LINK_ACCOUNT_CA: root,
                LINK_ACCOUNT_URL: 'https://127.0.0.1:' + port + '/accounts/info',
                LINK_API_KEY_FILE: key,
                LINK_SERVER_DB: join(scratch, 'test.sqlite'),
                LINK_TRUST_PROXY: proxy ? '1' : '0',
                ...(relay && { LINK_REPORT_KEY_FILE: report }),
                ...(live && { LINK_REPORT_LIVE: '1' }),
                ...(chat && { LINK_CHAT_SYNC: '1', ...(relay && { LINK_REPORT_REQUESTS: '1' }) }),
                ...(devAccounts && { LINK_CHAT_ACCOUNTS_FILE: accounts, LINK_REPORT_REQUESTS: '1' }),
                ...(trialOwner && { LINK_TRIAL_OWNER_FILE: ownerFile, LINK_REPORT_REQUESTS: '1' }),
            },
            binary,
        );
        const origin = await waitFor(() => {
            if (server.output.error) throw server.output.error;
            if (server.child.exitCode !== null) throw Error(server.output.text);
            return server.output.text.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        }, 'assistant server');
        return { server, origin, mock };
    } catch (error) {
        mock.close();
        throw error;
    }
}
