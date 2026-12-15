import { el, screen } from './common.js';

const update = screen(data => {
    for (const id of ['issue', 'approve', 'toggle', 'revoke', 'qr']) el(id).hidden = true;
    el('code').textContent = el('guide').textContent = el('time').textContent = '';
    if (!data) return;
    el('device').textContent = data.checkOnly ? '사설망 접속 확인 · AWS 연결 없음' : '대상 PC · ' + data.deviceId;
    if (!data.remaining) {
        el('issue').hidden = false;
        el('guide').textContent = '본인 휴대폰 한 대를 15분 동안 연결합니다.';
        el('qr').removeAttribute('src');
        return;
    }
    el('time').textContent = '남은 시간 ' + Math.ceil(data.remaining / 1000) + '초';
    el('revoke').hidden = false;
    if (data.code) {
        el('code').textContent = data.code;
        el('guide').textContent = '본인 휴대폰의 번호와 일치할 때만 승인하세요.';
        el('approve').hidden = false;
    } else if (data.paused !== undefined) {
        el('guide').textContent = data.paused ? '서버 전송 차단 중' : '연결됨 · 휴대폰에서 런처를 열 수 있습니다.';
        el('toggle').hidden = false;
        el('toggle').textContent = data.paused ? '서버 전송 복구' : '서버 전송 차단';
        el('toggle').onclick = () => update(data.paused ? 'resume' : 'pause');
    } else if (data.checkOnly && !data.qr) {
        el('guide').textContent = '승인 완료 · 휴대폰에서 연결 확인 메시지를 확인한 뒤 연결을 폐기하세요.';
    } else if (data.usb) {
        el('guide').textContent = 'USB로 연결한 휴대폰의 Chrome에서 http://localhost:8791/ 을 열고 연결을 요청하세요.';
    } else {
        el('guide').textContent = '본인 휴대폰에서 QR을 스캔하세요.';
        if (el('qr').src !== data.qr) el('qr').src = data.qr;
        el('qr').hidden = false;
    }
});
el('issue').onclick = () => update('issue');
el('approve').onclick = () => update('approve', { code: el('code').textContent });
el('revoke').onclick = () => update('revoke');
update();
