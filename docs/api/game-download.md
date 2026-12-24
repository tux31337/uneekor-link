# 정식판 원격 다운로드

**025 · 2026-12-23 · 서울 DEV** · 검수 PC와 최초 설정 · [HTTP 처리](../../crates/server/src/shared_pc/game_download.rs) · [메시지](../../crates/protocol/src/game_download.rs)

서울 DEV는 `/shared/v1/devices/{UUID}/gameday-update`의 GET·POST만 전달한다. `gameday-install`은 404다. 기존 정식판 수신 계약과 서명된 소형 패키지 설치 시험을 구분한다.

## VIEW 신규 설치 요청

서울 DEV에서 `LINK_GAME_DOWNLOAD=1`과 `LINK_VIEW_SETUP=1`, 검수 Agent와 WPF에서 `UNEEKOR_LINK_VIEW_SETUP=1`을 사용한다. 최초 설정을 연결한 작업본은 기본 프로필에서 같은 Windows 사용자의 동의 기록과 보호된 런처를 확인한다. Agent 연결과 앱·SDK의 `gameday-update?catalog=true` GET·POST에 `Link-View-Setup: 1`이 필요하다. PC에 승인된 도구와 Windows 작업이 없으면 VIEW는 다운로드 전용이다.

동일 계정으로 다시 로그인하면 수신 기록을 유지하고 이전 설치 허가는 만료한다. 명시적 로그아웃과 계정 변경 때는 복구 기록과 해당 임시 파일을 정리한다. 설치 중이거나 복구가 필요하면 결과 확인을 위한 기록을 보존한다.

VIEW를 제거한 뒤 같은 버전을 다시 설치할 때도 현재 PC의 제품별 응답을 확인한다. 이전 작업의 `job.phase="completed"`는 이력으로만 취급한다. 새 설치 제안이 있으면 Owner가 **지금 설치**를 누를 때 새 `request_key`로 요청하고 새 작업의 일회성 허가를 받는다. 목록을 조회하거나 화면에 다시 들어갈 때는 설치를 요청하지 않는다.

Owner가 `install_supported=true`, `setup_release="view-release-setup-2026.7.30"`, `view`의 `state="setup"`과 동일한 배포 ID를 받았을 때만 아래 요청을 보낸다.

```json
{"action":"setup","request_key":"11111111-1111-4111-8111-111111111111","release_id":"view-release-setup-2026.7.30"}
```

서버가 `setup_session`을 전달한다. PC는 동일 배포의 완료 캐시를 우선 확인하고 단일 EXE 1,380,713,424바이트의 해시와 발행자를 검증한다. 아래 업데이트와 동일한 일회 허가와 결과 검사를 거쳐야 `completed`, `starts=1`, `version="2026.7.30"`을 반환한다. `start`나 기존 완료 이력으로는 설치하지 않는다.

## Refine 업데이트 요청

