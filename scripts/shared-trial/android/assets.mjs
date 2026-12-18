import { readFile, writeFile, copyFile, mkdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';

const [origin, out] = process.argv.slice(2);
const parsed = new URL(origin);
if (origin !== parsed.origin || parsed.protocol !== 'https:' || parsed.port || parsed.hostname === 'localhost' ||
    /^127\./.test(parsed.hostname)) throw Error('Expected the trusted HTTPS origin');
const file = suffix => readFile(new URL(suffix, import.meta.url), 'utf8');
const app = await file('trial.js');
const sdk = stripTypeScriptTypes(await file('../../../packages/mobile-client/src/index.ts'));
const qr = await file('node_modules/jsqr/dist/jsQR.js');
if ([app, sdk, qr].some(s => s.includes('</script'))) throw Error('Unsafe embedded source');
const html = (await file('index.html'))
    .replace('@@APP@@', () => app)
    .replaceAll('@@ORIGIN@@', origin).replaceAll('@@WS@@', origin.replace('https:', 'wss:'))
    .replace('@@SDK@@', () => sdk).replace('@@QR@@', () => qr);
await mkdir(out, { recursive: true });
await writeFile(join(out, 'index.html'), html);
await writeFile(join(out, 'origin.txt'), origin);
await copyFile(new URL('node_modules/jsqr/LICENSE', import.meta.url), join(out, 'jsqr-LICENSE.txt'));
