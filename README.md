# Uneekor Link

**출시 전 개발본** · 휴대폰에서 등록한 Windows PC의 런처를 열고, 장비와 게임 상태를 확인하고, 제품을 실행하거나 설치한다.

**[한 파일로 보는 기능 안내](docs/features.html)** · [다운로드만 하거나 설치까지 진행하기](docs/features.html#downloads) · [기능별 사용 범위와 작업 기록](docs/work/README.md) · [다음에 추가할 기능](docs/work/next-features.md)

처음 사용하는 사람은 [PC 등록과 공유](docs/work/README.md#pc-등록과-공유)부터 읽는다. 제품별로 가능한 동작은 [게임 제어와 설치 범위](docs/remote-control.md#제품별-지원-범위), 사용자별 조건은 [권한 8개](docs/remote-control.md#기기-등록과-제어-권한), 통신 규격은 [원격 명령 15종과 호환성](docs/remote-control.md#버전별-원격-명령)에서 찾는다.

**[서울 통합 DEV · 2026-12-28](docs/work/028-unified-dev.md)** · `link-shared` 한 곳에서 PC·게임 제어, 권한 관리, 문장 해석, 대화 동기화와 휴대폰 간 리포트 요청을 처리한다. Pixel과 Windows는 같은 `/shared`에 연결한다. 관리자 웹은 같은 서버의 `/admin/`을 쓴다. 지정 계정은 사용자가 확인한 샷으로 Power-U를 만들고 본인 결과를 조회한다. [서울 서버는 샷 이미지·영상 첨부를 지원](docs/work/028-unified-dev.md#power-u-샷-첨부-배포)하며 기존 Link DEV 앱은 측정값만 보낸다.

| 하려는 일 | 시작할 곳 |
| --- | --- |
| 다음 작업 정하기 | [진행할 일과 검수 대기](docs/handoff.md#다음-단계) · [작업별 검증·복구 기록](docs/work/README.md) |
| 구조 이해하기 | [오프라인 구조도](docs/architecture.html) · [앱·Agent·런처 연결](docs/remote-control.md#pc-연결-방식) |
| 앱·PC 연결하기 | [사내 모바일 연동 가이드](https://d22om9ns9k2910.cloudfront.net/mobile.html) · [처음 연결하기](#일반-debug와-실제-앱) · [모바일](docs/integration/mobile.md) · [Windows](docs/integration/launcher.md) · [공동 검수표](docs/integration/README.md#공동-검수표) |
| 개발과 검증 | [빌드](#개발과-검증) · [Agent](#agent-빌드와-점검) · [게임 제어](#네-제품-원격-실행-검증) · [다운로드와 설치](#025-런처-첫-실행과-게임-설치-서비스) |
| 서버 운영 | [관리자 웹](#서울-개발용-관리자-페이지) · [Agent 배포와 복구](#agent-배포와-관리자-페이지) · [개발 문서 게시](docs/api/README.md#기존-사이트-갱신) |
| 계약 확인 | [HTTP](docs/api/openapi.yaml) · [WebSocket](docs/api/websocket.md) · [사내 문서 사이트](https://d22om9ns9k2910.cloudfront.net/) · [개발 규약](AGENTS.md) |

## 개발과 검증

저장소 루트에서 실행한다. Windows는 Rust stable MSVC와 Visual Studio C++ 빌드 도구, Node.js 24 이상을 사용한다. 서버 빌드 후 스모크 검사는 `target/debug`의 실행 파일을 사용한다.

```powershell
cargo build --workspace --locked
cargo test --workspace --locked
node scripts/smoke.mjs
```

- [공유 PC 모의 시험](docs/legacy.md#pc-공유-로컬-검증)에는 OpenSSL 3, Caddy와 `scripts/account-qr` 의존성이 필요하다. 임시 계정과 로컬 DB를 사용한다.
- 실제 앱의 [Agent 탭 PC 화면](docs/work/README.md#모바일-소스-위치)은 자체 HTTP 클라이언트를 쓴다. [별도 SDK](packages/mobile-client/src/index.ts)는 `tsc --project packages/mobile-client/tsconfig.json`으로 검사한다.
- [024 리포트 문장 해석](docs/work/024-assistant.md#로컬에서-문장-검증)은 `cargo run --locked -q -p link-server --example assistant`로 직접 입력해 본다. 서버 연결이나 로그인 없이 조건만 출력한다.
- [024 채팅에서 제품 제어](docs/integration/assistant.md#채팅에서-제품-제어)는 [서울 DEV 서버](docs/work/028-unified-dev.md#채팅-명령과-샷-조회-배포)에 반영했다. “게임데이 설치해줘”를 승인한 뒤 5분 안에 “켜줘”라고 하면 같은 제품의 실행 확인 카드가 열린다. 설치·업데이트·파일만 받기·실행·종료는 매번 확인한다. SDK는 `interpretWithSoftware`로 요청한다. 아래 로컬 API 준비 후 `node --test scripts/assistant-api.test.mjs scripts/assistant-chat.test.mjs`로 앱과 서버를 검사한다. 선택적 해석기는 `cargo test --locked -p link-server --test assistant optional_provider`로 모의 응답만 검사한다.
- [024 샷 조건 조회](docs/work/024-shot-query.md)는 서울 DEV에서 문장을 해석하고 앱에서 계정별 SQLite로 계산한다. `cargo run --locked -q -p link-server --example assistant -- --shots "최근 30일 드라이버 캐리가 가장 긴 샷 5개 보여줘"`로 JSON을 확인한다. [해석 API v2](docs/integration/assistant.md#샷-조건-조회-v2)는 기존 집계에 목록과 비율을 추가한다. 아래 로컬 해석 API와 같은 준비 후 `node --test scripts/shot-query.test.mjs scripts/shot-query-examples.test.mjs`로 SDK·메모리 SQLite와 [예제 40개](docs/integration/shot-query-examples.html)를 검증한다. 인접 앱 `jm/new-app-test`의 [로컬 커밋](docs/work/024-shot-query.md#모바일-채팅-연동)이 있으면 두 헤더와 앱 결과도 대조한다. 기존 설치본은 유지했다.
- [024 모바일 모의 조회](docs/work/024-assistant.md#모바일-모의-조회-결과)는 인접 모바일 앱의 의존성을 준비한 뒤 `node --test scripts/assistant-mobile.test.mjs ../uneekor-mobileapp/tests/practice-average.cjs`로 확인한다.
- [서울 DEV](docs/work/028-unified-dev.md#공통-빌드와-배포)는 로그인 Bearer와 `Client-Id`로 `POST /shared/v1/assistant`에 `message`와 `time_zone`을 보낸다. PC HTTP·소켓과 대화·리포트의 기준 주소는 같다. 실계정·실장비 연결 전에 [검증 순서](docs/work/028-unified-dev.md#검증-순서)를 확인한다.
- [024 로컬 날짜와 PC 문장](docs/integration/assistant.md#날짜와-pc-문장)은 “12월 20일 리포트”로 종류를 고르거나 “게임데이 켜줘”로 확인 카드를 연다. `node --test scripts/assistant-chat.test.mjs scripts/assistant-report.test.mjs`로 앱과 로컬 서버를 함께 확인한다. 임시 Android 에뮬레이터에서는 `node scripts/assistant-android.mjs --chat`으로 날짜 선택과 미등록 PC 안내를 확인한다. Link DEV는 서버의 동작 제안을 확인한 뒤 기존 PC 제어 권한과 명령 계약을 적용한다.
- [024 로컬 해석 API](docs/integration/assistant.md#자연어로-평균-조회)는 Node 24, OpenSSL 3, 인접 모바일 앱 의존성과 `cargo build --locked -p link-server`가 필요하다. `node --test scripts/assistant-api.test.mjs`로 모의 계정·앱 클라이언트·합성 SQLite를 확인한다. `LINK_ASSISTANT_LOCAL=1`을 지정하고 `node --test scripts/assistant-mobile.test.mjs`를 실행하면 325문장도 로컬 HTTP로 대조한다. [Agent의 리포트 선택](docs/integration/assistant.md#agent에서-리포트-종류-선택)은 “파워유리포트 생성해줘”로 세션을 고르고 “리포트 만들어줘”로 종류를 고른다. 평균은 클럽별로 각 지표의 유효 샷 1개부터 표시한다. 유효한 값이 없을 때 제공하는 **최근 30일로 보기**는 휴대폰에서만 다시 조회한다.
- [API 문서](docs/api/README.md#로컬-미리보기)는 Node 24와 Python 3.11 이상에서 `npm test --prefix scripts/api-docs`로 검사한다. 인자 없는 `node scripts/api-docs/publish.mjs`는 로컬 빌드만 한다.
- [변경별 검증 가이드](.agents/skills/link-conventions/references/testing.md)에서 모듈별 의존성과 실기 기준을 확인한다.

## 일반 Debug와 실제 앱

[공통 DEV 설치와 복구](docs/work/028-unified-dev.md)를 먼저 확인한다. `node scripts/game-install/android/build-dev.mjs`로 Android Release를 빌드한다. `Link DEV`는 번들과 서울 주소를 내장하므로 Metro가 필요 없다. 서울 주소와 인증서, `/shared/healthz` 응답 204를 확인한다. 아래는 소스에서 Debug로 연결할 때의 순서다.

두 계정으로 실기 검수를 할 때는 [accounts.example.txt](accounts.example.txt)를 루트의 `accounts.txt`로 복사한다. `[Owner]`에는 PC 소유자, `[Member]`에는 공유받는 사람의 검수용 이메일과 비밀번호를 입력한다. `accounts.txt`는 평문이며 Git에서 제외된다. 예시 파일에는 실제 값을 적지 않고 검수본에도 계정 파일을 넣지 않는다.

1. **런처 웹**을 인접 `uneekor-launcher-web`의 Link 설정 화면이 있는 작업본(`jm/link-test` 등)에서 준비한다. 팀 개발용 `.env`와 Node 24, pnpm 10으로 `pnpm install` 후 `pnpm dev --hostname localhost`를 실행한다. [설정 화면](http://localhost:3004/settings/link/)이 열리면 검수 중 서버를 유지한다.
2. **Windows**에서 [DEV 설치 안내](https://54.180.163.150/shared/download/dev/)를 따른다. 일반 Debug 경로는 `uneekor-launcher\Build\Debug`다. 기존 PC는 같은 Windows 사용자·서버·런처로 등록과 키를 유지한다. [019 현장 ZIP](docs/work/019-qa-prep.md#검수본과-확인-결과)은 동봉된 0.19.2와 `launcher` 폴더를 사용한다. 기존 검수본을 덮어쓰지 않는다.
3. **모바일**의 `EXPO_PUBLIC_LINK_API_ENDPOINT`에 `/shared`까지 포함한 검수 주소를 지정한다. [회사 로그인과 첫 요청](docs/integration/mobile.md#로그인과-첫-요청)에서 목록을 v6으로 조회한다. v8 앱은 `Link-Game-Stop: 8`을 함께 보내고 응답이 7 또는 8이면 해당 버전으로 목록을 다시 읽고 구독·명령을 보낸다.
4. **첫 등록**은 로그인한 Windows 런처의 **설정 → Uneekor Link → QR 코드 만들기**에서 시작한다. 실제 제어할 폰으로 스캔하고 PC에서 신청자를 확인해 승인한다. 앱에서 `role: owner`와 `online: true`를 확인한다. [해제·재등록과 휴대폰 관리](docs/work/018-unlink.md)는 별도 절차다.

## 네 제품 원격 실행 검증

GameDay·VIEW·Refine+·AIMY는 [v7에서 등록된 Owner](docs/integration/mobile.md#게임-실행-v7-api)가 시작할 수 있다. [v8 실행과 종료](docs/integration/mobile.md#사용-상태와-게임-종료-v8)에는 지원 앱·Agent·WPF·런처 웹이 필요하다. 제품을 실행하거나 종료하기 전에 해당 휴대폰에서 30초 이내의 유효한 제품 조회를 확인한다.

1. **관리자 웹**의 권한 정책에서 최고 관리자가 회사 차단과 새 Member 기본값을 정한다. [최초 이관](docs/work/026-permissions.md#판정과-이관) 이후에는 DB에 저장한 정책을 사용한다.
2. **Agent → PC 및 사용자 관리**에서 Owner는 승인된 사람의 **권한 설정**을 열어 항목을 선택한 뒤 **변경사항 저장**을 누른다. Member는 **연결된 PC → 내 권한**에서 확인한다. **권한 회수**를 누르고 확인하면 해당 PC의 공유가 해제된다. [앱 작업본과 검증 범위](docs/work/026-permissions.md#모바일-권한-시트) · [SDK와 앱의 버전 확인](docs/integration/mobile.md#member-권한-관리)
3. **런처 설정 → Uneekor Link**에서 다른 계정이나 Member의 게임 제어를 따로 승인한다. 게임 공유와 원격 관리 동의는 서로 독립적이다. [교차 실행과 회수 검증](docs/work/019-launcher-software.md#공유-게임-제어-검수)을 참고한다.

[격리 WPF 준비](docs/legacy.md#pc-공유-wpf와-webview2-검증) 후 대상에 맞는 시험을 실행한다. `--windows-agent`는 [원격 관리 검증](docs/work/025-game-download.md#원격-관리-검증)에 따라 격리 빌드를 만들고 `LINK_TEST_ARTIFACTS`를 해당 폴더로 지정한다. 시험 서버의 `LINK_GAME_START=1`은 v7과 v8 협상을 지원하고 `LINK_WINDOW_CONTROLS_ONLY=1`은 v4 전용이다.

```powershell
node scripts/smoke-account.mjs --shared-pc --game-start
node scripts/smoke-account.mjs --shared-agent --game-start
node scripts/game-install/verify-management.mjs --game-control --windows-agent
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

개발용 관리자 웹의 로컬 작업본에서 일반·최고 관리자는 **등록 관리 → [DB 초기화](docs/work/023-admin-web.md#dev-db-초기화)** 로 모든 계정의 서버 테스트 데이터를 지울 수 있다. 삭제 범위를 확인하고 60초 안에 `DEV 전체 삭제`를 입력한다. 최고 관리자만 인증 앱의 새 코드를 추가로 입력한다. 실행 후 PC와 휴대폰은 새 QR로 등록해야 하며 Power-U 외부 생성은 차단된다. 서울 DEV에는 아직 배포하지 않았다.

### 로컬 관리자 페이지

[로컬 환경](docs/legacy.md#pc-공유-로컬-검증)을 준비하고 아래에서 한 가지를 선택한다. 미리보기에서는 터미널에 나온 루프백 주소와 임시 키를 사용한다. Enter로 종료하면 시험 DB와 키가 정리된다.

| 시험 | 실행 |
| --- | --- |
| [서울 웹 모의 검사](docs/work/023-admin-web.md#현재-설정과-진단-경로) | `node scripts/smoke-account.mjs --seoul-admin` 후 `.\scripts\verify-admin-access.ps1` |
| [요청 이력과 초기화](docs/work/023-link-admin.md#로컬-시험-실행) | `node scripts/smoke-account.mjs --shared-pc --admin-preview --game-start` |
| [가상 PC와 Member](docs/work/023-link-admin.md#3차-가상-pc-등록과-열기) | `node scripts/smoke-account.mjs --virtual-pc --admin-preview` |

## Agent 배포와 관리자 페이지

[DEV 고정 다운로드](https://54.180.163.150/shared/download/dev/)는 0.23.3-dev다. [모바일 개발용 런처](docs/work/025-game-download.md#모바일-개발자용-런처-변경분)는 기준 커밋에 맞는 ZIP 하나를 적용해 Debug x64로 빌드하고 설치 화면에서 `Build\Debug`를 선택한다. 게임 자동 설치 서비스는 런처에서 별도로 승인한다. **Agent 배포**에서 [DEV #6의 목표와 실행 버전](docs/work/023-agent-release.md#서울-dev-6-게임-다운로드), 최근 보고와 정상 확인 건수를 비교한다. QA·일반 사용자용 배포는 열지 않았다.

### Agent 교체와 복구 시험

임시 프로필에서 아래 검사를 각각 실행한다. 연결·배포 시험에는 [공유 PC 의존성](docs/legacy.md#pc-공유-로컬-검증)이 필요하다.

- [교체와 롤백](docs/work/023-auto-update.md#1단계-임시-프로필-교체와-복구) `.\scripts\verify-agent-update.ps1`
- [연결과 명령 복구](docs/work/023-auto-update.md#실제-agent의-준비와-연결-복구) `.\scripts\verify-agent-update.ps1 -Connection`
- [격리 관리자 배포와 장애 재현](docs/work/023-agent-deployments.md#격리-시험) `.\scripts\verify-deployments.ps1`

## 025 런처 첫 실행과 게임 설치 서비스

**[여러 제품 다운로드와 순차 설치](docs/work/025-game-download.md#여러-제품-대기열) · 서울 통합 DEV와 Link DEV** · 모바일 Agent 탭에서 PC를 열고 **대기열 보기**를 누른다. 제품을 고르면 선택한 항목만, 고르지 않으면 전체 대상에 적용한다. **전체 다운로드 및 설치**는 사용권과 설치 제안이 모두 있는 제품만 처리한다. **전체 업데이트**는 현재 업데이트할 수 있는 제품에 한정한다. AIMY는 파일만 따로 받을 수 있다.

PC의 **설정 → 소프트웨어 → 파일만 다운로드**에서 제품과 버전을 하나씩 선택한다. 같은 계정의 Owner가 휴대폰에서 이 작업을 제어할 수 있다. PC 한 대에서 최대 두 제품을 받고 설치는 한 번에 하나씩 진행한다. [대기열 협상](docs/api/game-download.md#여러-제품-대기열)이 되지 않는 조합에서는 한 건씩 받는다. 기존 단건 작업이 일시정지 상태라면 그 작업을 먼저 마치거나 취소한다.

**[배포본과 검증 결과](docs/work/028-unified-dev.md)** · AppTeam PC는 등록된 설치 서비스와 런처를 사용한다. Pixel 9 Pro의 `com.uneekor.app.linkdev`가 공통 검수 앱이다. [025 검수본](docs/work/025-game-download.md#서울-일반-dev와-기기-배포)은 이력으로 보존한다.

**[AIMY 0.1.22 검수본](docs/work/025-game-download.md#aimy-무인-설치-검증)** · 파일 수신과 설치된 게임의 실행을 지원한다. 신규 설치와 업데이트는 [서로 다른 제안](docs/api/game-download.md#aimy-설치-제안)을 사용한다. 실제 패키지 검증이 끝나기 전에는 두 제안 모두 꺼져 있다. 서버 설정만으로 설치를 허용할 수 없다. [실제 Setup 수신 결과](docs/work/025-game-download.md#배포-파일과-설치-동작)와 [승인 기준](docs/work/025-game-download.md#aimy-검증-순서)을 확인한다.

**[다운로드 화면](docs/work/025-game-download.md#다운로드-화면과-저장-공간)** · 앱 PC 화면 맨 위에서 진행·일시정지·중단 작업을 찾을 수 있다. 파일 전용 업데이트는 **업데이트 파일만 다운로드**를 선택한다. X를 누르면 일시정지와 취소의 차이를 안내한 뒤 확인을 받는다. 런처 웹과 앱은 수신 중에만 속도와 남은 시간을 보여 준다. 보관 파일·공간과 재접속 시 예정 동작은 [추가 정보를 지원하는 조합](docs/api/game-download.md#용량과-예정-동작)에서 확인한다.

**사내 전달 전** · [검수용 빌드와 확인 순서](docs/work/028-unified-dev.md#공통-빌드와-배포)대로 새 경로의 APK와 Windows ZIP을 한 쌍으로 만든다. [처음 사용하는 사람을 위한 안내](scripts/game-install/Link-DEV.txt)는 ZIP에도 들어 있다. 기존 승인본의 경로, 서비스, 등록과 게임 파일을 유지한다.

서울 DEV에서 `ApprovedOwner`를 사용한다. 런처 로그인 계정이 Owner와 다르면 해당 PC의 **설정 → Uneekor Link → 원격 관리 승인**을 사용한다. 구성원에게 파일 수신, 설치·업데이트, 런처 완전 종료를 열려면 [각 기능의 부여 조건](docs/remote-control.md#기기-등록과-제어-권한)을 확인한다.

**검수 PC에서 런처를 끈 뒤 다시 열기** · [025 상주 Agent](docs/work/025-game-download.md#025-상주-agent)는 등록된 일반 Windows 사용자의 로그인 세션에서 실행한다. `Build\GameService025` 검수본과 서울 DEV 프로필의 `AllowLaunch=true`가 필요하다. AppTeam PC에는 적용되어 있다. 상태 확인은 언제든 가능하다. 켜기와 끄기는 전송·설치가 끝나고 런처를 정상 종료한 뒤에만 실행한다.

| 동작 | Link 저장소에서 실행할 명령 |
| --- | --- |
| 현재 상태 확인 | `.\scripts\game-install\set-resident-agent.ps1 -Action Status` |
| 상주 설정 | `.\scripts\game-install\set-resident-agent.ps1 -Action Enable` |
| 기존 Agent로 복귀 | `.\scripts\game-install\set-resident-agent.ps1 -Action Disable` |

모바일의 **Show**는 PC가 온라인이고 마지막 런처 계정의 현재 권한을 확인할 때만 새 런처를 연다. 명시적 로그아웃 후에는 PC에서 다시 로그인한다. Windows 로그인 전이나 전원이 꺼진 PC의 기동은 지원하지 않는다.

**사내 검수용 3.0.4**는 런처 첫 실행에서 서비스가 없을 때만 등록을 제안한다. 한 번 승인하면 기존 Owner의 [VIEW 설치·Refine+ 업데이트](docs/work/025-game-download.md#런처-304-첫-실행과-서비스-등록)에 추가 승인이 없어야 한다. QR 등록은 별개다. 등록한 PC에서는 실행 폴더 전체와 서비스, 계정 및 수신 파일을 유지한다.

**로컬 Debug x64** · 이 PC의 인접 [런처 솔루션](../uneekor-launcher/UneekorLauncher.sln)을 일반 권한으로 열고 기존 런처를 트레이에서 종료한 뒤 F5로 실행한다. [Debug 빌드 설정](windows/GameService/Client/Debug.props)이 서비스와 호환 Agent를 함께 빌드한다. 기존에 승인한 폴더가 `Build\GameService025`이면 [실행 경로 검사](windows/GameService/Client/Debug/DebugGameStartup.cs) 후 해당 런처에 실행을 넘긴다. 이때 새 Debug 코드의 중단점은 시작 단계까지만 동작한다. [등록 경로별 차이](docs/work/025-game-download.md#로컬-debug-x64에서-실행)를 확인한다.

| 작업 | 확인할 사항 |
| --- | --- |
| [제품별 다운로드](docs/api/game-download.md#제품별-다운로드) | `start`는 파일만 받는다. [설치 지원 제품](docs/remote-control.md#게임-완전-자동-설치)은 최초 설정과 해당 PC 사용권을 확인한 뒤 새 설치 허가를 받는다. |
| [Refine 통합판 신규 설치](docs/work/025-game-download.md#refine-통합판-신규-설치) | 2.4.3 검수판에 C 드라이브 여유 공간 36 GiB가 필요하다. 두 제품의 설치 파일은 같아도 실행 사용권은 다르다. |
| [설치 후 실행](docs/work/025-game-download.md#검수-순서) | 설치 완료 후 장비·화면·점유 등 실행 조건을 다시 조회한다. 구독이 끊기면 자동 실행을 취소한다. |
| [계정 전환](docs/work/025-game-download.md#계정-전환-후-파일-재사용) | 현재 계정으로 승인과 제품 사용권을 다시 확인한다. 같은 배포의 완료 파일만 검증 후 재사용한다. |
| [검수본 갱신](docs/work/025-game-download.md#승인본-갱신과-복구) | `-StageOnly`로 별도 빌드한다. 등록 경로에 적용할 때 기존 등록 파일의 SHA-256과 같은 Windows 사용자의 관리자 승인을 확인한다. |

**서비스 단독 검사**는 Windows x64의 일반 권한 콘솔에서 실행한다. 테스트가 서비스와 지문을 빌드한다. 인접 런처나 기존 `target` 폴더는 필요 없다. 서비스 등록과 실제 설치는 수행하지 않는다.

```powershell
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false
```

[최초 빌드와 WPF 대조](docs/work/025-game-download.md#서비스-빌드와-검사) · [휴대폰과 PC 양방향 제어](docs/work/025-game-download.md#pc와-android-양방향-제어) · [격리 시험 명령](docs/work/025-game-download.md#격리-검증-명령)

## 내부 개발과 운영

- SDK의 [PC 선택](docs/integration/mobile.md#계정별-선택-pc)과 [명령 이력](docs/integration/mobile.md#내-명령-이력)은 최초 목록 조회 후 사용한다. 등록 단말과 계정별 권한을 확인한다.
- [Power-U 리포트 중계](docs/integration/assistant.md#power-u-리포트-중계)는 지정 계정의 생성·중지·재개·본인 결과 조회를 지원한다. [생성 요청](docs/integration/mobile.md#power-u-생성-요청-예시)에는 리포트 제목(`name`)과 세션·샷 외에 선수 이름(`user_name`), 주손(`user_hand`), 성별(`user_gender`)을 선택해 보낼 수 있다. 대화 동기화를 켜고 원본 기기에서 샷을 확인한 뒤 직접 승인한다. [첨부 전송과 재시도](docs/integration/mobile.md#파일-전송과-재시도)는 지원 앱에서 수신함의 `trial_creation=available`과 `report_media=true`를 확인하고 파일 포함을 선택한 경우에 사용한다.
- [모의 검증](docs/work/report-relay.md#샷-첨부-검증)은 로컬 서버 빌드 후 `node scripts/smoke-report.mjs`로 SDK를, `node --test scripts/assistant-report.test.mjs scripts/assistant-media.test.mjs scripts/assistant-sync.test.mjs`로 인접 앱과 합성 Power-U를 검사한다. 임시 에뮬레이터는 `node scripts/assistant-android.mjs --media`로 파일 전송을, `--result`로 상세 화면과 공유 창을 확인한다. [필드 대조](docs/work/report-mapping.md)를 참고한다.
- [대화 동기화와 다른 폰에 요청](docs/integration/assistant.md#기기-간-대화와-리포트-요청)은 로컬과 서울 DEV 지정 계정에서 켤 수 있다. `node --test scripts/assistant-sync.test.mjs scripts/assistant-trial.test.mjs`로 연속 생성, 중복 방지, 미승인 DB와 다른 계정 차단, 재시도·취소·삭제를 검사한다. `node scripts/assistant-android.mjs --sync`는 임시 에뮬레이터 두 대 전용이다.

[이전 앱 패키지와 016 설치 자격](docs/legacy.md#이전-앱과-016-설치-자격) · [이전 시험·운영 환경](docs/legacy.md) · [개발과 인계](docs/workflow.md)
