'use strict';

const $ = selector => document.querySelector(selector);
const seoul = document.documentElement.dataset.environment === 'seoul-dev';
const passwordLogin = !!$('#reader-name');
const webLogin = !!$('#otp');
const adminPath = path => '.' + path;
const denied = passwordLogin ? '로그인이 만료되었거나 권한이 회수됐습니다.' : '접근 거부 · 관리자 키를 확인하세요.';
let sessionExpiry;
let virtualEnabled = false, canRunVirtual = false;
let pages = [], pageEnd, more = false, searchTimer, retainedSince;
const states = {
    succeeded: '성공', rejected: '거절', failed: '실패', expired: '만료', unknown: '미확인',
    pending: '처리 중', accepted: '접수', delivered: '허가 저장', running: '실행 중',
};
const kinds = { new: '신규', retry: '재전송', joined: '진행 중 합류', rejected: '접수 전 거절', pending: '처리 중', summary: '이전 명령 요약' };
const roles = { owner: 'Owner', member: '승인된 Member', pending: '승인 대기' };
const stages = {
    http_request: 'HTTP 요청 도착', identity: '계정 인증', controller: '등록 정보 대조',
    new: '새 명령 접수', retry: '동일 키 재전송', joined: '진행 중 명령 합류', http_response: 'HTTP 응답 생성',
    json_rejected: '요청 형식 거절', auth_rejected: '인증 거절', limit_rejected: '요청 제한',
    access_rejected: '권한 거절', admission_rejected: '접수 거절',
    offer_queued: 'Offer 대기열 등록', queue_failed: '대기열 등록 실패', offer_sent: 'Offer 전송',
    offer_failed: 'Offer 전송 실패', received: 'Agent 수신 확인', authorized: '시작 권한 재확인',
    reauth_failed: '시작 권한 확인 실패', granted: '시작 허가 저장', start_sent: 'Start 전송',
    start_failed: 'Start 전송 미확인', started: 'Started 수신', running: '실행 중 상태 저장',
    finished: 'Finished 수신', saved: '결과 저장', recovered: '뒤늦게 도착한 결과 저장',
    duplicate: '동일 결과 재보고', ack_sent: 'ResultAck 전송', ack_failed: 'ResultAck 전송 미확인',
    expired: '시작 기한 만료', disconnected: '연결 단절', observation_timeout: '관찰 기한 초과',
    snapshot_sent: '앱 구독에 전송', snapshot_failed: '앱 구독 전송 실패',
};
const advice = {
    device_offline: 'PC에 전달되지 않았습니다. 대상 PC와 Agent 연결을 확인하세요.',
    conditions_changed: '유효한 실행 조건을 확인할 수 없습니다. 제품을 다시 조회하세요.',
    owner_required: '이 작업에는 해당 PC의 Owner 권한이 필요합니다.',
    unauthorized: '로그인 상태와 앱의 인증 정보를 확인하세요.',
    controller_required: '요청한 휴대폰의 등록 상태를 확인하세요.',
    not_found: 'PC 등록과 요청 계정의 현재 권한을 확인하세요.',
    rate_limited: '요청 한도를 초과했습니다. 앱 응답의 Retry-After를 확인하세요.',
    invalid_json: '요청 본문의 JSON 문법을 확인하세요.',
    invalid_payload: '동작과 인자, 필수 필드의 형식을 확인하세요.',
    invalid_content_type: '요청의 Content-Type이 application/json인지 확인하세요.',
    body_too_large: '요청 본문이 4 KB를 초과했습니다. 전송 필드를 확인하세요.',
    request_key_conflict: '같은 요청 키로 보낸 PC와 동작이 일치하는지 확인하세요.',
    command_in_progress: '대상 PC에서 먼저 접수한 명령의 결과를 확인하세요.',
    disconnected_before_start: '시작 허가 전에 연결이 끊겼습니다. Agent 연결과 재인가 결과를 확인하세요.',
    start_deadline_elapsed: '시작 허가 기한이 지났습니다. 수신과 재인가에 걸린 시간을 확인하세요.',
    interrupted: '허가 후 실행 여부가 미확인입니다. 재실행하지 말고 같은 명령 ID의 복구 결과를 확인하세요.',
    aimy_running: 'PC에서 AIMY 실행을 확인했습니다. 같은 명령 ID로 휴대폰 결과를 대조하세요.',
    window_visible: 'Agent가 창 표시를 보고했습니다. 휴대폰 결과를 같은 명령 ID로 대조하세요.',
};
const columns = {
    requests: ['시각 · KST', '동작 / 요청 ID', 'PC / 휴대폰', 'HTTP', '상태 / 결과'],
    devices: ['PC 별칭', '등록 ID', 'Agent 프로토콜', '연결', '마지막 통신 · KST'],
    accounts: ['계정 별칭', '휴대폰', 'Owner', 'Member', '대기'],
    resets: ['시각 · KST', '변경 대상', '변경자', '사유', '결과'],
};
const views = { requests: '요청 기록', devices: '등록 PC', accounts: '계정과 휴대폰', resets: '초기화 이력' };
const reasons = Object.fromEntries(Array.from($('#reason').options, option => [option.value, option.text]));
const results = { removed: '해제 완료', changed: '상태 변경으로 중단', failed: '저장 실패' };
const short = id => id?.slice(0, 8) ?? '—';
const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 23).replace('T', ' ');
const clock = ms => kst(ms).slice(11);
const keyOf = row => row.operation_id || row.attempt_id || row.command_id || row.device_id || row.account;
const badge = state => el('span', 'badge ' + state, states[state] || (state === 'online' ? '온라인' : '오프라인'));
const online = pc => badge(pc.online ? 'online' : 'offline');
let token, timer, cursor = 0, generation = 0, paused = false, view = 'requests', selected, detailVersion = 0;
let devices = [], accounts = [], requests = [], previous = [], gapCount = 0, retryDetail = false;
const preview = $('#preview');
let previewTarget, previewContent, previewVersion = 0;
let canReset = false, canResetPhone = false, canResetMember = false, canResetAccount = false;
let trialAlias, canResetTrial = false;
let resets = [], confirmation, expiryTimer, previewMode = 'read';

