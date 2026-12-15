import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

export async function openPage() {
    const path = '/' + randomUUID();
    const nonce = randomUUID();
    let png;
    const server = createServer((req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'; img-src data:; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`);
        if (!png || req.headers.host !== host || req.url !== path || !['GET', 'HEAD'].includes(req.method)) {
            res.writeHead(404).end();
            return;
        }
        if (req.method === 'HEAD') {
            res.writeHead(204).end();
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="ko"><meta charset="utf-8"><title>Uneekor Link 계정 검사</title>
<style nonce="${nonce}">
body{margin:8vh auto;text-align:center;background:#f4f6f8;color:#142333;font:17px/1.6 system-ui}
h1{font-size:26px}img{width:min(55vh,90vw,480px);border-radius:16px}p{margin:12px}
</style>
<h1>Uneekor Link 시험 로그인</h1>
<main><p>시험 계정으로 로그인한 휴대폰에서 QR을 스캔하고<br>Uneekor App에서 로그인을 승인하세요.</p>
<img alt="시험 로그인용 일회용 QR" src="data:image/png;base64,${png.toString('base64')}">
<p>시험 세션은 검사 후 로그아웃됩니다. QR을 공유하지 마세요.</p></main>
<script nonce="${nonce}">
const main = document.querySelector('main');
function end() {
    main.textContent = 'QR 표시가 끝났습니다. 터미널에서 검사 결과를 확인하세요.';
}
async function check() {
    try {
        if ((await fetch(location.href, {method:'HEAD', cache:'no-store'})).ok) {
            setTimeout(check, 1000);
            return;
        }
    } catch {}
    end();
}
addEventListener('pagehide', end);
check();
</script></html>`);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const host = '127.0.0.1:' + server.address().port;
    return {
        show(image) {
            png = image;
            return 'http://' + host + path;
        },
        close() {
            png = undefined;
            server.close();
            server.closeAllConnections();
        },
    };
}
