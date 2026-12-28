'use strict';

function checkSystem() {
    $('#report').replaceChildren(el('p', 'hint', '서버 상태를 확인하고 있습니다…'));
    notice('');
    refresh();
}

function systemLink(text, tab, filter = '') {
    const link = button(text, () => openView(tab, undefined, filter), filter ? 'issue' : 'link');
    link.dataset.target = filter || tab;
    return link;
}

function showSystem(data) {
    const { pcs, trend, dropped, at_ms, health_http } = data;
    const gaps = trend?.buckets.reduce((n, b) => n + b.gaps, 0);
    const limited = data.paused || !trend || !pcs || gaps || dropped || health_http !== 204;
    status(paused ? '갱신 정지' : '조회 · ' + clock(at_ms).slice(0, 8) + ' KST', paused || limited ? 'warn' : 'ok');
    $('#since').textContent = trend ? '수집 시작  ' + kst(trend.since_ms).slice(0, 19) + ' KST' : '';
    notice(data.paused ? '진단 수집이 중단됐습니다. 서버 저장 공간과 기록 상태를 확인하세요.' :
        dropped || gaps ? '진단 기록이 일부 누락됐습니다. 이번 기동에서 누락된 기록 ' + dropped + '건' +
        (gaps ? ' · 표시 구간에서 감지한 누락 ' + gaps + '회' : '') : '');

    const server = el('section', 'panel',
        el('div', 'pair', el('h2', '', 'Link 서버'), health_http === 204
            ? el('span', 'badge online', '응답 정상') : el('span', 'badge failed', '응답 확인 필요')),
        info({
            ...(seoul ? { '환경': '서울 DEV · link-shared · /shared' } : { '격리 시험': el('code', '', data.trial) }),
            '조회 시각 · KST': time(at_ms, true),
            '서버 패키지': 'link-server ' + data.version,
            '관리 서버 가동': Math.floor(data.uptime_s / 3600) + '시간 ' + Math.floor(data.uptime_s / 60) % 60 +
                '분 ' + data.uptime_s % 60 + '초',
            '로컬 /healthz': health_http == null ? '응답 없음' : 'HTTP ' + health_http,
            '게임 시작': data.game_start ? 'v7 · v8 지원' : '꺼짐',
            '게임 다운로드': data.game_download ? '켜짐' : '꺼짐',
            '대화 동기화': data.chat_sync ? '켜짐' : '꺼짐',
            '휴대폰 간 리포트 요청': data.report_requests ? '켜짐' : '꺼짐',
            'Power-U': data.report_relay ? '중계 설정됨' : data.report_lookup ? '기존 결과 조회만 가능' : '꺼짐',
            ...(seoul ? { '외부 HTTPS': '도달 여부 미확인' } : { '모의 이메일 OTP': data.mock_otp ? '켜짐' : '꺼짐' }),
        }));
    const expires = data.test_certificate_expires_ms;
    const hours = Math.floor((expires - at_ms) / 3600000);
    const remaining = hours < 0 ? '만료됨' : hours === 0 ? '1시간 미만 남음' : hours + '시간 남음';
    server.append(el('div', 'certificate', el('strong', '', seoul ? '외부 HTTPS 인증서' : '시험용 HTTPS 인증서'),
        el('p', '', expires == null ? '만료 시각 미확인' : [kst(expires).slice(0, 19), 'KST 만료'].join(' ')),
        ...(expires == null ? [] : [el('span', hours < 0 ? 'badge failed' : 'badge', remaining)])),
        el('p', '', seoul ? '응답 상태는 내부 서버에서 확인한 결과입니다.' : '이 시험의 로컬 서버와 시작할 때 만든 인증서만 확인합니다.'));

    const connections = el('section', 'panel',
        el('div', 'pair', el('h2', '', '접속 PC'), systemLink('등록 PC 보기 →', 'devices')));
    if (pcs) {
        const protocols = Object.entries(pcs.protocols).map(([v, n]) => 'v' + v + ' · ' + n + '대');
        connections.append(el('div', 'pc-total', el('strong', '', pcs.online), '대 접속',
            el('span', '', '등록 ' + pcs.registered + '대 중')),
            info({ 'Agent 프로토콜': protocols.join(' / ') || '연결 없음', 'Agent 빌드': '미보고', '앱 빌드': '미보고' }));
    } else connections.append(el('p', 'hint', 'PC 등록과 접속 상태를 확인할 수 없습니다.'));

    const history = el('div', 'panels');
    if (trend) {
        history.append(trendPanel(trend, at_ms), recentPanel(trend.recent));
    } else {
        history.append(el('section', 'panel', el('h2', '', '오류 추이'),
            el('p', 'hint', '진단 기록을 읽을 수 없어 집계를 표시할 수 없습니다.')));
    }
    const report = $('#report');
    const focus = report.contains(document.activeElement) && document.activeElement.dataset.target;
    report.replaceChildren(history, el('div', 'panels', connections, server));
    if (focus) Array.from(report.querySelectorAll('button')).find(b => b.dataset.target === focus)?.focus({ preventScroll: true });
}

