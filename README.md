# Uneekor Link

휴대폰에서 등록한 Windows PC의 런처를 제어하고 장비와 게임 상태를 확인한다. 앱과 Agent는 Rust 서버의 `shared-pc` 모드에 연결한다. PC 안에서는 C# Agent와 WPF가 사용자별 Named Pipe로, WPF와 런처 웹은 WebView2로 통신한다.

**[② Power-U 리포트 중계](docs/work/report-relay.md)** · 계정 모드 전용이며 기본 비활성이다. 데이터만 일괄 접수한다. Rust 빌드 후 Node 24와 OpenSSL로 `node scripts/smoke-report.mjs`를 실행하면 임시 DB와 루프백 HTTPS 모의 계정·리포트 API로 검증한다. OpenSSL이 PATH에 없으면 `OPENSSL`에 실행 파일 경로를 지정한다. [모바일 사용 계약](docs/integration/mobile.md#power-u-리포트-중계)과 [필드 대조](docs/work/report-mapping.md)를 참고한다.

**[⑦ 선택 PC](docs/integration/mobile.md#계정별-선택-pc)** · 로컬 서버와 SDK에서 지원한다. 로그인 후 `devices()`와 구독의 `selected_device_id`를 사용한다. `selectDevice(deviceId)`로 저장하고 `selectedDevice()`로 조회하며 `clearSelectedDevice()`로 초기화한다. 오프라인이어도 선택은 유지되고 명령은 계속 대상 ID를 직접 받는다.

**[내 명령 이력](docs/integration/mobile.md)** · SDK에서 `devices()`로 버전을 확인한 뒤 `commandHistory()`로 첫 페이지를 읽는다. `next_cursor`가 있으면 `commandHistory({ cursor: next_cursor })`로 이전 기록을 이어서 조회한다. 기본 20건, 최대 100건이며 실시간 구독은 기존 최근 20건을 유지한다.

[인계와 다음 작업](docs/handoff.md#다음-단계) · [제품 기준](docs/remote-control.md) · [작업별 기록](docs/work/README.md) · [개발 규약](AGENTS.md)

| 하려는 일 | 시작할 곳 |
| --- | --- |
| 앱이나 런처 연결 | [처음 연결하기](#일반-debug와-실제-앱) · [모바일](docs/integration/mobile.md) · [Windows](docs/integration/launcher.md) · [공동 검수표](docs/integration/README.md#공동-검수표) |
| 로컬 개발 | [빌드와 검증](#개발과-검증) · [서버와 SDK](docs/legacy.md#pc-공유-로컬-검증) · [Agent](#agent-빌드와-점검) |
| 서울 DEV 운영 | [관리자 웹](#서울-개발용-관리자-페이지) · [Agent 배포와 복구](#agent-배포와-관리자-페이지) |
| 구조와 API 확인 | [오프라인 구조도](docs/architecture.html) · [HTTP](docs/api/openapi.yaml) · [WebSocket](docs/api/websocket.md) · [사내 문서 사이트](https://d22om9ns9k2910.cloudfront.net/) |

구조도는 HTML을 열어 브라우저의 인쇄 메뉴에서 PDF로 저장할 수 있다. [편집 기준](.agents/skills/link-architecture/SKILL.md)과 [문서 게시 절차](deploy/docs/README.md)를 참고한다. 사내 사이트는 허용된 공인 IP에서만 열린다.

## 서울 개발용 관리자 페이지

사무실이나 지정 배포 PC의 허용망에서 [Admin](https://54.180.163.150/admin/)을 연다. 일반·조회 관리자는 비밀번호, 최고 관리자는 비밀번호와 인증 앱을 사용한다. 로그인은 최대 12시간 유지된다. 사용 후 **나가기**를 누른다.

[계정과 허용망](docs/work/023-admin-web.md#접속-주소와-허용망) · [실제 요청 대조](docs/work/023-seoul-admin.md#다음-작업) · [개발자 등록 관리](docs/work/023-developer-reset.md)

### 로컬 관리자 페이지

[로컬 환경](docs/legacy.md#pc-공유-로컬-검증)을 준비하고 아래에서 한 가지를 선택한다. 미리보기에서는 터미널에 나온 루프백 주소와 임시 키를 사용한다. Enter로 종료하면 시험 DB와 키가 정리된다.

| 시험 | 실행 |
| --- | --- |
| [요청 이력과 초기화](docs/work/023-link-admin.md#로컬-시험-실행) | `node scripts/smoke-account.mjs --shared-pc --admin-preview --game-start` |
| [가상 PC와 Member](docs/work/023-link-admin.md#3차-가상-pc-등록과-열기) | `node scripts/smoke-account.mjs --virtual-pc --admin-preview` |

## Agent 배포와 관리자 페이지

**[서울 DEV 실기](docs/work/023-agent-release.md#서울-dev-복귀-검수)** · [개발용 설치 파일](https://54.180.163.150/shared/download/dev/)은 0.23.0이다. [Admin](https://54.180.163.150/admin/)의 **Agent 배포**에서 목표와 실행 버전, 최근 보고, 정상 확인 수를 함께 본다. 일반 파일은 미게시이며 QA에는 배포하지 않았다. 같은 Windows 세션에서 런처가 트레이에 있거나 별도 검수본이 실행 중이어도 교체를 보류한다.

**[Windows 격리 검증](docs/work/023-agent-deployments.md#격리-시험)** · [격리 검증 스크립트](scripts/verify-deployments.ps1)는 임시 프로필 두 개로 실제 Agent를 교체한다. 빌드 후 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry`로 180초 차단 만료 후 감시 도구 복구를, `.\scripts\verify-deployments.ps1 -SkipBuild -Preview`로 관리자 화면을 따로 시험할 수 있다. 이 시험은 서울 v7과 기존 설치본에 영향을 주지 않는다.

**[일반·필수 배포](docs/work/023-agent-release.md#admin-일반필수-배포-구분) · 로컬 작업본** · **Agent 배포 → 배포**에서 대상 버전과 배포 구분을 고른다. 기본값은 일반이다. 필수로 확정하면 채널, PC별 목표, 변경 이력과 해당 PC의 트레이에 필수 표시가 나온다.

**[실시간 알림](docs/work/023-agent-release.md#실시간-알림과-중지복귀) · 로컬 작업본** · DEV 배포, QA 필수 배포, 중지와 복귀를 확정하면 온라인 대상 PC에서 새 Agent가 같은 설치의 감시 도구에 정책 확인을 요청한다. [연결이 끊긴 동안](docs/work/023-agent-release.md#재접속-시-누락-복구) 여러 번 변경되면 재접속 후 해당 PC의 최신 정책만 확인한다. 사용 중이면 보류하고, 안전 조건을 충족하면 트레이를 열지 않아도 자동 교체한다. 일반 QA 배포와 알림을 지원하지 않는 설치는 정기 확인을 유지한다. 서울에는 적용하지 않았다.

**[필수 배포 보류 해소](docs/work/023-agent-release.md#필수-배포-보류-해소-감지) · 로컬 작업본** · 런처·게임 실행이나 Windows 잠금 때문에 필수 배포를 보류하면 감시 도구가 5초마다 PC에서 사용 여부를 확인한다. 런처가 트레이에서도 종료되고 게임과 잠금이 해제되면 최신 정책과 교체 조건을 다시 확인한다. 사용 중인 프로그램은 강제로 종료하지 않는다. 일반 배포의 보류와 오류는 기존처럼 1분 뒤 재시도한다.

**[명령 결과 확인 대기](docs/work/023-agent-release.md#필수-배포-중-미확인-명령-결과) · 로컬 작업본** · 런처가 종료돼도 Agent가 마지막 명령 결과의 확인 응답을 받기 전에는 교체를 시작하지 않는다. 필수 배포에서 기존 Agent의 30초 확인 시간이 지나거나 [다운로드 중 새 조회 결과](docs/work/023-agent-release.md#다운로드-중-완료된-조회)가 확인을 기다리면 감시 도구가 5초마다 해당 PC의 미확인 결과를 확인한다. 직전 교체 기록과 백업을 유지하고, 모두 확인되면 최신 정책과 PC 사용 상태를 다시 검사한다. 별도로 업데이트를 요청할 필요는 없다.

**[트레이에서 업데이트 확인](docs/work/023-agent-release.md#트레이-수동-확인과-적용) · 로컬 작업본** · 위 미리보기의 임시 PC에서 Windows 알림 영역의 **Uneekor Link**를 우클릭해 **업데이트 확인**을 선택한다. 실행 버전, 이 PC의 대상 버전, 변경 사항과 확인 시각을 조회한다. **지금 업데이트**를 눌러야 수동 적용을 시작한다. 배포가 바뀌면 다시 확인하고, 런처가 실행 중이면 트레이에서도 완전히 종료한 뒤 자동 재시도를 기다린다. 기존 정기 업데이트는 창과 독립적으로 동작한다. 콘솔 Enter와 `--once`는 적용까지 진행한다. 서울 DEV 설치본에는 이 메뉴가 없다.

작업본의 [업데이트 확인 주기](docs/work/023-agent-release.md#상태-보고와-정기-정책-조회-분리)는 DEV·내부 QA 15분, 일반용은 등록 직후와 마지막 정상 확인부터 24시간이다. 일반용도 상태는 15분마다 보고한다. `.\scripts\verify-agent-update.ps1`로 DEV·일반용 임시 설치와 시간 경계를, `.\scripts\verify-deployments.ps1`로 QR 등록 직후 조회, 재로그인 시 상태 보고, 오프라인 기동과 보류 재시도를 확인한다. 서울 시험 PC는 기존 Updater를 사용한다.

**[관리형 Updater 교체](docs/work/023-agent-release.md#updater-자체-갱신과-실패-복구)** · 로컬 작업본에서 기존 감시 도구와 다른 버전으로 다시 설치할 때는 새 EXE 옆에 같은 이름의 `.exe.updates.json`이 필요하다. [패키지 생성](docs/work/023-agent-release.md#패키지-만들기) 시 `-PreviousPackage`에 현재 **Updater**와 일치하는 `.link`를 지정한다. 자동 배포는 계속 Agent만 바꾼다. 서울 DEV의 고정 다운로드와 실제 시작프로그램은 그대로다.

## 네 제품 원격 실행 검증

**[Windows 검수본과 앱 호환](docs/work/019-launcher-software.md#link-실행-후-런처-화면-전환)** · 서울 v7 Windows 검수에는 `target/release-019-v7-running/Uneekor-Link-Windows-019-v7-running.zip`을 사용한다. 기존 v7 지원 앱에서도 제품별 라이선스 조회와 게임 실행을 요청할 수 있다. v6 앱은 제품 조회까지 지원한다. 실기 비교 시 PC에서 장비를 새로고침하기 전에 휴대폰의 제품별 사유와 시각을 기록한다.

새 WPF가 Link로 시작한 게임의 주 창을 확인하면 로그인된 런처 웹이 해당 제품의 실행 중 화면으로 이동한다. 기존 커머셜 시작 알림을 처리하는 웹과 호환된다. 게임 종료 시 홈으로 복귀한다. 이미 열린 게임을 확인했거나 시작이 거절된 경우에는 현재 화면을 유지한다.

게임을 PC에서 닫은 뒤 기존 앱에서는 **Check software**를 누른다. 수정 WPF와 수정 앱을 함께 쓰면 PC 탭이 열려 있는 동안 게임 창과 런처 점유가 바뀔 때마다 [제품 상태를 다시 조회](docs/integration/mobile.md#이-pc의-소프트웨어)한다. 30초가 지나도 변경 신호를 받으며, 앱 복귀 시에도 새로 확인한다. 실행 성공 시각은 이력으로 남는다.

현재 WPF에는 [장비 상태 판정 수정](docs/work/019-launcher-software.md#장비-상태-판정-수정)이 포함돼 있다. PC 런처와 휴대폰에서 같은 오너 계정을 사용한다. PC에서 장비를 새로고침한 뒤 휴대폰에서 제품을 조회한다. 장비 연결이 끊기거나 대기 중 확인 정보가 만료되면 같은 순서로 다시 확인한다. 제품 조회로 센서를 켜지 않는다.

서울 실기에는 수정 ZIP의 Agent 0.19.2와 WPF, v7 지원 앱을 사용한다. 이전 019 ZIP은 v6까지 지원한다. 별도의 시험용 `shared-pc` 서버에서도 `LINK_GAME_START=1`을 설정하면 v7을 협상한다. 기본값은 비활성이다. `LINK_WINDOW_CONTROLS_ONLY=1`이면 v4만 사용한다. [격리 검증 절차](docs/legacy.md#pc-공유-wpf와-webview2-검증)에 따라 시험용 빌드를 만든 후 아래 명령으로 임시 DB와 모의 계정을 사용한다.

```powershell
node scripts/smoke-account.mjs --shared-pc --game-start
node scripts/smoke-account.mjs --shared-agent --game-start
node scripts/smoke-account.mjs --shared-wpf --auto-setup --game-start
```

모바일 **PC 탭**은 자체 HTTP 클라이언트로 버전을 협상한다. 등록된 Owner 단말에서 지원 목록과 최근 조회가 모두 유효할 때만 PC와 제품을 확인한 뒤 실행한다. 새 실행에는 새 조회가 필요하다. [실기 검수](docs/work/019-launcher-software.md#검수와-배포)에서 제품별로 앱의 결과와 실제 창을 대조한다. 별도 SDK 0.5.0을 쓸 때는 `devices()`를 먼저 호출해 구독 버전을 정하고 `startSoftware(deviceId, product, requestKey, controllerToken)`으로 요청한다.

**[020 모바일 작업본](docs/work/020-pc-readiness.md)** · `uneekor-mobileapp`의 `jongmin/new-app-test`에서 앱을 다시 열면 선택한 PC의 마지막 런처 조작이나 게임 실행 결과를 확인할 수 있다. 진행 중이거나 결과가 미확인인 명령은 같은 ID로 조회한다. 자동 제품 조회와 앱 재시작은 게임을 다시 실행하지 않는다. 제품 조회가 만료돼도 마지막 조작 결과와 PC가 확인한 시각은 구분해서 표시한다. 019 전달본과 서울 서버는 그대로다.

## 서울 019 배포 현황

**[개발 문서](https://d22om9ns9k2910.cloudfront.net/)** · [시스템 구조](https://d22om9ns9k2910.cloudfront.net/flows.html) · [Swagger](https://d22om9ns9k2910.cloudfront.net/http.html) · [WebSocket](https://d22om9ns9k2910.cloudfront.net/websocket.html) · [인계 현황](docs/handoff.md)

문서 사이트는 지정 공인 IP에서만 열린다. [시작하기](docs/integration/README.md), [모바일 연동](docs/integration/mobile.md), [Windows 연동](docs/integration/launcher.md), [OpenAPI 1.9.0](docs/api/openapi.yaml), [WebSocket](docs/api/websocket.md)에서 v4~v7의 명령 5·6·7·11종과 필요한 권한을 확인한다.

**[v7 전달 파일](docs/work/019-launcher-software.md#v7-전달-파일)** · `target/release-019-v7/dist/UneekorLinkAgent.exe`는 Windows x64 Release 단일 파일이다. 최신 [Windows 수정 ZIP](docs/work/019-launcher-software.md#기존-앱-호환과-게임-종료-후-갱신)에는 Agent, 키를 제외한 연동용 WPF Debug, 문서와 설치 안내를 담았다. 기존 v6용 WPF를 쓰는 PC는 Agent와 WPF를 함께 갱신해야 게임 실행이 가능하다. `Uneekor-Link-Mobile-019-v7.zip`은 연동 문서와 기능 목록이다.

**[019 2차 제품 조회](docs/work/019-launcher-software.md#2차-구현과-격리-검증)** · 앱의 **PC 탭**에서 선택한 PC의 GameDay, VIEW, Refine+, AIMY 사용권과 실행 조건을 확인한다. 휴대폰과 실행 중인 런처에 같은 계정으로 로그인한다. SDK에서는 등록된 Owner·승인된 Member 단말에서 `softwareStatus(deviceId, requestKey, controllerToken)`을 호출한 뒤 같은 단말의 `command(id, controllerToken)`으로 [제품별 결과](docs/integration/mobile.md#이-pc의-소프트웨어)를 읽는다. 결과는 접수 후 최대 30초만 유효하다. 조회만으로 게임을 실행하지 않는다.

**[019 1차 런처 종료](docs/work/019-launcher-software.md#1차-구현과-격리-검증)** · 지원하는 PC의 Owner가 종료를 확인하면 `exitLauncher(deviceId, requestKey, controllerToken)`를 호출한다. Agent는 런처 프로세스가 실제로 끝난 뒤에도 온라인이다. 다시 열려면 **Show**를 누른다. [앱의 표시 조건과 오류별 안내](docs/integration/mobile.md#런처-종료와-다시-열기)와 [Windows 격리 검증](docs/legacy.md#pc-공유-wpf와-webview2-검증)을 참고한다. 버전을 생략한 앱과 기존 v4 Agent는 5종을 유지한다.

**018 1~3차** · 서울에서는 신청 취소·나가기, PC 등록 해제와 휴대폰 목록을 지원한다. [클라이언트 소스](packages/mobile-client/src/index.ts)와 [개발 명세](docs/api/openapi.yaml)에 다음 동작이 추가됐다.

- [본인 신청 취소와 나가기](docs/integration/mobile.md#본인-신청-취소와-나가기)는 `decideAccess(id, decision, controllerToken)`에 신청 ID와 `withdraw` 또는 `leave`를 전달한다.
- [Owner의 PC 등록 해제](docs/integration/mobile.md#owner의-pc-등록-해제)는 `previewUnlink(deviceId, controllerToken)`으로 영향 범위를 확인하고 사용자가 동의하면 `unlinkDevice(deviceId, confirmationId, controllerToken)`을 호출한다. 오프라인 PC도 가능하다. [재등록](docs/integration/launcher.md#등록-해제-후-재등록)은 Agent 0.18.0 이상과 새 QR을 사용한다. 같은 설치에서 새 PC ID를 받고 이전 권한과 명령은 승계하지 않는다.
- [휴대폰 관리와 이메일 OTP](docs/integration/mobile.md#휴대폰-관리와-이메일-otp)는 `controllers(controllerToken?)`에서 현재 등록을 확인한다. 기존 단말은 원래 자격으로 조회해 `current_id`를 확인한 뒤 PC 목록을 다시 읽는다. 서울에서는 `otp_available=false`이므로 변경 메뉴를 숨긴다. 격리 시험에서만 `requestControllerChallenge`로 추가·교체·해제를 선택하고 새 자격을 임시 보관한 뒤 `confirmControllerChallenge`로 확정한다. 응답 유실은 `controllerChallenge`, 취소는 `cancelControllerChallenge`를 사용한다. 첫 QR 미리보기의 세 번째 인자로 단말 이름을 지정할 수 있다.

**3차 시험은 임시 DB와 모의 발송기를 사용한다.** [공유 PC 로컬 검증](docs/legacy.md#pc-공유-로컬-검증)의 빌드와 TLS 준비 후 `node scripts/smoke-account.mjs --controllers --auto-setup`으로 실행한다. 실계정 발송은 연결하지 않았다. 3차 서버는 공유 DB를 열 때 [계정·단말 분리와 설치 테이블 이전](docs/work/018-unlink.md#3차-구현과-검증)을 수행한다. 기존 환경을 점검할 때는 중지한 서버의 복제본을 별도 `LINK_SERVER_DB`로 지정한다. 이전된 DB는 017·018 2차 공유 서버로 열 수 없다.

## 일반 Debug와 실제 앱

1. **모바일 연결** · 019 검증 당시 `hj/new-app-test`의 앱 빌드 설정은 `EXPO_PUBLIC_LINK_API_ENDPOINT=https://54.180.163.150/shared`였다. 020은 `jongmin/new-app-test`에서 검수 대상 서버 주소를 확인한다. [모바일 연동](docs/integration/mobile.md)에 따라 회사 로그인 후 `GET /shared/v1/devices`에 `Link-Protocol: 6`을 보낸다. 응답에 `Link-Protocol: 7`이 있으면 목록을 7로 다시 읽고 `wss://54.180.163.150/shared/v1/app/events?version=7`로 구독한다. 응답 헤더가 없으면 6을 유지한다. 명령도 같은 버전을 쓴다. 직접 연동에는 별도 패키지가 필요 없다.
2. **런처 웹** · Git에서 Link 화면이 포함된 `uneekor-launcher-web`을 받고 팀의 개발용 `.env`를 준비한다. Node 24와 pnpm 10으로 처음에 `pnpm install`을 실행한다. 런처를 열기 전에 `pnpm dev --hostname localhost`를 실행하고 [Link 경로](http://localhost:3004/settings/link/)가 열리는지 확인한다. 테스트 중에는 개발 서버를 켜 둔다. QR은 로그인한 Windows 런처 안에서 발급한다.
3. **Windows 설치** · [Windows 연동](docs/integration/launcher.md)의 실행 조건을 확인한다. 전달 ZIP을 `uneekor-launcher-web`과 같은 상위 경로의 새 폴더에 풀고 `UneekorLinkAgent.exe` 0.19.2에서 압축을 푼 `launcher` 폴더를 선택해 설치한다. 일반 개발 빌드를 사용할 때는 `uneekor-launcher\Build\Debug` 폴더를 선택한다. 같은 Windows 사용자와 서울 주소로 재설치한 기존 PC는 등록과 키를 유지한다. 종료된 런처를 원격으로 열어야 하면 실행을 허용한다.
4. **첫 등록** · 선택한 폴더의 `UneekorLauncher.exe`를 시작하거나 완전히 종료한 뒤 다시 열어 로그인한다. **설정 → Uneekor Link → QR 코드 만들기**에서 발급한 QR을 실제 제어할 휴대폰으로 스캔해 신청한다. PC에서 이름과 마스킹된 신청자를 대조해 승인한다. 앱에 `role: owner`와 `online: true`가 보이면 [공동 검수표](docs/integration/README.md#공동-검수표)에 따라 명령과 권한을 확인한다.

서울은 유동 IP다. 주소·인증서·`/shared/healthz` 204를 먼저 대조한다. 앱과 Agent는 각각 HTTPS와 WSS로 서울에 연결하고, PC에서는 Agent와 런처가 사용자별 Named Pipe로 통신한다. 서울 서버는 회사 `POST /v2/accounts/info`로 앱 액세스 토큰과 단말을 확인한다. 갱신 토큰은 앱에서만 처리한다. 설치 자격과 실제 QR은 로그·Git·채팅에 기록하지 않는다.

## 025 런처 첫 실행과 게임 설치 서비스

**사내 검수용 3.0.4**는 런처 첫 실행에서 서비스가 없을 때만 등록을 제안한다. 한 번 승인하면 기존 Owner의 [VIEW 설치·Refine+ 업데이트](docs/work/025-game-download.md#런처-304-첫-실행과-서비스-등록)에 추가 승인이 없어야 한다. QR 등록은 별개다. 등록한 PC에서는 실행 폴더 전체와 서비스, 계정 및 수신 파일을 유지한다.

**로컬 Debug x64** · 이 PC의 인접 [런처 솔루션](../uneekor-launcher/UneekorLauncher.sln)을 일반 권한으로 열고 기존 런처를 트레이에서 종료한 뒤 F5로 실행한다. [Debug 빌드 설정](windows/GameService/Client/Debug.props)이 서비스와 호환 Agent를 함께 빌드한다. 기존에 승인한 폴더가 `Build\GameService025`이면 [실행 경로 검사](windows/GameService/Client/Debug/DebugGameStartup.cs) 후 해당 런처에 실행을 넘긴다. 이때 새 Debug 코드의 중단점은 시작 단계까지만 동작한다. [등록 경로별 차이](docs/work/025-game-download.md#로컬-debug-x64에서-실행)를 확인한다.

[네 제품 다운로드](docs/api/game-download.md#제품별-다운로드)의 `start`는 파일만 받는다. 최초 설정을 마친 PC에서만 VIEW `setup`과 Refine+ `update`가 설치를 요청한다. 설치 완료와 게임 실행 가능 여부는 따로 확인한다.

모바일 `hj/new-app-test` 작업본에서는 Agent에서 PC를 고르고 **다운로드 및 설치**를 연다. PC 상세의 소프트웨어 목록에서도 같은 작업을 할 수 있다. [수정한 런처와 서비스](docs/work/025-game-download.md#view-설치-판정-대조)에서는 설치를 마친 VIEW를 제거한 뒤에도 PC가 해당 버전의 새 설치를 허용하면 **지금 설치**가 활성화된다. 파일만 받은 상태에서 원격 설치 허가가 없으면 [설치 버튼이 비활성화된다](docs/work/025-game-download.md#모바일-설치-버튼-확인).

**Link WPF 작업본**에서는 장비를 선택하거나 연결하지 않아도 [현재 PC에 활성화된 라이선스](docs/work/025-game-download.md#장비-없이-다운로드-가능-여부-확인)로 설치·업데이트·최신 상태를 조회할 수 있다. 게임 실행 시에는 기존 장비 검사를 거친다. AppTeam PC의 12월 24일 오후 승인본에 반영했다.

**등록된 검수 PC에서 빌드 교체** · [승인본 갱신 절차](docs/work/025-game-download.md#승인본-갱신과-복구)에 따라 `-StageOnly`로 별도 빌드한다. 새 빌드를 기존 등록 경로에 적용할 때만 이전 등록 파일의 SHA-256과 같은 Windows 사용자의 관리자 승인이 필요하다. 일반 실행과 기존 QR 등록, 이전 설치 기록은 유지한다.

**서비스 단독 검사**는 Windows x64의 일반 권한 콘솔에서 실행한다. 테스트가 서비스와 지문을 빌드한다. 인접 런처나 기존 `target` 폴더는 필요 없다. 서비스 등록과 실제 설치는 수행하지 않는다.

```powershell
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false
```

[최초 빌드와 WPF 대조](docs/work/025-game-download.md#서비스-빌드와-검사)

## 내부 개발과 운영

### 기존 앱 작업본

자체 HTTP 클라이언트를 쓰는 019·020 PC 탭에서는 이 절차를 생략한다. 이전 Dev 화면 작업본은 [TypeScript 클라이언트 0.5.0](packages/mobile-client/package.json)을 로컬 파일 의존성으로 사용한다. `vendor/uneekor-link-client-0.5.0.tgz`와 잠금 파일이 있으면 앱 저장소에서 `npm ci`로 설치한다. 패키지를 다시 만들 때만 Link 루트에서 다음을 실행한다.

```powershell
npm pack ./packages/mobile-client --ignore-scripts --pack-destination ../uneekor-mobileapp/vendor
Set-Location ../uneekor-mobileapp
npm install ./vendor/uneekor-link-client-0.5.0.tgz
npm ls @uneekor/link-client
```

네이티브 개발 빌드에 `EXPO_PUBLIC_LINK_ORIGIN=https://54.180.163.150/shared`를 설정한다. `createSharedAccountClient`는 경로 없는 HTTPS 원점을 받아 `/shared`를 붙인다. 회사 로그인 후 **설정 → Uneekor Link (Dev) → 서버 연결**을 연다.

### 런처와 PC 설치 자격

Debug 런처는 WebView2와 `http://localhost:3004/settings/link/`를 사용한다. 런처 웹은 `advanced / linkSettings` 브리지로 `ownerUid`, `viewId`, `operation`을 전달한다. 별도 개발 프로필에서는 런처와 Agent의 `UNEEKOR_LINK_AGENT_CONFIG`가 같아야 한다.

017부터 신규 설치는 Windows 사용자별 키를 만들고 런처가 첫 Owner를 승인할 때 서버에 등록한다. [첫 등록과 재설치](docs/integration/launcher.md)를 따른다. 기존 인증이 있는 PC에 새 키를 발급하지 않는다.

아래는 서울 015 서버와 구버전 016을 사용하는 경우에만 필요한 내부 절차다. 서울 서버 관리자는 관리망에서 해당 호스트에 접속해 새 PC당 한 번만 내부 발급 API를 호출한다. 201 응답의 `agent_token`을 보안 채널로 해당 PC 담당자에게 전달한다. 실제 응답과 자격은 로그·공용 파일에 남기지 않는다.

```http
POST /v1/pc/enroll HTTP/1.1
Host: 127.0.0.1:8789
X-Forwarded-For: 127.0.0.1
Content-Type: application/json

{}
```

## Agent 빌드와 점검

Windows x64에서 .NET 8 Windows Desktop 대상 빌드를 지원하는 SDK와 형제 저장소 `uneekor-launcher`의 Link 소스가 필요하다. [Agent 프로젝트](windows/Agent/UneekorLinkAgent.csproj)가 WPF와 공유하는 통신·실행 기록·상태 코드를 함께 컴파일한다.

```powershell
dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -p:SeoulRelease=true --artifacts-path target/start-019-3/release -o target/start-019-3/dist
Get-ChildItem -LiteralPath target/start-019-3/dist -Force
Get-FileHash -LiteralPath target/start-019-3/dist/UneekorLinkAgent.exe -Algorithm SHA256
```

위 명령은 서울 주소를 사용하는 작업본 0.19.2를 기존 019 전달본과 다른 경로에 만든다. [격리 시험](docs/legacy.md#pc-공유-wpf와-webview2-검증)에서는 시험용 설정을 사용한다. 출력 폴더에는 EXE만 남아야 한다. 초기 설정을 마친 PC에서 [읽기 전용 점검](docs/integration/launcher.md#연결-점검)을 실행한다. [서울 주소](windows/Agent/SeoulSetup.cs)가 바뀌면 이전 자격의 서버 바인딩과 인증서를 먼저 확인한다. 설치 파일과 앱을 새 주소로 검증하기 전에는 기존 설정을 고치지 않는다.

### Agent 교체와 복구 시험

Windows PowerShell에서 .NET 8 Windows Desktop과 Node 24로 [격리 검사](docs/work/023-auto-update.md#1단계-임시-프로필-교체와-복구)를 실행한다. `target/qa-023-update/`의 Agent 교체 검사와 `target/qa-023-updater/`의 관리형 Updater 교체 검사를 포함한다. 후자만 실행하려면 `node scripts/verify-updater.mjs`를 사용한다. 시험 키와 임시 프로필의 시작프로그램 바로가기를 사용하며 실제 Agent 설치·자동 시작·서버 연결은 수행하지 않는다.

```powershell
.\scripts\verify-agent-update.ps1
```

[로컬 계정 시험 환경](docs/legacy.md#pc-공유-로컬-검증)을 준비한 뒤 아래 명령을 실행한다. `target/qa-023-connection/`에 루프백 전용 Agent 두 버전과 모의 런처를 빌드한다. 임시 프로필에서 [기존 설치 전환 검사](docs/work/023-auto-update.md#기존-설치-전환-검사)와 [교체 후 연결 복구](docs/work/023-auto-update.md#실제-agent의-준비와-연결-복구)를 실행해 설정·키·서버 등록, 승인 응답 유실과 해제, 명령 결과 재보고를 확인한다.

`-Connection`은 기존 버전 A와 후보 B를 사용한다. 루프백 HTTPS와 일회용 서명으로 시험하며 실제 설치본·Windows 시작 프로그램·네트워크 설정은 변경하지 않는다.

| 검증 범위 | 확인할 동작 |
| --- | --- |
| [배포 명세](docs/work/023-auto-update.md#배포-명세와-후보-다운로드)와 [중복 실행](docs/work/023-auto-update.md#시험-도구-재시작과-중복-실행) | 손상·만료·이전 정책을 거부한다. 중단한 다운로드를 이어받고 도구를 중복 실행해도 B는 한 번만 기동한다. |
| [로그인 직후 기동](docs/work/023-auto-update.md#로그인-직후-agent-기동)과 [재시도](docs/work/023-auto-update.md#정책-조회와-다운로드-재시도) | 기존 PC ID로 다시 연결한다. 로그인·망 복구 직후와 이후 15분마다 정책을 조회한다. 전송 중단 후 1분, 5분, 이후 15분씩 기다린다. |
| [중지와 목표 변경](docs/work/023-auto-update.md#다운로드-중지와-목표-변경)과 [저장 직후 재시작](docs/work/023-auto-update.md#정책-저장-직후-도구-재시작) | 이전 후보와 재시도를 폐기한다. 더 높은 순번으로 재배포되면 처음부터 받는다. |
| [후보 잠금](docs/work/023-auto-update.md#후보-파일-잠금과-복구), 정책 [저장](docs/work/023-auto-update.md#정책-파일-잠금과-저장-복구)·[읽기 실패](docs/work/023-auto-update.md#정책-파일-읽기-실패와-복구) | 기존 A를 유지하고 B 적용을 막는다. 잠금이 풀리면 새 응답과 저장한 순번을 대조한다. |
| [잠금 중 중지](docs/work/023-auto-update.md#잠금-중-처음-받은-중지와-목표-변경)와 [기록 교체 실패](docs/work/023-auto-update.md#중지와-목표-변경-기록의-교체-실패) | 서명된 철회 기록으로 재시작 후에도 이전 B의 명세·파일 요청을 차단한다. |
| [사용 중 보류](docs/work/023-auto-update.md#사용-중-교체-보류)와 [교체 예약](docs/work/023-auto-update.md#명령과-agent-교체-예약) | 타석 사용 여부가 불분명하거나 명령·결과 처리가 남으면 교체를 보류한다. 예약 중에는 새 요청을 거절하고 기존 키의 결과를 복구한다. |
| [응답 유실](docs/work/023-auto-update.md#예약-응답-유실과-도구-중단)과 [서버 재시작](docs/work/023-auto-update.md#서버-재시작-후-b-확정-전-명령-접수) | A의 종료 확인 전에는 A를 복구한다. 확인 후에는 원래 차단 기한을 복원한다. B가 온라인이어도 확정 대기 중에는 새 명령을 거절한다. |

```powershell
cargo build --workspace --locked
.\scripts\verify-agent-update.ps1 -Connection
```

위 빌드를 재사용할 때 `--commands`는 명령 경합과 교체 예약 복구를, `--activity`는 사용 중 보류와 정상 교체, 로그인과 명령 복구를 검사한다. 파일 잠금과 다운로드 재시도 등 전체 회귀 검사는 위 명령에 포함된다.

```powershell
$savedArtifacts = $env:LINK_TEST_ARTIFACTS
try {
    $env:LINK_TEST_ARTIFACTS = (Resolve-Path 'target/qa-023-connection').Path
    node scripts/smoke-account.mjs --shared-agent --update --commands
    node scripts/smoke-account.mjs --shared-agent --update --activity
} finally { $env:LINK_TEST_ARTIFACTS = $savedArtifacts }
```

## 개발과 검증

- [공유 PC 모의 시험](docs/legacy.md#pc-공유-로컬-검증)에는 OpenSSL 3, Caddy와 `scripts/account-qr` 의존성이 필요하다. 임시 계정과 로컬 DB를 사용한다.
- 실제 앱 PC 탭은 자체 HTTP 클라이언트를 쓴다. [별도 SDK](packages/mobile-client/src/index.ts)는 `tsc --project packages/mobile-client/tsconfig.json`으로 검사한다.
- [024 리포트 문장 해석](docs/work/024-assistant.md#로컬에서-문장-검증)은 `cargo run --locked -q -p link-server --example assistant`로 직접 입력해 본다. 서버 연결이나 로그인 없이 조건만 출력한다.
- [API 문서](docs/api/README.md#로컬-미리보기)는 Node 24와 Python 3.11 이상에서 `npm test --prefix scripts/api-docs`로 검사한다. 인자 없는 `node scripts/api-docs/publish.mjs`는 로컬 빌드만 한다.
- [변경별 검증 가이드](.agents/skills/link-conventions/references/testing.md)에서 모듈별 의존성과 실기 기준을 확인한다.

| 대상 | 확인 방법 |
| --- | --- |
| 문서 | Node 24와 Python 3.11 이상에서 [로컬 빌드·검증](docs/api/README.md) 후 [AWS 게시·복구 절차](deploy/docs/README.md)를 따른다. |
| 서버·SDK | [프로젝트 작업 규약](AGENTS.md)과 [검증 가이드](.agents/skills/link-conventions/references/testing.md)를 따른다. [격리된 모의 계정 검증](docs/legacy.md#pc-공유-로컬-검증)은 공개 DB를 사용하지 않는다. |
| 실계정 | [015 R5 검증](docs/work/015-real-launcher.md#r5-두-실계정-검증-결과)은 서울의 동일 바이너리와 격리 DB에서 수행했다. 기존 프로필 전용 [재현 절차](docs/work/015-real-launcher.md#r5-두-실계정-검증-순서)는 공개 PC가 미등록인 동안만 사용한다. |
| 모바일 실기 | 기존 등록을 유지하고 새 검수 PC의 첫 Owner 신청은 실제 휴대폰으로 진행한다. [실기 검수](docs/work/015-real-launcher.md#이후-휴대폰-검수) 전에는 임시 SDK로 제어 단말을 등록하지 않는다. |
| 021 게임 상태 관찰 | Windows x64와 .NET 8 SDK 환경에서 게임을 열기 전에 `dotnet run --project windows/VerifyGames -- --watch 180`을 실행한다. [관찰과 로그 대조](docs/work/021-game-switching.md#읽기-전용-실기-검수)에 따라 게임 창과 런처 연결을 따로 기록한다. 도구는 게임을 조작하지 않는다. |

[제품 기획](docs/remote-control.md) · [개발과 인계](docs/workflow.md) · [작업 기록](docs/work/README.md) · [016 배포 기록](docs/work/016-developer-release.md) · [017 개발 과제](docs/work/017-developer-tools.md)

이전 `/pilot`, 시험 계정, USB와 로컬 실험은 [이전 시험 환경과 운영 기록](docs/legacy.md)에 분리했다.
