import { randomBytes, randomUUID } from 'node:crypto';

// Only the loopback account service issues credentials. Android uses its normal
// sign-in form, HttpClient, SecureStore, controller registration and Link client.
export function androidAccount(accounts, uid = 'one') {
    const email = uid + '@example.com';
    const password = randomBytes(12).toString('hex');
    let token;
    return {
        email, password,
        async handle(req, res) {
            const id = req.headers['client-id'];
            const reply = data => res.writeHead(200, { 'Content-Type': 'application/json' })
                .end(JSON.stringify({ result: 'ok', data }));
            if (req.method === 'POST' && req.url === '/accounts/authorize' &&
                /^[0-9a-f-]{36}$/i.test(id)) {
                let body = '';
                for await (const chunk of req) {
                    body += chunk;
                    if (body.length > 1024) return res.writeHead(413).end();
                }
                // Two overlapping sign-ins can both enter before the request body is complete.
                if (token) return res.writeHead(403).end();
                const credentials = JSON.parse(body);
                if (credentials.email !== email || credentials.password !== password || credentials.client_id !== id)
                    return res.writeHead(401).end();
                token = randomUUID();
                accounts.set(token, id);
                const now = Math.floor(Date.now() / 1000);
                console.log('PASS Android sign-in with a device-generated client ID');
                return reply({ access_token: token, issued_at: now, expires_at: now + 1800,
                    refresh_token: randomUUID(), refresh_token_expires_at: now + 3600,
                    account_uid: uid, client_id: id, permissions: [1] });
            }
            if (!token || req.headers['access-token'] !== token || id !== accounts.get(token)) {
                return res.writeHead(403).end();
            }
            if (req.url === '/accounts/info') return reply({
                account_uid: uid, account_id: uid, client_id: id, login_id: email, email,
                name: 'Link QA', profile: { first_name: 'Link', last_name: 'QA' }, settings: {},
                is_active: true, is_insider: 'N', is_pro: 'N', is_commercial: 'N', is_lhuser: 'N',
            });
            if (req.url === '/notifications') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('[]');
            if (req.url.startsWith('/hardware/inventory?')) return reply([]);
            return res.writeHead(404).end();
        },
    };
}
