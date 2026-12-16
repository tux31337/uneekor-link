import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createLinkClient, LinkHttpError } from '../../packages/mobile-client/src/index.ts';
import { qrSettings, waitForLogin } from '../account-qr/index.mjs';
import { withQrSession } from '../account-qr/session.mjs';
import { readLauncherEnv } from '../check-account.mjs';

async function readRegistration(signal) {
    const script = fileURLToPath(new URL('./ReadRegistration.ps1', import.meta.url));
    const result = await promisify(execFile)('powershell.exe', ['-NoProfile', '-File', script],
        { signal, timeout: 15000, windowsHide: true, maxBuffer: 4096 }).catch(() => null);
    if (!result) throw new Error('Debug 런처의 설정 화면이나 트레이 등록 창에서 등록 QR이 가려지지 않았는지 확인하세요.');
    return result.stdout.trim();
}

export async function registerAndOpen(phone, qr, ask, signal, log = console.log) {
    const { name, controller_token } = await phone.previewFirstPc(qr);
    log('등록할 PC  ' + name);
    log('이 시험 세션은 이 계정의 모든 등록 PC를 제어할 수 있습니다. 이번 로컬 서버에만 등록됩니다.');
    if (await ask('등록하려면 register를 입력하세요. ') !== 'register') return;
    signal.throwIfAborted();
    const { default_device_id: device } = await phone.confirmFirstPc(qr, controller_token);
    if ((await phone.controllerStatus(controller_token)).device_id !== device) {
        throw new Error('기본 PC를 확인하지 못했습니다.');
    }

    let snapshot;
    const unsubscribe = phone.subscribe(value => { snapshot = value; }, state => {
        if (state === 'disconnected') snapshot = undefined;
    });
    try {
        await until(() => snapshot?.devices.some(d => d.id === device && d.online), signal, 90000);
        if (await ask('PC가 온라인입니다. 런처를 열려면 open을 입력하세요. ') !== 'open') return;
        signal.throwIfAborted();
        const { id } = await phone.openLauncher(device, randomUUID(), controller_token);
        const result = await until(() => snapshot?.recent_commands.find(c => c.id === id && c.outcome), signal, 20000);
        const saved = await phone.command(id);
        if (saved.id !== id || saved.device_id !== device || result.device_id !== device ||
            saved.state !== result.state || saved.outcome !== result.outcome ||
            saved.observed_at_ms !== result.observed_at_ms || saved.updated_at_ms !== result.updated_at_ms) {
            throw new Error('명령 구독과 서버 조회 결과가 다릅니다.');
        }
        log([id, result.state, result.outcome, result.observed_at_ms ?? '—', result.updated_at_ms].join(' · '));
        if (result.state !== 'succeeded' || result.outcome !== 'window_visible' || result.observed_at_ms == null) {
            throw new Error('창 표시를 확인하지 못했습니다.');
        }
    } finally {
        unsubscribe();
    }
}

async function until(read, signal, timeout) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
    for (;;) {
        deadline.throwIfAborted();
        const value = read();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 200));
    }
}

export async function runController(origin, input, signal) {
    if (!/^https:\/\/localhost:\d+$/.test(origin)) throw new Error('전용 로컬 서버가 필요합니다.');
    const ask = text => input.question(text, { signal });
    const settings = qrSettings(await readLauncherEnv());
    if (await ask('런처 오너 로그인 후 시험 로그인 QR을 발급하려면 login을 입력하세요. ') !== 'login') return;
    const id = randomUUID();
    const payload = await waitForLogin(settings, id, AbortSignal.any([signal, AbortSignal.timeout(180000)]));
    await withQrSession(settings, id, payload, async credentials => {
        const phone = createLinkClient(origin, () => credentials);
        if (await ask('런처 설정 → Uneekor Link 또는 트레이 등록 창에서 등록 QR을 띄운 뒤 scan을 입력하세요. ') !== 'scan') return;
        const qr = await readRegistration(signal);
        try {
            await registerAndOpen(phone, qr, ask, signal);
        } catch (error) {
            if (error instanceof LinkHttpError && error.status === 404) {
                throw new Error('런처 오너와 시험 로그인 계정이 같은지, 등록 QR이 유효한지 확인하세요.');
            }
            throw error;
        }
    });
}
