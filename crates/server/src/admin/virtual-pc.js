'use strict';

let virtualReport;
const virtualCommands = [
    ['open', '런처 열기'], ['minimize', '최소화'], ['maximize', '최대화'],
    ['launcher_status', '창 상태 조회'], ['device_status', '장비 상태 조회'],
];
const virtualOutcomes = {
    'launcher.open': ['window_visible'],
    'launcher.minimize': ['window_minimized'],
    'launcher.maximize': ['window_maximized'],
    'launcher.status': ['window_tray', 'window_normal', 'window_minimized', 'window_maximized'],
    'device.status': ['device_connected', 'device_disconnected'],
};
const blockedReasons = {
    session_locked: 'Windows 잠금',
    simulator_busy: '타석 점유',
};

function clearVirtual() {
    virtualReport = undefined;
    $('#virtual-report').replaceChildren();
    $('#virtual-message').textContent = '';
}

async function runVirtual(step, revision) {
    if (step === 'reset' && !confirm('이 가상 PC의 등록을 해제하고 시험에 사용한 모의 휴대폰의 자격을 교체합니다. 요청 기록은 남습니다. 계속할까요?')) return;
    const current = ++generation;
    clearTimeout(timer);
    virtualReport = undefined;
    for (const control of document.querySelectorAll('#virtual-report button')) control.disabled = true;
    $('#virtual-message').textContent = '처리 중입니다…';
    try {
        const data = await request('/virtual-pc', { step, revision });
        if (current !== generation) return;
        $('#virtual-message').textContent = '';
        showVirtual(data);
        if (!paused) timer = setTimeout(refresh, 2000);
    } catch (error) {
        if (current !== generation) return;
        if (['401', '403'].includes(error.message)) return logout('가상 PC 시험 키를 확인하세요.');
        $('#virtual-message').textContent = ({
            409: '시험 상태가 바뀌었습니다. 현재 단계를 다시 확인하세요.',
            429: '요청 한도에 도달했습니다. 명령은 10초 후 다시 시도하세요. 모의 OTP 재발송 간격은 60초입니다.',
        })[error.message] || '응답을 확인하지 못했습니다. 자동 재전송 없이 현재 상태를 다시 조회했습니다.';
        refresh();
    }
}

function observation(title, result) {
    return el('div', 'observation', el('h3', '', title), result ? info({
        '명령 ID': el('code', '', result.id),
        '상태': badge(result.state),
        '결과': el('code', '', result.outcome ?? '대기 중'),
        '관찰 시각': blockedReasons[result.outcome] && result.observed_at_ms === null ? '관찰 없음' : time(result.observed_at_ms, true),
    }) : el('p', '', '수신 대기'));
}

function compareVirtualResults({ http, subscription, starts, acknowledged, device_id, action }) {
    if (!http?.outcome || !subscription?.outcome) return { title: '모의 결과 확인 중' };
    if (!starts && ['failed', 'expired'].includes(http.state)) return { title: '모의 실행 전 실패', style: 'failed' };
    if (!acknowledged) return { title: '서버 저장 확인 중' };
    // Conditions can change after a command finishes. Compare the saved evidence only.
    if (starts === 1 && http.device_id === device_id && http.action === action &&
        JSON.stringify(http) === JSON.stringify(subscription)) {
        if (http.state === 'succeeded' && virtualOutcomes[action]?.includes(http.outcome) && http.observed_at_ms > 0) {
            return { title: '모의 결과 일치', style: 'online' };
        }
        const reason = blockedReasons[http.outcome];
        if (http.state === 'failed' && reason && http.observed_at_ms === null &&
            ['launcher.open', 'launcher.minimize', 'launcher.maximize'].includes(action)) {
            return { title: '모의 실행 실패 · 결과 일치', style: 'rejected', reason };
        }
    }
    return { title: '모의 결과 불일치', style: 'failed' };
}

