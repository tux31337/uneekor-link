# 025 GameDay 설치 서비스 시험 이력

이 문서는 GameDay의 이전 서비스와 시험 ISO 기록이다. 현재 검수는 [런처 3.0.4 첫 실행](025-game-download.md#런처-304-첫-실행과-서비스-등록), [GameDay 신규 설치 실기](025-game-download.md#gameday-자동-설치-실기-결과), [제품별 지원표](../remote-control.md#제품별-지원-범위)에서 확인한다.

**2026-12-23 · [WPF 내부 엔진 격리 검증 통과](025-wpf-game-update.md#서명-시험과-최종-허가)** · GameDay는 WPF 내부 엔진으로 전환했다. 이전 서비스와 WPF가 [패키지 판독기](../../windows/GameInstaller/GameDayPayload.cs)와 40개 파일 목록을 공유한다. 서비스는 기존 메모리 대조를 유지하며 재검증 12건 통과, WPF는 [제거 프로그램과 추가 설정](025-game-download.md#업데이트의-추가-설정)까지 확인했다. 런처 최초 설치 준비는 읽기 전용 검사와 차단 조건까지 구현했다. [기존 서비스 기록](#이전-서비스-검증-기록)은 별도 보존한다.

**공유 판독기 회귀** · [오프라인 시험](../../scripts/game-install/verify-payload.mjs) `target/025-payload/test-dRDy46`에서 기존 Update 두 파일과 해제된 게임 파일 40개의 검증, 손상·취소·프로세스 종료·재시작 등 12건이 통과했다. 판정은 `downloaded / hash_unverified`, `installer_unsupported`, 적용 0회였다. `target/025-install-flow/decoder-regression.txt`에 결과를 보존한다. 별도 서비스 등록은 하지 않았다.

## 런처 최초 설치와 일반 권한

**2026-12-23 · [공통 엔진의 Setup과 Update](025-wpf-game-update.md#서명-시험과-최종-허가)** · [읽기 전용 검사](../../scripts/game-install/test-launcher-prerequisites.ps1)로 현재 사용자 등록, VC 런타임과 유효 정책을 구분한다. 이 결과만으로 원격 적용을 허가하지 않는다.

| 작업 | 처리 위치와 권한 |
| --- | --- |
| 수신·서명 확인·해제·백업·파일 교체·버전 확인·복원 | WPF 일반 권한. 실제 대상과 임시 경로에 필요한 생성·변경·삭제 권한이 있어야 한다. 보호된 폴더의 권한 변경이 필요하면 중단한다. |
| 제품과 제거 정보 | 로그인한 사용자 HKCU의 두 키에서 [필요한 키 접근 권한](https://learn.microsoft.com/en-us/windows/win32/sysinfo/registry-key-security-and-access-rights)을 확인한다. 상위 키 생성 권한과 기존 값 쓰기 권한을 구분한다. 새 설치는 기존 키를 재사용하지 않는다. |
| 기존 NSIS와 수동 버튼 | 두 설치기의 `requireAdministrator`와 기존 `runas` 동작을 유지한다. 무인 인자만으로 [Windows 권한 확인](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/user-account-control/how-it-works)이 없어지지 않는다. 원격 경로에서 호출하지 않는다. |
| 시스템 구성 요소와 방화벽 | 기존 상태 조회와 충족 여부 판단은 별개다. 필요한 시스템 런타임 설치·정책 변경 등은 승인된 PC 초기 설치 단계에서 관리자 또는 관리 정책으로 처리한다. [유효 정책](https://learn.microsoft.com/en-us/powershell/module/netsecurity/get-netfirewallrule?view=windowsserver2025-ps)에서 적용 프로필·경로·방향·포트·대상 범위와 [명시적 차단 우선순위](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/rules)를 함께 확인해야 한다. |
| 제품 사용권·약관·Owner 승인 | 사용자와 제품 정책으로 판정한다. 관리자 권한으로 대체할 수 없다. |

**현재 PC** · `target/025-install-flow/launcher-inventory.json`에서 비승격, 기본 폴더와 HKCU 제품·제거 키 없음, 두 상위 키의 생성 접근 가능, [VC14 등록 버전](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170) x64·x86 모두 `v14.51.36247.00`을 확인했다. 두 실행 파일의 인바운드 허용 2개에는 `ProfileInactive Enforced`, 아웃바운드 2개에는 `OptimizedOut`이 있었다. 기존 규칙이 남아 있으므로 신규 PC에서의 준비 완료 여부는 미확인이다. 변경 0건, `InstallSupported=false`다.

**최초 설치에 넣을 조건** · 현재 WPF 작업본에는 최초 설치기 제작 원본이 없다. 별도 저장소에서 [Setup·Update 후보](025-game-download.md#런처-설치기와-전용-프로그램)를 찾았으나 배포 기준본과 승인된 경로·최소 런타임 버전·네트워크 범위·서명 목록은 아직 확인하지 못했다. 현재 구현은 조회와 WPF의 사전 차단(`windows/LauncherUpdate/GameDaySetup.cs`)까지다. 승인된 최초 설치기에서만 부족한 구성 요소와 필요한 최소 규칙을 준비하고 자신이 만든 항목만 기록·원복한다. 동명 규칙 일괄 삭제, 모든 프로필 일괄 허용, 사용자 쓰기 권한 확대는 하지 않는다. 경로·버전·프로필이 바뀌면 WPF가 다시 검사한다. 미확인 상태에서는 모바일에 준비 사유를 돌려주고 원격 승격은 요청하지 않는다.

## 이전 서비스 검증 기록

**2026-12-22 · 이 PC의 시험 서비스 등록·두 버전 무인 적용·재시작·원복 통과 · 실제 GameDay 설치 보류** · [제품 요구사항](../remote-control.md#게임-완전-자동-설치) · [파일 수신 결과](025-game-download.md#실제-파일-수신과-화면) · [다음 작업](025-game-download.md#다음-작업)

## 제품 서비스 연동

**2026-12-22 · 일반 권한 연결 확인** · [제품 서비스](../../windows/GameInstaller/Program.cs)는 `UneekorGameInstaller`라는 Windows 서비스 진입점과 Debug 전용 일반 권한 실행 모드를 갖는다. 두 모드가 같은 수신 코드와 [판정 기록](../../windows/GameInstaller/ReviewStore.cs)을 사용한다. 아래 [시험 서비스](#이-pc의-서비스-검증)와 이름·실행 파일·키·프로토콜을 공유하지 않는다. 이번 빌드에는 설치기 실행 기능이 없다.

- [런처 클라이언트](../../windows/GameUpdateTrial/GameDayReviewClient.cs)가 SCM의 실행 중인 전용 서비스 PID와 연결한 파이프의 PID를 비교한다. 개발 검증에서는 임의 파이프 이름과 시작한 프로세스 PID를 고정한다. 서버는 네트워크 로그온을 거절하고 대화형 세션 및 설정한 SID를 대조한다.
- `requirements`는 기존 게임이 없는 경우의 배포 요건 조회다. `review`는 실제 수신이 끝나고 두 파일을 다시 검사한 뒤 길이와 SHA-256을 먼저 전달한다. 서비스가 서명 목록을 인증한 경우에만 [본문 검증](#제품-패키지-본문-검증)을 요청한다. `lookup`은 동일 작업의 이전 판정만 읽는다. 사용자 입력 경로, 명령행, 계정 자격은 전송하지 않는다. 작업·PC·로그인·원래 창·배포의 결합값을 비교한다. 기록은 교체하지 않으며 디렉터리당 1,024개에 도달하면 새 판정을 거절한다.
- [서비스 배포 목록 검사](../../windows/GameInstaller/ReleaseReview.cs)는 [목록 작성 도구](025-game-download.md#배포팀-파일-목록-대조)와 같은 서명 형식을 사용한다. 별도 신뢰 경로의 `GameDayPublisherPoint`(비압축 P-256 공개점 65바이트), `GameDayInventory`(원문 JSON), `GameDaySignature`(64바이트 P1363)를 빌드에 포함할 수 있다. 현재 세 자료가 없어 `publisher_missing`이다. 서명 오류·파일 대체는 `package_mismatch`, 일치하더라도 기존 NSIS 방식은 `installer_unsupported`다. 서명과 별도로 [서비스용 적용 방법](#배포팀과-확인할-항목)을 확인해야 한다.
- 제품 경로의 [검증 결과와 남은 작업](025-wpf-game-update.md#제품-서비스-판정과-재시작)을 따르며 `install_supported=false`를 유지한다. 실제 Windows 재부팅, 게임 파일 적용과 성공 결과 복구는 검증 전이다.

### 제품 패키지 본문 검증

**2026-12-22 · Windows x64, 일반 권한, Link `6767b35`와 런처 `4b9c7a0` 기반 작업본** · [오프라인 검증](../../scripts/game-install/verify-payload.mjs)은 매번 임시 키로 관측 목록에 서명하고 별도 Debug 빌드에만 공개점·목록·서명을 넣는다. 개인키는 저장하지 않는다. 정식 배포처의 확인이나 Windows 서비스 계정에서의 본문 시험은 남아 있다.

1. [런처 수신기](../../windows/GameUpdateTrial/PackageDownload.cs)가 두 파일을 다시 읽고 배타적으로 열어 둔다. [GameDayDownload](../../windows/GameUpdateTrial/GameDayDownload.cs)가 로그인·사용권·점유 등을 재검사하고 수동 동작과 겹치지 않게 예약한다. [파이프 클라이언트](../../windows/GameUpdateTrial/GameDayReviewClient.cs)는 PID와 매 응답의 요청 식별값·작업·범위를 확인한다. 기존 조회, 완료 기록 복구나 동일 요청 재전송으로 새 전달을 시작하지 않는다.
2. [판정 저장소](../../windows/GameInstaller/ReviewStore.cs)는 기존 기록을 먼저 반환한다. 새 `review`는 내장 공개키로 배포 목록 서명과 두 파일의 길이·지문을 대조한다. 일치할 때만 `send_installer`로 69,864 B를 받고, 보호된 사본의 해시까지 맞으면 `send_data`로 7,681,818,592 B를 받아 같은 요청의 `package_end`를 확인한다. 본문 제한은 총 10분, 읽기 대기는 15초다.
3. [서비스 검사기](../../windows/GameInstaller/PackageReview.cs)는 서비스 계정만 접근할 수 있는 임시 파일을 독점 생성하고 닫을 때 삭제한다. 전체 보조 파일의 SHA-256을 다시 계산한 뒤, [내장 목록](../../windows/GameInstaller/GameDay20261109.json)의 구간 안에서만 순차 해제한다. 경로를 만들거나 추출물을 저장하지 않고 블록 길이·해제 크기·SHA-256을 대조한다. 검사 중 파이프 종료 시 작업을 중단한다. 40개가 모두 일치해도 판정은 `installer_unsupported`이며 설치 권한이 생기지 않는다.

**검증 범위** · [시험 클라이언트](../../windows/GameUpdateTrial/GameDayPayloadChecks.cs)는 보관본을 로컬 전송 수단으로 읽고 실제 런처와 공유하는 수신기·파이프 코드를 실행했다. 공식 목록이 없는 기본 빌드에서 본문 0 B, 실행 파일 변경 시 데이터 요청 0회, 수신 도중 취소·서비스 강제 종료 시 사본 0개와 미완료 판정 부재를 확인했다. 첫 정상 검사는 `target/025-payload/test-ojLRtq/reviews/cd263064a1724d12a00b472cf65e35d3.json`에 `CheckedFiles=40`으로 남았다. 원본 서버 요청, 서비스 등록, 설치 실행은 모두 0회다.

**최종 12건 통과** · `target/025-payload/test-7KtsSS/reviews/`에서 데이터 전송 중 1바이트를 바꾼 `f64682c3…`은 `package_mismatch`, 압축 해제 0개였다. 원래 보관본을 쓴 `562137a7…`은 7,681,888,456 B, 순번 1835, `downloaded / hash_unverified`, `CheckedFiles=40`, `installer_unsupported`, 실행 0회였다. 재시작 후 동일 요청 본문 재전송 0 B, 다른 사용자 조회 `review_missing`과 작업 종료 후 서비스·런처 임시 사본 부재를 확인했다.

**실제 런처 회귀** · 별도로 `-ProductServiceReview`에서 로컬 Rust 서버·Agent·격리 WPF와 미서명 일반 권한 서비스를 연결했다. 현재 사용자 미등록, `not_installed`와 `publisher_missing`, 0 B, 실행 0회, 프로세스 재시작과 동일 작업 복구, WPF 기록 유실 시 409를 확인했다. 기록은 `target/025-product-service/review-de35cf31-7ea2-42e6-a9f0-72d8eaa76cc6.json`이다. Release 빌드, 공유 소스 대조, C# 서명 13건·설치 판정 30건·복구 14건·전송 32건, Node 목록 대조 8건 통과.

| 검수 파일 | SHA-256 |
| --- | --- |
| `target/pilot-2bfb5950/Build/Debug/UneekorLauncher.dll` | `F926E3A47427E4218999FBA6A985C7E50256A22802DD495C967492248514D230` |
| `target/pilot-db593d2b/Build/Release/UneekorLauncher.dll` | `97EA571519063F4D0007E4BF665E9689A092CA9997A5A375ACA839D6AEFAFA60` |
| `target/025-payload/bin/UneekorGameInstaller/release/UneekorGameInstaller.dll` | `792E3AD5F8F661F5E917DEF2905A402551A85E4CB5C4B6EFE6BFC0299DCF3362` |

### 제품 서비스 등록 검증

**2026-12-22 16:54 KST 통과** · 승인된 한 세션에서 [관리 도구](../../windows/GameInstallerSetup/Program.cs)와 [감독 스크립트](../../scripts/game-install/product-service.ps1)로 실제 런처 개발 DLL과 SCM을 연결했다. PID 35584 → 43644, 정지 중 service_unavailable, 판정 두 건과 수정 시각 유지, not_installed / publisher_missing, 원본 요청·실행 0회. 서비스·전용 폴더 제거와 기존 런처·Agent·등록 시험 서비스 상태 일치를 확인했다. `target/025-product-service/`의 `review-89638855-11b0-4875-866e-fc1220fcd070.json`, `fdc6b92b5fd44b30abf45c6ddb37acc5` 전후 SHA-256 모두 `99B1A2456E30F88D92ADB579E35C02F0CF84C6F230A0F1C493AA26AFC520C239`. 등록 검증 후 미설치 조회에도 동일 배포 목록을 강제했다. Release 빌드, C# 13건·Node 8건 통과. [다음 작업](025-game-download.md#기존-패키지의-게임-파일).

1. 승인 범위는 `scripts/game-install/run-link-trial.ps1 -RegisteredProductReview` 한 세션이다. 해당 PC의 관리자 승인 한 번으로 수동 시작 `NT SERVICE\UneekorGameInstaller` 계정을 사용한다. `%ProgramFiles%\UneekorGameInstaller` 아래 실행 파일과 사용자 SID, `Reviews` 기록만 생성한다. 관리자와 SYSTEM에는 전체 권한, 서비스에는 실행 파일 읽기·실행과 기록 폴더 수정, 로그인 사용자에게는 읽기·실행만 부여한다. 기존 서비스나 폴더가 있으면 중단한다.
2. [로컬 요청 도구](../../scripts/game-install/product-review.mjs)로 판정 두 건, 정지 중 `service_unavailable`, 재시작 후 PID 변경, 같은 결과와 파일 수정 시각, 실행 0회를 확인한다. 사용 중인 런처·Agent, 계정, 방화벽, 게임과 배포 환경은 바꾸지 않는다. 서비스 생성·정지 등 Windows 이벤트 기록은 남을 수 있다.
3. 오류·종료 시 관리 도구가 등록한 서비스만 중지·삭제하고 허용한 파일과 빈 전용 폴더를 제거한다. 감독 프로세스가 종료되면 대기 시간 제한으로 정리를 시도한다. `target/025-product-service/<세션>/baseline.json`과 `after.json`, 서비스·폴더 부재를 확인한다. 비정상 종료로 남았다면 이름·경로·계정·실행 파일 해시를 먼저 대조한다. 범위가 다른 서비스나 예상 밖 파일은 건드리지 않는다.

## 이 PC의 서비스 검증

**2026-12-22 15:55:29~15:56:47 KST · 승인 범위 검증 완료.** 이 PC에서 `-PcServiceCheck`를 실행했다. 일반 권한의 격리 WPF가 최초 1회 UAC로 관리 프로세스를 시작했다. 수동 시작 `UneekorLinkLab025`가 세션 0에서 서명된 시험 패키지를 버전별 6,389 B씩 순서대로 적용했다. 추가 승인·설치 창 조작·중복 실행은 모두 0회였다. 재시작 후 서명된 조회 티켓으로 작업 ID, 완료 버전과 실행 기록을 복구했다. 같은 시작 키 재전송 후에도 호출 기록은 한 줄이며 사용자 프로필 수정 시각, 조회 티켓과 등록 내용이 유지됐다.

| 확인 버전 | 작업 ID | 서비스 PID 변경 | 실행 횟수 |
| --- | --- | --- | --- |
| `1.1.0` | `fc5712fa-0c7c-4a1e-bda9-cd5457fce0d0` | 32020 → 38272 | 1 |
| `1.2.0` | `2b8b9f63-588a-4093-b664-37c1e047f754` | 38272 → 43724 | 1 |

**원복 완료** · `target/qa-025-lab/4001641b832345b89ec2ca970f4de86c/`에서 `baseline.json`과 `after.json`의 SHA-256이 모두 `6FBA58CF5A521F98CB5F4C0A5805190A9A6010EAE6BEAF60748C199EA81B54D1`이다. 서비스와 `C:\Program Files\Link025Lab` 부재를 재확인했다. 런처 11004, 실사용 Agent 36776, 다른 시험 Agent 4개의 PID·세션과 `UneekorLauncherRegistrationTest`의 수동·중지 상태가 같았다. 비교 대상은 이 항목에 한정된다.

**실행 근거** · 같은 키트의 `Link025Lab/Trial.exe` SHA-256 `32AD79060F6C8803D192C81CC6E3D7AD99315C97037AF79FEC06F9A3AD56C7C0`. `target/game-pc-service/screens/64dd2643-4219-4808-8dee-7599ca9c1750/`에 `restarts.json`, `http.json`, `ranges.json`, `activity.json`과 WebView2 화면 13장을 보존했다. 두 버전 모두 허가부터 결과 확인까지 수동 작업·게임 시작이 차단됐고 완료 뒤 해제됐다. 임시 Owner와 로컬 Debug 시험 API, 시험용 서명과 프로필을 사용했다. [제품 API의 사용자 등록 확인](025-wpf-game-update.md#이-pc의-업데이트-대상-확인)은 별도로 검증했다. Windows 전체 재부팅, 최초 UAC 취소, 다른 Windows 사용자 실기, 실제 GameDay 설치·등록은 이번 결과에 포함하지 않는다.

**Windows 기록** · `target/game-pc-service/scm-events.json`에는 시험 구간의 Service Control Manager 이벤트 7045 한 건이 있다. 15:56:04 KST에 `"C:\Program Files\Link025Lab\Trial.exe" service`와 `NT SERVICE\UneekorLinkLab025`로 등록했다. 재시작은 `restarts.json`에서 PID 변경과 작업별 결과로 확인했다. 시험 API 기록 38건을 대조해 두 작업 모두 순번 8에서 완료되고 GET과 같은 키의 POST가 같은 결과를 반환했음을 재확인했다.

### 시험 범위와 원복 절차

[기존 VM과 ISO 절차](#1b-격리-windows-준비)는 과거 별도 계정 시험 기록이다. 이번 승인은 시험 전용 서비스의 임시 등록·실행·재시작·제거에 한정했다. 실제 게임, 방화벽, 기존 런처·Agent·서비스, 인증서 신뢰 설정과 배포는 유지했다.

1. **승인 전** · [일반 권한 시험](../../scripts/game-install/verify-windows.ps1)과 `-PcServiceKit` 빌드는 SCM을 변경하지 않는다. 준비된 키트는 서명된 시험 파일 두 버전만 취급한다. 제품 배포 키나 GameDay 설치 권한이 없다.
2. **승인 후** · 실행 중인 런처·Agent와 `UneekorLauncherRegistrationTest` 상태를 기록한다. 같은 이름의 시험 서비스나 대상 폴더가 이미 있으면 건드리지 않는다. 실행 도구(`scripts/game-install/run-link-trial.ps1`)의 `-PcServiceCheck`는 새 키트를 만들고 같은 사용자 UAC 승인 한 번으로 [관리 프로세스](../../windows/InstallTrial/PcService.cs)를 구동한다. 수동 시작 `UneekorLinkLab025`, 가상 계정 `NT SERVICE\UneekorLinkLab025`, 전용 경로 `C:\Program Files\Link025Lab`만 쓴다.
3. **통과 기준** · 일반 권한 [WPF](../../windows/VerifyWpf/PcService.cs)에서 로컬 서명 파일 `1.1.0`, `1.2.0`을 순서대로 요청한다. 버전마다 시험 실행 1회, 추가 승인·창 조작 0회, 서비스 PID 변경 후 서명된 조회로 같은 ID·버전 확인, 중복 요청 뒤 호출 기록과 프로필 수정 시각 유지. 종료 후 서비스·전용 폴더가 없어야 한다.
4. **복구** · 종료·오류 시 관리 프로세스가 이번에 만든 서비스만 중지·삭제하고 등록 ID, 허용 파일명과 링크 유무를 대조해 해당 파일과 빈 폴더만 제거한다. 자동 정리 실패 시 서비스 이름·실행 경로·등록 ID를 대조한 뒤 같은 범위만 수동 정리한다. 예상 밖 파일·링크나 다른 등록이 있으면 보존한다. 이전 런처·Agent와 기존 등록 시험 서비스의 상태를 다시 대조한다.

**실행 직전 검사** · [설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)는 허가·버전·세션·점유를 조회 티켓 저장 뒤와 파이프 연결 뒤 다시 읽는다. [엔진](../../windows/InstallTrial/Engine.cs)은 파일 잠금과 재검증, 시작 기록 저장 후 같은 [파이프](../../windows/InstallTrial/Channel.cs)에서 실행 직전 재확인을 요청한다. 응답이 없거나 2초 내 확인하지 못하면 실행하지 않는다. 실행 기록이 남은 미완료 건은 재시작 후에도 자동 재실행하지 않는다.

**2026-12-22 15시 확인** · 실제 Windows 로그인 세션에서 런처 PID 11004, Agent PID 36776, 기존 `UneekorLauncherRegistrationTest` 수동·중지, 시험 서비스와 전용 경로 없음. 임시 등록·실행·원복의 영향 범위를 안내하고 승인을 요청했다. 등록과 UAC 호출은 하지 않았다. 현재 PC에서 승인 후 실행 도구(`scripts/game-install/run-link-trial.ps1`)의 `-PcServiceCheck`만 사용한다. 로컬 Rust MSVC의 설치 위치가 PATH에 없다면 이 PC의 `%TEMP%\uneekor-link-rust-78a9f64d` 아래 `cargo`를 CARGO_HOME, `toolchains`를 RUSTUP_HOME으로 쓰고 `toolchains\toolchains\stable-x86_64-pc-windows-msvc\bin`을 해당 셸의 PATH에 추가한다. 검증한 CARGO_TARGET_DIR은 저장소의 `target/qa-025-rust`다.

**원복 증거** · [검사 중 예외](../../scripts/account-qr/shared-wpf.mjs)가 나도 제어 파이프가 열린 뒤라면 WPF 정상 종료를 요청해 관리 프로세스가 정리하도록 한다. 새 키트의 `baseline.json`과 `after.json`에서 프로세스 ID·세션, 기존 등록 시험 서비스 상태와 시작 유형, 시험 서비스·폴더 부재를 비교한다. 버전별 검증(`scripts/game-install/link-trial.mjs`)은 `target/game-pc-service/screens/<실행 ID>/restarts.json`에 작업 ID, 확인한 버전, 실행 횟수, 재시작 전후 PID와 프로필 수정 시각을 남긴다. 중복 요청으로 프로필·조회 티켓이 바뀌거나 서비스 측 등록이 다르면 실패다. 예외로 결과가 비어 있으면 통과로 간주하지 않는다.

**일반 권한 근거** · `target/qa-025-lab/`의 다음 검수본은 별도 프로세스에서 각 223건을 통과했다. 시작 기록 직후 사용 중·점유 미확인·잠금·예외·최종 확인 누락 시 실행 0회와 재시작 뒤 추가 실행 0회를 포함한다. 위 SCM 실기와 별도 집계다.

| 폴더 | Link025Lab/Trial.exe SHA-256 |
| --- | --- |
| `0aaad1d819a6470aa8195152b41ba24a` 일반 | `DEF0F57D3E3B564C5559892313E26C232EA219DAC3F68EF6A7098F7D6D05F388` |
| `a0cd5dec73074e339040d6c721009647` PC 서비스 시험 진입점 포함 | `FDDC0906C0DA06954F755CF189D15E30BFA6E2D53DFA1FCE67327CB607663C33` |
| `204d2f605a46400484f553f1cf790aca` 15시 PC 키트 · 서명 전송 44건도 통과 | `6D99904353EF5C493E280AA396311BE0CC7A052AF68CD42FF5E97300E5459AED` |

**마지막 로컬 검증** · `target/025-safety/screens/` 아래의 `791ec198-3bf0-46a7-aa33-a1a93bca9db8`은 결과 확인 뒤 수동 작업 복귀, `d9c6ae5d-09c0-463b-a5a5-4a13bfa23aed`는 두 버전 각각 1회와 WPF 재시작 후 읽기 전용 복구, `6a812fdc-9c2b-408e-bfce-c802a5321bf9`는 시작 기록 직후 호스트 종료와 재시작 후 결과 미확인·실행 0회를 확인했다. 검증 후 `UneekorLinkLab025`와 전용 폴더가 없고 기존 등록 시험 서비스는 수동·중지 상태였다.

## 사용자가 경험할 동작

**PC 관리자가 처음 한 번 기능을 켜면, 이후에는 PC 소유자(Owner)가 휴대폰에서 한 번 요청하는 것만으로 게임을 설치할 수 있다.** 정상 설치 중에는 PC에서 권한을 승인하거나 파일을 고르거나 런처를 다시 시작할 필요가 없다. 앱을 닫아도 PC는 접수한 작업을 계속한다.

| 시점 | 사용자가 보는 화면 | 시스템 동작 |
| --- | --- | --- |
| 최초 PC 설정 | 런처 설정 → Link → **휴대폰에서 게임 설치 허용** | 기본값은 꺼짐이다. 대상 Windows 사용자, 허용 제품과 저장 위치를 보여 준다. PC 관리자가 서명된 설치 전용 서비스의 설치를 한 번 승인한다. 취소해도 기존 Link 기능은 유지한다. |
| 휴대폰에서 선택 | PC 탭 → 내 PC → GameDay → **업데이트** | PC 이름, 현재 버전과 목표 버전, 다운로드 용량, 필요 여유 공간을 확인하고 한 번 요청한다. 새 게임은 추후 지원 제품에서 **설치**로 표시한다. |
| 진행 중 | 다운로드 중 → 파일 확인 중 → 설치 중 → 설치 결과 확인 중 | 실제 수신량을 아는 다운로드 구간만 퍼센트로 표시한다. 다른 화면으로 이동했다가 돌아오면 같은 작업을 보여 준다. |
| 완료 | **업데이트 완료**와 확인된 버전 | PC 런처와 휴대폰의 제품 상태가 함께 갱신된다. 게임 실행은 사용자가 따로 선택한다. |
| 시작 불가 | **PC에서 최초 설정 필요**, **타석 사용 중**, **저장 공간 부족**, **이 버전은 PC에서 업데이트** 등 | 이유와 가능한 조치를 표시한다. 차단된 작업이 나중에 임의로 시작되거나 PC에 승인 창이 뜨지 않는다. |

**첫 적용 범위** · 잠금이 풀려 있고 지원 런처에 로그인한 PC 한 대에서 시작한다. 등록된 Owner 단말만 이미 설치된 GameDay 정식판을 검증한 버전으로 갱신할 수 있다. [신규 게임 설치](#신규-게임-설치)는 같은 서비스로 별도 검증한다. 예약 설치, 신버전 공개 시 일괄 설치, 꺼진 PC 켜기, 잠금 해제, 강제 종료, 자동 재부팅, 재설치·제거와 알파판은 첫 적용에서 제외한다.

## 설치 전용 서비스가 필요한 이유

[Windows 권한 검사](025-game-download.md#windows-권한-검사)에서 일반 권한으로 시작하는 방식은 R2를 통과하지 못했다. 런처와 Agent는 현재 사용자 권한을 유지한다. PC 관리자가 허용한 게임 파일 적용만 별도 Windows 서비스에 맡기는 방안을 검증한다. Windows 권한 설정은 그대로 두며 관리자 암호를 저장하지 않는다.

**GameDay 정식판 `2026.11.9`는 검사 대상이며 현재 자동 설치 대상에서 제외한다.** 다음 조건을 충족하는 공식 패키지나 지원 경로를 확보해야 한다. 기존 설치기가 조건을 만족하지 못하면 게임 배포 측에 패키지 변경을 요청하고 PC 수동 업데이트를 유지한다.

| 발견한 제약 | 지원에 필요한 증거 |
| --- | --- |
| [정식판 설치 절차](025-game-download.md#설치-절차와-실행-파일-대조)에 프로세스 강제 종료 6건과 방화벽 규칙 추가 4건이 있다. | 사용 중이면 변경 없이 중단하는 공식 설치 방식과 필요한 네트워크 설정 범위를 확인한다. 강제 종료나 승인되지 않은 방화벽 변경이 남으면 해당 패키지를 제외한다. |
| 서비스는 [사용자 화면과 분리된 세션](https://learn.microsoft.com/en-us/windows/win32/services/interactive-services)에서 동작한다. | 서비스 환경에서 보이지 않는 대화상자 대기, 재부팅, 게임 실행 없이 종료되는지 확인한다. 지원 인자와 성공·실패·재부팅 코드는 패키지별로 검증한다. |
| 정식판은 [사용자별 설치 정보](025-game-download.md#설치-절차와-실행-파일-대조)를 쓰고 [런처](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs#L15)는 로그인한 사용자의 값을 읽는다. [HKCU는 실행 계정의 영향을 받는다](https://learn.microsoft.com/en-us/windows/win32/sysinfo/predefined-keys). | 배포 측이 지원하는 PC 단위 파일 적용과 사용자별 등록 방식을 확인한다. 해당 사용자로 런처를 다시 열어도 같은 제품·버전을 읽고 다른 사용자 등록은 바뀌지 않아야 한다. |
| [현재 배포 응답](../../../uneekor-api/src/dist/dist-software/dist-software.controller.ts#L86)에는 두 파일의 개별 SHA-256이 없다. | 배포 원본에서 확인한 파일별 크기·SHA-256을 포함한 서명된 배포 목록을 준비한다. 다운로드한 검사본의 해시나 ETag만으로 자동 설치를 열지 않는다. |

### 이 PC의 실제 설치 전제

**2026-12-22 15:54~16:05 KST 재확인** · `target/game-pc-service/user-status.json`에 로그인 사용자 HKCU와 HKLM 양쪽의 32·64비트 제품 키 없음, 제거 정보 0건, 기본 폴더 없음, `missing / installation_unknown`을 기록했다. [실제 API에서 설치 대상 없음](025-wpf-game-update.md#이-pc의-업데이트-대상-확인)으로 종료됐다. [설치 파일 캐시](025-game-download.md#신규-설치와-업데이트-비교)와 과거 수동 설치 이력은 현재 등록을 입증하지 않는다.

2026-12-22 15시 로그인 계정으로 [보관본 검사](../../scripts/verify-game-download.ps1)를 실행했다. `target/025-recovery-wpf/user-check.json`에 `UserRegistration=missing`, `UpdateCandidate=user_registration_missing`, `Installation=installation_unknown`, `RemoteInstallAllowed=false`를 기록했다. HKCU·HKLM의 32·64비트 제품 키와 GameDay 이름의 제거 정보, `C:\Uneekor\GameDay`가 없었다. 과거 관측 버전이나 다른 경로의 파일만으로 갱신을 허용하지 않는다. 미등록 상태에서 [신규 설치](#신규-게임-설치)로 전환하지 않는다.

1. **출처** · 배포 담당이 배포 전 최종 서명 EXE와 같은 릴리스의 NSISBIN 원본에서 파일별 길이·SHA-256을 산출한다. 릴리스 ID, `release`, `update` 또는 `setup`, 허용 이전 버전, 대상 버전, 파일명·서명자와 적용 방법 ID를 함께 서명하고 서비스에서 고정한 배포 키로 검증한다. 기존 원본 빌드 보관소와 서명 기록을 먼저 요청한다. 로컬 관측값을 공식값으로 입력하거나 배포 서버에 다시 조회하지 않는다. 인접 API `535b31d`의 [배포 응답](../../../uneekor-api/src/dist/dist-software/dist-software.controller.ts#L86)에는 이 증거가 없다.
2. **설치 방식** · 기존 [수동 설치기](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)는 `runas`와 `/S`를 사용한다. 이 경로의 1223은 Windows 승인 취소이며 설치기의 종료 코드가 아니다. 현재 패키지의 강제 종료 6건·방화벽 요청 4건·실행 계정 HKCU 기록을 생략하는 공식 옵션은 확인하지 못했다. 배포 측에서 파일 적용만 수행하고 사용 중에는 변경 없이 거절하는 빌드와 로그인 사용자 등록 절차를 제공해야 한다. 지원되는 방식으로 WPF가 사용자 등록을 마친 뒤 [실제 런처 인식](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs)과 두 파일·콘텐츠를 대조한다.
3. **실패와 복구** · 공식 성공·실패·재부팅 코드표, 무인 인자, 이전 버전 복원 패키지 및 저장 데이터·등록 정보 복구 절차를 확보한다. 시험의 0·3010을 제품 규격으로 간주하지 않는다. 현 상태에서는 실제 설치·제거로 원복을 시험하지 않는다. 기존 버전·등록과 저장 데이터가 온전히 보존된 경우만 실패로 확정하고 일부 변경은 복구 필요, 실행 결과 미상은 조회만 허용한다.

1B의 이번 승인 범위는 완료됐다. [배포 자료 확인](#배포팀과-확인할-항목) 후에도 실제 GameDay 설치·제거, 방화벽 변경, 실사용 런처·Agent 교체와 배포는 각각 영향·복구 방법을 설명하고 별도로 승인받는다.

### 배포팀과 확인할 항목

1. **파일 출처** · `uneekor-api` 작업본 `535b31d`와 로컬에서 확인 가능한 `origin/main` `b45e871` 사이의 `src/dist` 차이는 없었다. [소프트웨어 엔티티](../../../uneekor-api/src/dist/dist-software/entities/dist-software.entity.ts)와 [응답](../../../uneekor-api/src/dist/dist-software/dist-software.controller.ts#L86)은 `file_url`과 `file_size` 한 쌍이다. [장비용 checksum](../../../uneekor-api/src/dist/dist-device/entities/dist-device.entity.ts)은 다른 제품용이다. 배포팀에서 서명 후 최종 산출물 두 개의 해시·크기와 서명된 목록, 독립적으로 확인한 공개키를 제공해야 한다. [오프라인 대조](025-game-download.md#배포팀-파일-목록-대조)에서 동일 파일인지 확인한다.
2. **서비스용 적용 방법** · [두 설치기](025-game-download.md#신규-설치와-업데이트-비교) 모두 실행에서 제외한다. 배포팀에 사용 중이면 변경 전에 중단하고 강제 종료·방화벽 조작·사용자 등록·실행·재부팅을 생략하는 공식 적용 방법을 요청한다. 네트워크 설정이 필수라면 정확한 프로그램·방향·프로필과 기존 규칙 보존·복구 절차를 별도 검토한다. 서비스는 승인한 PC 위치에만 파일을 적용하고, 사용자 등록은 해당 로그인 WPF에서 지원되는 방식으로 수행한 뒤 재조회한다. 서비스 계정의 HKCU를 로그인 사용자 정보로 복사하지 않는다.
3. **종료와 원복** · [Uneekor 공개 지원 안내](https://uneekor.com/en-us/help-center/software)는 런처 업데이트와 문제 발생 시 재설치를 안내한다. 검토한 공개 안내와 로컬 소스에서는 GameDay 서비스용 명령·코드표·무인 원복 규격을 확인하지 못했다. [NSIS 무인 옵션](https://nsis.sourceforge.io/Docs/Chapter3.html) `/S`에서도 [스크립트 대화상자](https://nsis.sourceforge.io/Docs/Chapter4.html)가 남을 수 있고 [기본 종료 코드](https://nsis.sourceforge.io/Docs/AppendixD.html) 0·1·2는 변경할 수 있다. 배포팀이 보장한 인수, 서비스 세션별 성공·취소·실패·재부팅 코드와 지원 이전 버전, 파일·세이브·사용자 등록의 백업 및 복원 절차가 필요하다. 그전에는 결과가 모호한 작업에 재실행·재설치를 허용하지 않는다.
4. **실기 순서** · 기존 정식판과 해당 사용자의 등록·사용권이 확인된 PC에서만 `update`를 검수한다. 현재 PC처럼 등록이 없으면 `setup`의 별도 패키지·약관·설치 경로·원복 범위 검토와 승인이 먼저다. `2026.11.9`를 신규 설치해도 같은 버전의 업데이트 시험은 성립하지 않는다. 업데이트 전후 두 실행 파일, 콘텐츠, 로그인 사용자 런처 인식, 저장 데이터와 서비스 기록을 모두 대조한다.

## 구성과 권한

| 구성 요소 | 책임과 제한 |
| --- | --- |
| 휴대폰 | 선택한 PC와 제품, 설치 종류, 화면에서 확인한 배포 ID, 요청 키만 전달한다. 임의 URL, 파일 경로, 설치 인자, 관리자 정보는 받지 않는다. |
| Link 서버 | 계정·등록 단말·PC의 현재 Owner 권한을 확인한다. 작업과 상태를 저장하고 설치 직전에 해당 작업에만 유효한 단기 허가를 발급한다. 게임 파일은 Link 서버를 경유하지 않는다. |
| Windows Agent | 기존 연결로 작업과 상태를 전달한다. Windows 사용자·로그인 세션과 런처가 그대로인지 확인한다. [023 Agent 교체](023-auto-update.md#명령과-교체가-겹칠-때)와 게임 설치가 겹치지 않게 예약한다. |
| WPF 런처 | [기존 배포 조회](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs#L619)를 재사용한다. [WPF의 Link 폴더](025-wpf-game-update.md#파일-배치)에 원격 파일 수신·서비스 인계를 두고 기존 수동 설치 경로를 유지한다. 사용권, 타석·게임, 수동 업데이트와 설치 후 사용자별 등록을 확인한다. |
| 설치 전용 서비스 | PC 전체에서 한 번에 한 작업만 처리한다. 보호된 저장소에서 패키지와 시작 허가를 독립적으로 확인하고, 허용된 설치 방식으로 적용한 뒤 종료 결과와 파일 상태를 기록한다. |

### 서비스가 허용하는 범위

- **설치와 관리** · 서명된 PC 설치 프로그램만 서비스 설치·변경·제거를 담당한다. 전용 서비스 계정과 필요한 폴더 권한부터 검증한다. [LocalSystem의 광범위한 권한](https://learn.microsoft.com/en-us/windows/win32/services/localsystem-account)을 기본으로 가정하지 않는다. 필요한 권한을 좁힐 수 없는 패키지는 별도 보안 검토 전까지 비활성이다. 서비스 실행 파일과 설정, 작업 기록을 일반 사용자가 교체할 수 없게 한다.
- **PC 내부 통신** · 사용자 세션용 [기존 파이프](../../windows/Shared/AgentPipe.cs)와 서비스용 통신을 분리한다. [로컬 명명된 파이프의 접근 권한](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)을 명시하고 원격 접속을 거부한다. 양측이 상대를 검증하고 등록한 Windows 사용자·세션에 연결한다. PC로 들어오는 네트워크 포트를 추가하지 않는다.
- **파일 신뢰** · 배포 담당이 서명한 목록에 제품, 정식 채널, 설치 유형, 허용 이전 버전, 목표 버전, 필수 파일·서명자·해시, 검증한 설치 방식 ID와 결과 확인 기준을 묶는다. 서비스는 허용 목록에 내장한 동작만 수행한다. 만료·철회·다운그레이드·다른 제품 전환은 거절한다.
- **파일 인계** · WPF가 공식 배포처에서 받은 파일을 작업별로 전달한다. 서비스는 크기를 제한해 보호된 폴더에 복사하고 두 파일을 다시 검증한다. 사용자 폴더의 EXE를 직접 실행하지 않는다. 설치 대상은 최초 설정에서 승인한 위치로 제한하고 경로 바꿔치기와 링크를 차단한다. 다운로드·사본·압축 해제·복구에 필요한 최고 사용량을 드라이브별로 산정한다.
- **설치 허가** · 서버가 서명한 일회성 허가에 PC 등록 ID, 작업 ID, 배포 목록 지문과 만료 시각을 넣는다. 서비스는 허가를 직접 검증하고 PC 등록에 연결된 Windows 사용자와 요청 세션을 대조한다. 배포 서명과 Owner의 설치 허가가 모두 필요하다. 로컬 요청만으로 설치할 수 없다.

## 요청부터 완료까지

1. **조회** · 서버·Agent·WPF·서비스가 모두 지원하고 사용자 설정이 켜진 PC에서만 설치 가능 여부를 반환한다. 현재 버전·채널·목표 파일이 바뀌면 다시 조회한다. 등록과 사용권이 유효하고 타석이 비어 있다는 최신 근거가 필요하다.
2. **접수** · 서버는 동일한 `request_key` 재전송에 같은 `job_id`를 반환한다. 같은 키로 대상을 바꾸면 거부한다. 다른 키로 같은 작업을 다시 눌러도 진행 중인 작업에 연결한다. 다른 설치 요청은 중복 실행 없이 거절한다. 오프라인 PC에 새 설치를 예약하지 않는다.
3. **다운로드와 검증** · 접수 후 PC가 공식 배포처에서 받는다. 앱이 닫혀도 작업은 계속된다. 전송 중단 시 동일 배포본임을 확인한 구간만 이어받고 마지막에 전체 파일을 대조한다. 이 단계까지는 사용자가 취소할 수 있다.
4. **설치 직전** · 수동 설치·게임 시작·런처 종료·Agent 교체가 겹치지 않도록 해당 PC의 설치 작업을 예약한다. 게임, Live Range, 잠금과 타석 상태를 다시 확인한다. 권한 회수, 계정 변경, 다른 사용자 세션, 상태 불명, 대상 변경 또는 연결 끊김이면 설치를 시작하지 않는다. 서버가 취소와 최종 허가를 한 번에 판정하고 허가를 저장한 뒤 전달한다.
5. **설치** · 서비스는 마지막 로컬 확인 후 시작 기록을 디스크에 저장하고 한 번만 실행한다. 허가 이후에는 취소 버튼을 숨긴다. 허가 후 권한 회수나 연결 끊김이 발생해도 설치기를 강제 종료하지 않는다. 권한을 잃은 단말에는 상태를 더 보내지 않는다.
6. **완료 확인** · 검증된 성공 종료 코드, 대상 제품·버전, 필수 파일과 콘텐츠 검사, 사용자 런처의 설치 인식이 모두 일치해야 완료다. GameDay는 시작 파일과 실제 게임 실행 파일을 모두 비교한다. 정상 종료만 확인했거나 재부팅이 필요하면 완료를 표시하지 않는다.

### 장시간 작업과 복구

[기존 v7 명령](../api/websocket.md)은 결과 대기가 90초다. 새 기능은 빠른 접수 응답과 장시간 작업 조회를 분리한다. 서버는 작업별 마지막 상태와 변경 순번을, 서비스는 실행 시작과 종료 결과를 보존한다. 앱 재접속 시 최신 상태부터 읽고 누락된 결과는 같은 ID로 재전송한다. 이전 등록의 작업은 재등록한 PC나 새 Owner에게 넘기지 않는다.

| 상황 | 휴대폰 표시 및 처리 |
| --- | --- |
| 다운로드 실패, 취소, 배포 중지, 파일 검증 실패 | **설치 전 중단**과 원인을 표시한다. 미완성 파일은 제한된 기간만 보관하고 검증 실패 파일은 재사용하지 않는다. 기존 게임은 유지한다. |
| 다운로드 중 PC를 사용하기 시작함 | **PC 사용 중**으로 끝낸다. 게임을 종료하지 않는다. 사용자가 나중에 다시 요청하면 유효한 다운로드만 재사용한다. |
| 설치기가 실패 코드로 종료 | **설치 실패**와 확인된 이유를 표시한다. 기존 버전과 저장 데이터를 확인하고 부분 변경이 있으면 복구 절차로 넘긴다. |
| 허가 전달 후 응답 유실, 서비스 재시작, 설치기 정지 의심 | **결과 확인 중**으로 표시하고 작업 기록·실행 상태·파일을 대조한다. 증거가 부족하면 **결과 미확인**으로 남기고 중복 설치를 차단한다. |
| 재부팅 필요, 일부 파일만 교체, 사용자 등록 누락 | **재부팅 필요** 또는 **복구 필요**로 구분한다. 자동 재부팅·재설치를 하지 않는다. 재부팅 후 재검사하고 검증된 제품별 복구 절차만 허용한다. |
| 기능 끄기 또는 서비스 제거 | 신규 허가를 즉시 막는다. 실행 중인 작업은 결과를 보존한 뒤 정리한다. 기존 PC 수동 설치와 Link 조회·실행, 사용자 게임 데이터는 유지한다. |

### 연동 설계의 기준

기획 단계의 필드 제안이다. 후속 설계에서 [공유 메시지](../../crates/protocol/src/lib.rs), [Agent 명령 분기](../../windows/Agent/LinkClient.cs#L219), 서버 저장·구독과 앱 타입을 함께 확정한다. 기존 v7에는 설치 명령을 추가하지 않는다. 새 규격에서도 v7 게임 실행 기능을 유지하도록 현재의 버전 일치 조건을 회귀 검증한다.

| 구분 | 전달할 정보 |
| --- | --- |
| 제품 조회 | 설치 유형별 지원 여부와 차단 사유, 현재·목표 버전, 다운로드·필요 공간, `release_id` |
| 접수 | `device_id`, `product`, `install_type`, `release_id`, `request_key` → `job_id`와 현재 상태 |
| 조회·변경 알림 | `job_id`, 상태 순번, 단계, 받은 바이트·전체 크기, 결과 사유, 확인된 버전과 시각 |
| 취소 | 같은 등록과 권한을 다시 확인한다. 최종 허가 전이면 취소하고 이미 허가됐다면 현재 상태를 돌려준다. |

상세 경로·실행 인자·Windows 사용자 식별 정보와 진단 원문은 PC 밖으로 전송하지 않는다. 운영 기록에는 작업 ID, 제품·배포 ID, 단계별 시각, 판정 사유와 설치 시도 횟수를 남긴다.

## 개발 순서와 통과 기준

**검증 범위** · 12월 21일 [격리 WPF 홈 카드](025-game-download.md#link와-wpf-연동-검증)와 [일반 권한 프로세스](#1b-설치-클라이언트-검증)를 거쳐 22일 [시험 서비스](#이-pc의-서비스-검증)를 검수했다. [모바일 담당자 인계](../api/game-download.md)는 제품 다운로드 API에 한정한다.

| 순서 | 담당과 범위 | 다음 단계로 넘어갈 증거 |
| --- | --- | --- |
| **1A · 모의 검증** | Link 담당이 정상·거절·중복·복구 표본과 가짜 설치기를 준비한다. 서비스 등록, 관리자 권한, 실제 게임 파일 없이 진행한다. | 정상 1회, 변조·다른 사용자·취소·철회·기한 만료·사용 중 시작 0회, 재전송·재시작 후 중복 0회. |
| **1B · 이 PC의 승인 범위 통과** | [시험용 서비스 등록·두 버전·재시작·제거](#이-pc의-서비스-검증) 완료. | 최초 UAC 1회, 이후 추가 승인·창 조작·중복 0회. 원복 기록 일치. 별도 Windows 사용자 차단과 UAC 취소 실기는 미확인. |
| **1C · 실제 GameDay 보류** | 게임 배포 담당이 공식 패키지·파일별 기준값·종료 코드·복구 절차를 제공하고 QA가 이 PC의 원복 절차와 변경 범위를 승인받은 후 대조한다. | [R1~R3](025-game-download.md#요구사항과-검증) 실기 통과. 승인·조작·강제 종료·예상 밖 방화벽 변경 0건, 업데이트 전후 저장 데이터 보존, 동일 사용자 런처 재조회 성공. |
| **2 · 런처 연동** | WPF와 Windows 담당이 설치 허용 설정, 서비스 등록·제거, Link 전용 다운로드와 실행 직전 점검을 연결한다. | R4·R6 통과. PC 수동 버튼과 동시 요청, 잠금·타석 상태 변경, 기능 끄기와 서비스 장애를 검증한다. |
| **3 · 휴대폰 시범 적용** | 서버·Agent·모바일 담당이 새 규격을 협상하고 허용한 사내 PC 한 대에서 실제 Owner 단말로 요청한다. | R4~R6 통과. 90초 초과, 앱·서버 재연결, 권한 회수, 구버전, Agent 교체 경합에도 설치 중복 0회. 결과 기록과 PC 상태 일치. |
| **4 · 신규 설치와 제품 확대** | 제품·배포 채널·설치 유형별로 지원 대상을 추가한다. | 신규 설치도 별도 R1~R6을 통과한 조합만 활성화한다. |

**배포 중단 기준** · 추가 승인 창, 잘못된 사용자·제품·버전, 중복 실행, 강제 종료, 데이터 손상 또는 허위 완료가 한 번이라도 발생하면 해당 배포의 새 허가를 중단한다. 진행 중인 설치 상태를 먼저 확인하고 검증된 복구 절차를 따른다. 기능 중지와 게임 버전 복구는 별도로 검수한다.

### 1A에서 먼저 검증할 상황

가짜 설치기는 실제 파일을 교체하지 않고 시작 횟수와 종료 결과만 기록한다. 각 시험은 독립된 작업 기록에서 시작한다.

| 시험 상황 | 설치기 총 시작 횟수 | 확인할 결과 |
| --- | ---: | --- |
| 정상 요청 후 같은 키로 다시 요청하고 다른 키로 한 번 더 누름 | 1회 | 진행 중인 작업 ID가 같고 완료는 한 번만 표시된다. |
| 다운로드가 90초를 넘는 동안 앱을 닫았다 다시 열기 | 1회 | 같은 진행 상태로 복귀하고 설치 전 최종 허가를 따로 확인한다. |
| 보조 파일 한 바이트 변경, 서명 만료, 배포 ID 교체 | 각각 0회 | 파일 또는 배포 검증에서 중단한다. |
| 최종 허가 전에 취소, Owner 회수, 사용자 전환, 타석 사용 시작 | 각각 0회 | 해당 사유를 기록하고 조건이 복구돼도 자동으로 시작하지 않는다. |
| 시작 기록 저장 직후 실제 실행 전에 중단 | 0회 | 재시작해도 결과 미확인으로 유지하고 자동 재실행하지 않는다. |
| 시작 후 결과 전송 중 단절 | 1회 | 같은 ID의 저장된 결과만 다시 전송한다. |
| 성공 코드와 함께 이전 버전 또는 사용자 등록 누락을 보고 | 각각 1회 | 완료로 처리하지 않는다. |

### 1A 검증 결과

**2026-12-20 · Windows · Node 24.22.1 · 92건 통과** · Link `8ccb14a` 기반 작업본에서 [모의 시험](../../scripts/game-install/verify.test.mjs)을 실행했다. 저장소 루트에서 다음 명령으로 재현한다. 별도 설치나 네트워크 연결은 필요 없다.

```powershell
node --test scripts/game-install/verify.test.mjs
```

| 검증 범위 | 관찰 결과 |
| --- | --- |
| 접수와 재접속 | 같은 키와 다른 키로 연속 요청해도 작업 ID 1개, 시작 1회, 완료 순번 증가 1회였다. 모의 시각으로 120초 뒤 다시 열어 76바이트 중 60바이트와 같은 순번을 읽었다. 수신을 마쳐도 최종 허가 전에는 시작 0회였다. |
| 배포와 허가 | 보조 파일 1바이트 변경, 배포 ID 변경, 같은 ID로 내용 교체, 서명 키 혼용, 만료 시각 도달, 잘못된 등록·작업·지문 모두 시작 0회였다. 허가 후 바뀐 EXE와 보조 파일도 각각 차단했다. |
| 권한과 사용 상태 | 취소·Owner 회수·단말 해제·세션 변경·배포 철회·타석 사용·점유 불명·게임·Live Range·잠금·수동 업데이트·Agent 교체 등에서 시작 0회였다. 조건을 복구해도 중단된 작업은 재개되지 않았다. 허가가 먼저 저장되면 취소는 현재 상태를 돌려줬다. 실행 중 회수한 단말은 결과를 읽지 못했다. |
| 중단과 복구 | [별도 모의 프로세스](../../scripts/game-install/interrupt.mjs)를 시작 기록 직후, 호출 직후, 결과 저장 직후에 각각 종료했다. 재시작과 허가 재전송 후 총 시작은 차례로 **0·1·1회**였다. 앞 두 건은 결과 미확인, 마지막은 저장 결과 재전송으로 완료했다. 확인 응답을 잃어도 완료 순번은 유지됐다. |
| 결과 판정 | 허가 전달 여부가 불명확한 채 기한이 지나면 새 키도 차단했다. 같은 등록·작업의 늦은 결과는 반영했다. 종료 코드 0이어도 두 실행 파일·콘텐츠·제품 또는 해당 사용자 런처 등록이 맞지 않으면 복구 필요였다. 실패·재부팅 필요·종료 미확인을 구분했다. |

[배포와 허가 표본](../../scripts/game-install/package.mjs)은 서로 다른 일회용 P-256 시험 키와 [기존 검사](../../scripts/verify-game-download.ps1)의 두 텍스트 파일 기준값을 사용한다. [모의 서버](../../scripts/game-install/jobs.mjs)는 취소와 허가를 SQLite에서 직렬화한다. [모의 서비스](../../scripts/game-install/service.mjs)는 PC에만 사용자·세션을 보관한다. 작업별 시작 기록과 중복을 허용하는 호출 횟수 표를 분리했다. 각 시험은 독립된 임시 서버·PC DB를 만들고 종료 시 삭제한다.

**검증 한계** · 허가 15초, 배포 목록 10분, 버전 `1.0.0 → 1.1.0`, 종료 코드와 사용자·타석·파일 서명자 정보는 시험값이다. 시간 경과와 앱·Agent 연결은 모의 입력이다. 실제 Windows 권한, Authenticode, 서비스 통신·파일 보호, 현장 동시 실행, 모바일 화면이나 v7 호환은 이 시험으로 판정하지 않는다. 임시 코드 복사본에서 해시·만료·Owner 검사 누락, 기록 전 실행, 재실행, 파일 재검사 누락, 허위 완료 2종, 완료 중복의 오류 9건을 각각 검출했다.

### 1B 격리 Windows 준비

**2026-12-22 13:58 KST 재점검** · 접근 가능한 C 드라이브에서 사용 가능한 Windows 설치 이미지·VM을 찾지 못했다. Hyper-V 관리 도구와 VMMS도 없었다. 13:40 검수본과 [14:01 검수본](#1b-시험-iso) 모두 `KitValid=True`, `CanCreate=False`다. 등록 시험 서비스는 수동·중지 상태였다. [사전 복원](#1b-게스트-검수표)은 별도 호스트가 필요하다.

**2026-12-22 13:29 KST 재점검** · 접근 가능한 C 드라이브에서 Windows 설치 ISO·설치 원본과 사용 가능한 Windows 가상 디스크·VM 설정을 찾지 못했다. Android 이미지와 025 시험용 ISO는 제외했다. 하이퍼바이저는 감지됐지만 Hyper-V 관리 도구·VMMS·VMware·VirtualBox 관리 도구가 없고 두 가상화 기능도 꺼져 있었다. 기존 등록 시험 서비스는 수동·중지 상태였다. 이전 ZIP과 [13:40 검수본](#1b-시험-iso) 모두 읽기 전용 점검에서 `KitValid=True`, `CanCreate=False`였다. VM 생성, 표식 기록, 복원, 서비스 등록과 호스트 설정 변경은 하지 않았다.

**2026-12-22 13시 재점검 · 사전 복원 대기** · Windows 11 Pro 26300 x64에서 Hyper-V 모듈과 VMMS, VMware·VirtualBox 도구를 찾지 못했다. 하이퍼바이저는 감지됐고 `VirtualMachinePlatform`과 `HypervisorPlatform`은 모두 꺼져 있었다. 접근 가능한 C 드라이브에 별도 Windows ISO·설치 원본과 Windows VM 정의·디스크가 없었다. Android용 QEMU·가상 디스크와 Windows 구성 요소 저장소의 실행 파일은 검수 환경에서 제외했다. [새 ZIP](#1b-시험-iso)의 읽기 전용 검사도 `KitValid=True`, `CanCreate=False`였다. 호스트 설정과 기존 등록 시험 서비스(수동·중지)를 유지했다.

**재개 조건** · 복원과 서비스 시험이 허용된 폐기용 Windows x64 VM 또는 별도 Hyper-V 호스트와 오프라인 설치 가능한 Windows x64 ISO가 필요하다. [게스트 검수표](#1b-게스트-검수표)의 1~2번에서 스냅샷 ID, 표식 소멸, A·B의 결과와 B 확인값을 먼저 기록한다.

**2026-12-22 · [게스트 준비용 ZIP과 검수표](../../scripts/game-install/lab-guide.md) 준비 완료, 실제 VM 미확보** · Windows 11 Pro 26300 x64에서 다시 확인했다. 하이퍼바이저는 감지됐으나 Hyper-V 모듈과 VMMS, VMware·VirtualBox 관리 도구가 없었고 두 가상화 기능은 꺼져 있었다. 접근 가능한 작업·사용자·프로그램 폴더에서 별도 Windows 설치 ISO와 게스트 디스크·정의 파일을 찾지 못했다. 호스트 기능과 서비스를 변경하지 않았다.

1. [검수본 지문과 만료](#1b-시험-iso)를 대조한다. ZIP을 호스트에서 풀고 `.\prepare-lab-vm.ps1`로 ISO와 Hyper-V를 읽기 전용으로 점검한다. 이 PC의 결과는 `KitValid=True`, `CanCreate=False`다. 검사값은 실제 복원 성공을 보장하지 않는다.
2. 이미 격리된 폐기용 VM이 있으면 [검수표 1번](#1b-게스트-검수표)부터 진행한다. 새 VM이 필요한 경우 별도 Hyper-V 호스트에서 오프라인 설치 가능한 Windows x64 ISO를 준비한다. [호스트 도구](../../scripts/game-install/prepare-lab-vm.ps1)에 `-WindowsIso <경로> -Create -WhatIf`를 주어 점검한 뒤, VM 생성이 허용된 호스트에서만 `-WhatIf`를 빼고 실행한다. [2세대 VM](https://learn.microsoft.com/en-us/powershell/module/hyper-v/new-vm)에 [가상 TPM](https://learn.microsoft.com/en-us/powershell/module/hyper-v/enable-vmtpm)을 설정하고 네트워크 어댑터를 제거한 채 전원을 끈 상태로 둔다. Windows·계정 준비와 스냅샷 복원은 별도다.
3. 기본 점검, 시험 ISO를 Windows 설치용으로 잘못 지정한 경우, 해시 불일치·만료, 기존 VM·경로 충돌, `-WhatIf`와 생성 분기를 확인했다. Hyper-V 명령은 모의 호출로만 검사했다. 실제 환경에서는 VM ID, 네트워크·공유 분리와 복원 결과를 직접 확인한다.

**2026-12-20 · 1B 실기 보류, 재개 시 [게스트 사전 복원](#1b-게스트-검수표)** · Windows Pro 빌드 26300에서 읽기 전용으로 확인했다. 메모리는 약 32GiB, C 드라이브 여유 공간은 약 187GiB였다. 하이퍼바이저는 감지됐지만 [Windows 기능 상태](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-optionalfeature)에서 `VirtualMachinePlatform`과 `HypervisorPlatform`은 모두 2(꺼짐)였다. Hyper-V 관리 모듈·vmms·Windows Sandbox와 VMware·VirtualBox·QEMU 실행 도구를 찾지 못했다. 접근 가능한 사용자·공용·작업·프로그램 폴더에서 Windows 설치 ISO나 게스트 디스크·VM 정의를 찾지 못했다. 현재 설정으로 사전 스냅샷을 복원해 시험할 환경이 없다. 펌웨어 지원 여부는 이 결과만으로 판정하지 않는다. 023의 가상 PC는 Link 접속 모의 도구다.

#### 1B 일반 권한 검증

Link `8ccb14a` 기반 작업본에서 Windows PowerShell 5.1, .NET SDK 9.0.314의 C# 컴파일러, .NET Framework 4.8 참조 어셈블리와 Windows SDK 10.0.26100.0 x64를 사용했다. 저장소 루트의 **일반 권한** 셸에서 아래 명령을 실행한다. `-Iso`를 생략하면 빌드와 프로세스 시험만 수행한다.

```powershell
.\scripts\game-install\verify-windows.ps1 -Iso
```

[빌드·서명](../../scripts/game-install/verify-windows.ps1)은 매번 새 폴더와 메모리의 일회용 RSA 키를 사용한다. [시험 서비스](../../windows/InstallTrial/Program.cs)와 [버전별 시험 실행 파일](../../windows/InstallTrial/Probe.cs)에 [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool)로 Authenticode 서명을 넣었다. 시험 인증서는 신뢰 저장소에 추가하지 않았다. Windows의 [WinVerifyTrust](https://learn.microsoft.com/en-us/windows/win32/api/wintrust/nf-wintrust-winverifytrust) 결과는 미신뢰 루트 `0x800B0109`이고 PowerShell은 `UnknownError`를 표시했다. **운영용 서명 검증은 미통과**다. 시험에서는 [내장 공개키로 서비스 전체 파일의 분리 서명과 두 배포 목록 서명을 검증](../../windows/InstallTrial/Package.cs)하고 서명자·기한·버전·EXE와 데이터의 길이 및 SHA-256을 확인한다. 시험 인증서를 PC나 VM에 신뢰 대상으로 등록하지 않는다.

**2026-12-20 21:45 KST · [프로세스 시험](../../windows/InstallTrial/Verify.cs) 74건 통과** · [ISO 생성](../../scripts/game-install/new-trial-iso.ps1) 후 드라이브에 연결하지 않고 추출한 6개 파일의 SHA-256을 원본과 대조했다. 추출한 `Trial.exe verify`에서도 74건이 통과했다. 시작 전과 종료 후 시험 서비스가 없었다. 아래 결과는 서비스 등록과 관리자 승인 없이 얻었다.

| 범위 | 직접 확인한 결과 |
| --- | --- |
| [복원 확인](../../windows/InstallTrial/Baseline.cs) | 임시 폴더의 표식 기록·재읽기, 복원 전 거절, 덮어쓰기 차단, 표식이 사라진 뒤 기준 재조회, 잘못된 코드 3건과 B 식별자 변경 거절을 확인했다. 실제 스냅샷 복원은 VM에서만 판정한다. |
| 복구 근거와 제거 보호 | 재시작 후 데이터·보호된 EXE·완료 기록이 다르면 `recovery_pending`으로 두고 다시 실행하지 않았다. 모르는 파일이 있으면 제거를 거부해 파일과 호출 기록을 보존했다. |
| [로컬 파이프](../../windows/InstallTrial/Channel.cs) | Windows가 허용 목록에서 제외한 현재 토큰의 연결을 거부했다. 클라이언트 전용 권한 시험에서 속성 읽기가 빠지면 정상 연결도 실패해 해당 권한을 추가했다. [파이프 인스턴스 생성 권한](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)은 주지 않는다. PID 불일치와 주입한 SID·세션 불일치를 거부했다. |
| [설치 전 검사](../../windows/InstallTrial/Engine.cs) | 서비스·EXE·데이터·복사본 변조, 잘린 요청, 다른 등록·작업·배포·키, 만료·과도한 유효기간, 기능 해제 시 시작 0회. 검증 후 EXE 쓰기는 공유 위반 32로 거부됐다. |
| 일반 권한 요청 2건 | 첫 요청을 동시에 4번 보내도 `1.1.0`은 한 번만 실행됐다. 별도 프로세스를 재시작한 뒤 같은 결과를 읽고 `1.2.0`도 한 번 실행했다. 각각 종료 0, 버전과 사용자 모의 파일 재조회 일치. 호출 수는 시험 실행 파일 자체가 남긴 `calls.log`로 셌다. |
| 중단과 제거 | 시작 기록 직후·실행 종료 직후·결과 저장 직후 호스트 프로세스를 종료했다. 재기동 후 같은 키와 새 키로 재요청해도 총 시작은 0·1·1회였다. 앞 두 건은 복구 대기, 마지막은 결과만 재전송했다. 기능이 켜졌거나 등록이 다르면 정리를 거절했다. 같은 제거 코드로 임시 설치 폴더만 사라지고 사용자 시험 기록은 남았다. |

**한계** · 같은 비관리자 토큰으로 실행한 프로세스 간 시험이다. 시험 클라이언트가 별도 P-256 키로 15초 허가를 발급한다. 실제 서버의 Owner 확인, 타석·잠금 판정, 휴대폰·런처·게임은 연결하지 않았다. 호스트에 시험 서비스·설치 폴더·HKCU 등록은 없었다. 사용자·컴퓨터의 개인·루트 저장소에도 시험 인증서가 없었다. 로컬 드라이브에서 게스트 전용 B 검사 진입도 차단됐다.

#### 1B 설치 클라이언트 검증

**2026-12-22 14:01 KST · 원본과 ISO 추출본 각 167건 통과** · [예약 검사 7건](../../windows/InstallTrial/VerifyLauncher.cs)을 추가했다. [작업 조정 코드](../../windows/GameUpdateTrial/GameUpdateCoordinator.cs)가 설치 예약을 얻은 뒤에만 Owner 확인을 요청한다. 응답을 기다릴 때 조회와 취소가 가능하고, 중복 검증과 경쟁 작업은 추가 확인을 요청하지 않았다. 취소 직후 새 작업이 예약을 획득했다. 늦은 응답으로 이전 허가가 서명되거나 새 예약이 해제되지 않았다. 시작 거절 뒤에는 다음 작업이 예약을 얻었다. 실제 런처의 예약 진입점은 [격리 WPF 시험](025-wpf-game-update.md#수동-작업과-원격-설치-예약)에서 확인했다.

**2026-12-22 13:40 KST · 원본과 ISO 추출본 각 160건 통과** · [설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)와 [작업 상태](../../windows/GameUpdateTrial/GameUpdateJob.cs)가 바뀌어 새로 서명했다. [회귀 검사 8건](../../windows/InstallTrial/VerifyLauncher.cs)을 추가했다. 수신 파일이 없으면 동봉한 원본을 대신 읽지 않는다. 작업·배포가 다르거나 이미 허가된 단계·전체 길이인 복구 기록 4종을 거부했다. 유효한 2,048 B 기록 복원, 중단 상태와 순번 증가, 재개 후 이전 허가를 승계하지 않는 동작을 확인했다. 기존 중단 시험의 실행 수는 0·1·1회였다. 격리 WPF의 [실제 HTTP 수신](025-wpf-game-update.md#격리-wpf의-http-다운로드)은 별도 시험이며 게스트 ISO는 오프라인으로 사용한다.

**2026-12-22 13:01 KST · 원본과 ISO 추출본 각 152건 통과** · Link `6767b35` 기반 작업본. 기존 144건에 [복원 확인](../../windows/InstallTrial/Verify.cs) 8건을 추가했다. 임시 폴더에서 B 표식 잔존 거절, 같은 회차의 12자 확인값과 파일 변경 없음, 누락·비교 코드 오입력·다른 회차·한 글자 변경 거절, 등록 직전 A 식별자 변경 거절을 확인했다. 중단 시점 3종의 실행 수는 0·1·1회였다. 시험 전후 `UneekorLinkLab025`는 없었고 시험 인증서를 신뢰 저장소에 추가하지 않았다. 두 실제 계정과 UAC·서비스 관리자는 VM에서 검수한다.

**2026-12-22 · 일반 권한 144건 통과** · [시험 발급자](../../windows/InstallTrial/InstallServiceClient.cs)가 서버 거절 또는 기한이 지난 응답을 받으면 허가를 서명하지 않는다. 각 상황에서 중단 사유와 서명 미발급을 확인하는 4건을 추가했다. [격리 WPF의 권한 재검사](025-game-download.md#설치-허가-전후의-휴대폰-교체)와 달리 게스트 ISO는 오프라인 모의 Owner를 사용한다.

**2026-12-21 · Link `e5f6da7` 기반 작업본 · Windows x64 일반 권한** · [빌드 스크립트](../../scripts/game-install/verify-windows.ps1)에 격리 WPF와 같은 [작업 상태](../../windows/GameUpdateTrial/GameUpdateJob.cs)와 [조정 코드](../../windows/GameUpdateTrial/GameUpdateCoordinator.cs)를 포함했다. [실행 방법](#1b-일반-권한-검증)으로 원본과 [ISO](#1b-시험-iso) 추출본에서 각각 **140건**을 통과했다. 기존 74건과 [새 검사 66건](../../windows/InstallTrial/VerifyLauncher.cs)을 합한 수다. ISO는 마운트하지 않고 6개 파일의 SHA-256을 대조했다.

[설치 클라이언트](../../windows/InstallTrial/InstallServiceClient.cs)는 `Link025` 시험용 업데이트만 처리한다. 빌드에서 서명한 두 목록의 지문을 배포 ID로 쓰고, 고정된 EXE·데이터 두 파일의 크기와 해시를 확인한다. [시험 발급자](../../windows/InstallTrial/Package.cs)가 등록·SID·세션·작업 ID·배포 지문에 묶인 15초 시작 허가와 별도의 결과 조회 서명을 발급한다. 원격 경로·주소·실행 인자를 받지 않는다.

| 검사 | 확인한 동작 |
| --- | --- |
| 두 요청과 경합 | 임시 프로필 `1.0.0 → 1.1.0 → 1.2.0`. [전용 파이프](../../windows/InstallTrial/Channel.cs) 응답을 기다리는 동안 상태 조회가 가능했다. 같은 작업을 동시에 요청해도 `calls.log`에 버전별로 한 번만 기록됐다. 경쟁 작업은 거절했다. |
| 허가와 중단 | 모의 Owner 권한 회수, 취소, 세션 종료, 작업·버전 변경, 파일 변조, 조회 기록 저장 실패 시 시작 0회였다. 다른 사용자·세션, 다른 등록과 잘린 요청을 거부했다. |
| 조회 전용 복구 | 시작 전 82바이트 조회 요청만 임시 파일에 저장했다. 새 클라이언트 프로세스가 기존 작업 ID·배포 지문·마지막 순번을 전달받아 새 서비스 프로세스에 조회했다. 설치 권한·파일 재전송이 없었고, 다른 작업의 유효한 기록도 거절했다. 기능을 꺼도 기존 결과 조회는 가능했다. |
| 완료 판단 | [엔진](../../windows/InstallTrial/Engine.cs)이 시작·완료 기록, 종료 0, 실제 호출 수, 서명된 시험 EXE와 데이터, 적용 표식을 다시 대조했다. 클라이언트가 응답의 8개 필드와 사용자 프로필을 확인했다. 시험 EXE 버전과 표식이 두 게임 실행 파일의 대역이다. 시작 응답만으로는 완료되지 않았다. |
| 강제 중단 후 재조회 | 시작 기록 직후·실행 종료 직후·결과 저장 직후에 시험 호스트를 중단했다. 재조회까지 총 시작은 각각 0·1·1회였다. 앞 두 건은 결과 미확인, 마지막은 사용자 등록이 이전 버전이라 복구 필요로 남았다. 조회는 사용자 등록을 변경하지 않았다. |

**검증 범위** · 일반 권한 프로세스에 시험 엔진을 띄우고 임시 폴더에만 적용했다. 실제 배포처 다운로드, 설치된 게임·런처 변경, 서버 배포, Windows 서비스 등록은 하지 않았다. 시험 전후 `UneekorLinkLab025`가 없었고 종료 후 전용 설치 폴더와 HKCU 키도 없었다. 별도 등록 시험 서비스는 수동·중지 상태였다. 기존 [WPF 화면 시험](025-game-download.md#link와-wpf-연동-검증)과 별개로, 이번에는 실제 창과 서버의 Owner 인증을 연결하지 않았다. [게스트 절차](#1b-게스트-검수표)에도 같은 클라이언트를 적용했으나 가상 계정·UAC·두 Windows 사용자·제거·복원은 미검증이다.

#### 1B 시험 ISO

**12월 22일 14:01 검수본** · `target/qa-025-lab/ba96dc93fe5146d498579674e8a54fa7/Link025Lab.zip`과 같은 폴더의 `Link025Lab.iso`. 시험 인증서와 두 배포 목록의 만료는 **2026-12-29 14:01:51 KST**(Unix 초 `1798520511`)다. 이후 추가한 실행 직전 검사는 포함하지 않는다. 만료되거나 소스가 바뀌면 [일반 권한 빌드](#1b-일반-권한-검증)로 재생성하고 경로·지문·만료를 갱신한 뒤 사전 복원부터 진행한다.

**2026-12-22 · 설치 예약과 허가 순서 변경** · Link `6767b35` 기반 작업본. 일반 권한에서 [167건](#1b-설치-클라이언트-검증)을 원본과 추출본으로 각각 통과했다. ISO를 마운트하지 않고 추출한 파일 6개와 ZIP을 `portable/`에 풀어 얻은 ISO·JSON·호스트 도구·검수표 4개의 지문이 원본과 일치했다. Windows 설치 이미지와 스냅샷은 별도다.

아래 여덟 검수본에서 `probe1.dat`와 `probe2.dat`는 각각 같은 SHA-256이다. 두 파일의 지문은 첫 표에만 적었다.

| 파일 | SHA-256 |
| --- | --- |
| ZIP | `8D3129EC3C0690E61D29F844910E691BA4DF6939E53AC26F91C47DCF3881687D` |
| ISO | `AA7DFCA61D99E52F4B7AE967C95E994AC4FCF5CBD20FBC3C2228654BD64D2FC8` |
| Trial.exe | `13A506A8549BB5D583E961248951DDABF6F76D89DEFE1C288CF7ABA8953B6AF5` |
| Trial.sig | `589FAF3BF9B8EF120F4131D6EB2135503A3497635B1645637621D7521A5088FD` |
| probe1.exe | `974D12361FC05157A606D51CAE659D327A85D6D218A33DF87ECC4D0740CA981D` |
| probe1.dat | `034628B1960C8E50073E8C5CF1D397561403947F0CB11D04928420A697621177` |
| probe2.exe | `714CDDCE209EFB4CB09EABEA825D01E8407ECEFA33A064F432D3BA58709DBDDE` |
| probe2.dat | `C19B231E8F6E904C95150F6D5C92141F323D2B22FFF4A6C7B9F35DFFE6B6605B` |

<details>
<summary>이전 2026-12-22 13:40 빌드 · 파일 인계와 재시작 160건</summary>

`target/qa-025-lab/e70c9b34d04d4eedb5a6a993e24587bc/Link025Lab.zip`과 같은 폴더의 ISO. 만료는 **2026-12-29 13:40:35 KST**(Unix 초 `1798519235`)다.

**2026-12-22 · 수신 파일 인계와 재시작 검사 추가** · Link `6767b35` 기반 작업본. 원본과 마운트 없이 추출한 검수본에서 각각 160건을 통과했다. ISO 파일 6개의 SHA-256과 ZIP을 `portable/`에 풀어 얻은 ISO·JSON·호스트 스크립트·검수표 4개의 지문을 각각 원본과 대조했다. [검수 안내](../../scripts/game-install/lab-guide.md)에 따라 격리 게스트에는 시험 ISO만 연결한다.

| 파일 | SHA-256 |
| --- | --- |
| ZIP | `BB669A7E4233AF451F1EB0E4E111AD2D5CB973222A99A4D9E0BFAC598F85D5E8` |
| ISO | `6FE92298A8AC444D5258160EF046E32868CAFE4D5D2F3C097164AF0362E08824` |
| Trial.exe | `F7B9BD5400D731C898AE151C093347305B7B65305F5437933325E21003C5F28A` |
| Trial.sig | `8A8BF5B78CAC97E826427823B6BFF87D65140BF0EA2CFE8A8C37116DFE3A36E8` |
| probe1.exe | `41782DD091BA020E25EB0F2167DA7D9255D7B493CA79D6D7A3EFE9277F18E3A2` |
| probe2.exe | `5DF71F09B028541AC7B50318F873D6FAC9B97B31F688EC032D04BE94DBAB2E5A` |

</details>

<details>
<summary>이전 2026-12-22 13:01 빌드 · B 확인값 추가 152건</summary>

`target/qa-025-lab/50a7d0095b3d450b9276021ad2ce536b/Link025Lab.zip`과 같은 폴더의 ISO. 만료는 **2026-12-29 13:01:39 KST**(Unix 초 `1798516899`)다.

**2026-12-22 · B 확인값 추가로 재생성** · 이전 검수본의 SHA-256과 만료를 먼저 대조했다. [빌드 스크립트](../../scripts/game-install/verify-windows.ps1)의 `-Iso`가 이제 매번 원본 시험, [마운트 없는 추출과 파일 6개 대조](../../scripts/game-install/new-trial-iso.ps1), 추출본 시험을 모두 통과한 뒤 [ZIP](../../scripts/game-install/export-lab-kit.ps1)을 만든다. 이번에 각각 152건이 통과했다. `portable/`에 ZIP을 풀어 ISO·JSON·호스트 도구·검수표 4개의 지문을 원본과 대조하고 만료를 확인했다. 게스트에는 ISO만 연결한다. Windows 설치 미디어와 스냅샷은 별도다.

| 파일 | SHA-256 |
| --- | --- |
| ZIP | `D653C78FAAF49699DB5692FC2F51148972060483D42D9EDD1758AAFE93E50264` |
| ISO | `78232B2971CD6D76B544929329F11F69AF50D446F3B4629B8987FB2EC209FF3C` |
| Trial.exe | `A60D08106A26415057EC7E7A7971C2A445ECB60C449FE98C16B4C6BBEFF613E3` |
| Trial.sig | `B3009D0F231FF47458EEEEBBD0390FCB74ED3CAE6EC103E4BAC2231D50AC88B1` |
| probe1.exe | `B9A7CA168C7C13BD8DB39896CF071E0AD5D1DBB2C7CABC939E611AD166E30823` |
| probe2.exe | `27EEEFDB6DBA108F3AD812D2F5626F2B56D095AD277FE3E2A0F3D2EEE015DA13` |

</details>

<details>
<summary>이전 2026-12-22 11:51 빌드 · B 확인값 도입 전 144건</summary>

**이전 검수본** · `target/qa-025-lab/e9ab7e50046c46a8889b6a2577513891/Link025Lab.zip`과 같은 폴더의 `Link025Lab.iso`. 시험 인증서와 두 배포 목록의 만료는 **2026-12-29 11:51:31 KST**(Unix 초 `1798512691`)다.

**2026-12-22** · [ISO 생성](../../scripts/game-install/new-trial-iso.ps1) 후 원본과 추출본 각 144건 통과. 파일 6개의 SHA-256이 일치했다. [호스트용 ZIP](../../scripts/game-install/export-lab-kit.ps1)에는 ISO·JSON·PowerShell·검수표 4개 파일만 들어 있다. 압축을 풀어 ISO 지문과 만료를 다시 확인했다. 게스트에는 ISO만 연결한다. Windows 설치 이미지와 스냅샷은 포함하지 않았다.

| 파일 | SHA-256 |
| --- | --- |
| ZIP | `06F36E12A6052CD3AB047BDCBDA13EBDF5FAE3942FE96B8D3ED8336E8C66421A` |
| ISO | `F35AF4853A37A0F04B24BA3027F92E528764E501AE425A64D37E495513F606A4` |
| Trial.exe | `03B1996C48B93D9212CCF0298869662A8F77BDE4E230397EF5D6B72E7027FB4B` |
| Trial.sig | `ED883EEB561F8F6CF43175691CC94FB189FD100B93CA29F238FD3400F5A70058` |
| probe1.exe | `864B9ADEBDC2CE1397B6991F06FA17DB18C67B10C1EDD69CE2CA9BA8BC2E2B85` |
| probe2.exe | `EA4B8AECF4AFE3FE9DB9F5E9428D6E9673CA0ADBE0492BC114117A0048712DC1` |

</details>

<details>
<summary>이전 2026-12-21 16:22 빌드 · 일반 권한 140건</summary>

**이전 검수본** · `target/qa-025-lab/db2f2c82e6e74f95b742d60909e9cea9/Link025Lab.iso`. 시험 인증서와 두 배포 목록의 만료 시각은 **2026-12-28 16:22:41 KST**(Unix 초 `1798442561`)다. 이 시각 전에 시험을 끝낸다. 만료되거나 작업 PC·소스가 바뀌면 [일반 권한 빌드](#1b-일반-권한-검증)로 재생성하고 새 경로·지문·만료를 남긴 뒤 사전 복원부터 다시 한다. Git에서 제외되는 시험 도구 전용 ISO다. Windows 설치 이미지와 게스트 스냅샷은 별도로 준비한다.

2026-12-21 · [격리 WPF와 공유하는 클라이언트](025-wpf-game-update.md#설치-서비스와-격리-화면) 변경 후 원본과 추출본에서 각 140건을 통과했다. 마운트 없이 파일 6개를 대조했다. WPF는 실행할 때 별도로 서명한 시험 파일을 사용한다. ISO와 WPF 검수본의 서명과 지문은 다르다.

| 파일 | SHA-256 |
| --- | --- |
| ISO | `73AD91818C2C7502EBF4F0E82CB5E8C67DD45B3B6E4045D65816415D7F238F9A` |
| Trial.exe | `419697825C448A56A152E6A5F2F011C109F8624D47C00AC37F6BFC0D203EC2CE` |
| Trial.sig | `D6B92159643AF359B35F08577BF65A001B5F3E98A59A871E10ADC062E6D2B0F3` |
| probe1.exe | `A2E072083A86DE1DD3F37B45130A016715F8AC0A40468B4C915788FBB97D560F` |
| probe2.exe | `E670BD2A8F28D60F887303937150113E29F90D234722E11B8AE765A4B91C929E` |

</details>

<details>
<summary>이전 2026-12-21 14:09 빌드 · 설치 클라이언트 연동 검수본</summary>

`target/qa-025-lab/31abe975d0ce42cdb13d6395cfb80093/Link025Lab.iso` · 당시 만료 2026-12-28 14:09:14 KST(Unix 초 `1798434554`)

| 파일 | SHA-256 |
| --- | --- |
| ISO | `86D5095AF647639144A78BA8ACCF87E62D770A2BA28A9E9A80F445A5927158F7` |
| Trial.exe | `9732F0CE677FC13F0AC52311FECB4C2332B656C6C0A1752FAC357297F2B9EA91` |
| Trial.sig | `12C229ABED8DDDE23F1684228ABBC186BF8FD6684AA12DADC54A0300F055BD92` |
| probe1.exe | `67BDCA2C5F34C157B395EDC4E1C9F092364F45B3002046FDAC1E2265D4A4570D` |
| probe2.exe | `E651A80F59ED42C2B1F153CAA5DAEC8CCA094628CEE6E08C1A3FFB8D955C12D4` |

</details>

<details>
<summary>이전 2026-12-20 21:45 빌드 · 조회 전용 복구와 작업 조정 코드 미포함</summary>

`target/qa-025-lab/2261ec7d9e974c23a8552845e1a4a038/Link025Lab.iso` · 당시 만료 2026-12-27 21:45:49 KST(Unix 초 `1798375549`)

| 파일 | SHA-256 |
| --- | --- |
| ISO | `EC7E396CF8BCE28D4A94B13D008159FA962AB98C09146536ED7CA782683EA8BB` |
| Trial.exe | `5E4B61EA0AD226572D2A24CAFDA7A8E7CCAD021AE8BA8C942D1B63F9BDF5D5C3` |
| Trial.sig | `3A48BDC02AD7467427F2ACAA66A0056DAD8E73D08F38858D6C18D8D731673376` |
| probe1.exe | `65C766996F111D95080329E15823B6FD63D316CFDAB4178CADEFD52754B37B83` |
| probe2.exe | `54B19C1D08E6580365E3B0DBAE4150C923555D197D19A7BBD5ABE7A6BD7E5DB6` |

</details>

재생성 후 아래 명령으로 새 폴더를 확인한다. `$kit`에 빌드 출력의 `Kit` 뒤 경로를 넣는다. `iso-check`는 ISO 추출본이다. 두 목록의 일곱 번째 필드와 인증서 만료가 같은지 대조한다.

```powershell
$dir = Split-Path -Parent $kit
Get-FileHash -Algorithm SHA256 -Path "$dir\Link025Lab.iso","$dir\iso-check\*"
foreach ($release in 'release1','release2') {
    $expiry = (Get-Content -LiteralPath "$dir\$release" -Raw).Split('|')[6]
    [DateTimeOffset]::FromUnixTimeSeconds([long]$expiry).ToOffset([TimeSpan]::FromHours(9))
}
([Security.Cryptography.X509Certificates.X509Certificate2]::new("$dir\publisher.cer")).NotAfter.ToUniversalTime().AddHours(9).ToString('yyyy-MM-dd HH:mm:ss')
& "$dir\iso-check\Trial.exe" verify
```

<details>
<summary>이전 19:32 빌드 기록 · 복원 코드 확인 기능이 없어 이후 검수에서 제외</summary>

이전 일반 권한 시험은 59건, ISO 추출본은 5회 모두 59건 통과했다. 당시 1A 92건과 R1 39건·R2 16건·R3 25건도 통과했다.

`target/qa-025-lab/3ef07fb19d3a4662a74219158bb6e85b/Link025Lab.iso` · 당시 만료 2026-12-27 19:32:46 KST

| 파일 | SHA-256 |
| --- | --- |
| ISO | `6B79893BB070C921B2BE8BAE0BFD3B20CF23096238B5A969D87E5F8FAA5F48DD` |
| Trial.exe | `986C7A58724F88CDFFA694E2ED2A80E6D441CBAD4B39BD64E669C8CF86F11B9D` |
| Trial.sig | `16902DEE19515128DA3A12C02537B909E9981160AF52AF6F78CCAC4159D36EA6` |
| probe1.exe | `D4F544F376E299AC3FDC824EE396A492111988E9AF7B2475F145074E054F30D1` |
| probe2.exe | `01E30FC9A872F76A815594A60E65B207AFA977383F3664310E5C39109DE62A98` |

</details>

#### 1B 게스트 검수표

**아래 절차는 전부 미실시다.** 시험 서비스 등록·제거와 원복이 허용된 폐기 가능한 x64 Windows VM에서만 진행한다. [게스트 실행부](../../windows/InstallTrial/Guest.cs)는 컴퓨터 이름 `LINK025-VM`, Hyper-V·VirtualBox·VMware 시험 모델, CD-ROM 실행, UAC 활성화를 확인한다. 관리자와 별개인 로컬 표준 사용자 `LinkLabA`와 `LinkLabB`, .NET Framework 4.8, 기본 콘솔 세션을 사용한다. 이 이름과 계정은 시험 도구 전용이다.

| 순서 | 작업과 증거 | 통과 조건 |
| --- | --- | --- |
| 1. 사전 스냅샷과 표식 | 네트워크 어댑터·매핑 드라이브·호스트 공유를 분리한다. 서비스·시험 폴더와 두 계정의 `HKCU\Software\Link025Lab`이 없는 상태로 **표식 생성 전에** 스냅샷을 만든다. 최신 ISO의 해시를 대조하고 게스트에만 읽기 전용으로 연결한다. A의 일반 콘솔에서 `D:\Trial.exe guest-mark`를 한 번 실행한다. | 출력된 25자 비교 코드(8자리-16자리), 기준 SHA-256·서비스 키 수·방화벽 규칙 수, 시각과 스냅샷 ID를 **VM 밖에** 기록한다. D는 실제 광학 드라이브 문자로 바꾼다. |
| 2. 사전 복원 | 관리자가 같은 ID의 스냅샷을 복원하고 동일 ISO를 다시 연결한다. A와 B가 각각 활성 콘솔에서 `D:\Trial.exe guest-check <code>`를 실행한다. `<code>`에 A의 25자 비교 코드를 꺾쇠 없이 넣는다. | A·B 모두 `Baseline matched`와 `Current user key absent`. A의 `%LOCALAPPDATA%\Link025Lab.restore`가 없어야 한다. 복원 ID·시각과 B의 `B confirmation` 12자를 VM 밖에 기록한다. |
| 3. 취소 | A가 `D:\Trial.exe guest-pair --snapshot-restored <code> <B>`를 실행하고 첫 UAC 요청을 취소한다. `<B>`에 2번의 12자를 꺾쇠 없이 넣는다. | 잘못된 확인값은 UAC 전에 중단한다. 취소 후 기준이 다시 일치하고 서비스·폴더·A 등록이 없다. 취소와 승인 건수를 구분한다. |
| 4. 최초 승인과 두 요청 | A가 3번 명령을 두 값 모두 그대로 넣어 다시 실행하고 한 번 승인한다. [관리 창](../../windows/InstallTrial/GuestManager.cs)은 그대로 두고 `Pair finished`까지 기다린다. 서비스는 `UneekorLinkLab025`, 가상 계정 `NT SERVICE\UneekorLinkLab025`, 수동 시작이다. | 각 변조 요청 시작 0회. 정상 두 건은 작업별 시작 1회, 종료 0, 추가 UAC·창 조작 0회. A의 등록 버전이 1.1.0 → 1.2.0으로 바뀐다. 두 작업 ID를 기록한다. |
| 5. B 차단 | A를 로그아웃하지 않고 B로 전환해 `D:\Trial.exe guest-b`를 실행한다. A로 돌아와 `state\1`과 `state\2`의 호출·시작·완료 기록을 대조한다. | B의 파이프 접속, 등록 파일 쓰기, 결과 파일 읽기 거절. B 등록과 새 호출 0건. |
| 6. 재시작과 차단 | 기존 관리자 창에서 `restart`를 입력한다. A가 두 작업의 조회 전용 요청으로 결과를 읽는다. `Both results recovered` 후 `disable`을 입력한다. 각 대기는 10분 이내에 마친다. | PID 변경, 두 작업 ID와 결과 유지, 파일 재전송·추가 시작 0회. 새 요청은 `disabled`. |
| 7. 제거 | A의 `Disabled request blocked` 확인 후 관리자 창에서 `remove`를 입력한다. | 서비스와 `%ProgramFiles%\Link025Lab`이 사라지고 기준이 일치한다. A의 1.2.0 등록은 유지된다. 이때 A의 일반 `guest-check`는 통과 조건이 아니다. |
| 8. 최종 복원 | 시험 결과를 보존하고 사전 스냅샷을 다시 복원한다. 같은 ISO로 A와 B가 각각 `D:\Trial.exe guest-check <code>`를 실행한 뒤 ISO를 분리한다. | 두 계정 모두 2번과 일치하고 A 등록도 사라져야 한다. 실제 복원 ID와 시각, 최초·최종 지문과 두 사용자 결과를 기록한다. |

[기준값](../../windows/InstallTrial/Baseline.cs)은 실행 중인 `Trial.exe`, A·B의 로컬 SID, Program Files의 소유자·접근 권한, 서비스 레지스트리의 권한과 영구 서비스 설정, 로컬·정책 방화벽 규칙과 권한을 묶는다. 로그온 때 생기는 사용자별 서비스 인스턴스는 제외한다. [게스트 검사](../../windows/InstallTrial/Guest.cs)는 현재 사용자 키와 표식을 따로 확인한다. B 확인값은 비교 코드와 기준 지문으로 만들어 다른 회차의 기록이 섞이는 것을 막는다. A의 UAC 요청 전과 관리자 프로세스의 등록 전에 대조한다. 이 값으로 B의 신원이나 실제 복원을 증명할 수는 없다. 호스트 운영자가 복원한 스냅샷 ID와 A의 표식 소멸을 별도로 확인한다. 지문 불일치, 표식 잔존·접근 오류, 잘못된 사용자·코드는 중단 사유다. 표식을 직접 삭제하거나 새 코드로 대체하지 않는다.

추가 승인·예상 밖 변경·중복·강제 종료·허위 완료나 시간 초과 시 중지하고 기록을 보존한 뒤 스냅샷으로 복원한다. 이 절차 중 실제 PC의 서비스 등록·설정 변경, 실제 게임 설치, 서버 배포는 허용되지 않는다. [1C](025-game-download.md#다음-작업)는 1B 통과와 배포처 근거 확보 후 별도 승인 범위에서 진행한다.

### 신규 게임 설치

처음 설치하는 게임은 `setup`, 기존 게임 갱신은 `update`로 구분한다. 미설치와 경로·버전 확인 불가를 분리한다. 설치 위치, 사용권·약관 동의, 필수 구성 요소와 저장 공간을 미리 확정할 수 있는 제품만 허용한다. 설치 중 별도 동의나 추가 프로그램 조작이 필요하면 지원 대상에서 제외한다. 기존 설치가 발견되면 덮어쓰거나 업데이트로 자동 전환하지 않는다.

**현재 결정 범위** · 서비스 계정과 필요한 권한, 서비스 배포·갱신 방식, GameDay 지원 패키지와 복구 수단은 검증 후 확정한다. 이 기획은 서비스 등록, 검수 PC 변경, 실제 게임 설치 또는 서울 서버 배포 승인을 포함하지 않는다.
