# 010 런처 창 제어와 장비 상태

[서울 시험 서버와 v4 런처](011-internal-handoff.md#서울-시험-서버와-런처-v4)에서는 창 제어와 창·장비 상태를 제공하고 GameDay를 제외했다. 아래 v2·v3 설명은 로컬 호환 시험 기준이다.

2026-12-16 · Link와 WPF Debug 장비 상태 전달 구현 · 모의 연결·해제와 실제 EYE MINI CORE 선택 환경의 네트워크 응답 검증 완료 · 센서 실기와 배포 전

모바일이 명령을 제출할 수 있다고 가정하고 [PC 시험 화면](../legacy.md#런처-창과-장비-상태-시험)에서 같은 경로를 호출한다. 런처를 끄고 켠다는 요청은 창 최소화·최대화로 정리했다. 프로세스는 유지한다. 모바일 앱과 휴대폰 시험 화면, 배포본, AWS는 변경하지 않았다. 잠금 정책과 Live Range 실기는 보류한다.

## 명령과 결과

[실행기 연결](004-launcher-direct.md#기기-등록과-인증)의 인증·명령 허가·저널·결과 확인을 그대로 사용한다. [첫 등록 모드](008-device-registration.md#첫-등록-시험-api)에서는 앱 로그인과 제어 기기 자격을 함께 검사하고 실행 허가 전에 양쪽 로그인을 재확인한다. 로컬 코드 등록 모드는 모의 계정이다.

로컬 Debug 런처에서 `UNEEKOR_LINK_CONTROLS=1`이고 [장비 관찰 모듈](../../../uneekor-launcher/UneekorLauncher/Link/MonitorSource.cs)이 연결되면 `{"type":"hello","version":3,"mode":"launcher"}`로 접속한다. [서버](../../crates/server/src/sockets.rs)는 버전 1의 `launcher.open`과 버전 2의 기존 명령을 계속 받는다. 버전 3은 같은 명령과 장비 상태 프레임을 지원한다. 버전 2·3의 모의 실행기와 미지원 버전은 거절한다. 서버를 먼저 갱신한다. 이전 서버는 버전 3 연결을 종료한다.

| 동작 | [런처 관찰](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs)과 [결과](../../crates/protocol/src/lib.rs) |
| --- | --- |
| `launcher.open` | 기존 `window_visible`을 유지한다. |
| `launcher.minimize`, `launcher.maximize` | WPF와 Windows의 최소화·최대화 상태를 함께 확인한다. `window_minimized`, `window_maximized` 또는 `window_state_unconfirmed`를 반환한다. |
| `device.status` | `device_not_configured` 미선택, `device_reachable` 응답, `device_unreachable` 무응답, 버전 3의 `device_connected` 연결 확인과 `device_disconnected` 해제 확인은 관찰 시각과 함께 성공한다. 판정 실패는 `failed / device_status_unknown`이다. |
| `gameday.status` | 설치 위치의 실행 파일과 현재 세션의 게임 프로세스·창을 확인한다. `gameday_not_installed`, `gameday_stopped`, `gameday_running`, `gameday_unconfirmed`를 구분한다. |
| `gameday.start` | 이미 실행 중이면 그대로 성공한다. 점유·장비를 확인하고 [기존 실행 경로](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)에서 업데이트·라이선스·실행 직전 허가를 확인한다. 실제 게임 창을 확인해야 성공한다. 미선택·무응답·미설치, `gameday_license_unverified`, `gameday_update_required`, `gameday_start_failed`는 실패다. 결과가 불분명하면 `unknown`으로 기록한다. |

예를 들어 앱은 아래 본문을 `POST /v1/commands`에 보낸다. 계정 모드는 Bearer와 `Client-Id`, 첫 등록 모드는 추가로 `Link-Controller-Token`이 필요하다.

```json
{"device_id":"<등록 PC ID>","action":"device.status","args":{},"request_key":"<새 UUID>"}
```

HTTP 202의 `id`를 [앱 구독](../../packages/mobile-client/src/index.ts)의 `recent_commands`나 `GET /v1/commands/{id}`에서 찾는다. 예를 들어 `state=succeeded`, `outcome=device_not_configured`이면 미선택이라는 사실을 확인했다. 같은 상황에서 게임 실행은 `failed`다.

동일 요청 키는 기존 결과를 복원한다. 키가 같고 대상·동작이 다르면 `409 request_key_conflict`다. 한 PC에 동일 동작이 진행 중이면 합치고 다른 동작은 키를 소비하지 않고 `409 command_in_progress`로 거절한다. 지원하지 않는 동작은 `409 unsupported_action`, 정의되지 않은 동작이나 추가 인자는 422다. 원복 시 시험 변수를 제거하고 시험 프로세스를 닫는다. 구버전 서버로 돌아갈 때 새 명령이 기록된 DB와 이전 DB를 섞지 않는다.

## 장비 연결 상태 전달

`devices[].online`은 PC의 Link 연결이고 `devices[].monitor`는 해당 런처에서 선택한 장비 한 대의 최신 관찰이다. [앱 호출 예시와 표시 기준](../legacy.md#앱에서-장비-상태-받기)에 조회·구독·수동 새로고침과 오류 처리를 정리했다.

[런처](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Monitor.cs)는 [장비 선택](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)에 쓰는 설정에서 모델과 일련번호를 읽는다. 선택이 없으면 `not_configured`, 소유자·잠금·식별자·관찰 근거를 확인할 수 없으면 `unknown`이다. 조회를 위해 센서를 열거나 설정을 변경하지 않는다. [기존 GameDay 실행 전 검사](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Devices.cs)는 유지한다.

| 모델 | 연결·해제 판정 | 연결 근거가 없을 때 |
| --- | --- | --- |
| EYE XO PRO MAX, YT | [AppInterfaceClient](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/AppInterfaceClient.cs)의 오너·mDNS 모델·일련번호와 현재 클라이언트 식별자를 대조한다. 인증·구독 준비가 끝난 연결과 그 뒤의 단절·종료를 구분한다. | 첫 연결 대기, 다른 장비 또는 다른 오너이면 `unknown` |
| EYE MINI | [기존 센서 루프](../../../uneekor-launcher/UneekorLauncher/Interface/ThirdPartyConnector/CreatorLaunchMonitor.cs)가 읽은 일련번호와 JSON 장비 상태, 재연결 단계로 전환한 단절을 사용한다. | 선택한 일련번호의 브로드캐스트만 최대 2초간 수신한다. |
| QED, EYE XO, EYE XO2, EYE MINI LITE, EYE MINI CORE, EYE XR | 일반·이중 콜백 루프에서 읽은 모델·바코드와 정상 센서 상태 또는 연속 단절 판정을 사용한다. | 타석 양쪽의 기존 고정 주소에 한 번씩 응답을 확인한다. 다른 장비가 응답할 수 있다. |

센서 루프가 실행 중일 때 일련번호가 다르거나 정상 신호가 3초 넘게 갱신되지 않으면 `unknown`이다. 센서 루프가 없는 상태에서 확인한 네트워크 응답은 `reachable`, 무응답은 `unreachable`로만 전달한다. 응답 확인 중 선택이 바뀌면 기존 응답을 버린다. `connected`도 샷 준비나 라이선스 확인을 뜻하지 않는다.

### 전달과 만료

1. [LinkClient](../../../uneekor-launcher/UneekorLauncher/Link/LinkClient.cs)는 접속 직후 관찰을 시작한다. 매초 선택과 연결 근거를 비교하고 바뀌면 전송한다. 같아도 10초 뒤 다시 확인한다. 네트워크 확인 시간은 별도다. 짧은 전환은 두 표본 사이에 지나갈 수 있다.
2. 인증된 `/v1/agent`에서 `{"type":"monitor_status","state":"connected","observed_at_ms":1797384974220}`처럼 전송한다. 모델·일련번호·IP는 보내지 않는다. [서버](../../crates/server/src/sockets.rs)는 소켓에 연결된 오너·PC·세션을 사용하며 이전 시각, 중복, 30초 이상 지난 표본, 서버보다 5초 넘게 미래인 표본은 무시한다. 시험 PC와 서버의 시계를 맞춘다.
3. 상태는 세션 메모리에만 보관한다. 관찰 후 30초부터 조회값은 `null`이고 1초 주기 정리 때 앱 구독에도 만료가 전달된다. 오프라인, 로그아웃에 따른 소켓 종료, 재접속, 서버 재시작 때 이전 표본을 복원하지 않는다. 상태 프레임은 하트비트와 로그인 재확인을 대체하지 않는다.
4. 수동 `device.status`는 기존 시작 허가와 세션 검사를 거쳐 같은 관찰을 즉시 수행한다. 최신 상태와 별도로 명령 결과를 저장한다. 같은 요청 키 재시도와 이전 저널의 `finished` 재전송은 최신 상태에 영향을 주지 않는다. [앱 구독](../../packages/mobile-client/src/index.ts)은 수신이 40초간 멈추면 재접속을 시작한다.

### 모바일 연동 전 확인 항목

1. [로컬 시험](../legacy.md#런처-창과-장비-상태-시험)에서 정상 오너로 로그인하고 장비 선택 전후의 최초 조회와 구독을 대조한다. EYE MINI CORE부터 확인한다. 네트워크 응답만 있을 때는 `connected`가 나오면 안 된다.
2. 별도 시험 장비에서 기존 런처의 센서 사용 기능을 연다. 센서 루프가 작동하는 동안 실제 연결·통신 단절·복구를 일으키고 수동 명령 없이 `connected → disconnected → connected`가 전달되는지 기록한다. 사용 기능을 닫아 센서 루프 자체가 끝나면 네트워크 응답만 남을 수 있다. mDNS 모델은 인증된 클라이언트의 연결·해제와 대조한다.
3. 장비 교체 시 다른 장비의 신호가 연결로 표시되지 않는지 확인한다. 재구독 직후 최신 상태, 수동 새로고침의 명령 ID와 관찰 시각, 오프라인·만료·로그아웃·오너 변경 후 표시를 함께 확인한다. 이전 세션의 명령 결과로 현재 상태를 복원하지 않는다.
4. 모델, 런처 빌드, 실제 관찰 시각과 구독 결과를 남긴다. 식별자와 IP는 기록하지 않는다. 실제 RN 앱 검수는 앱 담당자가 별도로 진행한다.

## 검증 결과

### 버전 3 장비 상태

2026-12-16 · Windows x64, Link `12081c5`, 런처 `f5c35d2`의 작업 트리. [격리 빌드](006-wpf-integration.md#새-대화에서-시작할-곳)는 빌드 전후 이벤트를 제외하고 기존 로컬 참조 DLL을 사용했다. 일반 진입점의 x64 Debug 빌드는 오류 0개, 경고 9,208개, DLL SHA-256은 `0DA79C1D653286B527BA23B0C382EA408C3F937C0E5F3EF1F721DE1F870C41E8`이다. 실행 중인 일반 Debug 프로세스와 EXE·DLL 해시는 유지했다.

| 검증 | 결과 |
| --- | --- |
| 프로토콜·서버 | Rust 16건, 형식 검사와 Clippy 통과. 상태 프레임에 장비 식별자나 IP가 추가되면 거부한다. 만료 경계, 현재 소켓과 이전 소켓 구분, 동일·과거 시각 무시, 오너별 변경 알림을 확인했다. |
| [앱 클라이언트](../../packages/mobile-client/src/index.ts)와 [시험 화면](../../scripts/console/console.js) | TypeScript strict와 Node 81건 통과. 별도 브라우저에서 6개 상태, 만료와 구독 단절 후 표시 제거, 명령 이력 분리, 기존 버튼과 재시도를 확인했다. |
| [모의 WSS 런처](../../scripts/account-qr/first-pc.mjs) | 최초 HTTP 조회·구독, 수동 명령 없는 연결·해제, 재구독, 온라인 중 만료, 다른 계정 격리, 로그아웃, 재접속 후 과거 명령 보고를 확인했다. 버전 2의 상태 프레임 거절과 버전 1 C# 예제의 명령·저널 복구도 통과했다. |
| [WPF 자동 시험](../../scripts/wpf-first-pc/Program.cs) | Windows 사용자 환경에서 모의 센서 바코드·모델 대조, 오래된 신호, 응답 대기 중 장비 교체·잠금, 미선택·연결·해제·교체 자동 전달, 로그인 갱신 후 재관찰과 수동 명령 시각 일치를 확인했다. |
| 격리 WPF의 모의 신호 | 별도 시험 진입점에서 mDNS 2종의 준비 전·이전 클라이언트 알림·오너 및 식별자 불일치·연결·단절·재연결·종료를 확인했다. 센서 루프 7종의 모델 매핑과 연결·해제·확인 불가·취소 후 무효화를 대조했다. 장비 통신은 모의 상태다. |
| EYE MINI CORE 선택 환경 | 10:42 KST · 별도 WPF 시험 진입점에서 모의 오너와 실제 Windows 선택 설정, 로컬 TLS, TypeScript 클라이언트를 사용했다. 최초 조회와 구독은 `reachable`로 일치했고 약 11초 뒤 자동 갱신됐다. 수동 명령 `37f0d290-c318-4f3c-95fd-47d9d9bd5f24`는 `succeeded / device_reachable`, 관찰 시각 `1797385353222`였다. 같은 키 재요청, 모의 오너 제거 후 `unknown`, PC 오프라인 후 `null`을 확인했다. |

격리 런처에서 센서를 새로 열지 않았다. EYE MINI CORE를 포함한 모든 모델의 실제 센서 연결·해제와 RN 앱은 미검증이다. 장비 상태로 GameDay 실행 가능 여부를 판정하지 않는다. 배포하지 않았다.

### 버전 2 창 제어와 장비 미선택

Windows x64, Link `12081c5`, 런처 `f5c35d2`의 작업 트리. [격리 빌드](006-wpf-integration.md#새-대화에서-시작할-곳)에서 x64 Debug 오류 0개, 경고 8,151개다. 일반 진입점의 격리 DLL SHA-256은 `71C6DF1A9897ABAD49F537B4445D8AF9D6C458C51AC395B04C401589B5B97CBB`다. 기존 Debug 런처는 자동 승인 검토에서 정상 종료가 거절돼 계속 실행한 상태로 두었다.

- Rust 14건, TypeScript strict, Node 80건, 모의 실행기·버전 1 C# 복구·첫 등록 검사를 통과했다. 일반 사용자 환경의 [WPF 자동 시험](../../scripts/wpf-first-pc/Program.cs)은 모의 결과 7건을 검증했다. 별도 브라우저 시험에서 버튼 표시, 요청 키·동작 유지와 실행 취소를 확인했다.
- 10:07 KST · 별도 시험 진입점에서 실제 WPF 메인 창과 Link 통신을 사용했다. 오너와 로컬 장비 서버는 모의 상태다. Windows 설정의 선택 모델과 일련번호는 모두 비어 있었다. 게임 실행은 장비 확인 단계에서 중단됐다. 일반 로그인 상태의 장비 연결·해제와 라이선스를 포함한 실제 게임 시작은 미검증이다.

| 요청 | 명령 ID | 관찰 결과 |
| --- | --- | --- |
| 최소화 | `1b3095c0-b624-4e66-a002-c82305768daf` | `window_minimized`, Windows 최소화 확인 |
| 최대화 | `4ed5a2f2-f911-4b22-9205-38af4e2af77b` | `window_maximized`, Windows 최대화 확인 |
| 장비 | `dc5d4d8c-1a5f-451e-80bd-4408266485bc` | `device_not_configured` |
| 게임 상태 | `45712deb-eac8-4a2e-8195-b3e9c5d1d368` | `gameday_stopped` |
| 게임 시작 | `e7fcdc51-de75-4605-9b38-57f40e65892e` | `failed / device_not_configured` |
| 창 열기 | `a029a84a-9375-4f53-8c3b-342645749ba0` | `window_visible` |

구독·같은 키 재요청·저널 6건이 일치했다. 이전 오너·기한 만료·점유 시 미조작을 확인했다. 첫 회차의 13번째 요청은 요청량 제한 429였다. 재시험에서 제한 창 이후 별도 시험 창의 종료와 `409 device_offline`을 확인했다. 임시 등록·자격·저널·인증서를 정리했다.
