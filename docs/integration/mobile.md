# 모바일 연동

기존 회사 계정으로 로그인한 휴대폰에서 **내 PC 목록 조회**부터 시작한다. 등록한 PC가 없어도 HTTP 인증과 WebSocket 구독을 먼저 검증할 수 있다. 별도의 Link API 키는 필요 없다.

**서울 지원 범위**는 [시작하기](README.md#개발-환경-준비)에서 확인한다. [신청 취소와 나가기](#본인-신청-취소와-나가기), [PC 등록 해제](#owner의-pc-등록-해제), [휴대폰 목록](#휴대폰-관리와-이메일-otp)은 018부터 지원한다. 종료·제품 조회·[게임 실행](#게임-실행-v7-api)은 버전과 PC별 `supported_actions`를 함께 확인한다.

**서울 통합 DEV · 2026-12-28** · 기존 모바일 앱의 회사 로그인과 계정별 연습 기록을 사용한다. 모든 기능은 같은 `/shared` 주소에 연결한다. 서울 서버는 [샷 첨부](#파일-전송과-재시도)를 지원한다. 12월 27일 배포한 Link DEV 앱은 측정값만 전송한다.

| 구현 순서 | 연동 문서 |
| --- | --- |
| PC 등록과 공유 | [로그인](#로그인과-첫-요청) → [실시간 구독](#실시간-구독) → [QR 신청](#qr-미리보기와-신청) → [Member 권한](#member-권한-관리) |
| PC 제어 | [명령과 결과](#명령-제출과-결과-확인) · [게임 다운로드와 설치](#게임-다운로드와-설치) · [실행](#게임-실행-v7-api) · [종료](#사용-상태와-게임-종료-v8) |
| 연습 기록과 대화 | [문장 해석과 평균 계산](#리포트-문장-해석) · [대화 동기화](#대화-동기화) |
| 다른 기기와 연동 | [휴대폰 간 리포트 요청](#휴대폰-간-리포트-요청) · [Power-U 생성과 첨부](#power-u-생성과-첨부) · [결과 조회](#power-u-결과-조회) · [검수 순서](#모바일-연동-검수) |

## 로그인과 첫 요청

기본 주소는 `https://54.180.163.150/shared`다. [Swagger](../api/openapi.yaml)의 경로 앞에 기본 주소를 붙인다. 아래 HTTP 예제에는 `/shared`가 이미 들어 있다. 꺾쇠 안의 값은 현재 로그인 세션에서 가져온다.

```http
GET /shared/v1/devices HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Protocol: 6
```

**200 OK**와 함께 세 배열이 오면 인증에 성공했다. 등록도 신청도 없는 계정의 응답은 아래와 같다.

```json
{"selected_device_id":null,"devices":[],"access":[],"recent_commands":[]}
```

첫 목록은 요청한 v6 기준이다. [v8](#사용-상태와-게임-종료-v8)을 지원하면 첫 요청에 `Link-Game-Stop: 8`도 보낸다. 응답의 `Link-Protocol`이 7 또는 8이면 그 버전으로 목록을 다시 읽고 구독은 각각 `?version=7`, `?version=8`로 연다. 헤더가 없으면 v6을 유지한다. 이후 PC 목록·명령 제출·명령 조회는 구독과 같은 버전 헤더를 보낸다. 아래에서 버전 헤더를 생략한 예시는 기본 5종을 사용하는 경우다.

| 앱에서 준비할 값 | 사용 방법 |
| --- | --- |
| `access_token` | 현재 회사 계정의 액세스 토큰을 `Authorization` 헤더에 보낸다. 갱신은 앱의 기존 로그인 기능에서 처리한다. |
| `client_id` | 같은 로그인에 사용한 단말 ID를 `Client-Id` 헤더에 보낸다. 서버가 회사 계정과 단말의 일치 여부를 확인한다. |
| `controller_token` | 첫 QR 미리보기에서 발급받는 제어 자격이다. PC 목록·구독에는 필요 없다. 명령 제출과 제품 조회의 단건 상세에는 필수다. |

**기존 017 휴대폰의 첫 연결** · 저장한 제어 자격이 있으면 원래 로그인 단말에서 [휴대폰 목록](#휴대폰-관리와-이메일-otp)에 `Link-Controller-Token`을 함께 보낸다. 이전된 자격을 처음 검증할 때 현재 `Client-Id`와 연결된다. `current_id`를 확인한 뒤 PC 목록을 다시 읽고 구독을 갱신한다. 이 확인 전에는 v6에서도 종료와 제품 조회가 숨겨질 수 있다. 기존 자격을 지우거나 다른 휴대폰으로 옮기지 않는다.

매 요청과 재접속 전에 최신 로그인 값을 읽는다. 401이면 세션을 확인하고 갱신에 실패하면 다시 로그인한다. 계정이 바뀌면 이전 요청의 응답과 화면 선택을 버린다. 갱신 토큰과 PC 설치 자격은 앱의 Link 요청에 넣지 않는다.

## 025 원격 관리 상태

[제품별 대기열과 제어 요청](#게임-다운로드와-설치)은 PC마다 지원 여부를 확인한다. 다운로드는 일반 명령 목록과 별도로 처리한다.

**서울 DEV** · 앱은 별도 정책이나 런처 계정 정보를 보내지 않는다. 등록된 Owner가 수신한 `Device.management.state`가 `approval_required`이면 PC의 **Settings → Uneekor Link → 원격 관리 승인**으로 안내한다. `approved`이면 `game_download`와 제품별 목록을 보고 전송·설치 동작을 표시한다. `account_mismatch`는 로그아웃·계정 복원 중에도 올 수 있다. 명령 처리 중에는 결과를 기다리고 지속되면 PC의 로그인 계정을 확인한다. 필드가 없으면 기존 지원 목록을 따른다.

PC·단말·상태·`management.revision`이 바뀌면 이전 목록과 설치 후 실행 예약, 종료 확인을 버린다. 관리 승인만으로 다른 계정의 게임을 실행하지 않는다. [v8 게임 공유](#사용-상태와-게임-종료-v8) 권한은 따로 확인한다. 승인·회수는 PC 전용이다. [다운로드 권한과 오류](#게임-다운로드와-설치)를 참고한다.

승인된 B에서 미승인 C로 바뀌면 B의 제품별 판정과 제어 버튼을 갱신한다. B로 돌아오면 서버가 유효한 승인을 확인한 뒤 제품 목록을 새로 조회한다. 종료 확인 중 PC에서 승인을 회수하면 확인창을 닫고 `launcher.exit`를 보내지 않는다. 종료와 제품 관리는 차단된다. 게임 공유가 별도로 유효할 수 있으므로 열기는 새 지원 목록을 따른다.

창 열기와 종료는 `supported_actions`를 확인한다. `stopped`에서 **Show**는 `launcher.open`, `control.allow_launch`, `control.installed`가 모두 있어야 한다. `409 launcher_unavailable`이면 새로 조회하고 PC에서 시작 설정을 확인한다. `window_visible`을 확인하기 전에 자동 재요청하지 않는다. 종료된 런처나 다른 계정의 관리 화면에 게임 실행 제안을 표시하지 않는다.

## 계정별 선택 PC

서울 DEV는 2026년 12월 24일부터 계정별 선택 PC를 지원한다. 로그인과 앱 재실행 시 `GET /shared/v1/devices`에서 목록과 `selected_device_id`를 함께 읽고 이후 구독의 전체 스냅샷으로 교체한다. 로그아웃 시 구독을 해제하고 화면 상태를 지운다. 서버 선택은 유지한다. 필드가 없는 구버전 서버에서는 선택 API를 호출하지 않는다.

Owner와 승인된 Member는 목록에 있는 오프라인 PC도 선택할 수 있다. 사용자가 직접 선택할 때만 `selectDevice(deviceId)`를 호출한다. 기존 로컬 값은 서버에 자동으로 쓰지 않는다. `selectedDevice()`는 단건 조회, `clearSelectedDevice()`는 선택 해제다. 세 메서드는 모두 200과 `{"selected_device_id":"00000000-0000-4000-8000-000000000002"}` 또는 `{"selected_device_id":null}`을 반환한다. 명령에는 계속 화면에서 확인한 대상의 `device_id`를 보낸다.

```http
GET /shared/v1/selected-device HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

```http
PUT /shared/v1/selected-device HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"device_id":"00000000-0000-4000-8000-000000000002"}
```

```http
DELETE /shared/v1/selected-device HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

동일 계정에서 마지막으로 저장된 선택이 모든 단말에 적용된다. HTTP 응답 유실이나 404가 발생하면 목록을 새로 읽는다. 이전 요청을 자동 재전송하면 다른 단말의 선택을 덮어쓸 수 있다. 등록 해제는 해당 PC를 선택한 모든 계정, 탈퇴·권한 회수는 해당 Member의 선택만 지운다. `null`이면 미선택으로 표시하고 다른 PC를 자동 선택하지 않는다.

## 실시간 구독

`wss://54.180.163.150/shared/v1/app/events`에 목록에서 정한 `?version=7` 또는 `?version=6`을 붙인다. 연결한 뒤 **5초 안에** 다음 JSON을 첫 텍스트 메시지로 한 번 전송한다. `access_token`에는 토큰 원문만 넣는다.

```json
{"type":"subscribe","access_token":"<access_token>","client_id":"<client_id>"}
```

첫 응답부터 PC 목록 조회와 같은 형식이다. 수신할 때마다 세 배열을 통째로 교체한다. 끊기면 제어 버튼을 비활성화하고 새 연결에서 다시 구독한다. 첫 전체 목록을 받아야 제어를 재개한다. [재접속과 화면 복구](../api/websocket.md#상태-변경과-재접속)를 따른다.

## QR 미리보기와 신청

런처의 **설정 → Uneekor Link**에서 발급한 PC 등록 QR 전체를 `qr`에 넣는다. 유효 시간은 5분이다. 아래 QR과 제어 자격, UUID는 요청 형식을 보여 주는 가상 값이다.

### 1. 신청할 PC 확인

처음 등록하는 계정의 요청이다. 이미 제어 휴대폰이 연결된 계정은 저장된 `Link-Controller-Token: <controller_token>` 헤더도 보낸다.

```http
POST /shared/v1/access/preview HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"qr":"uneekor-link:register:v2:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"}
```

미등록 PC의 **200 OK** 예시다.

```json
{
  "name": "연습실 PC",
  "intent": "claim",
  "device_id": null,
  "owner_hint": null,
  "controller_token": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

| `intent` | 앱의 다음 동작 |
| --- | --- |
| `claim` | PC 이름을 보여 주고 첫 Owner 등록 여부를 묻는다. |
| `request` | PC 이름과 마스킹된 Owner를 보여 주고 Member 신청 여부를 묻는다. |
| `pending` | 이미 제출한 신청의 승인 대기를 표시한다. |
| `owner`, `member` | 이미 승인된 PC를 목록에서 선택한다. |

### 2. 사용자가 확인한 뒤 신청

`claim` 또는 `request`일 때만 신청한다. 응답의 `controller_token`이 `null`이면 이 계정에 저장한 값을 사용한다. 응답이 유실돼도 같은 휴대폰으로 제어할 수 있도록 **전송 전에** 서버와 계정별 보안 저장소에 제어 자격을 저장한다. 저장에 실패했거나 값이 없으면 신청을 중단한다.

미리보기와 같은 QR, 로그인 토큰, 단말 ID를 사용한다. 로그인 토큰이 바뀌면 미리보기부터 다시 진행한다. 이 요청에서는 제어 자격을 **JSON 본문**에 넣는다.

```http
POST /shared/v1/access/request HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{
  "qr": "uneekor-link:register:v2:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "controller_token": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

| 202 응답 | 승인 위치와 완료 조건 |
| --- | --- |
| `{"state":"awaiting_pc"}` | 런처에서 신청자를 대조하고 승인한다. 앱의 `devices`에 `role: owner`가 표시된다. |
| `{"state":"pending"}` | Owner 앱에서 승인한다. 신청자 앱의 `devices`에 `role: member`가 표시된다. |

응답을 받지 못하면 PC 화면과 앱 목록을 먼저 확인한다. 첫 등록 후에는 같은 로그인 단말과 제어 자격을 유지한다. 거절·회수 후에도 지우지 않는다. 자격을 잃어버린 경우에는 [문제 해결](README.md#문제-해결)을 확인한다.

## Member 권한 관리

**서울 DEV · v8** · 등록 휴대폰의 목록·구독에서 승인된 행에 `permissions`가 있으면 PC 관리에서 Owner는 편집하고 본인은 조회한다. `allowed`는 부여한 범위이고 `blocked`는 회사가 차단한 범위다. 실제 조작은 PC별 `supported_actions`, `game_download`, `install_allowed`와 최신 제품 판정을 함께 확인한다. 편집 시 `setMemberPermissions(deviceId, id, current, allowed, controllerToken)`에 목록에서 받은 행의 permissions와 허용할 전체 목록을 전달한다.

```http
PUT /shared/v1/access/00000000-0000-4000-8000-000000000004/permissions HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{ "device_id": "00000000-0000-4000-8000-000000000002", "policy_version": 2, "revision": "00000000-0000-4000-8000-000000000021", "allowed": ["status", "launcher_open", "window", "game_stop"] }
```

성공은 204다. 403은 역할·단말·회사 차단을 확인하고 404·409 또는 응답 유실 시 다시 읽는다. 화면에서 확인한 `permission_revision`을 명령·전송의 `Link-Permission-Revision` 헤더에 보낸다. 버전이 바뀌면 기존 확인창, 실행 대기와 설치 후 자동 실행을 취소한다. 이전 버전에서 권한 필드가 없으면 편집을 숨긴다. `status_hidden=true`이면 연결 상태·장비·창 상태를 표시하지 않는다. 이때 `online=false`를 오프라인으로 해석하지 않는다. `permission_revision`이 있고 서버가 명시한 창 명령만 별도로 활성화할 수 있다. 권한 부족으로 거절된 조작의 키는 권한을 얻은 뒤에도 재사용하지 않는다.

### 공유 결정과 탈퇴

Owner와 신청자가 같은 경로를 사용한다. 최신 전체 목록에서 **신청 ID**인 `access[].id`를 고른다. `device_id`는 PC를 찾는 값이다. 아래는 Owner가 승인하는 예시다. 다른 동작은 같은 헤더를 사용하고 표에서 해당하는 본문만 보낸다. 계정과 역할은 서버가 판정한다.

```http
POST /shared/v1/access/00000000-0000-4000-8000-000000000004 HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{"decision":"approve"}
```

| 화면과 동작 | `can_manage` | `approved` | JSON 본문 |
| --- | --- | --- | --- |
| Owner 승인 | `true` | `false` | `{"decision":"approve"}` |
| Owner 거절 | `true` | `false` | `{"decision":"reject"}` |
| Owner 권한 회수 | `true` | `true` | `{"decision":"revoke"}` |
| 본인 신청 취소 · 018 1차 | `false` | `false` | `{"decision":"withdraw"}` |
| 이 PC에서 나가기 · 018 1차 | `false` | `true` | `{"decision":"leave"}` |

### 본인 신청 취소와 나가기

- **PC 공유 관리 → 승인 대기 중**에서 본인 신청을 취소한다. 첫 Owner 등록 중인 `awaiting_pc`는 런처에서 취소한다.
- **등록된 PC → 이 PC에서 나가기**는 `role: member`인 PC에만 표시한다. 승인된 본인 신청을 공유 관리 목록에서 숨겨도 원본 `access`에는 남겨 둔다. PC 카드에서 다음과 같이 신청을 찾는다.

```ts
const ownGrant = snapshot.access.find(row =>
    row.device_id === pc.id && row.can_manage === false && row.approved === true
)
const leaveId = pc.role === 'member' ? ownGrant?.id : undefined
```

1. PC 이름과 `owner_hint`를 보여 주고 확인받는다. 나가기에는 “다시 연결하려면 새 QR로 신청하고 Owner의 승인을 받아야 합니다”라고 안내한다.
2. 확인 직전에 최신 목록의 계정, PC ID, 신청 ID와 위 표의 조건을 다시 대조한다. 달라졌거나 해당 항목이 없으면 전송을 중단한다. 전송 중에는 같은 버튼을 잠근다.
3. **204 No Content**는 본문을 파싱하지 않는다. 양쪽에서 [새 전체 목록](../api/websocket.md#상태-변경과-재접속)을 적용한다. Owner에게는 해당 신청이나 구성원만 사라진다. 신청자는 해당 대기 항목을 지운다. 나가거나 회수된 경우 해당 PC의 선택·상태·명령 이력·재시도 정보도 지운다. 이전 목록이나 명령 응답이 늦게 도착해도 복원하지 않는다. 다른 PC와 저장한 휴대폰 자격은 유지한다.
4. **응답 유실 또는 404**이면 `GET /shared/v1/devices`를 다시 읽는다. 신청 ID가 사라지면 재전송하지 않는다. 취소 전에 승인이 먼저 됐다면 승인 상태를 표시하고 나가기에는 별도 확인을 받는다. 새 신청 ID로 재시도하거나 `withdraw`를 `leave`로 자동 전환하지 않는다. 401은 로그인과 `Client-Id`, 403은 해당 계정의 제어 자격을 확인한다.

나간 뒤에는 해당 PC의 명령 단건 조회와 이전 요청 키 재전송도 404다. 시작 허가 전인 명령은 재승인해도 실행되지 않는다. 이미 허가된 명령은 실행될 수 있다. 같은 PC에 새 QR로 다시 승인받으면 기존 본인 명령 결과도 조회할 수 있다.

## Owner의 PC 등록 해제

**018 2차** · 등록된 PC 카드에서 `role: owner`일 때만 제공한다. 재등록 전에 Agent 0.18.0 이상을 준비한다. 오프라인에서도 가능하다. 이름이 같은 PC가 있으면 등록 ID 끝자리와 마지막 접속 시각을 함께 표시하고 선택한 `devices[].id`를 두 요청에 그대로 사용한다.

### 1. 해제할 PC와 영향 확인

```http
POST /shared/v1/devices/00000000-0000-4000-8000-000000000002/unlink/preview HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{}
```

**200 OK** 예시다. `member_count`에는 Owner가 포함되지 않는다.

```json
{
  "device_id": "00000000-0000-4000-8000-000000000002",
  "name": "연습실 PC",
  "member_count": 2,
  "pending_count": 1,
  "confirmation_id": "00000000-0000-4000-8000-000000000005",
  "expires_in": 300
}
```

> 연습실 PC의 등록을 해제할까요? 나와 구성원 2명의 제어 권한이 사라지고 대기 신청 1건이 취소됩니다. 다시 연결하려면 PC에서 새 QR을 만들어야 합니다.

응답의 PC ID와 현재 선택, 계정, 단말, 역할을 대조하고 확인받는다. 이 PC에서 가장 최근에 발급한 확인 ID만 5분간 유효하다. 취소, 화면 이탈, 계정 전환, 대상 변경 시 확인 ID와 늦게 도착한 응답을 버린다. 확인 ID를 저장하거나 로그에 남기지 않는다.

### 2. 사용자가 해제를 확정한 뒤 전송

```http
POST /shared/v1/devices/00000000-0000-4000-8000-000000000002/unlink HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{"confirmation_id":"00000000-0000-4000-8000-000000000005"}
```

| 결과 | 처리 |
| --- | --- |
| 204 | 본문이 없다. Owner·구성원·대기자 모두 [새 전체 목록](../api/websocket.md#상태-변경과-재접속)을 적용한다. 해당 PC의 선택·기본값·이력·재시도 정보를 지운다. 다른 PC와 휴대폰 자격은 유지한다. |
| 409 `registration_changed` | 확인 ID가 만료·교체됐거나 신청·승인 상태가 바뀌었다. 인원수가 같아도 다시 미리보기를 요청하고 확인받는다. |
| 응답 유실 또는 404 | `GET /shared/v1/devices`에서 기존 PC ID가 남아 있는지 확인한다. 사라졌으면 종료하고 여전히 Owner라면 처음부터 다시 확인받는다. 동명 PC나 새 ID로 자동 재시도하지 않는다. |
| 401 또는 403 | 각각 로그인·단말 ID와 등록된 휴대폰 자격을 확인한다. |

이미 시작이 허가된 동작은 실행될 수 있다. [같은 Windows 설치에서 재등록](launcher.md#등록-해제-후-재등록)할 때는 저장한 휴대폰 자격으로 새 QR을 스캔하고 첫 Owner 신청부터 진행한다. 새 PC ID에는 이전 구성원과 명령 이력이 없다.

## 명령 제출과 결과 확인

승인된 PC의 `online`이 `true`이고 `supported_actions`에 원하는 동작이 있는지 확인한다. 아래 요청은 `devices[].id`에 해당하는 런처를 연다. 게임 종료에만 `args.revision`을 보내고 그 외 명령은 `args`에 빈 객체를 보낸다.

```http
POST /shared/v1/commands HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{
  "device_id": "00000000-0000-4000-8000-000000000002",
  "action": "launcher.open",
  "args": {},
  "request_key": "00000000-0000-4000-8000-000000000003"
}
```

사용자가 새 동작을 요청할 때마다 앱이 `request_key`로 쓸 UUID를 한 번 만든다. 전송 전에 키와 PC ID, 동작을 함께 저장한다. 응답 유실로 재전송할 때는 세 값을 모두 유지한다.

**202 Accepted** 응답의 `id`가 결과 조회에 쓰는 명령 ID다. 같은 키로 재전송하면 이미 완료된 명령이 반환될 수도 있다.

```json
{
  "id": "00000000-0000-4000-8000-000000000001",
  "device_id": "00000000-0000-4000-8000-000000000002",
  "action": "launcher.open",
  "state": "accepted",
  "outcome": null,
  "observed_at_ms": null,
  "created_at_ms": 1800000000000,
  "start_by_ms": 1800000030000,
  "updated_at_ms": 1800000000000
}
```

구독 결과가 HTTP 응답보다 먼저 도착할 수 있다. `id`를 받는 즉시 최신 `recent_commands`에서 해당 명령을 찾고, 늦게 온 접수 응답으로 완료 상태를 덮어쓰지 않는다. 최근 20건에 없거나 연결이 끊겼다면 같은 ID로 조회한다.

```http
GET /shared/v1/commands/00000000-0000-4000-8000-000000000001 HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

### 내 명령 이력

실시간 구독의 최근 20건보다 오래된 기록은 다음 요청으로 조회한다. 현재 접근 가능한 모든 PC에서 본인이 요청했고 서버가 접수한 명령을 최신순으로 받는다. 같은 명령 ID에 연결된 재시도는 한 번만 표시한다. 목록과 협상한 버전을 그대로 사용한다. 게임 시작은 v7부터, 게임 종료는 v8에서 조회한다.

```http
GET /shared/v1/commands HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Protocol: 6
```

응답의 `commands`는 구독과 같은 형식이며 제품별 상세는 포함하지 않는다. 기본 20건이며 `limit`은 1~100이다. `next_cursor`가 있으면 `?cursor=<next_cursor>&limit=20`으로 다음 페이지를 이어 붙이고, null이면 멈춘다. 새로고침은 커서 없이 시작한다. 권한 변경으로 커서가 무효가 되면 400 `invalid_page`를 받으므로 기존 목록을 비우고 첫 페이지를 다시 읽는다.

| `state` | 화면 처리 |
| --- | --- |
| `accepted`, `delivered`, `running` | 진행 중으로 표시하고 중복 요청을 막는다. |
| `succeeded` | `outcome`과 `observed_at_ms`로 실제 관찰 결과를 표시한다. 열기 성공은 `window_visible`이다. |
| `failed`, `expired` | 실패 사유나 시작 기한 만료를 표시한다. |
| `unknown` | 결과 확인 중으로 표시하고 같은 ID를 다시 조회한다. 새 키로 자동 실행하지 않는다. |

[명령별 결과 코드](../api/websocket.md#결과-코드) · [HTTP 오류 대응](README.md#문제-해결)

### 런처 종료와 다시 열기

**019 1차 · v5 이상** · v5 앱은 목록 조회와 명령 제출·단건 조회에 `Link-Protocol: 5`를 추가하고 구독은 `/shared/v1/app/events?version=5`로 연다. [구독 첫 메시지](#실시간-구독)는 유지한다.

1. v5~v7은 Owner만, v8은 PC의 완전 종료 동의와 [권한](#member-권한-관리)을 받은 Member도 가능하다. 온라인 PC에서 제어 단말 자격, `supported_actions`의 `launcher.exit`와 최신 `launcher.control`을 모두 확인한다. 미지원·오프라인·이미 종료 상태에서는 종료 버튼을 비활성화한다.
2. **Turn off Launcher**에서 PC 이름을 보여 주고 확인받는다. `allow_launch=false`이거나 `launcher.open`이 없으면 “종료 후에는 PC에서 직접 런처를 열어야 합니다”를 표시한다. `installed=false`면 설치 경로를 안내한다. 취소하면 요청하지 않는다. 확인 전에 PC나 권한이 바뀌면 다시 확인한다.
3. 위 명령 제출과 같은 인증에 버전 헤더를 추가하고 `{"device_id":"00000000-0000-4000-8000-000000000002","action":"launcher.exit","args":{},"request_key":"00000000-0000-4000-8000-000000000009"}`를 보낸다. 403 `owner_required`면 역할을 확인한다. 409 `unsupported_action`이면 지원 목록을 갱신한다. 진행 중에는 같은 PC의 추가 조작을 막는다.
4. `launcher_exited`는 프로세스 정상 종료, `launcher_already_stopped`는 요청 시 이미 종료된 경우다. `unknown`이면 같은 ID를 조회한다. 트레이·파이프 단절만으로 성공을 표시하지 않는다. 현재 상태는 새 관찰의 `launcher.state=stopped`와 `monitor=null`로 갱신하고 **PC Online**은 `online`을 따른다.
5. 사용자가 **Show**를 누를 때만 지원 목록에 있는 `launcher.open`을 요청한다. 실행 중에는 기존 창을 복원한다. 종료 상태에서 `allow_launch`와 `installed`가 모두 참이면 [현재 관리 권한](#025-원격-관리-상태)과 실행 직전 안전 검사를 거쳐 시작한다.

| 결과 | 사용자 안내 |
| --- | --- |
| `launch_disabled` | PC에서 직접 열거나 Agent 설치 화면에서 **런처가 종료된 경우 원격 열기로 실행 허용**을 선택한다. |
| `launcher_not_installed` | PC에서 실행 파일과 선택한 설치 경로를 확인한다. |
| `occupancy_unknown` | PC의 타석과 런처 연결 상태를 확인한다. |
| `session_locked`, `simulator_busy`, `update_in_progress` | Windows 잠금을 해제하거나 게임·타석 사용·업데이트가 끝난 뒤 다시 시도한다. |
| `launcher_exit_unconfirmed`, `interrupted` | 결과 미확인으로 표시하고 같은 명령의 결과를 조회한다. 자동 재실행하지 않는다. |

### 이 PC의 소프트웨어

**019 2차 · v6** · 등록된 Owner와 승인된 Member의 휴대폰에서 확인한다. v6 앱은 PC 목록·명령 제출·단건 조회에 `Link-Protocol: 6`을 보내고 구독은 `/shared/v1/app/events?version=6`으로 연다. v5의 종료 기능도 포함한다.

1. 진입·복귀와 대상 선택, 수동 새로고침 때 선택한 PC의 `online`, `supported_actions`의 `software.status`, `launcher.control.software_revision`을 확인한다. 종료 상태라면 사용자가 먼저 런처를 열어야 한다. 여러 PC를 한꺼번에 조회하지 않는다.
2. [명령 제출](#명령-제출과-결과-확인)처럼 로그인·Client-Id·제어 단말 자격을 사용한다. 본문은 `{"device_id":"<선택한 PC ID>","action":"software.status","args":{},"request_key":"<새 UUID>"}`다. 응답을 잃으면 같은 키로 재전송한다. 409이면 PC 상태와 진행 중인 명령을 확인한다.
3. 접수 응답과 구독에서 같은 ID의 `succeeded / software_checked`를 확인한다. **조회 완료**를 뜻한다. 제품별 결과는 그 명령의 `GET /shared/v1/commands/{id}`에 **같은 Link-Controller-Token과 버전 헤더**를 보내 확인한다. 일반 명령의 단건 조회에는 제어 단말 헤더가 필요 없다. 403이면 현재 단말 등록을 확인하고 404이면 목록과 권한을 다시 확인한다.
4. 상세의 `software`가 아래와 같다면 GameDay만 실행 조건을 충족했다. `ready`는 조회 시점의 상태다. `observed_at_ms`로 확인 시각을 표시한다. v6에서는 실행 버튼을 숨기고 v7에서는 [게임 실행 조건](#게임-실행-v7-api)을 추가로 확인한다.

```json
{
  "revision": "00000000-0000-4000-8000-000000000012",
  "expires_at_ms": 1800000030000,
  "products": [
    {"product":"gameday","license":"valid","state":"ready","reason":null},
    {"product":"view","license":"valid","state":"blocked","reason":"update_required"},
    {"product":"refine_plus","license":"refine_only","state":"blocked","reason":"refine_only"},
    {"product":"aimy","license":"unknown","state":"unknown","reason":"check_failed"}
  ]
}
```

| 확인한 값 | 표시와 조치 |
| --- | --- |
| `login_required`, `account_mismatch` | PC에서 휴대폰과 같은 계정으로 로그인한다. 다른 계정의 사용권은 표시하지 않는다. |
| `license_required`, `refine_only` | 현재 PC와 선택 장비의 유효 사용권 없음, 또는 통합 설치에서 Refine만 이용 가능. 만료와 미보유를 추정으로 구분하지 않는다. |
| `not_installed`, `update_required`, `update_in_progress` | 설치 필요, 필수 업데이트, 설치·업데이트 중을 구분한다. |
| `device_not_configured`, `device_disconnected`, `registration_required`, `calibration_required` | 장비 선택·연결·등록·보정 중 필요한 조치를 안내한다. |
| `dual_display_required`, `session_locked`, `simulator_busy` | GameDay의 듀얼 디스플레이, Windows 잠금, 타석 점유를 확인한다. |
| `occupancy_unknown`, `check_failed` | 타석 상태 또는 판정 근거를 확인할 수 없다. 사용권 없음으로 표시하지 말고 새로고침을 제공한다. |
| `state=running` 또는 `starting` | 실행 중 또는 준비 중이다. 다른 제품을 동시에 시작하지 않는다. |

상세는 앱 메모리에서만 보관한다. 접수 후 30초인 `expires_at_ms`가 지났거나 `software`가 없으면 지운다. 최신 `software_revision`이 달라지거나 사라질 때, PC·계정·권한 변경, 연결 단절과 화면 이탈 때도 지운다. 나중에 도착한 이전 요청의 응답은 무시한다. 서버 재시작·재접속으로 기록이 복구되어도 새로 조회해야 한다.

**게임 종료 후 자동 갱신** · 수정 WPF는 조회가 만료된 뒤에도 게임 창이 바뀌거나 마지막 창 종료 후 런처가 타석 점유를 해제하면 `launcher.control.software_revision`을 바꾼다. 다른 조건도 이 값을 바꿀 수 있으므로 신호만으로 종료나 실행 가능 여부를 확정하지 않는다.

- 앱은 PC 화면이 보이고 구독 연결과 제어 단말 자격이 유효할 때 선택한 PC만 다시 조회한다. 다른 명령이나 조회 진행 중에 값이 여러 번 바뀌면 끝난 뒤 최신 조건으로 한 번만 조회한다. 같은 값의 반복 수신과 30초 만료만으로는 요청하지 않는다.
- 화면에 복귀하거나 재연결하면 최신 목록에서 다시 시작한다. 이전 실행 성공과 `observed_at_ms`는 이력으로 유지하고, **Running**과 시작 버튼은 새 제품 판정으로만 표시한다. 게임을 자동으로 시작하거나 종료하지 않는다.
- 기존 앱은 버전 변경 시 이전 판정을 숨긴다. 같은 화면에서 새 판정을 보려면 **Check software**를 누른다. 자동 갱신에는 PC와 앱 양쪽 수정이 필요하며 기존 서울 v7과 Agent 0.19.2를 사용한다.

## 화면 개발용 예시

일반 명령 단건 조회의 **200 OK** 본문은 아래 `recent_commands` 안의 명령 객체 한 개다. [제품 조회](#이-pc의-소프트웨어)의 상세는 요청 단말의 단건 응답에만 추가된다. 전체 목록에서 `launcher`와 `monitor`는 현재 상태를 나타낸다. `monitor.state`의 `reachable`은 장비가 네트워크에 응답했다는 의미다.

```json
{
  "selected_device_id": "00000000-0000-4000-8000-000000000002",
  "devices": [{
    "id": "00000000-0000-4000-8000-000000000002",
    "name": "연습실 PC", "role": "owner", "owner_hint": "jo****@example.com",
    "mode": "launcher", "online": true, "last_seen_ms": 1800000001500,
    "supported_actions": ["launcher.open", "launcher.minimize", "launcher.maximize", "launcher.status", "device.status"],
    "launcher": { "state": "normal", "observed_at_ms": 1800000001000 },
    "monitor": { "state": "reachable", "observed_at_ms": 1800000001500 }
  }],
  "access": [],
  "recent_commands": [{
    "id": "00000000-0000-4000-8000-000000000001",
    "device_id": "00000000-0000-4000-8000-000000000002", "action": "launcher.open",
    "state": "succeeded", "outcome": "window_visible",
    "created_at_ms": 1800000000000, "start_by_ms": 1800000030000,
    "observed_at_ms": 1800000001000, "updated_at_ms": 1800000001020
  }]
}
```

## 휴대폰 관리와 이메일 OTP

**018 3차 · 서울은 이메일 인증 비활성** · 목록의 `limit: 3`은 휴대폰과 태블릿의 합산 한도다. 서울에서는 첫 QR로 등록한 단말과 기존 자격을 사용한다. 이메일 OTP가 필요한 추가·재등록·교체·해제는 메뉴를 숨긴다. 아래 2단계 이후는 격리 환경 전용이다.

### 1. 내 기기 확인

로그인만으로 휴대폰 목록을 읽을 수 있다. 로그인이나 목록 조회만으로 인증번호가 발송되지는 않는다. 기존 자격이 있으면 `Link-Controller-Token: <controller_token>`도 보내서 현재 등록을 확인한다. PC 목록과 구독은 단말의 제어 권한을 증명하지 않는다.

```http
GET /shared/v1/controllers HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

새 휴대폰에서 이전 등록을 조회한 **200 OK** 예시다.

```json
{
  "controllers": [
    {"id":"00000000-0000-4000-8000-000000000007","name":"기존 휴대폰","last_used_ms":null}
  ],
  "current_id":null,
  "registered_before":true,
  "otp_available":false,
  "limit":3
}
```

- `current_id`가 있으면 기존 등록을 재사용한다. 같은 로그인 단말 ID와 제어 자격이 남아 있는 재설치도 같다. `last_used_ms`는 서버에서 자격을 확인한 시각이다. 이전한 등록에서 `null`이면 사용 시각을 모른다고 표시한다.
- `registered_before=false`이면 첫 PC의 QR 신청으로 시작한다. 첫 Owner 승인이나 첫 Member 신청이 저장될 때 함께 등록된다. 3차 서버에서는 QR 미리보기에 선택 필드 `controller_name`으로 표시 이름을 보낼 수 있다.
- 등록 이력이 있고 `current_id=null`이면 제어를 중단하고 인증을 안내한다. 목록이 비어도 다시 QR로 등록하지 않는다. 이전 자격을 잃은 경우 같은 이름의 기기를 임의로 지우지 않는다.
- 017의 404나 `otp_available=false`에서는 인증 메뉴를 숨긴다. 발송 대상 이메일을 사용자 입력으로 받지 않는다.

### 2. 작업 선택과 발송

**격리 시험 전용** · `otp_available=true`일 때만 아래 절차를 진행한다. 서울에서 발급과 확정은 비활성이다. 발송기가 없으면 유효한 로그인과 올바른 본문에도 503 `otp_unavailable`이 반환된다. 기존 등록과 자격은 유지한다.

이름, ID 끝자리와 마지막 사용 시각을 대조하고 사용자에게 대상과 동작을 확인받는다. 대상은 `controllers[].id`로만 지정한다. 표시 이름은 앞뒤 공백과 제어 문자를 제외한 1~64자다.

| 동작 | 발급 본문 |
| --- | --- |
| 빈자리에 추가 또는 마지막 해제 후 재등록 | `{"purpose":"register","name":"새 휴대폰"}` |
| 분실·교체 또는 자격 유실 후 교체 | `{"purpose":"replace","target_id":"00000000-0000-4000-8000-000000000007","name":"새 휴대폰"}` |
| 선택한 휴대폰만 해제 | `{"purpose":"unlink","target_id":"00000000-0000-4000-8000-000000000007"}` |

```http
POST /shared/v1/controllers/challenges HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"purpose":"replace","target_id":"00000000-0000-4000-8000-000000000007","name":"새 휴대폰"}
```

교체 요청의 **200 OK** 예시다.

```json
{
  "challenge_id":"00000000-0000-4000-8000-000000000008",
  "email_hint":"in****@example.org",
  "controller_token":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
  "expires_in":300,
  "resend_after":60
}
```

마스킹한 수신처만 표시한다. 6자리 코드는 발급부터 5분간 유효하다. 60초 후 같은 경로에 다시 요청하면 계정 전체에서 직전 요청이 폐기된다. 목적이나 대상이 바뀌면 기존 요청을 취소하고 새로 발급받는다. 3대가 모두 등록됐다면 교체 대상을 먼저 선택한다.

### 3. 보안 저장과 확정

서버·계정·단말별로 요청 ID와 새 자격을 **기존 자격과 분리해 임시 저장**한 뒤 확정한다. 저장 실패 시 확정하지 않는다. 해제 시 응답의 자격은 `null`이고 확정 본문은 `{"code":"012345"}`만 보낸다. 앞자리 0을 유지한다. 인증번호는 보관하지 않는다. 원문 이메일, 인증번호, 자격은 로그·분석 이벤트·화면 캡처에 남기지 않는다.

```http
POST /shared/v1/controllers/challenges/00000000-0000-4000-8000-000000000008/confirm HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"code":"012345","controller_token":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"}
```

**204 No Content**이면 추가·교체한 자격을 활성화하고 기기 목록을 다시 읽는다. 해제한 기기가 현재 단말이면 해당 자격과 제어 버튼을 지운다. 다른 단말, PC 소유권과 Member 권한은 유지한다. 시작 허가가 이미 나간 동작은 결과가 도착할 수 있다. 등록·교체 알림을 받으면 기기 관리 화면으로 연결한다.

### 4. 응답 유실과 취소

확정 응답을 잃거나 앱이 중단되면 같은 계정과 같은 `Client-Id`로 요청 결과부터 확인한다. 서버는 새 자격을 다시 보내지 않는다.

```http
GET /shared/v1/controllers/challenges/00000000-0000-4000-8000-000000000008 HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

- `{"confirmed":true,"controller_id":"00000000-0000-4000-8000-000000000009"}`이면 임시 자격으로 목록을 조회해 `current_id`와 일치할 때만 활성화한다. 해제 완료는 `confirmed=true`와 `controller_id=null`이다. 확정 결과는 24시간 조회할 수 있다.
- `confirmed=false`이면 미확정이다. 같은 요청이 유효할 때만 사용자에게 코드 입력을 다시 받는다. 취소는 아래 요청으로 처리하고 204 뒤 임시 값만 삭제한다. 404라면 확정과 경합했을 수 있어 결과와 현재 등록을 다시 확인한다.

```http
DELETE /shared/v1/controllers/challenges/00000000-0000-4000-8000-000000000008 HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
```

| 응답 | 앱 처리 |
| --- | --- |
| 401 또는 403 `verified_email_required` | 로그인 세션과 단말을 확인한다. 인증 이메일이 없을 때는 계정에서 인증을 완료해야 한다. |
| 404 | 만료·취소·재발급·처리 완료·다른 계정 또는 단말일 수 있다. 임시 자격과 기존 자격으로 각각 등록 여부를 확인한다. 자동으로 새 요청을 만들지 않는다. |
| 409 | `first_controller_required`는 최초 QR, `controller_exists`는 등록 확인 또는 분실 교체, `controller_limit`은 교체나 해제를 안내한다. |
| 422 `invalid_code` | 코드를 다시 입력한다. 재발송과 취소로 누적 실패 횟수가 초기화되지 않는다. |
| 429 | `otp_resend_wait`는 발송 대기다. `otp_locked`이면 다섯 번째 실패부터 15분간 발급과 검증이 제한된다. `Retry-After` 초만큼 기다린 뒤 새로 발급받는다. |
| 500 또는 503 | `otp_unavailable`이면 발송이 중단됐다. 확정 결과가 불명확하면 먼저 조회한다. 정상 확인 전까지 기존 자격을 덮어쓰지 않는다. |

## 리포트 문장 해석

**서울 DEV에서 로그인한 앱은 PC를 등록하지 않고도 리포트 조건과 PC 동작을 해석할 수 있다.** [해석 API](../api/openapi.yaml?op=interpret)에는 제어 토큰과 PC 버전 협상이 필요 없다. 본문은 최대 4 KiB로, 사용자가 입력한 문장과 시간대만 보낸다. 샷, 계정 ID, PC 명령을 넣지 않는다.

```http
POST /shared/v1/assistant HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"message":"최근 일주일 드라이버 평균 캐리 알려줘","time_zone":"Asia/Seoul"}
```

```json
{"status":"ready","intent":"get_report","args":{"period_days":7,"aggregation":"average","club":"DRIVER","metric":"carry"}}
```

| 문장 | 응답과 앱 처리 |
| --- | --- |
| 최근 일주일 드라이버 평균 캐리 알려줘 | `get_report`이면 현재 계정의 휴대폰 기록에서 오늘을 포함한 7일간 드라이버 캐리를 계산한다. |
| 리포트 만들어줘 | `clarify`와 `missing: ["report_kind"]`가 오면 평균과 Power-U 중 종류를 묻는다. |
| 드라이버 평균 캐리 알려줘 | `missing: ["period_days"]`면 기간을 선택받고 응답의 클럽과 지표를 유지한다. |
| 드라이버 말고 7번 아이언으로 30일 평균 알려줘 | `reason: "confirm_change"`이면 `candidate`를 표시하고 확인 뒤 조회한다. |
| 12월 20일 리포트 | `missing: ["report_kind"]`와 `args.date`가 함께 오면 해당 날짜를 유지하고 평균과 Power-U 중 하나를 선택받는다. |
| 12월 20일 드라이버 캐리 | `get_report`의 `date: {"month":12,"day":20}`와 클럽·지표로 그날의 샷만 집계한다. |
| 2026-12-20 7번 아이언 파워유 만들어줘 | `create_report`에 `date: {"year":2026,"month":12,"day":20}`와 `club: "IRON7"`이 온다. |
| 파워유리포트 생성해줘 | `create_report`와 빈 `args`가 온다. 선택한 세션은 없다. |
| 최근 30일 7번 아이언 Power-U 만들어줘 | `create_report`와 `{"period_days":30,"club":"IRON7"}`이 온다. 기기에서 세션과 볼을 선택하고 샷을 확인한 뒤 사용자가 생성을 승인한다. |
| 게임데이 켜줘 | `pc_command`의 `args`에는 `{"action":"gameday.start"}`만 온다. 선택된 PC와 실행 조건을 다시 확인한다. |
| 지금 시뮬레이터 비어 있어? | `get_occupancy`와 빈 `args`가 온다. [타석 사용 상태](#사용-상태와-게임-종료-v8)는 따로 조회한다. |
| 30일 리포트 만들지 마 | `unsupported`이면 조회·전송·PC 동작을 시작하지 않는다. |

**날짜**는 `M월 D일`, `YYYY년 M월 D일`, `YYYY-MM-DD`를 받는다. `date`와 `period_days`는 함께 오지 않는다. 연도가 없으면 휴대폰의 오늘까지 가장 최근에 해당하는 날짜를 쓴다. 미래 날짜나 존재하지 않는 날짜는 조회하지 않는다.

**평균**은 최근 1~90일 또는 지정한 하루, 풀스윙 클럽 한 종류 또는 전체(`all`)를 지원한다. `carry`는 캐리, `total`은 총거리, `summary`는 두 지표다. 앱은 이 휴대폰에 보관한 최대 100개 세션의 샷 시각으로 날짜를 구분한다. 클럽별로 유효한 캐리·총거리가 각각 1개 이상이면 해당 지표의 산술평균과 개수를 표시한다. 누락값은 제외한다.

**Power-U**는 생성 요청의 조건만 해석한다. 서울 DEV에서 [다른 휴대폰에 검토를 요청](#휴대폰-간-리포트-요청)하거나 [원본 기기에서 생성](#power-u-생성과-첨부)한 뒤 [결과를 조회](#power-u-결과-조회)한다. 해석 결과만으로 작업을 만들지 않는다.

**PC 동작**은 런처 열기·최소화·최대화·종료와 게임 4종의 시작·종료를 제안한다. 응답에는 대상과 권한이 없다. 앱이 현재 계정·단말·선택 PC·권한과 `supported_actions`를 재확인하고 사용자의 확인을 거쳐 기존 명령 API를 사용한다. 대상이 바뀌었거나 예상하지 않은 인자가 오면 제안을 버린다. 서울에 연결한 기존 앱의 PC 문장 처리는 앱 자체 규칙을 유지한다.

문장이 256자를 넘거나 취소·복합 요청이면 전체를 거절한다. 알 수 없는 응답, 계정 변경 뒤 도착한 결과는 버린다. 400은 본문과 시간대를 확인하고 401은 세션 갱신 후 한 번만 재시도한다. 429는 `Retry-After`초 동안 기다린다. 해석은 IP당 10초에 40회로 제한한다. 구버전의 404, 503, 연결 실패 시 직접 선택을 제공한다.

## 게임 실행 v7 API

**v7 · 등록된 Owner 단말 전용** · [첫 목록의 응답](#로그인과-첫-요청)으로 v7 지원을 확인한다. Agent 0.19.2와 실행 지원 WPF가 연결돼야 한다. v4~v6 앱과 Member에게는 실행 버튼을 표시하지 않는다. 승인된 Member는 런처와 같은 계정으로 제품을 조회할 수 있다.

| 선택한 제품 | `action` | 새 실행 확인 | 이미 실행 중 확인 |
| --- | --- | --- | --- |
| GameDay | `gameday.start` | `gameday_running` | `gameday_already_running` |
| VIEW | `view.start` | `view_running` | `view_already_running` |
| Refine+ | `refine_plus.start` | `refine_plus_running` | `refine_plus_already_running` |
| AIMY | `aimy.start` | `aimy_running` | `aimy_already_running` |

### 요청과 접수 예시

사용자가 선택한 온라인 PC의 `supported_actions`와 [제품 조회](#이-pc의-소프트웨어) 결과를 함께 확인한다. 같은 단말·PC에서 만료 전이며 `revision`이 일치하고 선택 제품이 `license=valid` 및 `state=ready`일 때만 명시적으로 시작을 요청한다. 런처가 꺼져 있으면 Show 후 다시 조회한다. 로그인·연결 복구·목록 갱신만으로 실행하지 않는다.

[다운로드와 설치](#게임-다운로드와-설치)에서 **설치 후 실행**을 선택한 경우도 실행 직전에 권한과 장비를 다시 확인한다. Refine 권한만으로 Plus를 시작할 수 없다. 다른 계정의 원격 관리 승인은 실행 권한을 주지 않는다.

서울 DEV의 AIMY는 파일만 받는다. 다른 제품의 `install_supported`나 복구한 `job_action`으로 AIMY 설치 또는 실행을 예약하지 않는다.

확인한 화면에서 새로 접수한 제품·작업 ID·배포 ID를 메모리에 보관한다. 해당 작업의 설치 완료와 목록의 최신 버전이 일치하면 새로 조회한 실행 조건으로 한 번만 요청한다. 화면 이탈, 계정·PC 전환, 연결 유실, 일시정지·중단을 확인하면 자동 실행 의사를 지운다. 복귀 후에는 상태만 조회한다. 설치를 마쳐도 장비·사용권 조건이 맞지 않으면 실행하지 않는다.

이전 화면의 버튼으로 새 작업을 제어하지 않는다. 화면에 보인 작업 ID나 단계가 바뀌었으면 요청을 보내지 않는다. 같은 단계의 일시정지·재개에는 화면에 보인 순번을 유지한다. [서버가 상태 변경을 알리면](../api/game-download.md#전송-제어와-재접속) 현재 상태를 다시 조회한다. 구독 복구 후에는 끊기기 전의 늦은 응답을 무시하고, 설치가 계속 진행 중이면 자동 실행이 취소됐다는 안내만 유지한다.

설치 완료 직후 첫 조회가 중단되거나 제품 결과가 비어 있고 10초 안에 새 `software_revision`이 도착하면 해당 조건으로 한 번 더 조회할 수 있다. 이미 차단 사유를 받았거나 시작을 요청했다면 새 조회로 게임을 자동 실행하지 않는다.

```http
POST /shared/v1/commands HTTP/1.1
Host: 54.180.163.150
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Link-Protocol: 7
Content-Type: application/json

{"device_id":"00000000-0000-4000-8000-000000000002","action":"gameday.start","args":{},"request_key":"00000000-0000-4000-8000-000000000013"}
```

나머지 제품도 위 표에서 `action`을 선택하고 새 사용자 요청마다 UUID를 한 번 생성한다. `args`는 빈 객체만 허용한다. 계정·장비 ID, 경로, 실행 인자, 라이선스나 동반 실행 옵션을 받지 않는다. **202 Accepted** 예시는 다음과 같다.

```json
{"id":"00000000-0000-4000-8000-000000000014","device_id":"00000000-0000-4000-8000-000000000002","action":"gameday.start","state":"accepted","outcome":null,"observed_at_ms":null,"created_at_ms":1800000000000,"start_by_ms":1800000030000,"updated_at_ms":1800000000000}
```

### 실행 전 재검사와 중복 방지

1. 서버는 접수와 시작 허가 직전에 로그인, 등록 단말, 현재 PC의 소유권, Agent 세션, 런처 인스턴스와 판정 버전을 대조한다. 같은 단말의 최근 판정이 없거나 조건이 달라졌으면 새 실행을 허가하지 않는다. 새 명령은 조회 결과를 한 번만 사용한다. 조회 후 30초와 명령 접수 후 30초 중 먼저 오는 시각 전에 시작해야 한다. 401은 로그인, 403은 단말 또는 Owner 권한, 404는 대상 권한 상실, 409는 `device_offline`, `unsupported_action`, `launcher_session_changed` 또는 `conditions_changed`를 확인한다.
2. 계정별 동일 키와 같은 PC·동작이면 기존 명령을 돌려준다. 키를 다른 PC·제품에 쓰면 409 `request_key_conflict`다. 같은 계정의 같은 PC·동작이 진행 중이면 새 키도 기존 ID로 연결한다. 다른 동작·계정과의 경합은 409 `command_in_progress`다. 새 명령을 대기열에 넣지 않는다.
3. Agent와 WPF는 PC의 수동 시작, 다른 제품 시작, 런처 종료와 겹치지 않게 한 번에 한 건만 처리한다. 실행 직전에 같은 로그인 계정·선택 장비로 사용권을 다시 검증한다. 설치·버전, 장비 등록·연결·보정, 잠금·타석·업데이트와 제품별 조건을 재확인한다. Refine 전용 권한은 Refine+에 쓸 수 없다. 판정 불가나 대상 변경 시 중단한다.
4. 같은 세션의 대상 제품이 이미 준비됐으면 창을 바꾸거나 다시 실행하지 않고 표의 `already_running` 결과를 반환한다. 시작 중이면 해당 인스턴스만 관찰한다. 다른 게임이 점유하면 `simulator_busy`다. 선택 제품의 독립 실행만 허용한다.

### 진행 상태와 결과 복구

`accepted`는 접수, `delivered`는 Agent 수신, `running`은 실행 확인 중이다. `GET /shared/v1/commands/00000000-0000-4000-8000-000000000014`에 위 인증·버전 헤더를 보내 확인한다. 성공한 **200 OK** 예시다.

```json
{"id":"00000000-0000-4000-8000-000000000014","device_id":"00000000-0000-4000-8000-000000000002","action":"gameday.start","state":"succeeded","outcome":"gameday_running","observed_at_ms":1800000008000,"created_at_ms":1800000000000,"start_by_ms":1800000030000,"updated_at_ms":1800000008020}
```

같은 요청에서 실행 직전 사용권이 만료된 경우의 **대체 응답**이다.

```json
{"id":"00000000-0000-4000-8000-000000000014","device_id":"00000000-0000-4000-8000-000000000002","action":"gameday.start","state":"failed","outcome":"license_required","observed_at_ms":null,"created_at_ms":1800000000000,"start_by_ms":1800000030000,"updated_at_ms":1800000002020}
```

| 결과 | 판정과 후속 동작 |
| --- | --- |
| `succeeded` | 같은 사용자 세션의 제품 창 또는 제품별 준비 신호와 관찰 시각이 필요하다. 프로세스 생성만으로 완료 처리하지 않는다. |
| `failed` | [제품 조회 사유](#이-pc의-소프트웨어), `conditions_changed`, 실행 거절이 확실한 `start_failed` 또는 허가 전 단절 `disconnected_before_start`를 표시한다. 인증·조회 장애는 `check_failed`로 구분한다. |
| `expired / start_deadline_elapsed` | 접수 후 30초 내 시작하지 못했다. 이전 허가로 실행하지 않는다. |
| `unknown / interrupted` 또는 `start_unconfirmed` | 허가 후 단절 또는 90초 관찰 기한 내 준비 미확인이다. 기존 명령을 조회하고 새 프로세스를 띄우지 않는다. |

접수 응답 유실 시 원래 계정·단말·PC·동작·키를 그대로 재전송한다. ID를 받았다면 [재구독](../api/websocket.md#게임-실행-v7-프레임) 후 전체 목록과 같은 ID의 단건 결과만 확인한다. 최신 `updated_at_ms`를 적용하고 `unknown` 뒤에 도착한 같은 ID의 관찰 결과를 반영한다. 권한 상실 시 화면과 재시도 정보를 지운다. 실패 원인을 해소한 다음 새 조회와 사용자의 명시적 선택이 있어야 새 키를 만든다.

## 사용 상태와 게임 종료 v8

**서울 DEV · v8** · 게임 종료에는 v8을 지원하는 Agent와 WPF·런처 웹이 필요하다. 앱이 v8로 협상한 뒤에도 각 PC의 지원 목록을 확인한다. [제품 조회](#이-pc의-소프트웨어)를 보낸 등록 단말만 단건 응답의 `software.occupancy`를 읽는다. 유효 시간은 접수부터 최대 30초다.

**공유 게임 제어** · 같은 계정의 Owner는 기존 경로를 유지한다. 다른 런처 계정이나 승인된 Member의 실행·종료에는 PC 설정의 별도 동의가 필요하다. `device.game_control.state=approval_required` 또는 403 `game_control_required`이면 해당 PC의 **게임 제어 공유**로 안내한다. `approved`여도 실제 버튼은 `supported_actions`로 결정한다. `management`와 `game_download`는 설치 관리 및 런처 자체 종료에 쓰며 게임 실행 동의를 대신하지 않는다.

- 공유 실행에는 `args.revision`으로 바로 확인한 `software.revision`을 넣는다. v7 및 기존 동일 계정 Owner 실행은 빈 `args`를 지원한다.
- 각 휴대폰은 본인이 받은 제품 조회를 사용한다. 다른 휴대폰이 실행한 제품도 새로 조회하고 종료할 수 있다. 구독에서 PC·구성원·승인·로그인이나 `launcher.control.software_revision`이 달라지면 기존 표시와 확인창을 버린다. 사용 가능한 상태에서 다시 조회한다. 다른 단말과 겹친 조회에 한해 제한적으로 재시도한다.
- 목록, 구독, 기록에는 개인별 조회 결과를 남기지 않는다. 계정 UID·이메일·인증 정보·사용권 원문을 앱에 전달하지 않는다. 025 확장 기능은 협상한 버전을 `gameday-update`에도 보낸다.

| 상태 | 표시 |
| --- | --- |
| `free` | 시뮬레이터가 비어 있음 |
| `busy` | 사용 중. `product`는 단독 실행을 식별하지 못하면 `null`이다. `players`는 런처에서 선택한 표시 이름 목록이다. 비어 있으면 이름을 생략한다. 실제 타격자나 PC 소유자를 추정하지 않는다. |
| `unknown` 또는 필드 없음 | 확인 불가. 오프라인이면 연결 상태를 표시한다. |

실행과 종료가 허용된 Owner 또는 승인된 Member가 단독 실행 중인 제품의 **Stop**을 누르면 PC·제품 이름과 저장되지 않은 진행 상황 유실 가능성을 확인한다. `gameday.stop`, `view.stop`, `refine_plus.stop`, `aimy.stop` 중 해당 명령이 허용되고, `occupancy.stoppable=true`, 제품 일치, `license=valid`, `state=running`인 경우만 요청한다. 조회가 만료되거나 판정이 바뀌면 확인창을 닫는다.

`POST /shared/v1/commands`에 Bearer, `Client-Id`, `Link-Controller-Token`, `Link-Protocol: 8`과 아래 본문을 보낸다. 확인한 `software.revision`을 고정한다.

```json
{"device_id":"00000000-0000-4000-8000-000000000002","action":"view.stop","args":{"revision":"00000000-0000-4000-8000-000000000015"},"request_key":"00000000-0000-4000-8000-000000000016"}
```

202 접수 후 같은 ID를 구독하거나 단말 자격을 포함해 단건 조회한다. 응답만 유실되면 같은 키와 같은 판정으로 재전송한다. 403은 권한을, 409 `conditions_changed`는 최신 제품 상태를 확인한다. 422는 누락된 판정이나 허용되지 않은 인자다. 게임 창·프로세스 종료와 런처 웹의 홈 복귀가 확인되면 `succeeded / game_stopped`, 닫기 요청 실패는 `failed / stop_failed`, 결과 미확인은 `unknown / stop_unconfirmed` 또는 `interrupted`다. 미확인 시 자동 종료를 재시도하지 않는다. PC에서 확인창을 처리하거나 게임을 직접 닫은 경우에도 판정이 바뀌면 제품을 다시 조회한다.

## 게임 다운로드와 설치

**GET과 POST 모두** `/v1/devices/{device_id}/gameday-update?catalog=true`를 사용한다. `{device_id}`는 선택한 PC의 `id`다. `game_download`가 참인 등록 단말에서 먼저 GET으로 제품과 작업을 읽는다. 설치는 [원격 관리 승인](#025-원격-관리-상태)과 PC별 정책을 확인한다. v8 Member는 다운로드와 설치 권한이 구분된다. 설치 권한이 없는 단말에서는 파일만 받도록 한다.

### 요청 헤더

[첫 요청](#로그인과-첫-요청)의 `Authorization`과 `Client-Id`에 다음 헤더를 추가한다. POST에는 `Content-Type: application/json`도 보낸다. 지원하는 기능의 헤더만 GET과 POST에 동일하게 보낸다.

| 헤더 | 값 |
| --- | --- |
| `Link-Controller-Token`, `Link-Protocol` | 현재 단말의 제어 자격과 협상한 버전(7 또는 8) |
| `Link-Permission-Revision` | v8 목록에서 받은 PC의 `permission_revision`이 있으면 원문 그대로 |
| `Link-Product-Catalog`, `Link-Download-Queue` | 각각 `1`로 제품 목록과 대기열 지원을 알린다. |
| `Link-Download-Details` | `1`이면 선택 필드인 `storage`와 `job_action`을 처리한다. |
| `Link-GameDay-Setup`, `Link-View-Setup` | 신규 설치를 처리하는 제품마다 `1` |
| `Link-Refine-Setup`, `Link-Refine-Update` | Refine 통합판 설치와 Refine+ 업데이트에 각각 `1` |

### 제품 선택과 접수

1. HTTP 200에서 `catalog.pending=true`이면 조회만 반복한다. `catalog.products`의 `product`, `state`, `version`과 `release_id`로 행을 그린다. `setup` 또는 `update`에 배포 ID가 있는 항목만 선택한다. `current`, `downloaded`, `license_required`, `check_failed`는 각각 최신, 파일 수신 완료, 사용권 필요, 조회 실패다.
2. **파일만 받기**는 `start`다. 설치·업데이트는 제품의 배포 ID가 응답 최상위의 해당 제안과 일치하고 사용자가 확인한 경우만 허용한다. `setup`은 GameDay의 `gameday_setup_release`, VIEW의 `setup_release`, Refine 통합판의 `refine_setup_release`를 확인한다. `update`는 Refine+의 `update_release`를 확인한다. `install_supported` 하나로 판단하지 않는다. **AIMY는 서울 DEV에서 파일만 받는다.**
3. `queue`가 없으면 한 번에 한 건만 요청하고 `job`을 읽는다. `queue: []`이면 대기열을 사용할 수 있다. `enqueue`에 서로 다른 제품 1~5개를 넣는다. 파일만 받는 묶음과 설치·업데이트 묶음을 분리한다. Refine과 Refine+가 같은 배포를 제시하면 한 번만 넣는다.

예시는 **조회한 목록에 같은 배포 ID가 있을 때 파일만 받는 경우**다. 실제로는 항목별 UUID를 새로 만들고, 설치 경로·URL·실행 인자는 보내지 않는다. 단건 방식은 `items` 안의 객체 하나만 POST한다.

```json
{
  "action": "enqueue",
  "items": [
    {
      "action": "start",
      "release_id": "aimy-release-setup-0.1.22",
      "request_key": "22222222-2222-4222-8222-222222222222"
    }
  ]
}
```

### 진행률과 재접속

HTTP 200은 현재 상태다. 대기열 조회와 묶음 접수에서는 `job`이 null이어도 `queue[]`에 작업이 있다. `job_id`별로 최신 `seq`만 반영하고 `job_action`으로 요청 동작을 구분한다. 앱 구독이나 명령 이력과 별도로 GET을 반복한다.

| `phase` | 화면과 제어 |
| --- | --- |
| `queued`, `downloading` | 대기 또는 파일 수신 중이다. `total > 0`일 때만 `received / total`로 수신률을 표시한다. |
| `paused`, `interrupted` | 수신량을 유지하고 사용자 선택으로 재개한다. |
| `verifying`, `install_wait`, `installing`, `checking` | 파일 확인, 설치 대기, 설치, 결과 확인 단계다. 수신 100%를 설치 완료로 표시하지 않는다. 설치 허가 이후에는 취소할 수 없다. |
| `downloaded`, `completed` | 전자는 파일만 받은 상태다. 후자는 설치 완료이며 소프트웨어 상태와 [실행 권한](#게임-실행-v7-api)을 다시 확인한다. |
| `stopped`, `failed`, `repair_required` | `reason`을 표시한다. 결과가 불확실하면 PC에서 확인하고 자동으로 재설치하지 않는다. |

일시정지와 재개에는 `action`으로 `pause` 또는 `resume`을 보내고 현재 `job_id`, `seq`와 새 `request_key`를 넣는다. `cancel`에는 `job_id`와 새 키만 넣는다. 접속이 끊기거나 응답이 유실되면 먼저 GET으로 복구한다. 같은 동작을 재전송할 때만 원래 본문과 키를 그대로 쓴다. 묶음은 전체가 같아야 한다. 재접속으로 설치 후 자동 실행을 예약하지 않는다.

403이면 단말과 승인 범위를 확인한다. 409 `state_changed`, `release_changed`, `request_key_conflict`이면 목록과 원 요청을 대조한다. 422이면 본문을 고친다. 429이면 `Retry-After`를 따른다. 오프라인이나 504 뒤에는 연결 복구 후 조회부터 한다.

## 대화 동기화

**POST `/v1/chats/sync`** · 서울 DEV에서 허용된 계정만 사용한다. 대화·휴대폰 요청·결과 조회는 [첫 요청](#로그인과-첫-요청)과 같은 `Authorization: Bearer <access_token>`, `Client-Id: <client_id>`를 사용한다. 각 기기는 자신의 로그인 값을 쓴다. PC 등록과 제어 토큰, 버전 협상은 필요 없다. POST는 JSON으로 보낸다.

기기별로 동의를 받고 이후의 새 대화만 전송한다. 기존 대화는 사용자가 선택한 경우에만 전송한다. 동의를 끄면 이 기기의 송수신을 중단하고 이미 동기화된 서버 기록은 유지한다. 계정별로 `{"cursor":0,"changes":[]}`부터 시작한다. 변경은 요청당 32개 이하, 본문은 최대 256 KiB다. 다음은 이미 동의를 받은 새 대화에 질문을 추가하는 예시다. `at`은 Unix 시간(밀리초)이다.

```json
{
  "cursor": 0,
  "changes": [{
    "kind": "add",
    "id": "11111111-1111-4111-8111-111111111111",
    "chat_id": "22222222-2222-4222-8222-222222222222",
    "turn_id": "33333333-3333-4333-8333-333333333333",
    "at": 1798329600000,
    "text": "12월 26일 7번 아이언 기록을 확인해 줘"
  }]
}
```

- `id`는 변경마다 새로 발급하는 UUID다. 같은 변경을 재전송할 때는 ID와 내용을 유지한다. `add`는 발화, `answer`는 같은 `chat_id`와 `turn_id`의 결과, `delete`는 대화 전체의 삭제다. 평균은 당시 표시한 결과를 보존한다. 원본 샷이나 인증 정보를 넣지 않는다. 삭제하면 해당 대화의 대기 중인 리포트 요청도 취소된다.
- 응답의 `changes`를 순서대로 반영한다. `delete`와 `deleted`에 해당하는 대화는 지우고 늦은 응답으로 복원하지 않는다. 변경과 새 `cursor`를 함께 저장하고 `more=true`이면 이어서 조회한다. `reset=true`이면 이번 페이지부터 다시 대조한다. 미전송 변경과 이 기기에만 보관한 기록은 유지한다.
- 계정을 전환하면 이전 구독과 요청을 취소하고 늦은 응답을 버린다. 사용자별 대화, 커서, 미전송 변경, 수신 동의와 결과 캐시를 섞지 않는다. 동기화로 수신한 문장이나 명령 결과를 다시 실행하지 않는다.

<!-- link-schema:syncChats -->

## 휴대폰 간 리포트 요청

**같은 계정의 서로 다른 두 기기**를 사용한다. 원본 연습 기록이 있는 휴대폰을 수신 기기로 정한다. Owner·Member 공유 권한으로 다른 계정에 리포트를 요청할 수 없다.

1. 수신 기기에서 대화 동기화와 별도로 요청 수신에 동의하면 `POST /v1/report-devices`에 `{"receiving":true}`를 보낸다. 응답의 `device_id`는 리포트 수신 기기를 가리킨다. `false`로 해제하면 이 기기로 온 대기 요청이 거절된다.
2. 발신 기기에서 `GET /v1/report-requests`로 `targets`와 `requests`를 읽는다. `targets`의 UUID 중 하나를 `target_id`로 선택한다. `Client-Id`나 PC ID를 넣지 않는다.
3. [동기화한 발화](#대화-동기화)에 대해 `POST /v1/report-requests`로 다음 본문을 보낸다. `date`는 원본 기기의 세션 종료일, `club`은 선택 항목이다. 샷을 전송하지 않는다.

```json
{
  "request_id": "44444444-4444-4444-8444-444444444444",
  "target_id": "55555555-5555-4555-8555-555555555555",
  "chat_id": "22222222-2222-4222-8222-222222222222",
  "turn_id": "33333333-3333-4333-8333-333333333333",
  "date": "2026-12-26",
  "club": "IRON7"
}
```

HTTP 200의 `request_id`로 목록을 다시 대조한다. 수신 화면을 열거나 앱으로 돌아오면 목록을 갱신한다. 발화당 한 건이며 응답 유실 시 같은 ID와 본문을 사용한다. 목록에는 현재 기기가 보내거나 받은 요청 최대 100건이 대기 건 우선으로 표시된다. `pending`의 유효 기간은 24시간이며 `expires_at_ms`를 확인한다.

| `POST /v1/report-requests/{id}` | 본문 | 최종 `state` |
| --- | --- | --- |
| 발신 기기에서 취소 | `{"decision":"cancel"}` | `cancelled` |
| 수신 기기에서 거절 | `{"decision":"decline"}` | `declined` |
| 수신 기기에 일치하는 기록 없음 | `{"decision":"no_records"}` | `no_records` |

`{id}`는 `request_id`다. 409이면 목록을 갱신한다. 만료된 요청은 `expired`로 표시한다. 대화와 요청의 400은 입력, 401은 로그인, 404는 접근 범위와 기능 지원, 413은 본문 크기, 429는 호출 간격을 확인한다.

<!-- link-schema:receiveReports reportRequests requestReport resolveReport -->

## Power-U 생성과 첨부

서울 DEV 지정 계정은 동기화를 켠 뒤 `GET /v1/report-requests`의 `trial_creation`이 `available`일 때만 생성 버튼을 연다. `disabled`, `used`, 필드 누락 또는 오프라인이면 전송하지 않는다. 다른 폰에서 검토를 요청한 것만으로는 리포트가 만들어지지 않는다.

1. 원본 기기에서 이름·세션·볼·샷과 파일 포함 여부를 확인하고 승인하면 `POST /v1/report-jobs`로 보낸다. 최대 100세션·2,000샷이고 첨부 목록을 포함한 JSON은 2 MiB까지 받는다. 다른 폰의 요청이면 `report_request_id`와 세션별 `ended_date`를 포함한다.
2. HTTP 202의 `job_id`로 진행 상황을 조회한다. 응답 유실 시 `request_key`로 먼저 조회하고 미접수인 경우에만 같은 키와 본문으로 재전송한다. 완료 후 새 리포트는 새 키를 쓴다. 키와 본문이 충돌하거나 같은 계정의 다른 작업이 진행 중이면 409다.
3. 중지는 `POST /v1/report-jobs/{id}/stop`으로 요청한다. 이미 전송 중인 묶음까지 확인한 뒤 멈춘다. `paused`나 재로그인한 `auth_required` 작업은 `POST /v1/report-jobs/{id}/resume`으로 이어간다. `unknown`은 외부 접수 여부를 확인할 때까지 다시 보내지 않는다.

### Power-U 생성 요청 예시

**기존 앱은 그대로 사용할 수 있다.** 이번 변경을 위해 앱이나 PC 프로그램을 새로 설치할 필요가 없다. 선수 정보를 표시하려면 생성 요청의 최상위에 `user_name`, `user_hand`, `user_gender` 중 확인한 값만 추가한다. 기존 `name`은 리포트 제목으로 유지한다. 주소와 인증 방식, 응답 형식은 같다.

`POST /shared/v1/report-jobs`에 로그인한 계정의 `Authorization: Bearer …`와 `Client-Id`를 사용한다. 아래 예시는 한 세션에 한 샷을 보내는 JSON이다. 실제 요청에는 승인할 때마다 새 UUID를 만든다.

```json
{
  "request_key": "00000000-0000-4000-8000-000000000031",
  "name": "7번 아이언 연습",
  "user_name": "김하늘",
  "user_hand": "L",
  "user_gender": "F",
  "swingoptix": "X",
  "sessions": [{
    "client_created_date": "2026-12-26",
    "client_session_id": "524",
    "name": "7번 아이언",
    "show": 1,
    "color": "7EB1E7",
    "club_type": "3",
    "club": "24",
    "club_name": "IRON7",
    "ball_type": "3",
    "ball_name": "MEDIUM",
    "shots": [{
      "client_shot_id": "301",
      "client_session_id": "524",
      "show": 1,
      "ball_speed": 50, "club_speed": 40, "club_face_angle": 0,
      "side_spin": -30, "back_spin": 5000, "side_angle": 2,
      "launch_angle": 15, "dynamic_loft": 18, "attack_angle": 4,
      "impact_x": -2, "impact_y": 3, "club_path": 1, "club_lie": 6,
      "carry_distance": 140, "total_distance": 150, "side_distance": -6,
      "decent_angle": 40, "apex": 23, "flight_time": 5,
      "type": "pullhook", "shot_type": "normal", "sensor_name": "5010"
    }]
  }]
}
```

- 리포트 제목은 `name`이다. 비우면 회사 API가 UTC 날짜를 사용한다. 다른 휴대폰의 요청에 답할 때는 제목과 요청 ID, 각 세션의 종료일을 함께 보낸다. `webcam`, `swingoptix`, `uid`는 선택 항목이다.
- 선수 이름 `user_name`(최대 255자), 주손 `user_hand`(왼손 `L` / 오른손 `R`), 성별 `user_gender`(남성 `M` / 여성 `F` / 기타 `N`)은 각각 선택 항목이다. 사용자가 확인한 값만 최상위에 넣고 모르는 값은 생략한다. 이름은 제어 문자와 공백만 있는 값을 허용하지 않고 앞뒤 공백을 제거한다.
- Link는 리포트를 만든 뒤 `phase=report`에서 전달받은 선수 정보만 저장하고 세션 등록을 시작한다. 세 항목을 모두 생략하면 바로 세션을 등록한다. 다시 로그인한 뒤에는 같은 작업을 재개한다.
- 클라이언트가 클럽·볼별 세션을 구성한다. `client_created_date`는 시작일이다. `client_session_id`와 `client_shot_id`는 각각 작업 전체에서 고유한 정수 문자열이다. 샷에 상위 세션과 같은 `client_session_id`를 넣는다. Link는 입력 순서를 유지하며 샷을 최대 100개씩 나누어 보낸다.
- 필수 수치 19개는 단위 변환 전의 Power-U 값으로 보낸다. 낙하각은 `decent_angle`이다. 측정값 0은 그대로 두고 누락값을 0으로 대체하지 않는다. `type`은 구질이며 `shot_type`, `optix_x`, `optix_y`, `lie_angle`, `sensor_name`은 선택 문자열이다.
- Link가 응답에서 받은 `report_id`, `session_id`, `shot_ids`를 순서대로 연결한다. 회원 ID, 회사 발급 ID나 공유 키를 입력에 넣지 않는다. `request_key`, `report_request_id`, `ended_date`, `media`는 Link가 처리한다.
- 형식이 잘못되면 외부 생성 전에 HTTP 422와 오류 위치를 받는다. 예를 들어 `{"error":"invalid_report","field":"sessions[0].shots[0].club_speed"}`는 첫 샷의 클럽 속도를 확인하라는 뜻이다. 이전 앱에서 접수한 작업은 같은 본문과 키로 이어간다. 한 요청에 두 형식을 섞지 않는다.

<!-- link-schema:createReportJob stopReportJob resumeReportJob -->

### 파일 전송과 재시도

**서울 DEV 지정 계정** · 생성 가능한 상태에서 `report_media=true`일 때만 원본 기기에 파일 포함 선택지를 표시한다. `report_media`가 없거나 `false`이면 측정값만 보낸다. 파일이 있더라도 사용자가 측정값만 선택하면 `media`를 생략한다.

1. 파일 포함을 선택하면 샷에 `media.files`를 추가한다. 각 파일에 아래의 `endpoint`, `field`, 원본 SHA-256 소문자 64자리인 `sha256`을 넣는다. 예를 들어 MINI 첫 프레임은 `{"endpoint":"images/mini","field":"sideview00","sha256":"<원본 지문>"}`이다. 한 샷에서는 한 방향의 이미지와 좌우 영상을 합쳐 최대 38개를 보낸다. 같은 필드를 중복 예약할 수 없다. 경로·외부 샷 ID·업로드 주소를 보내지 않는다.
2. `state=files`가 되면 원본 기기가 `PUT /v1/report-jobs/{id}/files/{file_id}`에 원본 한 개를 `application/octet-stream`으로 보낸다. `file_id`는 세션·샷·파일 순서대로 0부터 센 `files.next`다. 파일당 최대 5,120,000바이트다. 승인 후 사라지거나 달라진 파일은 빈 본문으로 실패를 기록한다. 한 번에 하나만 보내며 응답 유실 시 같은 작업을 다시 조회한다.
3. 최상위 `sent / total`은 샷 수다. `files.sent / files.total`은 전체 파일 중 성공한 수이며 `files.failed`는 실패 수다. 예를 들어 4개 중 1개가 실패하면 `phase=files`, `state=partial`, `files.next=null`이다. `resume`으로 실패분만 다시 보내거나 사용자가 남은 파일 없이 완료하기로 선택하면 `POST /v1/report-jobs/{id}/finish`로 마친다. 전송 중인 파일의 응답을 기다린 뒤 완료한다. 완료하면 재개할 수 없다. 요청한 기기에서도 수신함으로 수량과 상태를 확인한다.

`409 files_not_ready`이면 작업을 다시 조회해 `phase`와 `files.next`를 확인한다. 413은 원본 크기, 415는 본문 형식, 429는 `Retry-After`를 확인한다. 파일 전송을 재시도할 때는 기존 `job_id`를 유지한다.

| `endpoint` | 허용하는 Power-U multipart `field` |
| --- | --- |
| `images` | `ballimpact`, `topview00`~`topview34` |
| `images/mini` | `ballimpact`, `sideview00`~`sideview34` |
| `videos` | `left`, `right` |

<!-- link-schema:uploadReportFile finishReportJob -->

## Power-U 결과 조회

- 기존 완료 카드 또는 요청에 연결된 `job_id`로 `GET /v1/report-jobs/{id}`를 호출한다. 기존 작업의 요청 키를 가진 경우 `GET /v1/report-jobs/by-key/{key}`를 사용할 수 있다. `request_id`와 `job_id`를 구분한다.
- 현재 계정의 응답에서 `state`, `phase`와 `sent`, `total`을 읽는다. `state="done"`이고 `result`가 있을 때만 사용자가 결과를 열 수 있다. `result.url`과 `url_key`를 대화·로그·분석 이벤트에 남기지 않는다. 다른 기기에서는 같은 계정으로 다시 조회한다.
- 401이면 로그인 갱신을 처리하고, 404이면 해당 계정에 표시할 수 없는 결과로 처리한다. 조회 실패로 생성을 재시도하지 않는다.

<!-- link-schema:reportJob reportJobByKey -->

## 모바일 연동 검수

| 순서 | 통과 기준 |
| --- | --- |
| 1. 로그인과 QR | 등록 전에도 목록과 구독이 일치한다. 첫 Owner는 PC에서, Member는 Owner 앱에서 승인한다. |
| 2. 권한과 명령 | Member 권한을 회수하면 해당 제어가 사라진다. 복구 후 창 열기 결과와 실제 창이 일치한다. 접수 202만으로 성공을 표시하지 않는다. |
| 3. 파일과 재접속 | 파일만 받으면 설치가 시작되지 않는다. 재접속 뒤 같은 작업 ID와 진행 상태가 복원된다. |
| 4. 기록과 대화 | 현재 기기의 연습 기록으로 평균을 계산한다. 다른 기기에서 같은 대화와 삭제가 반영된다. 계정을 바꾸면 이전 대화와 결과가 보이지 않는다. |
| 5. 요청과 결과 | 원본 기기에 기록이 없는 날짜로 요청하고 양쪽에서 `no_records`를 확인한다. 기존 완료 결과는 같은 계정으로 열리고 추가 외부 생성은 0건이다. |
| 6. 첨부와 복구 | 모의 환경에서 파일 4개 중 1개가 실패하면 원본 기기는 실패한 1개만 재전송한다. 요청한 기기에도 같은 작업의 완료 수량이 보인다. 측정값만 선택하면 파일 요청은 0건이다. |