**서울 DEV 서버 활성화 · PC별 기본 꺼짐** · 기존 [제품별 다운로드](#제품별-다운로드)와 같은 `/v1/devices/{device_id}/gameday-update?catalog=true`를 쓴다. 서버의 `LINK_GAME_DOWNLOAD=1`과 `LINK_REFINE_UPDATE=1`, Agent·WPF의 `UNEEKOR_LINK_REFINE_UPDATE=1`, WPF의 기존 다운로드 설정과 PC 최초 설정이 필요하다. Agent는 연결할 때, 앱·SDK는 제품 목록 GET·POST에서 `Link-Refine-Update: 1`을 보낸다.

등록된 Owner가 받은 응답에서 `install_supported=true`, `update_release="refine_plus-release-update-2.4.3"`이고 `refine_plus` 제품의 상태가 `update`이며 배포 ID가 일치할 때만 **업데이트**를 아래 요청으로 보낸다. 같은 동작을 재전송할 때는 최초 UUID를 유지한다.

```json
{"action":"update","request_key":"11111111-1111-4111-8111-111111111111","release_id":"refine_plus-release-update-2.4.3"}
```

- `start`는 계속 다운로드만 한다. 이전 `downloaded` 결과에서 자동으로 설치를 시작하지 않는다. 새 `update` 요청은 캐시가 있어도 고유 작업 ID와 최종 허가를 받아야 한다. 지원되지 않는 동작·다른 배포는 409, Member는 403, 경로나 인자 등 정의되지 않은 요청 필드는 422다.
- 서버는 협상된 요청의 `game_download`에 `update_session`을 넣는다. WPF는 파일 검증과 사용권 재확인 뒤 `game_install_check`와 `game_install_decision`을 통해 등록 단말·Owner·세션·런처·작업·요청에 묶인 일회 허가를 받는다. 별도 `gameday-install` 시험 경로는 열지 않는다.
- 허가를 기다릴 때는 `verifying`이다. 실제 실행 응답 이후 `starts=1`과 `installing`, 종료 후 `checking`을 표시한다. 설치 중에는 취소할 수 없다. 정상 종료와 등록 정보·파일·런처 재판정이 모두 맞아야 `completed`, `version="2.4.3"`이다. 허가 후 결과가 불확실하거나 버전이 다르면 `repair_required`로 남긴다. 실행 이력이 있는 응답은 `install_supported=true`여도 새 `update_release`가 없으면 다음 설치를 요청하지 않는다.

## 작업 단계별 표시

**025 · 2026-12-24 · Link와 모바일 연동 기준** · `gameday-update?catalog=true`의 GET·POST 모두 [작업 정보](../../crates/protocol/src/game_download.rs)의 `job.phase`로 표시를 결정한다. `received`와 `total`은 수신한 바이트와 전체 파일 바이트다. 파일 확인부터 설치가 끝날 때까지 두 값이 같을 수 있다. 설치 진행률과 남은 시간은 제공하지 않는다.

| `job.phase` | 사용자에게 보일 상태 | 수치와 게이지 |
| --- | --- | --- |
| `downloading` | 다운로드 중 | `floor(100 × received / total)`, 수신량과 전체 용량. `total > 0`일 때만 계산한다. |
| `paused` / `interrupted` | 일시정지됨 / 전송 중단 | 마지막 수신량과 퍼센트를 고정한다. 재개 후 새 응답에 맞춰 갱신한다. |
| `verifying` | 파일 확인 중 | 용량과 숫자를 숨기고 움직이는 게이지를 보인다. 설치 허가를 기다리는 시간도 포함한다. |
| `installing` | 설치 중 | 설치기 실행을 확인한 상태다. 움직이는 게이지만 보이고 취소와 재시작을 제공하지 않는다. |
| `checking` | 설치 결과 확인 중 | 설치기 종료 후 PC에서 버전과 설치 결과를 확인한다. 숫자 없는 게이지를 유지한다. |
| `downloaded` | 다운로드 완료 · 설치 안 함 | 게이지를 없앤다. `starts=0`이며 설치가 완료된 상태로 처리하지 않는다. |
| `completed` | 설치 완료 · `job.version` | 게이지를 없앤다. 소프트웨어 상태를 새로 조회해 실행 가능 여부를 판단한다. |
| `stopped` / `failed` / `repair_required` | 중단 사유 / 설치 실패 / PC에서 결과 확인 필요 | 게이지를 없애고 `reason`을 안내한다. 결과가 불확실하면 재설치를 자동 요청하지 않는다. |

- 보관 파일을 쓰면 `verifying`이나 `installing`부터 관측될 수 있다. 단계별 소요 시간과 순서를 가정한 타이머를 두지 않는다. 같은 `job_id` 안에서는 이전 `seq`로 돌아가지 않는다. 오래 머무는 단계에서 같은 순번이 반복되는 것만으로 오류를 판정하지 않는다.
- `job=null`이면 작업 게이지를 숨긴다. 재접속하면 GET으로 현 상태를 확인한다. 조회가 끊기면 마지막으로 확인한 단계와 연결 상태를 구분하고 설치가 진행 중이거나 끝났다고 추정하지 않는다.
- [실기 사례](../work/025-game-download.md#refine-243-설치-결과와-진행-표시)의 Refine+는 15.43 GiB 수신 뒤 설치에 8분 56초가 걸렸다. 이때 `installing` → `checking` → `completed`에서 수신량 표시는 모두 숨긴다. `operation`, `install_supported`, `catalog.products[].state`는 요청 종류나 지원 상태를 판별할 때 사용한다.

## 제품별 다운로드

**2026-12-24 Link WPF 작업본** · 현재 PC에 활성화된 제품별 사용권이 있으면 장비 미선택·미연결 상태에서도 `catalog.products`에서 설치·업데이트·최신 여부를 확인할 수 있다. 사용권이 없으면 `license_required`, 조회가 실패하면 `check_failed`다. 앱은 전송 버튼을 이 목록과 배포 ID로 결정한다. 게임 시작에는 별도로 새 실행 가능 여부 조회와 장비 확인이 필요하다. AppTeam PC에서는 장비를 연결해 실기로 검수했고, [미선택·미연결 조건](../work/025-game-download.md#장비-없이-다운로드-가능-여부-확인)은 격리 환경에서 검사했다.

**2026-12-23 서울 DEV 배포** · [기존 인증·제어 본문](#요청)과 PC별 활성화 설정을 유지한다. 등록된 Owner 앱과 SDK의 `softwareDownload(deviceId, controllerToken, control?)`는 GET·POST 모두 `/v1/devices/{device_id}/gameday-update?catalog=true`를 쓴다. Caddy는 경로로만 매칭하고 쿼리를 전달하므로 [서울 설정](../../deploy/shared/025-download.caddy)을 그대로 쓴다. 설치 경로와 다른 메서드를 열지 않는다. 기존 `gameDownload`는 쿼리를 붙이지 않는다.

- Agent v6 이상에서 기존 `Link-Game-Download: 1`과 `game_download` 프레임을 쓴다. 새 서버는 목록 요청에만 `catalog: true`를 추가한다. C# Agent가 필드를 그대로 파이프로 전달한다. 이전 서버나 WPF의 응답에 `catalog`가 없으면 GameDay 전용으로 표시한다.
- `catalog.pending=true`이면 `products=[]`이고 조회만 반복한다. 완료 후 제품별 `state`는 `setup`(Download), `update`(Update), `current`, `downloaded`, `license_required`, `check_failed` 중 하나다. 처음 두 상태에서만 제품의 `release_id`를 시작 요청에 사용한다. 표시 버전은 `version`이다. Refine과 Refine+는 2.4.0 이상에서 공통 배포 ID를 제시할 수 있다. 구형 Refine의 통합 전환은 Update 표시와 Setup 패키지를 함께 사용한다.
- 최상위 `release_id`와 `total`은 현재 작업에 속하고 작업이 없으면 둘 다 null이다. `job`은 PC당 하나이고 진행 중 다른 제품 시작은 거부한다. 앱 재연결 시 GET으로 복원한다. 앱 작업본은 수신과 일시정지 중 응답을 받은 뒤 0.5초, 중단·검증·설치 중 1.5초, 유휴 시 30초 뒤에 다시 조회한다. 런처에서 조작해도 같은 작업의 최신 순번을 사용한다. 조회 사이에 일시정지와 재개를 모두 하면 다음 조회에는 재개된 상태가 보인다. 앱이 종료돼도 WPF가 수신을 계속한다. WPF 재시작으로 중단된 작업은 명시적 재개가 필요하다.
- 시작 시 서버는 네 제품과 배포 ID 형식, Owner·단말·세션·창을 확인한다. WPF는 PC가 조회한 목록에서만 배포 ID를 선택한다. 시작·재개 직전 자격과 버전, 파일 구성과 ETag를 다시 확인한다. 변경 시 작업이 중단되거나 409가 반환된다. URL·경로·설치 인자 추가는 422다. 수신 성공은 `phase=downloaded`, `reason=hash_unverified`, `starts=0`, `version=null`이다. 파일 재검사와 발행자 검증은 구분한다.

응답 예시의 버전은 설명용이다.

```json
{
  "device_id": "11111111-1111-4111-8111-111111111111",
  "simulated": false, "install_supported": false,
  "job": null, "release_id": null, "total": null,
  "catalog": {
    "pending": false,
    "products": [
      {"product":"gameday","state":"setup","release_id":"gameday-release-setup-2026.11.9","version":"2026.11.9"},
      {"product":"view","state":"current","release_id":null,"version":"2026.7.30"},
      {"product":"refine","state":"update","release_id":"refine_plus-release-update-2.5.1","version":"2.5.1"},
      {"product":"refine_plus","state":"update","release_id":"refine_plus-release-update-2.5.1","version":"2.5.1"}
    ]
  }
}
```

## 격리 설치 시험

[앱 PC 탭](../../../uneekor-mobileapp/src/features/pc/components/game-install.tsx)과 [SDK](../../packages/mobile-client/src/index.ts)는 등록된 Owner의 PC 목록에 `game_install: true`가 있을 때만 시험 기능을 사용한다. Debug 루프백 서버·시험 Agent·격리 WPF를 함께 실행한다. 앱의 기존 로그인과 QR로 허가된 단말의 세 가지 인증 헤더는 [수신 요청](#요청)과 같다.

- `GET /v1/devices/{device_id}/gameday-install`은 처음 열 때와 화면 복귀, 응답 유실 후에 조회한다. 진행 중에는 앱에서 1.5초 간격으로 갱신한다. 조회만으로 시작·재개·허가하지 않는다.
- 같은 경로에 JSON을 POST한다. 최초 시작은 `{"action":"start","request_key":"<새 UUID>","release_id":"<조회한 정확한 배포 ID>"}`다. 시험에서 제공한 유형 하나만 선택 가능하다. 설치 경로, URL, 실행 인자와 임의 제품·버전은 받지 않는다.
- `pause`와 `resume`은 각 동작의 새 `request_key`, 해당 `job_id`와 현재 `seq`를 보낸다. `cancel`은 새 키와 `job_id`만 보낸다. 이미 허가된 작업은 취소할 수 없다. 같은 동작의 응답이 불분명하면 먼저 조회하고 같은 키로 재시도한다.
- 응답에는 `device_id`, `simulated: true`, `install_supported: true`, `operation`과 `release_id`, `job`이 있다. `setup`은 `fixture-gameday-setup-2026.11.9`, `update`는 `fixture-gameday-update-2026.11.9`다. 미설치나 잔여 파일을 이유로 유형을 바꾸지 않는다.
- 최초 `job`은 `null`이다. 작업이 있으면 `job_id, release_id, seq, phase, received, total, starts, reason, version`을 읽는다. `downloading`에서 정지하면 `paused`, 전송 중 통신이 끊기면 `interrupted`이며 같은 연결에서 명시적으로 재개한다. `verifying`까지는 취소를 요청할 수 있다. 이후 `installing`, `checking`을 거쳐 `completed`와 확인한 버전을 표시한다. 100% 수신만으로 성공 처리하지 않는다.
- `stopped`는 적용 전 중단, `failed`는 적용을 시작한 뒤 실패, `repair_required`는 복원 근거를 확인할 수 없는 상태다. 마지막 경우에는 시작 버튼을 숨긴다. 약관·구성 요소·방화벽·폴더 권한 누락은 각각 `terms_required`, `prerequisites_required`, `firewall_required`, `permission_denied`로 구분한다.
- 단말 권한 거절은 403, 배포·연결·순번 불일치나 늦은 취소는 409, 요청 형식 오류는 422다. 검증할 수 없는 WPF 응답은 502, 응답 시간 초과는 504다. 권한이 바뀌면 이전 사용자의 화면 상태와 재시도 키를 폐기한다.

아래는 기존 `gameday-update` 전용 계약이다.

## 요청

등록된 Owner의 기기 목록에 `game_download: true`가 있으면 앱은 PC 탭에서 **다운로드**를 표시한다. 서버는 다운로드 경로가 활성화되고 Agent가 다운로드를 지원하며 런처 인스턴스가 확인된 경우에만 이 필드를 보낸다. PC 수신 설정과 제품 자격은 WPF 요청 시 별도로 확인한다. 격리 설치 시험의 `game_install`과 동시에 표시하지 않는다. SDK의 `gameDownload(deviceId, controllerToken, control?)`은 control 생략 시 조회한다.

등록된 Owner 단말에서 선택한 PC의 `id`를 쓴다. GET과 POST 모두 같은 로그인의 `Authorization: Bearer <access_token>`, `Client-Id: <client_id>`, QR로 받은 `Link-Controller-Token: <controller_token>`이 필요하다. PC의 로그인도 Owner와 일치해야 한다.

| 동작 | 메서드와 경로 | 본문 |
| --- | --- | --- |
| 조회 | `GET /v1/devices/{device_id}/gameday-update` | 없음. 처음 열 때, 화면 복귀와 연결 복구, 응답 유실 후에 먼저 조회한다. |
| 제어 | `POST /v1/devices/{device_id}/gameday-update` | `Content-Type: application/json`으로 아래 한 가지 동작만 전송한다. |

```json
{"action":"start","request_key":"c45a7353-d184-424b-bd5d-143e20af80dc","release_id":"gameday-release-update-2026.11.9"}
```

| action | request_key 외 필수 필드 | 처리 |
| --- | --- | --- |
| `start` | 조회한 `release_id` | 기존 정식판 업데이트만 지원한다. 이미 진행 중이거나 수신을 마쳤으면 기존 작업을 반환한다. 중단된 작업 다음에는 새 키가 필요하다. |
| `pause` | `job_id`, `seq` | 같은 수신 구간에서 관측한 순번을 허용한다. 이어받기 전에 보낸 오래된 정지는 거절한다. |
| `resume` | `job_id`, `seq` | `paused` 또는 `interrupted`에서 최신 순번과 일치해야 한다. |
| `cancel` | `job_id` | 수신·정지·중단·검사 중에만 가능하다. 임시 파일 정리는 비동기다. |

조작마다 새 UUID를 만들고 응답이 유실된 동일 조작만 **같은 키와 본문**으로 재전송한다. 응답은 해당 작업의 최신 상태다. 사용자 동작 없이 새 키로 다시 시작하지 않는다. URL, 경로, 인수, `scenario`, 설치와 임의 재시도 명령을 받지 않는다.

**취소 응답이 끊긴 경우** · 서버는 접수 기록이 있는 취소 가능 작업의 취소 요청 키를 PC에 전달하기 전에 저장한다. 취소 완료 표시는 같은 작업에서 `stopped / canceled`를 확인한 뒤에만 한다. 응답을 받지 못하면 GET으로 확인하고 아직 취소할 수 있을 때 같은 키로 재전송한다.

## 응답

GET과 POST의 HTTP 200 응답 형식은 같다. 시작 전에는 `job`이 `null`이다. 예시는 실제 정지 시점의 수신량이다.

```json
{
  "device_id": "3a50d320-0dc7-41fc-b97a-e03f513541f7",
  "simulated": false,
  "install_supported": false,
  "release_id": "gameday-release-update-2026.11.9",
  "total": 7681888456,
  "job": {
    "job_id": "0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361",
    "release_id": "gameday-release-update-2026.11.9",
    "seq": 263,
    "phase": "paused",
    "received": 4268846,
    "total": 7681888456,
    "reason": null,
    "version": null,
    "starts": 0
  }
}
```

- `downloading`, `paused`, `interrupted`에서만 [수신량과 퍼센트](#작업-단계별-표시)를 표시한다. 누적 바이트를 32비트 정수로 변환하지 않는다.
- `verifying`은 파일 확인 중이다. `downloaded`와 `hash_unverified`는 **다운로드 완료**까지만 뜻한다. 독립적인 배포처 해시가 없어 설치를 허용하지 않는다. 설치 버전은 `null`, 실행 횟수는 0이다.
- `stopped`는 종료다. 취소는 `canceled`, 그 밖에는 `file_corrupt`, `disk_full`, `not_installed`, `license_required`, `release_changed`, `check_failed`, 세션·점유 변경 등 사유를 확인한다. POST 성공 뒤에도 PC가 설치 여부와 권한을 비동기로 검사한다.
- 진행 화면에서는 [제품별 다운로드](#제품별-다운로드)의 조회 간격에 따라 직전 GET이 끝난 뒤 다시 조회한다. 설치와 결과 확인 중에도 최종 상태까지 조회한다. 퍼센트가 한동안 같아도 새 작업을 만들지 않는다.
- **WPF 재시작 후** 같은 Windows 사용자·PC 등록·런처 계정으로 GET부터 호출한다. 수신 중이던 작업은 같은 ID의 `interrupted`, 명시적으로 정지한 작업은 `paused`로 복구한다. 최신 순번으로 사용자가 `resume`을 선택할 때만 이어받는다. 이전 시작 키 재전송으로 재개되지 않는다. 완료한 파일도 재시작 후 `verifying`으로 돌아갈 수 있다. GET은 원본 요청·설치를 시작하지 않는다. 보관본 검증에서 손상된 사본은 `stopped / file_corrupt`였다. 명시적 로그아웃 시 복구 기록과 해당 임시 파일을 정리한다.
- 403 `controller_required`·`owner_required`는 단말 자격·소유권, 409 `account_mismatch`는 로그인 불일치다. 409 `simulator_busy`·`occupancy_unknown`·`session_locked`·`update_in_progress`면 사용 상태를 먼저 해결한다. `state_changed`·`request_key_conflict`·`release_changed`는 최신 상태와 원 요청을 대조한다. 404 또는 409 `unsupported_action`이면 미지원으로 처리한다. 422는 요청 형식 오류다. 429는 `Retry-After`를 따른다. 오프라인·런처 미응답·504는 복구 후 GET으로 확인한다.

### 설치 가능 여부

WPF가 판정을 지원하면 `job`과 같은 수준에 선택 문자열 `install_review`가 온다. 기본 경로는 WPF에 내장된 배포 요건을 확인한다. `stopped / not_installed`에서는 신규 설치로 전환하지 않는다. `downloaded / hash_unverified`에서도 적용 권한을 뜻하지 않는다. 이전 서비스 검사를 별도로 설정하면 연결 상태에 따라 같은 순번에서도 판정이 달라질 수 있다. 필드가 없으면 설치 가능 여부를 확인할 수 없다.

| 값 | 의미 |
| --- | --- |
| `publisher_missing` | 서명된 배포 목록 또는 신뢰할 공개키가 없다. |
| `package_mismatch` | 서명, 파일 정보 또는 기존 작업의 수신 정보가 일치하지 않는다. |
| `installer_unsupported` | 이 설치기의 무인 적용 방식은 허용되지 않았다. |
| `service_unavailable` | 해당 PC의 설치 서비스에 연결하거나 응답을 검증할 수 없다. |
| `review_missing` | 일치하는 판정 기록이 없다. 조회로 새 검사를 제출하지 않는다. |

모두 설치 실행 0회다. `install_supported=false`를 유지하고 같은 키의 상태를 복구할 수 없는 409 `state_changed`에서 새 키를 자동 발급하지 않는다. 모바일에서 추가 승인·설치 명령을 만들 필요가 없다.

## PC와 서버

창 제어 전용 모드를 끈 shared-pc 서버에서 `LINK_GAME_DOWNLOAD=1`, WPF 프로세스에서 `UNEEKOR_LINK_GAMEDAY_DOWNLOAD=1`로 각각 켠다. 기본값은 꺼짐이다. Windows Agent는 v6 이상 연결에서 `Link-Game-Download: 1`을 알린다. `game_download`와 `game_download_reply`는 4초 유효한 개별 호출이다. 서버는 최대 5초 기다리고 응답 시 Owner·단말·PC 세션·창 인스턴스를 재확인한다. 기존 v7 명령 목록, 앱 소켓, 90초 명령 이력에는 추가하지 않는다. 파일은 WPF가 순차 수신한다.

기본 런처 내 처리에는 설치 서비스가 필요 없다. WPF에서 `UNEEKOR_LINK_GAMEDAY_REVIEW=1`도 켠 경우에만 이전 서비스 판정을 연결한다. 두 경우 모두 서버가 `review_supported=true`를 알린 호출에서 WPF는 첫 접수에만 `new_job=true`를 회신한다. 서버는 최초 요청 키와 작업, 단말·연결·창을 결합해 저장하고 같은 키로 다시 시작할 때 `replay_job_id`를 전달한다. WPF에 해당 기록이 없으면 재실행하지 않는다. 이 세 필드는 서버와 PC 내부 전용이다.
