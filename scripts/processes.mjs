import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const scratch = await mkdtemp(join(tmpdir(), 'uneekor-link-smoke-'));
const children = new Set();

export function launch(name, args, env, binary, stdin = 'ignore') {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const executable = binary ?? join(resolve(process.env.CARGO_TARGET_DIR || join(root, 'target')), 'debug', name + ext);
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:UNEEKOR_)?LINK_/i.test(key)));
    const child = spawn(executable, args, {
        cwd: scratch,
        env: { ...inherited, ...env },
        stdio: [stdin, 'pipe', 'pipe'],
        windowsHide: true,
    });
    const output = { text: '', error: undefined };
    child.stdout.on('data', (data) => { output.text += data.toString(); });
    child.stderr.on('data', (data) => { output.text += data.toString(); });
    child.on('error', (error) => { output.error = error; });
    children.add(child);
    return { child, output };
}

export async function waitFor(read, label, timeout = 15000) {
    const limit = Date.now() + timeout;
    while (Date.now() < limit) {
        const value = await read();
        if (value) return value;
        await delay(25);
    }
    throw new Error('Timed out waiting for ' + label);
}

export async function stop(child) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
        const stopped = new Promise((resolveExit) => child.once('exit', resolveExit));
        child.kill();
        await stopped;
    }
    children.delete(child);
}

export async function cleanup() {
    for (const child of children) await stop(child);
    if (dirname(resolve(scratch)) === resolve(tmpdir()) && basename(scratch).startsWith('uneekor-link-smoke-')) {
        // WebView2's browser process can release its profile lock just after the WPF host exits.
        await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
}
