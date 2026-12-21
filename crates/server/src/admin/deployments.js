'use strict';

const releaseStates = {
    ready: '대기', downloading: '다운로드 중', applying: '교체 중', verified: '정상 확인',
    reverted: '자동 복구', failed: '검증 실패', stopped: '배포 중지', launcher: '런처 사용 중',
    game: '게임 사용 중', session: '세션 확인 필요', busy: '등록 또는 명령 처리 중',
    waiting: '재접속 대기', manual: '수동 복구 필요', blocked: '실패 버전 차단',
    storage: '디스크 공간 부족',
};
const releaseActions = { deploy: '배포', stop: '중지', rollback: '복귀', publish: '게시', withdraw: '게시 중지' };
const releaseRoles = { web: '배포 관리', dev: 'DEV 게시', qa: 'QA 지정', recovery: '중지·복귀' };

function releaseAction(action, required) {
    if (action === 'deploy') return required ? '필수 배포' : '일반 배포';
    return releaseActions[action];
}

function clearDeployments() {
    $('#release-upload').hidden = true;
    $('#release-upload').reset();
    $('#release-dialog').close();
    $('#release-dialog form').onsubmit = null;
    $('#release-list').replaceChildren();
    $('#release-message').textContent = '';
}

function prepareDeployment(policy, targets, action, builds) {
    const dialog = $('#release-dialog');
    const select = $('#release-id');
    const kind = $('#release-kind');
    const form = dialog.querySelector('form');
    const reason = $('#release-reason');
    const apply = $('#release-apply');
    const publication = policy.channel.startsWith('download-');
    const stop = action === 'stop' || action === 'withdraw';
    const label = required => channelName(policy.channel) + ' ' + releaseAction(action, required);
    kind.value = 'normal';
    kind.parentElement.hidden = kind.disabled = action !== 'deploy';
    const audience = targets.length + '대 · 오프라인 ' + targets.filter(d => !d.online).length + '대 포함. ';
    function preview() {
        const required = kind.value === 'required';
        $('#release-caption').textContent = label(required);
        apply.textContent = label(required) + ' 확정';
        $('#release-scope').textContent = publication ?
            (stop ? '고정 주소에서 설치 파일 제공을 중지합니다.' : '고정 주소의 설치 파일을 변경합니다. 기존 PC에는 자동 적용되지 않습니다.') :
            audience + (stop ? '새 교체를 중지합니다. 이미 적용한 PC는 유지합니다.' :
                required ? '필수 배포도 런처나 게임을 사용하는 동안에는 교체를 보류합니다.' :
                    '대상 PC가 정책을 확인한 뒤 안전한 시점에 적용합니다.');
    }
    kind.onchange = preview;
    preview();
    $('#release-pcs').textContent = targets.map(d => d.name + ' (' + short(d.device_id) + ')').join(' · ');
    select.replaceChildren(...builds.map(b => new Option(b.id + ' · ' + b.sha256.slice(0, 12), b.id)));
    select.parentElement.hidden = select.disabled = stop;
    $('#release-feedback').textContent = '';
    reason.value = '';
    reason.disabled = apply.disabled = false;
    let change;
    form.onsubmit = async event => {
        event.preventDefault();
        if (!reason.value.trim() || apply.disabled) return;
        change ??= {
            request_id: crypto.randomUUID(), revision: policy.revision, channel: policy.channel,
            devices: targets.map(d => d.device_id), release: stop ? null : select.value,
            reason: reason.value.trim(), action,
            ...(action === 'deploy' ? { required: kind.value === 'required' } : {}),
        };
        select.disabled = kind.disabled = reason.disabled = apply.disabled = true;
        const handler = form.onsubmit;
        try {
            const result = await request('/deployments', change);
            if (handler !== form.onsubmit || !dialog.open) return;
            dialog.close();
            $('#release-message').textContent = label(result.required) + ' 요청을 기록했습니다. 변경 #' + result.revision + ' · PC별 적용 결과를 확인하세요.';
            refresh();
        } catch (error) {
            if (handler !== form.onsubmit || !dialog.open) return;
            const uncertain = !['400', '401', '403', '404', '409', '422'].includes(error.message);
            $('#release-feedback').textContent = uncertain ? '응답을 확인하지 못했습니다. 동일한 요청으로 다시 확인하세요.' :
                '대상, 버전 또는 권한이 변경됐습니다. 닫고 새로 조회하세요.';
            apply.disabled = !uncertain;
            apply.textContent = '같은 요청으로 확인';
        }
    };
    dialog.showModal();
}

