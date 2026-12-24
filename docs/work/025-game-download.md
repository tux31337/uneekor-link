# 025 게임 다운로드와 무인 업데이트

[인계](../handoff.md#025-게임-다운로드) · [제품 기준](../remote-control.md#게임-완전-자동-설치) · [모바일 API](../api/game-download.md#제품별-다운로드)

## 다음 작업

**Link 진행 표시 반영 후 검수** · 런처를 다음에 완전히 종료했다가 다시 실행하면 새 화면을 불러온다. [검수 기준](#refine-243-설치-결과와-진행-표시)은 별도 모의 작업이나 다음 정상 요청에서 확인한다. 설치가 끝난 VIEW와 Refine+는 다시 설치하지 않는다. 모바일 화면은 [단계별 표시 계약](../api/game-download.md#작업-단계별-표시)을 기준으로 모바일 담당자가 후속 구현한다.

- VIEW와 Refine+의 설치와 모바일 시작 버튼 활성화까지 확인했다. PC 화면 직접 확인과 [실제 게임 실행](../remote-control.md#게임-완전-자동-설치)은 장비와 사용권이 유효한 빈 타석에서 별도로 진행한다.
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
