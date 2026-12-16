# WebSocket 메시지

모바일은 계정별 스냅샷을 구독한다. PC에서는 공유 모드의 Windows Agent 또는 기존 모드의 런처가 명령 결과를 보고한다. 두 소켓은 인증 시점과 메시지 방향이 다르다. 명령 요청은 [HTTP API](openapi.yaml)로만 보낸다.

| 연결 주체 | 경로 | 인증 |
| --- | --- | --- |
| 모바일 앱 | `WSS /v1/app/events` | 연결 직후 첫 `subscribe` 프레임에 로그인 정보 |
| PC Agent 또는 런처 | `WSS /v1/agent` | PC 전용 Bearer. first-pc에서만 런처 오너 정보 추가 |

첫 프레임은 연결 후 5초 안에 UTF-8 JSON 텍스트로 보낸다. 클라이언트에서 서버로 보내는 메시지는 4 KiB 이하로 제한된다. 아래 주소와 토큰은 형식 예시다. 실제 시각은 Unix 밀리초를 사용한다.

## PC 공유 모드

- `shared-pc`의 Agent는 `Authorization: Bearer <agent_token>`만 사용하고 `hello`의 버전은 4, 모드는 `launcher`다. 로그인 계정을 교체해도 이 연결을 유지한다. PC가 온라인이어도 런처 창이 열렸다는 뜻은 아니다.
- 앱의 스냅샷에는 PC별 `role`, `owner_hint`와 최상위 `access` 배열이 추가된다. 승인·회수 직후 새 목록으로 교체한다. 대기 요청은 제어 가능한 PC에 포함하지 않는다. 권한을 잃으면 해당 PC의 기존 명령도 조회할 수 없다.
- 명령을 제안한 뒤 `received`를 받으면 앱 로그인과 단말, 대상 PC 권한을 다시 확인한 후 `start`를 보낸다. 런처에 로그인한 계정 정보는 이 과정에 사용하지 않는다.

## 모바일 앱 구독

앱에서 `createLinkClient(origin, getLogin).subscribe(onSnapshot, onState)`를 호출하면 클라이언트가 접속과 첫 메시지를 처리한다. 직접 구현할 경우 `wss://link.example.invalid/v1/app/events`에 연결하고 아래 프레임을 보낸다. development에서는 앱용 시험 토큰만 넣고 `client_id`를 생략한다.

```json
{"type":"subscribe","access_token":"<app-access-token>","client_id":"<app-client-id>"}
```

서버가 구독을 등록한 뒤 현재 계정의 전체 `Snapshot`을 보낸다. 응답 구조는 `GET /v1/devices`와 같다. `type`으로 감싸지 않는다. 변경될 때마다 목록을 교체한다. 다음은 첫 명령을 보내기 전의 예시다.

```json
{
  "devices": [{
    "id": "00000000-0000-4000-8000-000000000002",
    "name": "연습실 PC",
    "online": true,
    "mode": "launcher",
    "last_seen_ms": 1800000000000,
    "supported_actions": ["launcher.open", "launcher.minimize", "launcher.maximize", "launcher.status", "device.status"],
    "launcher": {"state":"tray","observed_at_ms":1800000000000},
    "monitor": null
  }],
  "recent_commands": []
}
```

