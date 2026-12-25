import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { join } from 'node:path';
import tls from 'node:tls';
import { launch, scratch, waitFor } from './processes.mjs';

export const host = '127.0.0.1';
export const root = join(scratch, 'root.pem');

export async function listen(server) {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
    return server.address().port;
}

export async function createCertificates() {
    const openssl = (...args) => execFileSync(process.env.OPENSSL ?? 'openssl', args, {
        cwd: scratch, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Test Root',
        '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'root.key', '-out', 'root.pem');
    openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'test.key', '-out', 'test.csr');
    await writeFile(join(scratch, 'ext'), 'subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n');
    openssl('x509', '-req', '-in', 'test.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial',
        '-days', '1', '-extfile', 'ext', '-out', 'test.pem');
    await unlink(join(scratch, 'root.key'));
    tls.setDefaultCACertificates([...tls.getCACertificates('default'), await readFile(root, 'utf8')]);
}

export async function startAccountServer({ mode, endpoint, keyFile, ca, port = 0, binary, trustProxy = true, mockKey, windowControlsOnly, gameStart, gameUpdate, updateTrial,
    admin, database = join(scratch, 'link.sqlite3') }) {
    const server = launch('link-server', [], {
        LINK_MODE: mode, LINK_BIND: host, LINK_PORT: String(port), LINK_TRUST_PROXY: trustProxy ? '1' : '0',
        LINK_ACCOUNT_URL: endpoint,
        ...(windowControlsOnly ? { LINK_WINDOW_CONTROLS_ONLY: '1' } : {}),
        ...(gameStart ? { LINK_GAME_START: '1' } : {}),
        ...(gameUpdate ? { LINK_TEST_GAME_UPDATE: '1' } : {}),
        ...(gameUpdate && /^--game-download-(engine|setup)$/.test(process.argv[3]) ? { LINK_TEST_LAUNCHER_INSTALL: '1' } : {}),
        ...(gameUpdate && ['--game-download-release', '--game-download-cache', '--game-download-registration',
            '--game-download-review'].includes(process.argv[3]) ? { LINK_GAME_DOWNLOAD: '1' } : {}),
        ...(updateTrial ? { LINK_TEST_UPDATE: '1' } : {}),
        ...(admin?.catalog ? { LINK_AGENT_CATALOG: admin.catalog, LINK_AGENT_OPERATORS: admin.operators } : {}),
        ...(admin ? {
            LINK_ADMIN_PORT: admin.port, LINK_ADMIN_TOKEN_FILE: admin.file,
            LINK_ADMIN_TEST_CERT_EXPIRES_MS: String(new X509Certificate(await readFile(join(scratch, 'test.pem'))).validToDate.getTime()),
        } : {}),
        ...(admin?.reset ? { LINK_ADMIN_RESET_TOKEN_FILE: admin.reset.file } : {}),
        ...(admin?.phoneReset ? { LINK_ADMIN_PHONE_RESET_TOKEN_FILE: admin.phoneReset.file } : {}),
        ...(admin?.memberReset ? { LINK_ADMIN_MEMBER_RESET_TOKEN_FILE: admin.memberReset.file } : {}),
        ...(admin?.accountReset ? { LINK_ADMIN_ACCOUNT_RESET_TOKEN_FILE: admin.accountReset.file } : {}),
        ...(admin?.trialReset ? { LINK_ADMIN_TRIAL_RESET_TOKEN_FILE: admin.trialReset.file } : {}),
        ...(admin?.virtualPc ? { LINK_ADMIN_VIRTUAL_PC_TOKEN_FILE: admin.virtualPc.file } : {}),
        ...(mockKey ? { LINK_CONTROLLER_MOCK_KEY_FILE: mockKey } : {}),
        ...(ca ? { LINK_ACCOUNT_CA: ca } : {}), LINK_API_KEY_FILE: keyFile, LINK_SERVER_DB: database,
    }, binary);
    const boundPort = await waitFor(() => {
        if (server.output.error) throw server.output.error;
        if (server.child.exitCode !== null) throw new Error(server.output.text);
        return server.output.text.match(/http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    }, 'account server');
    return { server, port: boundPort };
}

export async function startProxy(port, agentRoute = '') {
    const temp = net.createServer();
    const proxyPort = await listen(temp);
    await new Promise(resolve => temp.close(resolve));
    const origin = 'https://localhost:' + proxyPort;
    const config = await readFile(new URL('../deploy/Caddyfile', import.meta.url), 'utf8');
    await writeFile(join(scratch, 'Caddyfile'), config.replace('admin off', 'admin off\n\tauto_https off\n\tskip_install_trust')
        .replace('{$LINK_DOMAIN} {', '{$LINK_DOMAIN} {\n\tbind 127.0.0.1\n\ttls test.pem test.key' + agentRoute));
    const proxy = launch('caddy', ['run', '--config', 'Caddyfile'], {
        LINK_DOMAIN: origin, LINK_UPSTREAM: host + ':' + port,
        APPDATA: scratch, XDG_DATA_HOME: scratch, XDG_CONFIG_HOME: scratch,
    }, process.env.CADDY ?? 'caddy');
    await waitFor(async () => {
        if (proxy.output.error) throw proxy.output.error;
        if (proxy.child.exitCode !== null) throw new Error(proxy.output.text);
        return (await fetch(origin + '/healthz').catch(() => null))?.status === 204;
    }, 'Caddy HTTPS');
    return origin;
}
