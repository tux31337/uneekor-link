import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preview } from './preview.mjs';

const checkout = resolve(import.meta.dirname, '../../../uneekor-launcher-web');
const local = name => fileURLToPath(new URL('./launcher/' + name, import.meta.url));
const types = {
    '.css': 'text/css', '.js': 'text/javascript', '.webp': 'image/webp', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
};

// Build the checkout's actual HomeTile in memory. Never serve the checkout, its
// Next config, public directory or .env files through the preview server.
export async function buildCard({ wpf = false, web = checkout, nativeUpdater = false, linkTransfer = false } = {}) {
    const require = createRequire(resolve(web, 'package.json'));
    const { build } = require('vite');
    const tailwind = require('@tailwindcss/vite').default;
    const { output } = await build({
        root: web, base: '/launcher/', configFile: false, envDir: false, publicDir: false,
        logLevel: 'error',
        plugins: [tailwind()],
        resolve: {
            dedupe: ['react', 'react-dom'],
            alias: [
                { find: '@', replacement: resolve(web, 'src') },
                { find: /^cn$/, replacement: resolve(web, 'src/lib/utils.ts') },
                { find: /^next\/(image|navigation)$/, replacement: local('browser.jsx') },
                // The WPF trial renders the checkout's home page with a read-only remote job.
                ...(nativeUpdater || linkTransfer ? [] : [
                    { find: /^\.\/software-card-action$/, replacement: local(wpf ? 'wpf-action.jsx' : 'action.jsx') },
                ]),
                ...(wpf ? [{ find: /^\.\.\/hooks\/use-home-device-readiness$/, replacement: local('wpf-action.jsx') }] : []),
            ],
        },
        build: {
            write: false, cssCodeSplit: false,
            rolldownOptions: {
                input: local(linkTransfer ? (wpf ? 'transfer-controls.jsx' : 'link-transfer.jsx')
                    : nativeUpdater ? 'remote-updater.jsx' : wpf ? 'wpf.jsx' : 'main.jsx'),
                output: { entryFileNames: 'main.js', assetFileNames: 'assets/[name][extname]' },
            },
        },
    });
    const files = new Map([['/launcher/', { type: 'text/html', data: readFileSync(local('index.html')) }]]);
    for (const file of output) {
        const type = types[extname(file.fileName)];
        if (type) files.set('/launcher/' + file.fileName, { type, data: file.code ?? file.source });
    }
    return files;
}

// The adjacent checkout can be on a branch without the Link controls. Only extract the
// reviewed sources, and disconnect the dependency junction before removing the temp tree.
export async function withWebSnapshot(build) {
    if (!process.argv.includes('--web-snapshot')) return build();
    const folder = await mkdtemp(join(tmpdir(), 'link025-web-'));
    const web = join(folder, 'web');
    const modules = join(folder, 'node_modules');
    const archive = join(folder, 'web.tar');
    try {
        await mkdir(web);
        execFileSync('git', ['-C', checkout, 'archive', '-o', archive,
            'd792ce23ae29801e3a71114ae7a28439f1441959', 'src', 'package.json'], { windowsHide: true });
        execFileSync('tar.exe', ['-xf', archive, '-C', web], { windowsHide: true });
        await symlink(join(checkout, 'node_modules'), modules, 'junction');
        try { return await build(web); }
        finally { await unlink(modules); }
    } finally { await rm(folder, { recursive: true, force: true }); }
}

export async function launcherPreview(readTime) {
    return preview(readTime, await withWebSnapshot(web => buildCard({ web })));
}

// Both the screen checks and the phone/PC control test use this isolated WebView stand-in.
export async function openTransferPage() {
    const { chromium } = createRequire(join(checkout, 'package.json'))('@playwright/test');
    const assets = await buildCard({ linkTransfer: true });
    const browser = await chromium.launch({ headless: true, executablePath: process.env.LINK_TEST_CHROMIUM });
    try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(5000);
        await page.route('**/*', route => {
            const uri = new URL(route.request().url());
            const asset = uri.origin === 'https://launcher.test' && assets.get(uri.pathname);
            if (!asset) return route.abort();
            return route.fulfill({ contentType: asset.type, body: typeof asset.data === 'string' ? asset.data : Buffer.from(asset.data) });
        });
        return { page, errors, browser };
    } catch (error) {
        await browser.close();
        throw error;
    }
}

if (import.meta.main) {
    const { origin } = await launcherPreview();
    console.log('GameDay 로컬 모의 업데이트 · Ctrl+C로 종료');
    console.log('런처 카드   ' + origin + '/launcher/');
    console.log('모바일 화면 ' + origin + '/');
}
