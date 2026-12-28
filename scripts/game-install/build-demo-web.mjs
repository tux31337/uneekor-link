// Build only a disposable static export. Never run the release/upload scripts.
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parseEnv } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = resolve(root, '../uneekor-launcher-web');
const stage = resolve(process.argv[2]);
const staticOnly = process.argv.includes('--static-only');
const pattern = staticOnly ? /^dev-web-[a-f0-9]{8}$/ : /^025-demo-[a-f0-9]{8}$/;
if (dirname(stage) !== resolve(root, 'target') || !pattern.test(basename(stage)))
    throw new Error('Expected a new web build directory');
const web = join(stage, 'web');
mkdirSync(web, { recursive: false });
for (const name of ['src', 'public', 'tsconfig.json', 'package.json', 'next-env.d.ts'])
    cpSync(join(source, name), join(web, name), { recursive: true });
symlinkSync(join(source, 'node_modules'), join(web, 'node_modules'), 'junction');
// Turbopack needs the common root to resolve the junction, but Tailwind
// should only scan the launcher's source tree.
const css = join(web, 'src/app/globals.css');
writeFileSync(css, readFileSync(css, 'utf8').replace("@import 'tailwindcss';",
    "@import 'tailwindcss' source(none);\n@source '..';"));
const settings = parseEnv(readFileSync(join(source, '.env'), 'utf8'));
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' };
for (const [name, value] of Object.entries(settings))
    if (name.startsWith('NEXT_PUBLIC_') && !name.includes('SENTRY')) env[name] = value;
if (!env.NEXT_PUBLIC_API_KEY || !env.NEXT_PUBLIC_REST_API_ENDPOINT?.startsWith('https://'))
    throw new Error('Missing launcher account configuration');
// Keep the same public account setting as the web client. No .env, signing
// material, user session or Sentry upload credentials go into the package.
if (!staticOnly) writeFileSync(join(stage, 'web-key.txt'), env.NEXT_PUBLIC_API_KEY);
const config = {
    output: 'export', distDir: 'build', trailingSlash: true, images: { unoptimized: true },
    reactStrictMode: false,
    turbopack: {
        root: resolve(root, '..'),
        resolveAlias: { cn: './src/lib/utils.ts' },
        rules: { '*.css': { loaders: ['@tailwindcss/turbopack'], as: '*.css' } },
    },
};
writeFileSync(join(web, 'next.config.ts'), 'import type { NextConfig } from "next";\n' +
    'export default function configureNext(phase: string): NextConfig { return ' + JSON.stringify(config) + '; }');
const result = spawnSync(process.execPath, [join(source, 'node_modules/next/dist/bin/next'), 'build'],
    { cwd: web, env, stdio: 'inherit', windowsHide: true });
if (result.status !== 0) throw result.error ?? new Error('Static launcher build failed');
for (const path of ['index.html', 'settings/link/index.html', 'home/index.html', 'version.txt'])
    if (!existsSync(join(web, 'build', path))) throw new Error('Missing static page ' + path);
