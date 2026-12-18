/* global TrialStore, jsQR, createSharedTestClient */
const el = id => document.getElementById(id);
const note = text => { el('notice').textContent = text; };
const video = document.querySelector('video');
const labels = {
    'launcher.open': '열기', 'launcher.minimize': '최소화', 'launcher.maximize': '최대화',
    'launcher.status': '창 조회', 'device.status': '장비 조회',
};
let profile, client, stop, snapshot, state = 'idle', scanning = false, busy = false;
const origin = '@@ORIGIN@@';
function requestKey() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + n.toString(16).padStart(2, '0')).join('');
}
function save(next) {
    if (!TrialStore.save(JSON.stringify(next))) throw Error('storage');
    profile = next;
}
function statusLine() {
    const label = { idle: '대기', live: '실시간', disconnected: '재연결 중', connecting: '연결 중' }[state];
    el('status').textContent = TrialStore.network() + ' · ' + label;
}
function block(parent, tag, text) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    parent.append(element);
    return element;
}
function button(parent, label, work, disabled = false) {
    const b = block(parent, 'button', label);
    b.disabled = busy || disabled;
    b.onclick = () => run(work);
}
async function run(work) {
    if (busy) return;
    busy = true;
    draw();
    try { await work(); }
    catch (error) {
        if (error.message === 'storage') note('안전한 저장소를 사용할 수 없어 요청을 중단했습니다.');
        else if (error.status === 404) note('QR 또는 권한이 만료됐습니다. PC에서 다시 확인하세요.');
        else if (error.status === 403) note('이 시험 계정에 등록된 원래 휴대폰이 필요합니다.');
        else if (error.status === 401) note('시험 계정 인증을 확인하세요.');
        else if (error.status === 429) note('잠시 후 다시 시도하세요.');
        else note('네트워크와 QR 종류를 확인한 뒤 다시 시도하세요.');
    } finally { busy = false; draw(); }
}
async function send(intent) {
    save({ ...profile, intent });
    const c = await client.sendCommand(intent.id, intent.action, intent.key, profile.controller);
    save({ ...profile, intent: null, command: c.id });
    note(labels[c.action] + ' 요청을 접수했습니다.');
}
function draw() {
    statusLine();
    el('scan').disabled = scanning || busy;
    el('scan').textContent = profile?.session ? 'PC 등록 · 공유 QR 스캔' : '시험 계정 QR 스캔';
    const list = el('devices'), result = el('result');
    list.replaceChildren();
    result.replaceChildren();
    if (profile?.intent) {
        const intent = profile.intent;
        const card = block(result, 'article');
        block(card, 'strong', labels[intent.action] + ' 접수 확인 필요');
        button(card, '같은 요청 재확인', () => send(intent), state !== 'live');
    }
    if (!snapshot) return;
    const current = snapshot.recent_commands.find(c => c.id === profile.command) ?? snapshot.recent_commands[0];
    if (current) {
        const card = block(result, 'article');
        block(card, 'small', '최근 명령 · ' + new Date(current.updated_at_ms).toLocaleTimeString());
        block(card, 'h2', (labels[current.action] || current.action) + ' · ' + current.state);
        block(card, 'div', current.outcome || 'PC 응답 대기 중');
    }
    const locked = state !== 'live' || !profile.controller;
    for (const pc of snapshot.devices) {
        const card = block(list, 'article');
        block(card, 'small', (pc.role === 'owner' ? 'Owner' : 'Member') + ' · ' + (pc.online ? '온라인' : '오프라인'));
        block(card, 'h2', pc.name);
        block(card, 'p', '창 ' + (pc.launcher?.state || '—') + '   /   장비 ' + (pc.monitor?.state || '—'));
        for (const action of pc.supported_actions.filter(a => labels[a])) {
            button(card, labels[action], () => send({ id: pc.id, action, key: requestKey() }),
                locked || !pc.online || !!profile.intent);
        }
    }
    for (const r of snapshot.access || []) {
        const card = block(list, 'article');
        block(card, 'h2', r.name + ' · ' + (r.approved ? '공유 중' : '승인 대기'));
        block(card, 'div', r.can_manage ? r.applicant_hint : r.owner_hint);
        if (!r.can_manage) continue;
        for (const decision of r.approved ? ['revoke'] : ['approve', 'reject']) {
            button(card, { approve: '승인', reject: '거절', revoke: '권한 회수' }[decision],
                async () => { await client.decideAccess(r.id, decision, profile.controller); note('처리했습니다.'); }, locked);
        }
    }
}
function subscribeTrial() {
    if (!client || stop || document.hidden) return;
    stop = client.subscribe(value => {
        const registered = !snapshot?.devices.length && value.devices.length;
        snapshot = value;
        if (registered) note('PC가 등록됐습니다. 창 조회로 연결을 확인하세요.');
        draw();
    }, next => { state = next; draw(); });
}
async function scanned(text) {
    if (!profile.session) {
        const session = JSON.parse(text);
        const candidate = createSharedTestClient(origin, session);
        await candidate.devices();
        save({ session: { role: session.role, test_client_id: session.test_client_id, test_token: session.test_token } });
        client = candidate;
        note('인증됐습니다. 런처 설정에서 발급한 PC QR을 스캔하세요.');
        subscribeTrial();
        return;
    }
    const info = await client.previewAccess(text, profile.controller);
    if (!['claim','request'].includes(info.intent)) { note('이미 등록했거나 승인을 기다리는 PC입니다.'); return; }
    const controller = info.controller_token || profile.controller;
    const preview = el('preview');
    preview.hidden = false;
    const card = block(preview, 'article');
    block(card, 'h2', info.name);
    block(card, 'div', info.owner_hint || '내 PC로 최초 등록');
    const ok = block(card, 'button', info.intent === 'claim' ? '내 PC 등록 신청' : '공유 신청');
    ok.onclick = () => run(async () => {
        if (info.controller_token) save({ ...profile, controller });
        const reply = await client.requestAccess(text, controller);
        preview.replaceChildren();
        note(reply.state === 'awaiting_pc' ? 'PC에 표시된 신청자를 확인하고 승인하세요.' : 'Owner의 승인을 기다리고 있습니다.');
    });
    note('PC 이름을 확인하고 신청을 눌러주세요.');
}
function closeCamera() {
    scanning = false;
    video.srcObject?.getTracks().forEach(t => t.stop());
    video.srcObject = null;
    el('camera').hidden = true;
    draw();
}
async function scan() {
    scanning = true;
    el('preview').replaceChildren();
    el('camera').hidden = false;
    draw();
    try {
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' },
            width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        if (!scanning) { media.getTracks().forEach(t => t.stop()); return; }
        video.srcObject = media;
        await video.play();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        while (scanning && video.srcObject === media) {
            const scale = Math.min(1, 960 / Math.max(video.videoWidth, video.videoHeight));
            const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
            if (w && h) {
                canvas.width = w;
                canvas.height = h;
                ctx.drawImage(video, 0, 0, w, h);
                const pixels = ctx.getImageData(0, 0, w, h).data;
                const found = jsQR(pixels, w, h, { inversionAttempts: 'dontInvert' });
                if (found) { closeCamera(); await run(() => scanned(found.data)); return; }
                let low = 255, high = 0;
                for (let i = 0; i < pixels.length; i += 92) {
                    low = Math.min(low, pixels[i]);
                    high = Math.max(high, pixels[i]);
                }
                note(high - low < 48 ? '조명을 확인하고 카메라를 QR 쪽으로 향하세요.' : 'QR 전체가 보이도록 거리를 조절하세요.');
            }
            await new Promise(resolve => setTimeout(resolve, 120));
        }
    } catch { closeCamera(); note('카메라 권한을 확인하고 QR을 다시 스캔하세요.'); }
}
el('cancel').onclick = closeCamera;
el('scan').onclick = scan;
window.stopTrial = () => {
    stop?.(); stop = null; state = 'idle';
    closeCamera();
    el('preview').replaceChildren();
};
document.addEventListener('visibilitychange', () => document.hidden ? window.stopTrial() : subscribeTrial());
setInterval(statusLine, 2000);
try {
    profile = JSON.parse(TrialStore.read());
    if (profile.session) {
        client = createSharedTestClient(origin, profile.session);
        note('서울 서버에서 등록한 PC를 불러옵니다.');
        subscribeTrial();
    } else note('먼저 담당자가 별도로 발급한 시험 계정 QR을 스캔하세요.');
    draw();
} catch { note('저장된 시험 자격을 읽지 못했습니다. 담당자에게 재발급을 요청하세요.'); }
