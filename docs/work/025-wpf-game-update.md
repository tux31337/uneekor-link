# 025 GameDay 런처 내 업데이트와 신규 설치

아래는 12월 23일의 격리 시험 기록이다. 이후의 [GameDay 2026.11.9 신규 설치 결과](025-game-download.md#gameday-자동-설치-실기-결과)와 [구버전 업데이트에 필요한 자료](025-game-download.md#기존-무인-업데이트-후속-작업)는 구분해서 확인한다.

**2026-12-23 · WPF 내부 엔진 격리 검증 통과 · 실제 무인 적용 비활성** · [다음 작업](025-game-download.md#다음-작업) · [모바일 계약](../api/game-download.md) · [이전 서비스 시험](025-game-install-service.md)

## 격리 WPF와 모바일 시험

**GameDay 모의 시험** · [기본 환경](../legacy.md#pc-공유-wpf와-webview2-검증)에 인접 `uneekor-launcher`, `uneekor-launcher-web`, `uneekor-mobileapp`과 각 의존성, 로컬 Rust·NuGet 캐시를 준비한다. Windows x64 일반 권한에서 Node 24, .NET 8 대상 SDK, Python, OpenSSL과 Caddy를 사용한다. 아래 명령은 저장소 루트 기준이다. 로컬 TLS 서버·임시 계정·시험 Agent·격리 WPF만 연결한다.

```powershell
.\scripts\game-install\run-link-trial.ps1 -LauncherInstall update
.\scripts\game-install\run-link-trial.ps1 -LauncherInstall setup -SkipBuild
.\scripts\game-install\test-launcher-prerequisites.ps1
```

- `-SkipBuild`는 직전 PC 빌드가 같은 구성이고 만료되지 않았을 때만 쓴다. [서명된 두 소형 패키지와 최종 허가](#서명-시험과-최종-허가)는 `target/025-install-flow`에 결과를 남긴다. 마지막 명령은 [기존 등록·런타임·방화벽](025-game-install-service.md#런처-최초-설치와-일반-권한)을 읽기만 한다.
- **Android**는 두 `-LauncherInstall` 명령에 각각 `-Android`를 추가한다. API 31 Google APIs x86_64, Emulator·Platform Tools·CMake 3.31.6, 가상화 가속, Android 프로젝트·Gradle 캐시와 [QR 의존성](../../scripts/phone/package.json)이 필요하다. 포트 5580·5581 또는 5582·5583과 Metro 18081을 비운다. 임시 단말과 APK(`scripts/game-install/android-trial.mjs`)는 매번 새로 만든다.
- **화면 재현**은 인접 작업본을 사용한다. `-WebSnapshot`은 웹 `d792ce23a`, `-LauncherSnapshot`은 검수본 `target/pilot-af8fcc4a`의 지문과 계약을 대조해 사용한다. 별도 Rust 출력은 `CARGO_TARGET_DIR`로 지정한다.

실행 스크립트(`scripts/game-install/run-link-trial.ps1`)에 아래 옵션을 한 행씩 지정한다. `-GameDayRelease`와 `-DownloadGameDayRelease`로 원본을 다시 요청하지 않는다. `-PcServiceCheck`는 [실제 서비스 등록과 원복](025-game-install-service.md#이-pc의-서비스-검증)이 필요한 별도 승인 시험이다.

| 옵션 | 준비와 확인 범위 |
| --- | --- |
| 인자 없음 / `-SkipBuild -Interactive` | 자동 모의 시연 또는 `GameDay >` 콘솔에서 `start` → `pause` → `resume` → `cancel` → `retry failed` → `retry normal`. `start interrupted`는 40 B에서 중단, `start delayed`는 `lookup`으로 복구한다. `exit`로 종료한다. |
| `-SafetyChecks` / `-ReservationChecks` | [잠금과 점유](#점유와-잠금-재검사) 또는 [수동·원격 예약](#수동-작업과-원격-설치-예약) |
| `-DownloadChecks` / `-PhoneChecks` | [서명 파일 HTTP 수신](#격리-wpf의-http-다운로드) 또는 [휴대폰 교체 세 시점](025-game-download.md#설치-허가-전후의-휴대폰-교체). Windows SDK와 .NET Framework 4.8 필요 |
| `-InstallService` | 시험 프로세스의 [설치와 복구](#설치-서비스와-격리-화면), Agent 재시작과 호스트 중단 |
| `-ReplayHistory <기록 경로>` / `-CacheRecovery` | [수신 기록](025-game-download.md#실제-파일-수신과-화면)으로 홈 카드 재현 또는 [이어받기](#정식판-다운로드-복구). 복구에는 `target/qa-025`의 보관본과 `target/025-product` 기록, 임시 공간 약 7.7 GB 필요 |
| `-PcGameDayCheck` / `-ProductServiceReview` | [설치 대상 판정](#이-pc의-업데이트-대상-확인) 또는 [서비스 재접속](#제품-서비스-판정과-재시작) |

[업데이트 검사](../../scripts/game-install/verify-launcher-update.ps1)는 Windows `offreg.dll`과 전용 하이브를 사용한다. `-Archive`는 보관본과 임시 공간 2.65 GB가 필요하다. `-SetupTrial`은 [신규 설치와 복구](#신규-설치-격리-시험), 여기에 `-SetupArchive`를 추가하면 이미 받은 Setup 두 파일을 검사한다. [본문 전달 검사](025-game-install-service.md#제품-패키지-본문-검증)는 `node scripts/game-install/verify-payload.mjs`로 실행한다. 보관본과 복구 기록, 약 16 GB의 임시 공간이 필요하다.

## 런처 내 업데이트 구현

PC에서 직접 시작한 시험과 모바일 요청은 [InstallSource](../../../uneekor-launcher/UneekorLauncher/Software/Updates/LauncherInstall.cs)를 통해 같은 수신기와 검증기를 사용한다. LauncherUpdate(`windows/LauncherUpdate/LauncherUpdate.cs`)가 기존 런처의 점유 예약과 세션 검사를 거쳐 제품별 등록 방식에 따라 교체 또는 신규 배치를 실행한다. 기존 수동 버튼과 설치기는 [기존 경로](#호출-경로)를 유지한다. 실사용 창에 시험 패키지나 자동 적용을 연결하지 않았다.

### 서명 시험과 최종 허가

**[원격 전용 프로그램과 기존 런처 화면](025-game-download.md#owner-업데이트와-기존-런처-화면)** · 별도 `-RemoteUpdater` 시험에서는 최종 Owner 허가 이후 적용 단계에만 전용 프로그램을 연결한다. Link의 검수 호스트에서만 주입하며, 아래 PC 직접 요청과 신규 설치, 원본 프론트와 WPF 작업본을 유지한다.

**2026-12-23 · 업데이트 후 신규 설치 순으로 통과** · [재현 방법](#격리-wpf와-모바일-시험) · [앱과 SDK 계약](../api/game-download.md#격리-설치-시험) · [관리자 작업](025-game-install-service.md#런처-최초-설치와-일반-권한)

1. 격리 실행 도구(`scripts/game-install/launcher-install.mjs`)가 매번 새 P-256 키로 서명한 16,384 B 목록과 262,144 B 압축 데이터를 로컬에서 제공한다. 목록에는 배포 ID, 전체 데이터 해시와 파일별 경로·크기·해시가 있다. [VerifyWpf](../../windows/VerifyWpf/LauncherInstallFixture.cs)에서만 시험 공개키와 소스, 별도 폴더와 전용 하이브를 주입한다. 서명 변조와 수신 데이터 손상은 거부한다. 배포팀 서명 자료는 아직 없다.
2. [서버](../../crates/server/src/shared_pc/game_download.rs)는 첫 요청의 Owner와 등록 단말, PC, Agent 연결, WPF 창, 시작 키, 작업, 배포를 묶는다. [Agent](../../windows/Agent/LinkClient.cs)는 사용자별 파이프로 확인 요청을 받아 같은 연결에서 `game_install_check`로 전달한다. 서버가 로그인·단말 권한과 PC 소유를 다시 대조하고 [SQLite](../../crates/server/src/store/game_download.rs)에 취소와 양립할 수 없는 허가 시각을 한 번만 저장한다. 세션이 바뀌면 이전 권한을 복원하지 않는다.
3. WPF는 작업과 일치하는 최종 결정을 최대 10초 기다린다. 거절·만료·취소·잠금·점유·준비 상태 변경 시 새 적용을 차단한다. PC 직접 요청은 같은 지점에서 로컬 동의를 한 번 확인한다. 조회와 같은 키의 재전송은 새 동의나 적용을 만들지 않는다.
4. 업데이트는 [원본 백업과 교체](#교체와-자동-복구)를 사용한다. 신규 설치는 별도 Setup 목록(`windows/LauncherUpdate/GameDaySetup.cs`)과 같은 볼륨의 임시 폴더(`windows/LauncherUpdate/SetupTransaction.cs`)를 사용한다. 대상 폴더와 두 키가 모두 없어야 한다. 검증한 파일은 허가 동안 잠그고 파일 추가 시 게시를 막는다. 새 폴더를 이동하고 새로 만든 키에만 8개 값을 등록해 두 실행 파일과 런처 인식 버전을 확인한다.
5. 초기화 시 사용자별 보호 기록과 폴더 식별자, 파일 해시, 키의 작업 표식을 대조한다. 완료 기록 전의 중단은 해당 작업이 만든 파일과 값만 되돌린다. 완료 기록 후에는 결과를 보존하고 정리만 마친다. 제삼자가 추가한 파일·등록 값 등 근거가 맞지 않으면 `repair_required`로 보존한다. 미완료 다운로드나 허가를 새 창에서 자동으로 재개하지 않는다.

| 검증 | 관측 |
| --- | --- |
| 앱 요청 모듈과 SDK → 로컬 TLS → 시험 Agent → 격리 WPF | 두 유형 모두 16,384 B에서 정지한 뒤 목록을 다시 받지 않고 재개했다. 동시 시작은 같은 작업을 반환했다. 다른 유형과 임의 경로, 멤버 요청을 거부했다. 허가 전 WPF 강제 종료·취소, 데이터 변조, 서버 재시작, Agent만 재기동, 기존 단말 교체 시 적용은 0회였다. |
| 신규 설치 전 검사 | 사용권·약관·구성 요소·방화벽·경로 권한 미충족 사유 5종을 앱 요청 모듈까지 전달했다. 패키지 수신은 0 B였다. |
| 중단·재접속 | 허가 직후 취소는 409였다. 등록 중 WPF 강제 종료 후 한 번 복원하고 같은 키는 실패를 재조회했다. 별도 새 요청이 성공한 뒤 결과 저장 시점에 Agent와 서버를 차례로 재시작하고 WPF를 강제 종료했다. 추가 수신·적용 없이 `completed`, `starts=1`, `2026.11.9`를 조회했다. 유형별 허가 2건은 실패 주입 1건과 새 성공 요청 1건이다. |
| PC 직접 호출 | 별도 시험 폴더에서 같은 패키지를 받아 로컬 동의 1회, 재요청 후 추가 수신 0회였다. PC와 모바일 결과 각각 41개의 SHA-256이 서명 목록과 일치했다. |
| 비승격 WPF | 업데이트 42건, 이전 모의 Setup 14건, [공통 엔진 Setup 25건](../../windows/VerifyLauncherUpdate/SetupEngineChecks.cs) 통과. 신규 설치는 준비 완료·적용 직전·폴더 이동 후·등록 중·복원 중·결과 기록 후 종료를 각각 별도 프로세스로 시험했다. |
| 보관본 | Update 7,681,888,456 B와 Setup 7,681,889,413 B를 다시 내려받지 않고 판독했다. 게임 40개와 서로 다른 제거 프로그램을 포함해 각 41개를 검증했다. 실제 파일을 설치하거나 실행하지 않았다. |
| 회귀 | 제품 판정·실행 298건, C# 상태 32·설치 판정 30·서비스 검토 13·복구 14·전송 32건, Rust 102건, 앱 75건, 게임 설치 Node 시험 117건, PowerShell 모의 87건, API 문서 23건 통과. Rust Release 검사, 앱·SDK 타입 검사와 WPF·Agent Release 빌드 성공. Node에서 앱 요청 모듈에 임시 로그인과 로컬 통신을 제공하고, 6개 언어에서 컴포넌트 출력과 버튼을 확인했다. [구조도](../architecture.html#scope)는 폭 375·1366 px에서 링크와 화살표, 한글 줄바꿈을 확인했다. 앱 변경 파일 린트는 오류 0건, 기존 Axios 경고 1건이다. 실물 단말 조작·Windows 재부팅·신규 PC에서의 통신은 미검증이다. |

**재현 근거** · Link `6767b35`, WPF `4b9c7a0`, 앱 `9fa3dd8b`에 수정·미추적 소스 포함. 과거 결과와 별개로 아래 경로를 사용했다.

- `target/025-install-flow/update-16007d62-0bd3-4aa0-85b7-3d8e5ffc0eae.json`과 `setup-851e6586-01b5-46a4-abbb-385b08184bc7.json`에 요청·상태·적용 기록이 있다. 시험 Agent `target/025-install-flow/publish/UneekorLinkAgent.dll` SHA-256 `4DC625D12A430D2AF987B401B13AF00695B9DCC71F7DD1EA4773850196535668`.
- 연동 WPF `target/pilot-7bae22eb/Build/Debug/UneekorLauncher.dll` SHA-256 `C830F92DDC6D69ED3A929F26ADAA9287355202A25D1F31D046484CC86ECE7BB1`. 빌드만 확인한 `target/pilot-6bac2a97/Build/Release/UneekorLauncher.dll`은 `E139822460E88BA91C85A7ABA394556E059ED37055CA55ABD836AEDFFE796EC0`.
- 오프라인 시험 `target/025-launcher-update/run-3c24efeda9274b13adab5337538b1c26`의 `launcher.txt`, `checks.txt`, `setup-checks.txt`, `archive.txt`, `setup-archive.txt`. 격리 DLL은 `target/pilot-9e2dbc56/Build/Debug/UneekorLauncher.dll` SHA-256 `B45EE294E7078F84C186D535806BA02FA3ABB18318C7803D327BD6CE549EF5E0`이다. 실사용 폴더·레지스트리·서비스 변경 없음.

**2026-12-23 · [Android 앱과 격리 WPF 실화면](025-game-download.md#모바일-설치-검수)** · [시험 호스트](../../windows/VerifyWpf/GameTrial.cs)가 설치 조회와 조작의 성공 응답을 구분해 센다. [홈 화면](../../windows/VerifyWpf/GamePage.cs)은 응답의 실제 작업 ID·순번과 수신량을 읽고, 시험용 이전 버전 또는 미설치 상태에서 확인된 완료 버전으로 전환한다. 앱이 절전 중이면 다음 조회 때 최신 상태를 표시한다. 이 시험 전용 표시는 정식판의 수신 전용 알림 및 수동 설치 버튼과 분리했다. 시험 중에는 카드에서 설치·재개·취소를 전송하지 않는다.

### 일반 권한과 설치기 분석

- **실사용 PC 읽기 전용** · 12월 22일 로그인 사용자 프로세스는 비승격이었다. HKCU 32·64비트의 제품 키와 제거 키가 없고 기본 폴더 `C:\Uneekor\GameDay`도 없었다. 두 상위 키에서 `SetValue` 접근으로 열기는 가능했다. `C:\Uneekor`에 인증된 사용자의 수정 허용이 있어도 실제 하위 파일의 교체 권한은 미확인이다. 23일 서비스 없는 로컬 제품 요청에서도 `not_installed`였다.
- **격리 폴더** · 일반 권한으로 새 파일 생성·이동, 기존 파일 교체·삭제·원복을 확인했다. [임시 하이브](../../windows/VerifyLauncherUpdate/PrivateRegistry.cs)는 빈 파일을 해당 시험 사용자 전용으로 만들고 `RegLoadAppKey`로 연다. HKCU에 연결하지 않는다. 제품 어댑터(`windows/LauncherUpdate/GameDayProduct.cs`)가 기존 두 키의 조회·값 쓰기 권한으로 열어 버전 2개를 쓰고 닫은 뒤 다시 조회했다. 첫 번째 값만 쓴 시점에 프로세스를 강제 종료해 혼합 상태를 관찰한 뒤 새 엔진에서 두 값과 파일이 복원됐다. 실제 키의 ACL은 등록 후 별도 확인한다.
- **PC 수동 경로** · [SoftwareInstall](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L2954)은 기존 설치 여부와 채널로 Setup·Update를 구분한다. [SoftwareDownloadModel](../../../uneekor-launcher/UneekorLauncher/Models/SoftwareDownloadModel.cs)이 큐를 관리하고 [DownloadModel](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs#L612)이 EXE와 보조 파일 수신 후 [GameDayInstaller](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)의 `runas /S`를 호출한다. 완료 시 두 EXE를 확인한다. UI·NSIS·배포 서버를 그대로 유지했다.
- **설치기 부수 동작** · [Update 정적 분석](025-game-download.md#업데이트의-추가-설정)은 강제 종료 6개, 방화벽 4건, 별도 제거 프로그램과 HKCU 8개 값을 포함한다. 엔진은 사용 중이면 차단하며 방화벽을 변경하거나 다른 프로그램을 실행하지 않는다. 기존 네트워크 정책으로 부족할 때의 별도 승인 범위와 제거 프로그램의 파일 단위 교체 지원 여부는 배포팀과 확인한다.

### 교체와 자동 복구

1. [원격 수신](../../windows/GameUpdateTrial/GameDayDownload.cs)은 기존 [다운로드](../../windows/GameUpdateTrial/PackageDownload.cs)의 배포 주소·206·체크포인트·전체 해시 검사를 사용한다. 기본 WPF는 [내장 배포 요건](../../windows/GameInstaller/ReleaseReview.cs)을 판정하며 최초 접수만 `new_job`을 보낸다. 기존 서비스 검사는 선택 사항이다. 공식 서명 자료가 없으면 `publisher_missing`, 목록만 있어도 `installer_unsupported`로 실제 교체를 차단한다. 시험용 지문을 제품 허가로 쓰지 않는다.
2. [게임 파일 판독기](../../windows/GameInstaller/GameDayPayload.cs)는 이전 서비스의 한 블록씩 해제하는 검사 코드를 공유한다. 서비스에서는 기존 40개를 메모리로 대조한다. WPF는 같은 검사를 통과하는 동안 임시 출력 스트림에 쓰고, 제거 프로그램 한 개를 별도로 대조할 수 있다. 보관본은 오프라인 검사에만 썼다. 제품 등록·배포 검증은 GameDay 어댑터에 두고 VIEW·Refine+·AIMY는 각 제품의 파일 목록·패키지 해제·등록 확인을 추가해 같은 트랜잭션을 쓸 수 있다. 현재 세 제품을 자동 적용 대상으로 열지 않는다.
3. 경로 검사(`windows/LauncherUpdate/UpdateFiles.cs`)는 고정 드라이브의 이미 존재하는 폴더 체인을 열어 고정한다. 상대 경로 이탈·장치명·대소문자 중복·대체 스트림·재분석 지점·하드 링크를 거절한다. 기존 하위 폴더에 새 파일은 허용하되 새 설치 트리는 만들지 않는다. 원본 읽기·삭제 권한과 잠금, 추출·백업 공간에 256 MiB 여유를 점검한다. 파일 목록 외의 세이브와 설정은 수정하지 않는다.
4. 교체 처리(`windows/LauncherUpdate/UpdateTransaction.cs`)는 런처 예약과 설치 경로별 잠금 아래 `.uneekor-update`에 준비 기록, 새 파일, 기존 파일 사본을 저장한다. 해시·이전 버전·권한·점유를 다시 확인한 뒤 원본 지문과 사용자 버전을 디스크에 확정하고 파일별로 교체한다. 새 파일의 해시와 등록 버전, 두 실행 파일, 런처 인식 버전을 대조한 뒤 결과를 먼저 저장하고 백업을 정리한다. Windows 오류 1175만 양쪽 지문을 다시 대조한 후 같은 파일에 최대 3회 짧게 재시도한다. 작업이나 허가를 다시 시작하지 않는다.
5. 실패 또는 새 엔진 초기화 시 미확정 변경은 역순으로 복원한다. 원래 없던 파일은 목표 지문과 같을 때만 제거한다. 결과 확정 뒤 중단되면 정리만 마친다. 사용자별 DPAPI 기록에 설치 경로·제품·배포 목록을 결합하고, 같은 작업의 PC·원격 출처 및 원격 등록·사용자를 대조한다. 손상된 기록·백업, 원인 불명의 파일 변경은 `repair_required`로 보존하고 자동 재적용을 막는다. Windows가 기록 끝의 추가 바이트를 무시하는 경우를 재현해 보호된 본문의 길이도 검사한다.

### 격리 검증 결과

[재현 방법](#격리-wpf와-모바일-시험) · Windows x64 비승격, Link `6767b35`와 WPF `4b9c7a0` 기반 수정·미추적 소스 포함. 작업 중 관찰한 파일 점유와 접근 거부가 버전 검사 오류로 가려지지 않도록 파일 검사를 먼저 한다.

| 확인 항목 | 결과 |
| --- | --- |
| [WPF 실제 DLL 검사](../../windows/VerifyLauncherUpdate/Checks.cs) | 최종 42건 3회 연속 통과. PC·Owner 공통 처리, 동시 요청, 출처 변경, 재전송, 잠금·점유·취소·권한 거부·경로·변조, 버전 불일치, 교체 실패, 미확정 복구를 확인했다. 시험용 PE와 데이터로 이전 버전 `2026.7.21`에서 `2026.11.9`로 바꿨고 41개 경로 전체의 교체도 검사했다. |
| 프로세스 강제 종료 | 준비 완료·교체 직전·일부 교체·버전 1개 기록·복원 도중·결과 저장 직후와 별도 Windows 하이브의 두 값 사이에서 시험 프로세스를 종료했다. 완료 확정 전에는 이전 상태, 확정 후에는 새 상태를 유지했다. 재개 시 추가 허가·추출 0회. Windows 재부팅은 미검증이다. |
| [기존 보관본](../../windows/VerifyLauncherUpdate/Archive.cs) | 입력 7,681,888,456 B. 40개와 제거 프로그램 합계 7,786,663,917 B를 한 번에 임시 파일 하나씩 해제하고 디스크에서 다시 해시했다. 두 게임 EXE는 `2026.11.9`, 제거 EXE는 `2026.11.9.0`. 실제 설치 경로에는 쓰지 않았다. |
| 서비스 없는 제품 API | `target/025-pc-gameday/registration-c800ed64-b694-4155-aa49-ca82fb499582.json`에서 `not_installed / publisher_missing`, 수신·실행 0. `target/025-recovery-wpf/recovery-a70ea87f-a0b3-44dd-af39-5c26a55610d2.json`에서 보관본 전용 전송, 4,194,304 B부터 재개, 완료 후 재검사와 임시 EXE 손상 차단을 확인했다. |
| 회귀 | 수동 설치와 런처 판정·시작 298건, C# 상태 32·설치 판정 30·서명 13·복구 14·전송 32건, PowerShell 87건, Node 모의 109·배포 목록 8건 통과. 서비스 검사기 분리 후 일반 권한 검증 12건도 통과했다. `target/025-payload/test-NUYoH4`에 기록했다. |

`target/025-launcher-update/run-028f6e2907994977ae04cfe4cc41dca5`의 `checks-1.txt`~`checks-3.txt`, `archive.txt`와 `launcher.txt`를 구분한다. 이후 [서명 시험과 최종 허가](#서명-시험과-최종-허가)까지 연결했다.

| 격리 WPF DLL | SHA-256 |
| --- | --- |
| `target/pilot-5a9c173a/Build/Debug/UneekorLauncher.dll` | `C1D284CA7E3BF60F3A4AC23B843EADDAB7A2EB49BCCC5919E41F24FD6DE802F4` |
| `target/pilot-61c4f3af/Build/Release/UneekorLauncher.dll` | `BAFEDC7175B18E83707ED4D25EB94757CEB08B29AC03A4041F30482E3B0FD5F8` |
| `target/pilot-efaed8d8/Build/Debug/UneekorLauncher.dll` 등록 판정 | `50BAEC8968A13D3910DB503179E7B5FFE28A07C46B7E596790A74B5AD1944E1D` |
| `target/pilot-ad74208d/Build/Debug/UneekorLauncher.dll` 보관본 복구 | `DC992C686DB02E5A0978AFA02FA45911CC03E9F3270FB9E21DD9CACD502D1752` |

**v7 회귀** · 일반 Agent와 모의 WPF에서 네 제품의 실행 요청을 1회씩 처리했고 미지원 다운로드 GET·POST를 거절했다. 별도 임시 등록과 격리 WPF에서 네 제품의 모의 시작과 홈 복귀, 계정 불일치 차단, 제품 조회, 로그아웃과 재접속, 종료 후 재기동을 확인했다. 실제 게임 시작과 설치는 없었다.

### 신규 설치 격리 시험

**초기 모의 단계** · [빈 폴더와 신규 등록 시험 14건](025-game-download.md#신규-설치-가능성-검증)에서 WPF의 `PackageDownload`, `GameUpdateCoordinator`, `LauncherActivity`와 `GameDayProduct.Open`을 재사용했다. 시험용 호스트만 새 폴더와 두 등록 키를 만든다. 기존 제품 서버와 WPF의 업데이트 전용 판정에는 신규 설치 분기를 추가하지 않았다. 이후 [공통 엔진 Setup](#서명-시험과-최종-허가)으로 확장했다.

## 현재 작업본

아래 경로는 정식판 수신 전용이다. [격리 설치 시험](#서명-시험과-최종-허가)은 별도 요청으로만 들어온다.

- [실제 API](../api/game-download.md) → Windows Agent → 사용자별 `.window` → [LinkCommandHandler](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs) → [GameDayDownload](../../windows/GameUpdateTrial/GameDayDownload.cs) 순이다. WPF에서 수신과 배포 요건 판정을 마친다. [이전 제품 서비스](025-game-install-service.md#제품-서비스-연동)는 별도 설정한 경우만 사용한다. [대조 스크립트](../../scripts/wpf-pilot/check_shared.py)는 파이프·작업 코드와 WPF의 `Software/Updates` 엔진·목록도 대조한다.
- [AvailabilityQuery](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs)는 설치된 이전 버전과 사용권, 로그인, 정식판 업데이트 응답과 파일 주소를 대조한다. 시작과 재개 때 검사하고 베타·신규 설치·다른 배포를 거절한다. 실수신 시험에서는 사전 판정을 대체했다.
- EXE와 보조 파일을 순서대로 받아 크기·강한 ETag·HTTP 206 범위·부분 해시·전체 해시를 확인한다. 같은 등록·로그인이면 [WPF 재시작 후에도](#정식판-다운로드-복구) 저장한 작업을 조회할 수 있다. 자동 재시도하지 않는다. 취소·로그아웃 시 해당 임시 파일 정리를 요청한다.
- [MainWebViewModel](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWebViewModel.GameUpdate.cs)은 요청과 현재 WebView의 출처를 확인한다. 2026-12-23의 [런처 다운로드 화면 동기화](025-game-download.md#런처-다운로드-화면-동기화)에서는 현재 Owner 화면이 `software/linkDownload`를 구독한다. 진행 중 500 ms 간격의 `gameDayDownloadNotification`과 재구독 시점의 상태를 [기존 진행 저장소](../../../uneekor-launcher-web/src/features/software/store/download-progress-store.ts)에 반영한다. 수동 `updateSoftware`, `cancelDownload`와 PC 실행·설치 경로는 분리한다. 아래 GameDay 단독 검수본은 통합 전 기록이다.

**근거** · Link `6767b35`, WPF `4b9c7a0`, 웹 `d792ce23a` 기반의 수정·미추적 소스 포함 작업본이다. [실수신](025-game-download.md#실제-파일-수신과-화면)은 `target/pilot-9cad8d2a/Build/Debug/UneekorLauncher.dll` SHA-256 `7B79E616762E40CA73E74B4A20C408110695955DCAA423044A597599F87B45EE`로 확인했다. 알림 추가 후 `target/pilot-3c2b2351/Build/Debug/UneekorLauncher.dll`은 `41C1801353DEEB5347D2CC67CD3CCE06FF0F6AD53D1BB34F3F7DF1486462E129`다. WebView2에 저장 기록을 재생했다. 런처 GameAvailability 298건, 웹 테스트 510건과 타입 검사, Rust 워크스페이스 98건과 Release 검사 통과. 설치된 런처를 교체하지 않았다.

**회귀** · 시험 기능을 끈 기본 WPF 검증 호스트와 Release Agent 빌드 통과. `target/025-product/normal/bin/UneekorLinkAgent/release/UneekorLinkAgent.dll` SHA-256은 `C832EC912F9FF9640D67E7D9E06935509EBBD4803A361D025010AB610D167349`다. 공개 API와 문서 검사 23건도 통과했다. 서울 공개 경로에는 이번 API를 추가하지 않았다.

## 이 PC의 업데이트 대상 확인

**2026-12-22 16:05 KST · 실제 사용자 등록과 격리된 제품 API** · [GameDayInstallation](../../windows/GameUpdateTrial/GameDayInstallation.cs)과 인접 런처의 [동일 소스](../../../uneekor-launcher/UneekorLauncher/Link/GameUpdates/GameDayInstallation.cs)를 추가했다. [AvailabilityQuery](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs#L83)가 원격 시작·재개 때 사용권 조회 전과 배포 응답 후에 같은 경로·버전인지 검사한다. 수동 설치와 v7 조회 코드는 유지한다.

- 로그인 사용자의 제품 등록이 비어 있으면 `not_installed`다. 네트워크 경로, 링크, 잘못된 경로, 실행 파일 누락·제품명·버전 불일치는 `check_failed`로 차단한다. `G3_Main.exe`와 `G3_Main-Win64-Shipping.exe`의 세부 버전도 비교한다. 4번째 숫자 생략과 0은 동일하게 본다.
- 두 파일이 일치할 때 기존 런처의 `LocalChecks.Installation`과 세 자리 버전을 대조한다. 현재 버전 이상에 대한 재설치·다운그레이드 요청은 `release_changed`다. 이 판정은 다운로드 자격 확인에만 사용한다. 사용자 등록 경로를 서비스의 쓰기 경로로 신뢰하지 않는다.
- `-PcGameDayCheck`(`scripts/game-install/run-link-trial.ps1`)는 로컬 Rust 서버와 별도 Windows Agent, 격리 WPF에서 `/v1/devices/{device_id}/gameday-update`를 사용한다. 임시 Owner와 실제 로그인 사용자의 HKCU를 조합하고 [파일 전송을 차단](../../windows/VerifyWpf/GameDayCache.cs)한다. 설치 대상이 확인되면 이 부정 시험은 실패하고 외부 사용권·배포 조회로 진행하지 않는다.

**결과** · `target/025-pc-gameday/registration-7a843545-c482-412f-91c7-c3f03bd5fc16.json`에서 순번 2 `stopped / not_installed`, 0 B, 실행 0회. 같은 키 재전송과 GET은 같은 결과, 재개는 409, `setup` 필드와 `install` 명령은 422였다. 미등록 단말·Member·다른 로그인은 각각 차단했다. 로컬 설치 판정 20건, PowerShell 사전 검사 87건과 저장소 간 코드 대조 통과. 실제 라이선스 서버와 로그인 단말은 사용하지 않았다.

| 격리 빌드 | SHA-256 |
| --- | --- |
| `target/pilot-0374b151/Build/Debug/UneekorLauncher.dll` | `2E94567FC3C546DCEDE6B327CD2EBA2F71D5D4E0EA67CDA308043173F92D4AD9` |
| `target/025-pc-gameday/publish/UneekorLinkAgent.dll` | `9C50B0736925E6E006534CB3512A6DE70B0B2F5AE69184E3301A1C879B34825E` |
| `target/025-pc-gameday/bin/VerifyWpf/debug/VerifyWpf.dll` | `FF1BB0BE8496E532834ECCA6131D7D2C815695CC58BDA38BABD0B4D9FDAAE3E3` |

## 제품 서비스 판정과 재시작

**2026-12-22 16:33 KST** · [로컬 요청 도구](../../scripts/game-install/product-review.mjs)와 `-ProductServiceReview`로 확인했다. `target/025-product-service/review-ef1ffffe-bf7a-4a92-8876-7d0ec3773861.json`이 최종 기록이다. [1B 시험](025-game-install-service.md#이-pc의-서비스-검증)과 달리 `/v1/dev`를 사용하지 않았다. 임시 Owner, 로컬 Rust 서버와 격리 Agent, `VerifyWpf`가 로드한 실제 런처 DLL, 일반 권한으로 시작한 제품 서비스의 Debug 수신부를 연결했다. 서비스 등록·게임 설치는 하지 않았다.

| 확인 항목 | 결과 |
| --- | --- |
| 현재 등록 | 실제 사용자 HKCU의 GameDay가 없다. 시작 요청은 `stopped / not_installed`, 순번 2, 수신 0 B, 실행 0회다. 서비스가 업데이트 배포 요건을 조회해 `install_review=publisher_missing`을 돌려줬다. 신규 설치 선택·설치 명령은 422다. |
| 실제 파일 기록 | 기존 `025-product` 및 `025-recovery-wpf`의 두 해시와 길이를 대조했다. `qa-025`의 Update와 PC의 Setup은 각각 EXE 해시와 두 파일 크기만 확인했다. 과거 작업 `0c4c7c29-…`의 수신 정보를 분리해 같은 클라이언트로 서비스에 제출했다. 데이터 해시 변경은 `package_mismatch`, 다른 사용자 조회는 `review_missing`이다. 현재 작업에 다운로드 완료 상태를 주입하지 않았다. |
| 재시작 | 서비스 프로세스가 없으면 `service_unavailable`, PID 47200 → 44544 및 격리 WPF 강제 종료 뒤 같은 판정 두 건의 해시·수정 시각이 유지됐다. 현재 작업 키 재전송과 GET이 일치했다. 빈 WPF 기록으로 같은 키를 보내면 409 `state_changed`, 새 작업 0건이다. |
| 서버 기록 | [SQLite 저장](../../crates/server/src/store/game_download.rs)은 최초 수락을 확인한 작업만 원 단말·연결·창에 결합한다. 낮은 순번, 같은 순번의 다른 결과, 중단 후 변경을 거절한다. 세션 교체 뒤 `context_lost=1`이 유지되고 등록 삭제 시 연결된 기록을 정리한다. 최초 응답이 서버에 도달하지 않은 작업은 서버가 소급 등록하지 않는다. |

**제품 코드** · 수신 완료 후 원래 파일을 다시 읽어 검증한 경우에만 길이와 해시를 전달한다. WPF에서 로그인·사용권·대상 버전·게임·Live Range·잠금 상태를 다시 확인하고 수동 동작과 겹치지 않게 예약한다. 미설치 PC에서는 수신 완료 분기와 실제 사용권 서버를 거치지 않았다. [설치 후 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs)은 로그인 사용자의 경로·등록 버전, 두 실행 파일의 제품명과 세부 버전, 기존 런처의 설치 인식을 비교한다. 이번 PC에서 확인한 실제 결과는 미등록이다.

**빌드와 검사** · 실제 런처 Debug·Release, 일반 Agent Release, 서비스 Release 단일 실행 파일, 등록 관리 도구 빌드 통과. Rust 서버 97건, 설치 판정 30건, 서비스 서명·대체 검사 10건, 공유 소스 대조 통과.

| 검수 파일 | SHA-256 |
| --- | --- |
| `target/pilot-a28def32/Build/Debug/UneekorLauncher.dll` | `6756CD6414DD86D1177D8E92D24318AD3B0C3F19D59289C73478EE762FD578CD` |
| `target/pilot-8d667d1c/Build/Release/UneekorLauncher.dll` | `FA015BDCCC6B89957E23C85E520C2C990B8AADB0DD7F00CB3CD7555F5A34B0EE` |
| `target/025-product-service/publish/UneekorLinkAgent.dll` | `A6A1040EFBB658C2E900175D1AE67BE9C96E824338A40A209AA6273485C0629B` |
| `target/025-product-service/bin/UneekorGameInstaller/debug/UneekorGameInstaller.dll` | `316BF6AC449A571D480163F61674B7B5F665BE7BC9344A2A8AD6FCF6E41B0BB3` |
| `target/025-product-service/service/UneekorGameInstaller.exe` | `9C529A350BC25E0C93D4B3FBE3ED8ECA181B4D2F90B00400C5596885A70431B2` |

**후속 확인** · [제품용 SCM 임시 등록과 원복](025-game-install-service.md#제품-서비스-등록-검증)을 마쳤다. 별도 일반 권한 시험에서 [두 파일 전달과 40개 파일 검증](025-game-install-service.md#제품-패키지-본문-검증)을 확인했다. [공식 배포 자료](025-game-install-service.md#배포팀과-확인할-항목)는 아직 없다. 최초 Owner의 취소·단말 교체와 최종 서명 허가를 한 트랜잭션에서 처리하고 실행 전 기록, 실제 적용 및 성공·실패 결과 복구를 연결해야 한다.

### 설치 허가 전 취소 기록

**2026-12-22 · 로컬 서버** · [요청 중계](../../crates/server/src/shared_pc/game_download.rs)는 단말·Owner·PC·창과 전송 큐 여유를 확인한 뒤 [기록 저장소](../../crates/server/src/store/game_download.rs)에 최초 취소 키를 남기고 PC에 전달한다. `game_downloads.cancel_key`는 서버가 이미 최초 접수를 기록한 작업 중 수신·정지·중단·검사 상태에만 기록된다. 해당 PC의 응답이 오기 전에는 기존 순번과 상태를 보존한다. 이전 DB는 새 열을 추가하며 원래 작업과 시작 키를 유지한다.

**검증** · 워크스페이스 101건 통과. 기존 스키마 이관, 응답 없이 다시 연 DB와 동일 작업 재조회, 다른 PC·작업과 시작 키 재사용, 완료 뒤 취소를 대조했다. 단말·Agent 세션·WPF 창 중 하나라도 변경된 뒤에는 원래 조건으로 재조회해도 `context_lost`가 유지되고, 원 단말을 삭제하면 기존 작업의 단말 참조가 사라진다. 이 확인은 시작 허가 발급을 포함하지 않는다.

**21:19 KST · 로컬 서버와 격리 WPF** · [일반 권한 제품 서비스 검사](../../scripts/game-install/product-review.mjs)에서 [초기 자격 확인 대기](../../windows/VerifyWpf/GameDayCache.cs) 중 다른 계정의 취소는 403, 저장된 취소 키는 없었다. Owner의 취소 뒤 최초 키를 대조하고 같은 키로 재전송해도 작업 `3035ad58…`의 순번 2, `stopped / canceled`, 수신 0 B, 실행 0회가 유지됐다. 다음 작업은 `not_installed`와 `publisher_missing`이었다. 서비스·WPF 재시작 후 기존 판정 조회와 빈 작업 기록의 요청 재실행 차단도 통과했다.

결과는 `target/025-product-service/review-a5c1f81c-6d51-44af-b05f-110fb40bb1c1.json`, 검수본은 `target/pilot-86539d79/Build/Debug/UneekorLauncher.dll`(SHA-256 `C058DB3E065F3497678BB61DF672DE32CD741F58735A7CF50E0418D5A583681D`)이다. 별도 모의 서버에서 HTTP·소켓과 실행기 재시작 복구, API 문서 23건과 로컬 정적 파일 18개를 확인했다.

### 제품 서비스 결과와 복구 계약

**이전 서비스 설계** · [정식판 수신 경로](../../crates/server/src/shared_pc/game_download.rs)는 설치 횟수 0과 `version=null`을 강제한다. 아래 표의 서비스 시작 허가와 설치 후 결과는 설계 기록이다. 배포팀 자료를 기준으로 검증한 배포 지문과 원 단말을 결합하고 취소 키·판정 거절·단말 삭제·세션 변경 때 최종 허가가 나오지 않도록 한다. 시험용 `scenario`·`lookup`은 앱에 노출하지 않는다. 현재의 [WPF 공통 엔진 시험](#서명-시험과-최종-허가)과 구분한다.

| 시점 | 저장과 검증 | 중단 후 허용 동작 |
| --- | --- | --- |
| 수신 완료 | WPF는 마지막 `job_id`·`release_id`·`seq`와 파일별 크기·해시를 보존한다. 서비스는 서명된 목록과 PC 설정을 확인한 뒤 보호된 복사본을 대조한다. 사용자 입력 경로나 실행 인자를 받지 않는다. | 파일 확인만 가능하다. 일반 수신 기록이나 이전 `downloaded` 결과로 시작 권한을 만들 수 없다. |
| 최종 허가 전 | 런처 예약 후 등록 경로·이전 버전·사용권·잠금·점유를 다시 확인한다. 서버는 최초 요청 단말, Owner, PC 등록과 현재 세션을 재검사하고 취소와 허가를 한 트랜잭션에서 결정한다. | 권한 철회·기한 만료·세션 변경은 시작 0회로 종료한다. 허가 유실 시 같은 작업의 서버 결정을 조회한다. |
| 허가 후 | WPF는 시작 요청 전 조회 전용 티켓을 영속화한다. 서비스는 등록·작업·배포 지문과 일회성 서명을 대조하고 시작 기록 저장과 최종 점유 확인을 마친 뒤 한 번만 적용한다. | 서비스·WPF·Windows가 재시작하면 같은 사용자·PC·작업에 한해 조회한다. 다른 세션에서 시작 허가를 재사용하지 않는다. 시작 기록만 남으면 `unknown`으로 유지한다. |
| 결과 확인 | 서비스의 종료 관측과 두 실행 파일·콘텐츠 검사, 로그인 사용자 런처의 같은 경로·버전 인식까지 확인한다. Agent는 서버가 저장을 확인할 때까지 동일 결과만 재전송한다. | 같은 작업의 낮은 순번은 버리고 같은 순번의 다른 결과는 충돌로 처리한다. 저장된 완료 결과의 재조회로 사용자 등록을 다시 쓰거나 설치기를 실행하지 않는다. |

설치 중에는 `installing`, 종료 후 대조 중에는 `checking`을 제안한다. `completed`는 검증한 목표 버전을 포함한다. 이전 상태 보존이 확인된 실패만 `failed`로 확정하고 나머지는 `repair_required`, `reboot_required`, `unknown`으로 구분한다. 자동 재부팅·재설치는 하지 않는다. 새 메시지와 영속 저장소의 통과 기준은 허가 전 취소·권한 회수 시 시작 0회, 허가 후 각 저장 경계에서 강제 종료와 재접속 뒤 같은 ID·결과 유지 및 추가 실행 0회다.

## 정식판 다운로드 복구

**2026-12-22 · Windows x64 · 로컬 shared-pc와 Agent, 격리 WPF** · [시험용 파일 읽기](../../windows/VerifyWpf/GameDayCache.cs)는 정식판 두 파일을 `target/qa-025`에서만 연다. 외부 전송 경로가 없다. PC 등록과 Owner는 임시 계정이며 설치 상태·사용권·배포 조회를 시험값으로 대신했다. 실제 앱 API와 런처 수신 코드로 처리했다. 배포 서버 요청과 설치 실행은 각각 0회다.

| WPF 강제 종료 시점 | 재시작한 창에서 확인한 결과 |
| --- | --- |
| 수신량 4,264,168 B | 작업 `ac32e2b0-36f6-4224-9b7a-eafb6be685d4`의 순번 3 → 4, `interrupted`. 시작 키 재전송은 같은 상태, 이전 순번의 이어받기는 거절. 최신 순번으로 보조 파일 4,194,304 B 위치에서만 계속 읽었다. |
| 7,681,888,456 B 수신과 두 해시 대조 후 | `downloaded` 순번 1837 → 로컬 파일 재검사 → 1839. 시작·재개 키 재전송 후에도 원본 추가 읽기 0회. `hash_unverified`, 버전 없음. |
| 임시 폴더의 EXE만 같은 크기로 손상시킨 후 | 두 보관본은 그대로 두고 순번 1841 `stopped / file_corrupt` 확인. 다시 요청해도 설치·원본 읽기 0회. |

**보존 범위** · [작업 기록](../../windows/GameUpdateTrial/GameDayJournal.cs)은 Windows 현재 사용자 DPAPI와 PC 등록·로그인 계정·배포 ID로 분리한다. 창 ID는 이전 파일 식별에만 사용한다. 새 요청은 현재 창과 Owner를 검증한다. 시작 허가나 설치 결과는 이 기록에서 복구하지 않는다. [종료 처리](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs)는 런처 종료와 로그아웃을 구분한다. 새 창에서 조작하려면 현재 로그인과 최신 순번이 필요하다.

**파일과 응답** · [수신기](../../windows/GameUpdateTrial/PackageDownload.cs)는 약 4 MiB마다 또는 각 파일 끝에서 바이트와 해시를 저장한 뒤 진행 상태를 공개한다. 재개 시 저장 구간을 다시 읽고 미확정 꼬리 부분은 저장한 위치부터 덮어쓴다. 이미 수신을 마친 파일은 GET으로 재검사만 가능하다. 손상된 작업 기록은 `state_changed`로 차단한다. 이 기능 도입 전에 기록 없이 남겨진 파일과 다른 계정의 임시 파일은 가져오지 않는다.

**근거** · `target/025-recovery-wpf/recovery-a20a4524-b9fb-4927-b3a2-3a724eaf6804.json`과 `target/pilot-86c0c96f/Build/Debug/UneekorLauncher.dll` SHA-256 `F6389CFD8EA14B2E4418245B9948DC507D808F39368855ACAC648C55F25EB760`. 이 시험 뒤 [복구 검사](../../windows/GameUpdateTrial/GameDayRecoveryChecks.cs)에서 대상 미설치 결과가 디스크 기록보다 먼저 보이는 경합을 발견했다. 종료 결과를 같은 잠금 안에서 저장하도록 고친 뒤 14건 통과. Windows 전체 재부팅과 설치 단계 복구는 미검증이다.

**수정 후 회귀** · `target/pilot-5d135a23/Build/Debug/UneekorLauncher.dll` SHA-256 `4DA5860288D720F1129D5690BC795375B28B7FAA06369F0B9F1FD1F9BE048134`에서 기존 수신 기록의 WebView2 네 상태, 수동 버튼 유지를 확인했다. `target/025-recovery-kit/bin/VerifyWpf/debug/VerifyWpf.dll` SHA-256 `29A7071DE22F7137A988282EEE11094411C835645116E9A1A3AA936805442260`은 [15시 PC 키트](025-game-install-service.md#이-pc의-서비스-검증)와 함께 빌드만 했다. 7.68 GB 보관본 전송은 반복하지 않았다.

## 점유와 잠금 재검사

[InstallSafety](../../windows/GameUpdateTrial/InstallSafety.cs)가 WTS 잠금과 게임 실행 상태·현재 세션의 프로세스·Live Range 연결을 새로 읽는다. 잠금은 `session_locked`, 게임·연결 사용은 `simulator_busy`, 세션 확인 실패·리스너 중단·예외는 `occupancy_unknown`으로 차단한다. 실제 다운로드는 접수와 재개, 사전 검사 뒤와 수신 완료 시 확인한다.

[서명 시험](../../windows/VerifyWpf/InstallSession.cs)은 접수, 파일 확인 후 예약 전, Owner 응답 후 서명 전, 시작 직전, 조회 티켓 저장 후, 파이프 PID 대조 후, 서비스의 실행 직전 요청 때 재검사한다. 시작 전 거절은 예약을 해제한다. 전송 뒤 응답이 불분명하면 같은 작업의 결과만 조회한다.

`-SafetyChecks`에서 게임 사용과 리스너 중단은 수신 중, Live Range와 잠금은 허가 뒤 발생시켰다. 4종 모두 설치 시작 0회, 이후 수동 예약 가능. 게임은 런처 사용 상태, 잠금은 관측값을 주입했고 PC를 잠그지 않았다. Live Range는 로컬 WebSocket으로 첫 샷 전 연결과 차단 뒤 응답 유지를 확인했다. [수동·원격 예약 3종](#수동-작업과-원격-설치-예약)도 현재 런처의 업데이트 예약으로 통과했다. 결과는 `target/025-safety/screens/`에 남겼다.

## 호출 경로

```text
기존 수동 버튼 → SoftwareInstall → SoftwareDownloadModel → DownloadModel → GameDayInstaller
원격 다운로드 → 로컬 Link 서버 → Agent → LinkCommandHandler → GameDayDownload
                                                  ├─ PackageDownload → 배포 요건 판정
                                                  └─ MainWebViewModel → WebView2 카드

격리 검증      PC 동의 → FromPc    ┐
              Owner 허가 → FromLink ┴→ LauncherUpdate → UpdateTransaction → 파일·사용자 등록
                                     엔진 재시작 → 미확정 기록 복원 또는 확정 결과 조회
```

수동 설치와 원격 다운로드는 독립적으로 유지한다. [현재 원격 API](../api/game-download.md)에서는 설치를 허가하지 않는다. [검수 도구](../../windows/VerifyLauncherUpdate/Checks.cs)가 실제 WPF DLL의 두 적용 진입점을 시험용 자료로 호출한다. 원격 요청으로 웹 버튼이나 설치기를 실행하지 않는다. 실사용 연동 전에 별도 Debug 빌드에서 두 단계를 연결해 [최종 허가와 재시작](025-game-download.md#다음-작업)을 확인한다.

아래의 서비스 기반 파일 배치와 연동 순서는 변경 전 설계 기록이다. 현재의 공통 엔진은 `UneekorLauncher/Software/Updates`에 있다.

## 파일 배치

아래 트리는 최종 위치다. `+`는 신설, `~`는 기존 Link 파일 안에서의 변경이다. 창·ViewModel은 [기존 partial 구성](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)과 같은 네임스페이스를 사용한다. 새 창, XAML, 런처 시작점은 추가하지 않는다.

```text
uneekor-launcher/UneekorLauncher/Link/
  GameUpdates/
    + GameDayDownload.cs            원격 수신·정지·재개·취소와 요청 키 대조
    + InstallSafety.cs              Windows 세션·타석 상태 재검사
    + GameUpdateJob.cs              작업 식별자, 단계, 수신량, 결과, 허용 전이
    + GameUpdateCoordinator.cs      접수·제어, 작업 하나의 수명, 중단 후 복구
    + PackageDownload.cs            두 파일 수신, 일시 정지·이어받기, 전체 검증
    + DownloadCheckpoint.cs         배포 식별자와 파일별 수신 위치의 로컬 저장
    + InstallServiceClient.cs       보호된 서비스에 파일 인계, 허가 전달, 결과 조회
  Wpf/
    ~ LinkCommandHandler.cs         지원 여부와 게임 업데이트 요청 분기
    + MainWindow.GameUpdate.cs      기존 런처 상태 읽기, 예약, 설치 후 재조회
    + MainWebViewModel.GameUpdate.cs   현재 로그인 화면에 상태 전달
  ~ LauncherActivity.cs             수동 작업과 원격 설치 사이의 상호 배제
  ~ AgentPipe.cs / LinkClient.cs / Journal.cs   양쪽이 지원할 때만 쓰는 메시지 확장
```

- **기존 WPF에 닿는 부분**은 `Link/Wpf`에 모은다. [StartLocalLink](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.Link.cs#L10)가 만든 처리기와 기존 창을 쓴다. Dispatcher에서 필요한 값만 읽고 파일 수신·디스크 저장·서비스 응답 대기는 밖에서 한다. `GameUpdates`는 창, ViewModel, WebView, 토큰 저장소를 직접 참조하지 않는다.
- **배포와 설치 상태**는 [LocalChecks](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs#L15), [AvailabilityQuery](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs#L68), [기존 배포 조회](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs#L619)를 재사용한다. 설치된 정식판만 `release`와 `update`로 조회한다. 실행 불가 사유 `update_required`와 업데이트 가능 여부를 구분한다. `setup`까지 조회하는 [Refresh(false)](../../../uneekor-launcher/UneekorLauncher/Models/SoftwareAppModel.cs#L180)는 호출하지 않는다. 버전·주소만으로 시작하지 않고 [서명된 배포 목록](025-game-install-service.md#서비스가-허용하는-범위)과 대조한다.
- **수신과 적용**을 나눈다. `PackageDownload`에는 설치기를 실행하는 코드가 없다. 설치 서비스는 자체 저장소에서 두 파일과 허가를 다시 확인하고 시작 기록을 먼저 남긴다. WPF·Agent를 관리자 권한으로 실행하지 않는다. [1B 시험용 서비스](../../windows/InstallTrial/Engine.cs)는 시험에만 쓴다.

## 모의 코드에서 가져올 동작

| 현재 근거 | 옮길 위치와 판정 |
| --- | --- |
| [simulation.mjs](../../scripts/game-install/simulation.mjs) | C# 작업 전이와 버튼 허용 조건을 검증하는 기준으로 쓴다. 실제 진행률은 두 파일의 누적 수신량과 전체 크기를 64비트로 계산한다. 모의 시간·76바이트 상수는 시험에만 둔다. |
| [다운로드 검사](../../scripts/verify-game-download.ps1) | `PackageDownload`와 `DownloadCheckpoint`가 배포 지문, 파일별 크기·ETag, 저장된 길이와 응답 구간을 대조한다. 같은 파일의 다음 구간만 잇는다. 대상이 달라지거나 무결성 확인에 실패하면 중단한다. 설치 전 필수 두 파일의 전체 해시와 실행 파일 서명을 확인한다. |
| [jobs.mjs](../../scripts/game-install/jobs.mjs) | 요청 키 중복 판정·Owner 권한·취소와 허가의 최종 판정은 **서버**에 둔다. WPF는 등록과 작업 ID별로 수신 상태만 보관한다. 앱 연결이 끊겨도 접수한 작업을 다시 만들지 않는다. |
| [service.mjs](../../scripts/game-install/service.mjs) | **설치 서비스**가 작업별 시작과 결과를 영속화한다. WPF는 서비스 결과와 로그인 사용자의 설치 인식을 대조한다. 허가 후 응답이 없으면 같은 ID로 조회만 한다. |
| [모의 WebView](../../scripts/game-install/launcher/pc.js)와 [카드](../../scripts/game-install/launcher/action.jsx) | 상태별 표시와 재접속 검증을 가져온다. 모의 WebView, 브라우저의 가짜 버전·주소, Vite 경로 치환은 제품에 넣지 않는다. |

## 요청과 작업의 수명

1. **지원 확인** · 서버·Agent·WPF·서비스가 지원하고 PC에서 허용한 등록 Owner만 요청한다. 기존 v7 명령은 그대로 둔다. [WPF 파이프](../../../uneekor-launcher/UneekorLauncher/Link/AgentPipe.cs#L106)와 [Agent 쪽](../../windows/Shared/AgentPipe.cs)의 요청, [WPF 동작 번호](../../../uneekor-launcher/UneekorLauncher/Link/LinkClient.cs#L13)와 [Agent 메시지](../../windows/Shared/Messages.cs), [WPF 응답](../../../uneekor-launcher/UneekorLauncher/Link/Journal.cs#L21)을 함께 맞춘다. 기존 번호는 유지하고 새 지원 필드가 없으면 미지원이다. 기존 명령 저널에 장시간 작업을 섞지 않는다.
2. **짧게 접수** · [Agent가 직렬화하는 .window](../../windows/Agent/LauncherTarget.cs#L47)는 한 번에 한 요청, 일반 요청 12초, 메시지 4,096바이트 제한이 있다. 시작·상태·정지·이어받기·취소·허가 전달·결과 조회만 짧게 처리한다. 작업 ID를 기록한 뒤 즉시 현재 상태를 돌려준다. 파일·배포 목록 원문을 파이프로 보내거나 다운로드가 끝날 때까지 기다리지 않는다.
3. **백그라운드 수신** · [LinkCommandHandler.Handle](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs#L15)의 요청 취소 토큰은 접수에만 쓴다. 작업은 창의 처리기에서 한 번 소유하고 [로그인 수명](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs#L14), 런처 인스턴스, 등록·사용자 세션에 묶는다. 같은 ID는 조회로 합치고 다른 작업은 거절한다. 앱·카드 이탈과 로그아웃을 구분한다. 허가 전 로그아웃·기능 해제·실제 종료 시 수신을 중단하고 새 로그인에서 자동 재개하지 않는다.
4. **최종 확인** · 파일 확인까지 취소할 수 있다. 설치 직전에 아래 예약을 얻고 사용자·채널·배포·설치 버전·사용권·잠금·점유·여유 공간을 다시 확인한다. Agent가 준비 상태를 서버에 전달하고 서버가 취소 또는 최종 허가를 저장한다. 허가를 받은 뒤에는 취소하지 않는다. 허가 여부를 확인할 수 없을 때도 새 설치 요청은 막는다.
5. **결과 복구** · 서비스가 마지막 조건을 확인하고 한 번만 적용한다. 서비스 종료 결과, 두 실행 파일·콘텐츠와 같은 사용자의 런처 등록 버전이 모두 일치할 때만 완료한다. 허가 뒤 연결이 끊기거나 WPF가 종료되면 서비스 기록을 보존한다. 다시 연결할 때 동일 등록·사용자·작업을 대조하고, 불확실하면 `unknown`으로 두고 조회만 한다. 재부팅·복구 필요 시 자동 재시도하지 않는다.

### 첫 C# 시험에서 맞출 동작

| 작업 상태 | 허용하는 조작과 다음 상태 |
| --- | --- |
| 대기 | 서버에서 받은 `job_id`와 `release_id`로 수신을 시작한다. 같은 ID의 재전송에는 저장된 상태만 반환한다. |
| 다운로드 중 | 수신량을 저장하고 일시 정지·전송 중단·취소를 구분한다. 정지·중단 후 이어받기는 같은 ID를 유지한다. |
| 파일 확인 중 | 검증 실패나 취소가 먼저 확정되면 설치 전 중단이다. 예약과 최종 허가가 모두 성립한 경우만 설치 준비로 이동한다. |
| 설치 준비 → 설치 중 → 결과 확인 중 | 허가와 실제 시작을 따로 센다. 시작 기록 뒤 응답을 잃으면 재실행하지 않고 결과 미확인으로 옮긴다. |
| 결과 미확인 | 같은 ID로 저장된 결과만 대조한다. 취소·재시도·초기화는 허용하지 않는다. |
| 취소·실패·완료 | 취소 또는 기존 버전 보존을 확인한 실패에만 사용자의 명시적인 재시도로 새 ID를 발급한다. 완료 후 게임을 자동 실행하지 않는다. |

실제 서버 연동 전에는 시험용 객체가 요청 ID와 허가를 제공한다. PC가 보관할 수신 위치와 별개로 앱에 보낼 값은 [기존 필드 제안](025-game-install-service.md#연동-설계의-기준)을 따른다. 실행 경로·파일 URL·설치 인자는 원격 입력으로 받지 않는다.

## 기존 런처 수정 범위

**첫 C# 모의 검증에서는 기존 런처 파일을 변경하지 않았다.** 제품 연동 때도 `Models/DownloadModel.cs`, `Models/SoftwareDownloadModel.cs`, `Models/SoftwareAppModel.cs`, 기존 `updateSoftware`·`cancelDownload` 처리, XAML과 시작 코드는 그대로 둔다. 다음 경계는 실제 경합 시험 결과에 따라 구분한다.

| 경계 | 처리할 위치와 예외 |
| --- | --- |
| PC 수동 업데이트와 게임 시작 | [수동 설치 접수](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L278), [백그라운드 수신](../../../uneekor-launcher/UneekorLauncher/Models/SoftwareDownloadModel.cs#L100), [게임 시작](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1120)이 이미 [LauncherActivity](../../../uneekor-launcher/UneekorLauncher/Link/LauncherActivity.cs)를 거친다. 현재 `Begin(true)`는 업데이트 수만 세므로 그대로는 동시 설치를 막지 못한다. 같은 잠금 안에 `TryReserveGameUpdate(jobId)`를 두고 `Begin`·`BeginStart`·`CheckExit`가 예약을 확인하게 한다. 예약이 없을 때는 종전 동작을 보존한다. |
| 수신 중 PC 사용 | 긴 다운로드나 일시 정지 동안 타석을 독점하지 않는다. 수동 시작·업데이트가 먼저 들어오면 PC 동작을 우선하고 원격 작업은 허가 전에 중단한다. 마지막 검사에서 활동 세대와 실제 점유를 대조한다. 예약 자체가 바꾼 세대는 획득 직후 다시 읽고, 자기 예약을 다른 작업으로 오인하지 않는다. |
| 설치 직전과 실행 중 | [023 교체 예약](023-auto-update.md#명령과-agent-교체-예약)과 상호 배제하고 WPF 예약을 얻은 뒤 서비스에서 PC 전체의 단일 실행을 확인한다. 예약은 동일 작업만 해제한다. 시작 전 거절이 확정되면 해제하고, 허가 이후에는 결과 확인까지 유지한다. 프로세스 재시작 시 미해결 작업부터 대조한다. |
| 제거와 로컬 종료 | [제거](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L355)와 [PC 직접 종료](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainViewModel.cs#L974)는 위 예약을 직접 거치지 않는다. 종료는 기존 `RemoteLink.StopAsync`와 서비스 복구로 처리한다. 제거·다른 진입점이 예약을 우회하면 해당 공통 진입점에 예약 확인만 추가한다. 보호를 입증할 때까지 실제 무인 적용은 끈다. |
| 런처 웹의 카드 복귀 | WPF가 [기존 WebView](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L1996)에 Link 전용 상태를 전달한다. 전체 새로고침 후 상태 조회가 필요하면 [메시지 수신부](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L1444)에 읽기 전용 분기 하나를 추가하고 처리는 `Link/Wpf`의 partial에 둔다. [등록 설정](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWebViewModel.LinkSettings.cs)의 출처·화면 제한은 완화하지 않는다. |

### 런처 웹에서 보이는 동작

- PC의 **지금 업데이트**는 계속 수동 업데이트다. 원격 작업이 있을 때만 [기존 카드](../../../uneekor-launcher-web/src/features/home/components/home-tile.tsx)에 Link 상태를 표시한다. 첫 제품 범위에서 원격 제어는 요청한 휴대폰이 맡는다. PC의 원격 작업 표시는 읽기 전용으로 제안한다.
- [기존 진행 저장소](../../../uneekor-launcher-web/src/features/software/store/download-progress-store.ts)는 제품명 기준이고 [취소](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L4906)도 제품만 지정한다. 원격 상태는 별도로 보관한다. 현재 로그인과 화면을 확인하고 `job_id`와 증가하는 상태 순번으로 늦은 알림을 버린다. **수신량이 그대로여도** 정지·이어받기·설치 단계가 바뀌면 순번을 올린다. 새 구독은 최신 상태를 먼저 읽는다.
- 완료 후 기존 소프트웨어 목록을 다시 조회하고 `software_revision`을 갱신한다. **지금 시작**은 최신 실행 조건을 통과한 경우에만 활성화한다. 알림 유실, 화면 복귀, 버전 재조회 실패로 설치나 게임 실행을 다시 요청하지 않는다.

## 수동 작업과 원격 설치 예약

**2026-12-22 · Windows x64 · 격리 Debug 전용** · [실행 방법](#격리-wpf와-모바일-시험)의 `-ReservationChecks`로 수동 업데이트 선점, 일시 정지 중 PC 조작, 원격 설치 선점을 검사한다. [기존 예약 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs#L419)의 `Begin(true)`와 `BeginStart("Gameday")`를 검수 DLL에서 호출한다. 실제 설치 버튼을 누르거나 게임을 실행하지 않는다.

1. **다운로드 접수** · [격리 WPF](../../windows/VerifyWpf/InstallActivity.cs)가 런처의 활동 세대(`Generation`)를 기록한다. 이미 수동 작업이 있으면 `409 state_changed`로 거절하고 파일을 받지 않는다. 접수한 뒤 수신·정지 중에는 PC에서 수동 작업을 시작할 수 있다.
2. **설치 전** · [작업 조정 코드](../../windows/GameUpdateTrial/GameUpdateCoordinator.cs)가 두 파일을 확인한 뒤 런처를 예약한다. [런처 검수본](../../../uneekor-launcher/UneekorLauncher/Link/LauncherActivity.cs)의 기존 독점 예약 `BeginStart("Link025", remote: true)`만 사용한다. 실제 제품명과 시작 호출은 사용하지 않는다. 예약에 실패하거나 자기 예약의 증가분 1을 제외한 활동 세대가 달라지면 `stopped/reserved`로 끝나고 허가를 요청하지 않는다.
3. **허가와 해제** · [설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)가 Owner 응답을 기다리는 동안 상태 조회와 취소를 허용한다. 취소·허가 거절·시작 거절·정상 완료 시 해당 작업만 예약을 해제한다. 결과 미확인·복구 필요 시 수동 업데이트와 게임 시작을 계속 막는다. [재시작](../../windows/VerifyWpf/InstallSession.cs) 직후 저장된 설치 기록이 유효하면 첫 조회 전에 같은 작업을 예약하고, 다운로드 기록만 있으면 PC 사용을 허용한다.
4. **범위** · 검수 DLL은 이 예약을 `simulator_busy`로 보고한다. 정식 WPF에서는 [설계한 업데이트 전용 예약](#기존-런처-수정-범위)과 `update_in_progress` 표시가 필요하다. 실제 타석·잠금, 제거, 다른 프로세스의 설치, 서비스 등록 및 실물 게임은 이번 시험에 포함되지 않는다.

**검수본** · Link `6767b35` 기반, [14:01 검수본](025-game-install-service.md#1b-시험-iso)으로 WPF를 빌드했다. `target/game-install-trial/bin/VerifyWpf/debug/VerifyWpf.dll`의 SHA-256은 `2F82FCA688D326923813FF32B7F460A1FBCF0EBB06C061A418BB4ADFDB134BEA`다. 기존 Debug 서버 `900CD008…FEB6`, Agent `51AA9A51…D703`, 런처 `D29960E9…C890`, 웹 `d792ce23a`를 사용했다. 인접 런처 `4b9c7a0` 작업본과 검수본의 `LauncherActivity.cs` 지문은 모두 `64B14BCE…D157`이고 공통 파이프 대조를 통과했다.

**검사 기록** · 최종 빌드에서 예약 3종과 회귀 5종이 통과했다. 시험 스크립트(`scripts/game-install/link-trial.mjs`)가 `target/game-install-trial/screens/<실행 ID>/`에 카드 화면 71장과 `http.json` 213건, `ranges.json`, 단계별 수동 예약 검사 36건(`activity.json`)을 남겼다. `manual`과 `start`는 각 예약을 얻을 수 있었는지 나타낸다. 모든 응답의 작업 지문은 해당 서명 목록과 일치했다. 앞선 빌드에서 실행 종료 직후 중단 시험은 초기 설정 화면 대기 중 시간 초과가 발생해 최종 빌드에서 다시 확인했다. 기존 HTTP 15종 전체를 재실행한 것은 아니다.

| 상황 | 격리 WPF에서 확인한 결과 | 실행 ID |
| --- | --- | --- |
| 수동 업데이트 선점 | 접수 전 요청 거절과 수신 0 B. 수동 예약 해제 뒤 같은 키로 접수하고 2,048 B에서 수동 재선점 시 서명·시작 0회 | `3e10dcf1-0504-4526-b451-6ca0ef68456a` |
| 일시 정지 중 PC 조작 | 수동 업데이트와 게임 시작 예약을 얻고 해제했다. 재개 후 파일 확인까지 마쳐도 서명·시작 0회 | `52984e76-5c3a-42af-a8c8-cda9d89bbe38` |
| 원격 설치 선점 | 허가·설치·결과 확인 중 수동 예약 거절, 시작 1회. WPF 재시작 후 첫 조회 전 차단, 완료 확인과 개발 옵션 해제 뒤 허용 | `fbdac5dd-63c7-4cb6-8289-8a17cf675577` |
| 시작 기록 직후 중단 | 재조회 뒤에도 결과 미확인, 수동 예약 차단, 시작 0회 | `5e38da2b-1a82-4bd9-864c-fe00b18ddbcf` |
| 실행 종료 직후 중단 | 재조회 뒤에도 결과 미확인, 수동 예약 차단, 시작 1회 | `030a4882-d499-4222-95b9-832d862c95b0` |
| 결과 저장 직후 중단 | 사용자 등록 복구 필요, 수동 예약 차단, 시작 1회 | `38305972-2ff1-47d1-b770-e641bb6b574b` |
| 두 버전 연속 적용 | 버전별 1회. 두 번째 결과 확인 중 WPF를 종료하고 재조회해 완료 확인 후 수동 예약 허용 | `66f8e03a-edae-481b-a36a-5ce83ce017b1` |
| 수신 중 Agent 재시작 | 재개 뒤 허가 거절, 시작 0회, 수동 예약 허용 | `c31c197b-24d5-45bf-9591-09d62717473d` |

## 로컬 HTTP 이어받기

**2026-12-22 · Windows x64 · Link `6767b35` 기반 · .NET SDK 9.0.314** · [격리 C# 프로젝트](../../windows/GameUpdateTrial/GameUpdateTrial.csproj)의 기본 검사 32건과 서명 파일을 포함한 검사 44건을 각각 5회 통과했다. 두 빌드 모두 경고·오류 0건이다. 기존 상태 검사 30건, 미리보기 1,605개 시점 대조, PowerShell 80건과 Node 109건도 통과했다.

```powershell
dotnet run --project windows/GameUpdateTrial -c Release -- --download
# 아래는 서명 시험용이다. 현재 빌드 폴더에 있는 인증서와 두 배포 목록을 사용한다.
$kit = (Resolve-Path 'target/qa-025-lab/ba96dc93fe5146d498579674e8a54fa7').Path
dotnet run --project windows/GameUpdateTrial -c Release "-p:InstallTrialKit=$kit" -- --download
```

서명 시험은 [1B 일반 권한 빌드](025-game-install-service.md#1b-일반-권한-검증)로 생성한 폴더에서 진행한다. 만료 또는 재빌드 후에는 출력된 `Kit` 경로의 **상위 폴더**를 지정한다. ZIP을 푼 폴더에는 컴파일에 필요한 리소스가 없다. 이번 Release DLL의 SHA-256은 `windows/GameUpdateTrial/bin/Release/` 아래 `net8.0/GameUpdateTrial.dll`이 `DF8FA50B…51C0`, `net8.0-windows/GameUpdateTrial.dll`이 `97398EEE…2076`이다.

| 검증 | 결과 |
| --- | --- |
| [수신과 중단](../../windows/GameUpdateTrial/DownloadChecks.cs) | 임시 루프백 HTTP 서버에서 텍스트 두 파일을 받았다. 첫 파일 16/36 B에서 정지 후 16~35번 바이트만 요청했다. 두 번째 파일 4/40 B에서 응답을 끊고 누적 40/76 B(52%)를 확인했다. 같은 작업으로 4~39번 바이트만 받아 100%에서 전체 파일을 확인했다. 완료본 재검사 시 네트워크 요청은 없었다. |
| [디스크 기록](../../windows/GameUpdateTrial/DownloadCheckpoint.cs) | 두 파일의 크기·ETag·기준 해시와 등록·사용자·세션·작업·배포를 묶은 지문, 파일별 수신량과 수신분 SHA-256을 저장했다. 연결 단절·일시 정지 후 수신 객체를 새로 만들어 같은 기록을 열었다. 다른 바인딩, 길이 변경, 같은 길이의 변조, 잘리거나 없는 기록은 HTTP 요청 전에 거절했다. |
| [구간과 무결성](../../windows/GameUpdateTrial/PackageDownload.cs) | 206, 강한 ETag, 구간 양 끝·전체 크기·응답 길이를 대조했다. 다른 ETag의 실제 응답 뒤에 기존 파일과 기록이 보존됐다. 7,681,818,592 B의 마지막 64 KiB는 응답 헤더로만 시험했다. 중복 쓰기, 취소 뒤 늦은 검증, 100% 수신 후 손상에서 추가 실행이 없었다. |
| [서명 시험 12건](../../windows/GameUpdateTrial/SignedDownloadChecks.cs) | `1.1.0`과 `1.2.0`을 독립된 이전 버전에서 시험했다. 2,048 B에서 단절된 EXE를 이어받고 데이터까지 총 6,389 B를 확인했다. 서명과 두 해시를 확인한 뒤 [설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)에 전달했다. 준비를 반복해도 정상 요청마다 모의 판정 1회와 유효한 허가 1건이었다. 판정 거절 또는 인계 후 데이터 변조 시 각각 `permit_denied`, `file_corrupt`로 허가 0건이었다. |

**범위** · 주소는 `127.0.0.1`로 고정하고 리디렉션과 프록시를 사용하지 않는다. 중단이나 정지 처리 없이 프로세스가 종료돼 디스크와 기록이 다르면 재사용하지 않는다. 서명 시험은 허가 판정에서 끝난다. 실제 서비스 호출·게임 실행·외부 전송은 없었다. 이후 [격리 WPF](#격리-wpf의-http-다운로드)에 같은 수신 경로를 연결했다. 정식 WPF는 기존 수동 경로를 사용한다.

## 격리 WPF의 HTTP 다운로드

**2026-12-22 · Windows x64 일반 권한 · [실행 방법](#격리-wpf와-모바일-시험)** · 로컬 Owner 도구와 Rust Debug 서버, 시험 Agent, [격리 WPF](../../windows/VerifyWpf/InstallDownload.cs), WebView2 홈 및 `Trial.exe console`을 연결했다. `-DownloadChecks`는 수신 7종과 단말 회수를 검사한다. 당시 `-InstallService`는 허가 후 교체 2종, 장시간 재연결, 연속 적용 및 호스트 중단 3종까지 총 15개 세션을 실행했다. 현재는 [수동·원격 예약](#수동-작업과-원격-설치-예약) 3종도 포함한다. 기본 76 B 메모리 시험은 별도 빌드다.

1. **수신** · [파일 서버](../../scripts/game-install/download-source.mjs)는 세션을 열 때 서명한 두 버전을 고정한다. 임시 포트의 `127.0.0.1`에서 EXE와 데이터만 제공하고 Range와 If-Range를 검사한다. 원본은 WPF 실행 폴더로 복사하지 않는다. [수신기](../../windows/GameUpdateTrial/PackageDownload.cs)는 서명 목록의 길이와 해시를 기준으로 206 응답과 ETag·구간을 확인한다. URL·경로·인자는 원격 요청에 포함되지 않는다.
2. **정지와 복구** · 수신량과 파일 쓰기를 함께 처리한다. 정지 시 응답 읽기를 취소하고 이전 쓰기가 끝난 뒤 재개한다. 6,389 B 시험 파일은 부분 수신 때마다 디스크에 반영한다. [수신 기록](../../windows/GameUpdateTrial/DownloadCheckpoint.cs)과 [DPAPI로 보호한 작업 기록](../../windows/VerifyWpf/InstallCheckpoint.cs)의 지문·순번·등록·사용자·세션을 대조한다. 강제 종료 후 일치하는 수신분은 `interrupted`로 열고 명시적인 재개를 기다린다. 기록이 다르면 자동 재요청이나 새 설치를 막는다.
3. **설치 직전** · [인계 코드](../../windows/GameUpdateTrial/SignedDownload.cs)는 읽기 핸들을 유지해 서명자·버전·해시를 대조한다. 설치 클라이언트의 `PrepareDownloaded`는 받은 두 파일만 검사한다. 실행 경로와 허가를 복구 기록에 쓰지 않는다. 원래 단말 회수와 Agent 단절은 서버가 허가를 거부하며 재시작한 WPF에는 시험 발급자가 없다. 시작 후에는 서명한 조회권으로 결과만 확인한다.
4. **관찰** · 검증 코드(`scripts/game-install/link-trial.mjs`)가 카드의 상태·버전·수신량·퍼센트, 외부 요청 및 변경 동작 0건을 확인한다. 구간과 단계별 대기는 캡처를 위한 시험 동작이다. 429 응답은 서버가 지정한 대기 후 원래 키로 한 번 재전송한다. 취소·손상·허가 거절 시 임시 수신 파일을 정리한다.

**검수본** · Link `6767b35` 기반. 인접 런처 `4b9c7a0`의 미추적 Link 소스와 `target/pilot-af8fcc4a` 모두 공용 파이프 검사를 통과했다. 수동 업데이트 작업본을 보존하기 위해 검수 DLL(`D29960E9…C890`)을 사용했다. 웹 `jm/3.1`에 진행률 컴포넌트 내보내기가 없어 `--web-snapshot`으로 `d792ce23a`를 임시 추출했다. `target/qa-025-rust/debug/link-server.exe`는 `900CD008…FEB6`, `target/game-install-trial/`의 `publish/UneekorLinkAgent.dll`은 `51AA9A51…D703`, `bin/VerifyWpf/debug/VerifyWpf.dll`은 `195F71AC…3C5F`다. [13:40 일반 권한 빌드](025-game-install-service.md#1b-시험-iso)의 서명 자료를 사용했고 ISO는 마운트하지 않았다.

**전송 상세** · [홈 카드](../../windows/VerifyWpf/GamePage.cs)가 2,048/6,389 B(32%) 정지 → 4,096 B(64%) 이어받기 → 6,380 B(99%) 중단 → 6,384 B 이어받기 → 100% 파일 확인을 표시했다. EXE는 2,048 B와 4,328 B, 데이터는 4 B와 9 B만 보냈다. 완료 순번 15에서 WPF를 강제 종료하고 순번 17에서 시작·재개 키를 재전송해 같은 ID와 실행 1회, 등록 파일 수정 시각 유지를 확인했다. 같은 재개 키에 다른 순번을 쓰면 거절됐다.

**회귀** · C# 32건과 서명 포함 44건은 각각 5회 통과했다. 이번 Release DLL은 `net8.0` `1CE27259…C656`, `net8.0-windows` `D7CAA207…DFE5`다. 상태 30건, 모의 화면 1,605개 시점 대조, PowerShell 80건, Node 109건, 미리보기 2종, Rust 96건, 기본 통신·공유 PC·단말·기존 v7 Agent도 통과했다. v7 Agent는 업데이트 GET·POST를 거절하고 기존 제품 4종을 각각 한 번 모의 실행했다. 기본 메모리 시험 14장은 `target/game-trial/screens/b5798447-04ce-49a5-9719-abd7404504e8/`에 있다.

### HTTP 연동 검증 기록

**서명 시험 15개 세션 통과** · 전체 목록은 `target/game-install-trial/screens/025-http-e70c9b34.html`에서 연다. `target/game-install-trial/screens/<실행 ID>/`의 `index.html`, `http.json`, `ranges.json`에 화면 119장과 Owner 요청·응답 343건, 파일별 구간 기록을 남겼다. 모든 작업의 배포 지문을 두 서명 목록과 대조했다. 재빌드와 겹친 한 회차에서 수신 파일이 거부돼 시험 서버가 시작 시 두 파일 세트를 고정하도록 수정했다. 동시 검증 중 QR 설정 대기와 모의 계정 조회에서 실패한 두 세션은 각각 따로 재실행해 통과했다. 아래에는 성공한 세션만 기록했다.

| 시험 | 결과와 실행 횟수 | 실행 ID |
| --- | --- | --- |
| EXE 정지와 데이터 전송 중단 후 재개, 완료 뒤 WPF 재시작 | 완료 · 1회 | `5805e3cc-d2f7-44c4-87ef-579ee3c82c3d` |
| 응답 수신 중 취소 | 취소 · 0회 | `25822a10-0def-4925-b473-f0b31e563f74` |
| 정지 중 EXE 변조, 추가 요청 0건 | 파일 확인 실패 · 0회 | `d5c4b9ea-c05f-4148-848d-8818b210f16f` |
| HTTP 데이터 손상 | 파일 확인 실패 · 0회 | `6f4be855-7927-45c0-8a4b-dffa6c1f3f9f` |
| 파일 확인 후 인계 직전 변조 | 파일 확인 실패 · 0회 | `234d09c4-2bdb-4556-817c-c9e8be950a24` |
| 수신 중 WPF 강제 종료, 변조 거부 후 원본 복구·재개 | 허가 거절 · 0회 | `71ad095e-d7cd-4d5c-adc7-241bd7182a8c` |
| 정지 중 Agent 재시작 후 재개 | 허가 거절 · 0회 | `f6ae8991-4cec-4978-8fb3-ee028e204e85` |
| 다운로드 중 단말 회수, 기존 단말 GET·POST 403 | 서버 거절 · 0회 | `293337d9-d73d-41a6-8bd7-7a0f5d63bdfd` |
| 허가 직후 단말 교체 | 완료 · 1회 | `ed4da5ec-bfde-4595-aba6-e459e3ccd155` |
| 결과 확인 중 단말 교체 | 완료 · 1회 | `be061902-8b1f-4c3f-af6c-3e6a39bd4787` |
| 결과 확인 91.012초 뒤 Agent 재시작 | 완료 · 1회 | `8c8f6211-e49b-4974-8daf-36c131417359` |
| 두 버전 연속 적용 및 이전 작업·조회권 거부 | 1.1.0과 1.2.0 완료 · 각각 1회 | `d282e450-9ca5-4040-b322-1421106516df` |
| 시작 기록 직후 호스트 종료 | 결과 미확인 · 0회 | `b82c4030-921e-4991-aa7b-194050797be5` |
| 실행 종료 직후 호스트 종료 | 결과 미확인 · 1회 | `e9bc4e50-8c24-4772-bf81-a03c46fabb70` |
| 결과 저장 직후 호스트 종료 | 사용자 등록 복구 필요 · 1회 | `93aabc0a-33f0-423f-b519-70360e5e07b5` |

실제 GameDay 설치기, 정식 Windows 서비스와 원격 서버 배포, 실사용 휴대폰은 제외했다. [다음 실기](025-game-install-service.md#이-pc의-서비스-검증)는 이 PC의 서비스 시험이다.

## 설치 서비스와 격리 화면

**2026-12-21 · 일반 권한에서 격리 WPF 홈 검증 통과** · [실행 방법](#격리-wpf와-모바일-시험)은 `.\scripts\game-install\run-link-trial.ps1 -InstallService -WebSnapshot`이다. 기본 76바이트 메모리 시험은 별도 빌드에서 화면 11건을 다시 확인했다. 이번 시험은 Windows 서비스 등록, 실물 게임과 배포처 다운로드를 포함하지 않는다.

**시험 구성** · 로컬 Owner 요청 → Rust Debug 서버 → 시험 Agent → [VerifyWpf](../../windows/VerifyWpf/GameTrial.cs) → [전용 설치 세션](../../windows/VerifyWpf/InstallSession.cs) → 일반 권한 `Trial.exe console` 순서다. .NET 8 클라이언트와 .NET Framework 4.8 시험 도구가 [설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)와 [작업 조정 코드](../../windows/GameUpdateTrial/GameUpdateCoordinator.cs)를 공유한다. WPF는 시험 호스트의 PID를 확인한다. 파이프 송수신과 호스트 시작·종료는 작업 스레드에서 처리한다. 원격 요청은 경로·실행 파일·인자·URL을 받지 않는다.

**검수본** · Link `e5f6da7` 작업본에서 런처 `3.0`의 `f369a8d`에 stash `b51b8a11`을 복원한 소스를 복사해 빌드했다. 웹은 인접 작업본의 브랜치를 유지하고 `d792ce23a`를 임시 추출했다. `target/pilot-1c433d96/Build/Debug/UneekorLauncher.dll`의 SHA-256은 `7B35DFAC015424BC919CAD0CD5E3C3A4DC57734881149455E095DF64B7B275A5`다. `target/game-install-trial/bin/VerifyWpf/debug/VerifyWpf.dll`은 `15487C157589876AD5FD5A151C22F2A68326EF742C68B9F2F92C427268771D69`다. 전용 시험 파일은 `target/qa-025-lab/a2f7e68e66f34643882d69bf71673c50/Link025Lab/`에 있다. [게스트 검수용 ISO](025-game-install-service.md#1b-시험-iso)와 따로 서명했다.

[홈 카드](../../windows/VerifyWpf/GamePage.cs)는 서명 시험 파일을 실제로 읽은 양과 합계(6,376 + 13 B)를 표시했다. 화면 확인을 위해 단계별로 잠시 대기한다. 100% 후 파일 확인·설치 준비·설치·결과 확인을 구별했다. 실행 기록과 적용 버전, 임시 사용자 등록이 일치해야 완료된다. WebView2의 외부 요청·변경 동작은 0건이었다.

| 자동 검증(`scripts/game-install/link-trial.mjs`) | 결과와 실제 호출 수 | `target/game-install-trial/screens/` 아래 실행 ID |
| --- | --- | --- |
| 정상 적용 2건 | `1.0.0 → 1.1.0 → 1.2.0`, 버전별 1회. 홈 새로고침·서버 재접속·동일 키 재전송 후 같은 ID와 순번 | `25a55e51-1430-4190-a9c7-0fd81b973cbf` |
| 시작 기록 직후 중단 | 0회, 재조회 후 결과 미확인 | `77324aa2-bf29-418a-9d7c-bac80a49456b` |
| 실행 종료 직후 중단 | 1회, 완료 기록이 없어 결과 미확인 | `b1d5bc03-a36b-445a-86b8-301da8eecac2` |
| 결과 저장 직후 중단 | 1회, 사용자 등록이 `1.0.0`이라 복구 필요(`user_registration`) | `53d100bf-89aa-4857-93ad-f22c13f133ae` |

각 폴더의 `index.html`과 `http.json`에 화면 36건과 요청·응답을 남겼다. 중단 시험은 임시 원본 EXE·데이터를 치우고 시험 호스트를 다시 띄웠다. 새 클라이언트는 같은 작업의 82바이트 조회 기록만 사용했다. 순번이 증가했고 재실행, 조회 기록 변경, 프로필 수정은 없었다.

위 시험에서는 WPF를 유지한 채 Link 서버와 시험 호스트만 재시작했다. 다음 검증에서는 WPF 자체를 종료했다.

### WPF 프로세스 재시작

**2026-12-21 · [R5](025-game-download.md#요구사항과-검증) · 격리 Debug 전용** · 자동 검증(`scripts/game-install/link-trial.mjs`)은 준비를 마친 EXE·데이터 원본을 임시 폴더에서 다른 이름으로 옮긴다. [시험 도구](../../scripts/account-qr/shared-wpf.mjs)는 서버와 Agent를 유지한 채 기존 VerifyWpf 종료를 확인하고 같은 임시 프로필에서 다른 PID와 제어 파이프로 다시 연다. [홈 카드 캡처](../../windows/VerifyWpf/Program.cs)가 끝나야 시험이 다음 단계로 진행된다. 두 번째 버전의 결과 확인 중에는 다음 단계 신호 없이 WPF를 강제 종료한다.

1. [설치 세션](../../windows/VerifyWpf/InstallSession.cs)은 시작 요청 전 PC 등록·Windows 사용자와 세션·Link 기기와 로그인·작업 ID·배포 지문·요청 키·순번을 [복구 기록](../../windows/VerifyWpf/InstallCheckpoint.cs)에 남긴다. 임시 등록 파일의 지문과 현재 Windows 사용자의 DPAPI로 보호한다. 시작 이후 각 상태를 화면과 HTTP에 공개하기 전에 기록을 교체한다. 설치 원본, 개인 키, 시작 허가는 복구 기록에 포함하지 않는다.
2. 재시작 때 시험 도구가 Owner의 마지막 관찰값 세 개(`job_id`, `release_id`, `seq`)를 로컬로 전달한다. 작업과 배포가 다르거나 저장된 순번이 낮으면 거절한다. [WPF](../../windows/VerifyWpf/GameTrial.cs)는 새 창의 표본과 Owner 요청, 로그인과 기기를 확인할 때까지 결과를 공개하지 않는다. 조회 중에는 `launcher_unavailable`, 손상된 기록은 `state_changed`로 응답한다. 어떤 경우에도 빈 작업으로 초기화하지 않는다.
3. [조회 전용 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)가 82바이트 조회 서명과 등록·작업을 대조한다. 기존 호출 기록과 결과, 임시 사용자 버전을 다시 읽는다. 로그인과 작업이 유지되고 순번이 증가한 결과만 게시한다. 같은 시작·조회 키를 재전송하면 해당 작업을 반환한다. 재시작한 프로세스는 다음 버전 설치를 포함한 새 시작을 받지 않는다.

**검수본** · Link `e5f6da7` 기반에서 위 런처 DLL과 로컬 Debug 서버·시험 Agent, 웹 `d792ce23a`를 사용했다. [일반 권한 검사](025-game-install-service.md#1b-설치-클라이언트-검증) 140건을 통과한 새 시험 파일은 `target/qa-025-lab/afffb9681aa04fbab856988d3883ddbe/Link025Lab/`에 있다. `Trial.exe`의 SHA-256은 `5F0FDE94E790104CA2F5D82952E4E70CA3C7E26F01A67B0403EA5534ED153925`다. 이 파일을 포함해 다시 빌드한 `target/game-install-trial/bin/VerifyWpf/debug/VerifyWpf.dll`의 SHA-256은 `647B197C5FC1FE221D81DF1D9320F68CD3B1A1A6605C0EED5381A003EE056DFD`다. [실행 방법](#격리-wpf와-모바일-시험)에서 이 빌드를 사용할 때만 `-SkipBuild`를 추가한다.

| 시점 | 재시작 후 결과 | `target/game-install-trial/screens/` 아래 실행 ID |
| --- | --- | --- |
| 두 번째 버전 결과 확인 중 | `1.1.0`·`1.2.0` 각각 1회. 두 번째 작업의 순번은 확인 중 9 → 완료 11 → 재조회 13·15. 첫 작업의 복구 기록과 유효한 조회 서명 모두 거부 | `bbf3d28b-da34-4713-8d55-e956ec728ec5` |
| 시작 기록 직후 중단 | 0회, 결과 미확인. 같은 ID의 이전 순번 기록 거부 | `65198bd1-46bc-4384-9874-18315c362d9b` |
| 실행 종료 직후 중단 | 1회, 결과 미확인. 잘린 복구 기록과 잘린 조회 요청 거부 | `391b6539-7209-4b60-9bd3-7d182f6ad594` |
| 결과 저장 직후 중단 | 1회, 등록이 `1.0.0`이라 복구 필요(`user_registration`). 다른 PC 등록과 다른 로그인에서 조회 거부 | `8ea017da-2309-49af-9e62-7c8f4e3821a8` |

네 폴더의 `index.html`과 `http.json`에서 화면 43건과 응답을 대조했다. 중단 시험 3종은 설치 시험 프로세스가 지정한 지점에서 끝난 뒤 WPF도 강제로 종료했다. 재시작과 같은 키 재전송 후에도 실행 횟수와 사용자 등록 파일의 내용·수정 시각은 유지됐다. 같은 키에 다른 요청을 보내거나 새 시작·재시도를 요청하면 거부했다. 손상 시험 후 원래 기록으로 다시 열었을 때도 같은 작업을 유지했다. Windows 서비스 등록, 실제 게임 다운로드와 설치, 배포는 하지 않았다.

**회귀 검사** · 기본 메모리 모드 화면 11건(`target/game-trial/screens/7793625e-cdcf-4965-b39a-821567b538fc/`), C# 모의 검사 30건과 미리보기 1,605개 시점 대조, Node 모의 검사 109건을 통과했다. Agent와 WPF 파이프 계약도 일치했다.

이번 재시작은 같은 Windows 로그인 세션과 같은 임시 폴더에서만 확인했다. 새 Windows 로그인이나 제품 런처의 재기동 동작은 확인하지 않았다.

### 장시간 작업 중 Agent 재연결

**2026-12-22 · [R5](025-game-download.md#요구사항과-검증) · Windows x64 일반 권한** · [설치 서비스 시험](#격리-wpf와-모바일-시험)의 첫 세션 `--game-install-reconnect`에서 로컬 서명 파일 6,389 B를 적용했다. 시험 파일 실행 후 [설치 세션](../../windows/VerifyWpf/InstallSession.cs)의 `checking` 화면 대기 상한만 30초에서 150초로 늘렸다. 시작 허가는 15초, 개별 HTTP 응답 대기는 서버에서 최대 5초, 일반 명령 결과 대기는 90초로 유지했다.

1. Owner 도구(`scripts/game-install/link-trial.mjs`)가 첫 결과 확인 화면을 캡처하고 단조 시계로 91,004 ms를 잰 뒤 GET으로 같은 작업을 확인했다. [시험 구동부](../../scripts/account-qr/shared-wpf.mjs)는 임시 Agent만 종료했다. 같은 PC가 오프라인인 동안 GET과 원래 시작 요청 모두 `409 device_offline`이었다.
2. 등록을 초기화하지 않고 새 PID의 Agent를 띄웠다. 같은 기기의 새 런처 상태를 받은 뒤 GET과 같은 키의 POST 모두 기존 작업 ID·배포 지문·순번 9·시작 1회를 반환했다. 새 시작 키는 `state_changed`, 같은 키의 다른 내용은 `request_key_conflict`로 거절됐다. 재연결 전·오프라인·재연결 후의 홈 캡처 3장은 해시가 같았다.
3. WPF와 시험 호스트를 유지한 채 결과 조회를 허용하자 순번 10에서 `completed`, 버전 `1.1.0`이 됐다. 같은 키 재전송과 재조회 후에도 호출 기록은 1줄이었다. 조회 서명, 시험 등록과 임시 프로필의 버전·수정 시각은 그대로였다. 대기 시간은 결과 조회를 지연한 시간이다. 실제 배포처 전송 속도나 게임 설치 소요 시간은 측정하지 않았다.

**증거** · `target/game-install-trial/screens/36df2161-52c2-443b-9744-2615f16ab122/`의 `index.html`에 화면 9장, `http.json`에 요청과 응답 21건, `reconnect.json`에 시간·프로세스 ID·상태를 기록했다. 시험 호스트의 PID는 로컬 제어 파이프에서만 확인하며 HTTP 계약에는 포함하지 않는다.

**검수본** · Link `6767b35`와 런처 `3.0` `f369a8d` 기반 수정본, 웹 `d792ce23a`를 사용했다. SHA-256 기준 `target/pilot-af8fcc4a/Build/Debug/UneekorLauncher.dll`은 `D29960E9…C890`, `target/debug/link-server.exe`는 `0CFB3056…AC43`이다. `target/game-install-trial/`의 `publish/UneekorLinkAgent.dll`은 `FCC76FD6…44B8`, `bin/VerifyWpf/debug/VerifyWpf.dll`은 `800DCAF8…22CD`다. 일반 권한 140건을 통과한 `target/qa-025-lab/d50b8be870ea471e87261582dc7e635e/Link025Lab/Trial.exe`는 `BA6663B0…322B`다. 게스트용 ISO는 변경하지 않았다.

**회귀** · 서명 시험 5개 세션의 화면 52장과 응답을 대조했다. 같은 `target/game-install-trial/screens/`에서 연속 적용(`d68ae4b8-bfb9-4145-b24a-06d34da6ae29`)은 버전별 1회였다. 시작 기록 직후(`4bdb2ad6-3b54-41c0-bee7-fc0b7bae4c05`), 실행 종료 직후(`84f7b8ed-fc88-441c-a9a8-a8d8f823de52`), 결과 저장 직후(`bb28d142-fc04-46d8-b30e-f5b059ab21ad`) 중단은 각각 0·1·1회, 결과 미확인·결과 미확인·복구 필요로 유지됐다. 기본 모의 화면 11장(`target/game-trial/screens/a0e451f5-fb7b-41cd-86fa-35c994c43f91/`), C# 30건, 미리보기 1,605개 시점, 다운로드 모의 80건, Node 109건도 통과했다.

## 구현 순서와 검증

| 순서 | 작업과 통과 기준 |
| --- | --- |
| 1. 로컬 C# 모의 검증 | [작업 상태 검증 30건 통과](#작업-상태-모의-검증). [기존 5개 상황](025-game-download.md#로컬-런처-카드)과 1,605개 시점에서 일치했다. |
| 2. 개발용 화면 연동 | [모의 연동 검증 통과](025-game-download.md#link와-wpf-연동-검증). API 예시와 화면을 모바일 개발자에게 인계한다. 앱 구현은 제외한다. |
| 3. 시험 서비스 실기 통과 | [이 PC의 1B](025-game-install-service.md#이-pc의-서비스-검증)에서 2회 재시작과 원복을 확인했다. 1C 제품별 R1~R3은 [공식 패키지 확인 대기](025-game-install-service.md#배포팀과-확인할-항목)다. |
| 4. 제품 WPF 연결 | `Link/GameUpdates/`에 수신 코드를 연결했다. 배포 전 저장소 간 동일성 검사를 유지한다. 시험용 시계·가짜 서비스는 시험 프로젝트에만 남긴다. [기존 예약 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs#L398)을 확장해 양쪽 선점 순서, 로그아웃·종료·제거, 트레이, Live Range, 업데이트 중 상태 조회와 기능 해제 후 수동 동작을 확인한다. [R4·R6](025-game-download.md#요구사항과-검증)과 Link 밖 변경 목록을 검토한다. |
| 5. 제품 규격 협의 | [파일 수신 계약](../api/game-download.md)을 서버·Agent에 연결했다. 설치 허가 규격은 별도다. 앱은 모바일 담당자가 별도 연동한다. [Agent의 v7 일치 조건](../../windows/Agent/LinkClient.cs#L162)도 점검해 새 버전에서 게임 실행 지원이 사라지지 않도록 한다. 구버전 조회·실행 유지, 90초 초과, 허가 유실, 다른 단말·등록, 023 교체 경합을 포함해 R4~R6을 검증한다. 문제가 생기면 새 허가부터 중지하고 미해결 결과를 대조한다. |

**설계 근거** · 런처 `3.0`의 `f5c35d2` 기반 로컬 작업본에는 미추적 `Link/` 소스가 있다. [프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj)를 MSBuild로 평가해 `EnableDefaultCompileItems=true`, 기존 `Link/` C# 파일 22개의 포함을 확인했다. 따라서 새 C# 파일도 해당 폴더에 두면 기본 컴파일 대상이 된다. 시험용 코드는 폴더 밖에 둔다. 이 확인은 제품 빌드나 실기 결과가 아니다.

## 작업 상태 모의 검증

**2026-12-22 · 32건 통과** · 예약 실패 시 허가 요청 0회, 허가 대기 중 세션 종료와 확인 오류 시 예약 해제, 오류 뒤 명시적 재시도 1회를 확인했다. 5개 상황의 1,605개 시점 대조와 HTTP 기본 32건·서명 포함 44건, PowerShell 80건, Node 109건도 통과했다.

**2026-12-20 · Windows · Link `8ccb14a` 기반 작업본 · .NET SDK 9.0.314 (`net8.0`) · Node.js 24.22.1** · [격리 프로젝트](../../windows/GameUpdateTrial/GameUpdateTrial.csproj) Release 빌드에서 경고·오류 0건, [C# 시험](../../windows/GameUpdateTrial/Program.cs) 30건과 [기존 모의 검사](025-game-download.md#로컬-런처-카드) 189건 통과. 저장소 루트에서 아래 두 명령으로 C# 시험과 미리보기 대조를 각각 실행한다.

```powershell
dotnet run --project windows/GameUpdateTrial -c Release
node scripts/game-install/compare-trial.mjs
```

[GameUpdateJob](../../windows/GameUpdateTrial/GameUpdateJob.cs)은 두 파일의 누적 수신량과 단계별 순번, 확인된 버전을 관리한다. [GameUpdateCoordinator](../../windows/GameUpdateTrial/GameUpdateCoordinator.cs)는 PC 등록·사용자·세션·작업·배포를 대조한다. 같은 작업의 재전송에는 저장된 상태를 돌려주며, 재시도는 이전 작업과 새 ID를 함께 확인한다. [가상 시계와 모의 서비스](../../windows/GameUpdateTrial/Trial.cs)는 36 B와 40 B 텍스트를 4 B씩 복사하고 두 파일의 SHA-256을 허가 전과 시작 직전에 대조한다.

| 상황 | 확인한 동작 |
| --- | --- |
| 수신과 정지 | 60 B에서 120초간 정지해도 수신량과 순번이 유지됐다. 전송 중단 후 같은 ID에서 40 → 44 B로 이어받았다. 별도 수치 시험에서 4 GiB 초과 위치와 역순·범위 초과 보고를 확인했다. |
| 취소와 허가 | 10,749 ms에 취소하면 허가와 시작 모두 0회다. 10,750 ms에 허가가 확정되면 취소를 거절하고, 11,550 ms에 처음 시작했다. 동시 취소·허가와 중복 요청에서도 시작은 최대 1회였다. |
| 파일 손상과 설치 실패 | 두 파일 중 하나라도 손상되면 시작 0회다. 설치 실패 후 이전 버전이 보존된 경우에만 새 ID로 재시도했다. 이전 상태가 불분명하거나 일부만 갱신되면 복구가 필요하다. |
| 응답 유실 | 허가 여부가 불명확하면 시작을 막았다. 시작 응답 유실과 결과 지연 시에는 예약을 유지하고 같은 ID의 기록만 조회했다. 두 경우 모두 모의 시작 1회, 완료 버전 `1.1.0`이었다. |

[미리보기 대조](../../scripts/game-install/compare-trial.mjs)는 정상·전송 중단·파일 손상·설치 실패·결과 지연을 각각 0~16초 동안 50 ms 간격으로 비교한다. 각 구현에서 작업 ID가 유지됐고 단계·배포 ID·수신량·전체 크기·사유·버전·시작 횟수가 일치했다. C#의 순번은 앱에 보일 단계가 바뀔 때도 증가하므로 별도로 검사한다.

**검증 한계** · 재접속은 같은 프로세스에서 다시 조회했다. 시험 기록은 메모리에만 있고 프로세스를 종료하면 사라진다. 실제 서버·배포 조회, 게임 파일 수신·설치·실행, 서비스 등록, WPF·앱 변경은 없었다. 이후 [격리 WPF 검증](025-game-download.md#link와-wpf-연동-검증)을 별도로 진행했다.
