# launcher-web과 launcher-native 연동 가이드

[연동 범위와 공동 검수표](README.md) · [첫 등록 API](../work/008-device-registration.md#첫-등록-시험-api) · [공유 메시지 타입](../../crates/protocol/src/lib.rs)

이 문서에서 **launcher-web**은 `uneekor-launcher-web`, **launcher-native**는 Windows 프로젝트 `uneekor-launcher`다. [런처 설정 시험](../../README.md#런처-설정에서-첫-pc-등록)에는 두 저장소의 변경분이 모두 필요하다. [C# 콘솔 예제](../../examples/launcher/LinkClient.cs)는 v1 통신 참고용이다.

## PC 공유 개발 기준

`shared-pc`에서는 Windows 사용자별 Agent가 서버를 담당한다. 런처는 같은 사용자 세션의 전용 Named Pipe로 연결한다. Agent의 PC 자격과 런처 로그인 토큰을 서로 전달하지 않는다. 설정의 현재 화면과 앱의 제어 권한을 구분한다.

| 런처 설정 상태 | 화면과 동작 |
| --- | --- |
| 확인 중·오류 | Agent 응답을 기다리거나 재시도한다. 조회 실패로 첫 등록 화면을 열지 않는다. |
| 미등록 | PC 이름과 최초 등록자가 Owner가 된다는 안내, 등록 QR 만들기 |
| Owner 신청 중 | 신청자의 마스킹된 식별 정보를 확인하고 PC에서 수락 또는 취소 |
| 등록됨 | PC 이름, 연결 상태, 마스킹된 Owner를 먼저 보여 준다. 등록 QR을 만들면 옆에 같은 Owner와 승인 안내를 유지한다. |
| QR 대기 | 생성한 화면에서만 이미지와 남은 시간을 표시한다. 화면 이탈·계정 변경·취소·만료 시 제거한다. |

- 런처의 **Settings → Uneekor Link**에서만 QR을 발급·표시한다. 별도 트레이 창과 Agent 자체 UI를 제공하지 않는다. WebView에서는 현재 화면과 출처를 확인한다.
- 이미 등록된 PC의 신청은 Owner 앱에서 처리한다. 런처에서 현재 사용자가 Member에 대한 승인 버튼을 볼 수 없어야 한다.
- PC 이름, 창·장비 상태, 관찰 시각만 필요한 범위로 공유한다. Agent 연결은 런처의 로그인·로그아웃 수명과 분리한다. 서버와 WPF의 직접 연결은 동시에 열지 않는다.
- 열기·최소화·최대화는 실제 창 관찰 및 잠금·점유 검사를 유지한다. Agent가 실행 파일을 시작해도 창 표시 확인 전에는 성공으로 기록하지 않는다.

웹은 종전 `advanced / linkSettings`와 화면별 `viewId`를 사용한다. `shared: true`일 때 `ownerHint`는 현재 PC의 Link Owner다. `registered`에서 `create`에 기존 PC 이름을 보낸 뒤 `pending`에서 표시한다. 첫 등록의 `claim`에서는 QR을 지우고 `applicantHint`와 **Owner로 등록** 버튼을 표시한다. 확인은 `confirm`, 취소는 `cancel`이다. `ownerUid`는 WebView 화면을 연 로그인 세션 확인용이다. 서버의 Owner를 지정하는 입력으로 사용하지 않는다.

## 배포된 Windows 시험 빌드

이하의 트레이 QR, 런처 직접 연결과 로그인 일치 조건은 기존 `first-pc` 경로에만 해당한다.

[실행 안내](pilot.md)에 따라 개발 서버와 일반 Debug F5 또는 프론트 개발자용 ZIP을 실행한다. 서울 시험은 원점 지문과 Windows 인증서 검증을 사용한다. PC 전용 시험 세션을 최초 오너에 연결하며, Link 요청에는 별도 시험 자격만 보낸다. WSS와 HTTPS 모두 `/pilot`을 사용한다. 아래 로컬 CA 시험은 별도 모드다.

버전 4는 창 열기·최소화·최대화, `launcher.status`와 `device.status`를 제공한다. 창은 실제 WPF와 Windows 상태를 대조한다. 장비 자동 조회와 별도로 창 상태를 1초 간격으로 확인해 변경 시와 10초마다 전달한다. GameDay 명령은 비활성화했다.

## 설정 화면과 네이티브 연동

| 담당 | 동작 |
| --- | --- |
| launcher-web | `/settings/link/`에서 PC 이름을 입력받고 QR 이미지, 남은 시간, 등록 및 연결 상태를 표시한다. `src/queries/settings/native/link-settings.ts`에서 WebView2 브리지를 호출한다. |
| launcher-native | `ViewModels/MainWebViewModel.cs`에서 런처 웹 출처와 현재 오너를 확인한다. `Link/FirstPcSession.cs`가 웹과 트레이의 발급 요청을 한 번에 하나씩 처리한다. Link 서버 통신과 기기 자격 저장을 담당한다. |

오너 설정에서 `getLauncherInfo`의 `linkSettingsEnabled`가 참이면 기기 다음에 **Uneekor Link**를 표시한다. 개발 서버는 미지원 환경에서도 메뉴와 안내를 보여 준다. 게스트 및 소프트웨어 실행 중에는 숨긴다.

웹은 `advanced / linkSettings`에 `ownerUid`, 화면마다 새로 만든 `viewId`, `operation`을 보낸다. 로그인 토큰, PC 자격, 등록 문자열을 이 메시지에 넣지 않는다.

1. `create`에 `name`을 함께 보낸다. 성공은 발급 요청 접수를 의미한다. 네이티브가 Link 서버에서 받은 문자열로 PNG를 만든다.
2. `status`는 네이티브의 메모리를 조회한다. 준비 및 승인 대기 중에는 1초마다 조회한다. `pending`인 동안 발급한 화면에만 `qrPng`(Base64)와 `expiresAtMs`를 보낸다. 다른 화면에는 `busy`를 반환한다. QR 이미지는 로그·스크린샷에 남기지 않는다.
3. 휴대폰이 Link 서버에 직접 미리보기와 확정을 요청한다. 네이티브는 3초마다 서버에 등록 여부를 확인한다. 웹은 `registered`일 때 QR을 지우고 PC 이름과 `online`을 표시한다. 등록 후 웹의 연결 상태 조회 간격은 5초다.
4. 웹에서 취소하거나 화면을 나가면 `cancel`을 보낸다. 다른 화면에서 발급한 QR이나 이미 확정된 등록에는 영향을 주지 않는다. 기존 트레이 메뉴와 `openLinkSettings`는 별도 등록 창을 열 때 사용한다.

## WPF 통합 순서

경로는 `uneekor-launcher/UneekorLauncher/` 기준이다. 아래 표는 시험 구현을 제품에 반영할 때 확인할 항목이다.

| 순서와 코드 | 런처에서 보장할 동작 |
| --- | --- |
| 1. `ViewModels/MainWebViewModel.cs`, `Network/WebApiNew.cs`, `Link/LinkSession.cs` | 오너 로그인 성공 후 연결을 하나만 시작한다. 토큰 갱신과 오너 전환 시 앞선 세션을 정리한다. 트레이에서는 연결을 유지한다. `ViewModels/MainViewModel.cs`와 `App.xaml.cs`에서 로그아웃·종료 시 예약한 UI 처리, 재접속과 장비 관찰을 중단한다. |
| 2. `Link/FirstPc.cs`, `Link/FirstPcSession.cs`, `Link/FirstPcWindow.cs` | 저장 자격으로 등록을 먼저 조회한다. 미등록 사용자가 발급을 선택하면 `POST /v1/first-pc`로 QR과 `agent_token`을 받는다. PC 자격을 Windows 사용자 DPAPI로 서버·오너별로 보관한 뒤 QR만 표시한다. |
| 3. `Link/LinkClient.cs` | `/v1/first-pc/status`에서 PC ID를 확인한 뒤 런처가 `WSS /v1/agent`로 접속한다. 업그레이드 시 `Authorization: Bearer <agent_token>`, `Client-Id`, `Link-Account-Token`에 각각 PC 자격, 런처 클라이언트 ID, 오너 로그인 토큰을 사용한다. |
| 4. `Link/Journal.cs`, `Views/MainWindow.Link.cs` | 현재 세션에서 허가받은 ID에 한해 창을 조작한다. UI 처리 후 실제 창 상태를 관찰하고 결과를 보관한다. |
| 5. `Link/MonitorSource.cs`, `Views/MainWindow.Link.cs` | 지원 빌드에서 선택 장비의 상태와 관찰 시각을 보낸다. 모델별 신호가 실제 연결·해제를 뜻하는지 실기로 확인한다. |

등록 QR은 5분간 유효하다. 창 닫기·오너 변경 시 발급한 로그인으로 `/v1/first-pc/cancel`을 시도한다. 취소 요청이 실패하면 만료 전까지 유효할 수 있다. 닫는 사이 확정됐을 수 있어 보관한 자격으로 다시 조회한다. 인증 오류가 발생하면 재접속을 멈추고 재로그인을 안내한다. 첫 등록 모드에서는 저장 자격을 유지한다.

## 창 제어와 결과

1. [명령 프레임 순서](../api/websocket.md#명령-한-건의-왕복)를 따른다. `offer`에는 `received`로 응답하고 동일한 `command_id`의 `start`를 기다린다. 실행 전에 ID를 저널에 기록한다. UI 조작 직전에 취소 여부, 오너, `start_by_ms`와 `remaining_ms`를 다시 확인한다.
2. Windows 잠금은 `session_locked`다. 창을 바꿔야 할 때 Live Range 등 사용 중이면 `simulator_busy`, 점유를 알 수 없으면 `occupancy_unknown`으로 조작을 막는다. 이미 목표 상태면 포커스를 옮기지 않는다.
3. `launcher.open`은 실제 창이 노출되고 최소화가 해제돼야 `window_visible`이다. 최소화와 최대화는 프로세스를 유지하고 각각 `window_minimized`, `window_maximized`를 관찰한다. [동작별 허용 결과](../work/010-launcher-controls.md#명령과-결과)를 확인한다.
4. 결과를 저장한 뒤 `finished`를 보낸다. `result_ack` 전 단절되면 재접속 후 저장한 결과만 재전송한다. 같은 ID는 다시 실행하지 않는다.

예를 들어 아래 프레임을 받으면 Link는 앱에 같은 ID의 `succeeded / window_visible`과 PC 관찰 시각을 전달한다. 시각은 Unix 밀리초다.

```json
{"type":"finished","command_id":"00000000-0000-4000-8000-000000000001","result":{"kind":"window_visible","observed_at_ms":1800000001000}}
```

## 장비 상태 확장

현재 개발 코드에서 `hello`의 `mode`는 `launcher`다. v1은 열기, v2는 창 제어·장비 수동 조회·GameDay 명령, v3는 v2에 장비 상태 자동 전달을 추가한다. 로컬 Debug에서 `UNEEKOR_LINK_CONTROLS=1`이고 `MonitorSource`를 제공하면 v3로 접속한다. 지원하지 않는 서버에 v3를 보내면 연결이 종료된다.

```json
{"type":"monitor_status","state":"reachable","observed_at_ms":1800000001500}
```

접속 직후와 변경 시 상태를 보내고 같은 상태도 주기적으로 갱신한다. 서버는 관찰 후 30초가 지나거나 세션이 끝나면 해당 값을 비운다. `monitor_status`는 명령 결과나 하트비트를 대신하지 않는다. 수동 `device.status`도 같은 관찰 경로를 사용하며 명령 ID에 대한 결과는 따로 보낸다.

| 시험 코드의 근거 | 런처 개발자가 확인할 질문 |
| --- | --- |
| EYE XO PRO MAX·YT의 `WebViewModule/Module/AppInterfaceClient.cs` | 오너·모델·선택 장비가 일치하는 연결 완료와 해제 신호를 구분할 수 있는가? |
| `Interface/ThirdPartyConnector/CreatorLaunchMonitor.cs`의 기존 센서 관찰 | 선택 모델과 식별자가 일치하고 연결 관찰이 최신인가? 장비를 교체하거나 센서가 중단됐을 때 옛 값이 사라지는가? |
| EYE MINI 브로드캐스트, 기타 모델의 좌우 타석 응답 | 실제 연결을 확인할 근거가 부족할 때 `reachable / unreachable` 또는 `unknown`으로 남기는가? |

선택 장비의 일련번호와 IP는 PC 안에서만 다룬다. 조회 때문에 장비 선택·연결이나 네트워크 설정을 바꾸지 않는다. [앱 표시 기준](mobile.md#화면-개발용-예시)에 맞춰 장비 응답, 연결, 게임 실행 가능 여부를 구분한다.

## 시험 빌드와 인계

1. [빌드 주의사항](../work/006-wpf-integration.md#새-대화에서-시작할-곳)을 먼저 확인한다. 기존 런처 빌드 이벤트가 출력 폴더와 실행 프로세스에 영향을 줄 수 있다. [WPF 자동 시험](../../README.md#wpf-첫-등록-자동-시험)은 WPF의 Link 소스와 모의 콜백을 사용한다.
2. [실계정 로컬 시험](../../README.md#wpf-실계정-첫-등록-시험)에서 TypeScript 시험 클라이언트가 런처 설정의 등록 QR을 읽는다. 트레이 등록 창이 열려 있으면 해당 창만 검사한다. 현재 첫 등록은 Debug에서만 동작한다. 로컬 HTTPS 주소와 전용 CA는 시험 프로세스에만 설정한다.
3. 프론트는 같은 PC의 `uneekor-launcher-web`에서 `pnpm dev`로 실행한다. `http://localhost:3004`가 준비되면 Debug 런처를 열고 오너로 로그인해 Settings → Uneekor Link로 이동한다. [외부 시험](../work/011-internal-handoff.md#런처-빌드와-모바일-연동-전-인계)에서는 런처와 앱이 공인 인증서를 검증하고 고정 HTTPS 주소로 Link API에 접속해야 한다. 개발 서버는 PC에서만 사용한다.
4. Link 담당자는 **시험 빌드·지원 버전·설정 진입 방법·검증한 장비 모델·미검증 항목**을 공유한다. 모바일 담당자와 [공동 검수표](README.md#공동-검수표)를 대조한다. 잠금·Live Range 실기와 실제 GameDay 실행은 별도로 기록한다.