function showDeployments(data) {
    const { channels, devices, builds, history, operator } = data;
    const cards = el('div', 'release-cards');
    const recent = d => d.at_ms && data.now_ms - d.at_ms <= 30 * 60000;
    const confirmed = d => d.online && recent(d) && d.state === 'verified' &&
        d.revision === d.target_revision && d.target && d.running === d.target && signed.some(b => b.id === d.target);
    const signed = builds.filter(b => b.expires > data.now_ms);
    for (const p of channels) {
        const eligible = b => !data.packages || p.channel === 'DEV' ||
            data.packages.some(pkg => pkg.build.id === b.id && (pkg.audience === 'user' || (pkg.audience === 'qa' && data.internal_qa)));
        const targets = devices.filter(d => d.channel === p.channel);
        const included = targets.filter(d => d.target && d.target_revision === p.revision);
        const good = included.filter(confirmed).length;
        const current = included.filter(d => d.online && recent(d) && d.revision === p.revision);
        const failed = current.filter(d => ['failed', 'manual', 'blocked', 'reverted'].includes(d.state)).length;
        const held = current.filter(d => ['session', 'launcher', 'game', 'storage', 'busy'].includes(d.state)).length;
        const pending = included.length - good - failed - held;
        const progress = el('progress');
        progress.max = Math.max(included.length, 1);
        progress.value = good;
        const actions = el('div', 'actions');
        const action = (kind, options = []) => {
            const control = button(releaseActions[kind], () => prepareDeployment(p, targets, kind, options),
                kind === 'deploy' ? 'primary' : '');
            control.disabled = !targets.length || (kind === 'stop' ? !p.release : !options.length);
            actions.append(control);
        };
        if (operator?.role === 'web' || operator?.role === p.channel.toLowerCase()) {
            action('deploy', signed.filter(b => p.channel === 'DEV' || (channels[0].confirmed.includes(b.id) && eligible(b))));
        }
        if (operator?.role === 'web' || operator?.role === 'recovery') {
            action('stop');
            action('rollback', signed.filter(b => p.confirmed.includes(b.id) && b.id !== p.release && eligible(b)));
        }
        cards.append(el('article', 'release-card',
            el('div', 'pair', el('h2', '', p.channel), el('span', 'release-label',
                p.release ? p.release + ' · ' + releaseAction(p.action, p.required) : p.revision ? '중지됨' : '배포 전'), actions),
            el('p', '', p.release ? '정상 확인 ' + good + ' / ' + included.length + '대 · 대기 ' + pending + ' · 보류 ' + held + ' · 실패 ' + failed : '연결 대상 ' + targets.length + '대'),
            progress, el('small', '', '오프라인 ' + targets.filter(d => !d.online).length +
                '대 · ' + (p.channel === 'DEV' ? '서명 검증을 마친 버전만 게시할 수 있습니다.' : 'DEV에서 정상 확인한 버전만 지정할 수 있습니다.'))));
    }
    const table = (heading, rows) => {
        const list = el('div', 'release-table');
        for (const values of [heading, ...rows]) list.append(el('div', 'release-row',
            ...values.map(value => el('div', '', value ?? '—'))));
        return rows.length ? list : el('p', 'hint', '아직 기록이 없습니다.');
    };
    const pcs = devices.map(d => [
        el('div', '', button(d.name, () => openView('devices', d.device_id)), el('small', '', short(d.device_id))),
        d.channel, d.target ? el('div', '', d.target, el('small', '', releaseAction(d.target_action, d.required))) : null,
        d.running, d.online ? '온라인' : '오프라인',
        !d.state ? '미보고' : d.target && !signed.some(b => b.id === d.target) ? '목표 만료' :
            !recent(d) ? '이전 보고 · ' + releaseStates[d.state] : d.revision !== d.target_revision ?
            '수신 대기' : d.state === 'verified' && !confirmed(d) ? '재확인 필요' : releaseStates[d.state],
        d.at_ms ? time(d.at_ms, true) : '—',
    ]);
    const audit = history.map(({ revision, actor, at_ms, change: c }) =>
        ['#' + revision, channelName(c.channel), releaseAction(c.action, c.required), c.release, c.devices.length ? c.devices.length + '대' : '고정 링크', actor, c.reason, time(at_ms, true)]);
    const catalog = el('details', 'release-card', el('summary', '', '서명된 버전 ' + builds.length + '개'));
    for (const b of builds) {
        const pkg = data.packages?.find(x => x.build.id === b.id);
        const imported = data.imports?.find(x => x.release === b.id);
        const row = el('p', '', b.id + ' · ' + (b.size / 1048576).toFixed(1) + ' MB · ' +
            (b.expires <= data.now_ms ? '만료 ' : '만료 예정 '), time(b.expires, true), el('small', '', b.sha256));
        if (pkg) {
            row.append(el('small', '', channelName('download-' + pkg.audience) + ' · ' + imported.actor + ' 등록 · ',
                time(imported.at_ms, true)), el('span', '', pkg.notes));
            if (b.expires > data.now_ms) row.append(' ', button('이 버전 다운로드', () => downloadVersion(b)));
        }
        catalog.append(row);
    }
    const old = $('#release-list details');
    catalog.open = old?.open || false;
    const root = $('#release-list');
    const positions = [...root.querySelectorAll('.release-table')].map(x => x.scrollLeft);
    $('#release-upload').hidden = operator?.role !== 'web';
    root.replaceChildren(...(data.packages ? [downloadCards(data), catalog] : []), cards, el('article', 'release-card', el('h2', '', 'PC별 적용 현황'),
        table(['PC', '채널', '목표', '실행 버전', '연결', '적용 상태', '마지막 보고 · KST'], pcs)),
        el('article', 'release-card', el('h2', '', '변경 이력'),
            table(['순번', '채널', '작업', '버전', '대상', '담당자', '사유', '시각 · KST'], audit)), ...(data.packages ? [] : [catalog]));
    root.querySelectorAll('.release-table').forEach((x, i) => { x.scrollLeft = positions[i] || 0; });
    if (!seoul) $('#access').textContent = operator ? operator.name + ' · ' + releaseRoles[operator.role] : '읽기 전용';
    if (!seoul) $('#access').classList.toggle('write', !!operator);
    status(paused ? '갱신 정지' : '수집 중 · ' + clock(data.now_ms).slice(0, 8) + ' KST', paused ? 'warn' : 'ok');
    notice('');
}

