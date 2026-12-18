import { readFile, writeFile } from 'node:fs/promises';
import qrcode from '../phone/node_modules/qrcode-generator/dist/qrcode.mjs';
import { createSharedTestClient } from '../../packages/mobile-client/src/index.ts';

// Only write to the same user-restricted folder as the original session.
for (const role of ['phone', 'owner', 'member']) {
    const dir = new URL('../../state/shared-014/', import.meta.url);
    const session = JSON.parse(await readFile(new URL(role + '.json', dir), 'utf8'));
    createSharedTestClient('https://example.com', session);
    const { test_client_id, test_token } = session;
    const qr = qrcode(0, 'M');
    qr.addData(JSON.stringify({ role: 'shared-test', test_client_id, test_token }));
    qr.make();
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
    <title>Link Trial · ${role}</title>
    <style>body{font:18px/1.6 sans-serif;text-align:center;margin:4vh auto;color:#172c47}
    img{width:min(70vw,58vh,540px);image-rendering:pixelated}small{color:#8d3636}</style>
    <h1>Link Trial · ${role} 시험 계정</h1>
    <p>Android에서 시험 계정 QR을 스캔하고 이 창을 닫으세요.<br>그다음 런처 설정에서 PC 등록 QR을 스캔하세요.</p>
    <img alt="시험 계정 QR" src="${qr.createDataURL(8)}"><br>
    <small>이 QR은 비밀번호와 같습니다. 녹화하거나 공개 채널에 올리지 마세요.</small></html>`;
    await writeFile(new URL(role + '-login.html', dir), html);
}
