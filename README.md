# Uneekor Link

**[Agent P0](docs/work/023-agent-release.md)** · Windows x64 단일 설치본을 만들고 기존 관리자 로그인으로 등록·게시·배포한다. 적용한 서버의 일반 설치 안내는 `/shared/download/`, 최신 EXE는 `/shared/download/latest.exe`다. 개발용은 `/shared/download/dev/`로 구분한다. 서울 실서버에는 아직 적용하지 않았다.

[개발자 테스트와 재등록](docs/work/023-developer-reset.md) · 서울 개발 서버의 [Admin](https://54.180.163.150/admin/)에서 **등록 관리**를 연다. 일반·최고 관리자는 별도 UID 연결 없이 계정을 선택해 PC와 휴대폰 등록을 해제할 수 있다. 조회 관리자는 변경할 수 없다.

휴대폰에서 등록한 Windows PC의 런처를 제어하고 장비·제품 상태를 확인한다. [서울 개발 서버 019 v7](docs/work/019-launcher-software.md#서울-v7-배포-결과)에서는 등록된 Owner가 지원 PC에 [GameDay, VIEW, Refine+, AIMY 실행](docs/integration/mobile.md#게임-실행-v7-api)을 요청할 수 있다. [Pixel과 PC에서 네 제품의 실행 가능 여부](docs/work/019-launcher-software.md#pixel-제품-판정)를 대조했다. 실제 게임 창과 장비 연결 해제 검수는 남아 있다.

[팀 공유용 구조도](docs/architecture.html)는 브라우저에서 오프라인으로 열 수 있다. 서비스 개요부터 명령 처리, 권한, 연결 복구와 기술 선택까지 여섯 장으로 정리했다. 갱신할 때는 [구조도 스킬](.agents/skills/link-architecture/SKILL.md)을 사용한다.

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

## 개발과 검증

| 대상 | 확인 방법 |
| --- | --- |
| 문서 | Node 24와 Python 3.11 이상에서 [로컬 빌드·검증](docs/api/README.md) 후 [AWS 게시·복구 절차](deploy/docs/README.md)를 따른다. |
| 서버·SDK | [프로젝트 작업 규약](AGENTS.md)과 [검증 가이드](.agents/skills/link-conventions/references/testing.md)를 따른다. [격리된 모의 계정 검증](docs/legacy.md#pc-공유-로컬-검증)은 공개 DB를 사용하지 않는다. |
| 실계정 | [015 R5 검증](docs/work/015-real-launcher.md#r5-두-실계정-검증-결과)은 서울의 동일 바이너리와 격리 DB에서 수행했다. 기존 프로필 전용 [재현 절차](docs/work/015-real-launcher.md#r5-두-실계정-검증-순서)는 공개 PC가 미등록인 동안만 사용한다. |
| 모바일 실기 | 기존 등록을 유지하고 새 검수 PC의 첫 Owner 신청은 실제 휴대폰으로 진행한다. [실기 검수](docs/work/015-real-launcher.md#이후-휴대폰-검수) 전에는 임시 SDK로 제어 단말을 등록하지 않는다. |
| 021 게임 상태 관찰 | Windows x64와 .NET 8 SDK 환경에서 게임을 열기 전에 `dotnet run --project windows/VerifyGames -- --watch 180`을 실행한다. [관찰과 로그 대조](docs/work/021-game-switching.md#읽기-전용-실기-검수)에 따라 게임 창과 런처 연결을 따로 기록한다. 도구는 게임을 조작하지 않는다. |

[제품 기획](docs/remote-control.md) · [개발과 인계](docs/workflow.md) · [작업 기록](docs/work/README.md) · [016 배포 기록](docs/work/016-developer-release.md) · [017 개발 과제](docs/work/017-developer-tools.md)

이전 `/pilot`, 시험 계정, USB와 로컬 실험은 [이전 시험 환경과 운영 기록](docs/legacy.md)에 분리했다.