function memberPanel(member, canChange, action) {
    const phase = member?.phase;
    const headings = { pending: '승인 대기', approved: '공유 중', rejected: '신청 거절', revoked: '권한 회수' };
    const help = {
        pending: '시험 계정 2가 신청했습니다. Owner가 승인하기 전에는 이 PC에 명령을 보낼 수 없습니다.',
        approved: 'Member로 런처를 연 뒤 같은 요청 키로 재전송해 보세요. 권한 회수 후에는 기존 명령에 대한 접근도 검사합니다.',
        rejected: '신청을 거절했습니다. 다시 신청하면 새 신청이 만들어집니다.',
        revoked: '시험 계정 2의 접근 차단을 확인하세요. 위 창 제어 버튼으로 Owner가 계속 제어할 수 있는지 확인할 수 있습니다.',
    };
    const panel = el('section', 'panel',
        el('div', 'pair', el('h2', '', 'Member 공유 시험'),
            el('span', 'badge ' + (phase === 'approved' ? 'online' : 'offline'), headings[phase] ?? '신청 전')),
        el('p', 'command-help', help[phase] ?? '시험 계정 2의 모의 휴대폰이 공유 QR로 이 PC의 사용 권한을 신청합니다.'));
    if (member) {
        const visible = member.subscribed;
        const matched = visible === (phase === 'approved');
        const proof = el('div', 'hint ' + (matched ? 'online' : 'rejected'),
            el('strong', '', '시험 계정 2 구독 · ' + (visible === null ? '확인 중' :
                visible ? (matched ? '공유 PC 표시' : 'PC 또는 명령 표시') : 'PC와 명령 없음')));
        if (!matched) proof.append(el('p', '', '공유 상태와 구독 결과가 일치하는지 다시 조회하세요.'));
        else if (member.blocked) proof.append(el('p', '', member.blocked === 'new_and_saved' ?
            '새 명령, 기존 명령 조회, 같은 키 재전송 모두 HTTP 404' : '새 명령 거절 · HTTP 404'));
        panel.append(proof);
    }
    if (canChange) {
        const actions = el('div', 'actions');
        if (phase === 'approved') {
            actions.append(action('member_open', 'Member로 런처 열기'), action('member_revoke', 'Member 권한 회수', ''));
        } else {
            if (member?.subscribed === false) actions.append(action('member_check', '접근 차단 확인', ''));
            if (phase === 'pending') {
                actions.append(action('member_approve', 'Member 승인'), action('member_reject', 'Member 신청 거절', ''));
            } else actions.append(action('member_apply', 'Member 신청'));
        }
        panel.append(actions);
    }
    return panel;
}

