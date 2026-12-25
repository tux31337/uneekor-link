# Uneekor Link

휴대폰에서 등록한 Windows PC의 런처를 제어하고 장비와 게임 상태를 확인한다. 앱과 Agent는 Rust 서버의 `shared-pc` 모드에 연결한다. PC 안에서는 C# Agent와 WPF가 사용자별 Named Pipe로, WPF와 런처 웹은 WebView2로 통신한다.

**[② Power-U 리포트 중계](docs/work/report-relay.md)** · 계정 모드 전용이며 기본 비활성이다. 데이터만 일괄 접수한다. Rust 빌드 후 Node 24와 OpenSSL로 `node scripts/smoke-report.mjs`를 실행하면 임시 DB와 루프백 HTTPS 모의 계정·리포트 API로 검증한다. OpenSSL이 PATH에 없으면 `OPENSSL`에 실행 파일 경로를 지정한다. [모바일 사용 계약](docs/integration/mobile.md#power-u-리포트-중계)과 [필드 대조](docs/work/report-mapping.md)를 참고한다.

**[⑦ 선택 PC](docs/integration/mobile.md#계정별-선택-pc)** · [서울 DEV](docs/work/command-history.md#서울-dev-배포와-복구)와 로컬 서버, SDK에서 지원한다. 로그인 후 `devices()`와 구독의 `selected_device_id`를 사용한다. `selectDevice(deviceId)`로 저장하고 `selectedDevice()`로 조회하며 `clearSelectedDevice()`로 초기화한다. 오프라인이어도 선택은 유지되고 명령은 계속 대상 ID를 직접 받는다.

**[내 명령 이력](docs/integration/mobile.md)** · SDK에서 `devices()`로 버전을 확인한 뒤 `commandHistory()`로 첫 페이지를 읽는다. `next_cursor`가 있으면 `commandHistory({ cursor: next_cursor })`로 이전 기록을 이어서 조회한다. 기본 20건, 최대 100건이며 실시간 구독은 기존 최근 20건을 유지한다.

[인계와 다음 작업](docs/handoff.md#다음-단계) · [제품 기준](docs/remote-control.md) · [작업별 기록](docs/work/README.md) · [개발 규약](AGENTS.md)

| 하려는 일 | 시작할 곳 |
| --- | --- |
| 앱이나 런처 연결 | [처음 연결하기](#일반-debug와-실제-앱) · [모바일](docs/integration/mobile.md) · [Windows](docs/integration/launcher.md) · [공동 검수표](docs/integration/README.md#공동-검수표) |
| 로컬 개발 | [빌드와 검증](#개발과-검증) · [서버와 SDK](docs/legacy.md#pc-공유-로컬-검증) · [Agent](#agent-빌드와-점검) |
| 서울 DEV 운영 | [관리자 웹](#서울-개발용-관리자-페이지) · [Agent 배포와 복구](#agent-배포와-관리자-페이지) |
| 게임 제어 | [019 원격 실행](#네-제품-원격-실행-검증) · [025 다운로드와 설치](#025-런처-첫-실행과-게임-설치-서비스) |
| 구조와 API 확인 | [오프라인 구조도](docs/architecture.html) · [HTTP](docs/api/openapi.yaml) · [WebSocket](docs/api/websocket.md) · [사내 문서 사이트](https://d22om9ns9k2910.cloudfront.net/) |

구조도는 HTML을 열어 브라우저의 인쇄 메뉴에서 PDF로 저장할 수 있다. [편집 기준](.agents/skills/link-architecture/SKILL.md)과 [문서 게시 절차](deploy/docs/README.md)를 참고한다. 사내 사이트는 허용된 공인 IP에서만 열린다.

## 개발과 검증

저장소 루트에서 실행한다. Windows는 Rust stable MSVC와 Visual Studio C++ 빌드 도구, Node.js 24 이상을 사용한다. 서버 빌드 후 스모크 검사는 `target/debug`의 실행 파일을 사용한다.

```powershell
cargo build --workspace --locked
cargo test --workspace --locked
node scripts/smoke.mjs
```

- [공유 PC 모의 시험](docs/legacy.md#pc-공유-로컬-검증)에는 OpenSSL 3, Caddy와 `scripts/account-qr` 의존성이 필요하다. 임시 계정과 로컬 DB를 사용한다.
- 실제 앱 PC 탭은 자체 HTTP 클라이언트를 쓴다. [별도 SDK](packages/mobile-client/src/index.ts)는 `tsc --project packages/mobile-client/tsconfig.json`으로 검사한다.
- [024 리포트 문장 해석](docs/work/024-assistant.md#로컬에서-문장-검증)은 `cargo run --locked -q -p link-server --example assistant`로 직접 입력해 본다. 서버 연결이나 로그인 없이 조건만 출력한다.
- [API 문서](docs/api/README.md#로컬-미리보기)는 Node 24와 Python 3.11 이상에서 `npm test --prefix scripts/api-docs`로 검사한다. 인자 없는 `node scripts/api-docs/publish.mjs`는 로컬 빌드만 한다.
- [변경별 검증 가이드](.agents/skills/link-conventions/references/testing.md)에서 모듈별 의존성과 실기 기준을 확인한다.

## 일반 Debug와 실제 앱

서울 DEV의 주소는 유동적이다. 접속 전 주소와 인증서, `/shared/healthz` 응답 204를 확인한다. 설치 자격과 QR, 로그인 토큰을 로그나 저장소에 남기지 않는다.

1. **런처 웹**을 인접 `uneekor-launcher-web`의 Link 설정 화면이 있는 작업본(`jm/link-test` 등)에서 준비한다. 팀 개발용 `.env`와 Node 24, pnpm 10으로 `pnpm install` 후 `pnpm dev --hostname localhost`를 실행한다. [설정 화면](http://localhost:3004/settings/link/)이 열리면 검수 중 서버를 유지한다.
2. **Windows**에서 [DEV 설치 안내](https://54.180.163.150/shared/download/dev/)를 따른다. 일반 Debug 경로는 `uneekor-launcher\Build\Debug`다. 기존 PC는 같은 Windows 사용자·서버·런처로 등록과 키를 유지한다. [019 현장 ZIP](docs/work/019-qa-prep.md#검수본과-확인-결과)은 동봉된 0.19.2와 `launcher` 폴더를 사용한다. 기존 검수본을 덮어쓰지 않는다.
3. **모바일**의 `EXPO_PUBLIC_LINK_API_ENDPOINT`에 `/shared`까지 포함한 검수 주소를 지정한다. [회사 로그인과 첫 요청](docs/integration/mobile.md#로그인과-첫-요청)에서 목록을 v6으로 조회한다. 응답이 v7일 때만 v7로 다시 조회하고 같은 버전으로 구독·명령을 보낸다.
4. **첫 등록**은 로그인한 Windows 런처의 **설정 → Uneekor Link → QR 코드 만들기**에서 시작한다. 실제 제어할 폰으로 스캔하고 PC에서 신청자를 확인해 승인한다. 앱에서 `role: owner`와 `online: true`를 확인한다. [해제·재등록과 휴대폰 관리](docs/work/018-unlink.md)는 별도 절차다.

## 네 제품 원격 실행 검증

[서울 019 v7](docs/work/019-launcher-software.md#서울-v7-배포-결과)에서는 등록된 Owner 단말로 GameDay·VIEW·Refine+·AIMY를 실행한다. [PC별 지원 목록과 30초 이내의 유효한 제품 조회](docs/integration/mobile.md#게임-실행-v7-api)가 필요하다. 실행 후에는 다시 조회한다.

[격리 WPF 준비](docs/legacy.md#pc-공유-wpf와-webview2-검증) 후 대상에 맞는 시험을 실행한다. 시험 서버의 `LINK_GAME_START=1`은 v7, `LINK_WINDOW_CONTROLS_ONLY=1`은 v4 전용이다.

```powershell
node scripts/smoke-account.mjs --shared-pc --game-start
node scripts/smoke-account.mjs --shared-agent --game-start
node scripts/smoke-account.mjs --shared-wpf --auto-setup --game-start
```

실기에서는 [장비·창·포커스 검수표](docs/work/019-qa-prep.md#12월-21일-현장-기록), [앱 복구](docs/work/020-pc-readiness.md), [종료 관찰](docs/work/021-game-switching.md#읽기-전용-실기-검수)을 따른다.

## Agent 빌드와 점검

Windows x64와 .NET 8 Windows Desktop 대상 SDK에서 [Agent](windows/Agent/UneekorLinkAgent.csproj)를 단독 빌드할 수 있다. 아래는 019 호환 EXE를 만드는 명령이다. [관리형 DEV 패키지](docs/work/023-agent-release.md#패키지-만들기)와 구분한다.

```powershell
dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -p:SeoulRelease=true --artifacts-path target/start-019-3/release -o target/start-019-3/dist
Get-ChildItem -LiteralPath target/start-019-3/dist -Force
Get-FileHash -LiteralPath target/start-019-3/dist/UneekorLinkAgent.exe -Algorithm SHA256
```

출력은 EXE 한 개다. 설치 후 [읽기 전용 연결 점검](docs/integration/launcher.md#연결-점검)을 사용한다.

## 서울 개발용 관리자 페이지

사무실이나 지정 배포 PC의 허용망에서 [Admin](https://54.180.163.150/admin/)을 연다. 일반·조회 관리자는 비밀번호, 최고 관리자는 비밀번호와 인증 앱을 사용한다. 로그인은 최대 12시간 유지된다. 사용 후 **나가기**를 누른다.

[계정과 허용망](docs/work/023-admin-web.md#접속-주소와-허용망) · [실제 요청 대조](docs/work/023-seoul-admin.md#다음-작업) · [개발자 등록 관리](docs/work/023-developer-reset.md)

### 로컬 관리자 페이지

[로컬 환경](docs/legacy.md#pc-공유-로컬-검증)을 준비하고 아래에서 한 가지를 선택한다. 미리보기에서는 터미널에 나온 루프백 주소와 임시 키를 사용한다. Enter로 종료하면 시험 DB와 키가 정리된다.

| 시험 | 실행 |
| --- | --- |
| [서울 웹 모의 검사](docs/work/023-admin-web.md#현재-설정과-진단-경로) | `node scripts/smoke-account.mjs --seoul-admin` 후 `.\scripts\verify-admin-access.ps1` |
| [요청 이력과 초기화](docs/work/023-link-admin.md#로컬-시험-실행) | `node scripts/smoke-account.mjs --shared-pc --admin-preview --game-start` |
| [가상 PC와 Member](docs/work/023-link-admin.md#3차-가상-pc-등록과-열기) | `node scripts/smoke-account.mjs --virtual-pc --admin-preview` |

## Agent 배포와 관리자 페이지

[DEV 고정 다운로드](https://54.180.163.150/shared/download/dev/)는 0.23.0이다. **Agent 배포**에서 목표와 실행 버전, 최근 보고, 정상 확인 건수를 비교한다. [검수 PC의 버전과 복구 순서](docs/work/023-agent-release.md#재개-순서)를 먼저 확인한다. QA·일반 배포는 열지 않았다.

### Agent 교체와 복구 시험

임시 프로필에서 아래 검사를 각각 실행한다. 연결·배포 시험에는 [공유 PC 의존성](docs/legacy.md#pc-공유-로컬-검증)이 필요하다.

- [교체와 롤백](docs/work/023-auto-update.md#1단계-임시-프로필-교체와-복구) `.\scripts\verify-agent-update.ps1`
- [연결과 명령 복구](docs/work/023-auto-update.md#실제-agent의-준비와-연결-복구) `.\scripts\verify-agent-update.ps1 -Connection`
- [격리 관리자 배포와 장애 재현](docs/work/023-agent-deployments.md#격리-시험) `.\scripts\verify-deployments.ps1`

## 025 런처 첫 실행과 게임 설치 서비스

**2026-12-25 서울 DEV** · [Link Owner와 런처 계정 분리](docs/work/025-game-download.md#link-owner와-런처-계정-분리)에 `LINK_MANAGEMENT_POLICY=ApprovedOwner`를 적용했다. 별도 시험은 격리 `shared-pc`의 서버 프로세스에서만 설정한다. 기존 다운로드·설치 기능 설정은 그대로 둔다. QR로 Owner 등록을 마친 뒤 로그인 계정이 다르면 해당 PC의 **Settings → Uneekor Link → 원격 관리 승인**을 선택한다. 이미 등록된 PC도 같은 화면에서 승인·회수한다. 같은 계정에는 추가 절차가 없다.

`LINK_MANAGEMENT_POLICY=StrictAccountMatch`로 바꾸거나 변수를 제거하고 서버를 다시 시작하면 저장된 다른 계정의 승인은 효력이 없다. 등록이나 DB를 초기화할 필요가 없다. [격리 검사](docs/work/025-game-download.md#원격-관리-검증)는 개발 서버와 실사용 PC에 연결하지 않는다.

**검수 PC에서 런처를 끈 뒤 다시 열기** · [025 상주 Agent](docs/work/025-game-download.md#025-상주-agent)는 등록된 일반 Windows 사용자의 로그인 세션에서 실행한다. `Build\GameService025` 검수본과 서울 DEV 프로필의 `AllowLaunch=true`가 필요하다. AppTeam PC에는 적용되어 있다. 상태 확인은 언제든 가능하다. 켜기와 끄기는 전송·설치가 끝나고 런처를 정상 종료한 뒤에만 실행한다.

| 동작 | Link 저장소에서 실행할 명령 |
| --- | --- |
| 현재 상태 확인 | `.\scripts\game-install\set-resident-agent.ps1 -Action Status` |
| 상주 설정 | `.\scripts\game-install\set-resident-agent.ps1 -Action Enable` |
| 기존 Agent로 복귀 | `.\scripts\game-install\set-resident-agent.ps1 -Action Disable` |

모바일의 **Show**는 PC가 온라인이고 마지막 런처 계정의 현재 권한을 확인할 때만 새 런처를 연다. 명시적 로그아웃 후에는 PC에서 다시 로그인한다. Windows 로그인 전이나 전원이 꺼진 PC의 기동은 지원하지 않는다.

**사내 검수용 3.0.4**는 런처 첫 실행에서 서비스가 없을 때만 등록을 제안한다. 한 번 승인하면 기존 Owner의 [VIEW 설치·Refine+ 업데이트](docs/work/025-game-download.md#런처-304-첫-실행과-서비스-등록)에 추가 승인이 없어야 한다. QR 등록은 별개다. 등록한 PC에서는 실행 폴더 전체와 서비스, 계정 및 수신 파일을 유지한다.

**로컬 Debug x64** · 이 PC의 인접 [런처 솔루션](../uneekor-launcher/UneekorLauncher.sln)을 일반 권한으로 열고 기존 런처를 트레이에서 종료한 뒤 F5로 실행한다. [Debug 빌드 설정](windows/GameService/Client/Debug.props)이 서비스와 호환 Agent를 함께 빌드한다. 기존에 승인한 폴더가 `Build\GameService025`이면 [실행 경로 검사](windows/GameService/Client/Debug/DebugGameStartup.cs) 후 해당 런처에 실행을 넘긴다. 이때 새 Debug 코드의 중단점은 시작 단계까지만 동작한다. [등록 경로별 차이](docs/work/025-game-download.md#로컬-debug-x64에서-실행)를 확인한다.

[제품별 다운로드](docs/api/game-download.md#제품별-다운로드)의 `start`는 파일만 받는다. 서울 DEV에서 최초 설정과 사용권 확인을 마친 PC는 VIEW·GameDay·Refine 통합판 `setup`과 Refine+ `update`를 요청할 수 있다. 설치 완료와 게임 실행 가능 여부는 따로 확인한다.

**025 서울 DEV · AppTeam PC** · 앱·SDK와 Agent가 `Link-Product-Catalog: 1`을 보내면 새 WPF의 목록에 AIMY가 추가된다. [다섯 제품 격리 검증](docs/work/025-game-download.md#제품별-모바일-제어)은 임시 파일로 미설치·통합 전환·업데이트·최신과 설치 후 실행을 확인한다. AIMY는 파일만 받을 수 있다.

같은 Windows 사용자와 PC 등록에서 [런처 계정을 바꾼 경우](docs/work/025-game-download.md#계정-전환-후-파일-재사용) 현재 계정의 제품 목록을 다시 조회한 뒤 새 작업을 요청한다. 이전 계정이 받은 같은 배포의 완료 파일은 검증 후 재사용한다. 제품 사용권과 원격 관리 승인, 설치 허가는 새 요청에서 다시 확인한다. AppTeam PC 검수본에 적용했고 실제 계정 전환 검수는 별도 PC에서 진행한다.

**[Refine·Refine+ 2.4.3 신규 설치](docs/work/025-game-download.md#refine-통합판-신규-설치) · 서울 DEV와 AppTeam PC 검수용** · 검수 서버는 `LINK_GAME_DOWNLOAD=1`과 `LINK_REFINE_SETUP=1`, 앱·Agent는 [통합판 설치 요청](docs/api/game-download.md#refine-통합판-신규-설치)을 지원해야 한다. 기존 PC는 같은 Windows 사용자가 새 런처와 설치 서비스 갱신에 동의해야 한다. [서비스 갱신](docs/work/025-game-download.md#승인본-갱신과-복구) 후 Pixel QA의 **Agent → Downloads and installs**에서 확인한다. 같은 통합판을 쓰는 두 제품은 한 줄에 표시된다. C 드라이브에 36 GiB 이상을 확보하고 **Install Now**를 한 번만 선택한다.

**[GameDay 2026.11.9 신규 설치](docs/work/025-game-download.md#gameday-설치와-실행) · 서울 DEV와 AppTeam PC 검수용** · 검수 서버에서 `LINK_GAME_DOWNLOAD=1`과 `LINK_GAMEDAY_SETUP=1`을 함께 켜고 [설치 서비스와 호환 Agent를 갱신](docs/work/025-game-download.md#승인본-갱신과-복구)했다. 앱의 **지금 설치**는 기존 파일이 유효하면 재사용하고 설치 후 시작 조건을 새로 확인한다. **설치 후 실행**을 선택했다면 확인한 화면을 유지한다. 설치 후 장비·사용권·타석과 확장 디스플레이 조건을 통과하면 GameDay를 한 번 시작한다. 연결이 끊겨 자동 실행이 취소되면 같은 작업의 진행 화면에 안내한다. 재접속 후에는 [설치 결과와 실행 조건](docs/work/025-game-download.md#gameday-자동-설치-실기-결과)을 확인한다. 기존 다운로드 이력만으로 설치하거나 실행하지 않는다.

장비 없이 **설치 후 실행**을 시험할 때는 [가상 런치모니터와 확장 화면](docs/work/025-game-download.md#런치모니터와-듀얼-화면-모의-검증)을 사용한다. `check_starts.py --install-play`로 정상 완료 시 한 번만 실행하고 설치 중 앱의 연결이 끊기면 같은 작업만 복구하는지 확인한다. `--sync`를 추가하면 [앱과 런처 홈·설정의 진행률과 양방향 제어](docs/work/025-game-download.md#재접속과-양방향-제어-모의-검증)도 대조한다. 기존 게임 설치와 PC 화면 설정은 유지된다.

모바일 `hj/new-app-test` 작업본에서는 Agent에서 PC를 고르고 **다운로드 및 설치**를 연다. PC 상세의 소프트웨어 목록에서도 같은 작업을 할 수 있다. [수정한 런처와 서비스](docs/work/025-game-download.md#view-설치-판정-대조)에서는 설치를 마친 VIEW를 제거한 뒤에도 PC가 해당 버전의 새 설치를 허용하면 **지금 설치**가 활성화된다. 파일만 받은 상태에서 원격 설치 허가가 없으면 [설치 버튼이 비활성화된다](docs/work/025-game-download.md#모바일-설치-버튼-확인).

**Link WPF 작업본**에서는 장비를 선택하거나 연결하지 않아도 [현재 PC에 활성화된 라이선스](docs/work/025-game-download.md#장비-없이-다운로드-가능-여부-확인)로 설치·업데이트·최신 상태를 조회할 수 있다. 게임 실행 시에는 기존 장비 검사를 거친다. AppTeam PC의 12월 24일 오후 승인본에 반영했다.

**등록된 검수 PC에서 빌드 교체** · [승인본 갱신 절차](docs/work/025-game-download.md#승인본-갱신과-복구)에 따라 `-StageOnly`로 별도 빌드한다. 새 빌드를 기존 등록 경로에 적용할 때만 이전 등록 파일의 SHA-256과 같은 Windows 사용자의 관리자 승인이 필요하다. 일반 실행과 기존 QR 등록, 이전 설치 기록은 유지한다.

**서비스 단독 검사**는 Windows x64의 일반 권한 콘솔에서 실행한다. 테스트가 서비스와 지문을 빌드한다. 인접 런처나 기존 `target` 폴더는 필요 없다. 서비스 등록과 실제 설치는 수행하지 않는다.

```powershell
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false
```

[최초 빌드와 WPF 대조](docs/work/025-game-download.md#서비스-빌드와-검사) · [휴대폰과 PC 양방향 제어](docs/work/025-game-download.md#pc와-android-양방향-제어) · [격리 시험 명령](docs/work/025-game-download.md#격리-검증-명령)

## 내부 개발과 운영

[이전 앱 패키지와 016 설치 자격](docs/legacy.md#이전-앱과-016-설치-자격) · [이전 시험·운영 환경](docs/legacy.md) · [개발과 인계](docs/workflow.md)
