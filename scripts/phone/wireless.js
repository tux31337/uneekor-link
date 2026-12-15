import { el } from './common.js';

const guide = {
    ready: ['휴대폰 준비', '대상 PC를 확인하세요. USB를 빼고 Wi-Fi, VPN, 테더링을 끈 뒤 LTE에서 카메라를 준비하세요.'],
    starting: ['주소 확인 준비 중', '휴대폰 카메라를 준비하세요.'],
    address: ['1. LTE 주소 확인', '휴대폰 카메라로 QR을 스캔해 여세요. 첫 화면은 주소 확인 전용입니다.'],
    verify: ['1. LTE 주소 확인', '번호를 확인하면 이 주소 한 개의 443 임시 허용과 AWS 시험 페이지 배포를 시작합니다. 적용과 종료 때 프록시가 재시작됩니다.'],
    setting: ['시험 페이지 준비 중', 'LTE 연결을 유지하세요. 준비가 끝나면 새 QR이 표시됩니다.'],
    invite: ['2. 휴대폰 연결', '새 QR을 스캔해 HTTPS 시험 페이지를 여세요. 인증서 경고가 나오면 중지하세요.'],
    approval: ['3. 번호 대조', '휴대폰의 새 번호와 아래 번호가 같을 때만 승인하세요.'],
    live: ['연결 완료', '휴대폰에서 런처 열기를 누르세요. 시험이 끝나면 아래 버튼을 누르세요.'],
    closing: ['접근 권한 회수 중', '기존 설정과 접속 상태를 다시 확인하고 있습니다.'],
    done: ['시험 종료', 'PC 터미널에서 최종 원복 결과를 확인하세요.'],
};
let version = 0;
let timer;
async function update(action = 'status', data = {}) {
    clearTimeout(timer);
    const serial = ++version;
    try {
        const res = await fetch('./' + action, { method: 'POST', body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(90000) });
        if (serial !== version) return;
        if (!res.ok) throw Error();
        const state = await res.json();
        const { phase, qr, code, remaining } = state;
        [el('title').textContent, el('guide').textContent] = guide[phase];
        el('device').textContent = '대상 PC · ' + state.device;
        el('command').textContent = state.id ? '최근 명령 · ' + state.id : '';
        el('problem').textContent = state.problem ?? '';
        el('time').textContent = remaining ? '남은 시간 ' + Math.ceil(remaining / 1000) + '초' : '';
        el('qr').hidden = !qr;
        if (!qr) el('qr').removeAttribute('src');
        else if (el('qr').src !== qr) el('qr').src = qr;
        el('verify').hidden = phase !== 'verify';
        el('start').hidden = phase !== 'ready';
        el('approve').hidden = phase !== 'approval';
        el('code').textContent = code ?? '';
        el('stop').hidden = ['closing', 'done'].includes(phase);
        if (phase === 'done') return;
    } catch {
        el('problem').textContent = 'PC 터미널에서 연결 상태를 확인하세요.';
    }
    if (serial === version) timer = setTimeout(update, 500);
}
el('start').onclick = () => update('start');
el('stop').onclick = () => update('stop');
el('verify').onsubmit = event => {
    event.preventDefault();
    update('verify', { code: el('number').value });
    el('number').value = '';
};
el('approve').onclick = () => update('approve', { code: el('code').textContent });
update();
