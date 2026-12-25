# 025 GameDay 모의 업데이트 API

**모바일 개발자용 · 2026-12-22 · 로컬 모의 시험 전용** · 실제 파일을 받는 버튼에는 [정식판 원격 다운로드 계약](game-download.md)을 사용한다.

[실행 방법](../work/025-wpf-game-update.md#격리-wpf와-모바일-시험) · 요청 도구(`scripts/game-install/link-trial.mjs`) · [HTTP와 Agent 메시지 타입](../../crates/protocol/src/game_trial.rs) · [검증 범위](../work/025-game-download.md#link와-wpf-연동-검증)

등록된 Owner가 **설치된 GameDay 정식판** 한 개를 업데이트하는 흐름이다. 시험용 PC에서 `1.0.0` → `1.1.0`을 모의 처리한다. 앱 대신 Node 도구가 아래 요청을 보낸다. 서울 `/shared`, 공개 OpenAPI, v7 `supported_actions`, 명령 이력, 앱 WebSocket 구독에는 추가되지 않았다. 실제 단말에서는 로컬 시험 PC의 `localhost`에 접근할 수 없다. 모바일 담당자는 응답 예시와 자동 검증의 `http.json`을 로컬 테스트 데이터로 사용할 수 있다. 실제 앱 연결 전에는 별도 지원 협상과 배포 주소를 확정한다.

## 접근과 조회

아래 예시는 기본 메모리 시험 기준이다. [설치 서비스 시험](../work/025-wpf-game-update.md#설치-서비스와-격리-화면)도 같은 로컬 주소와 Owner 검사를 쓰고 `simulated: true`를 반환한다. 이 모드에서는 요청으로 파일이나 시험 상황을 지정할 수 없다. 서명된 두 파일은 격리 WPF가 루프백 HTTP로 받아 검증한다. `pause`·`resume`·`cancel`은 기본 모드와 같은 조건으로 동작한다. `start`는 첫 시험 버전과 완료 후 다음 버전까지, `lookup`은 결과 미확인인 같은 작업에만 허용한다. `release_id`는 서명 목록의 SHA-256, `total`은 해당 EXE와 데이터의 바이트 합계다. `starts`는 시험 실행 파일의 기록을 센다. 조회는 비동기이므로 응답이 아직 `unknown`이면 GET으로 순번과 결과를 확인한다.

| 항목 | 값 |
| --- | --- |
| 기준 주소 | 도구가 실행마다 생성한 `https://localhost:<임시 포트>`. 임시 CA 신뢰는 해당 시험 프로세스에 한정한다. |
| 경로 | `/v1/dev/devices/{device_id}/gameday-update`. `device_id`는 [PC 목록](../integration/mobile.md#로그인과-첫-요청)의 선택한 PC `id`다. |
| 인증 | GET과 POST 모두 `Authorization: Bearer <access_token>`, `Client-Id: <client_id>`, `Link-Controller-Token: <controller_token>`. 같은 로그인과 QR 등록 때 받은 Owner 단말 자격을 사용한다. WPF 로그인도 Owner와 일치해야 한다. |
| GET | 본문 없이 현재 작업을 조회한다. 최초 진입, 화면 복귀, 연결 복구, 응답 유실 시 먼저 호출한다. 시작 전에는 `job: null`이다. |
| POST | `Content-Type: application/json`. 아래 동작 중 하나를 전송한다. 상태를 즉시 반환한다. HTTP 200은 현재 작업의 응답이므로 완료 판정에는 반드시 `phase`와 `version`을 사용한다. |

```http
GET /v1/dev/devices/3a50d320-0dc7-41fc-b97a-e03f513541f7/gameday-update HTTP/1.1
Host: localhost:<port>
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
```

```json
{"device_id":"3a50d320-0dc7-41fc-b97a-e03f513541f7","simulated":true,"job":null}
```

진행 중에는 0.5~1초 간격으로 GET을 한 번씩 완료한 뒤 다시 조회한다. 정지·전송 중단·결과 미확인·종료 상태에서는 자동 조회를 멈추고 사용자 조작이나 복귀 때 다시 조회한다. 앱이 화면을 닫거나 연결을 잃어도 WPF의 작업은 유지된다. 이전 세션의 시작 요청을 새 세션에서 자동 전송하지 않는다.

- 기본 메모리 시험은 WPF를 종료하면 작업과 요청 키 기록이 사라진다.
- [휴대폰 교체](../work/025-game-download.md#설치-허가-전후의-휴대폰-교체) 후 이전 단말에서 `403 controller_required`를 받으면 조회와 재전송을 멈춘다. 서명 파일 시험에서 허가 전에 원래 단말이 회수되면 파일 확인 후 `stopped/permit_denied`로 끝난다. 이전 요청을 새 단말이 재전송해도 설치 허가가 생기지 않는다. 이미 허가된 설치는 계속된다. 같은 Owner의 새 단말은 새 로그인과 단말 자격으로 같은 PC에 GET을 보낸다. 이전 단말의 시작 키를 넘겨받을 필요가 없다. 시험 기록의 `phone` 값(`original`, `replacement`)은 두 요청자를 구별하는 표식으로 HTTP 본문에는 포함되지 않는다.
- [서명 파일 다운로드](../work/025-wpf-game-update.md#격리-wpf의-http-다운로드) 중 WPF가 강제 종료되면 확인 가능한 마지막 수신분을 같은 작업의 `interrupted`로 복구한다. 정지 기록은 `paused`를 유지한다. 재개에는 복구 후 순번을 쓴다. **허가 전** WPF 또는 Agent 세션이 바뀌면 전송을 마쳐도 `stopped/permit_denied`로 끝난다. 새 설치 허가를 자동으로 요청하지 않는다.
- [시험 Agent만 재연결](../work/025-wpf-game-update.md#장시간-작업-중-agent-재연결)하는 시점이 **설치 시작 이후**라면 WPF가 결과 확인을 계속한다. `checking`이 90초를 넘거나 `409 device_offline`이 와도 실패로 처리하지 않는다. 같은 PC의 연결이 돌아오면 GET으로 확인한다. 같은 `job_id`·`release_id`에 같은 `seq`가 오면 기존 표시를 유지한다. 응답 유실로 같은 시작 요청을 다시 보낼 때도 원래 `request_key`를 사용한다.
- [설치 서비스 시험의 WPF 재시작](../work/025-wpf-game-update.md#wpf-프로세스-재시작)은 **설치 시작 후** 같은 임시 프로필의 마지막 설치 작업을 복구한다. Owner가 GET으로 다시 연결하면 서명된 조회 요청으로 결과를 확인한다. 그동안 `409 launcher_unavailable`이면 잠시 후 GET을 다시 보낸다. 이전 작업 ID와 배포 지문이 같고 순번이 증가한 응답만 반영한다. 기록이 손상돼 GET에 `409 state_changed`가 오면 자동 재시도를 멈춘다. 복구 세션은 해당 작업의 기존 시작·정지·재개·조회 키를 알아보며 새 설치를 받지 않는다.

## 요청과 응답

```http
POST /v1/dev/devices/3a50d320-0dc7-41fc-b97a-e03f513541f7/gameday-update HTTP/1.1
Host: localhost:<port>
Authorization: Bearer <access_token>
Client-Id: <client_id>
Link-Controller-Token: <controller_token>
Content-Type: application/json

{"action":"start","request_key":"c177c955-216b-459d-a003-f4f96f2ae410"}
```

**시작 직후의 200 응답**

```json
{
  "device_id": "3a50d320-0dc7-41fc-b97a-e03f513541f7",
  "simulated": true,
  "job": {
    "job_id": "f4f37af6-717f-489e-85b6-d79571cbe9ab",
    "release_id": "mock-1.1.0",
    "seq": 1,
    "phase": "downloading",
    "received": 0,
    "total": 76,
    "reason": null,
    "version": null,
    "starts": 0
  }
}
```

- `request_key`는 **한 번의 사용자 의도마다 새 UUID**를 만든다. 응답 유실 시 같은 키와 같은 본문으로 재전송하면 해당 작업의 최신 상태를 돌려준다. 재시도 후 예전 키로 조회하면 이전 작업이 반환될 수 있다. 현재 작업은 GET으로 확인한다. 거절된 요청은 키를 소비하지 않는다.
- `job_id`는 WPF가 발급하는 UUID다. 한 작업의 `seq`는 1부터 증가한다. 같은 ID의 늦은 응답은 버린다. 새 ID는 시작·명시적 재시도 또는 현재 PC 재조회로만 채택한다. 이전 작업의 순번과 비교하지 않는다.
- `received`와 `total`은 바이트 수다. 진행률은 `floor(100 × received / total)`이다. 100% 이후에도 검증·설치·결과 확인이 남는다. `starts`는 해당 작업의 모의 설치 시작 횟수다. `version`은 완료할 때만 채워진다.
- 기본 메모리 모드의 `start`와 `retry`에서만 선택적인 `scenario`를 받는다. 생략하면 `normal`이다. 시험값은 `interrupted`(40 B 중단), `corrupt`(손상), `failed`(설치 실패), `delayed`(결과 지연)다. 제품명, URL, 파일 경로, 설치 인자, 최신 버전은 받지 않는다.

### 제어 예시

다음은 각 POST의 독립적인 본문이다. 실제로는 직전 응답의 `job_id`와 필요한 경우 `seq`를 사용한다.

| 동작 | 허용 조건과 결과 |
| --- | --- |
| `start` | 작업이 없을 때 시작한다. 진행 중 새 시작 키는 거절한다. |
| `pause` | `downloading`에서 현재 수신 구간의 순번을 보낸다. 전송량이 늘어도 같은 구간이면 정지한다. |
| `resume` | `paused` 또는 `interrupted`의 정확한 순번을 보낸다. 같은 ID와 수신량에서 `downloading`으로 돌아온다. |
| `cancel` | 수신·정지·중단·파일 확인 중에 가능하다. `permitted` 이후에는 거절한다. |
| `retry` | 기본 메모리 모드의 `stopped` 또는 `failed`에서만 사용자가 다시 요청한다. 새 ID와 0 B로 시작한다. 서명 파일 시험은 `409 state_changed`로 거절한다. |
| `lookup` | `unknown`에서 같은 ID의 모의 설치 결과만 다시 대조한다. 재설치하지 않는다. |

```json
{"action":"pause","request_key":"c177c955-216b-459d-a003-f4f96f2ae411","job_id":"f4f37af6-717f-489e-85b6-d79571cbe9ab","seq":6}
```

**정지 응답과 재접속 후 GET 예시**

```json
{"device_id":"3a50d320-0dc7-41fc-b97a-e03f513541f7","simulated":true,"job":{"job_id":"f4f37af6-717f-489e-85b6-d79571cbe9ab","release_id":"mock-1.1.0","seq":7,"phase":"paused","received":20,"total":76,"reason":null,"version":null,"starts":0}}
```

```json
{"action":"resume","request_key":"c177c955-216b-459d-a003-f4f96f2ae412","job_id":"f4f37af6-717f-489e-85b6-d79571cbe9ab","seq":7}
```

응답 `seq=8`은 `downloading`, `received=20`이다. 다음 수신에서 `seq=9`, `received=24`가 된다. 이때 취소하면 `stopped`, `reason=canceled`, `starts=0`이다.

```json
{"action":"cancel","request_key":"c177c955-216b-459d-a003-f4f96f2ae413","job_id":"f4f37af6-717f-489e-85b6-d79571cbe9ab"}
```

```json
{"action":"retry","request_key":"c177c955-216b-459d-a003-f4f96f2ae414","job_id":"f4f37af6-717f-489e-85b6-d79571cbe9ab","scenario":"failed"}
```

**실패 후 GET 예시**

```json
{"device_id":"3a50d320-0dc7-41fc-b97a-e03f513541f7","simulated":true,"job":{"job_id":"ea34843e-7b40-4406-a863-5299a3a733d1","release_id":"mock-1.1.0","seq":24,"phase":"failed","received":76,"total":76,"reason":"installer_failed","version":null,"starts":1}}
```

```json
{"action":"retry","request_key":"c177c955-216b-459d-a003-f4f96f2ae415","job_id":"ea34843e-7b40-4406-a863-5299a3a733d1","scenario":"delayed"}
```

새 작업이 `unknown`, `reason=permit_unconfirmed`가 되면 해당 작업에 `lookup`을 전송한다.

```json
{"action":"lookup","request_key":"c177c955-216b-459d-a003-f4f96f2ae416","job_id":"502128ca-ad04-4887-9c3d-afe5381f632b"}
```

**결과 확인 응답**

```json
{"device_id":"3a50d320-0dc7-41fc-b97a-e03f513541f7","simulated":true,"job":{"job_id":"502128ca-ad04-4887-9c3d-afe5381f632b","release_id":"mock-1.1.0","seq":25,"phase":"completed","received":76,"total":76,"reason":null,"version":"1.1.0","starts":1}}
```

### 다운로드 중단과 파일 손상

자동 시연의 `http.json`은 JSON 응답을 받은 순서대로 기록한다. 각 항목의 `method`, POST의 `body`, HTTP `status`와 `response`를 사용한다. 아래 수신량은 76 B 모의 파일 기준이다. 실제 화면은 응답의 `total`을 기준으로 계산한다.

| 상황 | 응답과 다음 동작 |
| --- | --- |
| 전송 중단 | `interrupted`, 40 / 76 B, 52%에서 진행률을 유지한다. 이전 일시 정지 시점의 순번으로 재개하면 `409 state_changed`가 온다. 현재 작업을 GET으로 확인한다. |
| 이어받기 | 사용자가 다시 요청하면 중단 시점의 `job_id`와 `seq`로 `resume`을 보낸다. 같은 배포본을 40 B부터 이어받는다. 수신량이 늘면 새 순번의 진행률로 갱신한다. |
| 파일 손상 | 100%에서 파일 검증 후 `stopped`, `reason=file_corrupt`, `starts=0`이면 파일 확인 실패를 표시한다. 같은 키의 재전송은 중단된 결과를 반환한다. 사용자가 다시 시도할 때만 새 키의 `retry`를 보낸다. |

## 화면과 오류 처리

| `phase` | 표시와 처리 |
| --- | --- |
| `downloading`, `paused`, `interrupted` | 다운로드 중, 일시 정지됨, 전송 중단. 수신량을 유지하고 위 조건대로 제어한다. |
| `verifying`, `permitted` | 파일 확인 중, 설치 준비 중. 파일 확인까지만 취소할 수 있다. |
| `installing`, `checking` | 설치 중, 설치 결과 확인 중. 제어 버튼을 숨긴다. |
| `stopped` | `canceled`는 사용자 취소, `file_corrupt`는 파일 확인 실패다. 설치 서비스 시험의 `permit_denied`는 설치 직전 허가를 받지 못한 상태다. 권한과 연결 상태를 확인하고 자동 재시도하지 않는다. 모두 `starts: 0`이다. |
| `failed` | `installer_failed`. 이전 버전 유지가 확인됐다. |
| `unknown` | 결과 미확인. 같은 ID로 결과 확인만 허용한다. |
| `repair_required` | 설치 서비스 시험에서 `user_registration`이면 적용 결과와 임시 사용자 등록이 다르다. 복구 필요를 표시하고 재설치와 실행을 막는다. |
| `completed` | 목표 버전 확인 후 완료를 표시한다. 기본값은 `1.1.0`, 설치 서비스 시험의 두 번째 목표는 `1.2.0`이다. 게임을 자동 실행하지 않는다. |

예를 들어 이전 작업을 취소하면 HTTP 409와 `{"error":"state_changed"}`를 받는다. HTTP 오류를 게임 설치 실패로 기록하지 않는다.

| HTTP | 오류와 처리 |
| --- | --- |
| 401 / 403 | 로그인 확인, `controller_required`는 단말 등록 확인, `owner_required`는 Owner만 허용. |
| 404 | 개발 경로 비활성 또는 미지원. 기능을 숨긴다. |
| 409 | `account_mismatch`는 PC 로그인 확인. `device_offline`, `launcher_unavailable`, `registration_changed`는 연결과 PC 목록부터 확인. `unsupported_action`이면 업데이트 기능만 숨기고 기존 제품 조회·실행은 지원 목록을 따른다. `update_in_progress`는 Agent 교체 예약 중이다. |
| 409 | `state_changed`는 GET으로 재동기화, `request_key_conflict`는 서로 다른 요청이 같은 키를 사용한 오류다. `trial_full`은 성공한 요청 키 256개에 도달한 상태다. 시험을 종료하고 새 세션을 연다. |
| 400 / 415 / 422 | JSON 구문·콘텐츠 형식·스키마 오류. 응답이 일반 텍스트일 수 있다. |
| 429 / 503 / 504 | `Retry-After`가 있으면 따른다. 혼잡 또는 `trial_timeout`이면 GET부터 재개한다. 서버는 한 번의 응답을 최대 5초 기다린다. |

**내부 전송** · 시험 Agent는 기존 WSS의 `hello` 협상(v6 이상)에 더해 `Link-Game-Update-Trial: 2`를 보낸다. 시험 헤더가 없거나 이전 값이면 업데이트는 `409 unsupported_action`이다. 개발 서버와 시험 Agent를 함께 빌드한다. 일반 v7 동작 목록은 그대로다.

- `game_update_trial`과 `game_update_trial_reply`는 `call_id`로 연결한다. 서명 시험의 신규 시작 응답에만 내부 표식 `check_install`이 붙는다. 서버가 원래 단말을 해당 Agent 세션에 보관한다.
- 파일 일치 확인 후 Agent가 `game_update_trial_check`로 시작 호출 ID, 런처 인스턴스, 작업 ID와 배포 지문을 보낸다. 서버는 한 번만 판정해 `game_update_trial_decision`으로 응답한다. 유효한 승인을 4초 이내에 받아야 PC의 시험 발급자가 서명한다. 조회·재전송은 원래 단말을 바꾸지 않는다.
- 앱은 이 프레임을 직접 보내지 않는다. 허가 전 세션 소실·기한 초과 시 시작하지 않는다. 복구 정보와 조회 전용 요청만 임시 폴더에 남긴다. 운영용 서명·허가 저장과 앱 푸시는 후속 설계 대상이다.
