import { execFileSync } from 'node:child_process';

const phonePort = 'tcp:8787';

function adb(serial, ...args) {
    try {
        return execFileSync('adb', ['-s', serial, ...args], {
            windowsHide: true, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
    } catch {
        throw new Error('Android USB 연결과 디버깅 허용, adb 설치를 확인하세요.');
    }
}

export function connectPhones(serials, port, run = adb) {
    if (serials.length < 1 || serials.length > 2 || new Set(serials).size !== serials.length ||
        serials.some(s => !s || s.startsWith('-') || /\s/.test(s))) {
        throw new Error('서로 다른 Android 기기 번호 한 개 또는 두 개가 필요합니다.');
    }
    const destination = 'tcp:' + port;
    const mapping = serial => run(serial, 'reverse', '--list').split(/\r?\n/)
        .map(line => line.trim().split(/\s+/)).find(([, from]) => from === phonePort)?.[2];
    for (const serial of serials) {
        if (run(serial, 'get-state') !== 'device' || mapping(serial)) {
            throw new Error('Android 기기가 준비되지 않았거나 8787 포트를 사용 중입니다.');
        }
    }
    const connected = [];
    function disconnect() {
        let failed = false;
        for (const serial of connected.splice(0)) {
            try {
                if (mapping(serial) === destination) run(serial, 'reverse', '--remove', phonePort);
            } catch { failed = true; }
        }
        if (failed) throw new Error('USB 전달 정리를 확인하지 못했습니다. 기기별 8787 포트를 확인하세요.');
    }
    try {
        for (const serial of serials) {
            run(serial, 'reverse', '--no-rebind', phonePort, destination);
            connected.push(serial);
            if (mapping(serial) !== destination) throw new Error('USB 전달 설정을 확인하지 못했습니다.');
        }
        return disconnect;
    } catch (error) {
        disconnect();
        throw error;
    }
}
