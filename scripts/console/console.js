const $ = id => document.getElementById(id);
const form = document.querySelector('form');
const connection = { connecting: '서버 연결 중', live: '서버 연결됨', disconnected: '서버 재연결 중', local: '로컬 서버 연결 끊김' };
const descriptions = {
    simulated_window_visible: '모의 PC가 창 표시를 확인했습니다.',
    window_visible: 'PC에서 런처 창 표시를 확인했습니다.',
    window_minimized: '런처 창이 최소화됐습니다.',
    window_maximized: '런처 창이 최대화됐습니다.',
    window_state_unconfirmed: '창 상태를 확인하지 못했습니다.',
    device_connected: '선택한 런치모니터와의 연결을 확인했습니다.',
    device_disconnected: '선택한 런치모니터와의 연결이 끊겼습니다.',
    device_reachable: '네트워크 응답을 받았습니다. 장비 연결은 확인되지 않았습니다.',
    device_unreachable: '네트워크 응답이 없습니다. 전원과 연결을 확인하세요.',
    device_not_configured: '런처에서 사용할 장비를 먼저 선택하세요.',
    device_status_unknown: '장비 상태를 확인하지 못했습니다.',
    gameday_running: 'PC에서 GameDay 실행을 확인했습니다.',
    gameday_stopped: 'GameDay가 설치돼 있고 실행 중인 게임은 없습니다.',
    gameday_not_installed: '런처에서 GameDay 설치를 확인하지 못했습니다.',
    gameday_license_unverified: 'GameDay 라이선스를 확인하지 못했습니다.',
    gameday_update_required: 'GameDay를 먼저 업데이트하세요.',
    gameday_start_failed: '런처에서 GameDay를 시작하지 못했습니다.',
    gameday_unconfirmed: 'GameDay 실행 여부가 불확실합니다. 상태를 다시 확인하세요.',
    occupancy_unknown: '점유 상태를 확인할 수 없어 중단했습니다. C# 콘솔 예제의 정상 응답입니다.',
    session_locked: 'PC가 잠겨 있습니다.',
    simulator_busy: '시뮬레이터 사용 중입니다.',
    unknown: '실행 결과가 불명확합니다. PC 상태를 먼저 확인하세요.',
    expired: '실행 기한이 지났습니다.',
};
const monitorLabels = {
    not_configured: '미선택', connected: '연결됨', disconnected: '연결 해제',
    reachable: '네트워크 응답만 확인', unreachable: '네트워크 응답 없음', unknown: '확인 불가',
};
const mode = pc => pc.mode === 'launcher' ? '런처' : '모의 PC';
const clock = ms => new Date(ms).toTimeString().slice(0, 8) + '.' + String(ms % 1000).padStart(3, '0');
const stamp = ms => ms == null ? '—' : new Date(ms).toLocaleDateString('sv-SE') + ' ' + clock(ms);
const running = cmd => ['accepted', 'delivered', 'running'].includes(cmd?.state);
let state, selected;
let devices = [];
let commands = [];
const sending = new Set();
const problems = new Map();
const keyFor = id => 'link:pending:' + id;
const controls = Array.from($('controls').querySelectorAll('button'));
function pending(id) {
    const value = sessionStorage.getItem(keyFor(id));
    if (!value) return;
    // Earlier consoles stored just the key for launcher.open.
    const [request_key, action = 'launcher.open'] = value.split('/');
    return { request_key, action };
}

function log(type, message) {
    const line = document.createElement('div');
    const time = document.createElement('time');
    time.textContent = clock(Date.now());
    const tag = document.createElement('b');
    tag.className = tag.textContent = type;
    const text = document.createElement('span');
    text.textContent = message;
    line.append(time, tag, text);
    const view = $('log');
    view.append(line);
    if (view.childElementCount > 200) view.firstChild.remove();
    if ($('scroll').ariaPressed === 'true') view.scrollTop = view.scrollHeight;
}

$('scroll').onclick = () => {
    $('scroll').ariaPressed = String($('scroll').ariaPressed !== 'true');
    if ($('scroll').ariaPressed === 'true') $('log').scrollTop = $('log').scrollHeight;
};
$('clear').onclick = () => $('log').replaceChildren();

function badge(el, pc) {
    const live = state === 'live';
    el.className = 'badge' + (live && pc?.online ? ' good' : '');
    el.textContent = !pc ? '선택 대기' : !live ? '상태 미확인' : pc.online ? '온라인' : '오프라인';
}