function showVirtual(data) {
    notice('');
    $('#since').textContent = '';
    status(paused ? '갱신 정지' : '조회 · ' + clock(Date.now()).slice(0, 8) + ' KST', paused ? 'warn' : 'ok');
    if (virtualReport === JSON.stringify(data)) return;
    virtualReport = JSON.stringify(data);
    const { phase, online, offline, device_id, http, subscription, acknowledged, submitted, starts, reset_pending } = data;
    function action(step, label, style = 'primary') {
        const control = button(label, () => runVirtual(step, data.revision), style);
        control.disabled = data.busy;
        return control;
    }
    const registered = phase === 'registered';
    const shared = ['pending', 'approved'].includes(data.member?.phase);
    const failed = ['expired', 'failed'].includes(http?.state);
    const idle = !submitted || (failed && (!starts || acknowledged)) || (acknowledged && http?.state === 'succeeded');
    const canChange = canRunVirtual && !reset_pending && online && idle;
    const launcher = { tray: '트레이', normal: '일반 창', minimized: '최소화됨', maximized: '최대화됨' };
    const heading = { empty: '등록 전', issued: 'QR 발급 완료', pending: '신청자 확인', registered: 'Owner 등록 완료' };
    const description = {
        empty: '가상 PC에서 등록용 QR을 발급하세요.',
        issued: '모의 앱이 발급된 QR로 이 PC의 소유자 등록을 신청합니다.',
        pending: '신청자는 시험 계정 1입니다. 이 계정의 모의 휴대폰을 확인한 뒤 승인하세요.',
        registered: reset_pending ? '초기화를 이어서 남은 휴대폰 자격 교체와 PC 등록 해제를 마치세요.' :
            offline ? '자동 재접속을 멈췄습니다. 재접속해도 등록 ID와 실행 기록은 유지됩니다.' :
            shared ? '초기화하려면 먼저 대기 신청을 거절하거나 Member 권한을 회수하세요.' :
            '초기화하면 모의 OTP로 휴대폰 자격을 교체하고 이 PC의 등록을 해제합니다. 요청 기록은 보존됩니다.',
    };
    const pc = el('section', 'panel',
        el('div', 'pair', el('h2', '', 'PC 등록'), registered ? badge(online ? 'online' : 'offline') : el('span', 'badge', 'v4 Agent')),
        el('div', 'hint', el('strong', '', heading[phase]), el('p', '', description[phase])),
        info({ '가상 PC': 'Virtual PC', 'Owner 앱': '시험 계정 1 · 휴대폰 1대',
            ...(data.expires_at_ms ? { 'QR 만료': time(data.expires_at_ms, true) } : {}),
            ...(registered ? { '등록 ID': el('code', '', device_id), '현재 창': launcher[data.launcher] } : {}) }));
    if (data.conditions) {
        const { locked, occupied, delay_ms } = data.conditions;
        function condition(title, style, state, step, label) {
            const row = el('div', 'entry condition', el('span', '', title),
                el('span', 'badge ' + style, state));
            if (canChange && step) row.append(action(step, label, ''));
            return row;
        }
        function control(title, active, step, label) {
            return condition(title, active ? 'rejected' : 'offline', active ? '설정됨' : '해제됨', step, label);
        }
        pc.append(el('h3', '', '모의 환경'));
        if (data.monitor === 'connected') pc.append(condition('모의 장비', 'online', '연결됨', 'disconnect_monitor', '장비 해제'));
        else if (data.monitor === 'disconnected') pc.append(condition('모의 장비', 'rejected', '연결 해제됨', 'reconnect_monitor', '장비 재연결'));
        else pc.append(condition('모의 장비', 'offline', '미확인'));
        pc.append(control('Windows 잠금', locked, locked ? 'unlock' : 'lock', locked ? '잠금 해제' : '잠금 설정'),
            control('타석 점유', occupied, occupied ? 'release' : 'occupy', occupied ? '점유 해제' : '점유 설정'),
            condition('결과 보고', delay_ms ? 'rejected' : 'offline', delay_ms ? delay_ms / 1000 + '초 지연' : '즉시',
                delay_ms ? 'immediate_results' : 'delay_results', delay_ms ? '지연 해제' : '지연 설정'));
        if (canChange && (locked || occupied)) pc.append(el('p', 'command-help',
            (locked ? 'Windows 잠금' : '타석 점유') + ' 중에는 창과 장비 상태만 조회할 수 있습니다.'));
    }
    const command = el('section', 'panel',
        el('div', 'pair', el('h2', '', '창 제어와 상태 조회'), el('code', '', 'v4')));
    if (canChange) {
        command.append(el('div', 'actions commands', ...virtualCommands.map(([step, label]) =>
            action(step, label, step === 'open' ? 'primary' : ''))),
            el('p', 'command-help', data.conditions.delay_ms ?
                '위 버튼은 Owner로 실행합니다. 결과를 기다리는 동안 같은 요청 키로 재전송할 수 있습니다.' :
                '위 버튼은 Owner로 새 명령을 보냅니다. 재전송은 마지막 명령의 계정과 요청 키를 사용합니다.'));
    }
    if (submitted) {
        const { title, style = '', reason } = compareVirtualResults(data);
        const waiting = data.conditions.delay_ms && http?.state === 'running' && !acknowledged;
        const summary = el('div', 'hint ' + style,
            el('div', 'pair',
                el('strong', '', waiting ? '모의 Agent 결과 보고 대기 중' : title),
                el('code', '', data.action)),
            el('p', '', (data.requester === 'member' ? 'Member' : 'Owner') + ' 요청 · 모의 실행 ' + starts +
                '회 · ' + (acknowledged ? '서버 저장 확인' : '저장 확인 전') + ' · 시각은 KST 기준'));
        if (waiting) summary.append(el('p', '', '실행 후 ' + data.conditions.delay_ms / 1000 +
            '초 뒤에 결과를 보고합니다. 재전송해도 대기 시간은 늘어나지 않습니다.'));
        if (data.retried_while_running) summary.append(el('p', '', '실행 중 재전송에서 같은 명령 ID를 확인했습니다.'));
        if (reason) summary.append(el('p', '', reason +
            '으로 창을 변경하지 않았습니다. 해제 후 같은 키는 실패 결과를 유지합니다. 새 명령으로 다시 제어할 수 있습니다.'));
        if (style === 'online' && data.action === 'device.status' && data.monitor && http.outcome !== 'device_' + data.monitor) {
            summary.append(el('p', '', '마지막 조회 이후 장비 연결 상태가 바뀌었습니다. 현재 상태를 확인하려면 장비 상태 조회를 누르세요.'));
        }
        command.append(summary,
            el('div', 'observations', observation('HTTP 조회', http), observation('WebSocket 구독', subscription)));
    } else if (!offline) command.append(el('p', 'hint', online ? '명령을 보내면 HTTP 조회와 WebSocket 구독 결과가 여기에 표시됩니다.' :
        '등록 후 Agent가 연결되면 창 제어와 상태 조회를 시험할 수 있습니다.'));
    if (offline) {
        command.append(el('div', 'hint', el('strong', '', '오프라인 시험'),
            el('p', '', offline.rejected ? '새 요청 키 · HTTP 409 · device_offline' : '새 요청 키 · 거절 확인 전'),
            el('p', '', !submitted ? '재접속 후 명령을 한 번 보내면 같은 요청 키로 재전송할 수 있습니다.' :
                offline.replayed ? '같은 요청 키 · 기존 명령 ID와 결과 일치' : '같은 요청 키 · 재전송 전')));
    }
    if (canRunVirtual) {
        const actions = el('div', 'actions');
        if (phase === 'empty') actions.append(action('issue', 'QR 발급'));
        if (phase === 'issued') actions.append(action('apply', '모의 앱으로 신청'));
        if (phase === 'pending') actions.append(action('approve', '신청 승인'));
        if (data.expires_at_ms) actions.append(action('cancel', 'QR 취소', ''));
        if (registered && idle) {
            if (!reset_pending && offline) actions.append(action('reconnect', 'PC 재접속'));
            if (!reset_pending && online) actions.append(action('disconnect', 'PC 연결 끊기', ''));
            if (!shared) actions.append(action('reset', reset_pending ? '초기화 이어서 진행' : '내 시험 초기화', ''));
        }
        if (actions.childElementCount) pc.append(actions);
    } else pc.append(el('p', 'hint', '읽기 전용입니다. 단계를 진행하려면 가상 PC 시험 키로 로그인하세요.'));
    const controls = el('div', 'actions');
    if (canRunVirtual && !reset_pending) {
        if (offline) controls.append(action('offline_open', '새 요청 키로 열기'));
        if (submitted) controls.append(action('retry', '같은 요청 키로 재전송', ''));
    }
    // Rejected requests have no command ID. Include them for this registration.
    if (http || offline?.rejected || data.member?.blocked || data.member?.phase === 'revoked') controls.append(historyButton(device_id));
    if (controls.childElementCount) command.append(controls);
    const panels = el('div', 'panels', command);
    if (registered) panels.append(memberPanel(data.member, canChange, action));
    $('#virtual-report').replaceChildren(pc, panels);
}
