import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { build, output, assets } from './build.mjs';

const types = {
    '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml',
    '.yaml': 'application/yaml', '.json': 'application/json',
};

export function contentType(file) {
    return (types[extname(file)] ?? 'text/plain') + '; charset=utf-8';
}

export function docsServer(directory = output) {
    return createServer(async (req, res) => {
        const path = req.url.split('?')[0];
        if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
        if (path === '/' || path === '/docs') return res.writeHead(302, { Location: '/docs/' }).end();
        const file = path === '/docs/' ? 'index.html' : path.slice('/docs/'.length);
        if (!path.startsWith('/docs/') || !assets.includes(file)) return res.writeHead(404).end();
        try {
            const content = await readFile(join(directory, file));
            res.writeHead(200, {
                'Content-Type': contentType(file),
                'Content-Security-Policy': "default-src 'self'; connect-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'no-store',
            });
            res.end(content);
        } catch {
            res.writeHead(404).end();
        }
    });
}

if (import.meta.main) {
    await build();
    const server = docsServer();
    server.listen(Number(process.argv[2] || 8808), '127.0.0.1', () => {
        console.log('Uneekor Link API   http://127.0.0.1:' + server.address().port + '/docs/');
    });
}
