import { el, screen } from './common.js';

const invite = location.hash.slice(1);
if (location.hash) history.replaceState(null, '', location.pathname);
const usb = location.origin === 'http://localhost:8791';
el('mode').textContent = usb ? 'USB 시험' : location.pathname === '/phone/' ? 'AWS 직접 연결' : '사설망 시험';
const time = ms => ms == null ? '—' : new Date(ms).toLocaleTimeString('ko-KR', {
    hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3,
});
const update = screen(data => {
    el('connect').hidden = !usb || !!data;
    el('open').hidden = !data?.key;
    el('code').textContent = data?.code ?? '';
    el('guide').textContent = data?.code ? 'PC에서 같은 번호를 확인하고 승인하세요.' : '';
    el('online').className = data?.online || data?.checked ? 'live' : '';
    el('online').textContent = !data ? '미연결' : data.code ? '승인 대기' :
        data.checked ? '연결 확인' : data.paused ? '전송 차단' : data.online ? '온라인' : '오프라인';
    if (data?.checked) el('guide').textContent = 'PC와 연결됐습니다. 접속 확인 중에는 런처를 열 수 없습니다.';
    el('result').hidden = !data?.key;
    if (!data?.key) return;
    const c = data.command;
    el('open').textContent = data.retry ? '같은 요청 재시도' : '런처 열기';
    el('open').disabled = (!data.online && !data.paused && !data.retry)
        || ['accepted', 'delivered', 'running'].includes(c?.state);
    el('open').onclick = () => {
        el('open').disabled = true;
        update('open', { key: data.key });
    };
    el('state').textContent = c?.state ?? '아직 보낸 명령이 없습니다.';
    el('outcome').textContent = c?.outcome ?? '—';
    el('observed').textContent = time(c?.observed_at_ms);
    el('updated').textContent = time(c?.updated_at_ms);
    el('command').textContent = c?.id ?? '—';
});
el('connect').onclick = () => update('exchange', { invite: 'usb' });
if (invite) update('exchange', { invite });
else update();
