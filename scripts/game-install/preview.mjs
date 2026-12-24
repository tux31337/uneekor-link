import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { Simulation } from './simulation.mjs';

const files = new Map();
for (const [name, type] of Object.entries({
    'index.html': 'text/html', 'style.css': 'text/css', 'app.js': 'text/javascript',
    'gameday.webp': 'image/webp', 'uneekor.svg': 'image/svg+xml',
})) {
    files.set(name === 'index.html' ? '/' : '/' + name, {
        type, data: readFileSync(new URL('./preview/' + name, import.meta.url)),
    });
}

export async function preview(readTime = () => performance.now(), launcherFiles = new Map()) {
    // Both the release and the grant use integer milliseconds, even on the high-resolution PC clock.
    const clock = () => Math.floor(readTime());
    const simulation = new Simulation();
    const server = createServer(async (req, res) => {
        // The launcher inserts toast styles and uses an inline SVG mask for its spinner.
        const launcherPolicy = req.url === '/launcher/'
            ? "; style-src-elem 'self' 'unsafe-inline'; img-src 'self' data:"
            : '';
        const send = (status, type = 'text/plain', data = '') => {
            res.writeHead(status, {
                'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
                'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" + launcherPolicy,
            });
            res.end(data);
        };
        if (req.headers.host !== host) return send(403);
        const file = files.get(req.url) ?? launcherFiles.get(req.url);
        if (req.method === 'GET' && file) return send(200, file.type, file.data);
        if (req.url !== '/state') return send(404);
        if (req.method === 'GET') {
            simulation.advance(clock());
            return send(200, 'application/json', JSON.stringify(simulation.snapshot()));
        }
        if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
            return send(403);
        let input;
        try {
            let body = '';
            for await (const chunk of req) {
                if (body.length + chunk.length > 512) return send(413);
                body += chunk;
            }
            input = JSON.parse(body);
            if (!input || typeof input.action !== 'string') return send(400);
        } catch {
            return send(400);
        }
        try {
            send(200, 'application/json', JSON.stringify(simulation.command(input, clock())));
        } catch (error) {
            console.error('Preview action failed', error);
            send(500);
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const host = '127.0.0.1:' + server.address().port;
    const origin = 'http://' + host;
    const timer = setInterval(() => simulation.advance(clock()), 200);
    server.once('close', () => {
        clearInterval(timer);
        simulation.close();
    });
    return { origin, server };
}

if (import.meta.main) {
    const { origin } = await preview();
    console.log('GameDay 로컬 모의 업데이트 · ' + origin + '/  (Ctrl+C로 종료)');
}
