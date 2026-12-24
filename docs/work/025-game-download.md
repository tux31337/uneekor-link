# 025 게임 다운로드와 무인 업데이트

[인계](../handoff.md#025-게임-다운로드) · [제품 기준](../remote-control.md#게임-완전-자동-설치) · [모바일 API](../api/game-download.md#제품별-다운로드)

## 다음 작업

**AppTeam PC 실기** · [VIEW 재설치와 실행 결과](#appteam-pc-승인본과-pixel-대조)를 유지한다. 다음 정상 런처 실행 때 Pixel에서 제품 목록을 갱신하고 장비·사용권이 유효할 때 양쪽의 최신 표시와 실행 버튼을 대조한다. 진행률 확인만을 위해 기존 제품을 제거하거나 다시 설치하지 않는다.

**장비 없는 다운로드 조회** · [활성 라이선스와 게임 실행 조건](#장비-없이-다운로드-가능-여부-확인)을 장비 미선택·미연결 환경에서 대조한다.

**Link 진행 표시** · 모바일 Agent의 [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)과 새 런처에 [단계별 표시 계약](../api/game-download.md#작업-단계별-표시)을 적용했다. 실제 수신·일시정지·중단 때만 용량과 퍼센트를 표시한다. 보관 파일을 재사용하면 재수신을 생략할 수 있다. 파일 확인·설치·결과 확인은 숫자 없는 진행 표시로 구분한다.

- 오전에 VIEW와 Refine+의 설치와 모바일 시작 버튼 활성화까지 확인했다. 오후에는 VIEW가 제거된 상태에서 검수를 시작해 재설치와 [실제 게임 실행](../remote-control.md#게임-완전-자동-설치)을 확인했다.
## AppTeam PC 승인본과 Pixel 대조

**2026-12-24 KST** · Pixel 9 Pro의 `com.uneekor.app.linkqa`와 USB Metro 8796, 등록된 Owner의 AppTeam PC에서 확인했다. 기존 런처 홈은 VIEW **지금 설치**가 활성이고 앱은 **Downloaded · Not installed**와 비활성 **Install**이었다. Pixel에서 런처를 정상 종료하고 새 로컬 빌드를 적용했다. 14:15:59~14:16:00 서비스가 재시작하고 등록 결과 `Installed (0)`을 기록했다. Agent와 장비가 다시 연결됐다. 재접속 직후 로그인 복원보다 먼저 시작한 조회에서 계정 불일치가 남아, 모바일이 이전 제안을 비우고 목록만 최대 두 번 다시 묻게 했다. 실제로 계정이 다르면 계속 차단한다.

**설치 전** · 14:23까지 기존 보호 기록 2개는 백업 SHA-256과 같았다. VIEW의 설치 폴더와 HKCU 키가 없고 기존 설치기 1,380,713,424 B를 유지했다. 마지막 완료 작업은 Refine+ `518aaa12`였고 새 설치 요청과 실행은 0건이었다. 14:23:57 Pixel PC 상세에 VIEW 2026.7.30 **Install Now**가 활성으로 표시됐다. [QA 번들 검사](../../scripts/game-install/check-install-client.mjs)에서 두 설치 헤더와 배포 ID를 확인했다. 화면 근거는 `target/025-appteam-1224/evidence/before.png`, `renewed-readonly.png`다.

**설치와 실행 결과** · Windows 화면 제어가 Esc로 중단된 사이 새 VIEW 작업이 완료됐다. 이후 조회만 했으며 설치나 실행을 다시 요청하지 않았다.

- 14:25:31~14:26:05 새 작업 `a2b301fa`의 설치기가 종료 코드 0으로 끝났다. `view-2026.7.30.claim.000001`의 작업 ID와 결과 ID가 같고 `installed=true`다. 기존 VIEW `73a2425c`와 Refine+ `518aaa12` 보호 기록의 SHA-256은 모두 백업과 일치했다.
- 저장된 작업은 `completed`, 순번 6, 1,380,713,424 / 1,380,713,424 B였다. [기존 파일 재사용 경로](../../windows/GameUpdateTrial/GameDayDownload.cs)와 일치하며 원본의 수정 시각은 12월 23일 그대로였다. 이 수치는 새로 내려받은 양을 뜻하지 않는다. HKCU와 `C:\Uneekor\VIEW\VIEW.exe`가 모두 2026.7.30이고 14:26:44 런처가 같은 최신 버전을 확인했다.
- 14:27:09 WPF가 VIEW 2026.7.30의 시작을 기록하고 14:27:12 프로세스를 감지했다. 14:27:52 런처가 종료됐다. 이후 Pixel의 AppTeam PC 상세에 **Started VIEW**, **The game started on the PC.**, **Online · Launcher closed**가 남았다. 화면 근거는 `target/025-appteam-1224/evidence/view-started-history.png`다. 서비스와 Agent는 실행 중이었다.
- 이번 설치 버튼을 누른 순간, 전송·설치 도중 양쪽 화면과 실행 버튼 전환은 직접 관찰하지 못했다. 다음 정상 전송에서 실제 수신 중에만 용량과 퍼센트를 표시하고 검증·설치·확인 중에는 단계만 표시하는지 대조한다.

| 제품 | 런처와 앱의 판정 | 원격 범위 |
| --- | --- | --- |
| VIEW | 미설치이고 정식 설치본이 있으면 설치 대상이다. 이전 성공 이력만으로 차단하지 않는다. 재설치 후 2026.7.30 최신과 실행을 확인했다. | `setup_release`와 개별 제안이 일치한 2026.7.30만 자동 설치한다. 다른 제안은 파일 수신만 가능하다. |
| GameDay | 2026.11.9 최신. 장비와 듀얼 디스플레이를 확인해야 실행한다. | 신규·업데이트 파일을 받는다. 필수 업데이트 중에는 실행할 수 없다. |
| Refine | HKCU 단독본 2.3.0과 통합본의 현재 버전을 구분한다. 이 PC의 제품 행에는 2.4.3이 표시됐다. | 2.4 이상 통합 배포는 인가된 하나의 작업을 공유한다. v7에 단독 실행 명령이 없다. |
| Refine+ | 2.4.3 최신. Refine 전용 권한으로 Plus 실행을 허용하지 않는다. | 2.4.2에서 승인된 2.4.3으로만 자동 업데이트한다. |
| AIMY | PC 등록 0.1.22. 앱에서 사용권과 실행 가능 여부를 조회한다. | 원격 시작 대상이다. 전송 목록에는 없어 설치·업데이트가 필요하면 PC 안내를 표시한다. |

앱과 웹은 [공통 설치·업데이트·진행 판정](../../../uneekor-mobileapp/src/data/link/software-policy.ts)을 각 저장소에 두고 [대조 검사](../../scripts/game-install/check-product-policy.mjs)에서 비교한다. 선택 업데이트는 실행 자격이 유효하면 시작 버튼도 유지한다. 등록된 Owner, PC 허가, 최근 30초 이내의 실행 조회, 장비·점유 및 서비스 검사는 별도다. 실행 가능 표시만으로 설치나 게임 시작을 요청하지 않는다.

**검사** · 모바일 150건, 런처 웹 `jm/link-test` 소스 사본 3,685건 통과와 1건 건너뜀, 양쪽 타입·서식 검사, 웹 린트와 정적 페이지 38개 빌드 통과. 모바일 린트 오류 0건, 기존 Axios 경고 1건. [제품 대조 검사](../../scripts/game-install/check-product-policy.mjs)로 다섯 제품의 권한·실행 조건 및 6개 언어의 전송 상태 144건을 대조했다. 별도 WPF 실행 판정 298건, 활성 라이선스 54건, 네 제품의 파일 전송과 두 제품의 모의 설치·거부·복구, 서비스 지문·등록·이전 작업 재실행 차단을 확인했다.

**소스 범위** · Link에만 변경을 기록한다. 모바일 `hj/new-app-test`와 WPF는 미커밋 작업본이다. 검수 중 런처 웹 작업본의 브랜치가 바뀌어 빌드 당시 소스와 원래 브랜치의 검사 설정으로 재검증했다. 이 PC에서는 `node scripts/game-install/check-product-policy.mjs target/025-appteam-1224/link-web`로 재현한다. 인자를 생략하면 인접 웹 저장소에서 같은 변경을 읽는다.

## 승인본 갱신과 복구

1. [서비스 빌드](#서비스-빌드와-검사)에 `-StageOnly`를 추가한다. 출력된 `target/025-service-*/launcher`와 그 부모 폴더를 각각 런처 검사 경로와 `GameServiceBuild`에 사용한다. 게임·전송·설치가 없고 두 예약 작업이 대기 상태인지 확인한다.
2. 이전 등록 파일과 서비스 실행본, 모든 보호 기록과 예약 작업 XML, 런처 폴더, 앱 설정과 레지스트리를 로컬에 백업한다. 실행 중인 승인본을 정상 종료한다. 기존 Owner와 서비스·런처 지문을 대조한 다음 검증된 새 폴더 내용을 같은 경로에 반영한다.
3. 기존 `%ProgramFiles%\UneekorLauncherGameInstall025\registration.json`의 SHA-256을 구해 일반 권한으로 `UneekorLauncher.exe /renewGameService <이전 등록 파일 SHA-256>`를 실행한다. 같은 콘솔 사용자가 관리자 승인을 한다. [갱신 코드](../../windows/GameService/ServiceRegistration.cs)는 사용자·경로·기존 등록·서비스 구성·예약 작업을 확인한 뒤 서비스 EXE와 등록 파일만 교체한다. 기존 보호 기록과 작업 정의는 갱신 대상에서 제외한다. 일반 시작에서는 충돌한 등록을 교체하지 않는다.
4. 적용 후 서비스 실행, 등록과 실제 파일의 지문, 두 예약 작업과 이전 보호 기록을 대조한다. 갱신 실패로 이전 등록을 유지한 경우에는 런처도 종료하고 그 등록과 일치하는 이전 실행 폴더를 복구한다. 승인 뒤 되돌릴 때는 전송·작업이 없는 상태에서 이전 승인본과 보호 폴더의 대응하는 EXE·등록 파일 백업을 함께 복구하고 서비스와 런처를 재검증한다. 이전 시점의 작업 저널이나 보호 기록을 현재 기록 위에 복사하지 않는다.

**AppTeam PC** · `target/025-appteam-1224/before`에 기존 런처 922개와 서비스 폴더 4개 파일의 해시, 실행본과 설정을 보관했다. 서비스 폴더에도 이전 EXE와 등록 파일의 `.bak`가 있다. `target/025-service-a71f4c0f/launcher`의 x64 Release WPF DLL SHA-256은 `712BCBD36F85C886EA6CAA0FA82F95E17E43FEE55ACF1FAC5AC646A247F55886`, 서비스는 `F1A83F52F7D3DA11D4EB543F592FB2EAE60E0CD54A86EFFC5DC10ECCF3F6CA92`다. 실제 적용 위치는 `C:\work\uneekor-launcher\Build\GameService025`이고 정적 웹은 `target/025-demo-1224ac01/web/build`의 487개와 일치했다. 백업과 검수 자료는 외부에 공유하거나 커밋하지 않는다.

## VIEW 설치 판정 대조

**2026-12-24 · 승인본 갱신 전** · [런처 웹](../../../uneekor-launcher-web/src/features/software/lib/software-state.ts)은 현재 설치 상태와 배포 가능한 버전을 확인한다. [기존 승인본](#모바일-설치-버튼-확인)은 같은 버전의 보호 기록이 있으면 VIEW를 제거한 뒤에도 원격 설치를 차단했다.

- [PC의 제품 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)는 런처 카드와 같은 `Util.IsInstalled`를 확인한다. 별도 파일 검사와 결과가 다르거나 설치 중이면 새 설치를 제안하지 않는다. 사용권, 정식 배포본, 실행 중인 프로세스와 원격 설치 동의도 확인한다.
- [런처·서비스·실행 작업의 공통 검사](../../windows/GameService/InstallClaims.cs)는 지난 작업의 ID와 정상 종료, 설치 성공을 모두 확인한다. 새 작업만 최종 허가 후 별도 보호 기록을 만든다. 기존 기록을 덮어쓰지 않으며 중복·미완료·실패·손상 기록은 계속 차단한다. Refine+의 기존 차단 기준은 유지한다.
- [모바일 제품별 판정](../../../uneekor-mobileapp/src/data/link/game-install.ts)은 과거 완료 이력보다 현재 제품 제안을 우선한다. [VIEW 설치 조건](../api/game-download.md#view-신규-설치-요청)을 충족하면 **지금 설치**가 활성화된다. 다운로드만 가능한 경우에는 설치 요청을 보내지 않는다.
- **검증** · 기존 PC에서 변경한 코드를 읽기 전용으로 검사했다. 두 경로 모두 VIEW를 미설치로 판정했고 기존 작업 ID를 거부하며 새 ID를 위한 별도 기록 경로를 선택했다. 원본은 그대로였다. [서비스 모의 검사](../../windows/GameService/Tests/ServiceTests.cs), 런처 웹 146건, 모바일 148건과 6개 언어의 양쪽 화면 비교 36건을 통과했다. 실제 설치와 승인본 교체는 하지 않았다.
- **격리 빌드** · `target/025-view-parity-94a7d2e1/launcher` 아래 `UneekorLauncher.dll`의 SHA-256은 `BF72F79519CE6915A6DCEA969674F97C86E4112298F506CAC5B589A53157EE14`, `GameService/UneekorGameService.exe`는 `AC88EA7332100D676F6E459B6629C7A562CAA6818042B2FF7284E7FE4502B3A5`다. 기존 PC에 등록한 파일과 구분한다.
- **후속 확인** · [AppTeam PC의 갱신 결과](#appteam-pc-승인본과-pixel-대조)에서 VIEW의 정상 설치 이력이 남고 현재 파일과 등록이 없는 상태를 검수했다. 단순 조회와 재진입만으로 전송·설치가 시작되지 않아야 한다.

## 모바일 설치 버튼 확인

**2026-12-24 오후 · Pixel 9 Pro와 AppTeam PC** · 모바일 `hj/new-app-test`의 `fc1c111d` 기반 작업본을 기존 검수용 앱에서 USB 8796으로 열었다. Agent에서 기존 PC를 선택하고 **다운로드 및 설치**로 들어가 [PC 상세와 같은 목록](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)을 확인했다. 조회 당시 GameDay 2026.11.9와 Refine+ 2.4.3은 최신이고 AIMY와 함께 시작 가능했다. Refine은 2.4.3 최신으로 표시됐다.

- **VIEW 2026.7.30** · 사용권은 유효하고 실행 판정은 `not_installed`였다. 목록은 `downloaded`, `release_id=null`이고 `setup_release`가 없었다. `install_supported=true`는 마지막 작업인 Refine+의 완료 이력으로도 설정된다. [앱의 제품별 판정](../../../uneekor-mobileapp/src/data/link/game-install.ts)으로 VIEW 설치를 비활성화하고 PC 런처 안내를 표시했다.
- **오전 결과와 기존 승인본** · 두 제품의 보호 기록은 작업 ID가 일치하고 종료 코드 0, `installed=true`였다. 당시 VIEW의 설치 폴더와 HKCU 제품 키가 없고 서비스의 `view-2026.7.30.claim`은 남아 있었다. 기존 승인본의 런처와 서비스가 같은 버전의 재실행을 차단했다. 앱 응답에는 개별 차단 사유가 없었다. 보호 기록, 등록, 수신 원본은 변경하지 않았다.
- **검증** · [모바일 회귀 검사](../../../uneekor-mobileapp/tests/link-install.cjs) 147건, 타입 검사와 변경 소스의 린트·포맷 검사를 통과했다. [앱 검사](../../../uneekor-mobileapp/tests/link-install.cjs)에서 다운로드 전용, 허용된 설치, 목록 갱신 직전의 옛 버튼과 중복 탭, 다른 제품 복구 중 차단을 확인했다. [클라이언트 검사](../../scripts/game-install/check-install-client.mjs)에서 두 요청 헤더와 모의 설치·업데이트를 대조했다. 실기에서는 설치기나 게임을 실행하지 않았다.
- **다음 확인** · [VIEW 설치 조건](../api/game-download.md#view-신규-설치-요청)을 만족하는 별도 PC에서 `setup_release`와 VIEW의 배포 ID가 같을 때만 설치 버튼이 활성화되는지 확인한다. Refine+는 [업데이트 조건](../api/game-download.md#refine-업데이트-요청)을 적용한다. 조회와 화면 재진입만으로 설치·전송을 시작하지 않아야 한다.

## 장비 없이 다운로드 가능 여부 확인

**2026-12-24 · 로컬 검증 완료, 배포 전** · 기존 [실행 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs)는 선택한 장비 모델과 일련번호가 있어야 시작하며 장비와 제품의 사용권을 함께 인증했다. [Link 다운로드 조회](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/DownloadLicenses.cs)는 로그인한 Owner와 현재 PC만 기준으로 삼는다. 기존 런처의 수동 설치·게임 시작, Agent, 서버와 모바일의 메시지 형식은 유지한다.

- [읽기 전용 요청](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs)으로 [계정의 소프트웨어 목록](../../../uneekor-api/src/launcher/device/launcher-device.controller.ts#L195)을 조회한다. `status=activated`이고 `machine_code`가 이 PC와 일치하며 만료되지 않은 항목의 `name`을 [단품·구독별 권한](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs)에 대조한다. 장비 일련번호, 스캔 결과와 판매용 표시 이름은 사용하지 않는다. 권한이 없으면 `license_required`, 조회 실패나 판정 불명이면 `check_failed`로 처리한다.
- [Link 명령 처리기](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)가 [네 제품 목록과 GameDay 전용 요청](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)에 같은 기준을 쓴다. 시작·재개와 설치 허가 직전에 다시 검사한다. 정식판 버전과 배포 파일, 잠금·점유 및 Owner 허가 검사는 유지한다. 설치 후 등록·파일·런처 버전을 확인하고 이전 실행 조회를 무효화한다. 게임 시작은 기존 장비 검사를 통과해야 한다.

**실기 기준** · 별도 검수 PC에서 같은 Owner로 장비 미선택과 선택 후 미연결 상태를 각각 준비한다. 휴대폰에서 전송을 시작하지 않고 목록을 새로 조회한다. 두 상태에서 해당 PC의 활성 제품과 버전별 표시가 같고, 다른 PC의 권한으로 파일을 받을 수 없으며, 시작 버튼이 활성화되지 않아야 한다. [Debug 실행 경로](#로컬-debug-x64에서-실행)는 승인본으로 실행을 넘길 수 있어 실제 실행 경로와 지문을 먼저 확인한다. AppTeam PC의 새 승인본은 장비가 연결된 상태에서 검수했다.

## 런처 3.0.4 첫 실행과 서비스 등록

**2026-12-24 · 사내 검수** · [WPF 런처](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj) 첫 실행에서 직접 동의를 받고 서비스를 등록한다. 기존 검수 PC에서는 최초 등록을 반복하지 않는다.

- **08:48~08:49 KST** · 사용자의 첫 승인 뒤 서비스와 같은 사용자 작업 두 개가 등록됐다. 재실행 로그는 `AlreadyRegistered`였다. 기존 QR을 유지했다. 이전 Pixel QA 코드는 두 설치 헤더가 없어 VIEW `fd54c8be`와 Refine+ `8aa2d43e`가 수신 전용 `start`로 들어왔다. APK 교체 없이 최신 개발 코드를 USB 8795로 불러왔다.
- **09:00~09:06 KST** · 같은 Owner의 VIEW `setup` 작업 `73a2425c`가 보관 파일을 사용했다. 자동 실행 작업과 설치기 종료 코드 0, 보호된 결과 `installed=true`, HKCU 및 VIEW.exe 2026.7.30, 런처 설치 확인과 휴대폰 버전 확인을 대조했다. 장비 재연결 뒤 Pixel의 `Ready · Up to date`와 활성화된 `Start VIEW`를 확인했다. 게임 실행 자체는 미검수다.
- **Refine+** · 첫 `update`는 사용권 확인에서 멈췄다. 이후 `ad04bc4d`는 기존 파일을 찾아 서비스까지 도달했고 실행 작업 종료 코드 3, `disk_full`, 설치기 실행 0회였다. 당시 여유 공간 약 11.25 GiB, 서비스 계산값 20,518,962,815 B. 이후 여유 공간 40 GiB 이상을 확인했다. 직전 실패 문구는 다음 요청까지 유지된다.
- **저장 공간 안내** · [휴대폰의 게임 행](../../../uneekor-mobileapp/src/features/pc/components/game-install.tsx)에서 같은 Refine 작업을 하나로 묶어 6개 언어로 안내한다. [런처 홈·설정](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)에 경고를 표시하고 런처 알림에서 C 드라이브의 반올림된 여유 공간과 재시도 방법을 표시한다. 수신을 마친 해당 설치 파일에만 VIEW 6 GiB와 Refine+ 20 GiB를 권장한다. 실제 승인에는 [서비스의 공간 검사](../../windows/LinkDemo/DemoStorage.cs)를 적용한다. Pixel 실화면, 모바일 타입·린트, 웹 검사 17건과 정적 페이지 38개 빌드가 통과했다. 기존 런처 폴더의 정적 파일 486개를 새 출력과 대조하고 등록 지문 유지까지 확인했다. 실행 중인 런처는 재시작하지 않았다.

### Refine+ 2.4.3 설치 결과와 진행 표시

**2026-12-24 KST** · `Build\GameService025` 런처와 동봉 Agent가 10:20:53~55에 시작했다. 런처에 `AlreadyRegistered`가 기록됐다. 10:23:04에 실행 작업 `518aaa12`가 시작됐고 설치기 `RefineUpdate`(PID 39940)가 10:23:41부터 10:32:38까지 약 8분 56초 동작했다. 작업 실행과 설치기 종료 코드는 모두 0이었다. 서비스 결과 `installed=true`, HKCU와 `REFINE+_Run.exe`의 2.4.3 일치를 확인했다. 10:32:42에 작업이 갱신됐고 휴대폰이 `Version 2.4.3 confirmed`와 `Start Refine+`로 자동 전환됐다. 30초 유효 시간이 지난 뒤 10:34:18에 휴대폰에서 소프트웨어 상태만 새로고침해 시작 버튼 활성화를 다시 확인했다. 게임은 실행하지 않았다. PC 화면과 사용자 승인 창 발생 횟수는 직접 관측하지 않았다.

**Link 쪽 단계 구분** · 앞선 실기에서 휴대폰이 `Installing · 15.43 GiB / 15.43 GiB`를 유지했고 완료한 뒤에도 같은 용량을 표시했다. 기존 `job.phase`와 수신 바이트 전송 형식을 유지했다. [공통 작업 상태](../../windows/GameUpdateTrial/GameUpdateJob.cs)와 [런처 홈·설정](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)은 다운로드 중에만 실제 퍼센트와 용량을 갱신한다. 일시정지·전송 중단은 마지막 수치를 유지한다. 파일 확인·설치·설치 결과 확인은 단계 문구와 움직이는 게이지를 쓴다. 완료·중단·오류 시 진행 게이지를 제거한다. 설치 퍼센트와 남은 시간을 추정하지 않는다. [모바일 구현 기준](../api/game-download.md#작업-단계별-표시)을 정리했고 앱은 수정하지 않았다.

**검증과 반영** · Debug x64 DLL `90D48032…9601` 빌드와 [단계·서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)를 통과했다. [WPF 하단 표시](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)는 새 Debug에 포함된다. 기존 승인본은 DLL `276E3A6B…358B`와 서비스를 유지하고 홈·설정의 정적 화면을 갱신했다. 두 폴더에 `target/025-demo-09542936/web/build`의 487개 파일이 모두 일치했다. 실행 중인 창을 재시작하지 않았다. 런처 웹 테스트 438건, 타입·서식·린트와 38개 페이지 빌드, [모의 화면 검사](../../scripts/game-install/check-launcher-transfer.mjs)를 통과했다. 홈과 설정에서 59% 다운로드, 일시정지와 중단 후 재개, 파일 확인, 다운로드 전용 완료, 설치, 결과 확인, 2.4.3 갱신과 동작 줄이기를 검증했다. 실제 다운로드·설치는 반복하지 않았다.

### 로컬 Debug x64에서 실행

**2026-12-24 · 개발 PC** · 이전 Debug는 일반 Agent를 사용해 모바일에 설치 기능을 알리지 못했다. 인접 [WPF 프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj)의 [Debug 설정](../../windows/GameService/Client/Debug.props)에서 서비스, 지문, 호환 Agent와 [WPF 설치 코드](../../windows/GameService/Client/GameService.props)를 함께 빌드한다. 기존 빌드 이벤트의 폴더 삭제, 강제 종료와 압축 해제를 생략한다. 정식 Release에는 이 설정을 적용하지 않는다.

1. 기존 런처가 실행 중이면 트레이에서 종료한다. Visual Studio 2022에서 `UneekorLauncher.sln`의 `UneekorLauncher`를 시작 프로젝트로 선택해 일반 권한으로 Debug x64 F5를 누르거나 `C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe`를 인자 없이 직접 실행한다.
2. 이 PC는 최초 승인한 `Build\GameService025`에 서비스 등록이 묶여 있다. [Debug 시작 코드](../../windows/GameService/Client/Debug/DebugGameStartup.cs)가 현재 사용자, 실행 중인 서비스, 지정된 형제 폴더의 경로와 EXE·DLL·런타임 설정·종속 파일·서비스 지문을 확인한 뒤 승인본에 실행을 넘긴다. 이때 Debug 프로세스는 종료되므로 이후 WPF의 새 Debug 중단점은 동작하지 않는다. 승인본과 등록 정보를 덮어쓰지 않는다.
3. 미등록 PC는 Debug 자체에서 [최초 안내](#신규-pc의-최초-검수-순서)를 진행한다. 동일한 Debug 경로와 지문으로 등록된 PC도 Debug 자체에서 실행한다. 등록 후 바이너리가 달라지면 기존 승인을 자동으로 옮기지 않는다. 서비스 미승인·중지·불일치 상태에서 설치를 허용하지 않는다. QR 연결은 계속 사용할 수 있다.
4. 기존 검수 PC에서는 런처의 `AlreadyRegistered`, 승인본 아래 `LinkAgent\UneekorLinkAgent.exe`와 휴대폰의 온라인 상태를 확인한다. [Refine+ 설치](#refine-243-설치-결과와-진행-표시)가 끝난 PC는 업데이트를 반복하지 않는다.

**빌드 및 검사** · Visual Studio 2022 MSBuild로 별도 시연 옵션 없이 기본 Debug x64 경로에 빌드했다. DLL `3BCD1E58…CCF3`, 서비스 `EEB33B38…F562`, 호환 Agent DLL `7C7CF44F…D8D4`였다. [검사 프로그램](../../windows/GameService/Tests/ServiceTests.cs)으로 두 출력의 등록 검사 34건, WPF 시작 메서드와 서비스 지문, 파이프, VIEW·Refine+ 모의 설치를 확인했다. Debug 진입점에서 기존 승인본 선택과 다른 경로 거절도 확인했다. 이 검사에서는 런처를 띄우거나 설치기를 실행하지 않았다. Debug 검사에 쓰는 `GameServiceBuild`는 `C:\work\uneekor-launcher\UneekorLauncher\obj\LinkGameDebug`다.

### 신규 PC의 최초 검수 순서

1. 사용자가 `C:\work\uneekor-launcher\Build\GameService025\UneekorLauncher.exe`를 일반 권한으로 직접 실행한다. [첫 화면](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.GameService.cs)에서 **게임 자동 설치** 안내가 한 번 나오는지 보고 **예**를 누른다. 동일한 Windows 계정에서 `UneekorGameService.exe`에 관리자 승인을 한 번 한다. 회사 코드 서명이 없어 게시자가 확인되지 않을 수 있다.
2. Windows 서비스 `UneekorLauncherGameInstall025`가 실행 중인지 확인한다. 런처 완전 종료와 재실행 후 안내와 UAC가 없어야 한다. 기존 Owner 등록을 유지한다. 거절·취소하면 이후 일반 실행에서 다시 안내한다. 중지된 서비스와 같은 이름의 다른 서비스는 재등록하지 않는다.
3. 같은 Owner와 선택된 장비, 정식판 설정으로 로그인한다. 여유 공간을 고려해 **Refine+ 업데이트**를 먼저 누른 뒤 **VIEW 설치**를 권장한다. 기존 수신 작업 `05b8e220`과 `892f2f11`의 등록·계정·배포 정보가 맞을 때 재사용한다. 다운로드 전용인 `start`에는 설치 권한이 없다. 설치 요청별로 최종 허가 1회, 실행 1회, 추가 PC 조작과 UAC 0회를 확인한다.
4. 설치기 종료 0, HKCU와 실행 파일, 런처 버전이 각각 2.4.3과 2026.7.30이어야 한다. 휴대폰과 런처 홈·설정에서 재조회하고 장비·사용권 조건 충족 시 실제로 시작한다. 장비 미연결은 실행 조건으로 표시한다. 설치 결과 불명확 시 `.claim`을 보존하고 재실행하지 않는다.

**구현 경계** · [시연 빌드](../../windows/GameService/Client/GameService.props)에서만 런처 자동 교체와 바로가기 수정을 생략한다. [등록 흐름](../../scripts/wpf-pilot/registration/RegistrationFlow.cs)은 동의 직전과 등록 직후에 Windows 상태를 다시 확인한다. [서비스 등록 코드](../../windows/GameService/ServiceRegistration.cs)는 현재 콘솔 계정으로 Program Files에 서비스 자신과 등록 정보를 기록한다. 동일 SID의 대화형 실행 작업 `.VIEW`, `.RefinePlus`를 함께 등록한다. [서비스](../../windows/GameService/GameInstallService.cs)가 런처 경로와 지문, 사용자 및 세션, 프로세스와 작업 ID를 대조해 해당 작업을 호출한다. 사용자 레지스트리를 유지하도록 [실행 도구](../../windows/RefineUpdater/Program.cs)가 같은 사용자 세션에서 동작한다. 예약 시각과 로그인 트리거는 없고 암호를 저장하지 않는다. 서비스가 승인한 작업과 일치하지 않으면 설치할 수 없다.

**휴대폰과 분리** · [호환 Agent](../../windows/GameService/Client/GameAgent.cs)는 서비스와 독립적으로 시작한다. 기존 서울 Agent가 실행 중이면 정상 종료 신호로 프로필을 인계받고 런처가 종료되면 잠금을 돌려준다. 기존 감시 도구와 시작 설정을 유지한다. 기존 설정이 없는 PC만 별도 시연 프로필을 쓴다. [원본 파일 조회](../../windows/GameService/Client/RetainedPackage.cs)는 기존 작업을 읽기 전용으로 취급한다. 새 작업은 `%LOCALAPPDATA%\Uneekor\LinkGame025\Downloads`에 기록한다. 런처와 서비스에서 파일 지문을 확인하고 정식 게임 설치기 서명, Refine+ 고정 목록 서명 및 [Owner 최종 허가](../../windows/GameUpdateTrial/GameDayRefine.cs)를 요구한다. 정식 [배포 검증](../../windows/RefineUpdater/Deployment.cs)은 회사 서명 검사를 유지한다.

**최초 실행 전 검증** · x64 Release 3.0.4.0의 EXE SHA-256 `A4258C7E…6B10`, DLL `276E3A6B…358B`, 서비스 EXE `EEB33B38…F562`, 호환 Agent DLL `7C7CF44F…D8D4`. [등록 및 모의 설치 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 34개 등록 검사, 실제 실행본의 시작 메서드와 서비스 지문, 로컬 파이프 상호 확인, 두 제품별 정상·거부·결과 유실·버전 불일치·공간 부족과 중복 억제를 확인했다. [작업 정의 검사](../../windows/VerifyRefineSetup/Program.cs)에서 시연용 및 정식용 XML과 메모리 등록·복구를 검증했다.

## 서비스 빌드와 검사

**일반 권한 Windows x64 콘솔**에서 [서비스 단독 검사](../../README.md#025-런처-첫-실행과-게임-설치-서비스)를 실행한다. .NET 8 Windows Desktop을 대상으로 빌드할 SDK와 NuGet 의존성이 필요하다. 아래 WPF 빌드는 생략할 수 있다.

- [서비스와 테스트가 공유하는 소스](../../windows/GameService/ServiceSources.props)는 RefineUpdater, GameUpdateTrial의 패키지·작업 정의, LinkDemo의 공간 검사와 `refine-space.json`이다. 설치기나 시연 프로그램 전체를 빌드하지 않는다.
- [테스트 프로젝트](../../windows/GameService/Tests/ServiceTests.csproj)는 [서비스 프로젝트](../../windows/GameService/UneekorGameService.csproj)를 먼저 게시한다. 단일 EXE를 게시한 직후 `WriteGameServicePin`이 그 SHA-256으로 `GameServicePin.g.cs`를 만든다. 기본 경로는 `windows/GameService/Tests/obj/Release/net8.0-windows/service-build/`다. 생성 파일은 커밋하거나 다른 빌드에서 복사하지 않는다.
- 인자가 없으면 모의 등록·서명 목록·로컬 파이프·설치 상태를 검사한다. 런처 폴더를 넘기면 WPF 시작 메서드와 런처 DLL에 기록한 지문, 동봉 서비스와 시험 빌드의 지문까지 대조한다. 런처를 실행하지 않는다.

**새 PC에서만 전체 빌드** · 인접 웹의 `jm/link-test`(`510cd59c8`에서 Link 설정·다운로드 알림 파일 확인)와 [WPF 프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj), `Build\Debug`의 보조 DLL과 `UneekorLauncher\obj\x64\Debug\Interop.IWshRuntimeLibrary.dll`을 준비한다. [빌드 스크립트](../../scripts/game-install/build-launcher-service.ps1)는 `target\025-service-start`에 서비스와 지문, 호환 Agent를 만든 뒤 `..\uneekor-launcher\Build\GameService025`에 출력한다. 등록된 위치를 덮어쓰면 지문이 바뀐다. 마지막 명령만으로 기존 빌드를 확인할 때는 같은 빌드의 절대 경로를 `GameServiceBuild`에 지정한다.

```powershell
$stage = Join-Path 'target' ('025-demo-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage
node scripts/game-install/build-demo-web.mjs $stage --static-only
.\scripts\game-install\build-launcher-service.ps1 -WebRoot "$stage\web\build"
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false "-p:GameServiceBuild=$PWD\target\025-service-start" -- ..\uneekor-launcher\Build\GameService025
```

**2026-12-24 재현 확인** · 기존 `target`·`bin`·`obj`와 인접 프로젝트 없이 소스 48개만 복사해 .NET SDK 9.0.314에서 실행했다. 모의 등록 34건, 양방향 파이프와 VIEW·Refine+ 각각 정상·거부·결과 유실·버전 불일치·공간 부족 5건 통과. 별도 경로에 게시한 EXE와 생성 지문은 단독 검사 및 기존 3.0.4 검수본(`EEB33B38…F562`)과 일치했다. 런처는 읽기 전용으로 대조했고 지정한 폴더에 지문이 없으면 빌드가 중단되는 것도 확인했다. WPF 재빌드·서비스 등록·실제 설치는 하지 않았다.