- 서버는 약 30초마다 로그인을 다시 확인하고 전체 목록을 보낸다. 인증이 만료되면 소켓이 종료된다. TypeScript 클라이언트는 40초간 수신이 없을 때도 재접속한다. 재시도 간격은 0.5초부터 최대 10초까지 늘어난다.
- `POST /v1/commands`가 반환한 `id`로 `recent_commands`를 찾는다. 이미 결과가 와 있을 수 있다. 최근 20건에서 빠졌으면 `GET /v1/commands/{id}`로 조회한다. [모바일 예시](../integration/mobile.md#화면-개발용-예시)에서 창 표시 결과를 확인할 수 있다.
- 소켓이 끊기면 현재 연결 표시를 지운다. 화면 이탈·백그라운드·로그아웃 시 구독 해제 함수를 호출한다. 복귀 후 새로 받은 첫 스냅샷을 사용한다.

## 런처 접속

`wss://link.example.invalid/v1/agent`에 연결한다. first-pc에서는 업그레이드 시 아래 세 헤더가 필요하다. account는 PC의 Bearer만, development는 실행기 전용 시험 Bearer만 사용한다.

```http
Authorization: Bearer <agent_token>
Client-Id: <launcher-client-id>
Link-Account-Token: <launcher-access-token>
```

기기 자격과 오너를 확인한 뒤 PC마다 한 연결만 유지한다. 첫 프레임은 `hello`다. 별도 성공 프레임은 없다. 등록 때와 다른 mode, 미지원 버전, 중복 연결 또는 잘못된 프레임이면 서버가 소켓을 닫는다.

```json
{"type":"hello","version":4,"mode":"launcher"}
```

| 버전 | mode | 지원 내용 |
| --- | --- | --- |
| 1 | launcher, simulator | `launcher.open` |
| 2 | launcher | 열기, 최소화, 최대화, 장비 조회, GameDay 상태 및 시작 |
| 3 | launcher | 버전 2 명령과 `monitor_status` 자동 전달 |
| 4 | launcher | `launcher.open`, `launcher.minimize`, `launcher.maximize`, `launcher.status`, `device.status`와 창·장비 상태 자동 전달. GameDay 제외 |

서울 시험 서버에서는 HTTPS와 WSS 경로 앞에 `/pilot`을 붙인다. 버전 1과 4를 허용한다. 버전 4의 창 상태 프레임은 `{"type":"launcher_status","state":"tray","observed_at_ms":1800000000000}` 형식이다. 창 상태는 `normal`, `minimized`, `maximized`, `tray`, `unknown` 중 하나다. 변화 시와 10초마다 전달한다. 구독과 HTTP의 `devices[].launcher`와 `devices[].monitor`는 각각 30초 동안 갱신되지 않거나 연결이 종료되면 `null`이 된다. `launcher.status`는 창을 변경하지 않고 현재 상태를 다시 읽는다.

런처는 20초마다 `{"type":"heartbeat"}`를 보내고 `{"type":"heartbeat_ack"}`를 받는다. first-pc에서는 하트비트 때 오너 로그인을 재검증한다. 소켓 종료를 확인하거나 유효한 활동이 60초간 없으면 PC가 오프라인이 된다. 장비 상태 전송만으로는 연결이 유지되지 않는다.

## 명령 한 건의 왕복

예시는 `launcher.open` 한 건이다. 각 줄은 독립된 프레임이다. 런처는 같은 연결에서 수신한 제안과 시작 허가의 ID가 일치할 때만 실행한다.

| 순서 | 보낸 쪽 | 받는 쪽의 처리 |
| --- | --- | --- |
| `offer` | Link | 런처가 명령 ID와 동작, 제안 수신 시점을 기억한다. |
| `received` | 런처 | Link가 시작 기한과 권한을 확인한다. first-pc에서는 양쪽 로그인과 등록을 다시 대조한다. |
| `start` | Link | 런처가 실행 전 ID를 저널에 기록한다. 조작 직전 절대 기한과 제안 후 경과 시간을 모두 확인한다. |
| `started` | 런처 | 서버가 시작 사실을 기록한다. |
| `finished` | 런처 | 실제 관찰을 로컬에 저장한 후 전송한다. 서버는 허용된 결과를 저장한다. |
| `result_ack` | Link | 런처가 재전송 대기만 해제한다. 중복 실행 방지 기록은 유지한다. |

```jsonl
{"type":"offer","command_id":"00000000-0000-4000-8000-000000000001","action":"launcher.open"}
{"type":"received","command_id":"00000000-0000-4000-8000-000000000001"}
{"type":"start","command_id":"00000000-0000-4000-8000-000000000001","start_by_ms":1800000030000,"remaining_ms":29500}
{"type":"started","command_id":"00000000-0000-4000-8000-000000000001"}
{"type":"finished","command_id":"00000000-0000-4000-8000-000000000001","result":{"kind":"window_visible","observed_at_ms":1800000001000}}
{"type":"result_ack","command_id":"00000000-0000-4000-8000-000000000001"}
```

시작 기한은 접수 후 30초다. 허가 전 단절은 `failed / disconnected_before_start`, 기한 경과는 `expired / start_deadline_elapsed`다. 허가 후 단절되거나 90초간 결과가 없으면 `unknown / interrupted`가 된다. 재접속하면 `hello` 이후 미확인 결과를 같은 ID로 재전송한다. 실행하지 않았다는 보장이 없으므로 같은 ID를 다시 실행하지 않는다.

## 장비 상태 전달

v3 런처는 접속 직후, 선택이나 상태가 변경될 때, 그리고 같은 상태도 약 10초 간격으로 새로 관찰해 전송한다. 장비 일련번호·모델·IP는 넣지 않는다. 명령 ID나 수신 확인이 없는 독립 메시지다.

```json
{"type":"monitor_status","state":"reachable","observed_at_ms":1800000001500}
```

| `monitor.state` | 앱 표시 |
| --- | --- |
| `connected` / `disconnected` | 선택한 장비의 연결 / 해제 확인 |
| `reachable` / `unreachable` | 네트워크 응답 / 무응답. 연결과 샷 준비 여부는 미확인 |
| `not_configured` / `unknown` | 장비 미선택 / 판정 불가 |

서버는 같은 세션의 중복·과거 관찰, 30초 이상 지난 값과 서버보다 5초 넘게 미래인 값을 무시한다. 세션이 종료되거나 관찰 후 30초가 지나면 `monitor` 전체가 `null`이 된다. 수동 새로고침은 `device.status` 명령이다. 이전 명령의 `finished`가 늦게 와도 최신 장비 표시는 `devices[].monitor`만 따른다.

## 결과 코드

`finished.result.kind`가 앱의 `outcome`이 된다. 관찰 결과에는 양의 정수 `observed_at_ms`를 포함한다. 관찰 시각이 없는 거절·불명 결과는 런처가 `kind`만 보내고 앱의 관찰 시각은 `null`이다.

| 명령 | 관찰 시각이 있는 결과 | 시각이 없는 결과 |
| --- | --- | --- |
| `launcher.open` | `window_visible`, 모의 PC의 `simulated_window_visible` | `window_not_visible` |
| `launcher.minimize`, `launcher.maximize` | 각각 `window_minimized`, `window_maximized` | `window_state_unconfirmed` |
| `launcher.status` | `window_normal`, `window_minimized`, `window_maximized`, `window_tray` | `window_state_unconfirmed` |
| `device.status` | `device_connected`, `device_disconnected`, `device_reachable`, `device_unreachable`, `device_not_configured` | `device_status_unknown` |
| `gameday.status` | `gameday_running`, `gameday_stopped`, `gameday_not_installed` | `gameday_unconfirmed` |
| `gameday.start` | `gameday_running`, `gameday_not_installed`, `device_unreachable`, `device_not_configured` | `gameday_license_unverified`, `gameday_update_required`, `gameday_start_failed`, `device_status_unknown`, `gameday_unconfirmed` |

조회는 장비 미선택·무응답이나 게임 미설치도 관찰에 성공하면 `succeeded`다. 같은 결과가 게임 시작을 막으면 `failed`다. `window_state_unconfirmed`와 `gameday_unconfirmed`는 `unknown`이다. 런처 공통 거절은 `session_locked`, `simulator_busy`, `occupancy_unknown`으로 기록한다. 기한을 넘겨 시작하지 못하면 `start_deadline_elapsed`, 확실한 실행 결과가 없으면 `interrupted`를 보낸다.
