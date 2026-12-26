import { setTimeout as delay } from 'node:timers/promises';
import { command, shell } from './android-device.mjs';

export async function screen(run = command) {
    const xml = await run('exec-out', 'uiautomator', 'dump', '/dev/tty');
    const nodes = [];
    for (const [tag] of xml.matchAll(/<node [^>]*>/g)) {
        const attr = name => new RegExp(' ' + name + '="([^"]*)"').exec(tag)?.[1] ?? '';
        const [x1, y1, x2, y2] = attr('bounds').match(/\d+/g)?.map(Number) ?? [];
        if (x2 <= x1 || y2 <= y1 || !y2) continue;
        const kind = attr('class');
        const label = kind === 'android.widget.EditText'
            ? (attr('content-desc') === 'Simulated scanner' ? 'Simulated scanner' : kind)
            : attr('content-desc') || attr('text');
        if (label) nodes.push({ label, x: Math.floor((x1 + x2) / 2), y: Math.floor((y1 + y2) / 2) });
    }
    return nodes;
}

export async function wait(pattern, timeout = 18000) {
    const limit = Date.now() + timeout;
    let nodes;
    do {
        nodes = await screen();
        // Expo can still present its tools on the first launch after skipping onboarding.
        const close = nodes.find(node => node.label === 'Close');
        if (close && nodes.some(node => node.label === 'Reload')) {
            await shell('input', 'tap', close.x, close.y);
            await delay(500);
            continue;
        }
        const found = nodes.find(node => pattern.test(node.label));
        if (found) return found;
        await delay(350);
    } while (Date.now() < limit);
    throw Error('No Android control ' + pattern + ' on ' + nodes.map(n => n.label).slice(0, 15).join(' | ').slice(0, 310));
}

export async function tap(...args) {
    const target = await wait(...args);
    await shell('input', 'tap', target.x, target.y);
    await delay(300);
}

// The Agent tab contains both registration and the owner's software list.
// Scroll before issuing the short-lived QR so layout and device startup cannot consume its TTL.
export async function agentRow(pattern) {
    await delay(600);
    await shell('input', 'swipe', 820, 1740, 820, 600, 400);
    await delay(550);
    await wait(pattern);
}

export async function openDownloads() {
    const downloads = /^Downloads and installs\b/;
    await agentRow(downloads);
    await tap(downloads);
}

export async function leaveDownloads() {
    await shell('input', 'keyevent', 'KEYCODE_BACK');
    await tap(/^Home\b/);
}