function trendPanel(trend, now) {
    const { start_ms, step_ms, since_ms, slots, buckets } = trend;
    const kinds = { rejected: 'HTTP 4xx', server_errors: 'HTTP 5xx', failed: '명령 실패', expired: '만료', unknown: '미확인' };
    const sum = key => buckets.reduce((n, b) => n + b[key], 0);
    const total = b => Object.keys(kinds).reduce((n, key) => n + b[key], 0);
    const max = Math.max(1, ...buckets.map(total));
    const first = Math.max(start_ms, since_ms);
    const panel = el('section', 'panel',
        el('div', 'pair', el('h2', '', '오류 추이'), el('small', '', clock(first).slice(0, 8) + ' – ' + clock(now).slice(0, 8) + ' KST')),
        el('div', 'legend', ...Object.entries(kinds).map(([key, label]) =>
            el('div', 'series ' + key, label, el('strong', '', sum(key))))));
    const chart = el('div', 'chart');
    for (let slot = 0; slot < slots; slot++) {
        const ms = start_ms + slot * step_ms;
        const before = ms + step_ms <= since_ms;
        const b = buckets.find(item => item.slot === slot);
        const count = b ? total(b) : 0;
        const bar = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        bar.setAttribute('viewBox', '0 0 24 100');
        bar.setAttribute('preserveAspectRatio', 'none');
        let y = 100;
        const values = [];
        for (const [key, label] of Object.entries(kinds)) {
            if (!b?.[key]) continue;
            const height = b[key] * 100 / max;
            y -= height;
            const part = document.createElementNS(bar.namespaceURI, 'rect');
            part.setAttribute('class', key);
            part.setAttribute('y', y);
            part.setAttribute('width', 24);
            part.setAttribute('height', height);
            bar.append(part);
            values.push(label + ' ' + b[key] + '건');
        }
        const label = clock(ms).slice(0, step_ms < 60000 ? 8 : 5);
        const column = el('div', 'slot' + (before ? ' before' : ''),
            el('strong', '', before ? '—' : count), bar, el('small', '', label));
        column.title = [label + ' KST', before ? '수집 전' : count ? values.join(' · ') : '오류 기록 없음',
            b?.starts && '수집 시작', b?.gaps && '기록 누락', b?.recovered && '결과 복구 ' + b.recovered + '건'].filter(Boolean).join(' / ');
        column.setAttribute('role', 'img');
        column.setAttribute('aria-label', column.title);
        chart.append(column);
    }
    panel.append(chart,
        el('p', 'totals', 'HTTP 응답 ' + sum('responses') + '건 · 결과 복구 ' + sum('recovered') +
            '건 · 수집 시작 ' + sum('starts') + '회'),
        el('p', '', 'HTTP 오류는 응답마다, 명령은 상태가 바뀔 때마다 셉니다. 복구 전 미확인 기록은 유지됩니다.'),
        el('p', '', '시각은 구간 시작 기준입니다. 마지막 구간은 집계 중이며 — 표시는 수집 전입니다.'));
    return panel;
}

function recentPanel(recent) {
    const panel = el('section', 'panel', el('div', 'pair', el('h2', '', '최근 오류와 미확인'),
        systemLink('요청 기록 보기 →', 'requests')));
    if (!recent.length) panel.append(el('p', 'hint', '표시 구간에 해당하는 기록이 없습니다.'));
    for (const event of recent) {
        const id = event.attempt_id ?? event.command_id;
        const result = event.http ? el('span', event.http >= 500 ? 'badge failed' : 'badge rejected', 'HTTP ' + event.http)
            : badge(event.state);
        const row = systemLink('', 'requests', id);
        row.append(time(event.at_ms), result, el('code', '', event.code ?? '미확인'), el('small', '', short(id) + ' →'));
        panel.append(row);
    }
    return panel;
}
