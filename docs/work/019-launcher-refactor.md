# 019 선행 · 런처와 Link 연동 분리

**2026-12-18 · [5단계 본체 수정 축소](#5단계-본체-수정-축소) 격리 검증 완료 · 배포 전 · Link 담당** · [인계 현황](../handoff.md) · [개발 순서](../remote-control.md#019-이후-개발-순서) · [019 실기 재개 지점](019-launcher-software.md#다음-컨텍스트-시작점)

런처 담당자가 PC에서 게임을 여는 방식을 바꾸면 Link도 같은 실행 함수를 통해 그 변경을 받도록 한다. Link 담당자가 원격 명령이나 결과 처리를 바꿀 때는 런처 본체를 다시 수정할 일이 없어야 한다. **019 실기와 020·021 후속 작업에 앞서 이 구조를 먼저 정리한다.**

## 다음 작업

1. [019 실기](019-launcher-software.md#다음-컨텍스트-시작점)에서 기존 등록과 선택 PC, Agent 설정 경로와 실행 중인 런처 DLL을 대조한다. 일반 Debug 경로의 DLL은 5단계 검증 후에도 분리 전 `CDAB06A6…AEDE`였다.
2. 타석이 비어 있으면 PC 장비 새로고침 전에 EYE MINI CORE의 실제 상태와 휴대폰의 제품별 사유를 기록한다. AIMY 시작 시 웹 화면과 요청 단말 결과, 정상 종료 후 자동 갱신을 확인한다.

## 비교 기준

| 대상 | 기준과 확인한 차이 |
| --- | --- |
| 런처 본체 | `uneekor-launcher`의 `3.0` 기준 `f5c35d2`와 Link 작업본 `37434eb`을 비교했다. `UneekorLauncher/` 안에서 기존 19개 파일에 425줄 추가·175줄 삭제, 새 파일 25개에 3,715줄 추가다. 솔루션의 프로젝트 순서, Debug 바이너리, 문서와 테스트는 집계에서 제외했다. |
| 로컬 작업 트리 | 1단계 직전 `3.0` 작업 폴더의 기존 수정 19개와 미추적 소스 25개, 판정 시험 2개가 `37434eb`과 일치했다. 솔루션과 Debug 바이너리 등 다른 변경은 유지했다. |
| 웹과 Agent | `uneekor-launcher-web`의 `0cdab8cd5`와 019 격리본에서 실행·화면 이동·상태 관련 소스 10개의 내용이 같았다. Agent 0.19.2, 서울 v7, 설치본과 등록은 유지한다. |

변경량은 **기존 파일 수와 변경 줄 수**, **새 Link 파일**, **공통 기능 변경**으로 나눠 기록한다. 원본 대비 남은 수정과 직전 단계 대비 변경을 각각 확인한다. 13~15개는 아래 후보가 검증됐을 때의 예상치다. 5~7개는 장기 검토 수치로 두며, 파일 수를 맞추려고 보호 절차를 없애거나 여러 기능을 한 파일에 모으지 않는다.

## 명령을 받는 곳과 기존 함수

```text
휴대폰 → Link 서버 → Windows Agent → .window → LinkCommandHandler ─┐
                                                                 ├→ WPF 공통 함수 → 실행 결과
launcher-web → WebView 메시지 → MainWebViewModel ─────────────────┘

런처 설정 → advanced / linkSettings → LinkSession → .settings → Agent
```

- **원격 제어 진입점은 하나로 둔다.** [StartLocalLink](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.Link.cs#L10)는 창 수명에 맞춰 한 번 연결하고 해제한다. [LinkCommandHandler](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)가 기존 `WindowRequest`의 허용된 동작을 분배한다. [AgentPipe](../../../uneekor-launcher/UneekorLauncher/Link/AgentPipe.cs)의 사용자·상대 프로세스 검사와 제어·등록 파이프 두 개는 유지한다. 기존 직접 연결 시험과 Agent 모드를 동시에 켜지 않는다.
- **런처가 동작을 소유한다.** PC 버튼과 Link가 같은 기능을 요청하면 같은 WPF 함수를 한 번 호출한다. 웹의 클릭·메시지를 흉내 내거나 원격 문자열로 메서드를 찾지 않는다. UI 상태 접근은 기존 Dispatcher에서 처리한다.
- **Link가 원격 조건과 결과를 맡는다.** 서버의 단말·역할 확인, Agent의 중복 방지와 실행 기록을 유지한다. WPF에서는 인스턴스·계정·판정 버전·기한·잠금·점유를 확인하고 실제 창과 종료 결과를 관찰한다. 웹 알림 실패나 응답 유실로 실행을 반복하지 않는다.

| 기능 | 재사용할 경로 | Link에 남길 처리 |
| --- | --- | --- |
| 게임 실행 | [웹 요청](../../../uneekor-launcher-web/src/features/software/actions/start-software.ts#L107) → [WPF 수신](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L5125)과 [원격 시작](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs#L144)이 [Software.StartSoftwareCore](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1138)를 공유한다. | 선택 제품 하나만 허용한다. 수동 실행이 먼저 시작됐으면 관찰만 한다. 원격 시작은 기존 프로세스 정리·대체 실행·런처 자동 최소화를 생략한다. |
| 실행 화면과 종료 감지 | 기존 `commercialNotification` → [acceptCommercialStart](../../../uneekor-launcher-web/src/features/software/actions/commercial-start.ts)와 [종료 감시](../../../uneekor-launcher/UneekorLauncher/JobScheduler/CheckRunningAppScheduler.cs)를 쓴다. | 새 제품의 주 창 확인 후 시작 알림 한 번, 이미 실행·거절·미확인은 0번이다. 트레이·최소화를 보존하고 종료 후 `software_revision` 변경을 전달한다. |
| 런처 종료와 창 조작 | [ExitApp](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L4632)을 재사용한다. 기존 [SetWindow 처리](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.xaml.cs#L1059)는 최대화 시 포커스를 가져오고 최소화 시 숨길 수 있다. | 종료 수락 응답 후 다시 확인하고 정상 종료한다. Agent가 해당 프로세스 종료를 확인한다. 포커스 유지와 실제 노출 확인이 필요한 창 동작은 별도로 둔다. |
| 제품과 장비 조회 | 기존 사용권 후보, 설치 정보, 선택 장비와 [PC 스캔 결과](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L2472)를 읽는다. | 읽기 전용으로 조회한다. [전체 새로고침](019-launcher-software.md#2-런치모니터-새로고침)은 센서 중지·재연결을 유발하므로 호출하지 않는다. IP 응답만으로 연결을 확정하지 않는다. |

## 기존 파일 19개 처리안

아래 경로는 `UneekorLauncher/` 기준이다. 원복 후보는 기존 기능을 다른 연결 지점에서 보존할 수 있을 때만 원본과 같게 만든다.

| 기존 파일 | 수 | 처리와 조건 |
| --- | ---: | --- |
| `App.xaml.cs`, `Models/MainModel.cs` | 2 | 원복 후보. 종료 이벤트 구독과 스캔 상태를 Link 세션에 귀속한다. 창 종료·로그아웃·동일 계정 재로그인 시 이전 요청과 표본이 남지 않아야 한다. |
| `Views/TestWindow.xaml.cs`, `Views/UpdateWindow.xaml.cs` | 2 | 원복 후보. Debug 조회 버튼과 파일럿 전용 웹 선택은 시험 구성에서 제공한다. 기존 테스트 진입과 일반 업데이트를 모두 검증한다. |
| `WebViewModule/Module/Devices.cs`, `WebViewModule/Module/Update.cs` | 2 | 추가 원복 후보. 모든 펌웨어 갱신 호출이 공통 진입점을 거치고 취소·시간 초과 후에도 실제 완료까지 점유가 유지될 때만 보호 코드를 옮긴다. |
| `Views/MainWindow.xaml.cs`, `ViewModels/MainViewModel.cs`, `ViewModels/MainWebViewModel.cs`, `WebViewModule/Protocol.cs` | 4 | 창·계정 수명, 설정 표시와 요청 전달만 남긴다. QR, 명령 분기, 응답 변환은 Link로 옮긴다. |
| `WebViewModule/Module/Software.cs`, `Common/Util.cs` | 2 | 실행 준비와 프로세스 생성은 공통으로 둔다. 원격별 조건은 호출자가 제공하고 실제 생성 직전의 취소 검사와 한 번만 실행하는 제약을 유지한다. |
| `Interface/ThirdPartyConnector/CreatorLaunchMonitor.cs`, `WebViewModule/Module/AppInterfaceClient.cs`, `Interface/AppServer/WebSocket.cs` | 3 | 센서 연결·해제, 인증된 장비와 타석 점유는 해당 모듈에서 관찰한다. 필요한 값만 제공하고 Link 응답 판정은 분리한다. |
| `JobScheduler/CheckRunningAppScheduler.cs`, `Models/SoftwareDownloadModel.cs` | 2 | 게임 시작·종료와 비동기 다운로드의 실제 수명을 공유한다. 첫 감시 주기 전 종료와 설치 중 원격 종료 거부를 보존한다. |
| `Network/WebApiNew.cs`, `UneekorLauncher.csproj` | 2 | 조회·토큰 갱신 경계와 빌드 의존성을 점검한다. 토큰 로그 제거는 유지한다. 파일럿·패키지 의존성 분리는 별도 검증한다. |

`37434eb`의 신규 25개는 `Link/` 12개, `Software/Availability/` 10개, `Views/MainWindow.*` 3개다. 원격 전용 창·게임·조회 처리와 `LinkSoftware`, `LinkGameWindow`는 `Link/Wpf/` 아래에 둔다. 공통 판정은 `Software/Availability/`에 남기고 출시용 코드에서 시험용 화면을 분리한다.

**빌드 주의** · [VerifyShared](../../windows/Verify/VerifyShared.csproj)는 `Link/*.cs`를 가져온다. WPF 본체에 의존하는 파일은 하위 폴더에 두고, 이동 시 [판정 시험 프로젝트](../../../uneekor-launcher/tests/GameAvailability/GameAvailability.Tests.csproj)의 참조도 맞춘다. [Agent](../../windows/Agent/UneekorLinkAgent.csproj)가 가져오는 8개 파일과 [설치 탐색](../../windows/Agent/LauncherDiscovery.cs)의 `UneekorLauncher.Link.AgentPipe` 타입, [격리 검사](../../windows/VerifyWpf/Program.cs)의 `StartLocalLink` 진입점을 유지한다.

## 구현 순서와 통과 기준

| 단계 | 변경 단위 | 확인할 결과 |
| --- | --- | --- |
| 1. 기준과 설정 | [설정 분리와 격리 검증](#1단계-설정-분리와-격리-검증) 완료 | Agent 없음·응답 지연에도 일반 로그인과 설정이 동작한다. QR과 자격이 로그에 남지 않고 이전 화면의 응답을 버린다. |
| 2. 원격 명령 | [명령 분리와 검증 결과](#2단계-원격-명령-분리) | v4~v7의 지원 동작과 거절 결과가 같다. 재접속해도 구독과 실행이 중복되지 않는다. 잠금·점유·업데이트 중 동작을 차단하고 트레이·포커스를 보존한다. |
| 3. 공통 실행 | [실행 옵션과 생성 직전 검사 분리](#3단계-공통-실행) 완료. 계정·장비 선택 정책은 유지했다. | PC 직접·원격 동시 요청 시 생성은 최대 한 번이다. 30초 판정 만료, 계정·장비 교체, 기한 초과, 이미 실행 중이면 새 생성은 0번이다. 네 제품의 실제 창 확인과 웹 이동을 구분한다. |
| 4. 판정 중복 제거 | [공통 업데이트 기준과 사용권 검증](#4단계-판정-중복-제거) 완료. 실행 직전 사용권은 새 응답으로 확인한다. | 경계 버전·채널·Refine 단독 권한을 대조한다. 같은 실행 안에서 동일한 인증 근거만 공유한다. 휴대폰의 이전 조회로 실행 직전 검증을 대체하지 않는다. 인증 조건이 다르면 분리 사유를 기록한다. |
| 5. 본체 수정 축소 | [창 종료·재로그인과 Debug 진입점 분리](#5단계-본체-수정-축소) 완료. 기존 16개 파일에 수정이 남았다. | Link 비활성·활성 양쪽의 격리 검증을 통과한다. 기존 런처 코드에 원격 명령별 분기가 새로 늘지 않는다. 이후 [019 실기](019-launcher-software.md#다음-컨텍스트-시작점)를 재개한다. |

### 동작을 바꾸기 전에 확인할 두 가지

- **AIMY·GameDay 플레이어** · [웹](../../../uneekor-launcher-web/src/features/software/hooks/use-software-intent.ts#L54)은 플레이어 선택을 거친다. [WPF](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L941)는 선택된 비게스트가 있으면 그 계정을, 없으면 오너를 사용한다. 오너와 다른 플레이어·선택 없음·인증 만료를 시험한다. 원격 계정 선택 정책은 런처 담당자와 별도 결정하며 구조 변경에 섞지 않는다.
- **고정 IP 장비의 PC 직접 실행** · [선택 장비 검사](../../../uneekor-launcher/UneekorLauncher/Software/Availability/SelectedMonitor.cs)는 Link를 끈 상태에도 적용된다. 원본 3.0과 019에서 스캔 없음·만료·동일 장비 복구·동일 주소 교체를 비교한다. 일반 실행의 차이는 별도 보고하고 원격 장비 확인을 약화하지 않는다.

## 1단계 설정 분리와 격리 검증

**2026-12-18 · Windows x64 · 로컬 작업본** · [MainWebViewModel.cs](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L1444)에 일반 로그보다 앞선 `advanced / linkSettings` 분기를 유지했다. [ReplyToLinkSettings](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWebViewModel.LinkSettings.cs#L12) 본문은 같은 네임스페이스의 `partial` 클래스로 그대로 옮겼다. 런처 프로젝트 설정, 공통 실행 함수와 통신 계약은 그대로다.

| 비교 기준 | 기존 런처 파일 | 신규 런처 파일 |
| --- | --- | --- |
| 직전 `37434eb` 대비 | `MainWebViewModel.cs` 36줄 삭제 | `Link/Wpf/`에 1개, 48줄 추가 |
| 3.0 `f5c35d2` 대비 누적 | 19개, 389줄 추가·175줄 삭제 | 26개, 3,763줄 추가 |

**PC 직접 실행과 원격 실행** · [격리 빌드](../../scripts/wpf-pilot/Build.ps1)의 현재 소스의 Debug 출력 폴더를 `LINK_WPF_DIR`로 지정하고 `python scripts/wpf-pilot/check_starts.py $env:LINK_WPF_DIR`를 실행한다. [시험 스크립트](../../scripts/wpf-pilot/check_starts.py)가 격리 소스를 한 번 더 복사해 장비·사용권·설치 경로와 OS 작업을 [시험 대역](../../scripts/wpf-pilot/StartProbe.cs)으로 교체한다. 두 `StartSoftware` 진입점에서 [생성 함수 호출](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1632)까지 확인했다. 아래 표는 1단계 결과다. 현재 스크립트의 [3단계 검증](#3단계-공통-실행)에도 같은 20건이 포함된다. GameDay·VIEW·Refine+·AIMY 각 5건, 총 20건의 결과가 분리 전후 일치했다.

| 요청 | 생성 함수 | 대체 실행 | 최소화 | 결과 |
| --- | ---: | ---: | ---: | --- |
| Link 비활성 PC 직접 실행 | 1 | 0 | 1 | Ok |
| PC 직접 실행 중 생성과 대체 실행 모두 실패 | 1 | 1 | 0 | Error |
| Link 활성 원격 실행 | 1 | 0 | 0 | Ok |
| 원격 생성 실패 | 1 | 0 | 0 | Error |
| 인자 준비 중 원격 허가 취소 | 0 | 0 | 0 | Cancelled |

VIEW·AIMY의 기존 프로세스 정리 요청은 PC 직접 실행에서만 1회였다. 생성 함수 내부의 Windows 재시도 횟수와 실제 게임 창, 실계정 로그인과 장비는 이 시험에서 확인하지 않는다.

- **빌드** · 분리 전 Debug `pilot-8862c1cf`와 분리 후 Debug `pilot-fdc449f8`, Release `pilot-9b66d061` 모두 오류 0건, 경고 8,161건이었다. 경로는 Link의 `target/` 아래다. [판정·시작 검사](../../../uneekor-launcher/tests/GameAvailability/Program.cs)는 Debug 전후 각 243건 통과했다. `VerifyShared`와 `VerifyWpf`도 빌드했다.
- **설정** · [WebView2](../../windows/VerifyWpf/SettingsPage.cs)와 [로컬 모의 계정·시험용 Agent](../../scripts/account-qr/shared-wpf.mjs)로 Agent 부재 시 등록 오류와 QR 미표시, QR 생성·취소·신청·승인과 재등록을 확인했다. 다른 출처·경로에는 응답하지 않았다. 다른 계정에는 데이터 없는 오류를 보냈고, 정상 요청을 지연시켜 페이지나 계정을 바꾸면 이전 응답을 폐기했다. 시험은 Agent가 마지막으로 표시한 화면의 ID를 사용한다. 임의의 ID로 조회하면 원래 화면의 생성 요청이 거절된다.
- **등록 방식** · [공유 PC 절차](../legacy.md#pc-공유-wpf와-webview2-검증)의 `--shared-wpf --game-start`는 분리 전후, `--shared-wpf --auto-setup --game-start`는 분리 후 통과했다. 임시 DB와 시험 프로필에서 런처 종료·재시작, 권한 회수, 제품별 거절과 화면 전환도 확인했다.
- **웹** · `0cdab8cd5` 격리본에서 [브리지](../../../uneekor-launcher-web/src/bridge/client.test.ts), 설정 요청, 화면과 이름 검증 4개 파일 50건이 통과했다. 정상·지연 QR 응답과 PC 이름이 웹 로그와 공통 구독으로 전달되지 않는 검사를 포함한다. WPF는 분기 순서와 이동한 본문의 일치를 소스로 확인했다.
- **범위** · 설치본·실행 중인 런처·PC 등록·서울 v7은 유지했다. 실기 재개는 [나머지 분리 단계](#구현-순서와-통과-기준) 이후다.

## 2단계 원격 명령 분리

**2026-12-18 · Windows x64 · 로컬 작업본** · [StartLocalLink](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.Link.cs#L10)는 기존 메인 창을 `new LinkCommandHandler(this)`에 넘긴다. 창마다 파이프 수신을 한 번 시작하고 `Closed`에서 취소한다. 같은 창에 다시 연결하면 인스턴스 ID와 장비 감시기를 재사용한다. [창 제어](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs), [장비](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Monitor.cs), [직접 연결](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Legacy.cs), [제품 조회](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Software.cs)와 [게임 시작](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)은 모두 같은 `MainWindow`의 `partial` 구현이다. 새 창이나 XAML은 추가하지 않았다.

| [Handle](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs#L15)의 검사 순서 | 유지한 처리 |
| --- | --- |
| 취소·기한 만료 → 종료 중 | 취소됐거나 기한이 지났으면 `start_deadline_elapsed`로 거절한다. 그다음 런처가 종료 중이면 `interrupted`로 거절한다. |
| 네 제품 시작 | 관찰 요청, 제품 정보 누락, 인스턴스 불일치는 `conditions_changed`다. 통과하면 기존 Dispatcher에서 한 번 호출한다. |
| 제품 조회 | 관찰 요청이나 제품 정보 누락은 `interrupted`다. 기존 Dispatcher에서 판정 버전과 계정을 검사한다. |
| 런처 종료 | 관찰 요청이나 인스턴스 불일치는 `interrupted`다. [파이프](../../../uneekor-launcher/UneekorLauncher/Link/AgentPipe.cs)가 `exit_accepted`를 보낸 뒤에만 [AfterReply](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs#L63)가 [종료 조건](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs#L18)을 다시 검사한다. |
| 장비·창 | 장비 표본과 수동 갱신을 구분한다. 창 조작은 열기·최소화·최대화만 허용한다. 창 상태 표본에는 인스턴스 ID를 붙이고 제품 감시를 요청한 경우에만 판정 버전과 게임 시작 지원 여부를 추가한다. |

**변경량** · 1단계 대비 `Views/MainWindow.Link.cs`는 512줄에서 25줄로 줄었다. `Link/Wpf/`에 처리기와 창·장비·직접 연결 파일 4개를 추가하고 `MainWindow.Game.cs`, `MainWindow.Software.cs`, `LinkGameWindow.cs`, `LinkSoftware.cs` 4개를 옮겼다. [판정 시험](../../../uneekor-launcher/tests/GameAvailability/GameAvailability.Tests.csproj)의 참조 2개를 갱신했다. 런처 본체의 기존 파일과 `StartSoftware`는 1단계와 같다. `f5c35d2` 대비 기존 19개 파일에 389줄 추가·175줄 삭제, 신규 30개 파일에 3,813줄 추가다.

- **명령 대조** · 1단계 Debug `pilot-fdc449f8`의 지역 함수와 2단계 Debug `pilot-4a2da3bf`의 처리기를 각각 시험 대역에 연결했다. 12개 동작과 미지원 값 1개에 인스턴스 3종, 제품 정보 유무, 관찰·실행, 제품 감시 여부, 정상·만료·취소·창 종료 중·점유·원격 종료 중을 조합했다. 1,872건의 반환 종류, Dispatcher 호출과 응답 전후 순서가 일치했다. 수락 직후 점유 변경 시 재검사와 창 종료 시 수신 취소도 확인했다. 로컬 비교 기록은 `target/refactor-019-commands/probe/`에 있다.
- **빌드와 회귀** · 격리 Debug `pilot-4a2da3bf`와 Release `pilot-7192a9ec` 모두 오류 0건, 기존과 같은 경고 8,161건이었다. Agent·VerifyShared·VerifyWpf를 별도 빌드했다. 판정·시작 검사 전후 각 243건, PC·원격 실행 대역 20건, 설정·브리지 웹 시험 50건이 통과했다.
- **공유 PC** · [로컬 절차](../legacy.md#pc-공유-wpf와-webview2-검증)의 모의 PC와 시험용 Agent로 v4 재접속, v5 종료 인스턴스 변경·결과 복구, v6 제품 조회, v7 네 제품 각 1회 실행, 잠금 응답과 파이프 단절을 확인했다. 설치본·등록·서울 v7은 유지했다. 실제 게임 실행과 Live Range는 실기에서 확인한다.
- **격리 WPF** · [WebView2 시험](../../scripts/account-qr/shared-wpf.mjs)의 `--shared-wpf --game-start`와 `--shared-wpf --auto-setup --game-start`가 모두 통과했다. [시험 프로그램](../../windows/VerifyWpf/Program.cs)의 창 관찰 때마다 프로세스 안에 같은 메인 창 한 개와 최초 Windows 핸들이 유지됐다. 트레이·열기·최소화·최대화, 재접속 뒤 같은 요청의 재실행 방지, 계정 변경, 점유·업데이트 중 종료 거절, 수락 후 종료와 재시작을 확인했다. 분리 전 서버 재접속 직후 공유 QR 대기가 한 번 만료됐고 같은 빌드 재시험은 통과했다.
- **기존 최대화 포커스 문제** · 분리 전후 Debug에서 최소화된 창에 [원격 최대화](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs)를 요청한 직후 `GetForegroundWindow()`가 런처 핸들을 반환했다. 두 빌드 모두 기존 메인 창이 전경으로 바뀌었다. [5단계 후속 수정](#원격-최대화-포커스)에서 해결했다.

## 3단계 공통 실행

**2026-12-18 · Windows x64 · 로컬 작업본 · 배포 전** · [PC](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L5125)와 [GameDay 직접 연결](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Legacy.cs#L107)·[Agent](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs#L144)가 [StartSoftwareCore](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1138)에서 장비 검사부터 실행까지 공유한다. [실행 옵션](../../../uneekor-launcher/UneekorLauncher/Software/SoftwareStartOptions.cs)에서 PC와 원격의 동작을 정하고, [Windows 생성 직전](../../../uneekor-launcher/UneekorLauncher/Common/Util.cs#L1633)에 별도로 허가를 확인한다. 호출 인자에는 토큰이 들어가므로 이 경로의 로그와 오류 보고에서 인자 원문을 제거했다.

| 진입점 | [실행 예약](../../../uneekor-launcher/UneekorLauncher/Link/LauncherActivity.cs)과 요청 범위 | 실행 동작 |
| --- | --- | --- |
| PC | 공개 `StartSoftware`가 준비부터 실행 함수 반환까지 예약한다. 기존 동반 실행을 허용한다. | 오너 토큰 갱신과 기존 사용권 검사, VIEW·AIMY 정리, Windows 생성 최대 5회, 실패 시 대체 실행, 성공 시 최소화를 유지한다. |
| GameDay 직접 연결 | 기존에는 PC와 같은 예약을 사용해 준비 도중 PC 요청을 허용했다. 이제 장비 확인부터 창 관찰 종료까지 GameDay 하나만 예약한다. PC가 먼저 준비 중이면 `simulator_busy`다. | 기존 세션과 장비를 재확인한다. 장비 설정 객체 자체가 교체돼도 현재 선택한 모델과 일련번호를 비교한다. |
| Agent v7 | 기존처럼 재조회·준비·생성·창 관찰까지 한 제품을 예약한다. PC가 같은 제품을 먼저 시작했다면 관찰만 한다. | 최초 조회의 30초 만료 시각을 고정한다. 준비 중에도 기한·계정·장비·설치 경로·점유를 다시 확인한다. 새 주 창을 확인했을 때만 웹에 한 번 알린다. |

두 원격 경로는 [지원 제품](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkSoftware.cs#L10)에 대해 현재 예약을 한 번만 사용할 수 있다. 동반 실행 인자를 받지 않는다. 기존 오너 토큰으로 사용권을 확인하고 인자 준비가 완전히 성공했을 때만 Windows 생성을 한 번 시도한다. 정리·대체 실행·최소화는 생략한다. 장비 선택과 플레이어 계정 결정은 유지했다.

**격리 시험** · [빌드](../../scripts/wpf-pilot/Build.ps1) 직후 Debug 출력 경로를 `LINK_WPF_DIR`로 지정하고 [실행 시험](../../scripts/wpf-pilot/check_starts.py)을 돌린다. [생성 대역](../../scripts/wpf-pilot/StartProbe.cs)은 Windows 생성 호출을 세며, [창 대역](../../scripts/wpf-pilot/StartWindowProbe.cs)은 실제 요청 메서드에 시험 계정·장비·시계·창 상태를 제공한다. 실계정 인증, 실제 장비 통신과 게임 실행은 포함하지 않는다.

| 검증 항목 | 결과 |
| --- | --- |
| 실행 96건 | 기존 20건 포함, 모두 통과. PC·Agent 네 제품과 PC·직접 연결 GameDay의 선후 순서 10건 모두 생성 1회. 계정·장비 변경, 기한·판정 만료, 취소, 이미 실행 중인 경우 새 생성 0회. 실패 시 PC는 Windows 호출 5회와 대체 실행 1회, 원격은 각각 1회와 0회였다. PC Refine+·VIEW 동반 실행도 확인했다. |
| 창과 알림 | Agent 네 제품 각각 새 창 확인 후 웹 알림 1회, 이미 실행·미확인 시 0회. 알림 전달이 실패해도 확인한 성공을 유지하고 재실행하지 않았다. |
| 빌드와 회귀 | Debug `pilot-386af526`와 Release `pilot-fef970a8` 모두 오류 0건, 기존 경고 8,161건. 판정·시작 전후 각 243건, 설정·브리지 웹 50건 통과. 2단계와 명령 1,872건의 응답과 처리 순서가 일치했다. 비교 기록은 `target/refactor-019-starts/probe/`에 있다. |
| [공유 PC와 WebView2](../legacy.md#pc-공유-wpf와-webview2-검증) | 시험용 Agent·VerifyShared·VerifyWpf를 빌드했다. `--game-start`로 공유 PC와 Agent·WPF의 일반 및 자동 등록을 검증했다. v4~v7 재접속과 중복 차단, 모의 실행, 다른 계정의 실행 거절, 시작 알림에 따른 화면 전환, 트레이 유지와 종료 후 재시작이 통과했다. |

**변경량** · 2단계 대비 기존 본체 `Software.cs`·`Util.cs` 2개에 59줄 추가·51줄 삭제, Link 파일 4개에 35줄 추가·13줄 삭제, 신규 공통 옵션 파일 1개에 35줄 추가다. `f5c35d2` 대비 기존 본체 19개에 408줄 추가·186줄 삭제, 신규 31개에 3,870줄 추가다. 설치본·PC 등록·서울 v7은 유지했다. 실기와 기존 최대화 포커스 문제는 별도로 남긴다.

## 4단계 판정 중복 제거

**2026-12-18 · Windows x64 · 로컬 작업본 · 배포 전** · [PC 설정](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1976)과 [제품 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs#L123)가 [미리 보기 채널 순서](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs#L111)와 [필수 업데이트 기준](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs#L135)을 공유한다.

| 조건 | 처리 |
| --- | --- |
| 버전 선택 | 베타를 끄면 정식 버전을 쓴다. 켜면 Insider는 알파부터, 일반 계정은 베타부터 확인한다. 해당 버전이 비어 있으면 다음 채널로 넘어가며 마지막은 정식이다. PC는 설치 버전의 채널 표시에 필요한 정보도 읽는다. |
| 새 버전이 있는 경우 | GameDay·AIMY는 항상 필수다. VIEW는 설치 버전이 `2026.11.20` 미만, Refine+는 `2.5.1` 미만일 때 필수다. 경계 이상과 Refine 단독은 선택이다. 최신 버전이 설치 버전과 같거나 낮으면 필수로 표시하지 않는다. |
| 버전 확인 실패 | PC는 미설치 제품까지 표시하는 기존 [IsNewVersion](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs#L563)을 사용한다. Link는 설치·배포 버전이 없거나 파싱에 실패하면 실행을 허용하지 않는다. 배포 응답 실패 또는 제품·채널 불일치도 확인 실패로 처리한다. |

**사용권 요청** · Agent v7의 [실행 전 재판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs#L88)과 [인자 준비](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L868)는 [같은 요청 함수](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs#L310)에서 오너의 런타임 토큰과 클라이언트 ID, PC 기기 코드와 컴퓨터 이름으로 `AuthLicense`를 호출한다. 인증에는 오너·선택 장비 일련번호·PC 클라이언트 ID를 사용한다. 버전과 장비를 확인하고 인자 준비 잠금을 기다리는 동안 서버에서 권한이 회수될 수 있으므로 두 시점에 각각 요청한다. 휴대폰 조회 응답도 재사용하지 않는다.

조회는 게임 권한만 판정한다. 인자 준비에서는 두 번째 응답 한 건으로 [공통 실행 권한](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L2669)과 [선택 제품 권한](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L2458)을 모두 검증한다. 두 검증의 [추가 권한 목록](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs#L38)은 커넥터와 코스도 포함한다. 통합 설치에서 Refine 단독 권한은 Refine+ 원격 실행을 허용하지 않는다. AIMY 단독 권한은 제품 검사에 통과해도 공통 실행 조건을 충족하지 못한다. PC 직접 실행의 토큰 갱신·재시도와 직접 연결 GameDay의 별도 실행 경로는 유지했다.

| 격리 검증 | 결과 |
| --- | --- |
| [빌드](../../scripts/wpf-pilot/Build.ps1)와 [판정 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs) | Debug `pilot-e7bec732`와 Release `pilot-e2dd91f2` 모두 오류 0건, 기존과 같은 경고 8,161건. 3단계 Debug 243건, 4단계 두 빌드 각 288건 통과. |
| 3단계와 4단계 비교 | 두 단계의 PC·Link 판정 코드를 각각 추출해 제품 5개, 채널 설정 4개, 설치 버전 12개, 정식·베타·알파 응답 5×10×5개를 조합했다. 60,000건에서 각 경로의 변경 전후 판정과 채널 요청 순서가 일치했다. 모의 인증 검사 31건에서 토큰·PC·장비 변경과 만료, 두 번째 요청의 실패·권한 회수 시 인자 준비 중단을 확인했다. 로컬 비교 자료는 `target/refactor-019-rules/parity/`에 있다. |
| 실행·명령·웹 | [실행 시험](../../scripts/wpf-pilot/check_starts.py) 96건, 설정·브리지 웹 시험 50건 통과. 3단계와 명령 1,872건의 응답과 처리 순서가 일치했다. 기록은 `target/refactor-019-rules/probe/`에 있다. |
| [공유 PC·Agent·WPF](../legacy.md#pc-공유-wpf와-webview2-검증) | 각 구성에서 `--game-start`와 `--auto-setup --game-start` 모두 통과. v4~v7 재접속·중복 실행 방지, 계정 변경과 권한 회수, WebView2 등록, 시작 알림과 종료 후 홈 복귀, 트레이 유지와 재시작을 확인했다. |

**변경량과 범위** · 3단계 대비 기존 본체 2개에 27줄 추가·68줄 삭제, 공통 판정 2개에 43줄 추가·18줄 삭제, 판정 시험에 38줄 추가다. `f5c35d2` 대비 기존 본체 19개에 431줄 추가·250줄 삭제, 신규 31개에 3,895줄 추가다. 실계정 사용권·실제 장비·게임 창은 실기에서 확인한다. 설치본·PC 등록·서울 v7은 변경하지 않았다.

## 5단계 본체 수정 축소

**2026-12-18 · Windows x64 · 런처 3.0 작업본 · 배포 전** · 4단계 Debug에서 설정 조회 응답을 보류하고 동일한 계정과 토큰으로 다시 로그인하자 이전 요청까지 WebView2에 전달됐다. 계정과 URL만 비교하면 두 로그인을 구분할 수 없었다.

[LinkSession](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs#L149)은 로그인·계정 변경·로그아웃·종료 때 [LinkLogin](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkLogin.cs)을 교체한다. 같은 계정의 토큰 갱신은 기존 스캔을 유지한다. [명령 처리기](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)는 창 인스턴스를 유지하면서 이전 로그인에 속한 요청을 취소한다. 종료를 수락한 뒤 로그인 세션이 바뀌면 종료를 실행하지 않는다. [설정 응답](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWebViewModel.LinkSettings.cs)은 발신 화면과 로그인 모두 유지됐을 때만 보낸다. 등록 승인으로 이미 사용한 QR에 뒤늦게 취소가 전달돼 다음 공유가 지연되던 문제도 수정했다.

| 원복 후보 | 적용 결과와 근거 |
| --- | --- |
| `App.xaml.cs`, `Models/MainModel.cs` | 원본과 일치. [창 연결](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.Link.cs#L10)에서 Agent 사용 여부와 관계없이 실제 창 종료와 앱 종료를 구독하고 먼저 발생한 시점에 해제한다. 트레이 숨김은 세션을 유지한다. [PC 새로고침](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L2456)은 현재 로그인·모델·스캔이 모두 일치할 때만 결과를 적용한다. 장비 감시 표본과 제품 조회·만료 시각도 로그인마다 분리했다. |
| `Views/TestWindow.xaml.cs` | 원본과 일치. [기존 Debug 단축키](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.xaml.cs#L129)로 창을 만들 때 [조회 버튼](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityWindow.cs)을 한 번 추가한다. |
| `Views/UpdateWindow.xaml.cs` | 유지. [파일럿 분기](../../../uneekor-launcher/UneekorLauncher/Views/UpdateWindow.xaml.cs#L727)는 일반 Debug F5에서도 정적 웹 조회를 건너뛴다. 배포 API의 반환값만 바꾸면 베타 해제 설정까지 초기화할 수 있다. [공유 PC 빌드](../../scripts/wpf-pilot/frontend.py)도 이 지점을 사용한다. |
| `WebViewModule/Module/Devices.cs`, `Update.cs` | 유지. [기존 펌웨어 실행](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Devices.cs#L1097)은 웹 응답 제한을 넘겨 계속될 수 있다. [OS 갱신](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Update.cs#L55)은 재부팅·재연결을 포함하며 [자동 라이브러리 갱신](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Update.cs#L881) 등 별도 호출도 있다. 웹 요청 한 곳으로 점유 보호를 옮기지 않았다. 장비 자체의 설치 완료 여부는 감시 시간 초과 후 보장할 수 없다. |

**변경량** · 4단계 대비 기존 본체 5개에 15줄 추가·27줄 삭제, Link와 공통 판정 파일 11개에 153줄 추가·49줄 삭제다. `f5c35d2` 대비 기존 16개에 419줄 추가·250줄 삭제, 신규 32개에 3,999줄 추가다. 위에서 유지한 3개 외의 13개는 [기존 파일 처리안](#기존-파일-19개-처리안)에 적은 창·설정 연결, 실행·센서·점유 관찰, 인증과 빌드에 사용한다.

| 격리 검증 | 결과 |
| --- | --- |
| [빌드와 실행](../../scripts/wpf-pilot/Build.ps1) | Debug `pilot-16bc75ad`와 Release `pilot-5f203492` 모두 오류 0건, 경고 8,155건. [판정 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs) 각 288건, [PC·원격 실행](../../scripts/wpf-pilot/check_starts.py) 96건 통과. |
| [세션 시험](../../scripts/wpf-pilot/SessionProbe.cs) | Debug 출력 폴더를 지정해 `python scripts/wpf-pilot/check_starts.py $env:LINK_WPF_DIR`로 실행한다. Agent 비활성·활성에서 토큰 갱신, 동일 계정 재로그인, 계정·모델·표본 교체, 늦은 로그아웃, 트레이와 실제 창 종료를 확인했다. Agent의 대기 중 장비 조회 취소, Debug 조회 버튼 1개와 기존 버튼 3개도 확인했다. |
| 직전 단계 비교 | 버전·채널 판정 60,000건과 명령 1,872건 일치. 사용권 검사 31건과 웹 시험 50건 통과. 웹 업데이트 분기를 추출해 배포 응답과 설정 저장을 대체한 Debug·Release 각 32건 통과. 로컬 자료는 `target/refactor-019-body/`에 있다. |
| [기존 설치 탐색](../../windows/Agent/LauncherDiscovery.cs)과 [재설치](../../windows/VerifySetup/Program.cs) | 4단계 Debug와 5단계 두 빌드 모두 3.0.4.0으로 탐색하고 Link 지원과 중복 경로 제외를 확인했다. 017 시험 프로그램으로 임시 폴더의 재설치·키 유지·경로 복구를 검증했다. |
| [공유 PC·Agent·WebView2](../legacy.md#pc-공유-wpf와-webview2-검증) | 세 구성의 일반·자동 등록에서 `--game-start` 통과. WPF는 4단계 시험용 Agent와 연결했다. [재로그인 시 지연 응답 폐기](../../windows/VerifyWpf/SettingsPage.cs), 판정 버전 변경, QR 승인·재등록, v4~v7 명령 복구·중복 방지, 웹 이동과 트레이·종료·재시작을 확인했다. |

설치본·PC 등록·서울 v7은 유지했다. 실제 장비·게임·Live Range는 [월요일 검수표](019-qa-prep.md#12월-21일-현장-기록)에 따라 확인한다.

## 원격 최대화 포커스

**5단계 후속** · [시험 창](../../windows/VerifyWpf/FocusCheck.cs)을 활성화한 상태에서 기존 5단계 Debug의 최소화된 런처를 최대화하자 런처가 한 번 활성화되고 전경 창이 바뀌었다. [원격 창 처리](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs)는 이제 동기 최대화 중 해당 UI 스레드에서 해당 창으로 향하는 활성화만 차단한다. 즉시 해제한 뒤 기존의 창 노출과 실제 최대화 판정을 사용한다.

일반 Debug·Release 및 월요일 검수용 Debug 각각에서 열기 → 최소화 → 최대화 → 최소화 → 열기 → 트레이에서 최대화 → 최대화 재요청을 통과했다. 같은 창 핸들을 유지했고 활성화는 각 0회였다. 이후 직접 활성화도 성공했다. 실제 Live Range에서의 포커스와 샷 수신은 미검증이다.

## 검증과 복구

- **설계 검토 시점** · 019 전달용 기존 시험 바이너리로 WPF 판정·시작 243건, 격리 웹의 실행·알림·상태·종료 관련 6개 파일 166건이 통과했다.
- **단계별 검증** · [격리 빌드](../../scripts/wpf-pilot/Build.ps1)에서 변경 소스로 다시 빌드한다. [PC 공유 시험](../legacy.md#pc-공유-wpf와-webview2-검증)의 모의 PC·Agent·WPF와 WebView2 검사를 변경 범위에 맞게 실행한다. 마지막에는 Debug·Release 빌드와 이전 Agent의 설치 탐색, 동일 PC 등록 유지, 명령 결과 복구까지 확인한다.
- **실기 재개** · 기존 등록과 실행본을 먼저 대조한다. EYE MINI CORE와 AIMY에서 PC 장비 새로고침 전 상태, 실행 화면 전환, 요청 단말 결과, 30초 이후 정상 종료와 자동 갱신을 확인한다. Live Range 포커스·샷 수신과 020 복구, 021 관찰은 [인계 순서](../handoff.md)에 따른다.
- **복구** · 실패한 변경 단위만 격리 작업본에서 제외하고 직전 통과 조합으로 재검증한다. 실행 중인 런처, 설치된 Agent, PC 등록·키와 명령 기록을 유지한다. 서버·모바일 API, 배포, 게임 업데이트·원격 종료는 이번 범위에서 제외한다. [023 독립 빌드](017-developer-tools.md#빌드와-기존-설치-호환성)는 별도 폴더에서 검증한다.
