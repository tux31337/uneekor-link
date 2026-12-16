// Build plain links so the diagrams work from the offline ZIP and with connect-src 'none'.
export function flows(routes) {
    const operations = new Map(routes.map(r => [r.operationId,
        `<a href="${r.url}"><code>${r.method.toUpperCase()} ${r.path}</code></a>`]));
    operations.set('agentFrames', '<a href="websocket.html#명령-한-건의-왕복">Agent 프레임</a>');
    operations.set('appEvents', '<a href="websocket.html#모바일-앱-구독">앱 구독</a>');
    function step(direction, detail, operation) {
        const reference = operations.get(operation);
        if (!reference) throw new Error('Unknown operation in diagram: ' + operation);
        return `<li><div><strong>${direction}</strong>${reference}</div>${detail}</li>`;
    }
    return `<div class="home flows">
        <div class="kicker">SHARED PC</div>
        <h1>전체 구조와 통신 흐름</h1>
        <p class="lead">개발 중인 <code>shared-pc</code>에서 휴대폰이 PC에 연결되는 과정을 설명합니다.
        서울 v4 시험은 <a href="http.html?group=FirstPC">기존 첫 PC 등록</a>을 따릅니다.</p>
        <figure class="topology" aria-label="모바일 앱에서 런처까지의 연결 구조">
            <a href="mobile.html#pc-공유-개발-기준"><strong>모바일 앱</strong>로그인 · 단말 자격</a>
            <span>HTTPS · WSS</span>
            <a href="http.html?group=SharedPC"><strong>Link 서버</strong>PC 권한 · 명령 기록</a>
            <span>HTTPS · WSS</span>
            <a href="websocket.html#pc-공유-모드"><strong>Windows Agent</strong>PC 인증 · 실행 기록</a>
            <span>Named Pipe</span>
            <a href="launcher.html#pc-공유-개발-기준"><strong>런처 웹 · WPF</strong>QR · 창 · 장비</a>
        </figure>
        <p>앱과 Agent가 각각 서버에 연결합니다. 같은 Windows 사용자 세션에서 Agent와 런처가 통신합니다.
        런처에 로그인한 계정이 바뀌어도 PC의 Owner는 유지됩니다.</p>
        <div class="flow-links"><a href="#owner">01 첫 등록</a><a href="#member">02 사용자 승인</a><a href="#command">03 명령과 결과</a></div>
        <h2 id="owner">첫 등록은 PC에서 확인합니다</h2>
        <ol class="timeline">
            ${step('Agent → 서버', '설치 자격으로 PC를 조회합니다. 정상 응답의 <code>device_id</code>가 <code>null</code>일 때만 첫 등록을 시작합니다.', 'readPc')}
            ${step('런처 → Agent → 서버', '설정에서 QR을 요청합니다. 등록 QR은 해당 화면에서만 표시하며 5분 후 만료됩니다.', 'issueAccessQr')}
            ${step('신청자 앱 → 서버', 'v2 QR을 스캔해 PC 이름과 <code>claim</code>을 확인합니다. 새로 발급된 제어 단말 자격은 안전하게 저장합니다.', 'previewAccess')}
            ${step('신청자 앱 → 서버', '같은 로그인과 단말 자격으로 신청합니다. <code>awaiting_pc</code> 동안에는 제어할 수 없습니다.', 'requestAccess')}
            ${step('런처 → Agent → 서버', 'PC에서 마스킹된 신청자를 확인해 Owner를 확정합니다. Agent가 서버에 연결되면 앱에서 온라인 상태를 확인합니다.', 'confirmOwner')}
        </ol>
        <h2 id="member">추가 사용자는 Owner 앱에서 승인합니다</h2>
        <ol class="timeline">
            ${step('런처 → 신청자 앱', '등록된 PC의 설정에 표시된 Owner와 새 QR을 확인합니다. 스캔 결과가 <code>request</code>이면 승인을 요청할 수 있습니다.', 'previewAccess')}
            ${step('신청자 앱 → 서버', '<code>pending</code>이면 신청을 반복하지 않습니다. Owner는 구독 목록의 <code>access</code>에서 PC와 신청자를 확인합니다.', 'requestAccess')}
            ${step('Owner 앱 → 서버', '<code>approve</code>로 승인하거나 <code>reject</code>로 거절합니다. 승인한 Member의 권한은 <code>revoke</code>로 회수합니다.', 'decideAccess')}
            ${step('서버 → 양쪽 앱', '새 목록으로 화면을 교체합니다. 회수된 PC의 상태와 제어 버튼은 즉시 지웁니다.', 'appEvents')}
        </ol>
        <h2 id="command">명령 접수부터 창 표시까지</h2>
        <ol class="timeline">
            ${step('앱 → 서버', '선택한 PC의 <code>online</code>과 <code>supported_actions</code>를 확인합니다. Agent가 온라인이어도 창은 닫혀 있을 수 있습니다.', 'devices')}
            ${step('앱 → 서버', '<code>launcher.open</code>을 보내고 202 응답의 ID를 보관합니다. 같은 요청을 재전송할 때는 원래 <code>request_key</code>를 사용합니다.', 'sendCommand')}
            ${step('서버 ↔ Agent', '<code>offer → received</code> 후 서버가 앱 로그인, 단말, PC 권한과 기한을 다시 확인하고 시작 허가를 기록한 뒤 <code>start</code>를 보냅니다.', 'agentFrames')}
            ${step('Agent ↔ 런처', 'Agent가 실행 ID를 기록하고 기한을 확인합니다. <code>started</code> 후 실제 창을 관찰하고 결과를 저장합니다. <code>finished</code>는 <code>result_ack</code>까지 재전송할 수 있습니다.', 'agentFrames')}
            ${step('서버 → 앱', '구독 또는 같은 ID 조회로 <code>succeeded</code>와 <code>window_visible</code>을 확인합니다. <code>unknown</code>이면 창이 열렸는지 단정할 수 없습니다.', 'command')}
        </ol>
        <p class="tip"><a href="index.html#공동-검수표">공동 검수표</a>에서 거절, 권한 회수와 재연결 때의 동작을 확인하세요.</p>
    </div>`;
}
