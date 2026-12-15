import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import { readLauncherEnv, sharedApi } from '../check-account.mjs';
import { openPage } from './page.mjs';
import { checkQrSession } from './session.mjs';

export function qrSettings({ local, web }) {
    const socketUrl = 'wss://ws.golfsvc.com';
    if (web.NEXT_PUBLIC_QRLOGIN_WEBSOCKET_SERVER !== socketUrl) {
        throw new Error('런처 웹의 공유 QR 로그인 서버 주소를 확인하세요.');
    }
    return { ...sharedApi(local, web), socketUrl };
}

async function requestImage(endpoint, clientId, signal) {
    const url = new URL('../qrcodelogin/qrcode/' + clientId + '?multi=false', endpoint);
    const response = await fetch(url, {
        redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/png') {
        throw new Error('QR 응답 오류');
    }
    const image = Buffer.from(await response.arrayBuffer());
    if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('QR 형식 오류');
    return image;
}

export async function waitForLogin({ endpoint, key, socketUrl }, clientId, signal, log = console.log, connect = io) {
    const page = await openPage();
    const controller = new AbortController();
    let socket;
    try {
        socket = connect(socketUrl, {
            path: '/qrlogin', transports: ['websocket'], auth: { 'api-key': key, 'client-id': clientId },
            autoConnect: false, reconnection: false, timeout: 8000, forceNew: true,
        });
        return await new Promise((resolve, reject) => {
            const stop = () => reject(new Error('QR 로그인 대기가 끝났습니다.'));
            if (signal.aborted) return stop();
            signal.addEventListener('abort', stop, { once: true, signal: controller.signal });
            const disconnected = () => reject(new Error('QR 로그인 서버 연결이 거절되거나 끊겼습니다.'));
            socket.once('connect_error', disconnected);
            socket.once('error', disconnected);
            socket.once('disconnect', disconnected);
            socket.once('login', resolve);
            socket.once('connect', async () => {
                try {
                    const image = await requestImage(endpoint, clientId, controller.signal);
                    if (!controller.signal.aborted) log('이 PC에서 시험 로그인 QR 열기  ' + page.show(image));
                } catch {
                    reject(new Error('일회용 로그인 QR을 불러오지 못했습니다.'));
                }
            });
            socket.connect();
        });
    } finally {
        controller.abort();
        socket?.disconnect();
        page.close();
    }
}

if (import.meta.main) {
    const controller = new AbortController();
    // After login, finish the scoped logout even if the user interrupts the check.
    const interrupt = () => controller.abort();
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
        if (process.argv.length !== 3 || process.argv[2] !== '--launcher-web') {
            throw new Error('사용법 node scripts/account-qr/index.mjs --launcher-web');
        }
        if (process.env.DEBUG || process.env.NODE_DEBUG || process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
            throw new Error('디버그 출력과 TLS 검증 우회 설정을 해제하세요.');
        }
        const settings = qrSettings(await readLauncherEnv());
        const clientId = randomUUID();
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000)]);
        const payload = await waitForLogin(settings, clientId, signal);
        await checkQrSession(settings, clientId, payload);
        console.log('PASS account-qr');
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    } finally {
        process.off('SIGINT', interrupt);
        process.off('SIGTERM', interrupt);
    }
}
