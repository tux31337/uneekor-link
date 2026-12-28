# WebSocket

앱은 로그인 계정의 전체 목록을 구독하고 Windows Agent는 등록된 PC의 상태와 명령 결과를 보고한다. 명령 접수는 [HTTP API](openapi.yaml)를 사용한다.

| 주체 | 서울 서버 경로 | 인증 시점 |
| --- | --- | --- |
| 모바일 앱 | `WSS /shared/v1/app/events` | 연결 후 첫 `subscribe` 메시지에서 로그인 검증 |
| Windows Agent | `WSS /shared/v1/agent` | 업그레이드 요청의 PC 전용 Bearer, 이후 `hello` |

첫 메시지는 연결 후 5초 안에 UTF-8 JSON 텍스트로 보낸다. 클라이언트가 서버로 보내는 각 메시지는 4 KiB 이하다. 시각 필드는 Unix 밀리초다. 예시의 식별자와 자격은 가상 값이다.

## 모바일 앱 구독

**서울 DEV · v8** · [사용 상태와 게임 종료](../integration/mobile.md#사용-상태와-게임-종료-v8)는 첫 목록에 `Link-Protocol: 6`과 `Link-Game-Stop: 8`을 보내고 응답이 8일 때만 사용한다. 이때 목록을 8로 다시 조회하고 `/shared/v1/app/events?version=8`에 같은 `subscribe`를 보낸다. 권한이 있는 Owner와 승인된 Member가 받는 `supported_actions`와 본인의 명령 이력에 게임 종료가 추가된다. 플레이어 이름과 사용 상태는 구독하지 않는다.

**[계정별 선택 PC](../integration/mobile.md#계정별-선택-pc)** · 서울 DEV는 v4~v8의 첫 스냅샷과 변경 알림에 `selected_device_id`를 보낸다. 다른 단말에서 선택을 바꾸거나 해제하면 같은 계정의 전체 스냅샷이 갱신된다. PC가 오프라인이어도 선택은 유지된다. 등록이나 접근 권한을 잃으면 `null`로 바뀐다. 구버전 서버는 이 필드를 생략한다.

**v7 · 게임 실행**은 첫 PC 목록의 응답에 `Link-Protocol: 7`이 있을 때 사용한다. 목록을 7로 다시 읽고 `/shared/v1/app/events?version=7`로 구독한다. [게임 실행 v7 프레임](#게임-실행-v7-프레임)과 PC별 지원 목록을 확인한다. v7에서도 v5·v6 기능을 사용할 수 있다.

**v6 · 제품 조회**에서는 `/shared/v1/app/events?version=6`과 HTTP `Link-Protocol: 6`을 사용한다. 등록된 단말이 지원 PC의 `software.status`와 `launcher.control.software_revision`을 함께 받으면 [제품별 상태](../integration/mobile.md#이-pc의-소프트웨어)를 요청할 수 있다. 구독에는 명령 진행과 조회 완료만 표시한다. v5 이하는 이 명령과 임시 값을 받지 않는다.

**v5 · 런처 종료**에서는 `/shared/v1/app/events?version=5`로 연결하고 아래 구독 본문을 유지한다. HTTP 목록·명령의 `Link-Protocol: 5`와 같은 버전이다. 버전을 생략한 v4 구독에는 기존 명령 5종만 사용한다. v4 응답에는 종료 명령 이력과 `launcher.control`이 없고 종료 상태는 `unknown`이다. 종료 상태 조회 결과는 `unknown / window_state_unconfirmed`, 원격 열기 비허용·파일 유실은 `failed / occupancy_unknown`으로 보인다.

`wss://54.180.163.150/shared/v1/app/events`에 연결한다. 연결이 열리면 [첫 HTTP 요청](../integration/mobile.md#로그인과-첫-요청)과 같은 로그인의 토큰 원문과 단말 ID를 아래 메시지에 담아 한 번 보낸다. 토큰을 URL에 넣지 않는다. 구독에 제어 단말 자격은 필요 없다.

```json
{"type":"subscribe","access_token":"<access_token>","client_id":"<client_id>"}
```

서버는 현재 계정의 전체 목록을 보낸다. `GET /shared/v1/devices`와 같은 응답이며 별도의 `type`이나 성공 메시지가 없다. 구독 후 앱이 같은 소켓에 추가 JSON을 보내면 연결이 종료된다. [명령 요청](../integration/mobile.md#명령-제출과-결과-확인)은 HTTP로 보낸다. 다음은 Owner가 Member 신청을 받은 예다.

```json
{
  "devices": [{
    "id": "00000000-0000-4000-8000-000000000002",
    "name": "연습실 PC", "role": "owner", "owner_hint": "jo****@example.com",
    "online": true, "mode": "launcher", "last_seen_ms": 1800000000000,
    "supported_actions": ["launcher.open", "launcher.minimize", "launcher.maximize", "launcher.status", "device.status"],
    "launcher": {"state":"tray","observed_at_ms":1800000000000},
    "monitor": null
  }],
  "access": [{
    "id": "00000000-0000-4000-8000-000000000004",
    "device_id": "00000000-0000-4000-8000-000000000002",
    "name": "연습실 PC", "applicant_hint": "mi****@example.com",
    "owner_hint": "jo****@example.com", "approved": false, "can_manage": true
  }],
  "selected_device_id": "00000000-0000-4000-8000-000000000002",
  "recent_commands": []
}
```

## 상태 변경과 재접속

| 사건 | 앱의 처리 |
| --- | --- |
| 첫 수신 또는 재접속 | `devices`, `access`, `recent_commands`를 모두 교체한다. 항목별로 이전 배열에 덧붙이지 않는다. |
| 신청·승인 | 신청자에게는 자기 신청이 `can_manage: false`로 보인다. 승인 후 `approved`가 참이 되고 `devices`에 `role: member`가 추가된다. |
| 거절·본인 신청 취소 | Owner와 신청자 모두 `access`에서 해당 ID가 사라진다. 승인이 먼저 되면 같은 ID가 `approved: true`로 남는다. |
| 권한 회수·Member 나가기 | 양쪽 `access`에서 해당 ID가 사라진다. Member 쪽 `devices`와 `recent_commands`에서 해당 PC와 이력이 빠진다. 해당 PC의 선택·상태·재시도 정보도 지운다. Owner와 다른 구성원의 제어권은 유지된다. |
| [Owner의 PC 등록 해제](../integration/mobile.md#owner의-pc-등록-해제) · 018 2차 | Owner·구성원·대기자에게서 해당 등록 ID의 PC, 신청과 명령 이력이 빠진다. 선택·기본값·재시도 정보를 지우고 다른 PC와 휴대폰 자격은 유지한다. 재등록 시 새 ID로 처리한다. |
| [휴대폰 추가·교체·해제](../integration/mobile.md#휴대폰-관리와-이메일-otp) · 018 3차 | 로그인한 계정의 PC 목록과 구독은 유지된다. 확정 후 해당 계정에 전체 목록을 다시 보내며 기기 자격은 포함하지 않는다. 기기 관리 화면 진입·복귀, 알림 수신과 403 시 기존 자격으로 휴대폰 목록을 확인한다. |
| 명령 상태 변경 | [모바일 예시](../integration/mobile.md#화면-개발용-예시)처럼 접수 ID로 최신 결과를 찾는다. 중간 상태가 모두 수신된다는 보장은 없다. 최근 20건 밖이면 단건 조회한다. |
| 연결 끊김 | 앱 연결과 PC의 `online`을 구분한다. 제어를 잠시 막고 새 전체 목록을 받을 때까지 현재 상태를 확인 중으로 표시한다. |

[본인 신청 취소와 나가기](../integration/mobile.md#본인-신청-취소와-나가기)와 PC 등록 해제는 018 HTTP 동작이다. 새 소켓 메시지는 없다. 구독이 204보다 먼저 갱신될 수 있다. 이전 PC 선택이나 이미 사라진 신청을 늦은 HTTP 응답으로 복원하지 않는다. 404 또는 응답 유실 시 목록을 다시 조회한다. 이메일 OTP를 통한 휴대폰 변경 이벤트는 격리 시험 전용이다.

서버는 약 30초마다 로그인을 다시 검증하고 변경이 없어도 전체 목록을 보낸다. 잘못된 첫 프레임, 인증 실패 또는 만료 시 소켓이 종료될 수 있다. 종료 코드만으로 원인을 판단하지 않는다. HTTPS 목록과 회사 로그인 상태를 함께 확인한다.

### 앱의 재접속 예시

1. 연결이 종료되거나 40초 동안 목록이 오지 않으면 기존 소켓을 닫는다. 이전 연결의 늦은 응답은 무시한다.
2. 재시도 타이머는 하나만 둔다. 0.5초부터 1초, 2초, 4초, 8초, 최대 10초까지 대기한다. 이 간격은 앱 구현 예시다.
3. 같은 계정의 유효한 로그인 값을 다시 읽는다. 갱신이 필요하면 앱에서 처리한 뒤 새 연결에 `subscribe`를 보낸다. 첫 전체 목록을 받으면 재시도 간격을 초기화한다.
4. 현재 권한이 유지된 PC의 미확인 명령만 같은 ID로 조회한다. 화면 이탈·백그라운드 전환·로그아웃 시 소켓과 재시도 타이머를 함께 정리한다.

## Agent 접속

PC 승인 후 `device_id`를 받은 Agent가 `wss://54.180.163.150/shared/v1/agent` 업그레이드 요청에 아래 헤더를 넣는다. 앱 로그인과 런처 로그인은 이 연결에 사용하지 않는다.

```http
Authorization: Bearer <agent_token>
Link-Device-Id: 00000000-0000-4000-8000-000000000002
```

Agent 0.18.0은 연결과 재접속 전에 `GET /shared/v1/pc`를 확인하고 현재 등록 ID를 `Link-Device-Id`로 보낸다. 018 2차 서버에서 해제 이력이 있는 설치는 이 헤더가 필수다. ID 불일치 또는 미등록은 401이다. 서버는 업그레이드와 첫 메시지 사이에 등록이 바뀌어도 연결을 종료한다. 등록 ID가 달라지면 이전 저널을 닫고 새 ID에서 이전 결과를 재전송하지 않는다. 미등록 상태에서는 명령 연결을 열지 않는다.

```json
{"type":"hello","version":4,"mode":"launcher"}
```

PC당 활성 연결은 한 개다. 위 예시는 기본 v4다. 서울 DEV는 `mode: launcher`에서 v4~v8을 지원한다. 별도 성공 메시지는 없다. 중복 접속, 잘못된 버전·모드·프레임은 거절된다.

Agent 0.19.0이 종료를 허용한 019 공유 서버에 연결하면 업그레이드 **응답**에 `Link-Protocol: 5`가 있다. 이 경우에만 `{"type":"hello","version":5,"mode":"launcher"}`로 시작한다. 해당 헤더가 없으면 v4로 연결하며 기존 Agent도 v4를 유지한다. v5에서는 아래 창 관찰에 `control`을 추가한다. 구버전 WPF는 실행 중에도 `instance`가 없어 종료 명령을 제공하지 않는다.

Agent 0.19.1은 매 연결의 업그레이드 요청에 `Link-Protocol: 6`을 보낸다. 지원 서버가 같은 값으로 응답하면 `hello`의 버전은 6이다. 응답이 5이면 v5로, 헤더가 없으면 v4로 연결한다. v6의 창 관찰에는 지원 WPF가 만든 임시 UUID `control.software_revision`을 추가한다. WPF 인스턴스가 없을 때는 생략한다. 계정·장비·점유·설치 조건이 바뀌면 교체한다. 앱에는 런처 식별자 `instance`를 전달하지 않는다.

Agent는 20초마다 `{"type":"heartbeat"}`를 보내고 `{"type":"heartbeat_ack"}`를 받는다. 소켓이 종료되거나 유효한 활동 없이 60초가 지나면 PC가 오프라인이 된다. 상태 관찰만으로는 연결을 유지할 수 없다. Agent는 일반 단절 시 1초부터 최대 20초까지 간격을 늘려 재접속한다.

## 제품별 다운로드 채널

**[여러 제품 대기열](../integration/mobile.md#제품-선택과-접수) · 서울 통합 DEV** · v7·v8에서는 제품 목록과 `Link-Download-Queue: 1`을 함께 협상한다. 협상한 Agent의 최대 프레임은 8 KiB다. 기존 Agent의 4 KiB 제한과 모바일 구독 규격은 유지한다. 새 작업·조회·제어에는 기존 `game_download`와 `game_download_reply`를 사용한다.

- 서버가 PC와 요청 계정에 한정한 `queue_owner`와 Agent 연결의 `queue_session`을 보낸다. WPF는 해당 범위의 `queue`와 PC에서 시작한 파일 작업 ID인 `pc_files`를 반환한다. 서버는 등록 정보와 현재 권한을 대조하고 휴대폰에 각 작업의 예정 동작을 붙여 보낸다. PC 파일에는 설치 권한을 발급하지 않는다.
- 관리 승인 갱신은 기존 `management_context.job`에 한 번에 한 ID를 넣는다. Agent는 연속으로 확인된 작업별로 보낸다. 협상된 `management_renewal.queue_session`이 달라지면 기존 설치 의사를 이어받지 않는다. 제품마다 별도의 `game_install_check`로 최종 허가를 받는다.

**[AIMY 설치 제안](game-download.md#aimy-설치-제안) · 서울 DEV는 파일 수신만 지원한다.** 로컬 시험에서는 제품 목록과 `Link-Aimy-Setup: 1` 또는 `Link-Aimy-Update: 1`을 양쪽에서 협상한다. 서버가 허용한 동작에 한해 `game_download`에 `aimy_setup_session` 또는 `aimy_update_session`을 넣는다. WPF가 해당 패키지와 서비스, 사용권, PC 상태를 확인한 경우에만 응답에 `aimy_setup_release` 또는 `aimy_update_release`를 넣는다. 세션은 설치 허가로 쓰지 않는다. 같은 연결·런처 인스턴스·요청·작업·배포 ID로 기존 `game_install_check`를 거쳐 일회성 허가를 받는다. 시험 설치와 일반 설치의 세션은 섞지 않는다.

**용량과 예정 동작** · 제품 목록이 활성화된 Agent는 추가로 `Link-Download-Details: 1`을 제안한다. 단말도 지원하면 서버가 PC 요청에만 `download_details: true`를 넣는다. WPF가 [제품별 보관 후보와 공간](game-download.md#용량과-예정-동작)을 조회해 반환한다. 미협상 시 필드를 생략한다. WebView2의 `jobAction`은 WPF의 같은 작업에 기록된 설치 의도에서 읽는다. 이 옵션은 설치·실행 권한을 추가하지 않는다.

**2026-12-25 · 서울 DEV와 AppTeam PC 검수본** · v6·v7 Agent는 다운로드를 켜면 `Link-Game-Download: 1`과 `Link-Product-Catalog: 1`을 전송한다. [목록 조회·제어](../integration/mobile.md#게임-다운로드와-설치) 단말도 새 목록을 지원하면 서버가 `game_download`에 `product_catalog: true`를 추가한다. Agent는 그대로 전달한다. WPF는 이 필드가 없으면 기존 네 제품만 반환한다. 기존 제품별 설치 세션과 최종 1회 허가는 그대로 적용한다.

격리 호스트의 `Link-Product-Trial: 1`은 로컬 Debug 시험 설정과 새 목록 협상이 모두 있을 때만 `trial_session`으로 이어진다. 일반 Agent는 이 헤더를 보내지 않는다. 일반 설치 클라이언트는 시험 세션을 거절한다.

## 원격 관리 채널

**025 서울 DEV** · `shared-pc`의 v6~v8 Agent가 업그레이드 요청에 `Link-Management: 1`을 포함하고 서버가 같은 값으로 응답할 때만 사용한다. 앱은 이 채널에 접근하지 않는다. 관리 이력이 없는 구형 구성에 한해 기존 창 제어와 다운로드의 `requester_tag` 검사를 유지한다. 잘못된 버전, 중복 헤더, v4·v5에서의 관리 협상과 관리 이력이 있는 PC의 구버전 복귀는 창 열기·종료와 다운로드를 차단한다.

| 메시지 | PC 전용 필드와 처리 |
| --- | --- |
| Agent → 서버 `management_context` | `context`에 WPF `instance`, 로그인마다 바뀌는 `login`, PC별 `account_tag`를 보낸다. 태그는 소문자 16진수 SHA-256으로 입력은 UTF-8 PC UUID, LF, `account:`와 런처 UID 순이다. 로그인하지 않았으면 태그는 null, 창 연결을 잃으면 context는 null이다. 전송 감시 중에는 `job` UUID도 보낸다. |
| 서버 → Agent `game_download`, 열기·종료 `offer` | 선택 필드 `management`에 `version=1`, `device_id`, `instance`, `login`, `account_tag`, `delegated`를 담는다. 종료된 런처를 다시 열 때만 마지막 계정으로 검사한 뒤 instance와 login을 null로 보낸다. WPF가 대상과 로그인 세대를 다시 검사한다. |
| 서버 → Agent `management_renewal` | `instance`, `job`, `approved`, `expires_at_ms`를 보낸다. 회수하면 현재 감시 중인 전송에 즉시 `approved=false`를 보낸다. 통신이 끊겨도 허가는 최대 15초다. 최종 `game_install_check` 승인은 별개이며 한 번만 허용한다. |

연결이 사라져 `context=null`이 되어도 마지막 로그인은 유지한다. 명시적 로그아웃은 `context.account_tag=null`로 보고해 재실행 근거를 지운다. 종료 상태에서 `launcher.open`은 마지막 계정의 현재 권한, `allow_launch`와 `installed`를 확인한다. 새 프로세스는 복원한 계정까지 일치해야 성공을 보고한다.

`Device.management`는 등록 Owner에게 `state`와 불투명한 `revision`을 제공한다. v8은 별도 승인된 Member가 관리 기능을 사용할 때도 관리 상태를 제공한다. 로그인 범위 또는 승인·회수가 바뀌면 `revision`을 갱신한다. [승인과 오류 처리](game-download.md#원격-관리-권한)를 참고한다. PC 전용 필드는 창 상태, 앱 소켓, 명령 결과 및 저널에 복사하지 않는다.

## 창과 장비 상태 전달

Agent가 연결 직후와 상태 변경 시, 동일한 상태에서도 약 10초마다 관찰을 전송한다. 다음 두 메시지는 명령 ID나 확인 응답이 없다.

```jsonl
{"type":"launcher_status","state":"tray","observed_at_ms":1800000000000}
{"type":"monitor_status","state":"reachable","observed_at_ms":1800000001500}
```

| 현재 값 | 의미 |
| --- | --- |
| `launcher.state` | `normal`, `minimized`, `maximized`, `tray`, `unknown` 또는 v5의 `stopped`. 종료를 확인해도 Agent 연결은 유지한다. |
| `monitor.state` | `connected`와 `disconnected`는 연결·해제 확인, `reachable`과 `unreachable`은 네트워크 응답·무응답, `not_configured`는 미선택, `unknown`은 판정 불가다. |
| `launcher` 또는 `monitor`가 `null` | 최초 관찰 전, 오프라인 또는 해당 관찰 후 30초 경과다. 이전 표시를 지운다. |

서버는 같은 세션에서 과거·중복 관찰, 30초 이상 지난 값, 5초 넘게 미래인 값을 무시한다. 늦게 온 명령 결과로 현재 상태를 바꾸지 않는다.

v5 관찰 예시는 `{"type":"launcher_status","state":"tray","observed_at_ms":1800000000000,"control":{"allow_launch":true,"installed":true,"instance":"00000000-0000-4000-8000-000000000011"}}`이다. `instance`는 현재 WPF가 만든 일시적인 UUID다. Agent와 서버 사이에서만 사용한다. 종료 시 `state:"stopped"`와 `instance:null`을 사용하며 두 설정 값은 계속 보낸다. 미확인·종료·인스턴스 변경 시 이전 장비 표시를 지운다. v5 앱은 `launcher.control`에서 `allow_launch`와 `installed`만 받는다.

## 명령 한 건의 왕복

`launcher.open` 한 건을 예로 든다. 아래 여섯 줄은 각각 독립된 프레임이다.

| 순서 | 보낸 쪽 | 처리 |
| --- | --- | --- |
| `offer` | 서버 | Agent가 현재 연결에서 받은 명령 ID와 동작을 기억한다. |
| `received` | Agent | 서버가 앱 로그인, 제어 단말, 대상 PC 권한과 기한을 재확인한다. |
| `start` | 서버 | 허가를 저장한 뒤 전송한다. Agent가 같은 제안의 ID를 로컬 저널에 기록하고 절대 기한과 남은 시간을 확인한다. |
| `started` | Agent | 서버가 실행 시작 사실을 기록한다. |
| `finished` | Agent | Agent가 관찰 결과를 저장한 뒤 보낸다. 서버는 허용된 결과만 반영한다. |
| `result_ack` | 서버 | 저장 완료를 알린다. Agent는 재전송 대기만 해제하고 중복 방지 기록은 유지한다. |

```jsonl
{"type":"offer","command_id":"00000000-0000-4000-8000-000000000001","action":"launcher.open"}
{"type":"received","command_id":"00000000-0000-4000-8000-000000000001"}
{"type":"start","command_id":"00000000-0000-4000-8000-000000000001","start_by_ms":1800000030000,"remaining_ms":29500}
{"type":"started","command_id":"00000000-0000-4000-8000-000000000001"}
{"type":"finished","command_id":"00000000-0000-4000-8000-000000000001","result":{"kind":"window_visible","observed_at_ms":1800000001000}}
{"type":"result_ack","command_id":"00000000-0000-4000-8000-000000000001"}
```

허가 전 나가기·회수 후에 다시 승인되더라도 이전 신청 ID의 `offer`에는 `start`를 보내지 않는다. 이미 허가된 명령의 결과는 계속 기록한다.

v5 이상에서 실행 중인 런처를 종료할 때만 `offer`에 `"action":"launcher.exit","exit_instance":"00000000-0000-4000-8000-000000000011"`이 포함된다. 시작 허가 전 PC별 권한과 단말 자격을 다시 검증하고 대상이 바뀌면 허가하지 않는다. 이미 꺼진 PC에 대한 종료 요청은 `exit_instance` 없이 부재만 확인한다. WPF 수락은 성공 결과가 아니다. Agent는 같은 세션·실행 경로의 파이프 상대 프로세스가 정상 종료한 뒤 관찰 시각을 보낸다.

시작 기한은 접수 후 30초다. 허가 전 단절은 `failed / disconnected_before_start`, 기한 경과는 `expired / start_deadline_elapsed`다. 허가 후 단절되거나 90초간 결과가 없으면 `unknown / interrupted`가 된다. 동일 등록으로 재접속하면 `hello` 이후 미확인 결과를 같은 ID로 재전송한다. 실행하지 않았다는 보장이 없으므로 같은 ID를 다시 실행하지 않는다. PC 등록 해제로 끊긴 명령은 새 등록에서 재전송하거나 조회할 수 없다.

### 제품 조회와 개인정보

수정 WPF는 제품 조회 유효기간이 끝난 뒤에도 게임 창과 런처 점유 해제를 관찰한다. 변경은 기존 `launcher_status`의 `control.software_revision`을 통해 앱 목록에 전달한다. 값은 여러 조건이 공유하는 임시 식별자다. 앱은 이 값으로 게임 이름이나 종료 여부를 추측하지 않고 [선택 PC를 다시 조회](../integration/mobile.md#이-pc의-소프트웨어)한다. 구독에 별도 종료 프레임이나 제품 상세를 추가하지 않는다.

v6 이상의 `software.status`와 v7 이상의 게임 실행 제안에는 `software` 객체를 넣는다. `revision`은 창 관찰의 `software_revision`이다. `requester_tag`는 명령 UUID의 소문자 표기, 줄바꿈 한 글자(LF), 서버가 인증한 `account:` 접두사와 계정 UID를 순서대로 이어 UTF-8로 인코딩한 SHA-256의 소문자 16진수 값이다. 원본 계정이나 토큰을 앱에서 인자로 받지 않는다. 허가 전에 단말·멤버 권한·판정 조건을 재확인한다. 직접 조회에서는 WPF가 요청자 태그를 로컬 런처 오너와 대조한다. v8 공유 제어에서는 아래 별도 허가를 확인한다.

Agent의 `finished.result`는 `kind: "software_checked"`, `observed_at_ms`와 [제품 4행](../integration/mobile.md#이-pc의-소프트웨어)의 `products`를 보낸다. 제품은 GameDay, VIEW, Refine+, AIMY 순서다. 상세는 현재 연결의 메모리에서 접수 후 최대 30초만 유지한다. 계정·장비 등 조건 변경이나 연결 단절 시 폐기한다. 저널과 서버 DB에는 완료와 시각만 남긴다. 재접속 시 같은 ID로 완료를 복구할 때는 `products`를 보내지 않는다. 앱은 명령 단건 조회에서 상세가 빠지면 이전 결과를 지운다.

### 026 권한 동기화

등록 단말의 v8 전체 스냅샷에 승인된 `access[].permissions`와 온라인 PC의 `permission_revision`, `install_allowed`가 추가된다. 정책 저장 후 모든 구독자에게, 개별 편집 후 해당 Owner·Member에게 새 목록을 보낸다. PC 승인 변경은 해당 PC의 구독자에게 전파한다. 권한 버전이 달라지면 확인 중인 동작을 취소하고 새로 조회한다. 시작 허가 전 무효화된 명령은 `failed / conditions_changed`다. 기존 v4~v7의 상한과 구독 순서는 유지한다. 앱에 PC 계정 태그와 승인 ID를 보내지 않는다.

### 사용 상태와 게임 종료 v8 프레임

v8 Agent는 [v7 협상](#게임-실행-v7-프레임) 헤더에 `Link-Game-Stop: 8`을 추가한다. 응답 버전으로 `hello`를 보낸다. v8에서 WPF가 지원하면 `launcher_status.control`에 `game_stop: true`를 추가한다. `game_start: true`, 유효한 `instance`와 `software_revision`이 필요하다. 내부 지원 플래그와 인스턴스는 앱에 보내지 않는다.

제품 조회의 `finished`에서 `result.kind=software_checked`와 네 제품을 보낼 때만 **result와 같은 깊이**에 선택 필드 `occupancy`를 넣는다. 예를 들어 `{"state":"busy","product":"view","players":["선택한 이름"],"stoppable":true}`다. 계정·이메일·토큰은 보내지 않는다. 선택 이름은 최대 8개, 각 48자다. 이름이 없으면 빈 배열이다. 단독 게임을 확인하지 못하면 제품은 `null`, 종료 가능 여부는 `false`다. 비어 있거나 알 수 없으면 `{"state":"free"}` 또는 `{"state":"unknown"}`만 보낸다. 재연결 시 저널은 제품과 사용 상태를 재전송하지 않는다.

**공유 게임 제어 확장** · v8 Agent와 서버가 각각 `Link-Management: 1`과 `Link-Game-Control: 1`을 협상한다. WPF가 실제 지원할 때만 Agent가 `management_context.context.game_control=true`를 보낸다. 로그인, 현재 WPF 인스턴스와 판정 버전이 유효해야 한다. 미지원 조합에는 새 필드와 계정 간 권한을 주지 않는다.

- PC 설정 조회에서 `Link-Management-Login`으로 현재 로그인 세대를 확인한다. 등록 PC의 `POST /v1/pc/management`는 기존 `Link-Management: 1` 헤더와 `scope`로 승인 근거를 구분한다. 생략은 기존 관리이고 `game_control`은 별도 저장한다. 026에서는 Member 수신·설치·완전 종료를 `member_download`, `member_install`, `member_exit`로 구분한다. 이전 `member_management`로 새 범위를 승인할 수 없다.
- 공유 조회·실행·종료의 `offer.software.game_control`에는 `version=1`, `device_id`, `instance`, `login`, `account_tag`, `grant_id`, `action`이 들어간다. 이 값은 서버와 해당 PC 사이에서만 사용한다. 기존 창·설치 관리의 `management`를 게임 허가로 사용하지 않는다. `received` 뒤 서버가 등록 단말·구성원·동일 승인을 다시 확인하고 WPF도 현재 로그인과 동작을 대조한다.
- 공유 단말의 `software_revision`은 PC의 판정 버전과 로그인·인스턴스·승인·구성원 세대를 묶어 만든 불투명 값이다. PC에는 원래 판정 버전을 보낸다. 연결된 각 사용자는 변경된 PC 목록만 받고 단건 조회는 직접 요청한다.

게임 종료의 `offer`는 제품별 `.stop`과 v7 실행과 같은 `software`의 세 필드를 사용한다. 단말이 확인한 판정이 일치할 때만 전송한다. `received → start → started → finished → result_ack` 순서와 중복 방지는 실행과 같다. 종료 성공은 `{"kind":"game_stopped","observed_at_ms":1800000001500}`이다. v7 이하에서는 게임 종료 목록과 결과를 숨기고 Agent의 미확인 종료 결과는 v8 재접속까지 보존한다.

## 결과 코드

`finished.result.kind`는 앱의 `outcome`에 반영된다. 관찰 결과에는 양의 정수 `observed_at_ms`가 붙는다. 관찰하지 못한 결과는 `kind`만 전송하고 앱의 관찰 시각은 `null`이다. `updated_at_ms`는 서버가 기록한 시각이다.

| 지원 명령 | `succeeded`의 관찰 결과 | 그 외 결과 |
| --- | --- | --- |
| `launcher.open` | `window_visible` | `failed / window_not_visible`, v5의 `launch_disabled`, `launcher_not_installed` |
| `launcher.minimize` | `window_minimized` | `unknown / window_state_unconfirmed` |
| `launcher.maximize` | `window_maximized` | `unknown / window_state_unconfirmed` |
| `launcher.status` | `window_normal`, `window_minimized`, `window_maximized`, `window_tray`, v5의 `launcher_stopped` | `unknown / window_state_unconfirmed` |
| `launcher.exit` · v5 이상 Owner 및 v8에서 허용된 Member | `launcher_exited`, `launcher_already_stopped` | `failed`와 `session_locked`, `simulator_busy`, `update_in_progress`, `occupancy_unknown` 또는 `unknown / launcher_exit_unconfirmed` |
| `software.status` · v6 | `software_checked` · 본인 단말로 제품별 결과 조회 | 조회 중 조건 변경·단절 시 `unknown / interrupted` 또는 상세 없음 |
| [게임 실행 4종](../integration/mobile.md#게임-실행-v7-api) · v7 Owner 및 v8 공유 | 제품별 `_running` 또는 `_already_running` | [거절 사유와 미확인 처리](../integration/mobile.md#진행-상태와-결과-복구) |
| [게임 종료 4종](../integration/mobile.md#사용-상태와-게임-종료-v8) · v8 Owner 및 허용된 Member | `game_stopped` | `conditions_changed`, `stop_failed`, `stop_unconfirmed` 또는 공통 차단·단절 사유 |
| `device.status` | `device_connected`, `device_disconnected`, `device_reachable`, `device_unreachable`, `device_not_configured` | `failed / device_status_unknown` |

장비 미선택이나 무응답을 확인한 경우에도 조회 자체는 성공한다. `device_reachable`만으로 실제 센서 연결을 표시하지 않는다. `session_locked`는 잠금 해제 후, `simulator_busy`는 기존 사용이 끝난 뒤 다시 시도한다. v5의 [종료와 다시 열기](../integration/mobile.md#런처-종료와-다시-열기)는 점유 확인 실패와 원격 실행 설정, 설치 파일 문제를 구별한다.

## 게임 실행 v7 프레임

**서울 019 v7** · [네 제품의 명령과 결과](../integration/mobile.md#게임-실행-v7-api)는 등록된 Owner 단말에서 사용한다. 앱은 v7 지원 응답을 확인한 뒤 `?version=7` 구독과 같은 버전의 HTTP를 사용한다. v4~v6에는 새 명령·이력·결과를 보내지 않는다.

Agent 0.19.2는 업그레이드 요청에 `Link-Protocol: 6`과 `Link-Game-Start: 7`을 함께 보낸다. 서버가 `Link-Protocol: 7`로 응답할 때만 v7로 접속한다. 지원 WPF가 실행 중이면 Agent는 창 관찰의 `control`에 `game_start: true`, `instance`, `software_revision`을 보낸다. 앱에는 실행 기능과 인스턴스의 내부 필드를 숨기고 사용 가능한 명령만 전달한다.

실행에는 기존 여섯 프레임을 사용한다. 서버는 같은 단말의 유효한 판정을 한 번 사용하고 `offer`에 명령 ID와 제품별 고정 동작, `software`의 `instance`, `revision` 및 명령별 `requester_tag`를 넣는다. 서버는 `received` 후 권한·단말·세션·기한을 재검사한다. 허가를 저장한 뒤에만 `start`를 보낸다. Agent는 현재 연결의 제안과 두 기한을 확인하고 실행 기록으로 중복을 막는다. 실행 허가의 기한은 조회 결과 만료 시각을 넘지 않는다. WPF가 거절하면 `{"kind":"start_blocked","reason":"license_required"}`처럼 제한된 사유를 반환한다. 앱은 해당 사유를 `outcome`으로 받는다.

`started`는 진행 중이다. `finished`는 예를 들어 `{"type":"finished","command_id":"00000000-0000-4000-8000-000000000014","result":{"kind":"gameday_running","observed_at_ms":1800000008000}}`이다. 앱 구독에는 실행 인자, 계정 대조값, 상세 라이선스가 없다. 단절 시 같은 등록의 미확인 결과만 `result_ack`까지 다시 보낸다. 실행 기록만 있고 결과가 불분명하면 `unknown`으로 남기며 게임을 다시 시작하지 않는다.
