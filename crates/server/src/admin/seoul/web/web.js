'use strict';

(() => {
    let invitation, challenge, enroll, current, revision = 0;
    let canResetDatabase = false, isSuper = false;
    const login = $('#login'), name = $('#reader-name'), password = $('#key');
    const minimum = Number(login.dataset.passwordMin);
    const confirm = $('#confirm-password'), otp = $('#otp'), factor = $('#factor');
    const dialog = el('dialog', 'web-panel');
    const menu = el('div', 'web-menu');
    const roles = {viewer: '조회 관리자', admin: '일반 관리자', super: '최고 관리자'};
    const states = {pending: '초대 대기', setup: '인증 앱 등록 대기', active: '활성', expired: '만료', disabled: '정지', locked: '잠금'};
    const reasons = {access_review: '권한 재검토', staff_change: '담당자 변경', lost_access: '인증 정보 분실', network_change: '접속망 변경'};
    const messages = {
        400: '입력한 항목을 확인하세요.',
        401: '인증 정보를 확인하세요. 이미 쓴 코드는 다음 코드로 바꿔 주세요. 초대가 만료됐다면 재발급을 요청하세요.',
        403: '접속망 또는 권한을 확인하세요. 본인 권한과 현재 접속망은 해제할 수 없습니다.',
        409: '이미 있는 아이디이거나 상태가 변경됐습니다. 목록을 다시 확인하세요.',
        429: '시도가 제한됐습니다. 5회 실패 시 5분 후 처음부터 다시 로그인하세요.',
        503: '관리 저장소를 사용할 수 없습니다.',
    };
    function errorText(error) {
        return messages[error.message] || '응답을 확인하지 못했습니다. 다시 변경하기 전에 현재 상태를 확인하세요.';
    }
    document.body.append(dialog);
    $('.sync').prepend(menu);
    dialog.onclose = () => { revision++; dialog.replaceChildren(); };
    async function api(path, body, method = body ? 'POST' : 'GET') {
        const response = await fetch(adminPath(path), {
            method, body: JSON.stringify(body), redirect: 'error', cache: 'no-store',
            headers: { 'X-Link-Browser': '1', ...(token && {Authorization: 'LinkAdmin ' + token}), ...(body && {'Content-Type':'application/json'}) },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error(String(response.status));
        if (response.status === 204) return null;
        return response.json();
    }
    function field(input, visible) {
        input.disabled = input.parentElement.hidden = !visible;
        input.value = '';
    }
    function reset() {
        revision++;
        dialog.close();
        menu.replaceChildren();
        canResetDatabase = isSuper = false;
        delete window.manageRegistration;
        invitation = challenge = current = undefined;
        name.readOnly = false;
        $('#access').textContent = '읽기 전용';
        field(name, true);
        field(password, true);
        field(otp, false);
        field(confirm, false);
        password.autocomplete = 'current-password';
        factor.hidden = $('#restart').hidden = true;
        $('canvas').width = 0;
        $('#factor code').textContent = $('#error').textContent = '';
        $('#factor details').open = false;
        $('#login h1').textContent = '관리자 로그인';
        $('#login-help').textContent = '개인 아이디와 비밀번호를 입력하세요.';
        $('#login .primary').textContent = '다음';
    }
    window.resetWebLogin = reset;
    $('#restart').onclick = () => { reset(); name.focus(); };
    if (location.hash) {
        const params = new URLSearchParams(location.hash.slice(1));
        history.replaceState(null, '', location.pathname);
        invitation = params.get('invite');
        if (/^[0-9a-f]{64}$/.test(invitation) && params.get('name')) {
            name.value = params.get('name');
            name.readOnly = true;
            password.autocomplete = 'new-password';
            field(confirm, true);
            $('#restart').hidden = false;
            $('#login h1').textContent = '초대받은 관리자 등록';
            $('#login-help').textContent = `아이디를 확인하고 비밀번호를 ${minimum}~128자로 설정하세요. 초대는 발급 후 15분간 유효합니다.`;
            $('#login .primary').textContent = '등록하고 로그인';
            password.focus();
        } else {
            invitation = null;
            $('#error').textContent = '초대 링크가 올바르지 않습니다. 발급자에게 확인하세요.';
        }
    } else if (location.protocol === 'https:') {
        login.classList.add('restoring');
        api('/session').then(result => {
            if (result) return signedIn(result);
        }).catch(err => {
            if (err.message !== '401') $('#error').textContent = errorText(err);
        }).finally(() => login.classList.remove('restoring'));
    }
    function signedIn(result) {
        reset();
        token = result.session;
        canResetDatabase = result.can_reset_database === true;
        isSuper = result.role === 'super';
        current = result.name;
        sessionExpiry = setTimeout(() => logout('로그인 시간이 만료됐습니다.'), result.expires_in * 1000);
        $('#access').textContent = roles[result.role];
        if (result.can_manage_registrations) {
            window.manageRegistration = registration;
            menu.append(button('등록 관리', () => registrations(), ''));
        }
        if (isSuper) menu.append(button('관리자 관리', () => openPanel('admins'), ''));
        if (result.mfa) menu.append(button('복구 코드', () => confirmChange('복구 코드 재발급', '이전 코드는 모두 폐기됩니다.', '/recovery', {}), ''));
        if (result.recovery) showCodes(result.recovery);
        return refresh();
    }
    function showChallenge(result) {
        challenge = result.challenge;
        enroll = result.enroll;
        invitation = undefined;
        field(name, false);
        field(password, false);
        field(confirm, false);
        field(otp, true);
        $('#restart').hidden = false;
        $('#login .primary').textContent = '확인하고 로그인';
        $('#login h1').textContent = result.qr ? '인증 앱 등록' : '2차 인증';
        $('#login-help').textContent = result.qr
            ? '인증 앱에서 QR을 스캔하고 5분 안에 생성된 6자리 코드를 입력하세요.'
            : '인증 앱의 새 6자리 코드를 입력하세요.' + (enroll ? ' 기존에 등록한 앱을 사용하세요.' : ' 앱을 잃어버렸다면 일회용 복구 코드를 붙여 넣어 다시 등록하세요.');
        if (result.qr) {
            factor.hidden = false;
            const canvas = $('#factor canvas'), width = Math.sqrt(result.qr.length);
            canvas.width = canvas.height = (width + 8) * 4;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#000';
            [...result.qr].forEach((v, i) => {
                if (v === '1') ctx.fillRect((i % width + 4) * 4, (Math.floor(i / width) + 4) * 4, 4, 4);
            });
            $('#factor code').textContent = result.secret;
        }
        otp.focus();
    }
    login.onsubmit = async event => {
        event.preventDefault();
        const action = $('#login .primary');
        if (action.disabled) return;
        const error = $('#error');
        error.textContent = '';
        if (invitation && password.value !== confirm.value) {
            error.textContent = '비밀번호가 일치하지 않습니다.';
            return;
        }
        if (!challenge && (!password.value.trim() || [...password.value].length < minimum || [...password.value].length > 128)) {
            error.textContent = `비밀번호는 ${minimum}~128자로 입력하세요.`;
            return;
        }
        action.disabled = $('#restart').disabled = true;
        try {
            const result = challenge
                ? await api(enroll ? '/enrollment/finish' : '/login/otp', {challenge, code: otp.value.trim()})
                : await api(invitation ? '/enrollment/start' : '/login', {name: name.value.trim(), password: password.value, invitation: invitation || undefined});
            if (result.challenge) return showChallenge(result);
            await signedIn(result);
        } catch (err) {
            error.textContent = errorText(err);
        } finally {
            password.value = confirm.value = otp.value = '';
            action.disabled = $('#restart').disabled = false;
        }
    };

    function panel(title, ...content) {
        revision++;
        const close = button('닫기', () => dialog.close(), '');
        dialog.replaceChildren(el('div', 'pair', el('h1', '', title), close), ...content);
        if (!dialog.open) dialog.showModal();
    }
    const testKinds = {pc:'PC 등록 해제', member:'공유 신청·권한 해제', phone:'휴대폰 해제', account:'처음부터 다시 등록'};
    async function registrations(message = '') {
        panel('등록 관리', el('p', '', '등록을 확인하고 있습니다.'));
        const version = revision;
        try {
            const [users, pcs, recent] = await Promise.all([api('/accounts'), api('/devices'), api('/registrations')]);
            if (version !== revision) return;
            const content = el('div', 'web-content');
            if (message) content.append(el('strong', '', message));
            if (canResetDatabase) content.append(el('div', 'web-row',
                el('div', '', 'DEV 전체 계정의 테스트 데이터'), button('DB 초기화', () => openPanel('database'), '')));
            content.append(el('p', '', users.accounts.length ? '관리할 계정을 선택하세요. PC 이름과 등록 ID를 확인하세요.' : '등록된 계정이 없습니다.'));
            for (const user of users.accounts) {
                const owned = pcs.devices.filter(pc => pc.owner === user.account);
                const row = el('div', 'web-row', button(user.account, () => registration(user.account), ''),
                    '휴대폰 ' + user.phones.length + '대 · 소유 PC ' + owned.length + '대');
                for (const pc of owned) row.append(el('div', '', pc.name + ' · ', el('code', '', pc.device_id)));
                content.append(row);
            }
            if (recent.history.length) content.append(el('strong', '', '내 최근 작업'));
            for (const op of recent.history) content.append(el('div', 'web-row', kst(op.at_ms) + ' · ' + testKinds[op.kind],
                el('strong', '', {removed:'완료',changed:'변경 취소',failed:'실패'}[op.result]), el('code', '', op.operation_id)));
            panel('등록 관리', content);
        } catch (err) {
            if (version === revision) panel('등록 관리', el('p','web-error',errorText(err)));
        }
    }
    async function registration(account) {
        panel('등록 관리', el('p', '', '등록을 확인하고 있습니다.'));
        const version = revision;
        const back = button('계정 목록', () => registrations(), '');
        try {
            const data = await api('/registrations/' + account);
            if (version !== revision) return;
            const content = el('div', 'web-content', el('div', 'pair', el('strong', '', '계정 ' + data.account), back));
            const action = (target, label) => button(label, () => reviewRegistration(data.account, target, label), '');
            for (const pc of data.owned) {
                const item = el('div', 'web-row', el('strong', '', pc.name), el('code', '', pc.device_id),
                    action({kind:'pc', device_id:pc.device_id}, testKinds.pc));
                for (const m of pc.members) {
                    const approved = m.role === 'member';
                    item.append(el('div', 'pair', m.account, action({kind:'member', device_id:pc.device_id,
                        application_id:m.application_id, approved}, approved ? '공유 권한 회수' : '대기 신청 취소')));
                }
                content.append(item);
            }
            if (!data.owned.length) content.append(el('p', '', '소유 PC가 없습니다. 런처 설정에서 새 QR을 만들어 등록하세요.'));
            for (const phone of data.phones) {
                content.append(el('div', 'pair', phone, data.phones.length === 1 ? '마지막 휴대폰' :
                    action({kind:'phone', phone}, testKinds.phone)));
            }
            if (data.phones.length || data.owned.length || data.shared.length || data.pending.length) {
                content.append(el('p', '', '마지막 휴대폰을 바꾸려면 이 계정의 모든 Link 등록을 초기화한 뒤 새 QR로 신청하세요.'));
                if (!data.blocked) content.append(action({kind:'account'}, testKinds.account));
                else content.append(el('p', 'web-error', data.blocked === 'review_commands' ?
                    '진행 중이거나 결과가 미확인인 명령을 먼저 확인하세요.' : '인증 이력이 있는 계정은 전체 초기화할 수 없습니다.'));
            }
            panel('등록 관리', content);
        } catch (err) {
            if (version === revision) panel('등록 관리', el('p','web-error',err.message === '404' ?
                '등록이 변경됐거나 계정을 식별할 수 없습니다. 목록을 다시 확인하세요.' : errorText(err)), back);
        }
    }
    async function reviewRegistration(account, target, label) {
        const path = '/registrations/' + account;
        panel(label, el('p', '', '영향을 확인하고 있습니다.'));
        const version = revision;
        const back = button('다시 조회', () => registration(account), '');
        try {
            const {preview:p,confirmation_id:id,expires_in:ttl} = await api(path + '/prepare',{target});
            if (version !== revision) return;
            const expected = p.application_id?.slice(-8) || p.device_id?.slice(-8) || p.phone || p.account;
            const summary = el('div','web-content',el('strong','','선택한 계정 ' + account));
            if (target.kind === 'account') {
                summary.append(el('strong','','이 계정의 모든 Link 등록이 해제됩니다.'),
                    el('p','',p.account + ' · 휴대폰 ' + p.phones.join(', ') + ' · 공유 PC ' + p.shared.length + '대 · 대기 ' + p.pending.length + '건'));
                for (const pc of p.owned) summary.append(el('p','',pc.name + ' · ' + pc.device_id + ' · 구성원과 신청 ' + pc.members.length + '건'));
            } else if (target.kind === 'phone') {
                summary.append(el('p','',p.phone + ' 해제 · 남는 휴대폰 ' + p.remaining_phones.join(', ') + ' · PC 권한 유지'));
            } else {
                summary.append(el('strong','',p.name + ' · ' + p.device_id), el('p','', p.application_id ?
                    p.account + ' · 신청 ' + p.application_id : '구성원과 신청 ' + p.members.length + '건, QR 및 Agent 연결이 해제됩니다.'));
            }
            summary.append(el('p','','회사 계정과 명령 이력은 유지됩니다. 작업 ID ' + id));
            const typed = el('input'), apply = el('button','primary','해제 확정');
            typed.autocomplete = 'off';
            apply.disabled = true;
            typed.oninput = () => { apply.disabled = typed.value.trim() !== expected; };
            const form = el('form','web-form',el('label','',ttl + '초 안에 ' + expected + ' 입력',typed),apply);
            panel(label, summary, form, back);
            const review = revision;
            form.onsubmit = async e => {
                e.preventDefault();
                if (apply.disabled || typed.value.trim() !== expected || review !== revision) return;
                apply.disabled = typed.disabled = back.disabled = true;
                let result;
                try {
                    await api(path + '/reset',{target,confirmation_id:id,confirm:expected});
                    result = account + ' · ' + label + ' 완료';
                } catch (err) {
                    result = err.message === '409' ? '확인이 만료되거나 등록이 바뀌었습니다.' :
                        '처리 결과를 확인하세요. 같은 작업을 반복하지 마세요. 작업 ID ' + id;
                }
                if (review === revision) { void refresh(); await registrations(result); }
            };
        } catch (err) {
            if (version === revision) panel(label, el('p','web-error',['404','409'].includes(err.message) ?
                '등록 상태가 바뀌었거나 미완료 명령이 있습니다. 다시 조회하세요.' : errorText(err)), back);
        }
    }
    function showCodes(codes) {
        panel('일회용 복구 코드', el('p', '', '각 코드는 한 번만 쓸 수 있습니다. 창을 닫기 전에 안전한 곳에 보관하세요.'),
            el('div', 'web-codes', ...codes.map(v => el('code', '', v))));
    }
    function options(entries, selected) {
        const select = el('select');
        for (const [key, label] of Object.entries(entries)) select.add(new Option(label, key, false, key === selected));
        return select;
    }
    function form(label, submit, ...fields) {
        const apply = el('button', 'primary', label);
        const error = el('p', 'web-error');
        error.setAttribute('role', 'alert');
        const node = el('form', 'web-form', ...fields, error, apply);
        node.onsubmit = async event => {
            event.preventDefault();
            if (apply.disabled) return;
            apply.disabled = true;
            const before = revision;
            try {
                const result = await submit();
                if (before !== revision || !token) return;
                if (result.link) {
                    const link = el('textarea');
                    link.value = result.link;
                    link.readOnly = true;
                    link.onclick = () => link.select();
                    panel('일회용 초대 링크', el('p', '', kst(result.expires_ms).slice(0, 19) + ' KST까지 유효합니다. 본인 확인 후 개별 채널로 전달하세요. 닫으면 다시 볼 수 없습니다.'), link);
                } else if (result.recovery) showCodes(result.recovery);
                else if (result.permission_policy) openPanel('permission-policy');
                else openPanel('admins');
            } catch (err) {
                error.textContent = errorText(err);
            } finally {
                apply.disabled = false;
            }
        };
        return node;
    }
    function verificationCode() {
        const code = el('input');
        code.required = true;
        code.autocomplete = 'one-time-code';
        code.inputMode = 'numeric';
        code.pattern = '[0-9]{6}';
        return code;
    }
    function confirmChange(title, impact, path, body, method = 'POST') {
        const code = verificationCode(), reason = options(reasons);
        const request_id = crypto.randomUUID();
        panel(title, el('p', '', impact), form('변경 확인', () => {
            const value = code.value;
            code.value = '';
            return api(path, {...body, request_id, code: value, reason: path === '/recovery' ? undefined : reason.value}, method);
        }, ...(path === '/recovery' ? [] : [el('label', '', '변경 사유', reason)]),
        el('label', '', '인증 앱의 새 코드 6자리', code)));
    }
    function members(users) {
        const id = el('input'), role = options({viewer: roles.viewer, admin: roles.admin});
        id.required = true;
        id.maxLength = 48;
        id.pattern = '[a-z0-9][a-z0-9._\\-]{0,47}';
        id.placeholder = '예) qa-01';
        const invite = form('초대 링크 만들기', () => api('/admins/invitations', {request_id:crypto.randomUUID(),name:id.value,role:role.value}),
            el('label', '', '개인 아이디', id), el('label', '', '역할', role));
        const items = users.map(user => {
            const row = el('div', 'web-row', el('div', '', el('strong', '', user.name + ' · ' + states[user.status]),
                el('p', '', roles[user.role] + ' · 마지막 로그인 ' + (user.last_login ? kst(user.last_login).slice(0,19) + ' KST' : '없음'))));
            row.firstChild.append(el('code', '', user.id));
            if (user.name === current) return row;
            const path = '/admins/' + user.id, version = user.version;
            const impact = '기존 세션과 초대가 즉시 종료됩니다.';
            if (user.status === 'active') {
                const next = options(roles,user.role);
                row.append(next, button('역할 변경', () => confirmChange(user.name + ' → ' + roles[next.value],
                    impact + (next.value === 'super' ? ' 다음 로그인부터 인증 앱 확인이 필요합니다.' : ''),
                    path, {version, role:next.value}, 'PATCH'), ''));
            }
            row.append(button('재발급', () => confirmChange(user.name + ' 초대 재발급', impact + ' 비밀번호를 다시 설정하며 등록된 인증 앱은 유지됩니다.',
                path + '/reset', {version}), ''));
            if (user.status !== 'disabled') row.append(button('회수', () => confirmChange(user.name + ' 접근 회수', impact + ' 로그인과 조회를 차단합니다.',
                path, {version,enabled:false}, 'PATCH'), 'danger'));
            return row;
        });
        return [invite,...items];
    }
    function networks(data) {
        const checks = data.addresses.map(address => {
            const input = el('input');
            input.type = 'checkbox';
            input.checked = data.enabled.includes(address);
            input.disabled = address === data.current;
            return el('label', '', input, address + (input.disabled ? ' · 현재 접속망' : ''));
        });
        return [el('p', '', '승인된 주소 중 관리 화면을 열 수 있는 망을 선택하세요.'),
            ...checks, button('허용망 변경', () => {
                const addresses = data.addresses.filter((_,i) => checks[i].firstChild.checked);
                confirmChange('허용망 변경', '변경 후 허용 주소 ' + (addresses.join(', ') || '없음'), '/access-rules',
                    {addresses,version:data.version}, 'PUT');
            }, 'primary')];
    }
    function permissions({policy, history}) {
        const labels = {status:'PC 및 장비 상태 조회', launcher_open:'런처 열기', window:'최소화·최대화',
            game_start:'게임 실행', game_stop:'게임 종료', download:'게임 다운로드', install:'설치·업데이트', launcher_exit:'런처 완전 종료'};
        const rules = {blocked:'전체 차단', owner_choice:'Owner 선택', allowed:'기본 허용'};
        const accounts = {StrictAccountMatch:'동일 계정만', ApprovedOwner:'다른 계정은 PC 승인 필요'};
        const account = options(accounts, policy.account);
        const fields = Object.entries(labels).map(([key,label]) => [key,label,options(rules,policy.rules[key])]);
        const diff = (before, after) => [
            ...(before.account !== after.account ? ['원격 관리 계정 ' + accounts[before.account] + ' → ' + accounts[after.account]] : []),
            ...fields.filter(([key]) => before.rules[key] !== after.rules[key])
                .map(([key,label]) => label + ' · ' + rules[before.rules[key]] + ' → ' + rules[after.rules[key]]),
        ];
        const next = () => ({version:policy.version, account:account.value, rules:Object.fromEntries(fields.map(([key,,select]) => [key, select.value]))});
        const apply = button('변경 내용 확인', () => {
            const updated = next();
            confirmChange('권한 정책 변경', diff(policy,updated).join(' / ') +
                ' · 즉시 반영되며 대기 명령과 이전 확인이 만료됩니다.', '/permission-policy', {policy:updated}, 'PUT');
        }, 'primary');
        apply.disabled = true;
        const row = (title, select) => {
            select.onchange = () => { apply.disabled = !diff(policy,next()).length; };
            return el('label','web-row',el('div','',title),select);
        };
        return [el('strong','','서비스 권한 정책 · 버전 ' + policy.version),
            el('p','','전체 차단은 Owner에게도 적용됩니다. 기본 허용에서 Owner 선택으로 변경하면 기존 Member의 해당 권한이 해제됩니다. 기본 허용은 새 승인에만 적용됩니다.'),
            row('원격 관리 계정',account), ...fields.map(([,label,select]) => row(label,select)),
            el('p','','게임 제어에는 상태 조회가, 설치·업데이트에는 다운로드가 필요합니다. PC 등록 해제와 공유 관리는 Owner 전용입니다.'),
            apply,el('strong','','최근 변경 이력'),
            ...(history.length ? history.map(entry => el('div','web-row',el('div','',
                el('strong','', '버전 ' + entry.current.version + ' · ' + entry.actor + ' · ' + reasons[entry.reason]),
                el('p','',kst(entry.at_ms).slice(0,19) + ' KST'), ...diff(entry.previous,entry.current).map(line => el('p','',line)))))
                : [el('p','','저장된 변경이 없습니다.')])];
    }
    function databaseReset({counts, sessions, blocked, confirm, confirmation_id, expires_in}) {
        const retry = button('다시 조회', () => openPanel('database'), '');
        const summary = el('div', 'web-reset',
            el('strong', '', 'DEV의 모든 계정에 적용됩니다. 삭제한 데이터는 되돌릴 수 없습니다.'),
            el('dl', 'web-counts', ...[
                ['등록 PC', counts.registrations], ['휴대폰', counts.controllers], ['공유·신청', counts.members],
                ['명령', counts.commands], ['게임 다운로드', counts.game_downloads], ['대화 이벤트', counts.chat_events],
                ['리포트 요청', counts.report_requests], ['리포트 작업', counts.report_jobs], ['첨부 기록', counts.report_files],
            ].map(([label, n]) => el('div', '', el('dt', '', label), el('dd', '', (n ?? 0).toLocaleString('ko-KR'))))),
            el('p', '', '연결된 PC ' + sessions + '대와 앱 구독을 끊고 휴대폰 인증 정보, 요청 키, 등록 관리 이력과 요청·연결 기록도 삭제합니다. 다시 연결하려면 새 QR이 필요합니다.'),
            el('p', '', '서버에 동기화된 대화와 Power-U 생성 승인을 삭제합니다. 휴대폰 원본, PC 파일과 외부 리포트는 유지됩니다.'),
            el('p', '', '관리자 계정·허용망·감사 이력, PC 설치 자격, 권한 정책과 Agent 배포 설정은 유지됩니다.'));
        if (blocked || !confirmation_id) {
            const blockers = {commands:'진행 중이거나 결과가 확인되지 않은 명령이 있습니다.', downloads:'다운로드나 설치가 끝나지 않았습니다.',
                reports:'대기 중이거나 전송 중인 리포트가 있습니다.', update:'Agent를 업데이트하고 있습니다.', registration:'QR 등록이 진행 중입니다.'};
            return [summary, el('p', 'web-error', (blockers[blocked] || '진행 중인 작업이 있습니다.') + ' 작업이 끝난 후 다시 조회하세요.'), retry];
        }
        const typed = el('input'), code = isSuper ? verificationCode() : null, apply = el('button', 'danger', '전체 삭제');
        typed.autocomplete = 'off';
        typed.required = true;
        if (code) code.maxLength = 6;
        apply.disabled = true;
        const error = el('p', 'web-error');
        error.setAttribute('role','alert');
        const fields = el('form','web-form', el('label','','확인 문구 ‘' + confirm + '’ 입력', typed));
        if (code) fields.append(el('label','','인증 앱의 새 코드 6자리', code));
        fields.append(apply, error);
        const deadline = Date.now() + expires_in * 1000;
        const status = el('div','web-row', el('div','',clock(deadline).slice(0,8) + ' KST까지 확인'), retry);
        const timeout = '확인 시간이 지났습니다. 다시 조회하세요.';
        const expired = setTimeout(() => {
            if (fields.isConnected && !typed.disabled) fields.replaceWith(el('p', 'web-error', timeout));
        }, expires_in * 1000);
        fields.oninput = () => { apply.disabled = typed.value !== confirm || !fields.checkValidity(); };
        fields.onsubmit = async event => {
            event.preventDefault();
            if (apply.disabled || typed.value !== confirm || !fields.isConnected) return;
            apply.disabled = typed.disabled = retry.disabled = true;
            const body = {confirmation_id, confirm:typed.value};
            if (code) {
                body.code = code.value;
                code.disabled = true;
                code.value = '';
            }
            const session = token;
            try {
                await api('/database/reset', body);
                if (token === session) void openView('requests');
                if (fields.isConnected) panel('DEV DB 초기화 완료',
                    el('p', '', '테스트 데이터가 삭제됐습니다. PC와 휴대폰을 새 QR로 등록하세요.'),
                    el('p', '', '작업 ID ' + confirmation_id), isSuper
                        ? button('감사 이력', () => openPanel('audit'), '')
                        : button('등록 상태 확인', () => registrations(), ''));
            } catch (err) {
                if (!fields.isConnected) return;
                if (err.message === '401' && !code) return logout(denied);
                if (err.message === '401' && Date.now() < deadline) {
                    error.textContent = '인증 앱의 새 코드를 입력하세요. 로그인이 만료됐다면 다시 로그인하세요.';
                    typed.disabled = code.disabled = retry.disabled = false;
                    code.focus();
                    return;
                }
                const message = {
                    400:messages[400], 401:timeout, 403:messages[403], 429:messages[429],
                    409:'확인이 만료되거나 대상이 바뀌었습니다. 다시 조회하세요.',
                }[err.message] || '처리 결과를 확인할 수 없습니다. 재시도 전에 등록 상태를 확인하세요. 작업 ID ' + confirmation_id;
                fields.replaceWith(el('p', 'web-error', message));
                retry.disabled = false;
            } finally {
                if (typed.disabled) clearTimeout(expired);
            }
        };
        return [summary, status, fields];
    }
    async function openPanel(view) {
        const content = el('div', 'web-content');
        const choices = isSuper ? {admins:'관리자 관리','access-rules':'접근 설정','permission-policy':'권한 정책',audit:'감사 이력'} : {};
        if (canResetDatabase) choices.database = 'DB 초기화';
        const tabs = isSuper ? el('div', 'web-tabs', ...Object.entries(choices).map(([key, label]) =>
            button(label, () => openPanel(key), key === view ? 'primary' : ''))) : button('등록 관리', () => registrations(), '');
        panel(choices[view], tabs, content);
        try {
            const data = view === 'database' ? await api('/database/prepare', {}) : await api('/' + view);
            if (!content.isConnected) return;
            if (view === 'database') content.append(...databaseReset(data));
            else if (view === 'admins') content.append(...members(data));
            else if (view === 'permission-policy') content.append(...permissions(data));
            else if (view === 'access-rules') content.append(...networks(data));
            else for (const entry of data) content.append(el('div', 'web-row',
                el('div', '', el('strong', '', [entry.actor || '미인증',entry.action,entry.target,entry.status,
                    entry.reason === 'test_cleanup' ? 'DEV DB 초기화 완료' : reasons[entry.reason]].filter(Boolean).join(' · ')),
                    el('p', '', kst(entry.at_ms).slice(0,19) + ' KST · ' + entry.request_id))));
        } catch (err) {
            if (['401','403'].includes(err.message)) logout(denied);
            else content.textContent = errorText(err);
        }
    }
})();