function renderList() {
    $('count').textContent = devices.length;
    const list = $('list');
    list.replaceChildren();
    if (!devices.length) {
        const empty = document.createElement('div');
        empty.className = 'empty';
        empty.append(document.querySelector('.icon svg').cloneNode(true),
            state === 'live' ? '등록된 PC가 없습니다.' : '서버 연결을 기다리고 있습니다.');
        list.append(empty);
    }
    for (const pc of devices) {
        const button = $('device').content.firstElementChild.cloneNode(true);
        button.querySelector('strong').textContent = pc.name;
        badge(button.querySelector('.badge'), pc);
        button.querySelector('small').textContent = pc.mode + ' · ' + pc.id;
        button.ariaPressed = String(pc.id === selected);
        button.onclick = () => {
            selected = pc.id;
            for (const other of list.children) other.ariaPressed = String(other === button);
            renderControl();
        };
        list.append(button);
    }
}

function renderControl() {
    const pc = devices.find(p => p.id === selected);
    const cmd = commands.find(c => c.device_id === selected);
    const retry = pc && pending(selected);
    const active = sending.has(selected);
    badge($('online'), pc);
    $('target').textContent = pc?.name ?? 'PC를 선택하세요';
    $('detail').textContent = pc ? mode(pc) + ' · ' + pc.id : '등록된 PC 목록에서 제어할 대상을 선택하세요.';
    const monitor = state === 'live' && pc?.online ? pc.monitor : null;
    $('monitorStatus').hidden = pc?.mode !== 'launcher';
    $('monitorStatus').textContent = monitor
        ? '장비 · ' + monitorLabels[monitor.state] + ' · ' + clock(monitor.observed_at_ms) : '장비 · 최신 정보 없음';
    $('open').disabled = state !== 'live' || !pc || active || (!retry && (!pc.online || running(cmd)));
    $('open').querySelector('span').textContent = active ? '전송 중…' : retry ? retry.action + ' 재시도'
        : running(cmd) ? '실행 중…' : '런처 열기';
    for (const button of controls) {
        button.hidden = !pc?.supported_actions?.includes(button.dataset.action);
        button.disabled = $('open').disabled || !!retry;
    }
    $('controls').hidden = controls.every(button => button.hidden);
    $('problem').textContent = problems.get(selected) ?? (!active && retry ? '응답을 확인하지 못했습니다. 기존 요청 키를 사용합니다.' : '');
    $('state').textContent = cmd?.state ?? '대기 중';
    $('state').className = cmd?.state === 'succeeded' ? 'good' : cmd && !running(cmd) ? 'bad' : '';
    $('action').textContent = cmd?.action ?? '—';
    $('command').textContent = cmd?.id ?? '—';
    $('outcome').textContent = cmd?.outcome ?? '—';
    $('observed').textContent = stamp(cmd?.observed_at_ms);
    $('updated').textContent = stamp(cmd?.updated_at_ms);
    $('explain').textContent = descriptions[cmd?.outcome ?? cmd?.state] ?? (running(cmd) ? 'PC 응답을 기다리고 있습니다.'
        : cmd ? '' : pc ? '최근 20건 중 이 PC의 명령이 없습니다.' : '선택한 PC의 최근 명령이 여기에 표시됩니다.');
}

function update(next) {
    const changed = state !== next.state;
    state = next.state;
    if (changed) {
        $('server').textContent = connection[state];
        $('server').className = 'badge' + (state === 'live' ? ' good' : state === 'connecting' ? '' : ' bad');
        log(state === 'local' ? 'ERROR' : 'WSS', connection[state]);
    }
    let redraw = changed;
    if (state === 'live') {
        if (changed) log('WSS', '목록 수신 · 등록된 PC ' + next.devices.length + '대');
        for (const pc of next.devices) {
            const old = devices.find(d => d.id === pc.id);
            if (pc.monitor?.state !== old?.monitor?.state) {
                log('WSS', pc.name + ' [' + pc.id.slice(0, 8) + '] 장비 · ' +
                    (monitorLabels[pc.monitor?.state] ?? '최신 정보 없음'));
            }
            if (changed || old?.online !== pc.online) {
                log('WSS', pc.name + ' [' + pc.id.slice(0, 8) + '] ' + (pc.online ? '온라인' : '오프라인'));
                redraw = true;
            } else if (old.last_seen_ms !== pc.last_seen_ms && !next.recent_commands.some(c =>
                c.device_id === pc.id && c.updated_at_ms === pc.last_seen_ms)) {
                log('WSS', pc.name + ' [' + pc.id.slice(0, 8) + '] 연결 신호 수신');
            }
        }
        for (const old of devices) {
            if (!next.devices.some(d => d.id === old.id)) {
                log('WSS', old.name + ' [' + old.id.slice(0, 8) + '] 등록 해제');
                redraw = true;
            }
        }
        // Never switch the command target automatically when a selected PC is removed.
        if (!devices.length && next.devices.length === 1) selected = next.devices[0].id;
        devices = next.devices;
        if (!devices.some(d => d.id === selected)) selected = undefined;
        for (const cmd of next.recent_commands.toReversed()) {
            const pc = devices.find(d => d.id === cmd.device_id);
            const old = commands.find(c => c.id === cmd.id);
            if (pc && (changed || old?.state !== cmd.state || old?.outcome !== cmd.outcome)) {
                log('WSS', pc.name + ' [' + pc.id.slice(0, 8) + '] · ' + cmd.action + ' · ' + cmd.id + ' · ' + cmd.state + (cmd.outcome ? ' / ' + cmd.outcome : ''));
            }
        }
        commands = next.recent_commands;
    }
    if (redraw) renderList();
    renderControl();
}