function el(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children);
    return node;
}
function button(text, click, style = 'link') {
    const node = el('button', style, text);
    node.onclick = click;
    return node;
}
function time(ms, full = false) {
    if (!ms) return '미확인';
    const node = el('time', '', full ? kst(ms) : clock(ms));
    node.title = new Date(ms).toISOString();
    node.dateTime = node.title;
    return node;
}
function info(fields) {
    const dl = el('dl');
    for (const [label, value] of Object.entries(fields)) dl.append(el('dt', '', label), el('dd', '', value ?? '미확인'));
    return dl;
}
function status(text, style = '') {
    $('#status').textContent = text;
    $('#status').className = style;
}
function notice(text) {
    $('#notice').hidden = !text;
    $('#notice').textContent = text;
}
function enter() {
    $('#login').hidden = true;
    $('main').hidden = $('#pause').hidden = $('#logout').hidden = false;
}
function logout(message = '') {
    clearTimeout(sessionExpiry);
    if (passwordLogin && token) {
        fetch(adminPath('/logout'), { method: 'POST', headers: {Authorization: 'LinkAdmin ' + token, 'Content-Type': 'application/json',
            ...(webLogin && {'X-Link-Browser': '1'})}, body: '{}',
            redirect: 'error', keepalive: true }).catch(() => {});
    }
    if (webLogin) window.resetWebLogin();
    clearTimeout(timer);
    resetPages();
    if (!seoul) closePreview();
    generation++;
    detailVersion++;
    token = selected = undefined;
    view = 'requests';
    $('#bucket').value = '10s';
    paused = retryDetail = false;
    cursor = gapCount = 0;
    retainedSince = undefined;
    requests = previous = devices = accounts = [];
    resets = [];
    setAccess({}, {});
    $('#filters').reset();
    $('#login').hidden = false;
    $('#error').textContent = message;
    $('main').hidden = $('#pause').hidden = $('#logout').hidden = true;
    $('#pause').textContent = '갱신 정지';
    if (!seoul) {
        clearVirtual();
    }
    if (typeof clearDeployments === 'function') clearDeployments();
    for (const selector of ['tbody', '#detail', '#since', '#count', '#report']) $(selector).replaceChildren();
    status(message || '로그인 대기', message && 'warn');
    $('#key').focus();
}
function mayChange() {
    if (previewTarget?.kind === 'trial') return canResetTrial && previewTarget.trial === trialAlias;
    if (previewTarget?.kind === 'account') return canResetAccount;
    if (previewTarget?.member) return canResetMember;
    return previewTarget?.phone ? canResetPhone : canReset;
}
function setAccess(pcs, users) {
    if (typeof showDeployments === 'function') $('[data-view=deployments]').hidden = !pcs.deployments;
    if (seoul) return;
    virtualEnabled = typeof pcs.can_run_virtual_pc === 'boolean';
    canRunVirtual = pcs.can_run_virtual_pc === true;
    $('[data-view=virtual]').hidden = !virtualEnabled;
    $('.env').textContent = pcs.deployments ? 'DEV · QA' : virtualEnabled ? '모의 시험' : '로컬 시험';
    canReset = pcs.can_reset === true;
    canResetPhone = users.can_reset_phone === true;
    canResetMember = pcs.can_reset_member === true;
    canResetAccount = users.can_reset_account === true;
    trialAlias = users.trial;
    canResetTrial = !!trialAlias && users.can_reset_trial === true;
    $('#trial-preview').hidden = !trialAlias || view !== 'resets';
    $('#access').classList.toggle('write', canReset || canResetPhone || canResetMember || canResetAccount || canResetTrial || canRunVirtual);
    $('#access').textContent = canRunVirtual ? '가상 PC 제어' : canReset ? 'PC 등록 변경 가능' : canResetPhone ? '휴대폰 해제 가능' :
        canResetMember ? 'Member 해제 가능' : canResetAccount ? '시험 계정 초기화 가능' :
        canResetTrial ? '전체 시험 초기화 가능' : '읽기 전용';
}
function resetPages() {
    clearTimeout(searchTimer);
    pages = [];
    pageEnd = undefined;
    more = false;
}
function requestPath() {
    if (!seoul) return '/attempts?after=' + cursor;
    const params = new URLSearchParams({ minutes: $('#range').value });
    if (view === 'requests') {
        params.set('q', $('#search').value.trim());
        params.set('state', $('#state').value);
        params.set('hide', $('#hide').checked);
        const end = $('#until').value;
        if (end) params.set('until', Date.parse(end + ':59.999+09:00'));
        if (pages.length) {
            params.set('before', pages.at(-1));
            params.set('until', pageEnd);
        }
    }
    return '/attempts?' + params;
}
async function request(path, body) {
    const response = await fetch(adminPath(path), {
        method: body ? 'POST' : 'GET', body: JSON.stringify(body),
        headers: { Authorization: 'LinkAdmin ' + token, ...(body && { 'Content-Type': 'application/json' }) },
        signal: AbortSignal.timeout(5000),
        cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
}
async function refresh() {
    const current = ++generation;
    clearTimeout(timer);
    try {
        if (view === 'deployments') {
            const data = await request('/deployments');
            if (generation === current) showDeployments(data);
            return;
        }
        if (view === 'virtual') {
            const data = await request('/virtual-pc');
            if (generation === current) showVirtual(data);
            return;
        }
        if (view === 'system') {
            const data = await request('/system?bucket=' + $('#bucket').value);
            if (generation !== current) return;
            if (!$('#login').hidden) {
                enter();
                render();
            }
            showSystem(data);
            return;
        }
        const [data, pcs, users, audit] = await Promise.all([
            request(requestPath()), request('/devices'), request('/accounts'), seoul ? { resets: [] } : request('/resets'),
        ]);
        if (generation !== current) return;
        const initial = !cursor;
        if (seoul) {
            if (pages.length && retainedSince !== data.since) {
                resetPages();
                return refresh();
            }
            retainedSince = data.since;
            pageEnd = data.until;
            more = data.more;
        }
        const gap = data.gaps + data.dropped;
        const reset = initial || data.reset;
        if (gap > gapCount && !reset) {
            gapCount = gap;
            cursor = 0;
            return refresh();
        }
        gapCount = gap;
        const changed = reset || data.attempts.length ||
            JSON.stringify([devices, accounts, resets]) !== JSON.stringify([pcs.devices, users.accounts, audit.resets]);
        if (reset) {
            previous = data.previous;
            requests = [];
        }
        const merged = new Map(requests.map(row => [row.attempt_id, row]));
        for (const row of data.attempts) merged.set(row.attempt_id, row);
        requests = [...merged.values()].sort((a, b) => b.seq - a.seq);
        devices = pcs.devices;
        accounts = users.accounts;
        resets = audit.resets;
        setAccess(pcs, users);
        cursor = data.cursor;
        if (!$('#login').hidden) {
            enter();
            if (virtualEnabled) return openView('virtual');
            if (!seoul && pcs.deployments) return openView('deployments');
        }
        $('#since').textContent = (data.pruned ? '보관 시작  ' : '수집 시작  ') + kst(data.since).slice(0, 19) + ' KST';
        const updated = clock(Date.now()).slice(0, 8) + ' KST';
        status(data.paused ? '수집 중단' : paused ? '갱신 정지' + (seoul ? ' · ' + updated : '') : '수집 중 · ' + updated,
            paused || gap || data.paused ? 'warn' : 'ok');
        notice(data.paused ? '진단 수집이 중단됐습니다. 서버 저장 공간과 기록 상태를 확인하세요.' :
            gap ? '진단 기록에 누락이 있습니다. 목록을 다시 읽었습니다. 일부 단계를 확인할 수 없습니다.' :
            data.pruned && data.from < data.since ? '조회 범위에 보관 기간 이전의 기록이 포함됩니다. 이전 요청의 도달 여부는 미확인입니다.' :
            data.restarted ? '조회 범위에 서버 재시작이 있습니다. 수집이 중단된 동안의 요청과 종료 시각은 확인할 수 없습니다.' : '');
        if (changed || retryDetail || $('#range').value !== '0') render();
        if (preview.open && previewMode === 'read') await loadPreview();
    } catch (error) {
        if (generation !== current) return;
        if (['401', '403'].includes(error.message)) return logout(denied);
        // The system route authenticates independently, even if the event DB is unavailable.
        if (!$('#login').hidden && error.message === '503' && view !== 'system') {
            view = 'system';
            return refresh();
        }
        if (!$('#login').hidden) return logout('수집 중단 · 관리자 서버를 확인하세요.');
        if (view === 'virtual') {
            clearVirtual();
            notice('가상 PC 상태를 확인할 수 없습니다. 다시 조회하세요.');
            status('조회 중단', 'warn');
            return;
        }
        if (view === 'system') {
            $('#report').replaceChildren(el('p', 'hint', '서버 상태를 확인할 수 없습니다. 다시 조회하세요.'));
            status(paused ? '갱신 정지' : '수집 중단 · 재연결 중', 'warn');
            notice('');
            return;
        }
        if (preview.open && previewMode === 'read') previewError('서버 연결이 끊겼습니다. 다시 연결되면 영향을 확인합니다.');
        status('수집 중단 · 재연결 중', 'warn');
        notice(cursor ? '마지막으로 받은 기록입니다. 서버에 다시 연결되면 자동 갱신됩니다.' :
            '목록을 읽을 수 없습니다. 서버 상태에서 수집 여부를 확인하세요.');
    } finally {
        if (generation === current && token && !paused) timer = setTimeout(refresh, 2000);
    }
}
function role(pc, account) {
    return pc.owner === account ? 'owner' : pc.members.find(m => m.account === account)?.role;
}
function pcName(id) { return devices.find(pc => pc.device_id === id)?.name; }
function openView(name, id, filter = '', around) {
    resetPages();
    const wasReport = view === 'system' || view === 'virtual' || view === 'deployments';
    if (view === 'deployments') clearDeployments();
    if (view === 'virtual') clearVirtual();
    view = name;
    selected = id;
    $('#filters').reset();
    $('#search').value = filter;
    if (seoul && name === 'requests') {
        if (around) $('#until').value = kst(around + 5 * 60000).slice(0, 16).replace(' ', 'T');
        else if (filter) $('#range').value = '10080';
    }
    $('aside').scrollTop = $('.scroll').scrollTop = 0;
    $('#detail').replaceChildren();
    detailVersion++;
    if (seoul && name === 'requests') {
        requests = [];
        render();
        selected = id;
        return refresh();
    }
    render();
    if (view === 'system') return checkSystem();
    if (view === 'virtual' || view === 'deployments' || wasReport || seoul) refresh();
    $('tr[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
}
function historyButton(id) { return button('요청 이력', () => openView('requests', undefined, id)); }
function accountLink(account) {
    return account && accounts.some(a => a.account === account)
        ? button(account, () => openView('accounts', account)) : account;
}
function pcLink(id) {
    return pcName(id) ? button(pcName(id) + ' · ' + short(id), () => openView('devices', id)) : id;
}
function memberAction(role) {
    return role === 'member' ? '공유 권한 회수' : '대기 신청 취소';
}
function cells(row) {
    if (view === 'resets') return [time(row.at_ms), [row.trial ? '전체 시험 초기화' : row.owned_count != null ? '계정 등록 초기화' :
        row.application_id ? memberAction(row.role) : row.phone ?? row.name,
        el('code', '', row.trial ?? row.account ?? short(row.device_id))],
        row.actor, reasons[row.reason], results[row.result]];
    if (view === 'devices') return [row.name, short(row.device_id), row.version ? 'v' + row.version : '—',
        online(row), time(row.last_seen_ms, true)];
    if (view === 'accounts') return [row.account, row.phones.length,
        ...Object.keys(roles).map(r => devices.filter(pc => role(pc, row.account) === r).length)];
    return [
        [time(row.at_ms), el('small', '', kinds[row.kind])],
        [el('strong', '', row.action ?? '동작 미확인'), el('code', '', short(row.attempt_id))],
        [short(row.device_id), el('code', '', row.phone ?? '—')],
        row.http ?? '—', [badge(row.state), el('code', '', row.code ?? '—')],
    ];
}
function render() {
    for (const tab of document.querySelectorAll('nav button')) tab.setAttribute('aria-current', tab.dataset.view === view);
    if (typeof showDeployments === 'function') $('#deployments').hidden = view !== 'deployments';
    $('.workspace').hidden = view === 'system' || view === 'virtual' || view === 'deployments';
    $('#system').hidden = view !== 'system';
    if (!seoul) $('#virtual').hidden = view !== 'virtual';
    if (view === 'system' || view === 'virtual' || view === 'deployments') return;
    const source = { requests: [...requests, ...previous], devices, accounts, resets }[view];
    const query = $('#search').value.trim().toLowerCase();
    const range = Number($('#range').value);
    const rows = source.filter(row => {
        if (seoul && view === 'requests') return true;
        if (view === 'requests' && (
            (range && Date.now() - row.at_ms > range * 60000) ||
            ($('#state').value && row.state !== $('#state').value) ||
            ($('#hide').checked && row.action?.endsWith('.status')))) return false;
        return !query || [...Object.values(row), pcName(row.device_id), kinds[row.kind], states[row.state],
            reasons[row.reason], results[row.result],
            ...(row.members ?? []).flatMap(m => [m.account, m.application_id]), ...(row.phones ?? []).map(p => p.phone)]
            .join(' ').toLowerCase().includes(query);
    });
    $('#options').hidden = view !== 'requests';
    if (seoul) $('#search').placeholder = {
        devices: 'PC 별칭 · 등록 ID · 계정 · 신청 ID', accounts: '계정 · 휴대폰 별칭',
        requests: '등록 ID · 계정 · 휴대폰 · 동작 · 코드 · 명령 ID',
    }[view];
    if (!seoul) $('#trial-preview').hidden = !trialAlias || view !== 'resets';
    $('#pages').hidden = !seoul || view !== 'requests' || !(pages.length || more);
    $('#newer').disabled = !pages.length;
    $('#older').disabled = !more;
    $('#page').textContent = (pages.length + 1) + '페이지';
    $('#title').textContent = views[view];
    $('#count').textContent = rows.length + (rows.length === source.length ? '' : ' / ' + source.length);
    $('#empty').hidden = rows.length !== 0;
    $('#empty').textContent = source.length ? '조건에 맞는 기록이 없습니다.' : '아직 기록이 없습니다.';
    if (seoul && view === 'requests') $('#empty').textContent =
        '이 범위에 기록된 요청이 없습니다. 수집 시작 시각과 앱 전송 상태를 확인하세요.';
    $('thead').replaceChildren(el('tr', '', ...columns[view].map((text, i) =>
        el('th', i === 3 && view === 'requests' ? 'optional' : '', text))));
    const position = $('.scroll').scrollTop;
    const row = rows.find(r => keyOf(r) === selected) || rows[0];
    $('tbody').replaceChildren(...rows.map(item => {
        const tr = el('tr', '', ...cells(item).map((value, i) =>
            el('td', i === 3 && view === 'requests' ? 'optional' : '', ...[value].flat())));
        tr.tabIndex = 0;
        tr.dataset.id = keyOf(item);
        tr.setAttribute('aria-selected', item === row);
        tr.onclick = () => {
            $('tr[aria-selected=true]')?.setAttribute('aria-selected', false);
            tr.setAttribute('aria-selected', true);
            show(item);
            if (matchMedia('(max-width:840px)').matches) $('aside').scrollIntoView({ block: 'nearest' });
        };
        tr.onkeydown = event => { if (event.key === 'Enter') tr.click(); };
        return tr;
    }));
    $('.scroll').scrollTop = position;
    show(row);
}
function show(row) {
    const version = ++detailVersion;
    retryDetail = false;
    const detail = $('#detail');
    const same = row && keyOf(row) === selected;
    const position = same ? $('aside').scrollTop : 0;
    selected = row && keyOf(row);
    if (!same) $('aside').scrollTop = 0;
    if (!row) return detail.replaceChildren(el('p', '', '목록에서 항목을 선택하면 상세 정보가 표시됩니다.'));
    if (view === 'resets') {
        const target = row.trial ? { '격리 시험': row.trial, '대상 계정': row.account_count, '휴대폰': row.phone_count,
            '등록 PC': row.pc_count, '공유 권한': row.member_count, '대기 신청': row.pending_count } :
            row.owned_count != null ? { '계정': accountLink(row.account), '휴대폰': row.phone_count,
            '소유 PC': row.owned_count, '다른 PC 권한·신청': row.membership_count } :
            row.phone ? { '휴대폰': row.phone, '계정': accountLink(row.account) } :
            { PC: row.name, '등록 ID': row.device_id };
        if (row.application_id) Object.assign(target, { '작업': memberAction(row.role),
            '신청 ID': row.application_id, '계정': accountLink(row.account) });
        const removed = row.trial || row.owned_count != null ? '재등록하려면 이메일 OTP로 휴대폰을 먼저 등록한 뒤 새 QR을 사용하세요.' :
            row.application_id ? '다시 공유하려면 새 QR로 신청하고 Owner의 승인을 받으세요.' :
            row.phone ? '해당 자격은 폐기됐습니다. 다시 등록하려면 앱에서 이메일 OTP를 확인하세요.' :
            '이전 등록은 해제됐습니다. 재등록하면 새 ID를 받습니다.';
        detail.replaceChildren(el('h2', '', results[row.result]),
            info({ '작업 ID': row.operation_id, '시각 · KST': time(row.at_ms, true), '변경자': row.actor,
                '변경 사유': reasons[row.reason], ...target }),
            el('p', 'hint', row.result === 'removed' ? removed :
                '이 작업으로 변경된 등록은 없습니다. 현재 등록 상태를 다시 확인하세요.'),
            el('div', 'actions', historyButton(row.phone ?? row.device_id ?? row.account ?? '')));
        return;
    }
    if (view === 'devices') {
        detail.replaceChildren(el('div', 'pair', el('h2', '', row.name), online(row)),
            info({ '등록 ID': row.device_id, '마지막 통신': time(row.last_seen_ms, true),
                'Agent 프로토콜': row.version ? 'v' + row.version : null, '런처': row.launcher, '장비': row.monitor }),
            el('p', '', '유효한 표본만 표시합니다. reachable은 네트워크 응답입니다.'),
            el('h3', '', '현재 등록 관계'), el('div', 'entry', 'Owner', accountLink(row.owner)),
            ...row.members.map(member => el('div', 'entry member',
                el('div', '', roles[member.role], el('p', '', '신청 ', el('code', '', short(member.application_id)))),
                el('div', 'pair', accountLink(member.account), seoul ? '' : button('해제 영향 보기',
                    () => openPreview({ device_id: row.device_id, owner: row.owner, member }), '')))),
            el('div', 'actions', historyButton(row.device_id),
                webLogin && window.manageRegistration ? button('등록 관리', () => window.manageRegistration(row.owner), '') :
                seoul ? '' : button('등록 초기화 영향 보기', () => openPreview({ device_id: row.device_id }), '')));
        if (seoul) showSessions(row, version, position);
        return;
    }
    if (view === 'accounts') {
        const pcs = devices.filter(pc => role(pc, row.account));
        detail.replaceChildren(el('div', 'pair', el('h2', '', row.account), historyButton(row.account)),
            webLogin && window.manageRegistration ? button('등록 관리', () => window.manageRegistration(row.account), '') :
            seoul ? '' : el('div', 'actions', button('Link 등록 초기화 영향 보기',
                () => openPreview({ kind: 'account', account: row.account }), '')),
            el('h3', '', '등록 휴대폰 · ' + row.phones.length),
            ...row.phones.map(p => el('div', 'entry phone', el('div', '', p.phone,
                el('p', '', '마지막 사용 ', time(p.last_used_ms, true))),
                el('div', 'pair', historyButton(p.phone), seoul ? '' : button('해제 영향 보기',
                    () => openPreview({ phone: p.phone, account: row.account }), '')))),
            el('h3', '', 'PC별 권한과 대기 신청'),
            ...pcs.map(pc => el('div', 'entry', pcLink(pc.device_id), roles[role(pc, row.account)])),
            el('p', 'hint', '등록 휴대폰은 계정의 권한을 공유합니다. 실제 요청은 휴대폰별 이력에서 확인하세요.'));
        if (seoul) showSessions(row, version, position);
        return;
    }
    if (!same || !detail.children.length) detail.replaceChildren(el('p', '', '상세 기록을 읽고 있습니다…'));
    request(row.attempt_id ? '/attempts/' + selected : '/commands/' + selected + '/events')
        .then(({ events, truncated }) => {
            if (version !== detailVersion) return;
            const top = $('aside').scrollTop;
            detail.replaceChildren(...requestDetail(row, events));
            if (truncated) detail.prepend(el('p', 'hint', '최근 500단계만 표시합니다. 이전 기록이 더 있습니다.'));
            $('aside').scrollTop = top;
        }).catch(error => {
            if (version !== detailVersion) return;
            if (error.message === '401') return logout(denied);
            retryDetail = true;
            detail.replaceChildren(el('p', '', '상세 기록을 읽을 수 없습니다. 연결을 확인하세요.'));
        });
}

const connectionReasons = {
    online: '접속 중', unknown: '종료 미확인', close_frame: '종료 프레임 수신', timeout: '통신 시간 초과',
    transport_lost: '연결 단절', send_failed: '전송 실패', queue_failed: '전송 대기열 실패',
    invalid_frame: '잘못된 메시지', reauth_failed: '권한 재확인 실패', processing_failed: '메시지 처리 실패',
    registration_removed: '등록 해제', cancelled: '연결 취소', subscription_ended: '구독 종료', no_close: '종료 기록 없음',
};
async function showSessions(row, version, top) {
    const device = row.device_id;
    const panel = el('section', 'sessions');
    $('#detail').append(el('h3', '', device ? 'PC 연결 이력' : '계정 구독 이력'), panel);
    const path = device ? '/devices/' + device + '/connections' : '/accounts/' + row.account + '/subscriptions';
    try {
        const { sessions } = await request(path);
        if (version !== detailVersion) return;
        if (!sessions.length) return panel.append(el('p', '', '수집된 연결 기록이 없습니다.'));
        panel.append(el('p', '', '최근 ' + sessions.length + '건 · KST' + (device ? '' : ' · 구독한 휴대폰은 구분할 수 없습니다.')));
        for (const s of sessions) {
            const label = connectionReasons[s.reason] ?? '미확인';
            const end = s.closed_ms || s.last_ms;
            panel.append(el('article', 'session ' + s.reason,
                el('div', 'pair', el('strong', '', label), el('small', '', 'v' + s.version + ' · ' + s.session)),
                info({ '접속': time(s.opened_ms, true), [device ? '마지막 통신' : '마지막 전송']: time(s.last_ms, true),
                    ...(s.closed_ms ? { '종료': time(s.closed_ms, true) } : {}) }),
                el('div', 'pair', el('small', '', '서버 기동 ' + short(s.boot)),
                    button('이 시점 요청', () => openView('requests', undefined, device || row.account, end)))));
        }
        $('aside').scrollTop = top;
    } catch (error) {
        if (version !== detailVersion) return;
        if (error.message === '401') return logout(denied);
        panel.append(el('p', 'hint', '연결 이력을 확인할 수 없습니다.'));
    }
}

$('#trial-preview').onclick = () => openPreview({ kind: 'trial', trial: trialAlias });
function openPreview(target) {
    previewTarget = target;
    resetDialog();
    $('#checked').textContent = '';
    $('#impact').replaceChildren(el('p', 'hint', '등록 정보를 확인하고 있습니다…'));
    preview.showModal();
    preview.scrollTop = 0;
    loadPreview();
}
function closePreview() {
    previewVersion++;
    previewTarget = previewContent = undefined;
    resetDialog();
    preview.close();
    $('#impact').replaceChildren();
    $('#checked').replaceChildren();
}
function previewError(message) {
    previewVersion++;
    resetDialog();
    previewContent = undefined;
    $('#impact').replaceChildren(el('p', 'hint warning', message),
        el('code', '', previewTarget.trial ?? previewTarget.phone ?? previewTarget.device_id ?? previewTarget.account),
        ...(previewTarget.member ? [el('p', '', '신청 ID ', el('code', '', previewTarget.member.application_id))] : []));
    $('#checked').textContent = '조회 실패';
}
function resetPath() {
    const { kind, account, phone, device_id, member } = previewTarget;
    if (kind === 'trial') return '/trial/reset';
    if (kind === 'account') return '/accounts/' + account + '/reset';
    if (member) return '/devices/' + device_id + '/members/' + member.application_id + '/reset';
    return (phone ? '/phones/' + phone : '/devices/' + device_id) + '/reset';
}
function matchesMember(data) {
    const { device_id, owner, member } = previewTarget;
    return data.device_id === device_id && data.owner === owner && data.application_id === member.application_id &&
        data.account === member.account && ['member', 'pending'].includes(data.role);
}
function showImpact(data) {
    const { kind, member, phone } = previewTarget;
    const items = kind === 'trial' ? trialImpact(data) : kind === 'account' ? accountImpact(data) :
        member ? memberImpact(data, member.role) : phone ? phoneImpact(data) : resetImpact(data);
    $('#impact').replaceChildren(...items);
}
function changeBlock(data) {
    if (['trial', 'account'].includes(previewTarget.kind)) {
        if (data.blocked === 'empty_trial') return '이 시험에 해제할 등록이나 QR이 없습니다.';
        if (data.blocked === 'empty_account') return '해제할 등록이 없습니다.';
        if (data.blocked === 'otp_pending') return '진행 중인 이메일 인증을 완료하거나 취소한 뒤 다시 확인하세요.';
        if (data.blocked === 'otp_required') return '모의 이메일 OTP로 휴대폰을 등록한 시험 계정만 초기화할 수 있습니다.';
        const review = data.history ? data.history.review_commands.length :
            data.account_history.review_commands.length + data.other_history.review_commands.length;
        if (data.blocked !== null || review) {
            return '진행 중이거나 결과가 미확인인 명령과 초기화 조건을 확인하세요.';
        }
        return '';
    }
    if (previewTarget.member && previewTarget.member.role !== data.role) {
        return '신청 상태가 바뀌었습니다. 창을 닫고 현재 등록 관계에서 다시 선택하세요.';
    }
    if (data.phone && !data.remaining_phones.length) {
        return '마지막 휴대폰은 관리자 페이지에서 해제할 수 없습니다. 앱에서 이메일 OTP를 확인하세요.';
    }
    return (data.account_history ?? data).review_commands.length ?
        '명령이 진행 중이거나 결과가 미확인인 동안 해제할 수 없습니다.' : '';
}
async function loadPreview() {
    const version = ++previewVersion;
    const { kind, phone, account, device_id, member } = previewTarget;
    try {
        const { at_ms, ...data } = await request(resetPath() + '-preview');
        if (version !== previewVersion || !preview.open) return;
        if (kind === 'trial') {
            if (data.trial !== previewTarget.trial) return previewError('격리 시험이 바뀌었습니다. 다시 로그인하세요.');
        } else if (kind === 'account') {
            if (data.account !== account) return previewError('선택한 계정과 응답이 다릅니다.');
        } else if (member) {
            if (!matchesMember(data)) return previewError('선택한 PC 또는 신청과 응답이 다릅니다.');
        } else if (phone) {
            if (data.phone !== phone || data.account !== account) return previewError('선택한 휴대폰 또는 계정과 응답이 다릅니다.');
        } else if (data.device_id !== device_id) return previewError('선택한 등록 ID와 응답이 다릅니다.');
        // Preserve text selection when only the observation time changed.
        const content = JSON.stringify(data);
        if (previewContent !== content) {
            $('#reason').value = '';
            $('#prepare-reset').disabled = true;
            showImpact(data);
            previewContent = content;
        }
        const blocked = mayChange() ? changeBlock(data) : '';
        $('#preview-access').textContent = !mayChange() ? '읽기 전용' : blocked ? '해제 불가' : $('#access').textContent;
        $('#reset-controls').hidden = !mayChange() || !!blocked;
        $('#reset-message').textContent = mayChange() ? blocked : '';
        $('#checked').replaceChildren('조회 시각 ', time(at_ms, true), ' KST');
    } catch (error) {
        if (version !== previewVersion || !preview.open) return;
        if (['401', '403'].includes(error.message)) return logout(denied);
        const missing = kind === 'trial' ? '전체 초기화가 활성화된 격리 시험인지 확인하세요.' :
            kind === 'account' ? '계정 등록을 확인할 수 없습니다. 계정 목록을 다시 확인하세요.' :
            member ? '이 PC에서 해당 신청을 찾을 수 없습니다. 현재 등록 관계를 다시 확인하세요.' :
            phone ? '휴대폰 등록을 찾을 수 없습니다. 계정 목록을 다시 확인하세요.' : '이 PC 등록은 더 이상 존재하지 않습니다.';
        previewError(error.message === '404' ? missing : '영향 범위를 확인할 수 없습니다. 다시 조회하세요.');
    }
}
function resetDetails() {
    const { member, phone, account, device_id } = previewTarget;
    if (previewTarget.kind === 'trial') return {
        title: '전체 시험 초기화', target: { '격리 시험': previewTarget.trial },
        prompt: '초기화할 시험 별칭 전체를 입력하세요. ', expected: previewTarget.trial,
        success: '이 시험의 모든 등록과 연결을 해제했습니다. 서버와 이력은 유지됩니다. 모의 OTP와 새 QR로 재등록하세요.',
    };
    if (previewTarget.kind === 'account') return {
        title: '시험 계정의 Link 등록 초기화', target: { '계정': account },
        prompt: '초기화할 계정 별칭 전체를 입력하세요. ', expected: account,
        success: '이 시험 계정의 Link 등록을 해제했습니다. 이메일 OTP로 휴대폰을 먼저 등록한 뒤 새 QR을 사용하세요.',
    };
    if (member) return {
        title: memberAction(member.role),
        target: { '등록 ID': device_id, '신청 ID': member.application_id, '계정': member.account },
        prompt: '신청 ID의 마지막 8자리를 입력하세요. ',
        expected: member.application_id.slice(-8),
        success: member.role === 'member' ? '선택한 계정의 이 PC 공유 권한을 회수했습니다.' : '선택한 대기 신청을 취소했습니다.',
    };
    if (phone) return {
        title: '휴대폰 자격 해제', target: { '휴대폰': phone, '계정': account },
        prompt: '해제할 휴대폰 별칭 전체를 입력하세요. ', expected: phone,
        success: '이 휴대폰의 제어 자격을 해제했습니다. 다른 휴대폰과 PC 권한은 유지됩니다.',
    };
    return {
        title: 'PC 등록 초기화', target: { '등록 ID': device_id },
        prompt: '등록 ID의 마지막 8자리를 입력하세요. ', expected: device_id.slice(-8),
        success: '선택한 시험 PC의 등록을 해제했습니다. 명령과 요청 키는 보존했습니다.',
    };
}
function resetDialog() {
    clearTimeout(expiryTimer);
    previewMode = 'read';
    confirmation = undefined;
    $('#reason').value = $('#confirm-input').value = '';
    $('#reason').disabled = $('#confirm-input').disabled = false;
    $('#show-resets').onclick = null;
    $('#reset-controls').hidden = $('#confirmation').hidden = $('#show-resets').hidden = true;
    $('#recheck').hidden = $('#close-preview').disabled = false;
    $('#prepare-reset').disabled = $('#execute-reset').disabled = true;
    $('#reset-message').textContent = $('#confirm-label').textContent = $('#confirm-reason').textContent = '';
    const { phone, member } = previewTarget ?? {};
    $('#preview-access').textContent = mayChange() ? $('#access').textContent : '읽기 전용';
    const isAccount = previewTarget?.kind === 'account';
    const isTrial = previewTarget?.kind === 'trial';
    $('#reason option[value=owner_change]').hidden = !!phone || !!member || isAccount || isTrial;
    $('#reason option[value=reregister]').hidden = !!member;
    $('#reason option[value=reapply]').hidden = !member;
    if (isTrial) {
        $('#preview-title').textContent = '전체 시험 초기화 영향';
        $('#preview-note').textContent = '현재 격리 시험의 모든 PC와 휴대폰 등록, 공유 권한과 대기 신청이 해제됩니다.';
        $('#confirm-input').maxLength = previewTarget.trial.length;
        $('#confirm-note').textContent = '이 작업은 되돌릴 수 없습니다. 모든 QR과 연결이 끊기며 재등록에는 모의 이메일 OTP가 필요합니다.';
        $('#execute-reset').textContent = '이 시험의 전체 등록 초기화';
        return;
    }
    if (isAccount) {
        $('#preview-title').textContent = '계정의 Link 등록 초기화 영향';
        $('#preview-note').textContent = mayChange() ? '시험 계정의 마지막 휴대폰과 소유 PC의 모든 공유 관계도 해제됩니다.' :
            '선택한 계정의 Link 등록을 모두 해제할 경우를 보여 줍니다. 실제 등록은 변경되지 않습니다.';
        $('#confirm-input').maxLength = previewTarget.account.length;
        $('#confirm-note').textContent = '진행 중인 QR 등록과 PC 해제 확인도 취소됩니다. 되돌릴 수 없으며 재등록에는 이메일 OTP가 필요합니다.';
        $('#execute-reset').textContent = '이 시험 계정의 Link 등록 초기화';
        return;
    }
    $('#confirm-input').maxLength = phone ? phone.length : 8;
    if (member) {
        $('#preview-title').textContent = 'Member 해제 영향 미리보기';
        $('#preview-note').textContent = 'PC 등록과 다른 계정의 권한은 유지됩니다.';
        $('#confirm-note').textContent = '다시 공유하려면 새 QR로 신청하고 Owner의 승인을 받아야 합니다.';
        $('#execute-reset').textContent = memberAction(member.role);
        return;
    }
    $('#confirm-note').textContent = phone ?
        '기존 자격은 복원할 수 없습니다. 이 휴대폰에서 진행 중인 QR 등록과 PC 해제 확인도 취소됩니다.' :
        '등록을 해제하면 기존 연결을 복원할 수 없습니다. 다시 사용하려면 새 QR로 등록하세요.';
    $('#execute-reset').textContent = phone ? '이 휴대폰 자격 해제' : '이 PC 등록 초기화';
    $('#preview-title').textContent = phone ? '휴대폰 해제 영향 미리보기' : '등록 초기화 영향 미리보기';
    $('#preview-note').textContent = phone ? '선택한 휴대폰의 Link 제어 자격만 해제할 경우를 보여 줍니다.' :
        '선택한 PC 한 대의 등록을 해제할 경우를 보여 줍니다.';
}
function endReset(message, operationId) {
    resetDialog();
    previewMode = 'result';
    previewContent = undefined;
    const { title, target } = resetDetails();
    $('#preview-title').textContent = title;
    $('#preview-note').textContent = message;
    $('#impact').replaceChildren(info({ ...target, ...(operationId && { '작업 ID': operationId }) }));
    $('#checked').textContent = '';
    $('#show-resets').hidden = !operationId;
    $('#show-resets').onclick = () => {
        closePreview();
        openView('resets', operationId, operationId);
        refresh();
    };
    $('#recheck').hidden = !!operationId;
    preview.scrollTop = 0;
}
$('#reason').onchange = () => { $('#prepare-reset').disabled = !$('#reason').value; };
$('#prepare-reset').onclick = async () => {
    const reason = $('#reason').value;
    if (!previewTarget || !mayChange() || !reason || previewMode !== 'read' || !previewContent) return;
    const { phone, account, device_id, member } = previewTarget;
    const version = ++previewVersion;
    previewMode = 'preparing';
    $('#reason').disabled = $('#prepare-reset').disabled = true;
    $('#reset-message').textContent = '최신 등록 정보를 확인하고 있습니다…';
    const started = performance.now();
    try {
        const data = await request(resetPath() + '/prepare', { reason, role: member?.role, trial: previewTarget.trial });
        if (version !== previewVersion || !preview.open) return;
        const matches = previewTarget.kind === 'trial' ? data.preview.trial === previewTarget.trial :
            previewTarget.kind === 'account' ? data.preview.account === account :
            member ? matchesMember(data.preview) :
            phone ? data.preview.phone === phone && data.preview.account === account :
            data.preview.device_id === device_id;
        if (!matches || data.reason !== reason || !data.confirmation_id || changeBlock(data.preview)) {
            return endReset('대상과 변경 내용을 다시 확인하세요.');
        }
        // Freeze the server's new snapshot. A poll must never replace it under the confirmation.
        previewMode = 'confirm';
        confirmation = data.confirmation_id;
        const { title, prompt, expected } = resetDetails();
        showImpact(data.preview);
        $('#preview-title').textContent = title + ' 최종 확인';
        $('#preview-note').textContent = '아래 최신 정보를 확인하세요. ' + data.expires_in + '초 동안만 유효합니다.';
        $('#checked').replaceChildren('확인 시각 ', time(data.preview.at_ms, true), ' KST');
        $('#reset-controls').hidden = true;
        $('#reset-message').textContent = '';
        $('#confirmation').hidden = false;
        $('#confirm-reason').textContent = reasons[reason] + ' · ' + data.actor;
        $('#confirm-label').replaceChildren(prompt, el('strong', '', expected));
        preview.scrollTop = 0;
        expiryTimer = setTimeout(() => endReset('확인 시간이 지났습니다. 다시 조회하세요.'),
            data.expires_in * 1000 - (performance.now() - started));
    } catch (error) {
        if (version !== previewVersion || !preview.open) return;
        endReset(error.message === '409' ? '등록 또는 명령 상태가 바뀌었습니다. 다시 조회하세요.' :
            '변경을 준비하지 못했습니다. 권한과 등록 상태를 다시 확인하세요.');
    }
};
$('#confirm-input').oninput = () => {
    const { expected } = resetDetails();
    $('#execute-reset').disabled = $('#confirm-input').value.toLowerCase() !== expected.toLowerCase();
};
$('#execute-reset').onclick = async () => {
    if (!previewTarget || previewMode !== 'confirm' || !confirmation || !mayChange() || $('#execute-reset').disabled) return;
    const { phone, device_id, member } = previewTarget;
    const version = ++previewVersion;
    const id = confirmation;
    clearTimeout(expiryTimer);
    previewMode = 'saving';
    $('#recheck').hidden = $('#close-preview').disabled = $('#confirm-input').disabled = $('#execute-reset').disabled = true;
    $('#reset-message').textContent = '등록과 변경 이력을 저장하고 있습니다…';
    try {
        const data = await request(resetPath(), { confirmation_id: id, trial: previewTarget.trial });
        if (version !== previewVersion || !preview.open) return;
        const matches = previewTarget.kind === 'trial' ? data.trial === previewTarget.trial :
            previewTarget.kind === 'account' ? data.account === previewTarget.account :
            phone ? data.phone === phone : data.device_id === device_id;
        if (member && (data.application_id !== member.application_id || data.role !== member.role)) throw new Error();
        if (!matches || data.operation_id !== id || data.result !== 'removed') throw new Error();
        endReset(resetDetails().success, id);
    } catch (error) {
        if (version !== previewVersion || !preview.open) return;
        endReset(error.message === '409' ? '확인이 만료되었거나 등록 상태가 바뀌었습니다. 이력과 현재 등록을 확인하세요.' :
            '완료 여부를 확인할 수 없습니다. 다시 시도하기 전에 작업 ID로 이력과 현재 등록을 확인하세요.', id);
    }
    refresh();
};
preview.oncancel = event => {
    event.preventDefault();
    if (previewMode !== 'saving') closePreview();
};
$('#close-preview').onclick = closePreview;
$('#recheck').onclick = () => {
    resetDialog();
    previewContent = undefined;
    loadPreview();
};

function commandWarning(commands, scope = 'pc') {
    const accountWide = scope === 'phone';
    const includePc = accountWide || scope === 'account' || scope === 'others' || scope === 'trial';
    const prefix = { phone: '계정에서 ', account: '선택한 계정 · ', others: '소유 PC의 다른 계정 · ' }[scope] ?? '';
    const warning = el('div', 'hint warning',
        el('strong', '', prefix + '먼저 확인할 명령 · ' + commands.length + '건'));
    if (accountWide) warning.append(el('p', '', '다른 휴대폰에서 보낸 명령도 포함될 수 있습니다. 요청 이력에서 단말을 확인하세요.'));
    for (const cmd of commands) {
        warning.append(el('div', 'entry', el('span', '', cmd.action, badge(cmd.state)),
            el('div', '', ...(includePc ? [el('code', '', 'PC · ' + cmd.device_id)] : []),
                el('code', '', cmd.command_id), el('small', '', cmd.code ?? ''))));
    }
    if (scope === 'member' || scope === 'pending') {
        warning.append(el('p', '', scope === 'pending' ? '대기 신청으로는 명령을 보낼 수 없습니다. 이전 권한으로 요청한 명령의 결과를 확인하세요.' :
            '시작 허가 전에 권한을 회수하면 해당 권한으로 요청한 명령은 시작할 수 없습니다. 허가 후에는 실행이 취소되지 않습니다.'));
        return warning;
    }
    if (commands.some(c => c.state === 'accepted')) {
        warning.append(el('p', '', accountWide ? '이 휴대폰이 요청한 명령은 시작 허가 전에 자격을 해제하면 차단됩니다.' :
            '시작 허가 전에 등록을 해제하면 접수한 명령은 실패하거나 만료됩니다.'));
    }
    if (commands.some(c => c.state !== 'accepted')) {
        warning.append(el('p', '', '허가 후에는 등록을 해제해도 실행이 취소되지 않습니다. 다시 요청하기 전에 같은 명령 ID로 PC의 결과를 확인하세요.'));
    }
    return warning;
}

function pcEntry(item) {
    return el('div', 'entry', roles[item.role ?? 'pending'],
        el('div', '', item.name, el('code', '', item.device_id)));
}

function impactEntry(label, value) {
    return el('div', 'entry', el('span', '', label), el('div', '', value));
}

function registrationImpact(pc) {
    const group = el('section', 'owned-pc', el('strong', '', pc.name), el('code', '', pc.device_id),
        el('p', '', (pc.qr_active ? '공유 QR 무효화' : '유효한 QR 없음') + ' · ' +
            (pc.agent_session ? 'Agent 세션 종료' : '세션 없음')));
    if (pc.owner) group.append(impactEntry('Owner', pc.owner));
    for (const m of pc.members) {
        group.append(impactEntry(memberAction(m.role), el('span', '', m.account, el('code', '', m.application_id))));
    }
    if (!pc.members.length) group.append(el('p', '', '공유 권한과 대기 신청 없음'));
    return group;
}

function trialImpact(data) {
    const { trial, accounts, pcs, history } = data;
    const phones = accounts.reduce((sum, account) => sum + account.phones.length, 0);
    const items = [
        el('div', 'hint warning', el('strong', '', trial + ' · 계정 ' + accounts.length + '개 · 휴대폰 ' +
            phones + '대 · PC ' + pcs.length + '대'),
            el('p', '', 'QR 무효화 ' + data.qr_count + '건 · PC 승인 대기 취소 ' + data.claim_count + '건'),
            el('p', '', 'PC 해제 확인 취소 ' + data.unlink_count + '건 · Agent 연결 종료 ' + data.session_count + '건')),
    ];
    if (history.review_commands.length) items.push(commandWarning(history.review_commands, 'trial'));
    if (accounts.length) items.push(el('h3', '', '계정별로 해제되는 휴대폰'));
    for (const account of accounts) {
        const label = account.otp_verified ? account.account : account.account + ' · 모의 OTP 확인 필요';
        items.push(impactEntry(label, account.phones.join(' · ') || '등록 휴대폰 없음'));
    }
    if (pcs.length) items.push(el('h3', '', '등록이 해제되는 PC와 공유 관계'), ...pcs.map(registrationImpact));
    items.push(el('div', 'hint keep',
        el('strong', '', '보존되는 기록 · 명령 ' + history.commands + '건 · 요청 키 ' + history.request_keys + '건'),
        el('p', '', '관리자 작업 이력, PC 설치 자격, 계정 등록 이력과 OTP 제한은 유지됩니다. 시험 서버는 계속 실행됩니다.')));
    return items;
}

function accountImpact(data) {
    const { account, phones, owned, shared, pending, account_history: mine, other_history: others, preserved } = data;
    const counts = history => '명령 ' + history.commands + '건 · 요청 키 ' + history.request_keys + '건';
    const items = [
        el('div', 'hint', el('strong', '', account + ' · 해제할 휴대폰 자격 ' + phones.length + '대'),
            el('p', '', phones.join(' · ') || '등록 휴대폰 없음')),
    ];
    if (mine.review_commands.length) items.push(commandWarning(mine.review_commands, 'account'));
    if (others.review_commands.length) items.push(commandWarning(others.review_commands, 'others'));
    items.push(el('h3', '', '등록이 해제되는 소유 PC · ' + owned.length + '대'));
    items.push(...owned.map(registrationImpact));
    for (const [label, pcs] of [['다른 PC에서 회수되는 공유 권한', shared], ['다른 PC에서 취소되는 대기 신청', pending]]) {
        items.push(el('h3', '', label + ' · ' + pcs.length + '건'));
        for (const pc of pcs) {
            items.push(info({ PC: el('span', '', pc.name, el('code', '', pc.device_id)),
                Owner: pc.owner, '신청 ID': el('code', '', pc.application_id) }));
        }
    }
    items.push(el('h3', '', '보존되는 기록 · ' + counts(preserved)),
        impactEntry('선택한 계정의 전체 요청', counts(mine)),
        impactEntry('소유 PC의 다른 계정 요청', counts(others)),
        el('p', '', '선택한 계정의 이전 등록 기록까지 포함합니다. 소유 PC에 보낸 본인 요청은 한 번만 셉니다.'),
        el('div', 'hint keep', el('strong', '', '회사 계정과 제품 사용권은 유지됩니다.'),
            el('p', '', 'PC 설치 자격, 다른 계정의 휴대폰과 다른 소유자의 PC 등록도 유지됩니다.')));
    return items;
}

function memberImpact(data, initialRole) {
    const { role, account, devices, pending, phones, remaining_members: others, preserved } = data;
    const approved = role === 'member';
    const items = [
        info({ 'PC': data.name, '등록 ID': el('code', '', data.device_id),
            '신청 ID': el('code', '', data.application_id), '계정': account + ' · ' + roles[role] }),
        el('div', 'hint', el('strong', '', approved ? '이 PC의 공유 권한만 회수됩니다' : '이 PC의 대기 신청만 취소됩니다'),
            el('p', '', approved ? '이 계정의 모든 휴대폰에서 이 PC 제어와 이전 명령 조회가 차단됩니다.' :
                '이 계정은 아직 이 PC를 제어할 수 없습니다.')),
        el('h3', '', '이 PC에 남는 등록 관계'),
        impactEntry('Owner', data.owner),
        ...others.map(m => impactEntry(roles[m.role], m.account)),
        el('h3', '', '이 계정에 남는 다른 PC 권한 · ' + devices.length + '대'),
        ...devices.map(pcEntry),
    ];
    if (initialRole !== role) items.unshift(el('p', 'hint warning', '신청 상태가 변경됐습니다. 현재 상태를 기준으로 표시합니다.'));
    if (pending.length) items.push(el('h3', '', '다른 PC의 대기 신청 · ' + pending.length + '건'), ...pending.map(pcEntry));
    items.push(el('div', 'hint keep', el('strong', '', '유지되는 계정과 등록 휴대폰 · ' + phones.length + '대'),
        el('p', '', account + ' · ' + (phones.join(' · ') || '등록 휴대폰 없음'))),
        el('h3', '', '이 계정이 이 PC에 보낸 명령'),
        el('p', '', '명령 ' + preserved.commands + '건 · 중복 방지용 요청 키 ' + preserved.request_keys + '건 보존'));
    if (preserved.commands) items.push(el('p', '', '이전에 승인된 권한으로 보낸 명령도 포함될 수 있습니다.'));
    if (data.review_commands.length) items.push(commandWarning(data.review_commands, role));
    return items;
}

function phoneImpact(data) {
    const { phone, account, devices, pending, remaining_phones: others, account_history: history } = data;
    const last = others.length === 0;
    const items = [
        el('div', 'entry', el('strong', '', phone), '계정 ' + account),
        el('div', last ? 'hint warning' : 'hint',
            el('strong', '', last ? '이 계정의 마지막 등록 휴대폰입니다' : '등록이 유지되는 휴대폰 · ' + others.length + '대'),
            el('p', '', last ? '해제하면 이 계정으로 PC를 제어할 휴대폰이 남지 않습니다.' : others.join(' · ')),
            el('p', '', 'QR만으로는 재등록할 수 없습니다. 인증된 이메일로 OTP를 받아야 합니다.'),
            el('p', '', data.otp_configured ?
                '모의 OTP가 설정돼 있습니다. 앱에서 인증 이메일과 OTP 사용 가능 여부를 확인하세요.' :
                '이 시험 서버는 OTP가 꺼져 있어 현재 재등록이 불가능합니다.')),
        el('h3', '', '이 휴대폰에서 제어할 수 없게 되는 PC · ' + devices.length + '대'),
        ...devices.map(pcEntry),
    ];
    if (!devices.length) items.push(el('p', '', '현재 제어 권한이 있는 PC가 없습니다.'));
    if (pending.length) items.push(el('h3', '', '유지되는 신청 · ' + pending.length + '건'),
        el('p', '', '승인 전에는 제어할 수 없습니다.'), ...pending.map(pcEntry));
    if (history.review_commands.length) items.push(commandWarning(history.review_commands, 'phone'));
    items.push(el('div', 'hint keep', el('strong', '', '계정에 남는 권한과 기록'),
        el('p', '', 'PC 소유권과 Member 권한은 유지됩니다. 로그인하면 PC 목록을 볼 수 있습니다.'),
        el('p', '', '계정 전체의 명령 ' + history.commands + '건 · 중복 방지용 요청 키 ' + history.request_keys + '건')));
    return items;
}

function resetImpact(pc) {
    const groups = ['member', 'pending'].map(role => {
        const aliases = pc.members.filter(m => m.role === role).map(m => m.account);
        return impactEntry(roles[role] + ' · ' + aliases.length, aliases.join(' · ') || '없음');
    });
    const items = [
        el('div', 'hint', el('strong', '', pc.name), el('code', '', pc.device_id)),
    ];
    if (pc.review_commands.length) {
        items.push(commandWarning(pc.review_commands));
    } else {
        items.push(el('h3', '', '먼저 확인할 명령 · 0건'),
            el('p', '', '진행 중이거나 시작 허가 후 결과가 미확인인 명령이 없습니다.'));
    }
    items.push(el('h3', '', '해제되는 연결과 신청'),
        impactEntry('Owner', pc.owner), ...groups,
        impactEntry('공유 QR', pc.qr_active ? '유효한 QR 무효화' : '유효한 QR 없음'),
        impactEntry('Agent 세션', pc.agent_session ? '현재 세션 종료' : '세션 없음'),
        el('div', 'hint keep', el('strong', '', '보존되는 기록과 자격'),
            el('p', '', '이 등록의 명령 ' + pc.preserved.commands + '건 · 중복 방지용 요청 키 ' +
                pc.preserved.request_keys + '건'),
            el('p', '', 'PC 설치 자격, 계정과 휴대폰 등록, 다른 PC의 등록은 유지됩니다.')),
        el('p', '', '재등록하면 새 등록 ID를 받습니다. 이전 명령은 앱에서 조회할 수 없습니다.'));
    return items;
}

function requestDetail(row, events) {
    const related = row.command_id ? requests.filter(r => r.command_id === row.command_id) : [];
    const last = events.at(-1);
    const observed = events.findLast(e => e.observed_at_ms);
    const next = advice[row.code] ?? ({
        succeeded: '서버에 성공 결과가 저장됐습니다. 같은 명령 ID로 휴대폰 표시를 대조하세요.',
        unknown: '실행 여부가 미확인입니다. 같은 명령 ID로 PC 관찰 결과를 확인하세요.',
        rejected: '전달 전에 거절됐습니다. 오류 코드와 요청 조건을 확인하세요.',
        failed: '결과 코드와 해당 PC의 상태를 확인하세요.',
    }[row.state] || '다음 이벤트를 기다리고 Agent 연결을 확인하세요.');
    const result = [
        el('div', 'pair', el('h2', '', row.action ?? '동작 미확인'), badge(row.state)),
        el('p', '', kinds[row.kind], ' · ', time(row.at_ms, true), ' KST'),
        el('div', 'hint', el('strong', '', row.code || '결과 미확인'), el('p', '', next),
            el('small', '', virtualEnabled ? '가상 PC의 모의 결과입니다. 실제 창은 열리지 않습니다.' :
                '휴대폰 수신·표시 및 런처 웹 전환은 미확인')),
        info({ '요청 ID': row.attempt_id, '명령 ID': row.command_id ?? (row.kind === 'rejected' ? '생성 전 거절' : '미확인'),
            'HTTP / 앱': (row.http ?? '—') + ' / ' + (row.version ? 'v' + row.version : '—'),
            PC: pcLink(row.device_id), '계정': accountLink(row.account),
            '휴대폰': row.phone && el('span', '', row.phone, ' · ', historyButton(row.phone)),
            'PC 관찰': observed && time(observed.observed_at_ms, true) }),
    ];
    if (related.length > 1) {
        result.push(el('h3', '', '같은 명령의 요청 · ' + related.length));
        for (const item of related) {
            const label = kinds[item.kind] + ' · ' + short(item.attempt_id);
            result.push(el('div', 'entry', row === item ? label : button(label, () => {
                const match = $('tr[data-id="' + item.attempt_id + '"]');
                if (!match) return openView('requests', item.attempt_id, row.command_id);
                match.click();
                match.scrollIntoView({ block: 'nearest' });
            }),
                time(item.at_ms)));
        }
    }
    const timeline = el('ol', 'timeline');
    for (const [i, event] of events.entries()) {
        const step = el('div', '', stages[event.stage] || event.stage);
        const note = [event.http && 'HTTP ' + event.http, event.code, event.session,
            event.stage.startsWith('snapshot_') && event.account,
            related.length > 1 && event.attempt_id && short(event.attempt_id)].filter(Boolean).join(' · ');
        if (note) step.append(el('code', '', note));
        const delta = i && event.at_ms - events[i - 1].at_ms;
        timeline.append(el('li', '', time(event.at_ms), step,
            el('small', '', i && delta >= 0 ? '+' + delta + ' ms' : '—')));
    }
    if (last) {
        result.push(el('h3', '', '마지막 확인 · ' + (stages[last.stage] ?? last.stage)),
            el('p', '', '서버 시각 KST · 시각에 마우스를 올리면 UTC 표시'), timeline);
    } else {
        result.push(el('p', '', '단계별 기록이 없습니다. 저장된 명령 요약만 표시합니다.'));
    }
    result.push(sharing(row, events));
    return result;
}

// Both export paths use the same allowlist. Do not serialize the selected row or DOM.
function sharing(row, events) {
    const local = seoul ? null : JSON.stringify({
        environment: virtualEnabled ? 'virtual-pc' : 'local-trial', at: new Date(row.at_ms).toISOString(),
        command: row.command_id ? 'C-' + short(row.command_id) : null, action: row.action,
        state: row.state, code: row.code, mobile_display: 'unconfirmed', launcher_web: 'unconfirmed',
        stages: events.map(({ at_ms, stage, http, state, code }) =>
            ({ at: new Date(at_ms).toISOString(), stage, http, state, code })),
    }, null, 2);
    const message = el('small');
    async function exportSummary(copy) {
        try {
            const summary = local ?? JSON.stringify(await request('/attempts/' + row.attempt_id + '/summary'), null, 2);
            if (!token || selected !== keyOf(row)) return;
            if (copy) {
                await navigator.clipboard.writeText(summary);
                message.textContent = '복사했습니다.';
                return;
            }
            const a = el('a');
            a.href = URL.createObjectURL(new Blob([summary], { type: 'application/json' }));
            a.download = 'link-diagnosis.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        } catch (error) {
            if (error.message === '401') return logout(denied);
            message.textContent = '내보내지 못했습니다. 권한과 서버 상태를 확인하세요.';
        }
    }
    return el('div', 'actions', button('진단 요약 복사', () => exportSummary(true), ''),
        button('JSON 다운로드', () => exportSummary(false), ''), message);
}

for (const [value, text] of Object.entries(states)) $('#state').add(new Option(text, value));
for (const tab of document.querySelectorAll('nav button')) tab.onclick = () => openView(tab.dataset.view);
$('#bucket').onchange = $('#check-system').onclick = checkSystem;
$('#check-virtual').onclick = refresh;
$('#release-refresh').onclick = refresh;
$('#release-cancel').onclick = () => $('#release-dialog').close();
$('#filters').onsubmit = event => event.preventDefault();
$('#filters').oninput = () => {
    $('.scroll').scrollTop = 0;
    if (!seoul || view !== 'requests') return render();
    generation++;
    clearTimeout(timer);
    resetPages();
    searchTimer = setTimeout(refresh, 220);
};
$('#older').onclick = () => {
    if (!more || !requests.length) return;
    pages.push(requests.at(-1).seq);
    $('.scroll').scrollTop = 0;
    refresh();
};
$('#newer').onclick = () => {
    pages.pop();
    $('.scroll').scrollTop = 0;
    refresh();
};
$('#filters button[type=reset]').onclick = event => {
    event.preventDefault();
    openView(view);
};
$('#logout').onclick = () => logout();
$('#pause').onclick = () => {
    paused = !paused;
    generation++;
    clearTimeout(timer);
    $('#pause').textContent = paused ? '갱신 재개' : '갱신 정지';
    if (paused) {
        if (view === 'virtual') refresh();
        status('갱신 정지', 'warn');
    }
    else refresh();
};
function switchLogin(setup) {
    for (const input of [$('#invite'), $('#confirm-password')]) {
        input.disabled = input.parentElement.hidden = !setup;
        input.required = setup;
        input.value = '';
    }
    $('#key').value = $('#error').textContent = '';
    $('#key').autocomplete = setup ? 'new-password' : 'current-password';
    $('#password-label').textContent = setup ? '새 비밀번호 (12~128자)' : '비밀번호';
    $('#login h1').textContent = setup ? '비밀번호 설정' : '관리자 로그인';
    $('#login-help').textContent = setup
        ? '초대는 발급 후 15분간 유효합니다. 배포 PC에서 첫 계정을 설정하는 경우 Windows의 관리자 비밀번호 설정 창을 사용하세요.'
        : '서버 관리자가 승인한 개인 아이디로 서울 개발 서버의 진단 기록을 조회합니다.';
    $('#login .primary').textContent = setup ? '설정하고 로그인' : '로그인';
    $('#change-login').textContent = setup ? '로그인으로 돌아가기' : '초대 코드로 비밀번호 설정';
}
if (passwordLogin && !webLogin) $('#change-login').onclick = () => switchLogin($('#invite').disabled);
if (!webLogin) $('#login').onsubmit = async event => {
    event.preventDefault();
    if (passwordLogin) {
        const body = { name: $('#reader-name').value.trim(), password: $('#key').value };
        if (!$('#invite').disabled) {
            body.invitation = $('#invite').value.trim();
            if (!/^[a-f0-9]{64}$/i.test(body.invitation)) {
                $('#error').textContent = '일회용 초대 코드는 64자입니다. 파일 이름 대신 코드 복사 도구로 복사한 값을 붙여 넣으세요.';
                return;
            }
            if (body.password !== $('#confirm-password').value) {
                $('#error').textContent = '비밀번호가 일치하지 않습니다.';
                return;
            }
            if (!body.password.trim() || [...body.password].length < 12 || [...body.password].length > 128) {
                $('#error').textContent = '비밀번호는 12~128자로 입력하세요.';
                return;
            }
        }
        const buttons = $('#login').querySelectorAll('button');
        buttons.forEach(button => button.disabled = true);
        $('#error').textContent = '';
        status('인증 중…');
        try {
            const response = await fetch(adminPath('/login'), {
                method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
                redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
            });
            if (!response.ok) throw new Error(String(response.status));
            const result = await response.json();
            token = result.session;
            sessionExpiry = setTimeout(() => logout('로그인 시간이 만료됐습니다.'), result.expires_in * 1000);
            switchLogin(false);
        } catch (error) {
            $('#error').textContent = error.message === '401'
                ? '아이디와 인증 정보를 확인하세요. 비밀번호를 5회 틀리면 5분 후 다시 시도할 수 있습니다.'
                : error.message === '429' ? '다른 로그인 처리 중입니다. 잠시 후 다시 시도하세요.'
                : '로그인 응답을 확인하지 못했습니다. 설정 중이었다면 새 비밀번호로 먼저 로그인하세요.';
            status('로그인 대기');
            return;
        } finally {
            buttons.forEach(button => button.disabled = false);
            $('#key').value = $('#confirm-password').value = $('#invite').value = '';
        }
    } else token = $('#key').value.trim();
    $('#key').value = '';
    $('#error').textContent = '';
    status('기록을 읽고 있습니다…');
    refresh();
};
if (seoul) {
    for (const node of document.querySelectorAll('[data-view=resets], [data-view=virtual], #trial-preview, #virtual, #preview')) node.remove();
    if (typeof showDeployments !== 'function') {
        for (const node of document.querySelectorAll('[data-view=deployments], #deployments, #release-dialog')) node.remove();
    }
    $('#range option[value="0"]').remove();
    $('#range option[value="30"]').defaultSelected = true;
    $('#range').add(new Option('최근 7일', '10080'));
    $('#until-label').hidden = false;
    $('#search').maxLength = 100;
    $('#filters button[type=reset]').textContent = '조건 지우기';
} else $('[data-view=resets]').hidden = false;
$('#reader-name, #key').focus();
