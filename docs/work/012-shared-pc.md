# 012 PC별 Owner와 Member, Windows Agent

[014 서울 외부망 시험과 원복](#014-서울-외부망-pc-공유-시험) · [현재 연결](../integration/README.md)

2026-12-16 · 일반 Debug와 Android 한 대 실기 완료 · Agent 수정본 실기와 배포 전 · [제품 기준](../remote-control.md#기기-등록과-제어-권한)

**2026-12-26 · [v8 추가 범위](026-permissions.md#서울-dev-배포와-복구)** · [공유 게임 제어](019-launcher-software.md#공유-게임-제어-검수)는 PC별 Owner·Member·단말 검증을 그대로 사용한다. 새 QR 등록이나 역할 변경 없이 런처 계정별로 게임 공유를 승인·회수한다. 구성원 회수 뒤 재승인해도 기존 대기 명령을 허가하지 않는다. 아래는 최초 012의 범위다.

## 결정과 범위

- Windows 사용자별 Agent를 PC의 연결 주체로 둔다. 서버의 PC 소유자는 한 명이다. 런처 로그인은 소유권을 설정하거나 변경하지 않는다.
- 런처 설정이 유일한 QR 표시 화면이다. 미등록 PC는 휴대폰에서 신청하고 PC에서 신청자를 확인한다. 등록 PC는 스캔 전부터 마스킹한 Owner를 표시한다. 기존 사용자는 제어 화면, 신규는 승인 요청, 대기자는 대기 상태로 안내한다.
- Owner가 모바일에서 요청을 승인·거절하거나 기존 권한을 회수한다. 사용자별 앱 로그인과 제어 기기 검증은 유지한다. 창과 장비만 다루고 라이선스, 계정 데이터, 게임 실행 권한을 공유하지 않는다.
- 기존 서울 v4와 시험 DB는 유지한다. 새 서버 모드와 별도 DB, Agent 및 런처의 로컬 연결을 한 세트로 개발한다. 기존 계정별 등록을 임의로 소유권으로 전환하지 않는다.

## 계획

1. SQLite 소유권, QR 수명, 앱 승인과 시작 허가 시점의 권한 재확인, 앱 구독과 TypeScript 클라이언트.
2. Windows Agent의 PC 인증과 연결, 런처 로컬 통신, 설정 QR과 Owner 표시. 기존 창 관찰·잠금·점유 검사를 유지한다.
3. 모의 계정 여러 개로 승인 전후, 취소, 동시 등록, 거절·회수, 단절·재시작을 확인한다. 기존 시험 경로도 회귀 검사한다.
4. 실기와 서버 배포는 구분한다. RN 화면은 모바일 담당자가 연동한다. 소유권 복구·이전, 추가 휴대폰 인증 및 기존 기기 이전은 별도 정책이 필요하다.

## 설계와 호환성

| 경계 | 변경과 유지할 조건 |
| --- | --- |
| 설치 | Windows 사용자별 Agent가 최초 한 번 설치 자격을 발급받고 DPAPI로 보관한다. 인증 오류 시 자동 재등록하지 않는다. 설치 자격만 있는 PC에는 원격 명령을 보내지 않는다. |
| 런처 설정 | 런처가 사용자 세션 내 전용 파이프로 Agent에 요청한다. 최초 등록은 PC 이름을 입력하고, 이미 등록된 PC는 서버가 알려준 이름과 마스킹된 Owner를 유지한다. 웹에는 유효한 화면의 QR 이미지와 만료 시각만 보낸다. |
| 서버 | 한 설치에 PC 하나와 Owner 한 명을 연결한다. Member 신청은 PC와 신청자당 한 건으로 관리한다. 승인 전에는 PC와 명령을 공개하지 않는다. 승인·거절·회수는 요청 ID와 현재 단계, 관리할 PC의 Owner를 대조한다. |
| 모바일 | 기존 로그인 QR과 등록 v1은 유지한다. 등록 v2는 [공유 계약](../integration/mobile.md#qr-미리보기와-신청)을 따른다. 로그인·휴대폰 승인·PC 권한을 각각 검사한다. |
| 명령 | [버전 4](../api/websocket.md#agent-접속)의 창과 장비 명령을 재사용한다. PC별 한 번에 한 명령, 같은 요청자만 중복 요청을 합친다. 계정과 단말, PC 권한을 허가 전에 다시 확인한다. |
| 복구 | 확정 전 QR은 5분 뒤 또는 서버 재시작 시 폐기한다. 확정된 소유권·Member 요청과 승인·결과는 DB에 남긴다. 앱은 재접속 후 목록을 다시 받는다. |

HTTP는 [OpenAPI의 SharedPC](../api/openapi.yaml), 앱과 런처의 공통 검수는 [공동 검수표](../integration/README.md#공동-검수표)를 따른다. 기존 서버·ZIP·DB로 돌아갈 때에는 새 Agent와 로컬 연결 설정을 중지하고 기존 시험 구성을 사용한다. 두 DB의 계정별 등록을 자동으로 병합하지 않는다.

## 검증 기준

| 항목 | 통과 기준 |
| --- | --- |
| R1 · 최초 등록 | 취소·만료·중복 스캔·동시 확정에서 신청한 계정 한 명만 PC 확인 후 Owner가 된다. |
| R2 · 공유 | 기존 Owner 표시, 중복 요청 방지, 대기·승인·거절·회수와 재신청, 다른 PC 격리가 일치한다. |
| R3 · 제어 | 다른 런처 계정과 상관없이 허용된 앱만 명령을 보낸다. 시작 전에 권한을 잃으면 실행하지 않는다. |
| R4 · 복구 | Agent·서버 재시작 후 같은 권한과 기기 ID가 유지되고 명령은 중복 실행되지 않는다. |
| R5 · Windows | 잠금·점유·실제 창 표시·장비 교체·런처 완전 종료 후 시작을 실기에서 별도로 확인한다. |

## 기록

2026-12-16 · Windows x64, Node 24.22.1, .NET SDK 9.0.314, Rust stable MSVC 1.100.1. 기존 작업본의 변경을 보존했다. 기획·연동·API 문서를 갱신하고 명세와 구현의 경로를 대조했다.

| 검증 | 결과 |
| --- | --- |
| [서버](../../crates/server/src/shared_pc.rs) 및 [저장소](../../crates/server/src/store/shared.rs) | Rust 20건, 형식 검사, Clippy 경고 차단 검사 통과. DB 모드 분리, 이중 소유 차단, 다른 PC 역할 유지, 만료, 요청 재사용을 확인했다. |
| [앱 클라이언트](../../packages/mobile-client/src/index.ts)와 [모의 계정 3개](../../scripts/account-qr/shared-pc.mjs) | strict 타입 검사와 HTTPS·WSS 통합 통과. 동시 확정 중 한 건만 성공했다. 거절 후 재신청, 서버 재시작, 승인·회수, 이력 격리, 시작 직전 회수 후 재승인해도 이전 명령이 시작되지 않음을 확인했다. |
| [Windows Agent](../../windows/Agent/Program.cs)와 [격리 시험](../../scripts/account-qr/shared-agent.mjs) | Debug와 Release 게시 빌드 통과. 격리 계정에서 최초 등록 시간 초과 후 Windows 사용자 세션에서 통과했다. 별도 Agent와 모의 런처 프로세스가 Named Pipe를 사용했다. 첫 등록과 공유 QR 이미지 판독, 다른 화면 차단, 마스킹, 런처 종료 중 온라인 유지, Agent 재시작과 DPAPI 복원, 모의 창·장비 명령 5종을 확인했다. |
| [WPF](../../../uneekor-launcher/UneekorLauncher/Link/AgentPipe.cs) | 기존 출력 삭제·프로세스 종료 이벤트를 제외한 별도 프로젝트 복사본으로 Debug x64 빌드. 오류 0건, 경고 9,221건. 기존 실행 파일과 프로세스를 교체하지 않았다. |
| 런처 웹 `0cdab8cd5`의 `src/features/uneekor-link/components/link-settings-page.tsx` | TypeScript, ESLint, 테스트 62건 통과. 최초 신청 확인, QR 발급 전·후 같은 Owner 표시, 기존 시험 완료 화면을 렌더링해 검사했다. 7개 언어 표시 문구를 추가했다. 기존 Tailwind 유틸리티 이름을 포맷 플러그인이 읽지 못해 변경 파일은 기본 포맷 규칙을 적용했다. |
| 기존 시험과 문서 | Node 89건 통과. 이 중 문서 6건은 OpenAPI·서버 라우트, 예시 JSON, 페이지 링크와 읽기 전용 Swagger UI를 검증한다. 개발용 모의 실행기, 계정 모드, 기존 첫 PC 등록과 WPF 시험도 통과했다. |

정적 문서 ZIP `target/uneekor-link-api-docs-shared-pc.zip` · 17개 파일 · 508,799바이트 · SHA-256 `d415c8423e8a8873231acbd7dd880f9fe7a96f7622a98098abc7cd94d618e58d`. 기존 v4 ZIP은 유지했다.

## WPF와 WebView2 공동 검증

2026-12-16 · Link `c0660fc`, 런처 `f5c35d2`, 런처 웹 `e330b2f05` 기반 작업본. [재현 절차](../legacy.md#pc-공유-wpf와-webview2-검증)와 [검사 코드](../../scripts/account-qr/shared-wpf.mjs). 관리 PC의 Windows 사용자 세션에서 임시 DB·인증서·Agent 설정과 모의 계정 세 개를 사용했다. 서버와 계정 API는 루프백에서만 열었다.

### 로그아웃 후 창 복원

처음에는 시험용 게임 연결 서버가 계속 열려 있어 로그아웃 후에도 창이 복원됐다. 실제 [런처의 세션 정리](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)에 맞춰 연결 서버를 닫자 열기 요청이 `occupancy_unknown`으로 거절됐다. 로그인 전에도 같은 조건이었다.

- [LinkSession](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs)은 로그인 시작부터 로그아웃 정리가 끝날 때까지 연결 서버를 요구한다. 정리 중 새 로그인이 시작되면 이전 정리 완료를 무시한다. 캐시된 오너 정보로 로그인 상태를 추정하지 않는다.
- [창 제어](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs)는 로그인 전이나 정상 로그아웃 후에만 별도 Agent의 요청을 받아 [연결 서버와 클라이언트](../../../uneekor-launcher/UneekorLauncher/Interface/AppServer/WebSocket.cs)가 모두 없는지 확인한다. 이때 [Agent](../../windows/Agent/LauncherTarget.cs)와 같은 [Windows 세션의 게임 프로세스 검사](../../../uneekor-launcher/UneekorLauncher/Link/WindowsSession.cs)를 사용한다. 잠금·점유·판정 불가 시 거절한다.

### 검증 범위

| 대상 | 확인 결과 |
| --- | --- |
| 설정 | WebView2에서 런처 웹의 Link 설정 컴포넌트와 WPF 메시지 처리기를 연결했다. QR 취소 후 재사용 거절, v2 이미지 판독, 최초 확인 전 제어 불가, 신청자 확인과 등록 후 공유 QR 전·후 마스킹된 동일 Owner 표시가 통과했다. |
| 권한 | 모의 런처 계정 C가 로그인한 상태에서 A가 소유자로 등록하고 B를 승인했다. B의 승인 전·회수 후, C의 신청 전·대기·거절 후 제어는 차단됐다. 서버 재시작 후 같은 요청 키에 같은 명령 ID가 돌아오고 최소화가 유지됐다. |
| 창·장비 | 실제 WPF 메인 창의 표시·최소화·최대화와 구독 결과를 대조했다. 로그인 중 연결 서버 장애는 `occupancy_unknown`, 모의 게임 점유는 `simulator_busy`로 거절됐다. 정상 로그아웃 후에는 A의 복원과 B의 최소화가 통과했다. 최초 시험에서 기존 장비 설정을 읽어 `device_unreachable`이 관찰돼 시험 프로세스의 설정 조회 경로를 비어 있는 경로로 분리했다. 최종 검증은 `device_not_configured`다. |
| 종료·복구 | WPF 종료 후 Agent 온라인과 창 상태 초기화, 실행 비허용 시 거절, Agent 재시작 후 같은 PC ID 복원, 실행 허용 시 로그인 전 시험 창 표시까지 통과했다. 실행 대상은 [격리 시험 프로그램](../../windows/VerifyWpf/Program.cs)이다. |
| 빌드·회귀 | Release Agent와 WPF x64 Debug·Release DLL 각각에서 같은 시험을 통과했다. WPF 두 빌드는 각각 오류 0건, 경고 8,155건이다. Agent와 시험 프로그램은 경고·오류 0건이다. Rust 20건과 Node 99건, 모의 실행기, 공유 PC·Agent, 기존 첫 PC·WPF 등록 시험 통과. |

시험에서 일반 런처 진입점의 업데이트·캐시 삭제·프로세스 종료와 실제 계정 로그인을 생략했다. 실제 Windows 시작 프로그램과 사용자 설정, 서울 시험 서버는 변경하지 않았다.

### 시험 PC용 Agent ZIP

`target/uneekor-link-agent-shared-pc-win-x64.zip` · 184,841바이트 · SHA-256 `bd3317d973fe74221258bcc91cde697d21b11d6b513e2a3c68b19e3986586156`.

Windows x64와 .NET 8 Desktop Runtime x64용이다. 압축을 푼 뒤 `README.txt`와 [시험 PC 구성](../legacy.md#별도-시험-pc-구성)을 따른다. Release 실행 파일과 의존성 5개, 설정 스크립트, 안내문만 담았다. 압축 해제 후 7개 파일의 이름과 해시를 원본과 대조하고 설정 스크립트의 미리보기를 실행했다. 별도 서버·런처·런처 웹이 필요하며 시험 세션, 자격 파일, DB, QR과 소스는 포함하지 않았다.

## Android 실기기와 격리 WPF

2026-12-16 · [재현 절차](../legacy.md#android-개발-앱과-격리-wpf-등록) · [시험 도구](../../scripts/phone/shared-pc.mjs) · [모바일 계약](../integration/mobile.md#qr-미리보기와-신청)

- `uneekor-mobileapp`의 네이티브 개발 빌드에서 설정 메뉴, v2 QR 스캔, 신청과 사용자 관리, PC별 제어와 기록을 연결했다. 로그인한 Android 개발 앱과 USB로 연결한 로컬 `shared-pc` 서버를 사용했다. 배포 앱은 교체하지 않았다.
- 격리 메인 창에 런처 웹의 설정 화면을 열고 실제 카메라로 QR을 읽었다. 휴대폰의 소유자 신청과 PC에서의 수동 승인 후 등록 PC 한 대가 온라인으로 표시됐다. PC의 런처 로그인은 모의 처리했으며 시험 프로그램은 소유자 승인을 자동화하지 않는다.
- 열기·최소화·최대화·창 상태 조회·장비 상태 조회 모두 `succeeded`와 관찰 시각을 받았다. Windows에서 최소화, 열기 후 이전 최대화 상태 복원, 앱과 서버의 `window_maximized` 일치를 확인했다. 장비 설정을 격리해 조회 결과는 `device_not_configured`였다.
- 휴대폰의 **연결 끊기 → 서버 연결** 후 QR을 다시 읽지 않고 같은 PC의 창 상태를 조회했다. 시험 창을 닫거나 30분이 지나면 서버와 임시 DB가 정리되므로 재실행 때는 새로 등록한다.

## 별도 시험 PC용 통합 ZIP

2026-12-16 · [시험 PC 실행·원복](../../scripts/shared-pc/README.md) · [개발 안내](../legacy.md#별도-시험-pc-구성) · Link `c0660fc`, 런처 `f5c35d2`, 런처 웹 `e330b2f05` 기반 작업본

**`target/uneekor-link-shared-pc-win-x64.zip`** · 183개 파일 · 181,019,597바이트 · SHA-256 `2cb419c64d0c0e15c7ac6772f573fe49bebfa138c54aefd9f6fdff98a7c3ca03`

### 구성과 원복

- [시험 서버](../../scripts/shared-pc/server.mjs)는 Windows 사용자별 `Uneekor\LinkSharedPc` 아래에 전용 SQLite DB와 시험 CA를 보관한다. [Caddy](../../scripts/shared-pc/Caddyfile)는 루프백에서 Agent용 HTTPS·WSS와 앱용 USB 경로를 분리한다. 시스템 인증서 저장소와 방화벽은 변경하지 않는다. 설치 자격 발급 경로는 휴대폰에서 접근할 수 없다.
- [빌드](../../scripts/shared-pc/Build.ps1)는 같은 런처 작업본에서 Release Agent와 일반 진입점이 있는 x64 Debug WPF를 만든다. [빌드 복사본](../../scripts/wpf-pilot/frontend.py)에만 시작 시 Agent 경로 확인과 [런처 웹 설정 읽기](../../scripts/wpf-pilot/SharedPcTest.cs)를 추가했다. Agent가 런처를 직접 시작할 때도 웹 프로젝트의 공개 설정을 사용한다. 정적 웹 다운로드를 생략하고 같은 PC의 개발 서버를 사용한다.
- [패키지 검사](../../scripts/wpf-pilot/package.py)는 허용한 실행 파일과 의존성, 원본 자격 문자열과 로컬 빌드 경로, Caddy 바이너리 해시와 ZIP 무결성을 확인한다. 서울 `Start-Pilot.ps1`, 세션, 시험 DB·인증서, 내장 키가 있는 EYE MINI LITE 선택 드라이버, 프론트 소스와 정적 웹은 제외한다.
- [설정](../../scripts/shared-pc/Setup.ps1)은 서버 준비와 실행 중인 프로세스를 확인한 뒤 기존 사용자별 설정 도구를 호출한다. 해제할 때는 런처를 닫고 `.\Setup.ps1 -Disable`을 실행한 뒤 Windows에 다시 로그인한다. DB와 PC 자격은 유지한다. USB를 연결한 채 서버를 Ctrl+C로 종료한다.

### 재현 방법

기존 [격리 빌드 환경](../archive/006-wpf-integration.md#새-대화에서-시작할-곳)에 Rust stable MSVC, Python 3.11 이상, .NET SDK 9, Node 24, OpenSSL 3, 런처 웹 의존성과 WebView2를 준비한다. Caddy 2.11.9 Windows amd64의 `caddy.exe`와 `LICENSE`는 `target/caddy-2.11.9`에 둔다. 기존 ZIP은 덮어쓰지 않는다. 포트 18787·18788이 비어 있고 다른 런처·Agent나 게임이 없는 Windows 사용자 세션에서 실행한다.

```powershell
.\scripts\shared-pc\Build.ps1
Expand-Archive -LiteralPath target\uneekor-link-shared-pc-win-x64.zip -DestinationPath target\shared-pc-inspect
$env:LINK_SHARED_PC_KIT = (Resolve-Path target\shared-pc-inspect).Path
$env:LINK_WPF_DIR = Join-Path $env:LINK_SHARED_PC_KIT 'launcher'
node "$env:LINK_SHARED_PC_KIT\scripts\shared-pc\server.mjs" --check
dotnet build windows/VerifyWpf/VerifyWpf.csproj --artifacts-path target/agent012
node scripts/smoke-account.mjs --shared-kit
```

### 검증 범위와 결과

| 대상 | 확인 결과 |
| --- | --- |
| ZIP과 설치 | 새 폴더에 압축을 풀어 183개 파일의 내용과 SHA-256을 대조했다. 임시 DB 기동, PC와 모바일 API 분리 및 미인증 거절을 확인했다. 기존 자격을 모의한 상태에서 DB가 누락되면 새 DB를 만들기 전에 중단했다. 기본 설정과 `-AllowLaunch` 모두 미리보기만 실행했다. |
| 격리 Windows | 자격이 없을 때 일반 시작 거절, 동일 설치의 Agent 중복 실행 차단, 모의 계정 세 개의 v2 등록·신청·승인·거절·회수, 명령 5종과 구독을 확인했다. 서버와 Caddy를 함께 재시작하고 같은 CA·PC ID와 명령 ID를 확인했다. 종료 후 실행 대상은 격리 시험 창이다. 최초·재시작 때 모두 ZIP의 WPF DLL이 모의 웹 폴더 설정을 읽는지 다른 환경 변수 값으로 대조했다. |
| USB | Android 한 대의 기존 8787 전달을 보존하고 별도 임시 포트로 상태 204, 미인증 목록 401, PC 설치 자격 발급 경로 404를 확인했다. 임시 전달 해제 후 원래 목록과 일치했다. 두 대의 동시 전달과 부분 실패 시 원복은 [모의 시험](../../scripts/phone/usb.test.mjs)이다. |
| 회귀 | Rust 형식 검사와 20건, Node 103건, 모의 실행기, 공유 PC·Agent와 기존 첫 PC·WPF 검증을 통과했다. WPF Debug 빌드에 기존 경고가 남아 있다. |

## 계정 전환과 재접속 추가 검증

2026-12-16 · 위 통합 ZIP의 SHA-256과 파일 183개를 다시 확인했다. 기존 ZIP을 그대로 사용하고 [격리 WPF 시험](../../scripts/account-qr/shared-wpf.mjs)과 [모의 계정 시험](../../scripts/account-qr/shared-pc.mjs)을 확장했다. 재현하려면 [통합 ZIP 검증](#재현-방법)에서 기존 압축 해제 폴더를 지정해 시험 프로그램을 다시 빌드한 뒤 `--shared-kit`을 실행한다. 앱 로그아웃은 [로컬 검증](../legacy.md#pc-공유-로컬-검증)의 `--shared-pc`로 확인한다.

| 기준 | 확인 결과 |
| --- | --- |
| R2·R3 · 런처 계정 전환 | WPF와 WebView2의 모의 로그인 계정을 C에서 B로 바꿨다. 전환 전에 읽은 공유 QR은 신청과 재조회 모두 404였다. 화면에는 기존 PC 이름과 마스킹된 Owner A가 표시됐고 B의 Member 권한이 유지됐다. 로그아웃 직전 스캔한 QR로도 신청할 수 없었다. |
| R3 · 앱 로그아웃 | 서버가 명령을 제안한 뒤 Member 앱의 로그인만 폐기했다. 실행기가 수신을 확인해도 시작 허가는 없었고 이전 앱 세션의 조회는 401이었다. 같은 단말로 재로그인해 같은 키를 보내자 같은 명령 ID와 `failed / disconnected_before_start`를 받았다. Member 권한은 유지됐다. |
| R4 · 재시작 | Agent 오프라인 중 새 명령이 거절됐다. 시험 서버보다 Agent를 먼저 시작해 중복 실행 차단을 확인했다. 서버 복귀 후 재등록 없이 같은 PC 한 대와 Owner, 회수된 Member의 접근 차단을 확인했다. 격리 창을 다시 여는 동안과 완료 후 같은 키를 보내도 명령 ID가 같았다. |
| R5 · 창과 장비 | 이전 로그아웃 정리가 새 로그인 시작 뒤 끝나도 연결 서버가 준비되기 전에는 `occupancy_unknown`으로 거절되고 창이 최소화 상태를 유지했다. 연결 후 최대화·최소화가 성공했다. 창 종료 후 PC는 온라인으로 남고 창과 장비 상태가 모두 `unknown`으로 바뀌었다. |

통합 ZIP과 별도 Debug DLL 모두 통과했다. `VerifyWpf` 빌드 경고·오류 0건, Rust 형식 검사 및 테스트 20건, Node 103건, 모바일 클라이언트 타입 검사, 모의 실행기와 공유 Agent, 기존 첫 PC와 WPF 등록 시험도 통과했다.

관리 PC에서 Windows 로그아웃, 시작 프로그램 등록, 일반 런처 실행과 실계정 신규 등록은 진행하지 않았다. 최종 USB 조회에서 연결된 Android가 없어 두 기기 실기는 진행하지 못했다.

## 일반 Debug와 Android 한 대 실기

2026-12-16 · 사용자가 지정한 현재 PC에서 통합 ZIP의 서버와 Agent, 일반 Debug x64 런처와 Android 개발 앱을 사용했다. Agent의 허용 경로를 현재 Debug 실행 파일에 맞추고 종료 후 시작을 허용했다. Windows 자동 시작은 등록하지 않았다.

- [개발 서버](../legacy.md#별도-시험-pc-구성)를 IPv4에만 바인딩하면 .NET 8에서 `localhost` 연결이 약 2초 걸려 100ms 검사에 실패했다. 정적 페이지가 없어 WebView2가 로딩 화면에 머물렀다. `pnpm dev --hostname localhost`로 변경 후 1~11ms에 감지했고 재시작 후 웹 초기화와 Link 설정 진입을 확인했다.
- 소유자 등록 후 같은 PC에서 명령 24건 중 22건이 관찰 시각과 함께 성공했다. 장비 조회는 `device_unreachable`이었다. 완전 종료 후 앱에서 열자 Agent가 Debug 런처 한 개를 시작했고 7.36초 만에 `window_visible`을 받았다.
- 종료 정리 중 열기는 `interrupted`, 빠르게 반복한 최소화는 `window_state_unconfirmed`로 두 건 모두 `unknown`이었다. 새 요청은 각각 성공했다. [모의 런처](../../windows/Verify/Program.cs)에서 센서 조회를 1.8초 지연해 같은 최소화 오류를 재현했다.
- [Agent](../../windows/Agent/LauncherTarget.cs)는 단일 파이프의 관찰과 명령을 순서대로 처리한다. 열기 요청을 쓰기 전 연결이 시간 초과되면 기한 안에 기존 프로세스가 종료됐는지 재확인한다. 명령당 한 번만 시작한다. Debug·Release 빌드와 [공유 Agent 시험](../../scripts/account-qr/shared-agent.mjs)이 통과했다. 실행 중인 Agent와 기존 ZIP은 수정 전 버전이다.

## 배포 전 확인

- [설정 스크립트](../../windows/Set-LinkAgent.ps1)의 실제 자동 시작은 미검증이다. 수정한 Agent로 종료 중 열기와 장비 관찰 중 최소화를 다시 검수한다.
- 등록 서버는 별도 시험 환경으로 제한한다. 설치 자격을 발급하는 `/v1/pc/enroll`은 초기 등록용이며 운영 배포 전에 발급 대상 인증과 복구 정책을 정해야 한다. 이메일을 사용할 수 없으면 내부 계정 ID를 노출하지 않고 축약한 Link 식별값을 표시한다.
- 서로 다른 두 실계정의 휴대폰 간 승인·회수, 일반 런처에서 계정 전환 중 실제 센서 관찰, Windows 잠금과 Live Range 포커스·샷 수신은 미검증이다. 서버 배포, 기존 등록 이전, 앱 푸시와 GameDay 실행은 진행하지 않았다. [현재 인계](../handoff.md)와 [재현 방법](../legacy.md#pc-공유-로컬-검증)을 참조한다.


## 014 서울 외부망 PC 공유 시험

**2026-12-17 당시 기록** · 시험 인증과 최초 배포, 검증과 원복은 이 시점에만 적용한다. [015 실계정 전환](../archive/015-real-launcher.md#서울-배포-결과) 이후 새 PC 등록에는 [Windows 연동](../integration/launcher.md)을 따른다.

### 목표와 결정

- 모바일 앱이 PC와 같은 네트워크에 있지 않아도 서울 HTTPS·WSS 서버로 접속해 PC 등록과 창 제어를 한다. 모바일에서 실계정 로그인을 개인 AWS로 전달하지 않는다. USB와 로컬 Link 서버는 사용하지 않는다.
- 개인 AWS 서울의 기존 인스턴스에서 `/shared`만 전체 IPv4에 제공한다. 기존 루트 서비스, `/pilot`, CloudFront 문서 사이트는 관리망에서 사용한다. 별도 유료 인스턴스나 고정 IP는 추가하지 않았다.
- 시험용 사용자는 임의 생성한 토큰과 클라이언트 ID로 구분한다. 계정명은 시험용이며 역할은 PC별 등록·승인 결과로 정해진다. PC 자격은 관리자가 서버에서만 발급한다. 권한 회수와 PC 설치 자격 폐기는 별개다.

### 적용 상태

| 항목 | 확인한 값 |
| --- | --- |
| 서버 | `uneekor-link-test`, `ap-northeast-2`, 전용 개인 프로필, 계정 끝자리 4606 |
| Linux x86_64 musl | `target/first-pc-server/x86_64-unknown-linux-musl/release/link-server`의 SHA-256은 `ed254bf7372e47cb8cca62eeacc6dbb37afdb7efa5771569836fcedd0e820ad6` |
| 공유 서비스 | `link-shared`, `LINK_MODE=shared-pc`, 로컬 수신 8789, 전용 사용자와 `/var/lib/link-shared/shared-pc.sqlite3` |
| 인증 | 서버 내부 9445의 시험 인증만 허용. 키와 자격은 `/etc/link-shared`에 root 전용으로 보관. 서버와 DB의 외부 직접 접속 및 공개 PC 자격 발급 차단 |
| 외부 경로 | [허용 경로](../../deploy/shared/routes.caddy)만 새 서비스로 전달. 기존 경로는 원래 443 규칙의 단일 주소와 TCP 상대 주소를 비교. SSH는 기존 단일 주소, 80은 인증서 발급·갱신용으로 유지 |
| 개발자 자료 | `target/shared-014/Uneekor-Link-Shared.zip`, `Link-Trial.apk`. 서버 주소는 ZIP의 `origin.txt`에 고정. IP가 바뀌면 새 인증서와 클라이언트를 검수한 뒤 재발급 |

[설치 스크립트](../../deploy/shared/install.sh)는 기존 프록시와 서비스 파일 해시, 포트와 데이터 경로를 확인한 뒤 최초 한 번만 적용했다. 원본은 서버의 `/root/link-pre-shared-9vwFCy5t`에 백업했다. 관리망에서 기존 경로가 정상이고 비허용 출발지에서 차단되는 것을 확인한 뒤 443을 열었다. 프록시의 연결 상대 주소 검사를 제거하거나 예전 배포 스크립트로 덮어쓰지 않는다.

### 이 PC에서 실측하기

1. `state/shared-014`는 현재 사용자 전용이다. `phone-login.html`은 이 PC 앞에서 직접 시험할 휴대폰의 로그인 QR이며 `phone-pc.json`은 이 PC 자격이다. QR은 비밀번호처럼 관리한다. 개발자에게는 ZIP과 별도로 해당 역할의 시험 자격만 전달한다. `pc.json`은 별도 개발자 PC용이다. `owner.json`·`member.json` 또는 해당 로그인 QR은 다른 휴대폰에서 최초 사용한다. `one`·`two`·`three`·`check-pc`는 검증 전용이다.
2. 휴대폰에 APK를 설치하고 Wi-Fi를 끈다. 앱의 첫 스캔으로 이 PC에 표시한 `phone-login.html`을 읽고 창을 닫는다. 기존 런처와 Agent가 닫힌 상태에서 [휴대폰 시험 실행](../../scripts/shared-trial/Start-Phone.cmd)을 실행한다. 설정 화면의 PC QR을 앱에서 읽고 신청자를 확인해 PC에서 승인한다. 이 화면은 격리한 Debug 런처와 시험 로그인으로 동작한다. 30분 이내에 종료되며 종료 뒤 다시 열어도 서버의 등록은 유지된다.
3. 완전 종료 후 다시 열기는 일반 Debug로 확인한다. 격리 시험을 종료하고 런처 웹을 먼저 준비한다. 이 PC는 일반 Debug용 시험 프로필을 만들어 뒀으므로 아래 명령에서 새 자격을 지정하지 않는다. 같은 PC 자격을 두 런처에서 동시에 사용하지 않는다.

```powershell
.\target\shared-014\Uneekor-Link-Shared\Start-Shared.ps1 -LauncherPath 'C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe' -OpenLauncher -AllowLaunch
```

일반 Debug 런처는 개발 웹 UI가 필요하다. 개발 웹 UI는 Link 서버와 독립적이다. 자동 시작과 기존 로컬 프로필은 바꾸지 않았다. 시험 앱은 실제 서비스 앱과 별도 패키지다. 실제 서비스 앱에서 서버 주소만 바꿔 연결하지 않는다.

### 검증

- 관리망에서 기존 루트와 `/pilot` 상태 확인은 204, 각 미인증 목록 조회는 401이었다. 서울 서버에서 공인 주소로 다시 접속했을 때 두 기존 경로와 별도 문서 사이트는 403이었다. 새 경로는 204, 미인증 401, PC 발급·인증 모의 경로 404를 확인했다. 전달자 헤더를 넣어도 기존 제한은 유지됐다. 공인 주소를 통한 WSS 101과 인증된 전체 스냅샷을 확인했다.
- [격리 검수](../../scripts/shared-trial/verify.mjs)에서 수정된 Windows Agent와 WebView2 설정의 등록 QR을 SDK로 읽었다. QR 취소와 사용, 신청자 마스킹, PC 승인, Member 대기·승인·거절·회수, 이전 QR 폐기, 중복 접수 방지, 서버 재시작과 Agent 재접속, 런처 완전 종료 후 실행을 통과했다. 신규 서비스만 재시작했다. 이 검수는 새 QA 계정과 PC로 최초 인계 전에만 실행한다.
- SQLite 기록 12건 중 9건이 성공했다. 실행하면 안 되는 3건은 `occupancy_unknown` 2건, `simulator_busy` 1건으로 거부됐다. 이전 USB 24건과 별개다.
- 일반 Debug 경로로 전달용 Agent를 기동한 뒤 종료했다. SDK와 예제의 엄격한 타입 검사, ZIP에서 Owner·Member 조회 및 구독, ZIP·APK 내 발급 자격 부재, Android 서명과 파일 정렬을 확인했다. 개발자용 두 시험 계정의 기기 목록은 비어 있었다.
- Android 12 가상 기기의 WebView 91에서 초기 문서가 열리지 않던 문제를 수정했다. 최종 APK는 가상 카메라로 QA **계정 QR**을 읽고 서울 WSS에 연결해 이전에 등록한 PC와 명령 결과를 표시했다. 앱 재시작 후 로그인 복원, PC 온라인과 실제 창 상태를 확인했다. 종료 직후에는 서버에서 오프라인을 확인했고 앱을 다시 열어 오프라인 표시를 확인했다. 가상 기기에서 신규 PC 등록이나 명령 전송은 하지 않았다. API 문서 검사 16건이 통과했다.
- ZIP SHA-256은 `7ab868f33feee4a726f40f141635c893ce941224615140148b9a801cc5f4b821`이다. 최종 APK SHA-256은 `3dff71b6915e7e2d4dd3b2bf3c62581fc77d30bb7f71bd28ab9a9bb3fc3e2291`이다.
- 실제 Android LTE·5G 및 집 Wi-Fi, 일반 Debug의 종료 중 다시 열기와 장비 조회 중 최소화, 두 휴대폰 대면 검수는 남아 있다. 현재 주소는 공인 IPv4이며 IPv6 전용망과 기업망별 정책에 따른 접근 가능성은 미검증이다. 인증서 자동 갱신과 자격 재발급·회수 운영은 별도 확인한다.

### 빌드와 복구

- `target/shared-014/origin.txt`에 전용 SSH 설정과 AWS 인스턴스 조회가 일치하는 HTTPS 원점을 적는다. 끝에 슬래시나 경로를 붙이지 않는다. Windows Agent의 Release 출력은 `target/shared-014/agent`에 둔다. `python scripts/shared-trial/package.py`는 허용 목록의 파일만 묶는다. 압축본과 APK에 자격 파일·세션 내용이 없는지 다시 검사한다.
- Android 35 SDK와 개발 서명, Node 24에서 `npm ci --prefix scripts/shared-trial/android --ignore-scripts` 후 `scripts/shared-trial/android/Build.ps1`에 `-Origin`으로 같은 HTTPS 원점을 전달한다. 화면과 SDK를 APK에 내장하고 카메라로 스캔한다. 사용자 세션과 제어 자격은 Android Keystore의 키로 암호화한다.
- 외부 접속을 닫을 때는 원래 관리망에서 `deploy/shared/Access.ps1 -Action Restrict`를 먼저 실행한다. [현재 SSH 포트와 허용 주소](001-aws-guardrails.md#2026-12-19-서울-배포용-ssh-주소-추가), 인증서 갱신용 80이 유지되고 443만 사무실 한 곳으로 제한됐는지 다시 조회한다. CloudFront 설정은 변경하지 않는다.
- 제한이 복구된 뒤에만 필요시 `link-shared`를 중지하고 자동 시작을 해제한다. 기존 프록시로 복구할 경우 백업한 Caddyfile을 복원하고 신규 shared.conf만 백업 경로로 옮긴 뒤 systemd를 다시 읽고 프록시를 재시작한다. 기존 서비스와 `/pilot`의 204·401, 신규 경로 차단을 확인한다. DB와 자격은 삭제하지 않는다.
- 재개할 때는 새 프록시, 관리 주소, 해시, 비허용망 403, 외부 발급 404와 기존 경로 상태를 다시 확인한 뒤 `deploy/shared/Access.ps1 -Action Open`을 적용한다. 인스턴스 IP·관리망·설정이 바뀐 상태에서는 먼저 재검수한다.
