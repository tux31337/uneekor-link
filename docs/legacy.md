# 이전 시험 환경과 운영 기록

현재 설정은 [개발 안내](../README.md)와 [인계 현황](handoff.md)에서 확인한다. 아래 내용은 당시 환경을 재현하거나 복구할 때만 사용한다. 명령은 저장소 루트 기준이다. 과거 시험 계정·USB·로컬 서버·`/pilot`의 자격을 현재 등록과 섞지 않는다.

[014 서울 시험](#서울-외부망-pc-공유-시험) · [USB 등록](#android-개발-앱과-격리-wpf-등록) · [이전 런처](#서울-시험-서버와-windows-런처) · [로컬 검증](#로컬에서-전체-흐름-실행)

## 서울 외부망 PC 공유 시험

**014 시험 로그인은 현재 중단됐다.** 아래 절차와 [외부망 시험 안내](integration/shared-trial.md)는 014로 복구했을 때만 적용한다. 015와 같은 서울 `/shared` 경로를 쓰며 한 번에 한 인증 설정만 동작한다. 두 설정의 DB는 분리한다. `target/shared-014/Uneekor-Link-Shared.zip`에는 서버 주소, TypeScript SDK와 연결 예제, Windows Agent, 설치 스크립트와 가이드가 들어 있다. Android에서는 `target/shared-014/Link-Trial.apk`로 시험한다. 시험 자격은 별도로 전달한다. 014에는 실계정 인증과 회사 API 키를 사용하지 않는다.

이 PC에서는 `node scripts/shared-trial/phone.mjs`로 격리한 런처 설정과 Agent를 함께 열 수 있다. 현재 사용자 전용 시험 계정 QR과 PC 등록 QR은 서로 다르다. 일반 Debug와 동시에 사용하지 않는다. [배포·검증·원복](work/012-shared-pc.md#014-서울-외부망-pc-공유-시험)에 재현 절차와 제한을 기록한다.

## PC 공유와 Windows Agent

**2026-12-16 기획 변경** · [제품 기준](remote-control.md) · [012 설계와 검증](work/012-shared-pc.md) · [담당별 연동](integration/README.md)

| 구분 | 새 `shared-pc` 개발 대상 | 기존 `first-pc` 서울 시험 |
| --- | --- | --- |
| PC 연결 | Windows 로그인 시 실행한 별도 Agent | 로그인한 WPF 런처 |
| 소유권 | PC별 최초 등록자 한 명, 승인받은 Member | 런처와 앱 계정 일치 |
| QR | 런처 설정에서만 표시. 등록된 PC는 Owner를 먼저 표시 | 설정 또는 트레이의 첫 등록 |
| 런처 종료 | Agent 연결 유지, 열기로 시작 | 오프라인 |
| 적용 범위 | 서울 `/shared`, 전용 DB, 회사 계정 확인 | 관리망 `/pilot`, 기존 v4 ZIP 및 일반 Debug 경로 |

아래 서울 시험·직접 연결·모의 실행 절차는 기존 구성을 검증할 때 사용한다. 기존 PC·앱 시험 세션과 새 PC 자격을 혼용하지 않는다.

### PC 공유 로컬 검증

Windows x64, .NET 8 Desktop, Node 24, Rust MSVC와 [로컬 TLS 도구](#tls와-배포-후-검증)를 사용한다. 형제 폴더의 `uneekor-launcher`에서 이번 변경을 포함한 Link 소스를 참조한다. `scripts/account-qr`의 의존성이 없는 경우 해당 폴더에서 `npm ci --ignore-scripts`를 먼저 실행한다.

```powershell
cargo build --workspace --locked
node scripts/smoke-account.mjs --shared-pc
dotnet build windows/Agent/UneekorLinkAgent.csproj --artifacts-path target/agent012
dotnet build windows/Verify/VerifyShared.csproj --artifacts-path target/agent012
node scripts/smoke-account.mjs --shared-agent
```

018 2차에서는 `--shared-pc`와 `--shared-agent` 각각에 `--auto-setup`을 추가한 경우도 확인한다. [해제·재등록 검사](work/018-unlink.md#2차-구현과-검증)는 로컬 임시 DB에서만 실행한다.

018 3차의 [휴대폰과 이메일 OTP 검사](work/018-unlink.md#3차-구현과-검증)는 `node scripts/smoke-account.mjs --controllers`와 `node scripts/smoke-account.mjs --controllers --auto-setup`으로 실행한다. 이 시험이 루프백 계정 서버와 모의 발송기, 임시 키와 DB를 준비한다. 실계정이나 기존 Windows 프로필은 사용하지 않는다.

첫 시험은 모의 계정 3개로 서버 권한과 앱 구독을 검증한다. 명령 접수 후 시작 허가 전에 앱에서 로그아웃하면 실행이 차단되고, 재로그인 후 같은 요청 키로 기존 실패 결과를 받는지도 확인한다. 두 번째 시험은 실제 Agent 프로세스와 모의 런처 사이에서 QR PNG를 판독하고 로컬 통신·저장 자격 복원·창과 장비 명령을 확인한다. 임시 설정과 DB를 사용한다. 시작 프로그램이나 기존 런처를 변경하지 않는다. Windows 사용자 세션에서 실행한다.

### PC 공유 WPF와 WebView2 검증

**019 1~3차**에서는 설치된 런처와 별도 이름을 쓰는 시험용 Agent와 `VerifyWpf.exe`로 실행한다. 위의 로컬 TLS와 서버 빌드, .NET 8 Windows Desktop, WebView2, [런처 빌드 환경](archive/006-wpf-integration.md#새-대화에서-시작할-곳)과 의존성이 준비된 형제 폴더 `uneekor-launcher-web`이 필요하다. 잠금 해제 상태의 시험 PC에서 별도 PowerShell 창을 사용한다. 아래의 `VERIFY_WPF` 빌드는 이 시험 전용이며 설치하거나 전달하지 않는다.

```powershell
$artifacts = 'target/start-019-3'
python scripts/wpf-pilot/check_shared.py
dotnet build windows/Agent/UneekorLinkAgent.csproj --artifacts-path $artifacts
dotnet build windows/Verify/VerifyShared.csproj --artifacts-path $artifacts
$env:LINK_TEST_ARTIFACTS = (Resolve-Path $artifacts).Path
node scripts/smoke-account.mjs --shared-agent
node scripts/smoke-account.mjs --shared-agent --auto-setup
$build = .\scripts\wpf-pilot\Build.ps1 -Configuration Debug
$env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
dotnet build ../uneekor-launcher/tests/GameAvailability/GameAvailability.Tests.csproj --artifacts-path "$artifacts/checks" "-p:LauncherDir=$env:LINK_WPF_DIR"
dotnet "$artifacts/checks/bin/GameAvailability.Tests/debug/GameAvailability.Tests.dll"
dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -p:DefineConstants=VERIFY_WPF --artifacts-path $artifacts -o "$artifacts/publish"
dotnet build windows/VerifyWpf/VerifyWpf.csproj --artifacts-path $artifacts
& "$artifacts/bin/VerifyWpf/debug/VerifyWpf.exe" --focus
node scripts/smoke-account.mjs --shared-wpf
node scripts/smoke-account.mjs --shared-wpf --auto-setup
```

Agent 시험은 구버전 런처, 잠금 응답, 파이프 단절, 트레이 응답, 수락 후 비정상 종료와 v4 재접속을 검사한다. WPF 시험은 임시 프로필과 시험용 창에서 Owner 종료, 게임·타석·업데이트 거절, 지연 종료와 중복 전송, 종료 코드, 동일 PC 온라인 유지, Show 재실행과 설정·파일 유실을 검사한다. [019 2차](work/019-launcher-software.md#2차-구현과-격리-검증)는 네 제품의 모의 판정, 계정 일치·불일치와 로그아웃, 단건 조회와 실행 기록의 분리를 추가로 확인한다. [019 3차](work/019-launcher-software.md#3차-구현과-격리-검증)는 `--shared-pc`, `--shared-agent`, `--shared-wpf`에 각각 `--game-start`를 추가한다. `--auto-setup`과 함께 사용할 수 있다. 이 옵션은 임시 서버에서 v7을 켠다. Agent의 모의 런처로 네 제품의 단독 실행 요청을 확인하고, 격리 WPF에서는 다른 계정의 실행 거절을 확인한다. 실사용 라이선스 인증과 실제 게임 실행은 포함하지 않는다.

[공통 코드 대조](../scripts/wpf-pilot/check_shared.py)는 형제 런처와 통신 코드·명령 순서를 비교한다. [포커스 검사](../windows/VerifyWpf/FocusCheck.cs)는 다른 시험 창을 활성화하고 런처를 열어 최소화·최대화·트레이 복원과 직접 활성화를 비교한다. 검사 도중 다른 창을 선택하면 전경 창 비교가 실패할 수 있다.

**기존 시험 환경**은 `LINK_TEST_ARTIFACTS`를 지정하지 않은 새 PowerShell 창에서 아래 절차를 사용한다.

위의 서버 빌드와 TLS 도구, WebView2 런타임, [런처 빌드 환경](archive/006-wpf-integration.md#새-대화에서-시작할-곳)과 의존성이 설치된 형제 폴더 `uneekor-launcher-web`이 필요하다. 로그인 전후의 점유 검사와 Agent의 [WindowsSession](../windows/Shared/WindowsSession.cs) 기준을 대조한 뒤 두 프로젝트를 각각 빌드한다. 다른 런처나 게임이 실행 중이지 않은 잠금 해제된 Windows 세션에서 아래 명령을 실행한다. 시험 창이 잠시 열리고 최대화된다.

```powershell
$build = .\scripts\wpf-pilot\Build.ps1 -Configuration Debug
$env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -o target/agent012/publish
dotnet build windows/VerifyWpf/VerifyWpf.csproj --artifacts-path target/agent012
node scripts/smoke-account.mjs --shared-wpf
```

자동 등록은 위의 `VerifyShared` 빌드 후 `node scripts/smoke-account.mjs --shared-wpf --auto-setup`으로 검사한다. 두 방식 모두 로컬 시험에서만 공유 QR 표시 중 등록을 해제한 뒤 같은 설치로 다시 등록한다.

[격리 빌드](../scripts/wpf-pilot/Build.ps1)는 런처 프로젝트 복사본에서 출력 삭제와 프로세스 종료 단계를 제외한다. [시험 프로그램](../windows/VerifyWpf/Program.cs)은 이 DLL의 메인 창과 [WebView2 설정 화면](../windows/VerifyWpf/SettingsPage.cs)을 사용한다. [검사](../scripts/account-qr/shared-wpf.mjs)는 모의 계정과 모바일 클라이언트로 QR 등록·승인·회수, 계정 전환과 로그아웃 시 QR 폐기, 창과 장비 상태 초기화, 명령 재전송을 확인한다. 서버보다 Agent가 먼저 시작해도 기존 PC로 복구되는지 검사한다. 종료 후 실행 대상은 임시 시험 프로그램으로 고정한다. 실제 Windows 자동 시작, 일반 런처의 초기화와 로그인, RN 앱과 장비는 별도 검수한다.

### Android 개발 앱과 격리 WPF 등록

[WPF 검증](#pc-공유-wpf와-webview2-검증)의 기존 시험 환경(`target/agent012`) 빌드와 환경 변수를 사용한다. 신뢰하는 시험 PC에서 Link와 런처 웹의 로컬 환경 파일로 [공유 계정 API](../scripts/check-account.mjs)를 확인한다. 휴대폰의 로그인 정보는 로컬 Link 서버가 기존 계정 API로 확인한다. 개인 AWS 시험 세션은 사용하지 않는다.

1. USB 디버깅을 허용한 Android 기기에 로그인된 `uneekor-mobileapp` 개발 빌드를 연다. `EXPO_PUBLIC_LINK_ORIGIN`은 비워 둔다. 휴대폰의 8787 포트에 다른 전달 설정이 없어야 한다. 같은 계정과 USB 원점을 다른 시험 DB에 다시 등록하면 저장된 제어 자격이 바뀔 수 있으므로 전용 시험 계정을 사용한다.
2. `adb devices`에 표시된 대상 기기 번호로 아래 [시험 도구](../scripts/phone/shared-pc.mjs)를 실행한다. Metro 연결은 그대로 둔다.

   ```powershell
   $serial = Read-Host 'Android 기기 번호'
   node scripts/phone/shared-pc.mjs --launcher-web $serial
   ```

3. 휴대폰의 **설정 → Uneekor Link (Dev) → 서버 연결 → PC 등록 QR 스캔**에서 PC의 **Uneekor Link QA** 창을 비춘다. 5분이 지나면 PC에서 **QR 코드 만들기**로 다시 발급한다.
4. 휴대폰에서 **Link QA**를 확인하고 **소유자 등록 신청**을 누른다. PC에서 신청자가 본인일 때만 **Owner로 등록**을 누른다. 휴대폰의 온라인 표시를 확인하고 최소화와 런처 열기를 차례로 눌러 창 상태와 명령 기록을 대조한다. 이 시험의 장비 설정은 비어 있다.
5. 두 계정을 검수할 때는 시작 명령의 마지막에 두 번째 Android 기기 번호를 공백으로 구분해 추가한다. 등록 후 PC에서 공유 QR을 발급하고 두 번째 계정으로 신청한다. Owner 앱의 승인 전·후와 회수 후에 두 번째 앱의 PC 목록과 제어 권한을 확인한다.

시험 창을 닫거나 30분이 지나면 서버와 Agent가 종료되고 임시 DB와 이번 시험의 USB 포트 전달을 정리한다. 종료할 때까지 USB를 연결해 둔다. 재실행하면 새 PC로 등록한다. 일반 런처의 시작, 실제 장비와 Windows 자동 시작은 [별도 시험 PC](#별도-시험-pc-구성)에서 확인한다.

### 별도 시험 PC 구성

**Windows 통합 ZIP** · `target/uneekor-link-shared-pc-win-x64.zip`을 새 폴더에 풀고 [시험 PC 실행 안내](../scripts/shared-pc/README.md)를 따른다. 공유 모드 전용 서버·Caddy, Release Agent와 일반 WPF Debug 런처가 들어 있다. 런처 웹 작업 폴더를 ZIP 해제 폴더 옆에 두고 개발 서버를 먼저 실행한다. Android 개발 앱 한 대 또는 두 대를 USB로 연결한다. 실행 중인 타석과 기존 서울 v4 환경에서는 설치하지 않는다.

런처가 **로드 중**에서 멈추면 런처 웹 폴더에서 `pnpm dev --hostname localhost`로 실행하고 `http://localhost:3004/settings/link/`가 열린 뒤 Debug 런처를 완전히 종료하고 다시 시작한다. IPv6를 먼저 시도하는 Windows에서 개발 서버가 `127.0.0.1`에만 바인딩되면 [런처의 100ms 감지](../../uneekor-launcher/UneekorLauncher/WebViewModule/WebViewStaticHost.cs)가 끝나기 전에 연결되지 않을 수 있다. 이때 런처는 ZIP에 없는 정적 페이지를 선택한다.

1. 압축을 푼 폴더에서 `node scripts/shared-pc/server.mjs --check`로 임시 DB와 HTTPS·USB 경로 분리를 검사한다. 이 검사는 기기 연결이나 영구 설정 없이 실행할 수 있다.
2. `node scripts/shared-pc/server.mjs --serve <기기번호> [두번째기기번호]`로 전용 서버를 켜 둔다. 다른 PowerShell에서 `.\Setup.ps1 -WhatIf`로 미리 본 뒤 시험 PC에 한해 `.\Setup.ps1`로 최초 설정한다. 완전 종료 후 원격 시작을 허용할 때만 `-AllowLaunch`를 추가한다.
3. `launcher\UneekorLauncher.exe`를 열고 런처 설정에서 QR을 발급한다. Windows에 다시 로그인한 뒤에는 웹과 시험 서버만 다시 실행한다. Agent 자동 시작과 기존 PC 복원을 확인한다. 해제할 때는 런처를 닫고 `.\Setup.ps1 -Disable`을 실행한 뒤 Windows에 다시 로그인한다.

[패키지 생성](../scripts/shared-pc/Build.ps1)과 압축 해제 후 [격리 검증](work/012-shared-pc.md#별도-시험-pc용-통합-zip)은 Link 개발 환경에서 수행한다. 이전 Agent 단독 ZIP과 외부 HTTPS 시험 서버를 직접 구성할 때는 아래 절차를 따른다.

#### 서버와 Agent 개별 구성

1. 서버는 `LINK_MODE=shared-pc`와 전용 DB를 사용한다. 기본 DB는 `state/shared-pc.sqlite3`이다. 계정 확인은 `LINK_ACCOUNT_URL`, `LINK_API_KEY_FILE`, 시험 CA가 필요하면 `LINK_ACCOUNT_CA`로 구성한다. 개발용 앱·실행기 토큰은 제거한다. 별도 HTTPS 원점에서 루프백 서버로 연결한다. **설치 자격 발급은 초기 검증용이므로 접근을 제한한 시험 환경에서만 사용한다.** 기존 서울 서버는 이 경로를 제공하지 않는다.
2. [WPF 빌드 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 확인하고 로컬 Agent 연동이 들어간 런처와 런처 웹을 준비한다. 시험 PC에서 런처를 종료한 상태로 새 구성을 적용한다. `windows/Verify`와 `windows/VerifyWpf`의 실행 파일은 격리 시험 전용이다.
3. Agent를 배포 폴더에 게시한다. 아래 원점과 실제 런처 경로를 시험 환경에 맞게 바꾼다. `-WhatIf`는 설정만 미리 확인한다. 적용하려면 이 옵션을 빼고 실행한다.

```powershell
dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -o target/agent012/publish
.\windows\Set-LinkAgent.ps1 -Origin https://link.example.invalid -AgentPath .\target\agent012\publish\UneekorLinkAgent.exe -LauncherPath C:\Uneekor\Launcher\UneekorLauncher.exe -Startup -WhatIf
```

4. [설정 스크립트](../windows/Set-LinkAgent.ps1)는 현재 Windows 사용자의 `%LOCALAPPDATA%\Uneekor\LinkAgent`에 설정을 쓰고 Agent를 실행한다. `-Startup`을 지정하면 사용자 시작 폴더에 바로가기를 추가한다. `-LocalCa`는 루프백 HTTPS 시험에만 사용한다. 런처 종료 후 시작은 `-AllowLaunch`를 명시한 시험 PC에서만 허용한다. 경로는 PC에서 고정하고 서버로 보내지 않는다.
5. 런처를 열고 **Settings → Uneekor Link**에서 QR을 만든다. [앱의 v2 QR 처리](integration/mobile.md#qr-미리보기와-신청)로 신청하고 최초 신청은 PC에서, 이후 사용자 신청은 Owner의 앱에서 확인한다. 앱 명령은 현재 휴대폰의 `controller_token`을 함께 보낸다.

초기 설치에서만 `--initialize`로 PC 자격을 발급받는다. 일반 시작에서 자격이 없거나 검증에 실패하면 새 Owner 등록으로 넘어가지 않는다. 원복하려면 런처를 종료한 뒤 `.\windows\Set-LinkAgent.ps1 -Disable`을 실행하고 Windows에서 로그아웃 후 다시 로그인한다. 시작 바로가기와 활성 설정이 해제되고 기존 PC 자격과 서버 등록은 남는다. 실행 중인 Agent를 강제 종료하지 않는다.

## 서울 시험 서버와 Windows 런처

[실행 안내](integration/pilot.md) · [배포 기록과 원복](archive/011-internal-handoff.md#서울-시험-서버와-런처-v4)

서울 Lightsail의 `/pilot`과 Windows x64 v4를 사용한다. 런처 개발자는 [PC 시험 세션을 한 번 설정](integration/pilot.md#일반-debug-f5)한 뒤 일반 Debug F5로 시작한다. 프론트 개발자는 [전용 ZIP 실행 안내](../scripts/wpf-pilot/frontend.md)를 따른다. 양쪽 모두 같은 PC에서 Link 변경이 포함된 런처 웹을 `pnpm dev`로 실행한다. 정적 웹 빌드는 필요 없다. 창 열기·최소화·최대화와 런처·장비 상태를 제공한다. GameDay는 제외했다.

| 구성 | 현재 동작 |
| --- | --- |
| [공유 프로토콜](../crates/protocol/src/lib.rs) | 버전 1 런처 열기, 버전 2 창 제어·장비 조회·GameDay, 버전 3 장비 상태 자동 전달, 버전 4 창과 장비 상태 자동 전달 및 창 제어 |
| [중앙 서버](../crates/server/src/main.rs) | Axum HTTP·WebSocket, SQLite 기기·요청·결과 저장, 한 PC의 진행 중 명령 합치기, 만료와 단절 복구 |
| [런처 직접 연결 예제](../examples/launcher/LinkClient.cs) | .NET 8 ClientWebSocket, 기기 인증, 하트비트·재접속, 실행 기록과 결과 재전송. WPF 창 처리는 런처에서 연결한다. |
| [PC 공통 모듈](../crates/windows-agent/src/lib.rs) | 서버로 연결, 하트비트·재연결, 실행 전 기록, 관찰 결과 저장·재보고, 같은 저널의 중복 사용 차단 |
| [RN 클라이언트](../packages/mobile-client/src/index.ts) | 의존성 없는 TypeScript 기기·명령 조회, 지원 명령 제출, 초기 스냅샷·실시간 갱신·재연결 |
| [HTML 테스트 페이지](../scripts/console/index.html) | Node 24에서 RN 클라이언트를 사용해 PC 등록 승인, 기기별 지원 명령 전송, 실시간 로그와 결과 확인 |

기존 시험 구성은 [런처 직접 연결](#런처-직접-연결-시험)을 사용한다. 개인 AWS 테스트 서버는 모의 계정에서 [WPF 런처 시험](#wpf-런처-시험), 모의 기기와 C# 콘솔 예제를 지원한다. 기본 개발 모드는 [별도 EXE](../crates/windows-agent/src/main.rs)를 `--simulate`로 시작하는 모의 PC다. [C# DLL 예제](#pc-연결-방식-전환-시험)도 모의 전용이다. 개발 모드는 루프백 PC 한 대, 계정 모드는 계정별로 등록한 PC를 지원한다.

모바일 앱 없이 AWS에서 등록한 PC까지 확인하려면 [HTML 테스트 페이지](#html-테스트-페이지) 또는 [PC 지정 CLI](#모바일-앱-없이-특정-pc로-명령-보내기)를 사용한다. 모의 계정의 코드 승인 방식은 [직접 연결 명세 v1](archive/004-launcher-direct.md)을 참고한다.

## HTML 테스트 페이지

기존 개인 AWS 테스트 서버에 접속하는 관리 PC에서 Node 24 이상으로 실행한다. [개인 서버 검증 절차](#배포-준비와-검증)의 AWS CLI 프로필과 전용 SSH 설정, 등록된 호스트 키, 허용망이 필요하다. `--personal`은 계정·인스턴스·SSH 대상과 HTTPS 상태를 대조한 뒤 모의 계정 자격만 읽는다. 배포나 서버 재시작은 필요 없다.

```powershell
node scripts/console/server.mjs --personal
```

1. [로컬 페이지](http://127.0.0.1:8790/)를 연다. **서버 연결됨**은 AWS 구독의 최신 목록을 받았다는 뜻이다. PC마다 온라인 상태를 별도로 표시한다.
2. [모의 PC](#계정-모드에서-모의-pc-연결) 또는 아래 임시 예제에서 발급한 이름과 코드 12자리를 5분 안에 입력하고 **등록 승인**을 누른다. PC가 자격을 교환하면 목록에 나타난다. 같은 이름은 기기 ID로 구별한다.
3. 대상 PC를 선택하고 온라인일 때 **런처 열기**를 누른다. 계정의 최근 명령 20건 중 선택한 PC의 마지막 결과, 명령 ID, PC 관찰 시각과 서버 기록 시각을 확인한다. 시각은 브라우저 현지 시각이다. 응답이 끊기면 같은 탭에서 해당 명령을 재시도한다. 새로고침해도 응답 대기 중인 기기별 동작과 `request_key`를 유지한다.
4. 브라우저 탭을 숨기면 구독을 해제하고 다시 열면 최신 목록을 받는다. 로컬 서버는 같은 PC의 다른 프로세스에서도 사용할 수 있으므로 신뢰하는 관리 PC에서만 실행하고 종료할 때 터미널에서 Ctrl+C를 누른다.

### 임시 PC로 AWS 통신 확인

이미 빌드한 경우 첫 두 줄을 생략한다. 페이지를 실행한 터미널은 두고 다른 PowerShell에서 아래 두 예제 중 하나를 실행한다. 동시에 시험할 때는 각 예제를 별도 터미널에서 실행한다.

```powershell
cargo build --locked -p link-windows-agent
dotnet build examples/launcher/Launcher.csproj --artifacts-path target/dotnet

node scripts/console/test-pc.mjs simulator --personal --once
node scripts/console/test-pc.mjs launcher --personal --once
```

[임시 PC 도구](../scripts/console/test-pc.mjs)는 등록 요청과 교환을 맡고, 발급받은 기기 자격으로 예제를 실행한다. `--once`는 첫 명령 저장 확인 45초 후 등록을 해제한다. 여러 번 시험할 때는 생략한다. Ctrl+C 또는 등록 후 10분 경과 시에도 해당 기기만 해제한다. 강제 종료 시 해제가 누락될 수 있으므로 터미널의 해제 확인 메시지와 PC 목록을 확인한다.

2026-12-15 [AWS 브라우저 검증](archive/004-launcher-direct.md#005-html-테스트-페이지)에서 모의 PC는 `succeeded / simulated_window_visible`과 관찰 시각을, C# 예제는 `failed / occupancy_unknown`과 빈 관찰 시각을 반환했다. [격리 WPF 검증](archive/006-wpf-integration.md#검증-기록)에서는 실제 메인 창의 `window_visible`과 관찰 시각을 확인했다.

### 첫 PC와 휴대폰 등록 시험

Node 24, [로컬 TLS 도구](#tls와-배포-후-검증)와 Rust 빌드 환경에서 실행한다. 매번 임시 DB와 모의 계정, 모의 런처를 사용한다. 기존 AWS·WPF 시험 설정과 실제 로그인 정보는 필요 없다.

```powershell
npm ci --prefix scripts/account-qr --ignore-scripts
cargo build --locked -p link-server
node scripts/smoke-account.mjs --first-pc
```

첫 검사는 QR 발급·취소·다시 발급, 스캔 후 명시적 등록, 동시 확정과 서버 재시작 뒤 양쪽 기기 자격을 확인한다. 이후 모의 런처와 앱 클라이언트로 장비 상태의 조회·자동 갱신·만료·재구독, 이전 명령 결과와의 분리, 명령 재시도와 실행 허가 전 로그아웃을 확인한다. QR 문자열을 직접 전달하며 실제 카메라와 창 표시는 검증하지 않는다.

별도 서버에서 이 계약을 사용할 때만 `LINK_MODE=first-pc`로 시작한다. 계정 모드의 `LINK_ACCOUNT_URL`, `LINK_API_KEY_FILE` 설정을 사용하고 기본 DB는 `state/first-pc.sqlite3`다. 기존 코드 승인과 등록 해제 경로는 열리지 않는다. 첫 등록만 지원하며 추가·교체·해제는 개발 전이다. 기존 DB와 구버전 서버를 섞지 않는다. [등록 API와 원복](archive/008-device-registration.md#첫-등록-시험-api)을 참고한다.

앱은 로그인한 계정의 `createLinkClient`로 다음 순서를 따른다.

1. `previewFirstPc(qr)`가 반환한 `name`과 이 기기가 계정의 모든 등록 PC를 제어할 수 있다는 안내를 표시한다. 아직 등록되지 않았다.
2. 사용자가 **등록**을 누르면 `controller_token`을 계정별 보안 저장소에 먼저 보관하고 `confirmFirstPc(qr, controller_token)`을 호출한다. 성공 응답의 `default_device_id`가 첫 PC다. 응답이 유실되면 `controllerStatus(controller_token)`의 `device_id`로 확인한다. `null`이면 등록이 확인되지 않은 상태다.
3. `openLauncher(deviceId, requestKey, controllerToken)`으로 대상 PC에 명령을 보낸다. 기존 조회와 구독 방법은 동일하다. 로그아웃·계정 전환 시 구독을 해제하고 이전 계정의 자격과 미리보기를 사용하지 않는다.

#### 첫 등록 서버 배포 설정 검증

위의 Node 의존성과 서버 빌드, Python 3.10 이상, Caddy 2.11.9를 준비한다. Windows에서는 `python`, Linux에서는 `python3`를 사용한다. Caddy가 PATH에 없으면 `CADDY`에 절대 경로를 지정한다.

```powershell
node scripts/account-qr/deployment.mjs
```

[검사 도구](../scripts/account-qr/deployment.mjs)는 [전용 서비스](../deploy/first-pc/link-first-pc.service)의 환경 설정과 [Caddyfile](../deploy/first-pc/Caddyfile)을 읽는다. 시험 도메인과 공인 인증서 발급 설정을 검사한 뒤 루프백의 임시 포트·내부 인증서·새 SQLite로 실행한다. [모의 계정 생성기](../deploy/first-pc/make-mock.py)가 같은 계정의 PC와 앱, 다른 계정 한 개에 각각 별도 토큰과 클라이언트 ID를 만든다. AWS 접속이나 실제 로그인이 필요 없다.

QR 취소·확정, 재시작 전 미확정 QR 거절과 등록 복원, 권한 거절, WSS 구독과 HTTP 명령 결과 일치, 같은 요청 키의 재시도와 새 명령을 검증한다. `window_visible`은 모의 런처가 전송한 결과다. 프록시의 IP별 제한, 문서·계정 경로 차단과 오류 로그의 인증 헤더 제외도 검사한다.

#### 첫 등록용 Linux 패키지

[외부 시험 계획](archive/011-internal-handoff.md#서버-배포안)의 모의 계정 전용 패키지다. Windows에서 Rust의 `x86_64-unknown-linux-musl` 타깃, cargo-zigbuild, Zig, Python 3.10 이상과 curl을 준비한다.

```powershell
python scripts/package-first-pc.py
```

[패키지 생성기](../scripts/package-first-pc.py)는 Linux 서버를 빌드하고 Caddy 배포본의 [SHA-512](../deploy/first-pc/caddy.sha512)를 확인한다. `target/link-first-pc-linux-amd64.tar.gz`에는 두 실행 파일과 설치에 필요한 파일만 포함한다. DB와 자격은 포함하지 않는다. 출력된 SHA-256을 전송 후 다시 확인한다.

1. 배포가 결정되면 전용 Ubuntu 24.04 x86_64 호스트에서 소유자만 접근하는 빈 폴더에 압축을 푼다. 시험용 DNS 이름을 `LINK_DOMAIN`에 지정한다. 소문자 호스트 이름만 입력한다. 기존 서버 전환 시 [백업과 원복](archive/011-internal-handoff.md#전환과-복구)을 먼저 준비한다.
2. `sudo bash install.sh "$LINK_DOMAIN"`으로 [설치](../deploy/first-pc/install.sh)하고 서비스 설정을 검사한다. 설치만으로 서비스를 시작하거나 자동 시작을 설정하지 않는다. 최초 설치 시 `/etc/link-first-pc/mock/`에 만든 모의 자격을 재설치 때 유지한다. 도메인이 다르거나 첫 등록 서비스가 실행 중이면 설치가 중단된다. 자격 파일과 변환된 Caddy 설정을 출력하지 않는다.
3. 기존 `link-proxy`와 `link-server`가 같은 포트를 사용한다. 두 조합이 동시에 기동하지 않도록 기존 서비스와 자동 시작 설정, TCP 80·443·8787·9443 점유 여부를 확인한다. 22·443은 우선 관리망으로 제한하고 80은 인증서 발급·갱신에 사용한다. 8787·9443은 루프백에만 둔다.
4. `sudo systemctl start link-first-pc`로 [프록시](../deploy/first-pc/link-first-pc-proxy.service)와 서버를 기동한다. `systemctl is-active link-first-pc-proxy link-first-pc`, `ss -ltn`으로 상태와 주소를 확인한다. 관리망에서 시험 도메인의 공인 TLS, `/healthz` 204, 미인증 `/v1/devices` 401, `/accounts/info`와 문서 경로 404를 확인한다. 시험 종료 시 `sudo systemctl stop link-first-pc link-first-pc-proxy`로 함께 중지한다.

등록과 명령은 `/var/lib/link-first-pc/first-pc.sqlite3`에 유지된다. 재시작 시험은 `sudo systemctl restart link-first-pc`로 진행한다. 기존 `account` DB나 실계정 자격을 사용하지 않는다. 외부 공개와 시험 계정 연동은 [별도 결정 사항](archive/011-internal-handoff.md#계정-정보와-외부-시험-조건)이다.

#### WPF 첫 등록 자동 시험

Windows에서 같은 상위 폴더의 [런처 Link 소스](../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs), .NET 8 Windows Desktop 런타임과 SDK, [로컬 TLS 도구](#tls와-배포-후-검증)를 준비한다. 위의 서버 빌드 후 Link 루트에서 실행한다.

```powershell
dotnet build scripts/wpf-first-pc/Verify.csproj --artifacts-path target/wpf-test
node scripts/smoke-account.mjs --wpf-first-pc
```

[시험 프로그램](../scripts/wpf-first-pc/Program.cs)은 숨긴 트레이 등록 창과 웹 설정용 응답의 QR 이미지를 판독한다. 중복 발급 차단, 다른 화면의 QR 접근 차단, 취소와 오너 변경, 모의 휴대폰의 등록 확정, 재로그인 후 이름과 연결 복원, 명령과 로그아웃을 확인한다. 모의 센서의 연결·해제·교체를 자동으로 전송하고 수동 조회 결과와 관찰 시각을 대조한다. 이 자동 시험은 실제 WebView2 화면을 띄우지 않으며 실행 중인 런처와 실계정을 사용하지 않는다.

#### 런처 설정에서 첫 PC 등록

1. 같은 PC의 `uneekor-launcher-web`에서 `pnpm dev`를 실행한다. 3004번 포트에 이 개발 서버가 이미 실행 중이면 그대로 사용한다. [Debug 런처](../../uneekor-launcher/UneekorLauncher/WebViewModule/WebViewStaticHost.cs)는 시작할 때 `http://localhost:3004`를 확인한다. [새 설정 메시지](integration/launcher.md#설정-화면과-네이티브-연동)를 지원하는 Debug 빌드로 시험하며 웹 정적 빌드는 필요 없다. [빌드 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 확인한다.
2. 아래 실계정 시험과 같은 환경에서 Link 루트의 `node scripts/wpf-first-pc/local.mjs --launcher-web`를 실행한다. 출력된 주소와 CA를 **런처 전용 셸에만** 설정하고 그 셸에서 새 Debug 런처를 시작한다. 실행 중인 구버전 런처에는 적용되지 않는다.
3. 오너로 로그인한 뒤 **Settings → Uneekor Link**에서 PC 이름을 확인하고 **QR 코드 만들기**를 누른다. 같은 계정의 앱에서 5분 내에 확정한다. 등록과 연결을 각각 확인한다. 화면을 나가면 발급한 QR의 취소를 시도한다.

일반 브라우저에서는 등록 QR을 발급할 수 없다. 개발 서버에는 Link 시험 설정이 꺼져 있어도 메뉴가 보인다. 안내만 나오면 로컬 시험은 런처를 시작한 셸의 로컬 주소와 CA를, 서울 시험은 [다시 시도 안내](integration/pilot.md#다시-시도)를 확인한다. 실제 휴대폰 스캔에는 양쪽에서 접근 가능한 시험 환경과 앱의 등록 기능이 필요하다. 현 로컬 서버는 PC 전용이다. 아래 `--controller`로 설정 화면에서 발급한 QR을 판독할 수 있다.

#### WPF 실계정 첫 등록 시험

일반 Debug 런처에서 [실계정 첫 등록과 창 표시](archive/009-team-pilot.md#실계정-첫-등록과-창-표시)를 재현한다. 위 자동 시험의 빌드와 [공유 API 및 QR 로그인 설정](#qr로-시험-세션-확인)을 준비한다. Windows PowerShell 5.1에서 같은 상위 폴더의 `uneekor-launcher\Build\Debug\UneekorLauncher.exe`를 사용한다. [빌드와 시작 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 먼저 확인한다. 실제 앱의 Link 등록 화면이 연결되기 전까지 PC에서 TypeScript로 제어 기기를 대신한다.

```powershell
node scripts/wpf-first-pc/local.mjs --launcher-web --controller
```

1. [런처 웹 개발 서버](#런처-설정에서-첫-pc-등록)가 준비되면 [전용 서버](../scripts/wpf-first-pc/local.mjs)가 출력하는 두 줄을 **새 런처 전용 PowerShell**에만 설정한다. 같은 셸에서 Debug 런처를 열어 오너로 로그인한다. 기존 코드 승인용 시험 주소나 개인 AWS에 실제 로그인 토큰을 보내지 않는다.
2. 시험 터미널에 `login`을 입력한다. 표시된 루프백 주소를 같은 PC에서 열고 **시험 로그인 QR**을 3분 안에 휴대폰으로 스캔해 런처 오너와 같은 계정으로 승인한다. 이 단계에서는 PC가 등록되지 않는다.
3. 런처의 **Settings → Uneekor Link → QR 코드 만들기**로 **등록 QR**을 띄운다. 트레이의 별도 등록 창은 닫아 둔다. QR 전체가 보이게 두고 터미널에서 `scan`을 입력한다. [판독기](../scripts/wpf-first-pc/ReadRegistration.ps1)는 Debug 런처의 `localhost:3004/settings/link/`에서 등록 이미지 영역만 메모리로 읽는다. 트레이 등록 창이 열려 있으면 해당 창만 검사한다. 404가 나오면 계정 일치 여부와 만료·취소 여부를 확인한다.
4. PC 이름과 권한을 확인하고 `register`를 입력한다. 등록 완료와 연결 상태를 확인한 뒤 런처를 트레이로 숨긴다. 온라인 안내 후 `open`을 입력한다. [시험 클라이언트](../scripts/wpf-first-pc/controller.mjs)는 한 번 명령을 보내고 구독 결과와 서버 조회를 대조한다. 명령 ID, 상태, 결과, PC 관찰·서버 기록 시각(ms)을 실제 창 표시와 확인한다.
5. 종료 시 이번 시험 로그인만 로그아웃하고 이전 토큰의 401을 확인한다. 시험 서버는 최대 15분간 유지되며 종료 시 임시 DB와 인증서를 제거한다. 종료 확인에 실패하면 [시험 로그인 정리 안내](#qr로-시험-세션-확인)를 따른다. 런처를 정상 종료하고 전용 셸을 닫은 뒤 시험 설정 없이 다시 연다.

제어 시험 없이 서버만 열려면 `--controller`를 생략한다. 이때는 Enter로 서버를 종료한다. 두 모드 모두 아래 설정이 적용된다.

- `UNEEKOR_LINK_FIRST_PC_ORIGIN`은 HTTPS의 localhost 또는 127.0.0.1 원점만 허용하며 `UNEEKOR_LINK_FIRST_PC_CA`에 전용 PEM 파일이 필요하다. `UNEEKOR_LINK_TEST_ORIGIN`을 함께 지정하면 두 모드 모두 시작하지 않는다.
- 로그인 후 트레이의 **Settings → Uneekor Link**에서 PC 이름을 확인하고 **Create registration QR**을 누른다. 5분 내에 같은 계정의 앱에서 확정한다. 창을 닫거나 오너가 바뀌면 미확정 QR을 취소한다. 통신 단절로 취소에 실패하면 서버의 만료 시각까지 유효할 수 있다.
- PC 자격은 QR 표시 전에 Windows 사용자 DPAPI로 보호해 `%LOCALAPPDATA%\Uneekor\LinkFirstPc`에 서버와 오너별로 저장한다. 확인된 PC는 로그인 시 다시 연결한다. 인증 오류로 연결이 중단돼도 자격을 보존한다. 시험을 끄려면 전용 변수를 제거하고 런처를 다시 시작한다.

### WPF 런처 시험

수정된 `uneekor-launcher` 소스로 빌드한 시험 PC에서만 사용한다. 배포본에는 반영하지 않았다. 빌드 전 [출력 폴더 삭제와 프로세스 종료 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 확인한다. 현재 모의 계정은 런처에 로그인한 사용자와 요청자가 같은 사람인지 확인하지 않는다.

1. 관리 PC에서 위 HTML 페이지를 실행한다. 시험 런처를 시작할 PowerShell에만 `$env:UNEEKOR_LINK_TEST_ORIGIN = 'https://<기존 테스트 서버 주소>'`를 지정한다. 경로·쿼리·계정 정보는 넣지 않는다. 모의 계정 자격은 관리 PC에서만 사용한다.
2. 같은 셸에서 시험 런처를 실행하고 로그인한다. 최초 등록 창에 표시된 `WPF-` 이름과 코드 12자리를 5분 안에 HTML에서 승인한다. 승인 후 기기 ID와 온라인 여부를 확인한다. 코드가 만료되면 다시 로그인한다.
3. 트레이 또는 최소화 상태에서 **런처 열기**를 누른다. 이미 보이면 상태만 확인한다. 복원할 때 로컬 앱 연결이나 실행 중인 시뮬레이터가 있으면 `simulator_busy`, 점유를 확인할 수 없으면 `occupancy_unknown`을 반환한다. Windows 잠금 중에는 `session_locked`를 반환한다.
4. 로그아웃하거나 완전히 종료하면 오프라인이 된다. 시험을 끄려면 해당 셸을 닫거나 `Remove-Item Env:UNEEKOR_LINK_TEST_ORIGIN` 후 런처를 다시 시작한다. 등록은 별도로 관리 PC에서 [소유자 API](archive/004-launcher-direct.md#기기-등록과-인증)로 해당 시험 기기만 해제한다. 런처가 401을 받으면 저장 자격을 지우고 재접속을 중지한다.

기기 자격은 Windows 사용자 DPAPI로 보호하고 `%LOCALAPPDATA%\Uneekor\LinkTest` 아래 서버와 로그인 계정별로 나눠 보관한다. 실행 기록은 기기 ID별로 남긴다. 시험용 주소를 설정하지 않으면 Link 연결을 시작하지 않는다.

다른 테스트 계정 서버에서는 두 도구 모두 `--personal`을 생략하고 Node 프로세스에만 `LINK_ORIGIN`(HTTPS), `LINK_ACCESS_TOKEN`, `LINK_CLIENT_ID`를 제공한다. 브라우저에 계정이나 기기 토큰을 입력하지 않는다. 로컬 서버 검사는 `node --test scripts/console/server.test.mjs scripts/ip.test.mjs`로 실행한다.

#### 로컬에서 WPF 연결 수 확인

같은 PC에서 [로컬 TLS 도구](#tls와-배포-후-검증)와 Debug 런처를 준비한다. [시험 도구](../scripts/smoke-account.mjs)는 매번 임시 DB와 인증서로 루프백에 모의 계정 API, Link 서버, HTML 페이지를 연다. AWS 로그인은 필요 없다. WPF의 실제 오너 로그인에는 기존 Uneekor API를 사용한다.

```powershell
cargo build --locked -p link-server
node scripts/smoke-account.mjs --wpf-local
```

1. 출력된 HTML 주소를 열고 **서버 연결됨**을 확인한다. 별도 PowerShell에서 시험 주소 없이 런처에 로그인했을 때 등록 창이 없고 연결되지 않는지 확인한 뒤 런처를 트레이에서 완전히 종료한다.
2. 런처 전용 PowerShell에 도구가 출력한 `UNEEKOR_LINK_TEST_ORIGIN`과 `LINK_AGENT_CA` 설정 두 줄을 적용한다. 같은 창에서 Debug 런처를 시작하고 오너 로그인 또는 세션 복원 후 위 절차로 등록을 승인한다.
3. HTML에서 해당 기기가 온라인이고 터미널의 누적 연결 시도와 현재 연결이 각각 1인지 확인한다. 같은 오너의 토큰 갱신이 실제로 완료된 뒤에도 기기 ID와 두 수가 유지돼야 한다. 누적 시도에는 실패와 재연결도 포함된다. 계정 전환이나 종료 후에는 이전 기기가 오프라인이어야 한다.
4. 런처를 완전히 종료하고 시험 셸을 닫는다. 도구에서 Enter를 누르면 이번 로컬 서버의 등록을 해제하고 임시 파일을 정리한다. 15분 후에도 자동 정리된다. 종료한 런처의 로컬 자격 파일과 저널은 남을 수 있다. 다음 시험은 새 주소와 인증서를 사용한다.

#### 런처 창과 장비 상태 시험

[로컬 WPF 시험](#로컬에서-wpf-연결-수-확인) 2번에서 런처 전용 PowerShell의 주소와 CA 설정에 아래 한 줄을 추가하고 변경된 **Debug** 런처를 시작한다. 일반 런처의 빌드 이벤트는 [빌드 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 따른다.

```powershell
$env:UNEEKOR_LINK_CONTROLS = '1'
```

PC에서 등록을 승인한 뒤 Link 시험 페이지를 사용한다. 모바일 앱이 없어도 같은 명령을 보낼 수 있다. 로컬 Debug 런처는 버전 3으로 접속한다. 버전 2도 추가 버튼을 지원하며 장비 상태 자동 전달은 버전 3부터 지원한다. 이 설정 없이 연결한 런처와 모의 실행기는 기존 **런처 열기**만 지원한다.

1. **창 최소화 → 창 최대화**를 한 번씩 누른다. 각 결과가 `window_minimized`, `window_maximized`인지 확인한다. 두 동작 모두 런처 프로세스와 연결을 유지한다.
2. 선택한 PC 이름 아래의 **장비**와 관찰 시각을 확인한다. 런처에서 장비를 선택하고 평소 장비 사용 절차를 따라 연결·해제할 때 자동으로 바뀌는지 먼저 본다. **장비 상태 확인**은 같은 판정을 즉시 다시 요청한다. 네트워크 응답만 확인한 경우에는 실제 연결·샷 준비·라이선스 유효성을 알 수 없다. [모델별 근거와 실기 절차](archive/010-launcher-controls.md#장비-연결-상태-전달)를 참고한다.
3. **GameDay 상태**로 설치·실행 상태를 확인한다. **GameDay 실행**은 확인 창에서 동의하면 실제 실행을 시도한다. 실행 중인 게임은 다시 시작하지 않는다. `gameday_unconfirmed`가 나오면 먼저 상태를 다시 조회한다. [판정과 실기 범위](archive/010-launcher-controls.md)를 참고한다.
4. 위 로컬 시험 4번대로 시험 서버와 전용 셸을 정리한다. 기존 프로세스나 배포본에는 설정이 적용되지 않는다.

### 휴대폰 한 대로 런처 열기

[WPF 런처 시험](#wpf-런처-시험)에서 승인한 `launcher` 기기 ID를 사용한다. 신뢰하는 시험 PC에서만 실행한다. **8790 관리 콘솔과 8792 승인 화면은 공유하지 않는다.** AWS 계정 자격은 관리 PC에 둔다.

#### USB 없는 LTE 시험

Android에서 USB를 빼고 Wi-Fi·테더링·VPN을 끈다. 휴대폰에 앱 설치나 USB 디버깅은 필요 없다. 관리 PC에는 개인 프로필과 전용 SSH 설정, `scripts/.env` 키와 Node 24가 필요하다. [시험 도구](../scripts/phone/wireless.mjs)는 임시 443 허용과 AWS 시험 화면 배포, 적용 및 복구 시 프록시 재시작을 포함한다. 이때 기존 연결이 잠시 끊길 수 있으므로 [007 시험 범위](archive/007-lte-direct.md#usb-없이-시작하는-절차)를 승인받은 회차에만 실행한다.

```powershell
npm ci --prefix scripts/phone --ignore-scripts
$env:LINK_LAUNCHER_ID = '<등록된 온라인 런처 기기 ID>'
node scripts/phone/wireless.mjs --personal
```

1. QR 의존성이 설치돼 있다면 첫 줄은 생략한다. 온라인 런처가 한 대뿐이면 기기 ID 설정도 생략할 수 있다. **PC**에서 [승인 화면](http://127.0.0.1:8792/)을 열고 대상 ID를 확인한다. 휴대폰 카메라를 준비한 후 **첫 QR 표시**를 누른다.
2. **휴대폰**에서 15초 안에 첫 QR을 스캔하고 주소를 연다. 일회성 HTTP 페이지에 보이는 6자리 번호를 PC에 입력한다. 이 화면에서는 로그인 정보나 다른 값을 입력하지 않는다. 번호가 틀리면 허용하지 않는다.
3. 잠시 후 PC에 나타나는 **두 번째 QR**을 스캔한다. 주소는 개인 AWS의 HTTPS `/phone/`이며 일회용 초대가 필요하다. 인증서 경고가 나오면 중지한다. 양쪽에 새로 표시된 번호가 같을 때만 2분 안에 PC에서 승인한다.
4. 휴대폰에서 **런처 열기**를 누른다. PC 창과 양쪽 명령 ID, 휴대폰의 `succeeded` 및 `window_visible`을 확인한다. 런처를 최소화하고 다른 창을 최대화한 상태에서 다시 눌러 실제로 런처가 드러나고 기존 포커스가 유지되는지 확인한다. 휴대폰은 AWS로 직접 요청하고 PC의 브라우저는 승인만 담당한다.
5. PC에서 **시험 종료 및 원복**을 누르고 터미널에서 임시 경로와 방화벽 원복 결과를 확인한다. 창만 닫으면 즉시 종료되지 않는다. 휴대폰 세션은 발급 시점부터 최대 8분이다. 중단 시 [회수 기록](#android-lte-직접-접속-시험)과 [프록시 복구 절차](archive/007-lte-direct.md#usb-없이-시작하는-절차)를 확인한다.

#### USB 또는 사설망 중계 시험

[휴대폰 중계](../scripts/phone/server.mjs)는 127.0.0.1의 8791(휴대폰 화면)과 8792(PC 승인)에만 바인딩한다.

**Android USB 시험**에는 Node 24 이상, USB 디버깅을 허용한 본인 Android 한 대와 Chrome이 필요하다. 휴대폰에서 PC까지는 USB, PC에서 AWS까지는 기존 허용망 HTTPS를 쓴다.

```powershell
adb devices -l
adb reverse --list
adb reverse --no-rebind tcp:8791 tcp:8791
$env:LINK_LAUNCHER_ID = '<등록된 런처 기기 ID>'
node scripts/phone/server.mjs --personal --usb
```

1. 기기 한 대만 `device`인지 확인하고 기존 8791 매핑이 있으면 덮어쓰지 않는다. [PC 승인 화면](http://127.0.0.1:8792/)에서 대상 ID를 확인하고 **연결 시작**을 누른다.
2. 휴대폰 Chrome에서 `http://localhost:8791/`을 열고 **USB 연결 요청**을 누른다. PC와 휴대폰의 6자리 번호가 일치할 때만 2분 안에 PC에서 승인한다. USB 모드는 localhost 전용이며 기기의 다른 앱도 연결을 시도할 수 있다. 승인한 브라우저에서만 15분간 명령을 보낼 수 있다.
3. 휴대폰에서 **런처 열기**를 누르고 창과 결과를 확인한다. 응답이 불확실하면 **같은 요청 재시도**를 누른다. PC에서 **서버 전송 차단**을 누르면 이 중계만 AWS 요청을 중지한다. 복구 후 자동 실행되지 않는지 확인한다.
4. PC에서 **연결 폐기** 후 Ctrl+C로 중계를 종료한다. 이번에 추가한 매핑만 `adb reverse --remove tcp:8791`로 해제하고 `adb reverse --list`로 확인한다. 시험용 WPF 등록도 위 절차로 해제한다.

**사설망 HTTPS 시험**은 [접속 및 정책 확인](archive/006-wpf-integration.md#준비와-구현-순서) 후에만 진행한다. 승인된 프록시가 허용한 폰 한 대만 8791로 전달하고 원래 Host를 보존하며 `X-Forwarded-Proto: https`와 단일 `X-Forwarded-For`를 실제 연결 정보로 덮어써야 한다. 중계 자체는 프록시나 VPN을 구성하지 않는다.

```powershell
npm ci --prefix scripts/phone --ignore-scripts
$env:LINK_PHONE_ORIGIN = 'https://<전용 HTTPS 호스트와 포트>'
$env:LINK_PHONE_IP = '<허용한 휴대폰의 사설망 IPv4>'
$env:LINK_LAUNCHER_ID = '<등록된 런처 기기 ID>'
node scripts/phone/server.mjs --personal
```

PC에서 **연결 시작**을 누르고 휴대폰으로 일회용 QR을 스캔한다. 이후 번호 대조와 종료 절차는 USB와 같다. 종료 시 전용 공유와 임시 접근 권한도 해제한다. 로컬 검사는 QR 의존성 설치 후 `node --test scripts/phone/server.test.mjs`로 실행한다.

## 런처 직접 연결 시험

[.NET 8 콘솔 예제](../examples/launcher/Program.cs)는 Rust DLL 없이 `/v1/agent`에 연결한다. [로컬 TLS 검사 준비](#tls와-배포-후-검증) 후 아래 명령을 실행하면 임시 서버와 계정, 인증서, 기기 자격을 만들어 검증하고 정리한다. Windows에서 .NET 8 대상 빌드와 실행이 가능한 SDK를 사용한다.

```powershell
cargo build --workspace --locked
dotnet build examples/launcher/Launcher.csproj --artifacts-path target/dotnet
node scripts/smoke-account.mjs --launcher
```

로컬에서 `--launcher`를 사용하면 같은 이름의 모의 기기 지정 검사에 이어 기기 모드 구분, C# WSS 명령 수신, 미확인 결과 재전송, 서버 재시작 후 재접속, 하트비트와 등록 해제를 검사한다. 콘솔에는 점유 정보가 없으므로 **`failed / occupancy_unknown`이 정상**이다. 실제 UI 서비스 연결 후에만 `window_visible`을 보고한다.

수동 루프백 시험은 [개발용 프로세스](#개발용-프로세스-실행) 예시에서 서버 시작 전에 `$env:LINK_DEV_MODE = 'launcher'`, `$env:LINK_SERVER_DB = 'state/launcher-server.sqlite3'`를 설정한다. 두 모드는 DB를 분리한다. `$linkAgent` 시작 줄을 아래로 교체하고 나머지 명령은 동일하게 실행한다. 시험 전용 PowerShell에서 진행하고 종료 후 해당 창을 닫는다.

```powershell
$linkAgent = Start-Process -FilePath 'dotnet' -ArgumentList 'target/dotnet/bin/Launcher/debug/Launcher.dll' -PassThru -WindowStyle Hidden
```

계정 서버에서는 [등록 절차](archive/004-launcher-direct.md#기기-등록과-인증)로 `mode: "launcher"` 기기를 새로 등록한다. 예제는 `LINK_ORIGIN`(HTTPS), `LINK_DEVICE_ID`, `LINK_AGENT_TOKEN`을 받아 실행한다. 실행 기록은 `LINK_JOURNAL_DIR` 또는 기본값 `state/launcher` 아래 기기 ID별로 보관한다. 임시 등록부터 해제까지 자동으로 확인하려면 [원격 검사](#tls와-배포-후-검증)를 사용한다.

## 개인 AWS 테스트 서버

AWS의 리전은 서버를 둘 지역이고, 인스턴스는 그 지역에서 빌리는 가상 컴퓨터 한 대다. 서울(`ap-northeast-2`) Lightsail 인스턴스에 Linux 실행 파일과 Caddy를 올리고 두 서비스를 systemd로 관리한다. 메모리 512MB에서도 빌드 부하를 피하도록 Windows에서 미리 컴파일한다. 아래 절차는 개인 모의 테스트 전용이다. 기존 Docker Compose 배포와 로컬 개발 절차는 별도로 유지한다.

### 비용과 주소

2026-12-14 서울 가격표 기준 USD, 세금·전송 초과·추가 디스크·스냅샷 제외. 무료 크레딧이 확인되기 전에는 정상 요금으로 계산한다. [Lightsail 요금](https://aws.amazon.com/lightsail/pricing/) · [무료 이용 조건](https://aws.amazon.com/free/compute/lightsail/) · [EC2](https://aws.amazon.com/ec2/pricing/on-demand/) · [EBS](https://aws.amazon.com/ebs/pricing/) · [공인 IPv4](https://aws.amazon.com/vpc/pricing/)

| 선택지 | 월 예상액 | 기준 |
| --- | ---: | --- |
| Lightsail IPv6 전용 | $3.50 | IPv4 전용 네트워크에서 직접 연결 불가 |
| Lightsail `nano_3_0` | $5 | 공인 IPv4, 2 vCPU, 512MB RAM, SSD 20GB, 전송량 1TB |
| Lightsail `micro_3_0` | $7 | 공인 IPv4, RAM 1GB, SSD 40GB, 전송량 2TB |
| EC2 Linux t4g.nano | 약 $8.18 | ARM용 별도 빌드 필요. 730시간 × ($0.0052 + IPv4 $0.005) + gp3 8GB × $0.0912 |

도메인을 구매하지 않고 [Let’s Encrypt의 약 6일짜리 IP 인증서](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)를 사용한다. [개인용 Caddy 설정](../deploy/personal/Caddyfile)이 발급·갱신을 담당한다. 휴대폰과 PC 모두 같은 `https://공인IPv4`로 접속한다. 별도 DNS, 로드 밸런서, RDS, 고정 IP를 생성하지 않는다. [기본 IPv4는 중지 후 기동 시 변경된다](https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-public-ip-and-private-ip-addresses-in-amazon-lightsail.html). 변경 시 기존 주소로 자격을 보내지 말고 새 IP로 설치 스크립트를 다시 실행한 뒤 클라이언트 주소와 SSH 호스트 키를 확인한다.

### 배포 준비와 검증

아래는 초기 설치 절차다. 2026-12-17부터 서울 호스트의 기존 서비스는 프록시에서 관리망을 검사한다. 현재 배포를 변경하거나 되돌릴 때는 [014의 접근 제어와 복구 순서](work/012-shared-pc.md#014-서울-외부망-pc-공유-시험)를 따른다. 공개된 443에서 기존 프록시 설정을 그대로 복원하면 접근 제한이 사라진다.

1. 개인 프로필로 계정을 확인하고 **비용 승인 후에만** 전용 Lightsail Ubuntu 24.04 x86_64 인스턴스 한 대를 만든다. 예시 이름은 `uneekor-link-test`다. 전용 SSH 키를 사용하고 TCP 22(SSH)와 443(HTTPS/WSS)은 관리망의 공인 IPv4 한 개(`/32`)로 제한한다. TCP 80은 HTTP-01 인증서 발급·갱신을 위해 모든 IPv4에 허용한다. UDP 443과 IPv6에는 공개 규칙을 추가하지 않는다. 8787과 9443은 외부에 열지 않는다.
2. Rust Linux musl 타깃과 cargo-zigbuild, Zig를 준비한다. Linux 호스트의 SSH 키 지문을 Lightsail에서 제공하는 호스트 키와 대조하고 전용 설정의 호스트 키 목록에 등록한다. 아래 Windows 예시에서는 전용 설정 파일을 `-F`로 지정한다. `link-personal`은 이 호스트의 ubuntu 사용자와 전용 키를 가리킨다.

```powershell
$awsArgs = @('--profile','uneekor-link-personal','--region','ap-northeast-2','--no-cli-pager')
$account = aws sts get-caller-identity @awsArgs --query Account --output text
if ($LASTEXITCODE -ne 0 -or $account -notmatch '^\d{8}4606$') { throw 'Check personal AWS account' }
$name = 'uneekor-link-test'
$ip = aws lightsail get-instance @awsArgs --instance-name $name --query instance.publicIpAddress --output text
if ($LASTEXITCODE -ne 0 -or $ip -notmatch '^\d+(\.\d+){3}$') { throw 'Check instance IP' }
$sshConfig = "$env:USERPROFILE\.ssh\uneekor-link-test\config"
$sshArgs = @('-F', $sshConfig, '-o', 'StrictHostKeyChecking=yes')
$target = ssh @sshArgs -G link-personal
if ($LASTEXITCODE -ne 0 -or $target -notcontains "hostname $ip" -or $target -notcontains 'user ubuntu' -or $target -notcontains 'port 22') { throw 'Check SSH target' }
cargo build --locked -p link-windows-agent
if ($LASTEXITCODE -ne 0) { throw 'Agent build failed' }
cargo zigbuild --locked --release -p link-server --target x86_64-unknown-linux-musl
if ($LASTEXITCODE -ne 0) { throw 'Linux build failed' }
ssh @sshArgs link-personal 'mkdir -p -m 700 ~/link-stage'
if ($LASTEXITCODE -ne 0) { throw 'Check staging directory' }
scp @sshArgs target/x86_64-unknown-linux-musl/release/link-server deploy/personal/Caddyfile deploy/personal/install.sh link-personal:link-stage/
if ($LASTEXITCODE -ne 0) { throw 'Upload failed' }
ssh @sshArgs link-personal "cd link-stage && sudo bash install.sh $ip"
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
curl.exe -i "https://$ip/healthz"
```

3. [설치 스크립트](../deploy/personal/install.sh)는 위 세 파일만 필요하다. 서버에서 Caddy 2.11.9를 다운로드해 SHA-512를 검증하고 최초 실행 시 테스트 전용 키·토큰·클라이언트 ID를 생성한다. 소스 트리, 기존 DB, 운영 키, 로컬 `.env`를 복사하지 않는다. `link-server`는 계정 모드로 루프백에서 실행하며 `https://localhost:9443/accounts/info`의 모의 계정 한 개만 사용한다. 내부 인증서는 이 서버 프로세스만 신뢰한다. 일반 사용자 계정이나 운영 자격을 입력하지 않는다.
4. HTTPS가 204를 반환하고 인증서 검증이 성공한 후 같은 PowerShell에서 아래 검사를 실행한다. 테스트 자격은 SSH로 받아 해당 프로세스에만 제공한다. 키 파일이나 토큰을 로그에 출력하지 않는다. `Restart the test link-server now`가 표시되면 180초 안에 다른 PowerShell에서 `ssh -F "$env:USERPROFILE\.ssh\uneekor-link-test\config" -o StrictHostKeyChecking=yes link-personal 'sudo systemctl restart link-server'`를 실행한다. 명령 ID와 관찰 시각을 포함한 이전 결과, 동일 키 재전송, 자동 재접속, 새 명령, 기기 해제를 확인한다. 같은 PC에서 두 클라이언트를 실행하면 인터넷 경유를 확인할 수 있다. LTE 휴대폰과 가정용 PC의 망 분리 검증은 별도다.

```powershell
& {
    $prior = $env:LINK_ACCESS_TOKEN, $env:LINK_CLIENT_ID, $env:LINK_ORIGIN
    try {
        $env:LINK_ORIGIN = "https://$ip"
        $env:LINK_ACCESS_TOKEN = ssh @sshArgs link-personal 'sudo sed -n s/^TEST_ACCESS_TOKEN=//p /etc/link-personal/test.env'
        $env:LINK_CLIENT_ID = ssh @sshArgs link-personal 'sudo sed -n s/^TEST_CLIENT_ID=//p /etc/link-personal/test.env'
        if ($env:LINK_ACCESS_TOKEN -notmatch '^[a-f0-9]{64}$' -or $env:LINK_CLIENT_ID -notmatch '^[a-f0-9]{32}$') { throw 'Check test credentials' }
        node scripts/smoke-account.mjs --remote --wait-restart
    } finally {
        $env:LINK_ACCESS_TOKEN, $env:LINK_CLIENT_ID, $env:LINK_ORIGIN = $prior
    }
}
```

### 다른 네트워크에서 테스트하기

집에서 테스트할 때는 **집 네트워크에 연결된 PC**에서 아래 명령을 실행한다. 같은 공인 IPv4를 쓰는 휴대폰도 함께 허용된다. VPN이나 LTE·5G에서는 출구 IP가 달라질 수 있다.

```powershell
node scripts/ip.mjs status
node scripts/ip.mjs add
```

- **준비** · Node 24 최신 패치와 AWS CLI 2.32 이상을 사용한다. 새 PC에는 본인이 보관한 `scripts/.env`를 안전하게 옮기고 본인만 읽을 수 있게 한다. [예시 파일](../scripts/.env.example)은 형식만 보여 준다. 루트 폴더의 배포용 `.env`와 구분한다. 개인 AWS 로그인은 [AWS CLI 안내](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)에 따라 `aws login --profile uneekor-link-personal`로 진행한다.
- **키와 접근 권한** · [로컬 도구](../scripts/ip.mjs)는 파일의 `LINK_IP_KEY`를 SHA-256으로 대조한 뒤 개인 AWS 프로필을 사용한다. 키는 이 도구의 실행을 제한한다. AWS 권한이 있는 사용자는 콘솔이나 별도 코드로 직접 변경할 수 있다. AWS 자격을 파일에 넣거나 다른 사람에게 공유하지 않는다.
- **동작** · 인자 생략 또는 `status`는 조회만 한다. `add`는 [AWS에서 확인한 공인 IPv4](https://checkip.amazonaws.com/) 한 개를 지정된 서울 인스턴스의 TCP 443에 [추가](https://docs.aws.amazon.com/cli/latest/reference/lightsail/open-instance-public-ports.html)하고 기존 규칙을 다시 확인한다. 이미 허용된 IP면 쓰기를 생략한다. 22와 80은 변경하지 않는다. SSH는 필요할 때 별도로 허용한다.
- **정리** · 등록은 자동 만료되지 않는다. IP가 바뀌거나 테스트가 끝나면 Lightsail의 네트워킹 → IPv4 방화벽에서 기존 관리망을 유지하고 불필요한 443 주소만 제거한다. [접근 제한 검증 절차](work/001-aws-guardrails.md)에 따라 새 연결로 확인한다.

도구를 변경하면 `node --test scripts/ip.test.mjs`로 AWS에 연결하지 않고 검사한다. 키를 교체할 때는 암호학적으로 안전한 임의의 32바이트를 소문자 16진수로 저장하고 해당 64자 문자열의 SHA-256으로 `keyHash`를 갱신한다. 인스턴스를 새로 만들면 대상을 다시 확인한 뒤 ARN의 SHA-256으로 `instanceHash`를 갱신한다. 키 원문, 계정 번호와 실제 IP는 저장소에 남기지 않는다.

### Android LTE 직접 접속 시험

기존 관리망 Windows PC에서 USB 디버깅이 허용된 Android 한 대와 Node 24, JDK 17, Android SDK Build Tools 35.0.1을 사용한다. 로컬 수신 테스트에는 Python 3.12를 사용한다. 위의 개인 AWS 프로필·키 및 전용 SSH 설정이 필요하다. 전용 SSH 폴더는 현재 사용자와 시스템·관리자만 접근할 수 있게 유지한다. 동시 방화벽 편집을 피한다.

```powershell
node --test scripts/ip.test.mjs scripts/phone/lease.test.mjs scripts/phone/lte.test.mjs
New-Item -ItemType Directory -Force target/lte007 | Out-Null
javac --release 8 -d target/lte007 scripts/phone/LteProbe.java
java -cp "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.1\lib\d8.jar" com.android.tools.r8.D8 --min-api 28 --output target/lte007/probe.jar target/lte007/LteProbe.class
```

[검사 도구](../scripts/phone/lte.mjs)는 휴대폰에 [임시 검사 파일](../scripts/phone/LteProbe.java)을 복사하고 Wi-Fi를 잠시 끈다. USB는 기기 제어와 결과 수집에만 쓴다. 종료 시 Wi-Fi를 복구하고 검사 파일을 지운다. 위 빌드 후 [007 기록](archive/007-lte-direct.md#다음-확인)에 따라 승인된 검사 하나만 실행한다.

- **출구 주소 대조** · `node scripts/phone/lte.mjs --compare`는 기존 TCP 80 규칙에서 [일회성 수신기](../scripts/phone/observe.py)를 SSH로 실행한다. 인증서 만료까지 48시간 이하이거나 최근 10분간 갱신 관련 로그가 있거나 포트가 사용 중이면 중단한다. 휴대폰이 보낸 임의의 확인값을 한 번 받거나 15초가 지나면 종료하며 서버에서 18초 제한을 별도로 적용한다. 전후 LTE 조회 주소가 같아야 대상에서 본 주소와의 일치 여부를 표시한다. 방화벽을 변경하지 않는다. 이 결과만으로 TCP 443의 출구 주소나 HTTPS 성공을 판정할 수 없다.
- **관찰 주소로 443 임시 허용** · `node scripts/phone/lte.mjs --observed`는 LTE의 새 TCP 443 연결 시간 초과를 확인한 뒤 같은 회차에 위 80번 대조를 수행한다. 서버가 해당 연결로 보낸 일회성 응답을 Android에서 읽고 USB와 SSH 양쪽에서 대조한다. 수신이 끝나고 관리망과 LTE 상태가 유지되며 대조 시작 후 60초 이내일 때만 대상 서버가 관찰한 공인 IPv4 한 개를 TCP 443에 추가한다. HTTPS 204·401을 검사하고 즉시 회수한 뒤 관리망과 LTE에서 새 연결을 확인한다. [기존 조회 주소 기반 시험](archive/007-lte-direct.md#출구-주소-대조)은 중단했다. 인자가 없거나 잘못되면 실행하지 않는다.

[회수 도구](../scripts/phone/lease.mjs)는 원본 규칙과 회수 대상을 전용 SSH 폴더의 `phone-443.dpapi`에 보관한다. 정상 종료 시 즉시, 제어 프로세스가 사라지거나 준비 후 10분이 지나면 별도 로컬 프로세스가 회수를 시도한다. AWS 자체 만료 기능은 없다. PC 종료·네트워크 장애·AWS 로그인 만료 시 같은 사용자로 접속을 복구하고 미완료 파일이 있으면 `node scripts/phone/lease.mjs recover`를 실행한다. 원복을 확인하면 파일 이름이 `phone-closed-<id>.dpapi`로 바뀐다. 강제 중단 시 휴대폰의 Wi-Fi와 `/data/local/tmp/link-lte007.jar` 잔여 여부도 확인한다.

### 운영과 비용 종료

- SSH에서 `sudo systemctl status link-server link-proxy`, `sudo journalctl -u link-server -u link-proxy -n 50`으로 상태와 인증서 갱신 오류를 확인한다. 재배포 전 `sudo systemctl stop link-server`로 쓰기를 멈추고 `/var/lib/link-server` 전체를 안전하게 백업한다. 동일한 세 파일을 다시 올려 설치하면 DB와 테스트 자격을 유지한다.
- **중지 중에도 Lightsail 요금이 발생한다.** 위 개인 계정과 인스턴스 이름을 다시 확인한 뒤 일시 중지는 `aws lightsail stop-instance @awsArgs --instance-name $name`, 기동은 `aws lightsail start-instance @awsArgs --instance-name $name`으로 한다. [Lightsail 과금 기준](https://aws.amazon.com/lightsail/faq/)
- 테스트 종료 시 삭제 승인을 받고 `aws lightsail delete-instance @awsArgs --instance-name $name`을 실행한다. 기본 디스크와 SQLite 기록이 함께 삭제된다. `aws lightsail get-instances @awsArgs --query 'instances[].name'`으로 삭제를 확인하고 별도로 만든 고정 IP, 스냅샷, 추가 디스크가 있는지도 확인한다. 청구 내역 반영에는 시간이 걸릴 수 있다.

## 중앙 서버 배포

공인 DNS가 연결된 단일 Linux 호스트와 Docker Compose를 기준으로 한다. [Compose 설정](../compose.yaml)은 [Caddy](../deploy/Caddyfile)만 외부에 공개한다. TCP 80·443을 열고 서버에서 계정 API로 HTTPS 요청을 허용한다. PC와 휴대폰은 모두 같은 HTTPS 주소를 사용한다. PC에 수신 포트를 열 필요는 없다.

1. 승인된 서버에 프로젝트 소스를 복사한다. [예제](../deploy/env.example)를 루트 `.env`로 복사하고 아래 세 값을 설정한다. 기존 데이터와 인증서 볼륨이 있는 호스트에서는 같은 Compose 프로젝트 이름 `uneekor-link`를 유지한다.
2. 계정 API 담당자가 허용한 키를 소스 트리 밖에 한 줄로 저장한다. Linux의 파일 기반 Compose secret은 원본 파일 권한을 사용하므로 컨테이너 UID 10001이 읽을 수 있어야 한다. 예를 들어 소유자를 `10001:10001`, 권한을 `0400`으로 설정한다.
3. 아래 명령으로 설정 검사, 빌드, 기동, HTTPS 응답을 확인한다. DNS 전파와 인증서 최초 발급이 끝나면 `/healthz`가 204를 반환한다. 계정 인증과 WSS는 별도 스모크로 확인한다.

| .env 변수 | 값 |
| --- | --- |
| `LINK_DOMAIN` | 스킴과 경로 없는 전용 호스트명 |
| `LINK_ACCOUNT_URL` | RN의 REST API 기본 경로에 `/accounts/info`를 붙인 신뢰할 수 있는 전체 HTTPS URL |
| `LINK_API_KEY_FILE` | 해당 API의 `Api-Key` 파일 절대 경로 |

```sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 server proxy
curl -i https://link.example.com/healthz
```

[빌드](../Dockerfile)는 고정한 이미지와 Cargo.lock으로 `link-server`만 릴리스 빌드한다. 서버는 `LINK_MODE=account`로 실행하며 내부 HTTP 8787만 사용한다. `LINK_BIND=0.0.0.0`은 계정 모드에서만 허용한다. 8787을 호스트에 매핑하지 않는다. Caddy가 인증서를 관리하고 HTTPS와 두 WSS 경로를 프록시한다. 서버에 개발 토큰이 있으면 계정 모드 기동이 실패한다.

### 재배포와 복구

- 재배포 전 `docker compose stop server`로 쓰기를 멈추고 `docker compose cp server:/data/. ./backup-YYYYMMDD`로 새 백업 경로에 SQLite 디렉터리 전체를 보관한다. 백업은 호스트 밖의 접근 제한된 저장소로 복제한다. 복구할 때도 서버를 멈추고 비어 있는 데이터 볼륨에 같은 세트로 복원해 UID 10001의 쓰기 권한을 확인한다. 이전 백업을 복원하면 그 뒤 폐기한 자격도 복원될 수 있어 외부 접속을 열기 전에 재점검한다.
- 소스를 교체하고 `docker compose up -d --build --force-recreate`를 실행한다. 단일 서버가 `link_data`의 SQLite DB와 WAL을 사용하며 기기·자격 해시·요청 키·명령·결과를 다시 읽는다. `caddy_data`와 `caddy_config`도 유지한다. 볼륨을 삭제하는 `down -v`는 사용하지 않는다. 호스트를 바꾸면 별도 데이터 이전이 필요하다.
- 서버와 프록시는 종료 시 자동 재시작한다. 앱과 실행기는 연결을 다시 맺는다. 시작 허가 전 단절은 실패 또는 만료, 허가 뒤 단절은 결과 불명으로 기록한다. 같은 PC의 미확인 결과가 재보고되면 갱신한다. 승인 중인 등록 세션은 메모리에만 있어 재시작 후 다시 생성한다.
- 배포 전 서버·PC 시계를 동기화한다. 운영 공개 전에는 해당 환경의 계정 비활성화·라이선스 정책, 프록시 요청량 제한, 백업 복구와 외부망 실기 검증을 확인한다.

## 계정 모드에서 모의 PC 연결

Windows에서 빌드 후 아래 스크립트를 실행한다. 예시 주소를 실제 배포 주소로 바꾼다.

```powershell
cargo build --locked -p link-windows-agent
.\scripts\simulate.ps1 -Origin https://link.example.com -Name HomePC
```

1. [Windows 스크립트](../scripts/simulate.ps1)가 `POST /v1/pairings`로 이름을 전송하고 PC 이름과 12자리 코드를 표시한다. PC만 가진 교환 비밀은 공유하지 않는다.
2. 로그인한 앱에서 본인 PC의 이름·코드를 확인하고 5분 안에 아래와 같이 승인한다. 등록 승인은 계정당 5분에 5회, 대기 세션은 서버 전체 256건으로 제한된다. 현재 RN 화면 연결 전이므로 TypeScript 클라이언트로 호출한다.
3. PC가 `POST /v1/pairings/exchange`로 승인 대기(202) 후 한 번만 기기 자격(201)을 받는다. 스크립트는 Windows 사용자 DPAPI로 토큰을 보호해 `%LOCALAPPDATA%\UneekorLink\Simulator\registration.xml`에 저장하고 기기별 저널과 함께 재사용한다. 수동 실행 시 `LINK_ORIGIN`에 HTTPS 주소, `LINK_AGENT_TOKEN`에 발급 자격, `LINK_AGENT_DB`에 등록별 저널 경로를 지정한다.

```ts
const client = createLinkClient('https://link.example.com', async () => ({
    access_token: await getValidAccessToken(),
    client_id: await getClientId(),
}));
await client.approvePairing('HomePC', code);
const unsubscribe = client.subscribe(renderSnapshot, renderConnection);
// 스냅샷에서 등록한 PC의 online이 true일 때 실행한다.
const command = await client.openLauncher(deviceId, requestKey);
// 화면 이탈 시 unsubscribe(), 등록 해제 시 await client.revokeDevice(deviceId)
```

`getValidAccessToken` 등은 앱이 제공하는 함수다. 서버는 HTTP Bearer와 `Client-Id`, 앱 소켓 첫 프레임의 `access_token`과 `client_id`를 받아 `POST /accounts/info`에 `Api-Key`, `Access-Token`, `Client-Id` 헤더로 전달한다. 응답이 `result=ok`이고 `data.client_id`가 일치할 때 `data.account_uid`를 소유자로 사용한다. 앱 소켓은 30초마다 재검증하며 실패하면 종료한다. 앱은 재연결 시 현재 자격을 다시 제공한다. 서버는 PC 토큰의 SHA-256 해시만 보관한다.

`DELETE /v1/devices/{id}`는 소유자만 호출할 수 있다. 현재 소켓이 닫히고 새 명령과 재접속이 차단된다. 이미 전달한 시작 허가는 회수할 수 없다. 결과 이력과 기존 요청 키는 소유자가 계속 조회할 수 있다. 실행기는 재접속에서 401을 받으면 종료한다. 해제 후 재등록하려면 해당 PC의 `registration.xml`을 지우고 스크립트를 다시 실행한다.

### 모바일 앱 없이 특정 PC로 명령 보내기

1. 대상 Windows PC에서 위의 `simulate.ps1`을 실행한다. 개발 도구가 없는 PC라면 아래 [모의 실행기 ZIP](#별도-windows-pc용-모의-실행기-zip)을 사용한다. 테스트 클라이언트와 대상 PC 모두 서버의 TCP 443에 접속할 수 있어야 한다. 개인 서버의 허용망은 [네트워크 안내](#다른-네트워크에서-테스트하기)를 참고한다.
2. 관리 PC에서 Node 24로 [테스트 도구](../scripts/launcher-test.mjs)를 실행한다. HTTPS 서버 주소 `LINK_ORIGIN`과 테스트 계정의 `LINK_ACCESS_TOKEN`, `LINK_CLIENT_ID`를 사용한다. 개인 AWS에서는 [배포 준비와 검증](#배포-준비와-검증) 2번의 SSH 대상 대조까지만 실행한 뒤 4번의 자격 설정 블록 안에서 `node scripts/smoke-account.mjs --remote --wait-restart` 한 줄을 아래 코드로 바꾼다. 설치나 재시작은 필요 없다.

```powershell
# 처음 등록할 때만 PC에 표시된 이름과 코드를 확인해 승인한다.
$code = Read-Host 'HomePC pairing code (Enter if already registered)'
if ($code) {
    node scripts/launcher-test.mjs approve HomePC $code
    if ($LASTEXITCODE -ne 0) { throw 'Pairing approval failed' }
    Read-Host 'Press Enter when HomePC displays its device ID'
}
node scripts/launcher-test.mjs list
if ($LASTEXITCODE -ne 0) { throw 'Device lookup failed' }
$deviceId = Read-Host 'Online test device ID'
node scripts/launcher-test.mjs open $deviceId
```

3. 이름이 같은 PC가 있을 수 있으므로 목록에서 대상 PC의 `Simulator device` ID와 온라인 상태를 대조한다. `open`은 전송 전에 `request_key`를 출력하고 최대 15회 결과를 조회한다. `succeeded`와 `simulated_window_visible`은 모의 성공이다. 대상 PC의 `Simulator recorded`에 표시된 `command_id`와 `result.observed_at_ms`가 관리 PC의 `id`, `observed_at_ms`와 같고 해당 ID의 `Server acknowledged`가 왔는지 확인한다. 조회가 끝나도 서버에서 실행 중일 수 있다.
4. 같은 자격 설정 블록 안에서 명령 ID가 있으면 `node scripts/launcher-test.mjs result <명령-ID>`로 다시 조회한다. 접수 응답을 받지 못했다면 `node scripts/launcher-test.mjs open <기기-ID> <기존-request_key>`로 같은 요청을 재전송한다. 키를 생략하면 새 요청이 된다. 이 도구는 PC 등록을 유지한다. 임시 기기를 자동으로 만들고 해제하려면 [원격 검사](#tls와-배포-후-검증)를 사용한다.

### 별도 Windows PC용 모의 실행기 ZIP

Windows x64 개발 PC에서 [패키지 스크립트](../scripts/package-simulator.ps1)를 실행한다. 생성된 `target\link-simulator.zip`에는 릴리스 EXE와 등록 스크립트만 들어 있다. 서버 주소와 계정 자격, 기존 기기 등록 파일은 포함하지 않는다.

```powershell
.\scripts\package-simulator.ps1
```

대상 PC로 ZIP만 옮긴 뒤 아래 해시가 빌드 시 출력된 SHA-256과 일치하는지 확인한다. 빈 폴더에 압축을 풀고 예시 주소와 이름을 바꿔 실행한다.

```powershell
Get-FileHash .\link-simulator.zip -Algorithm SHA256
Expand-Archive .\link-simulator.zip -DestinationPath .\link-simulator
Set-Location .\link-simulator
.\simulate.ps1 -Origin https://link.example.com -Name HomePC -Agent .\link-windows-agent.exe
```

관리 PC에서 [이름과 코드로 승인](#모바일-앱-없이-특정-pc로-명령-보내기)한다. 실행을 중단한 뒤 같은 Windows 사용자로 마지막 줄을 다시 실행하면 기존 기기 ID와 실행 기록을 재사용한다.

## 요청 제한과 재시도

서버는 각 IP와 요청 그룹의 첫 요청부터 10초 동안 아래 횟수까지 허용한다. 인증 실패도 집계한다. 같은 공유기 뒤의 PC와 앱은 출구 IP가 같으면 한도를 공유한다. `/healthz`는 제외한다.

| 요청 그룹 | 10초당 허용 횟수 |
| --- | --- |
| PC 등록 생성 / 교환 | 각각 4 / 32 |
| 등록 승인 / 기기 해제 | 각각 10 |
| 기기 목록과 명령 조회 | 합산 40 |
| 명령 제출 | 12 |
| 앱 / 실행기 WebSocket 업그레이드 | 각각 16 |

- 기본값은 TCP 상대 주소다. [개인 설치 스크립트](../deploy/personal/install.sh)는 루프백 서버에 `LINK_TRUST_PROXY=1`을 설정한다. 이 경우 Caddy가 보낸 `X-Forwarded-For`에 IP가 정확히 하나 있어야 한다. 누락·중복·잘못된 값은 `400 invalid_forwarded_for`로 거부한다. `LINK_BIND=0.0.0.0`에서 이 옵션을 켜면 기동하지 않는다. 현재 Docker Compose 구성에서는 프록시 하나의 한도를 모든 사용자가 공유한다.
- 횟수를 넘으면 `429 {"error":"rate_limited"}`와 남은 초를 올림한 `Retry-After`를 받는다. 기존 등록 한도는 `429 pairing_limit`을 유지하며 계정별 승인 횟수 초과에도 대기 시간을 제공한다. 앱에서는 `LinkHttpError.status`, `code`, 선택 필드 `retryAfterSeconds`로 확인한다. 같은 명령을 재시도할 때는 기존 요청 키를 유지한다.
- HTTP 계정 인증은 동시 6건, 앱 소켓은 첫 프레임 대기부터 종료까지 서버 전체 8개다. 한도에 도달하면 새 요청을 `503 {"error":"server_busy"}`로 거절한다. 기존 앱 소켓은 각각 독립적으로 재인증한다. 앱과 실행기는 업그레이드 거절 후 기존 재접속 간격을 적용한다. 실행기는 자격 거부(401) 시 종료한다.
- Windows 등록 도구는 교환 중 429·503을 받으면 기본 3초와 `Retry-After` 중 긴 시간만큼 기다린 뒤 같은 비밀로 재시도한다. 5분 기한을 넘겨 새 요청을 보내지 않는다.

## 계정 API 호환성 확인

Node 24에서 [개발용 앱과 런처 비교](#개발용-앱과-런처-비교), [QR 시험](../scripts/account-qr/index.mjs), [기존 세션 검사](../scripts/check-account.mjs)를 실행할 수 있다. 모두 Link 서버를 배포하거나 기기를 등록하지 않는다. [시험 준비와 판정 기준](archive/008-device-registration.md#다음-작업--공유-api-계정과-세션-확인)을 먼저 확인한다.

### 개발용 앱과 런처 비교

시험 계정으로 Android 개발용 Uneekor App과 WPF Debug 런처의 오너 계정을 비교한다. 두 클라이언트는 각자의 로그인 모듈로 공유 API를 조회한다. 토큰 복사나 Link의 `.env` 설정은 필요 없다. [비교 도구](../scripts/account-live/index.mjs)는 이 PC에서만 대기하며 두 개발 저장소에 적용할 일회용 패치를 `target/account-live-*`에 만든다.

1. 같은 상위 폴더에 `uneekor-mobileapp`과 `uneekor-launcher-web`을 준비한다. 양쪽의 REST 기본 주소는 `https://api-v2.golfsvc.com/v2`다. [WPF 시작 주의사항](archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 확인하고 런처 웹 개발 서버를 `http://localhost:3004`에서 실행한다. Android 개발 빌드 한 대를 USB로 연결하고 Metro를 준비한다.
2. Link 루트에서 `node scripts/account-live/index.mjs`를 실행한다. 다른 터미널에서 출력된 두 패치 적용 명령과 USB 포트 연결 명령을 실행한다. 적용이 실패하면 기존 변경을 덮어쓰지 말고 이번에 적용한 패치만 되돌린다.
3. 5분 안에 Android 앱을 다시 로드하고 WPF에서 런처 웹 개발 화면을 연다. 두 기기에서 같은 계정으로 로그인하거나 세션을 복원한다. 검사 중에는 계정을 바꾸지 않는다. 일반 브라우저와 배포용 앱에서는 결과를 보내지 않는다.
4. 두 조회 결과에서 계정이 같고 클라이언트가 다르면 `PASS`가 표시된다. 시간 초과나 중단 시에도 출력된 안내에 따라 이번 패치만 `git apply -R`로 되돌리고 새로 만든 USB 포트 연결만 해제한다. 패치와 적용 명령은 공유하거나 커밋하지 않는다.

이 검사는 신뢰하는 개발 환경에서만 사용한다. 앱과 런처가 조회한 계정과 클라이언트 ID를 실행마다 달라지는 값과 함께 해시해 비교한다. 기기 등록이나 서버의 제어 권한 판정에는 사용할 수 없다. 외부 계정 없이 `node --test scripts/account-live/compare.test.mjs`로 확인할 수 있다.

### 개발용 앱과 런처 개별 로그아웃

위 [개발 환경과 패치 적용 방법](#개발용-앱과-런처-비교)을 사용한다. 이 검사는 실제로 로그아웃해도 되는 시험 계정과 재로그인 수단이 필요하다. 매 회차 새 패치 두 개와 USB 연결을 사용한다. 검사 도구는 로그아웃을 실행하지 않는다.

1. `node scripts/account-live/index.mjs logout-launcher`를 실행하고 출력된 패치 두 개와 USB 연결을 적용한다. 앱과 런처를 열어 같은 시험 계정으로 로그인하거나 세션을 복원한다.
2. **계정 일치 확인** 안내가 나오면 런처 오너 메뉴에서 **이 기기만** 로그아웃한다. 전체 기기 로그아웃은 선택하지 않는다. 결과가 나올 때까지 양쪽 화면을 열어 두고 새로고침이나 재로그인을 하지 않는다.
3. 결과를 확인하고 이번 패치와 USB 연결을 원복한다. 런처에 같은 계정으로 다시 로그인한다.
4. `node scripts/account-live/index.mjs logout-app`으로 새 회차를 시작한다. 같은 절차로 준비하고 계정 일치 확인 후 **앱에서만** 로그아웃한다. 실패·중단·시간 초과 시에도 해당 회차의 패치와 USB 연결을 원복한다.

각 클라이언트가 자기 메모리에 둔 최초 액세스 토큰으로 공유 API의 `POST /v2/accounts/info`를 로그아웃 전후 한 번씩 조회한다. 갱신이나 재시도는 하지 않는다. PC의 비교 서버에는 해시와 진행·결과 코드만 보낸다. 로그아웃한 쪽이 401과 `error-expired-access-token`, 반대쪽이 같은 계정·기기로 200을 받아야 통과한다. 자연 만료와 통신 실패는 통과하지 않는다. 5분 안에 끝나지 않거나 화면이 다시 로드되면 새 회차로 검사한다.

### QR로 시험 세션 확인

공유 API 사용이 허용된 시험 계정으로 Uneekor App에 로그인한다. Link 루트의 `.env`에는 `LINK_ACCOUNT_URL=https://api-v2.golfsvc.com/v2/accounts/info`만 필요하다. 같은 상위 폴더의 `uneekor-launcher-web/.env`에서 런처 키와 REST·QR 서버 설정을 읽는다. 공유 API와 `wss://ws.golfsvc.com`만 사용한다. `LINK_TEST_*`에 토큰을 입력할 필요가 없다.

```powershell
npm ci --prefix scripts/account-qr --ignore-scripts
node scripts/account-qr/index.mjs --launcher-web
```

1. 설치 후에는 두 번째 줄만 실행한다. 터미널에 표시된 `127.0.0.1` 주소를 같은 PC에서 열고 3분 이내에 휴대폰으로 QR을 스캔한다. QR이나 주소를 공유하지 않는다.
2. Uneekor App에서 시험 계정을 확인하고 QR 로그인을 승인한다. 도구가 별도 클라이언트로 로그인하고 QR 화면을 닫은 뒤, 계정 조회·잘못된 클라이언트 ID 거절·갱신 전후 계정 일치를 확인한다.
3. 터미널에서 `PASS account-qr`까지 기다린다. 도구가 시험 세션만 로그아웃하고 최초·갱신 토큰 모두 로그아웃 사유로 401을 받았는지 확인한다. 계정과 토큰은 파일에 쓰지 않는다. 앱·런처 자체의 로그인 상태 비교는 아래 검사로 진행한다.

승인 전에는 Ctrl+C로 대기를 중단할 수 있다. 화면이 닫혀도 서버에서 미사용 QR이 즉시 폐기되지는 않는다. 이전 QR은 승인하지 않는다. 승인 후 강제 종료, 응답 유실 또는 통신 장애로 종료를 확인하지 못하면 시험 세션이 남을 수 있다. 시험 계정의 로그인 상태를 확인하고 필요한 경우 계정 담당자에게 회수를 요청한다. 다시 실행하면 새 ID를 사용하므로 이전 세션을 정리할 수 없다.

외부 계정 없이 검사하려면 설치 후 `node --test scripts/check-account.test.mjs scripts/account-qr/qr.test.mjs`를 실행한다.

### 공유 API와 런처 키로 로컬 시험

기존 세션 검사는 `POST /accounts/info`만 호출한다. Link 루트의 Git 제외 파일 `.env`에서 `LINK_ACCOUNT_URL=https://api-v2.golfsvc.com/v2/accounts/info`를 사용한다. 각 기기의 계정 조회 요청 헤더에서 `Client-Id`와 `Access-Token` 값만 채운다. 시험 계정 A는 앱과 런처에서 각각 로그인하고, B는 별도 기기나 세션에서 로그인한다.

| 세션 | Client-Id | Access-Token |
| --- | --- | --- |
| A 앱 | `LINK_TEST_APP_CLIENT_ID` | `LINK_TEST_APP_ACCESS_TOKEN` |
| A 런처 오너 | `LINK_TEST_LAUNCHER_CLIENT_ID` | `LINK_TEST_LAUNCHER_ACCESS_TOKEN` |
| B 앱 또는 런처 | `LINK_TEST_OTHER_CLIENT_ID` | `LINK_TEST_OTHER_ACCESS_TOKEN` |

준비된 세션에 따라 검사를 선택한다.

| 필요한 세션 | 명령 | 확인 대상 |
| --- | --- | --- |
| A 런처 | `node scripts/check-account.mjs launcher --launcher-web` | Link JSON과 런처 폼의 계정 일치, 각 응답의 클라이언트 ID |
| A 앱·런처 | `node scripts/check-account.mjs same-account --launcher-web` | 서로 다른 두 세션의 계정 일치 |
| A 앱·런처와 B | `node scripts/check-account.mjs identity --launcher-web` | 위 두 검사와 다른 계정 구분, 잘못된 클라이언트 ID 거절 |

아래 로그아웃·만료 검사에도 끝에 `--launcher-web`을 붙인다. 이 옵션에서만 같은 상위 폴더의 `uneekor-launcher-web/.env`에서 런처 키를 읽고 두 프로젝트의 주소가 지정된 공유 API와 일치하는지 검사한다. 런처 키를 복사하지 않는다. 시험 후 입력한 값을 비운다.

### 별도 키와 세션 파일로 시험

1. 시험 프로세스의 `LINK_ACCOUNT_URL`에 승인된 전체 HTTPS 주소를, `LINK_API_KEY_FILE`에 Link용 키 파일 경로를 지정한다. 런처 웹의 환경 파일을 자동으로 읽지 않는다.
2. `LINK_ACCOUNT_SESSIONS_FILE`에는 소스 트리 밖에서 시험자만 읽을 수 있는 임시 UTF-8 JSON 파일의 경로를 지정한다. 아래 각 값은 해당 세션에서 받은 값으로 채운다. `app`과 `launcher`는 같은 시험 계정으로 따로 로그인한 세션이고 `other`는 다른 시험 계정의 세션이다. 비밀번호와 갱신 토큰은 사용하지 않는다.

```json
{
  "app":      { "client_id": "<앱>", "access_token": "<앱 토큰>" },
  "launcher": { "client_id": "<런처>", "access_token": "<런처 오너 토큰>" },
  "other":    { "client_id": "<다른 계정의 기기>", "access_token": "<다른 계정 토큰>" }
}
```

3. `node scripts/check-account.mjs identity`로 시작한다. 시험 후 임시 세션 파일을 삭제한다.

### 검사 순서

`identity`는 같은 계정과 다른 계정, 런처 폼과 Link JSON의 응답, 잘못된 클라이언트 ID 거절을 확인한다. 검사 결과에는 HTTP 상태와 일치 여부만 남긴다. 아래 검사는 한 번에 하나씩 실행한다. 매번 유효한 세션을 준비한다. 안내가 나오면 해당 동작을 시험 기기에서 마친 뒤 Enter를 누른다. 스크립트는 처음 읽은 토큰으로 다시 조회한다.

| 명령 | 동작과 기대 결과 |
| --- | --- |
| `node scripts/check-account.mjs logout-app` | 앱에서 로그아웃하면 앱만 401, 런처는 같은 계정으로 성공 |
| `node scripts/check-account.mjs logout-launcher` | 런처의 이 기기 로그아웃 후 런처만 401, 앱은 같은 계정으로 성공 |
| `node scripts/check-account.mjs logout-all` | 전체 로그아웃이 허용된 전용 시험 계정에서 런처로 모든 기기를 로그아웃하면 둘 다 401 |
| `node scripts/check-account.mjs expire-app` | 앱 토큰만 준비하고 로그아웃 없이 원래 토큰이 만료될 때까지 기다리면 401 |

401일 때는 [계정 서비스](../../uneekor-api/src/accounts/auth/auth.service.ts)의 사유 코드까지 대조한다. 로그아웃 전 토큰이 자연 만료되거나 응답 형식이 다르면 통과로 처리하지 않는다. 로컬 단위 검사는 `node --test scripts/check-account.test.mjs`로 실행한다.

## TLS와 배포 후 검증

로컬에서는 Node 24 최신 패치, OpenSSL 3, Caddy 2.11.9를 사용한다. PATH에 없으면 `OPENSSL`과 `CADDY`에 실행 파일 절대 경로를 지정한다. 임시 CA와 HTTPS 모의 계정 API를 만들고 로컬 Caddy를 통과한다. 시스템 인증서 저장소는 변경하지 않는다.

```powershell
cargo build --workspace --locked
node scripts/smoke-account.mjs
```

로컬 검사는 모의 계정 API에서 계정 일치와 구분, 클라이언트 ID 불일치, 만료와 로그아웃 응답에 따른 Link의 접근 허용·거절을 확인한다. 같은 IP의 모의 PC 4대가 교환 한도를 넘긴 뒤 `Retry-After`에 맞춰 기존 비밀로 등록을 마치고 모두 해제되는지도 확인한다. 기기 목록·명령 조회의 합산 한도, HTTP 인증이 몰릴 때의 앱 연결, 소켓 반환과 재접속도 확인한다. 원격 검사에서는 이 부하를 발생시키지 않는다.

서버 실행 파일 교체까지 시험하려면 `cargo build --release --locked -p link-server` 후 `node scripts/smoke-account.mjs --replace`를 실행한다. 같은 임시 DB에서 디버그 서버를 릴리스 서버로 바꿔 자동 재접속과 저장 결과를 확인한다. 모의 계정의 토큰 폐기 후 앱 소켓이 종료될 때까지 약 30초가 걸린다.

실제 배포 후에는 전용 테스트 계정의 유효한 `LINK_ACCESS_TOKEN`, 같은 앱의 `LINK_CLIENT_ID`, 마지막 슬래시 없는 `LINK_ORIGIN`을 테스트 프로세스 환경으로 제공한다. 서버의 키 파일과 앱 자격은 분리한다.

```powershell
node scripts/smoke-account.mjs --remote
```

원격 검사는 새 모의 기기를 등록해 WSS 접속, 명령 왕복, 앱 재구독과 동일 키 조회, 기기 해제 및 폐기 자격 거부를 확인한다. 해제한 테스트 기기의 명령 이력은 남는다. 배포 서버를 재시작하지 않는다. 실제 망 분리와 재배포 검증은 별도 PC에서 스크립트를 실행하고 다른 망의 앱에서 명령을 보낸 뒤, 재배포 전후 같은 기기 ID·명령 ID·관찰 시각과 온라인 복귀를 대조한다.

로컬 검사는 같은 이름으로 등록한 모의 PC 두 대의 기기 ID별 전달도 확인한다. 원격에서 같은 검사를 하려면 `node scripts/smoke-account.mjs --remote --two-pcs`를 실행한다. 한 컴퓨터에서 두 실행기를 띄워 각각의 명령 ID·관찰 시각과 서버 결과를 대조하고, 대상 변경 시 키 충돌과 오프라인 재시도를 확인한 뒤 두 등록을 해제한다. 원격 검사 한 번에 계정의 5분당 승인 한도 5회 중 2회를 사용한다.

직접 연결을 지원하는 테스트 서버에서는 [C# 예제 빌드](#런처-직접-연결-시험) 후 `node scripts/smoke-account.mjs --remote --launcher`로 모의 기기 한 대와 콘솔 런처 한 대를 검사한다. 공개 HTTPS 인증서를 검증하며 로컬 임시 CA를 전달하지 않는다. `--two-pcs`까지 지정하면 총 3건의 등록 승인을 사용한다. 서버 재시작 후 양쪽의 자동 복구를 확인할 때만 [개인 서버 검증 절차](#배포-준비와-검증)에 따라 `--wait-restart`를 함께 지정하고 안내가 나올 때 서버를 재시작한다.

## 로컬에서 전체 흐름 실행

Windows에서는 Rust stable MSVC와 Visual Studio C++ 빌드 도구를 사용한다. 아래 시나리오는 Node 24 이상에서 별도 npm 설치 없이 실행할 수 있다.

```powershell
cargo build --workspace --locked
cargo test --workspace --locked
node scripts/smoke.mjs
```

마지막 명령은 임시 DB, 임의의 로컬 포트, 서로 다른 두 자격으로 서버와 실행기를 띄운다. 실제 RN용 클라이언트가 명령을 보내고 WebSocket으로 모의 창 표시 결과를 받는다. 미허용 동작·인자, 오프라인 거부, 재전송, 실행기 종료, 서버 재시작 후 앱 재구독도 검사한다. 끝나면 이 시나리오가 시작한 프로세스와 임시 데이터를 정리한다.

Windows에서 `.\target\debug\link-windows-agent.exe --inspect-install`을 실행하면 현재 사용자의 런처 등록 경로와 `UneekorLauncher.exe` 파일 존재 여부를 읽기 전용으로 확인한다. 결과는 로컬 터미널에 표시된다. 이 진단은 서버와 독립적으로 실행되며, 창 표시와 UAC는 실기 검증 항목이다.

### PC 연결 방식 전환 시험

Windows x64에서 위 워크스페이스 빌드 후 .NET 8 SDK 또는 .NET 8 대상 빌드와 실행이 가능한 최신 SDK로 시험한다.

```powershell
cargo build --locked -p link-windows-agent --example link_embedded_sim
dotnet build examples/embedded/Embedded.csproj --artifacts-path target/dotnet
node scripts/smoke.mjs --embedded
```

[전환 시험](../scripts/smoke.mjs)은 같은 임시 기기 자격과 실행 기록을 사용해 별도 EXE → [C# 콘솔 예제](../examples/embedded/Program.cs) → 별도 EXE 순서로 연결한다. C# 예제는 [Rust DLL](../crates/windows-agent/examples/link_embedded_sim.rs)을 프로세스 안에 로드하고 새 명령을 받으면 모의 창 표시 함수를 호출한다. 별도 EXE 없이 동작하며 예제를 닫으면 오프라인이 된다. 자동 전환은 없다.

내장 DLL 예제는 로컬 개발 서버 전용이다. 기존 Uneekor Launcher와 연결하거나 실제 창을 열지 않는다. 제품 방향은 [PC 연결 방식](remote-control.md#pc-연결-방식)에 정리했다.

## 개발용 프로세스 실행

아래 예시는 같은 PowerShell에서 두 프로세스를 실행해 자격을 공유한다. 서버는 `127.0.0.1`에 바인딩한다. 기본 포트는 8787이고 `LINK_PORT`로 바꿀 수 있다. DB 기본 경로는 `state/server.sqlite3`, `state/agent.sqlite3`이며 각각 `LINK_SERVER_DB`, `LINK_AGENT_DB`로 지정한다.

```powershell
$env:LINK_APP_TOKEN = [guid]::NewGuid().ToString('N')
$env:LINK_AGENT_TOKEN = [guid]::NewGuid().ToString('N')
$linkServer = Start-Process -FilePath '.\target\debug\link-server.exe' -WindowStyle Hidden -PassThru
$linkAgent = Start-Process -FilePath '.\target\debug\link-windows-agent.exe' -ArgumentList '--simulate' -WindowStyle Hidden -PassThru
```

앱 자격으로 기기 목록을 읽고 선택한 PC에 요청한다. 같은 의도를 재전송할 때는 처음 만든 요청 키를 유지한다.

```powershell
$linkHeaders = @{ Authorization = 'Bearer ' + $env:LINK_APP_TOKEN }
$linkSnapshot = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/v1/devices' -Headers $linkHeaders
$linkBody = @{
    device_id = $linkSnapshot.devices[0].id
    action = 'launcher.open'
    args = @{}
    request_key = [guid]::NewGuid().ToString()
} | ConvertTo-Json
$linkCommand = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8787/v1/commands' -Headers $linkHeaders -ContentType 'application/json' -Body $linkBody
Invoke-RestMethod -Uri ('http://127.0.0.1:8787/v1/commands/' + $linkCommand.id) -Headers $linkHeaders
```

수동 실행을 끝낼 때는 각 프로세스 핸들로 종료한다.

```powershell
$linkAgent.Kill()
$linkServer.Kill()
```

## 앱 연결 계약

- PC 공유 모드에서는 `previewAccess`, `requestAccess`, `decideAccess`를 사용한다. 승인 여부와 역할은 `devices()`와 구독의 `access`, `devices[].role`에서 확인한다. [연동 순서와 화면 상태](integration/mobile.md#qr-미리보기와-신청)를 따른다.

- `createLinkClient(origin, getAccessToken)`의 토큰 공급자는 요청·재연결 시점의 자격을 제공한다. 개발 서버에는 `LINK_APP_TOKEN` 문자열, 계정 서버에는 위의 앱 자격 객체를 사용한다.
- 온라인 PC의 `supported_actions` 중 하나를 `sendCommand(deviceId, action, requestKey, controllerToken)`으로 요청한다. 첫 등록 모드에서는 제어 기기 토큰이 필요하다. `openLauncher`는 그대로 사용할 수 있다. 응답의 `id`로 `command(id)`를 조회하거나 구독의 `recent_commands`에서 같은 ID를 찾는다. 미정의 동작이나 비어 있지 않은 인자는 422, 오프라인·요청 키 충돌·미지원 동작·다른 동작 진행 중은 409다.
- 화면이 활성화될 때 `subscribe(onSnapshot, onState)`를 호출하고 화면 이탈·백그라운드·로그아웃 시 반환된 함수를 호출한다. 앱 소켓은 연결 직후 첫 프레임에서 인증한다. 구독이 성립하면 기기와 최근 명령 최대 20건을 함께 받고, 재접속 시에도 최신 스냅샷부터 다시 시작한다. 마지막으로 받은 상태와 앱의 현재 연결 상태는 따로 표시한다.
- 실행기 소켓은 업그레이드 요청의 Bearer 자격으로 인증한다. 개발 서버는 사용자와 PC를 하나씩 사전 연결한다. 모바일 앱 배포물에 개발용 자격을 넣거나 이 서버를 외부에 공개하지 않는다.

- `mode`는 `launcher` 또는 `simulator`다. 실제 창 표시 성공은 `window_visible`, 모의 성공은 `simulated_window_visible`이다. [기본 결과](archive/004-launcher-direct.md#결과와-앱-표시)와 [추가 명령 결과](archive/010-launcher-controls.md#명령과-결과)를 확인한다. `observed_at_ms`는 PC의 관찰 시각, `updated_at_ms`는 서버의 기록 시각이다.

### 앱에서 장비 상태 받기

[첫 등록](#첫-pc와-휴대폰-등록-시험) 후 선택한 PC의 ID로 표시한다. 계정 모드의 `getLogin`은 매 요청과 재접속 때 현재 계정의 `{ access_token, client_id }`를 반환한다. HTTP 조회는 Bearer와 `Client-Id`, 앱 소켓은 첫 `subscribe` 프레임으로 인증한다. 첫 등록 모드에서 수동 명령을 보낼 때는 등록한 휴대폰의 `controllerToken`도 필요하다.

```ts
const client = createLinkClient(origin, getLogin);

// 화면 진입 시 구독하면 초기 목록과 이후 변경을 같은 콜백에서 받는다.
const unsubscribe = client.subscribe(({ devices }) => {
    const pc = devices.find(d => d.id === deviceId);
    showMonitor(pc?.online ? pc.monitor : null);
    enableRefresh(!!pc?.online && pc.supported_actions.includes('device.status'));
}, state => {
    if (state !== 'live') {
        showMonitor(null);
        enableRefresh(false);
    }
});

// 새로고침 버튼을 누를 때 새 UUID를 만든다. 같은 요청의 재전송에는 이 키를 유지한다.
async function refreshMonitor(requestKey: string) {
    const command = await client.sendCommand(deviceId, 'device.status', requestKey, controllerToken);
    trackCommand(command.id);
}
```

한 번만 조회할 때는 `await client.devices()`를 사용한다. HTTP와 구독의 `devices` 배열에 담기는 PC 한 대의 예시다.

```json
{
  "id": "pc-id",
  "name": "연습실 PC",
  "mode": "launcher",
  "online": true,
  "last_seen_ms": 1797384974200,
  "supported_actions": ["launcher.open", "launcher.minimize", "launcher.maximize", "device.status", "gameday.status", "gameday.start"],
  "monitor": { "state": "reachable", "observed_at_ms": 1797384974220 }
}
```

| `monitor.state` 또는 `monitor` | 화면에 표시할 의미 |
| --- | --- |
| `connected` / `disconnected` | 선택 장비의 연결 확인 / 연결 해제 확인 |
| `reachable` / `unreachable` | 네트워크 응답만 확인 / 응답 없음. 전원이나 실제 연결은 단정할 수 없다. |
| `not_configured` / `unknown` | 런처에서 장비 미선택 / 현재 판정 불가 |
| `monitor: null` | 최신 정보 없음. 초기 대기, 구버전, 오프라인, 관찰 후 30초 경과를 포함한다. 클라이언트는 누락된 필드도 `null`로 반환한다. |

- `online`은 PC 연결이다. 현재 장비 표시는 매번 `monitor`로 교체한다. 명령 내역은 과거 결과이며, 수동 조회가 성공해도 결과가 `device_disconnected`일 수 있다.
- `401`이면 로그인을, `403 controller_required`이면 계정별 등록 자격을 확인한다. `409`이면 오류 코드와 최신 PC 상태를 확인하고, `429`이면 `LinkHttpError.retryAfterSeconds` 동안 기다린다. 응답이 유실된 명령은 같은 키로 조회한다.
- 연결이 끊기면 클라이언트가 다시 인증하고 초기 목록을 받는다. 화면 이탈·백그라운드·로그아웃·계정 전환 시 `unsubscribe()`로 해제하고 이전 표시와 대기 중인 계정별 요청을 지운다. 복귀 시 새 구독을 연다.


## 이전 앱과 016 설치 자격

자체 HTTP 클라이언트를 쓰는 019·020 PC 탭에서는 이 절차를 생략한다. 이전 Dev 화면 작업본은 [TypeScript 클라이언트 0.5.0](../packages/mobile-client/package.json)을 로컬 파일 의존성으로 사용한다. `vendor/uneekor-link-client-0.5.0.tgz`와 잠금 파일이 있으면 앱 저장소에서 `npm ci`로 설치한다. 패키지를 다시 만들 때만 Link 루트에서 다음을 실행한다.

```powershell
npm pack ./packages/mobile-client --ignore-scripts --pack-destination ../uneekor-mobileapp/vendor
Set-Location ../uneekor-mobileapp
npm install ./vendor/uneekor-link-client-0.5.0.tgz
npm ls @uneekor/link-client
```

네이티브 개발 빌드에 `EXPO_PUBLIC_LINK_ORIGIN=https://54.180.163.150`를 설정한다. `createSharedAccountClient`는 경로 없는 HTTPS 원점을 받아 `/shared`를 붙인다. 회사 로그인 후 **설정 → Uneekor Link (Dev) → 서버 연결**을 연다.

### 런처와 PC 설치 자격

Debug 런처는 WebView2와 `http://localhost:3004/settings/link/`를 사용한다. 런처 웹은 `advanced / linkSettings` 브리지로 `ownerUid`, `viewId`, `operation`을 전달한다. 별도 개발 프로필에서는 런처와 Agent의 `UNEEKOR_LINK_AGENT_CONFIG`가 같아야 한다.

017부터 신규 설치는 Windows 사용자별 키를 만들고 런처가 첫 Owner를 승인할 때 서버에 등록한다. [첫 등록과 재설치](integration/launcher.md)를 따른다. 기존 인증이 있는 PC에 새 키를 발급하지 않는다.

아래는 서울 015 서버와 구버전 016을 사용하는 경우에만 필요한 내부 절차다. 서울 서버 관리자는 관리망에서 해당 호스트에 접속해 새 PC당 한 번만 내부 발급 API를 호출한다. 201 응답의 `agent_token`을 보안 채널로 해당 PC 담당자에게 전달한다. 실제 응답과 자격은 로그·공용 파일에 남기지 않는다.

```http
POST /v1/pc/enroll HTTP/1.1
Host: 127.0.0.1:8789
X-Forwarded-For: 127.0.0.1
Content-Type: application/json

{}
```
