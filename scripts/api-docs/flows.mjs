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
        <div class="kicker">SEOUL · HTTPS / WSS</div>
        <h1>시스템 구조</h1>
        <p class="lead">모바일과 Agent가 서울 서버에 각각 연결합니다. PC 안에서는 Agent가 런처와 통신합니다.</p>
        <figure class="topology" aria-label="모바일 앱에서 런처까지의 연결 구조">
            <a href="mobile.html"><strong>모바일 앱</strong>회사 로그인 · 단말 자격</a>
            <span>HTTPS · WSS</span>
            <a href="http.html"><strong>서울 서버</strong>/shared · PC 권한과 명령</a>
            <span>HTTPS · WSS</span>
            <a href="websocket.html#agent-접속"><strong>Windows Agent</strong>PC 자격 · 실행 기록</a>
            <span>Named Pipe</span>
            <a href="launcher.html#설정-화면과-네이티브-연동"><strong>런처</strong>WPF · 웹 설정 · 창과 장비</a>
        </figure>
        <p>모바일 앱은 기존 로그인 세션을 갱신하고 HTTP 요청, 실시간 구독과 재접속, 명령 결과 표시를 처리합니다.
        <a href="mobile.html#로그인과-첫-요청">PC 등록 전 연결 확인</a>은 앱에서 시작할 수 있습니다.</p>
        <p>서울 서버는 회사 계정과 로그인한 단말을 확인하고 PC별 접근 권한을 검사합니다.
        한 PC에는 Owner 한 명과 승인된 Member가 있습니다. 런처 로그인 계정과 Link Owner는 달라도 됩니다.</p>
        <p>Agent는 등록 전 HTTPS로 PC 상태를 조회하고 등록 후 명령용 WSS를 엽니다. 앱에서 PC에 직접 연결할 필요가 없습니다.
        장비와 창 상태는 <a href="websocket.html#창과-장비-상태-전달">두 상태 메시지</a>로 갱신합니다.</p>
        <div class="flow-links"><a href="#owner">01 기기 등록</a><a href="#member">02 권한 관리</a><a href="#command">03 원격 제어</a></div>
        <h2 id="owner">기기 등록</h2>
        <p>PC에서 <strong>설정 → Uneekor Link</strong>를 열고 휴대폰에서 <strong>PC 등록 QR 스캔</strong>을 선택합니다.
        <code>uneekor-link:register:v2:</code>로 시작하는 QR은 5분간 유효합니다. 같은 PC에서 재발급하면 이전 QR이 폐기됩니다.</p>
        <ol class="timeline">
            ${step('Agent → 서버', '017 신규 PC는 <code>LinkSetup</code>, 기존 PC는 <code>Bearer</code>로 조회합니다. 정상 응답의 <code>device_id</code>가 <code>null</code>일 때만 첫 등록을 시작합니다.', 'readPc')}
            ${step('런처 → Agent → 서버', '설정에서 QR을 요청합니다. 등록 QR은 해당 화면에서만 표시하며 5분 후 만료됩니다.', 'issueAccessQr')}
            ${step('신청자 앱 → 서버', 'v2 QR을 스캔해 PC 이름과 <code>claim</code>을 확인합니다. 신청 직전 발급된 제어 단말 자격을 안전하게 저장합니다.', 'previewAccess')}
            ${step('신청자 앱 → 서버', '같은 로그인과 단말 자격으로 신청합니다. <code>awaiting_pc</code> 동안에는 제어할 수 없습니다.', 'requestAccess')}
            ${step('런처 → Agent → 서버', 'PC에서 마스킹된 신청자를 확인해 Owner를 확정합니다. Agent가 서버에 연결되면 앱에서 온라인 상태를 확인합니다.', 'confirmOwner')}
        </ol>
        <p>런처에 표시된 신청자가 다르면 승인하지 말고 <a href="${routes.find(r => r.operationId === 'cancelAccessQr').url}">취소</a>합니다.
        신청 후 휴대폰 응답이 끊기면 PC 화면과 앱 목록을 먼저 확인합니다. PC 승인이 완료되면 앱에서 <code>role: owner</code>와 <code>online: true</code>를 확인합니다.</p>
        <h2 id="member">권한 관리</h2>
        <p>다른 계정의 휴대폰으로 같은 PC에 접근을 신청합니다. Owner가 자기 앱에서 승인 여부를 결정합니다.
        신청이나 PC 권한이 사라져도 휴대폰의 제어 자격은 유지됩니다.</p>
        <ol class="timeline">
            ${step('런처 → 신청자 앱', '등록된 PC의 설정에 표시된 Owner와 새 QR을 확인합니다. 스캔 결과가 <code>request</code>이면 승인을 요청할 수 있습니다.', 'previewAccess')}
            ${step('신청자 앱 → 서버', '<code>pending</code>이면 신청을 반복하지 않습니다. Owner는 구독 목록의 <code>access</code>에서 PC와 신청자를 확인합니다.', 'requestAccess')}
            ${step('Owner 앱 → 서버', '<code>approve</code>로 승인하거나 <code>reject</code>로 거절합니다. 승인한 Member의 권한은 <code>revoke</code>로 회수합니다.', 'decideAccess')}
            ${step('Owner 앱 → 서버 · v8', '승인된 신청의 <code>permissions</code>에서 현재 두 버전을 읽고 PC ID와 허용할 기능 전체를 저장합니다. 회사 차단 항목은 선택할 수 없습니다.', 'setMemberPermissions')}
            ${step('서버 → 양쪽 앱', '새 목록으로 화면을 교체합니다. 제어권을 잃은 PC의 상태와 제어 버튼은 즉시 지웁니다.', 'appEvents')}
        </ol>
        <p>Owner는 <code>can_manage: true</code>인 항목의 <code>access[].id</code>를 사용합니다.
        <code>approved: false</code>일 때만 승인·거절하고, 승인 후에는 회수할 수 있습니다.
        거절 후 새 QR로 다시 신청하면 새 ID가 발급됩니다. 이전 ID와 자기 승인은 404로 거절됩니다.</p>
        <p><strong>018 1차</strong> 신청자는 <code>can_manage: false</code>인 본인 신청을
        대기 중에는 <code>withdraw</code>로 취소하고, 승인 후에는 <code>leave</code>로 해당 PC에서 나갈 수 있습니다.
        <a href="mobile.html#본인-신청-취소와-나가기">확인 절차와 재신청 방법</a></p>
        <p>Member는 승인 전까지 PC를 제어할 수 없습니다. 나가거나 회수된 PC와 이력은 재구독해도 사라진 상태로 유지됩니다.
        기존 결과 조회와 이전 키 재전송도 404입니다. Owner에게도 Member가 보낸 명령 이력은 보이지 않습니다.
        <a href="mobile.html#member-권한-관리">승인 요청과 응답 보기</a></p>
        <h3>Owner의 PC 등록 해제와 재등록</h3>
        <p><strong>018 2차</strong> 오프라인 PC도 해제할 수 있습니다. 새로 등록하려면 같은 설치에서 새 QR을 발급합니다.</p>
        <ol class="timeline">
            ${step('Owner 앱 → 서버', 'PC ID로 이름과 구성원·대기 신청 수를 확인하고 사용자에게 영향을 안내합니다.', 'previewUnlink')}
            ${step('Owner 앱 → 서버', '동의하면 같은 PC ID와 일회용 확인 ID를 보냅니다. 409이면 처음부터 다시 확인합니다.', 'unlinkDevice')}
            ${step('서버 → 모든 관련 앱', '대기자도 새 목록을 받습니다. 해당 PC와 이력을 지우고 다른 PC와 휴대폰 자격은 유지합니다.', 'appEvents')}
        </ol>
        <p><a href="mobile.html#owner의-pc-등록-해제">해제 요청과 응답 유실 처리</a> · <a href="launcher.html#등록-해제-후-재등록">새 PC ID로 등록</a></p>
        <h3>휴대폰 교체와 해제</h3>
        <p><strong>018 3차 · 이메일 인증은 격리 시험 전용</strong> 계정당 한도는 3대입니다. 서울에서 <code>otp_available=false</code>이면 목록만 확인하고 아래 두 번째 단계부터 진행하지 않습니다.</p>
        <ol class="timeline">
            ${step('앱 → 서버', '등록된 휴대폰의 이름과 마지막 사용 시각을 대조합니다.', 'controllers')}
            ${step('앱 → 서버', '추가·교체·해제를 선택하고 인증 이메일로 6자리 코드를 요청합니다.', 'requestControllerChallenge')}
            ${step('앱 → 서버', '새 자격을 임시로 보관하고 5분 이내에 코드를 확인합니다.', 'confirmControllerChallenge')}
            ${step('앱 → 서버', '응답을 잃으면 같은 계정과 단말로 결과를 조회합니다.', 'controllerChallenge')}
        </ol>
        <p><a href="mobile.html#휴대폰-관리와-이메일-otp">자격 보관과 취소·재발송 안내</a></p>
        <h2 id="command">원격 제어</h2>
        <p>기본 5종은 Owner와 승인된 Member가 등록한 휴대폰으로 요청합니다. 서울 DEV는 v7에서 최대 11종, v8에서 최대 15종을 제공합니다. 해당 PC의 지원 목록과 현재 권한을 확인합니다.
        <a href="mobile.html#명령-제출과-결과-확인">접수부터 결과 조회까지 HTTP 예제</a></p>
        <article><div class="table-wrap"><table><thead><tr><th>명령</th><th>동작</th><th>결과 확인</th></tr></thead><tbody>
            <tr><td><code>launcher.open</code></td><td>열기 · 복원</td><td><code>window_visible</code>. 종료된 런처는 PC에서 허용한 경우에만 시작합니다.</td></tr>
            <tr><td><code>launcher.minimize</code></td><td>최소화</td><td><code>window_minimized</code></td></tr>
            <tr><td><code>launcher.maximize</code></td><td>최대화</td><td><code>window_maximized</code></td></tr>
            <tr><td><code>launcher.status</code></td><td>창 조회</td><td>기본 창, 최소화, 최대화, 트레이 중 관찰한 상태입니다.</td></tr>
            <tr><td><code>device.status</code></td><td>장비 조회</td><td>연결·해제, 네트워크 응답·무응답, 미선택을 구분합니다.</td></tr>
            <tr><td><code>launcher.exit</code></td><td>v5 Owner · v8 승인된 Member 포함</td><td>확인 후 대상 런처의 정상 종료를 관찰합니다. Agent는 온라인을 유지합니다.</td></tr>
            <tr><td><code>software.status</code></td><td>v6 이상 · 제품 조회</td><td>같은 계정 또는 v8 공유 승인으로 <a href="mobile.html#이-pc의-소프트웨어">제품별 사용권과 실행 조건</a>을 확인합니다.</td></tr>
            <tr><td><code>gameday.start</code><br><code>view.start</code><br><code>refine_plus.start</code><br><code>aimy.start</code></td><td>v7 Owner · v8 공유 실행</td><td>선택한 제품의 창을 확인합니다. 이미 실행 중이면 해당 창을 확인하고 중복 실행을 막습니다. <a href="mobile.html#게임-실행-v7-api">제품별 결과 코드</a></td></tr>
            <tr><td><code>gameday.stop</code><br><code>view.stop</code><br><code>refine_plus.stop</code><br><code>aimy.stop</code></td><td>v8 · 게임 종료</td><td><a href="mobile.html#사용-상태와-게임-종료-v8">사용 상태</a>를 확인합니다. 게임 종료와 런처 홈 복귀 후 성공합니다.</td></tr>
        </tbody></table></div></article>
        <p>요청에는 아래 인증 헤더 세 개를 사용합니다. v8 공유 실행과 게임 종료에 <code>args.revision</code>을 넣고 나머지 명령은 빈 <code>args</code> 객체를 사용합니다. <code>request_key</code>는 사용자 동작 한 건을 식별하는 UUID입니다.</p>
        <pre><code>POST /shared/v1/commands