let events;
function connect() {
    if (events || document.hidden) return;
    update({ state: 'connecting' });
    events = new EventSource('/events');
    events.onmessage = event => update(JSON.parse(event.data));
    events.onerror = () => update({ state: 'local' });
}

function disconnect() {
    events?.close();
    events = undefined;
    $('code').value = '';
}

document.addEventListener('visibilitychange', () => document.hidden ? disconnect() : connect());
window.addEventListener('pagehide', disconnect);
window.addEventListener('pageshow', connect);
connect();

async function post(path, data) {
    const response = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
    });
    const result = await response.json();
    if (response.ok) return result;
    const hint = {
        not_found: path === '/approve' ? '이름, 코드 또는 유효 시간을 확인하세요.' : '등록된 PC를 확인하세요.',
        device_offline: 'PC가 오프라인입니다.',
        command_in_progress: '이 PC에서 다른 명령을 처리하고 있습니다.',
        unsupported_action: '연결된 런처가 지원하지 않는 명령입니다.',
        pairing_limit: '등록 승인 한도를 초과했습니다.',
        rate_limited: '요청이 너무 많습니다.',
        server_busy: '서버가 바쁩니다.',
    }[result.error] ?? '요청을 처리할 수 없습니다.';
    const wait = result.retryAfterSeconds ? ' ' + result.retryAfterSeconds + '초 후 재시도하세요.' : '';
    throw new Error('HTTP ' + response.status + ' · ' + hint + wait, { cause: response.status });
}

form.onsubmit = async event => {
    event.preventDefault();
    const name = $('name').value.trim();
    const code = $('code').value.toUpperCase();
    $('code').value = '';
    $('notice').className = '';
    $('notice').textContent = '승인 요청 중…';
    $('approve').disabled = true;
    log('HTTP', 'PC 등록 승인 요청');
    try {
        await post('/approve', { name, code });
        form.reset();
        $('notice').textContent = name + ' 등록을 승인했습니다.';
        log('HTTP', 'PC 등록 승인 완료');
    } catch (error) {
        $('notice').className = 'bad';
        $('notice').textContent = error.cause ? error.message : '승인 응답을 받지 못했습니다. 목록을 확인하세요.';
        log('ERROR', $('notice').textContent);
    } finally {
        $('approve').disabled = false;
    }
};

$('open').onclick = () => send('launcher.open');
for (const button of controls) button.onclick = () => send(button.dataset.action);

async function send(requested) {
    const id = selected;
    const key = keyFor(id);
    const prior = pending(id);
    const { action, request_key } = prior ?? { action: requested, request_key: crypto.randomUUID() };
    if (action === 'gameday.start' && !confirm($('target').textContent + '에서 GameDay 실행을 요청할까요?')) return;
    // Keep the key and the action together if the response gets lost or the page reloads.
    sessionStorage.setItem(key, request_key + '/' + action);
    sending.add(id);
    problems.delete(id);
    renderControl();
    log('HTTP', action + ' · ' + id + (prior ? ' · 재시도' : ''));
    try {
        const cmd = action === 'launcher.open' ? await post('/open', { device_id: id, request_key })
            : await post('/control', { device_id: id, request_key, action });
        sessionStorage.removeItem(key);
        log('HTTP', cmd.id + ' · ' + cmd.state);
        // WSS may already have delivered a later state before the POST returned.
        if (!commands.some(c => c.id === cmd.id)) commands.unshift(cmd);
    } catch (error) {
        if ([400, 404, 409, 422].includes(error.cause)) sessionStorage.removeItem(key);
        const message = error.cause ? error.message : '응답을 받지 못했습니다. 같은 요청으로 재시도하세요.';
        problems.set(id, message);
        log('ERROR', id.slice(0, 8) + ' · ' + message);
    } finally {
        sending.delete(id);
        renderControl();
    }
}