function channelName(channel) {
    return { 'download-dev': '개발용', 'download-qa': '내부 QA용', 'download-user': '일반 사용자용' }[channel] || channel;
}

function downloadCards(data) {
    const cards = el('div', 'release-cards');
    for (const policy of data.downloads) {
        const dev = policy.channel === 'download-dev';
        const url = new URL('/shared/download/' + (dev ? 'dev/' : ''), location.origin);
        const options = data.packages.filter(p => p.build.expires > data.now_ms &&
            p.audience === (dev ? 'dev' : 'user') && (dev || data.channels[0].confirmed.includes(p.build.id))).map(p => p.build);
        const active = data.packages.find(p => p.build.id === policy.release && p.build.expires > data.now_ms);
        const actions = el('div', 'actions');
        const page = el('a', 'link', '설치 안내');
        page.href = url.href;
        page.target = '_blank';
        page.rel = 'noopener';
        actions.append(page);
        if (active) {
            const link = el('a', 'link', '다운로드');
            link.href = new URL('latest.exe', url).href;
            link.download = '';
            actions.append(link, button('링크 복사', async () => {
                try {
                    await navigator.clipboard.writeText(link.href);
                    $('#release-message').textContent = channelName(policy.channel) + ' 고정 다운로드 링크를 복사했습니다.';
                } catch { $('#release-message').textContent = link.href; }
            }));
        }
        if (data.operator?.role === 'web') {
            const publish = button('게시', () => prepareDeployment(policy, [], 'publish', options), 'primary');
            publish.disabled = !options.length;
            actions.append(publish);
            if (policy.release) actions.append(button('게시 중지', () => prepareDeployment(policy, [], 'withdraw', []), ''));
        }
        cards.append(el('article', 'release-card',
            el('div', 'pair', el('h2', '', channelName(policy.channel) + ' 설치 파일'),
                el('span', 'release-label', active ? policy.release : policy.release ? '만료' : '미게시')),
            el('p', '', active?.notes || (dev ? '게시하면 링크를 아는 누구나 개발용 파일을 받을 수 있습니다.' : 'DEV 정상 확인을 마친 일반 사용자용 파일만 게시합니다.')),
            actions));
    }
    return cards;
}

async function downloadVersion(build) {
    const session = token;
    try {
        const response = await fetch(adminPath('/deployments/packages/' + build.id), {
            headers: { Authorization: 'LinkAdmin ' + session }, cache: 'no-store', redirect: 'error',
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (session !== token) return;
        const link = el('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'UneekorLinkAgent-' + build.id + '.exe';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch {
        if (session === token) $('#release-message').textContent = '파일을 받지 못했습니다. 만료일과 권한을 확인하세요.';
    }
}

document.querySelector('#release-upload').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const file = form.elements.package.files[0];
    const session = token;
    const submit = form.querySelector('button');
    const message = $('#release-message');
    if (!file || submit.disabled) return;
    submit.disabled = true;
    message.textContent = '실행 파일을 전송하고 서명을 확인하고 있습니다.';
    try {
        const response = await fetch(adminPath('/deployments/packages'), {
            method: 'POST', headers: { Authorization: 'LinkAdmin ' + session, 'Content-Type': 'application/octet-stream' },
            body: file, redirect: 'error', signal: AbortSignal.timeout(300000),
        });
        if (!response.ok) throw new Error(String(response.status));
        const result = await response.json();
        if (token !== session) return;
        message.textContent = result.id + ' 등록 완료 · 서명된 버전에서 확인하세요.';
        form.reset();
        refresh();
    } catch (error) {
        if (token === session) message.textContent = error.message === '409' ? '이미 등록된 버전 또는 파일이거나 등록 한도에 도달했습니다.' :
            '등록하지 못했습니다. 권한, 서명, 파일 무결성과 만료일을 확인하세요.';
    } finally { submit.disabled = false; }
};