Authorization: Bearer &lt;access_token&gt;
Client-Id: &lt;client_id&gt;
Link-Controller-Token: &lt;controller_token&gt;
Content-Type: application/json

{
  "device_id": "00000000-0000-4000-8000-000000000002",
  "action": "launcher.open",
  "args": {},
  "request_key": "00000000-0000-4000-8000-000000000003"
}</code></pre>
        <ol class="timeline">
            ${step('앱 → 서버', '선택한 PC의 <code>online</code>과 <code>supported_actions</code>를 확인합니다. Agent가 온라인이어도 창은 닫혀 있을 수 있습니다.', 'devices')}
            ${step('앱 → 서버', '<code>launcher.open</code>을 보내고 202 응답의 ID를 보관합니다. 같은 요청을 재전송할 때는 원래 <code>request_key</code>를 사용합니다.', 'sendCommand')}
            ${step('서버 ↔ Agent', '<code>offer → received</code> 후 서버가 앱 로그인, 단말, PC 권한과 기한을 다시 확인하고 시작 허가를 기록한 뒤 <code>start</code>를 보냅니다.', 'agentFrames')}
            ${step('Agent ↔ 런처', 'Agent가 실행 ID를 기록하고 기한을 확인합니다. <code>started</code> 후 실제 창을 관찰하고 결과를 저장합니다. <code>finished</code>는 <code>result_ack</code>까지 재전송할 수 있습니다.', 'agentFrames')}
            ${step('서버 → 앱', '구독 또는 같은 ID 조회로 <code>succeeded</code>와 <code>window_visible</code>을 확인합니다. <code>unknown</code>이면 창이 열렸는지 단정할 수 없습니다.', 'command')}
        </ol>
        <p><code>accepted → delivered → running</code>은 진행 중입니다. <code>succeeded</code>는 관찰 성공,
        <code>failed</code>는 실패, <code>expired</code>는 시작 기한 만료입니다. <code>unknown</code>은 같은 ID로 후속 결과를 기다립니다.
        <a href="websocket.html#결과-코드">모든 결과 코드 보기</a></p>
        <p>진행 중인 동작을 같은 사용자가 다시 누르면 기존 ID로 합쳐집니다. 다른 사용자의 요청이나 다른 동작은 <code>command_in_progress</code>입니다.
        응답이 사라졌다면 원래 키로 재전송합니다. 새 키를 만들어 자동으로 실행하지 않습니다.</p>
        <h3>종료와 제품 조회</h3>
        <p>권한이 있는 사용자가 종료를 확인하면 Agent가 같은 런처 프로세스의 종료를 확인합니다. PC는 온라인으로 남습니다.
        Show로 다시 열고 런처 로그인과 장비를 확인한 뒤 제품을 조회합니다. 구독에는 조회 완료만 표시합니다.
        같은 단말의 명령 단건 조회에서 접수 후 최대 30초 동안 제품별 판정을 확인합니다.</p>
        <h3>게임 공유 v8</h3>
        <p>PC에서 <strong>게임 제어 공유</strong>를 별도로 승인합니다. Owner와 승인된 Member는 각자 제품을 조회하고 PC와 제품을 확인합니다.
        <code>supported_actions</code>에 있는 동작만 요청합니다. 사용자나 로그인, 승인이 바뀌면 확인창을 닫고 다시 조회합니다. 설치 관리와 런처 자체 종료에는 별도 권한이 필요합니다.</p>
        <h3>게임 실행 v7 API</h3>
        <p>첫 목록 응답에 <code>Link-Protocol: 7</code>이 있으면 버전 7로 다시 조회하고 구독합니다.
        등록된 Owner가 실행 가능한 GameDay, VIEW, Refine+, AIMY 중 한 제품과 PC 이름을 확인합니다.
        시작 직전에 권한·사용권·장비를 다시 검사합니다. <a href="mobile.html#게임-실행-v7-api">새 실행에는 새 제품 조회가 필요합니다.</a></p>
        <p class="tip"><a href="index.html#공동-검수표">공동 검수표</a>에서 거절, 권한 회수와 재연결 때의 동작을 확인하세요.</p>
    </div>`;
}
