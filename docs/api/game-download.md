# 정식판 원격 다운로드

[앱 버튼별 사용법](../work/README.md#다운로드와-설치) · [제품별 원격 설치 범위](../remote-control.md#제품별-지원-범위) · [버튼과 요청 대조](../work/025-game-download.md#앱에서-선택한-동작)

**서울 DEV** · 아래 v7·v8은 [통신 규격](../remote-control.md#버전별-원격-명령)이다. 통합 전 초기 검수 기기에서는 Owner만 파일 전송과 설치를 제어할 수 있다. v8에서는 [권한 정책](../work/026-permissions.md)과 PC Owner의 부여 범위, 기존 관리 조건 및 현재 런처 계정의 기능별 동의가 모두 유효할 때만 승인된 Member의 등록 단말도 이용한다. 협상한 `Link-Protocol: 8`을 GET·POST 모두에 보낸다. `game_download`를 확인한다. 게임 제어 승인만으로는 수신할 수 없다. 수신 갱신과 최종 설치 시 원래 요청자·구성원·동의를 대조한다. `gameday-install` 격리 경로는 그대로 둔다.

**025 · 2026-12-25 · 서울 DEV** · [검수 PC와 최초 설정](../work/025-game-download.md#최초-승인-한-번과-view-무인-설치) · [설치 시험](../work/025-wpf-game-update.md#서명-시험과-최종-허가) · [HTTP 처리](../../crates/server/src/shared_pc/game_download.rs) · [메시지](../../crates/protocol/src/game_download.rs)

[서울 DEV](../work/025-game-download.md#서울-dev와-pixel-실기)는 `/shared/v1/devices/{UUID}/gameday-update`의 GET·POST만 전달한다. `gameday-install`은 404다. 기존 정식판 수신 계약과 서명된 소형 패키지 설치 시험을 구분한다. [모의 API](game-update-trial.md)의 `/dev` 경로는 별도로 유지한다.

## 여러 제품 대기열

[2026-12-27 서울 통합 DEV 배포](../work/028-unified-dev.md) 기준으로 앱·SDK와 Agent가 기존 제품 목록과 함께 `Link-Download-Queue: 1`을 보낸다. v7과 v8에서 모두 쓸 수 있다. 서버와 WPF까지 지원하면 기존 `GET /v1/devices/{id}/gameday-update?catalog=true` 응답에 `queue`가 있다. 값이 빈 배열이면 새 요청을 받을 수 있다. 필드가 없으면 기존 한 건 계약을 따른다. 기존 단건이 진행 중이면 그 작업부터 마친다.

같은 경로에 아래와 같이 POST한다. 기존 인증, 단말 토큰과 권한 개정 조건을 유지한다. 예시의 두 설치 제안이 모두 현재 PC에 있을 때만 전송한다.

```json
{
  "action": "enqueue",
  "items": [
    {"action": "setup", "release_id": "view-release-setup-2026.7.30", "request_key": "34420f83-589a-4f01-a89c-1f1812e7fe20"},
    {"action": "update", "release_id": "refine_plus-release-update-2.4.3", "request_key": "8a929668-d7fd-4cde-b25a-f01c2cf9d7ca"}
  ]
}
```

- 한 요청은 서로 다른 제품 1~5개다. 파일만 받을 때는 모두 `start`를 쓴다. 설치 요청은 제안된 `setup`과 `update`만 조합한다. 전체 업데이트는 현재 업데이트 대상에 한정한다. Refine 통합 배포는 한 번만 넣는다. 요청별 UUID를 보존해 묶음 전체를 재전송한다. 일부 키만 재사용하거나 같은 키의 대상·동작을 바꾸면 거절한다.
- `queue[]`는 접수 순서의 기존 작업 필드와 개별 `job_action`으로 구성된다. 조회와 묶음 접수의 최상위 `job`은 null이다. 기존 단건 요청과 제어 응답은 요청한 작업을 `job`으로 돌려준다. 새 작업은 `queued`에서 시작한다. 설치 대상은 파일을 검증한 뒤 `install_wait`에서 차례를 기다린다. 최종 허가 전에는 다시 `verifying`이 될 수 있다. 전송 100%는 설치 완료를 뜻하지 않는다.
- 일시정지·재개는 표시한 `job_id`, `seq`, 새 `request_key`를 보낸다. 취소는 `job_id`와 새 키를 보낸다. 전체 제어는 누른 시점에 제어 가능한 개별 작업을 대상으로 한다. 요청 사이에 허가된 설치는 취소되지 않는다. 새로 추가된 작업에도 적용되지 않는다.
- 설치 권한과 단말은 제품별로 확인한다. WPF가 관리하는 PC 시작 파일도 같은 계정의 Owner가 조회하고 제어할 수 있다. 이 파일에는 설치 의사가 없다. 별도 설치 요청이 필요하다. 구형 앱은 대기열을 조회·제어할 수 없고 기존 단일 작업 조회로 임의의 대기열 항목을 받지 않는다.
- [재시작과 권한 검증](../work/025-game-download.md#여러-제품-대기열)을 참고한다. 앱이 다시 접속하면 먼저 목록을 조회한다. 미확인 설치 결과는 자동으로 재시도하지 않는다. [WebSocket 확장](websocket.md#제품별-다운로드-채널)은 기존 채널을 사용한다.

## 전송 제어와 재접속

**2026-12-25 · 서울 DEV와 AppTeam PC 검수본** · [모의 검증 결과](../work/025-game-download.md#재접속과-양방향-제어-모의-검증)

- 앱은 표시한 작업의 `job_id`를 사용하고 일시정지·재개에는 표시 당시의 `seq`도 보낸다. 제어 응답의 ID가 다르거나 같은 작업의 수신량이 줄거나 `checking`에서 `installing`으로 되돌아가면 서버가 409 `state_changed`를 반환한다. 최종 설치 허가 기록 후에는 일시정지·재개·취소를 같은 오류로 거절하고 PC로 보내지 않는다.
- 신규 설치·업데이트에서 다른 요청 키로 이미 진행 중인 작업을 돌려받아도 새 접수로 인정하지 않는다. 409 `state_changed`를 받으면 GET으로 복구한다. 원래 키의 재조회는 같은 작업을 가리킨다. 재접속·재조회로 자동 실행을 예약하지 않는다.
- 격리 시험 전용 `gameday-install`의 GameDay 업데이트에서만 PC 설정 꺼짐을 `update_disabled`로 구분한다. 등록 누락·소유자 불일치·등록 손상은 `prerequisites_required`, 설치 폴더 권한 부족은 `permission_denied`다. 서울 DEV의 공개 경로에는 이 시험 기능이 없다.

## 원격 관리 권한

**서울 DEV · 통신 규격 v8** · 회사와 Owner가 허용하고 현재 PC에서 승인된 Member는 파일 수신과 설치를 구분한다. 설치·업데이트는 다운로드 승인도 필요하다. 기기 목록의 `permission_revision`을 `Link-Permission-Revision` 헤더로 보내고 변경 시 확인을 취소한다. 허가 전 회수된 작업은 이후 재승인해도 재개하거나 설치할 수 없다.

**관리 정책** · `gameday-update`의 조회·수신·신규 설치·업데이트·일시정지·재개·취소에는 같은 관리 조건이 적용된다. 서울 DEV는 [최초 이관](../work/026-permissions.md#판정과-이관) 당시 `LINK_MANAGEMENT_POLICY=ApprovedOwner`를 적용했다. 이후에는 DB의 정책을 따른다. `ApprovedOwner`에서 로그인 계정이 다른 등록 Owner는 [PC에서 명시적으로 승인](../work/025-game-download.md#link-owner와-런처-계정-분리)한 후 관리할 수 있다. `StrictAccountMatch`에서는 계정이 같아야 한다. 기존 격리 전용 `gameday-install`에는 타 계정 권한을 주지 않는다.

- 앱 요청 본문과 제어 단말 헤더는 그대로다. 승인 전 `403 management_approval_required`이면 PC의 설정 화면으로 안내한다. `409 account_mismatch`이면 현재 정책 또는 로그인으로 진행할 수 없다. 다른 계정에서 `software.status`를 조회하거나 게임을 제어하려면 [v8 게임 공유 동의](websocket.md#사용-상태와-게임-종료-v8-프레임)가 별도로 필요하다.
- PC의 실제 로그인과 현재 PC에 활성화된 유효한 제품 사용권을 WPF에서 확인한다. 앱은 `catalog.products`로 설치 가능 상태를 표시한다. 다른 사용자의 UID·인증 정보·구매 목록을 받지 않는다.
- [Agent 관리 채널](websocket.md#원격-관리-채널)에서 작업을 시작한 승인과 등록 단말을 다시 확인한다. 취소·회수·로그인 변경 후 이전 설치 허가를 재발급하지 않는다. 이미 최종 허가가 기록된 설치는 결과를 확인한다.
- 계정 전환 시 전송과 설치 대기 작업을 중단하고 보관 파일과 이력을 유지한다. 이전 계정으로 돌아와도 자동 재개하지 않는다.

**025 AppTeam PC 검수본 · 계정 전환은 격리 검증** · [계정 전환 후 파일 재사용](../work/025-game-download.md#계정-전환-후-파일-재사용)은 같은 Windows 사용자와 PC 등록에서 동작한다. 현재 로그인으로 목록을 새로 조회한 뒤 새 키로 `start`, `setup` 또는 `update`를 요청한다. 같은 공식 배포의 검증 가능한 완료 파일이 있으면 다시 받지 않는다. 이전 계정의 작업 ID·요청 키·부분 파일·허가는 가져오지 않는다. `start`는 검증 후 `downloaded`로 끝난다. 설치·업데이트는 현재 사용권과 원격 관리 승인, 새 작업의 일회 허가를 확인한다. 계정 차이만으로 `file_corrupt`를 반환하지 않는다.

## GameDay 신규 설치 요청

**2026-12-24 · [서울 DEV 활성화](../work/025-game-download.md#서울-dev와-appteam-pc-갱신)** · 서버에서 `LINK_GAME_DOWNLOAD=1`과 `LINK_GAMEDAY_SETUP=1`을 함께 사용한다. 설치 서비스용 Agent의 연결과 등록된 Owner 앱·SDK의 `/v1/devices/{device_id}/gameday-update?catalog=true` GET·POST에 `Link-GameDay-Setup: 1`이 있어야 한다. 이때 서버는 `game_download`에 `gameday_setup_session`을 추가한다. VIEW용 `setup_session`과 권한을 공유하지 않는다.

PC가 최초 설정을 마치고 GameDay 미설치와 사용권을 확인하면 응답의 `install_supported=true`, `gameday_setup_release="gameday-release-setup-2026.11.9"`와 `catalog.products`의 `gameday` 항목이 함께 온다. 해당 제품의 `state="setup"`, `version="2026.11.9"`, `release_id`가 일치할 때만 다음 요청을 보낸다. VIEW의 `setup_release`와 동시에 받을 수 있다.

```json
{"action":"setup","release_id":"gameday-release-setup-2026.11.9","request_key":"11111111-1111-4111-8111-111111111111"}
```

- 기존 `start`는 파일 수신으로 끝난다. 새 `setup`은 별도 작업 ID와 최종 Owner 허가를 받는다. 같은 PC에서 현재 배포에 맞는 완료 파일 두 개를 재사용한다. EXE 70,664바이트와 NSISBIN 7,681,818,749바이트를 검증하고 [설치 결과](../work/025-game-download.md#gameday-설치와-실행)가 모두 일치해야 `phase="completed"`, `starts=1`, `version="2026.11.9"`가 된다. 결과가 불명확하면 `repair_required`로 남긴다.
- 동일 요청을 재전송할 때는 UUID를 유지한다. 응답을 잃으면 먼저 GET으로 복구한다. v7 이하에서 Member는 403, 지원하지 않는 설치 요청이나 다른 배포 ID는 409, 요청에 추가한 경로·인자는 422다. 이전 클라이언트에 설치 전용 단계를 보내지 않는다. 기존 GameDay 업데이트와 `gameday-install` 시험 경로는 그대로 둔다.
- [상태 조회](../../crates/server/src/shared_pc/game_download.rs) 중 Agent가 작업 없이 `unavailable`을 반환하면 서버가 같은 작업을 한 번 더 조회할 수 있다. GameDay `setup`을 요청한 Owner 단말의 GET이고 같은 Agent 세션과 런처 인스턴스에서 `verifying` 중일 때만 적용한다. 허가·취소·거절 또는 연결 변경 기록이 있으면 재조회하지 않는다. 다른 작업이 돌아오면 409 `state_changed`다. POST를 자동 재전송하지 않는다.
- **지금 설치**와 **설치 후 실행**은 같은 설치 요청을 보낸다. 후자는 [모바일에서 별도로 확인](../integration/mobile.md#게임-실행-v7-api)한 뒤 해당 화면에서 새로 접수된 작업의 완료와 최신 버전을 확인하고 `software.status`를 새로 요청한다. 유효한 `ready` 결과와 시작 권한이 있을 때만 별도 `gameday.start`를 한 번 요청한다. GET 복구나 재전송으로 자동 실행을 예약하지 않는다.
- 조회 오류나 구독 단절로 자동 실행이 취소되면 같은 작업이 진행 중일 때 앱에 취소 안내를 표시한다. 다시 연결돼도 실행 의사를 복원하지 않는다. 완료 작업의 버전과 최신 목록의 버전이 일치하면 [GameDay 설치 완료와 실행 조건](../work/025-game-download.md#gameday-자동-설치-실기-결과)을 함께 표시할 수 있다.

## VIEW 신규 설치 요청

서울 DEV에서 `LINK_GAME_DOWNLOAD=1`과 `LINK_VIEW_SETUP=1`, 검수 Agent와 WPF에서 `UNEEKOR_LINK_VIEW_SETUP=1`을 사용한다. [최초 설정을 연결한 작업본](../work/025-game-download.md#서명본-준비와-최초-승인-검수)은 기본 프로필에서 같은 Windows 사용자의 동의 기록과 보호된 런처를 확인한다. Agent 연결과 앱·SDK의 `gameday-update?catalog=true` GET·POST에 `Link-View-Setup: 1`이 필요하다. PC에 승인된 도구와 Windows 작업이 없으면 VIEW는 다운로드 전용이다.

로그아웃이나 계정 변경 시 이전 로그인으로 수신·설치 허가를 갱신할 수 없다. 해당 PC와 계정에 묶인 복구 기록과 보관 파일은 유지한다. 이전 계정으로 돌아오면 최신 상태를 조회한다. 이미 허가한 설치는 결과를 확인한다.

VIEW를 제거한 뒤 같은 버전을 다시 설치할 때도 현재 PC의 제품별 응답을 확인한다. 이전 작업의 `job.phase="completed"`는 이력으로만 취급한다. 새 설치 제안이 있으면 Owner가 **지금 설치**를 누를 때 새 `request_key`로 요청하고 새 작업의 일회성 허가를 받는다. 목록을 조회하거나 화면에 다시 들어갈 때는 설치를 요청하지 않는다.

Owner가 `install_supported=true`, `setup_release="view-release-setup-2026.7.30"`, `view`의 `state="setup"`과 동일한 배포 ID를 받았을 때만 아래 요청을 보낸다.

```json
{"action":"setup","request_key":"11111111-1111-4111-8111-111111111111","release_id":"view-release-setup-2026.7.30"}
```

서버가 `setup_session`을 전달한다. PC는 동일 배포의 완료 캐시를 우선 확인하고 단일 EXE 1,380,713,424바이트의 해시와 발행자를 검증한다. 아래 업데이트와 동일한 일회 허가와 결과 검사를 거쳐야 `completed`, `starts=1`, `version="2026.7.30"`을 반환한다. `start`나 기존 완료 이력으로는 설치하지 않는다.

## Refine 통합판 신규 설치

**2026-12-25 · 서울 DEV와 AppTeam PC 적용** · [설치 서비스 갱신과 검증](../work/025-game-download.md#refine-통합판-신규-설치)을 마친 PC에서 사용한다. 서버의 `LINK_GAME_DOWNLOAD=1`과 `LINK_REFINE_SETUP=1`, Agent 연결과 앱·SDK 목록 GET·POST의 `Link-Refine-Setup: 1`이 모두 있어야 서버가 `refine_setup_session`을 전달한다. 기존 `update_session`, VIEW·GameDay의 허가는 이 요청에 쓸 수 없다.

등록 Owner의 현재 계정이 원격 관리와 제품 사용권 검사를 통과하고 응답에 `install_supported=true`와 `refine_setup_release`가 있어야 한다. 선택한 행의 `release_id`가 이 값과 같고 버전이 2.4.3일 때만 다음 요청을 보낸다. Refine만 허용되면 `refine-release-setup-2.4.3`, 두 행이 함께 제공되면 Plus ID 한 개를 사용한다. 기존 단독판의 `refine` 행은 `state=update`여도 새 통합판을 설치하므로 동작은 `setup`이다.

```json
{"action":"setup","request_key":"11111111-1111-4111-8111-111111111111","release_id":"refine_plus-release-setup-2.4.3"}
```

- 런처가 2.4.3 신규 설치에 [검증된 Update 응답](../work/025-game-download.md#refine-통합판-신규-설치)을 받으면 같은 버전의 고정된 공식 Setup 두 파일을 다시 조회한다. Update 실행 파일에는 설치 허가를 주지 않는다.
- 설치 본체까지 합쳐 16,572,094,484바이트다. 같은 버전 Update는 16,572,093,511바이트다. `start`는 다운로드만 한다. 재설치에는 새 요청 키와 일회 허가가 필요하다.
- `license_required`는 현재 계정의 해당 제품 사용권을 확인한다. 원격 관리 거절은 [관리 승인](#원격-관리-권한)을 확인한다. `refine_setup_blocked`는 PC가 신규 설치를 제안하지 못한 사유이며 `refine_setup_release`와 동시에 오지 않는다.

| `refine_setup_blocked` | PC에서 확인할 항목 |
| --- | --- |
| `service_unavailable` | 현재 런처의 서비스 등록, 실행 상태, 통합판 예약 작업 |
| `previous_install` | 이전 설치가 성공으로 확인됐는지, 보호 기록이 온전한지 확인 |
| `install_conflict` | 기존 REFINE+ 폴더 또는 사용자 등록 정보 |
| `software_running` | Refine이나 관련 프로세스 실행 여부 |
| `release_changed` | 허용한 신규 설치 배포와 주소·버전·크기가 같은지 확인 |

이 필드들이 없는 구버전이나 기능이 꺼진 서버에서는 원격 설치가 제공되지 않는다고 안내한다. 다른 제품의 설치 가능 여부나 완료 기록으로 허가를 추정하지 않는다.

## Refine 업데이트 요청

**서울 DEV 서버 활성화 · PC별 기본 꺼짐** · 기존 [제품별 다운로드](#제품별-다운로드)와 같은 `/v1/devices/{device_id}/gameday-update?catalog=true`를 쓴다. 서버의 `LINK_GAME_DOWNLOAD=1`과 `LINK_REFINE_UPDATE=1`, Agent·WPF의 `UNEEKOR_LINK_REFINE_UPDATE=1`, WPF의 기존 다운로드 설정과 [PC 최초 설정](../work/025-game-download.md#refine-무인-업데이트)이 필요하다. Agent는 연결할 때, 앱·SDK는 제품 목록 GET·POST에서 `Link-Refine-Update: 1`을 보낸다.

등록된 Owner가 받은 응답에서 `install_supported=true`, `update_release="refine_plus-release-update-2.4.3"`이고 `refine_plus` 제품의 상태가 `update`이며 배포 ID가 일치할 때만 **업데이트**를 아래 요청으로 보낸다. 같은 동작을 재전송할 때는 최초 UUID를 유지한다.

```json
{"action":"update","request_key":"11111111-1111-4111-8111-111111111111","release_id":"refine_plus-release-update-2.4.3"}
```

- `start`는 계속 다운로드만 한다. 이전 `downloaded` 결과에서 자동으로 설치를 시작하지 않는다. 새 `update` 요청은 캐시가 있어도 고유 작업 ID와 최종 허가를 받아야 한다. 지원되지 않는 동작·다른 배포는 409, v7 이하에서 Member는 403, 경로나 인자 등 정의되지 않은 요청 필드는 422다.
- 서버는 협상된 요청의 `game_download`에 `update_session`을 넣는다. WPF는 파일 검증과 사용권 재확인 뒤 `game_install_check`와 `game_install_decision`을 통해 등록 단말·Owner·세션·런처·작업·요청에 묶인 일회 허가를 받는다. 별도 `gameday-install` 시험 경로는 열지 않는다.
- 허가를 기다릴 때는 `verifying`이다. 실제 실행 응답 이후 `starts=1`과 `installing`, 종료 후 `checking`을 표시한다. 설치 중에는 취소할 수 없다. 정상 종료와 등록 정보·파일·런처 재판정이 모두 맞아야 `completed`, `version="2.4.3"`이다. 허가 후 결과가 불확실하거나 버전이 다르면 `repair_required`로 남긴다. 실행 이력이 있는 응답은 `install_supported=true`여도 새 `update_release`가 없으면 다음 설치를 요청하지 않는다.

## 작업 단계별 표시

**025 · 2026-12-24 · Link와 모바일 연동 기준** · `gameday-update?catalog=true`의 GET·POST 모두 [작업 정보](../../crates/protocol/src/game_download.rs)의 `job.phase`로 표시를 결정한다. `received`와 `total`은 수신한 바이트와 전체 파일 바이트다. 파일 확인부터 설치가 끝날 때까지 두 값이 같을 수 있다. 설치 진행률과 남은 시간은 제공하지 않는다.

| `job.phase` | 사용자에게 보일 상태 | 수치와 게이지 |
| --- | --- | --- |
| `downloading` | 다운로드 중 | `floor(100 × received / total)`, 수신량과 전체 용량. `total > 0`일 때만 계산한다. [12월 27일 작업본](#용량과-예정-동작)은 수신 속도와 파일 전송 예상 시간도 계산한다. |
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

## 용량과 예정 동작

**2026-12-27 · 로컬 검수 후보** · 기존 v7·v8 제품 목록 요청에 앱·SDK가 `Link-Download-Details: 1`을 추가할 수 있다. 아래 두 필드는 선택 사항이다. 서울 DEV에 적용하기 전에는 값이 없을 수 있다. 제어 본문, 작업 키, DB 스키마와 허가 조건은 그대로다.

- **응답 최상위 `job_action`** · 요청한 단말에 작업이 보이고 서버에 해당 PC·작업 ID의 선택이 남아 있을 때만 보낸다. `start`는 파일만 받기, `setup`과 `update`는 파일 확인 후 설치를 시도한다. 재조회해도 같은 선택을 유지한다. 값이 없으면 배포 ID나 설치 가능 표시로 의도를 추정하지 않는다. 설치 후 게임 실행은 요청한 앱 화면에만 보관하며 복귀 시 복원하지 않는다.
- **`catalog.products[].storage`** · [Agent와 서버가 함께 지원](websocket.md#제품별-다운로드-채널)하는 PC에서 실행 가능한 제안을 조회할 때 받는다. 다음 예시는 보관 파일이 없는 VIEW 제안의 예시 수치다. 모든 용량은 바이트이며 경로와 파일 지문은 보내지 않는다.

```json
{
  "total": 1380713424,
  "reusable": 0,
  "download_required": 1649148880,
  "download_free": 10737418240,
  "same_volume": true,
  "install_required": 5675680720,
  "install_free": 10737418240
}
```

| 필드 | 계산과 표시 |
| --- | --- |
| `total`, `reusable` | 전체 파일 크기와 재검증할 보관 후보 크기. 추가 수신 예상량은 두 값의 차이다. 부분 재사용은 승인된 Refine 통합판 2.4.3의 공통 16,571,745,508바이트만 허용한다. |
| `download_required`, `download_free` | 파일만 받을 때 필요한 공간과 보관 드라이브의 여유 공간. 전부 재사용하면 필요 공간은 0이다. 나머지는 파일 전체와 256 MiB 여유분을 확보한다. |
| `install_required`, `install_free`, `same_volume` | 설치에 필요한 추가 공간과 설치 드라이브의 여유 공간, 보관 드라이브와 같은지 여부다. 설치 정보 두 값은 함께 생략할 수 있다. 설치 허가가 없으면 제거한다. |

자동 설치 시 보관본 또는 통합판 공통 부분을 서비스에 직접 전달하면 별도 보관 공간이 필요 없다. 새 파일을 보관하면 다운로드와 설치 양쪽의 조건을 검사한다. 같은 드라이브에서는 파일 크기에 설치 필요량을 더해 검사하고 256 MiB 여유분과 설치 필요량 중 큰 쪽을 확보한다. 서로 다른 드라이브는 각 부족분을 구한다. 앱은 부족한 동작만 막는다. PC가 수신 전 남은 분량과 실제 여유 공간을 확인하고 설치 서비스가 설치 직전에 다시 검사한다. 목록의 숫자는 사용권, 파일 무결성, 최종 허가를 대신할 수 없다.

속도와 남은 시간은 전송 중에만 각 화면이 계산한다. 1초 이상 간격의 실제 수신량 변화에 4초 기준 지수 이동 평균을 적용한다. 5초 넘게 증가가 없거나 작업·단계·연결이 바뀌면 다시 측정한다. 검증과 설치 시간은 추정하지 않는다.

## AIMY 설치 제안

**2026-12-27 로컬 계약 · 서울 DEV 미배포** · [실물 검증](../work/025-game-download.md#aimy-무인-설치-검증) 전에는 두 동작 모두 비활성이다. 기존 `/v1/devices/{device_id}/gameday-update?catalog=true`와 인증·등록 단말·PC별 관리 권한 검사를 그대로 사용한다. 앱과 [Agent](websocket.md#제품별-다운로드-채널)가 모두 `Link-Product-Catalog: 1`과 해당 동작의 헤더를 보내고 서버가 그 동작을 허용해야 한다. 헤더는 기능 이해 여부만 알린다.

| 요청 동작 | 앱·Agent 헤더 | WPF가 검증한 응답 필드 | 허용하는 배포 ID | EXE와 NSISBIN 합계 |
| --- | --- | --- | --- | ---: |
| `setup` | `Link-Aimy-Setup: 1` | `aimy_setup_release` | `aimy-release-setup-0.1.22` | 3,529,745,647 |
| `update` | `Link-Aimy-Update: 1` | `aimy_update_release` | `aimy-release-update-0.1.22` | 3,529,744,680 |

- `LINK_GAME_DOWNLOAD=1` 아래에서 `LINK_AIMY_SETUP`과 `LINK_AIMY_UPDATE`는 별도 설정으로 기본값은 꺼짐이다. 해당 제안이 AIMY 행의 상태·버전·배포 ID와 일치해야 한다. 용량을 제공한 경우 합계까지 일치해야 한다. 서버는 신규 설치 의도가 있는 작업에 해당 제안이 빠진 PC 응답을 거절하고 시작 허가를 발급하지 않는다.
- 일반 파일 수신은 기존 `start`를 쓴다. 제안이 없거나 다운로드만 허용된 계정은 목록에서 설치 동작을 추론하지 않는다. 이미 받은 파일을 적용하려면 새 요청 키와 같은 동작의 제안이 필요하다. 완료는 설치기 시작 1회와 실제 확인한 `0.1.22`가 기준이다. 설치 후 실행 예약은 현재 화면에만 유지한다.
- v7·v8 각각의 기존 명령과 별도로 협상한다. 미지원 단말에는 새 제안과 이해할 수 없는 설치 단계를 숨긴다. 격리 시험의 `1.0.1`과 `trial_releases`는 실제 배포 ID로 받아들이지 않는다.

## 제품별 다운로드

**2026-12-25 · 서울 DEV와 AppTeam PC 검수본** · `?catalog=true`의 GET·POST와 [Agent 연결](websocket.md#제품별-다운로드-채널) 양쪽에서 `Link-Product-Catalog: 1`을 보내면 새 WPF는 `gameday`, `view`, `refine`, `refine_plus`, `aimy`를 한 번씩 반환한다. 구형 WPF·서버의 네 제품 응답도 허용한다. 이전 단말에는 AIMY와 그 작업을 숨기고 AIMY 제어를 거절한다. 제품 목록 지원과 설치 허가는 별도로 확인한다.

- **버튼 문구와 요청** · 제품 상태가 `update`여도 원격 적용이 허용되지 않으면 앱은 **업데이트 파일만 다운로드**와 PC 설치 안내를 표시하고 `start`만 보낸다. [서버](../../crates/server/src/shared_pc/game_download.rs)는 수신만 허용되면 목록의 다운로드용 `release_id`와 별개로 원격 적용용 `setup_release`·`gameday_setup_release`·`refine_setup_release`·`update_release`·`aimy_setup_release`·`aimy_update_release`를 응답에서 뺀다. `install_supported`만으로 판단하지 말고 해당 제품·배포 ID와 동작별 필드를 대조한다.
- **파일만 다운로드**는 설치 제안이 있어도 `start`만 보낸다. 같은 배포 ID의 `downloaded` 작업은 **다운로드 완료 · 설치 안 함**으로 표시한다. 설치 제안이 남아 있으면 파일만 받기 버튼을 숨기고 **지금 설치** 또는 **업데이트**를 유지한다. 보관 파일을 적용할 때는 새 키로 요청하고 사용권과 파일을 다시 확인한다. 다른 제품의 완료 이력으로는 이 표시나 설치 권한을 부여하지 않는다.
- Refine 단독판에서 2.4 이상 통합판으로 전환하면 `refine`의 표시 상태가 `update`여도 배포 ID는 `*-release-setup-*`이다. 기존 단독판을 남겨 두고 통합판을 새로 설치한다. 서버와 앱 모두 2.4 미만의 설치 파일을 이런 전환으로 제안하면 거절한다. 통합판이 이미 있으면 해당 버전의 업데이트를 선택한다. 두 권한 모두 있고 같은 파일이면 Plus의 ID 하나를 공유한다. Refine 권한만 있으면 `refine` ID를 쓰고 Plus 실행을 예약하지 않는다.
- [격리 시험](../work/025-game-download.md#제품별-모바일-제어)에서만 `simulated=true`와 `trial_releases` 배열이 함께 온다. 배열에는 해당 목록에서 선택 가능한 시험 배포 ID만 중복 없이 넣는다. 일반 제품 응답은 `simulated=false`이고 이 배열이 없다. 자동 적용은 `setup_release`(VIEW), `gameday_setup_release`(GameDay), `update_release`(Refine+ 업데이트), [`refine_setup_release`(통합판 신규 설치)](#refine-통합판-신규-설치), [AIMY의 동작별 제안](#aimy-설치-제안) 중 해당 배포와 일치하는 값이 있어야 허용한다. 별도 `gameday-install` 시험은 이 배열을 사용하지 않는다.

**2026-12-24 Link WPF 작업본** · 현재 PC에 활성화된 제품별 사용권이 있으면 장비 미선택·미연결 상태에서도 `catalog.products`에서 설치·업데이트·최신 여부를 확인할 수 있다. 사용권이 없으면 `license_required`, 조회가 실패하면 `check_failed`다. 앱은 전송 버튼을 이 목록과 배포 ID로 결정한다. 게임 시작에는 별도로 새 실행 가능 여부 조회와 장비 확인이 필요하다. AppTeam PC에서는 장비를 연결해 실기로 검수했고, [미선택·미연결 조건](../work/025-game-download.md#장비-없이-다운로드-가능-여부-확인)은 격리 환경에서 검사했다.

**2026-12-23 [서울 DEV 배포](../work/025-game-download.md#네-제품-서울-dev-배포)** · [기존 인증·제어 본문](#요청)과 PC별 활성화 설정을 유지한다. 등록된 Owner 앱과 SDK의 `softwareDownload(deviceId, controllerToken, control?)`는 GET·POST 모두 `/v1/devices/{device_id}/gameday-update?catalog=true`를 쓴다. Caddy는 경로로만 매칭하고 쿼리를 전달하므로 [서울 설정](../../deploy/shared/routes.caddy)을 그대로 쓴다. 설치 경로와 다른 메서드를 열지 않는다. 기존 `gameDownload`는 쿼리를 붙이지 않는다.

- Agent v6 이상에서 기존 `Link-Game-Download: 1`과 `game_download` 프레임을 쓴다. 새 서버는 목록 요청에만 `catalog: true`를 추가한다. C# Agent가 필드를 그대로 파이프로 전달한다. 이전 서버나 WPF의 응답에 `catalog`가 없으면 GameDay 전용으로 표시한다.
- `catalog.pending=true`이면 `products=[]`이고 조회만 반복한다. 완료 후 제품별 `state`는 `setup`(Download), `update`(Update), `current`, `downloaded`, `license_required`, `check_failed` 중 하나다. 처음 두 상태에서만 제품의 `release_id`를 시작 요청에 사용한다. 표시 버전은 `version`이다. Refine과 Refine+는 2.4.0 이상에서 공통 배포 ID를 제시할 수 있다. 구형 Refine의 통합 전환은 Update 표시와 Setup 패키지를 함께 사용한다.
- 최상위 `release_id`와 `total`은 현재 작업에 속하고 작업이 없으면 둘 다 null이다. `job`은 PC당 하나이고 진행 중 다른 제품 시작은 거부한다. 앱 재연결 시 GET으로 복원한다. 앱 작업본은 수신과 일시정지 중 응답을 받은 뒤 0.5초, 중단·검증·설치 중 1.5초, 유휴 시 30초 뒤에 다시 조회한다. 런처에서 조작해도 같은 작업의 최신 순번을 사용한다. 조회 사이에 일시정지와 재개를 모두 하면 다음 조회에는 재개된 상태가 보인다. 앱이 종료돼도 WPF가 수신을 계속한다. WPF 재시작으로 중단된 작업은 명시적 재개가 필요하다.
- 시작 시 서버는 협상한 제품과 배포 ID 형식, Owner·단말·세션·창을 확인한다. WPF는 PC가 조회한 목록에서만 배포 ID를 선택한다. 시작·재개 직전 자격과 버전, 파일 구성과 ETag를 다시 확인한다. 변경 시 작업이 중단되거나 409가 반환된다. URL·경로·설치 인자 추가는 422다. 수신 성공은 `phase=downloaded`, `reason=hash_unverified`, `starts=0`, `version=null`이다. 파일 재검사와 발행자 검증은 구분한다.

다음은 새 목록 협상 후의 응답 예시다. 버전은 설명용이다. 기존 단말의 응답에는 마지막 AIMY 항목이 없다.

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
      {"product":"refine_plus","state":"update","release_id":"refine_plus-release-update-2.5.1","version":"2.5.1"},
      {"product":"aimy","state":"update","release_id":"aimy-release-update-1.0.1","version":"1.0.1"}
    ]
  }
}
```

예시에서 AIMY는 파일 수신만 지원한다. Owner가 같은 목록 경로로 `{"action":"start","release_id":"aimy-release-update-1.0.1","request_key":"22222222-2222-4222-8222-222222222222"}`를 보낸다. 이 목록에서 `update`로 바꾸면 409로 거절된다. [오류 이후에는 GET으로 현재 작업을 확인한다](#전송-제어와-재접속).

## 격리 설치 시험

[앱 Agent의 제품 목록](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)과 [SDK](../../packages/mobile-client/src/index.ts)는 등록된 Owner의 PC 목록에 `game_install: true`가 있을 때만 시험 기능을 사용한다. Debug 루프백 서버·시험 Agent·격리 WPF를 [함께 실행](../work/025-wpf-game-update.md#격리-wpf와-모바일-시험)한다. 앱의 기존 로그인과 QR로 허가된 단말의 세 가지 인증 헤더는 [수신 요청](#요청)과 같다.

[Android 화면 검수](../work/025-game-download.md#모바일-설치-검수)는 `-Android`로 실행한다. 로컬 계정 서버에 앱이 만든 Client-Id로 로그인하고, 격리 WPF의 QR로 단말 자격을 발급받는다. 임시 인증서는 해당 Debug APK에만 포함한다. 시험 패키지 버전은 앱 PC 탭의 시험 문구에서 확인하며 v7 제품 상태 조회와 별도로 표시된다.

- `GET /v1/devices/{device_id}/gameday-install`은 처음 열 때와 화면 복귀, 응답 유실 후에 조회한다. 진행 중에는 앱에서 1.5초 간격으로 갱신한다. 조회만으로 시작·재개·허가하지 않는다.
- 같은 경로에 JSON을 POST한다. 최초 시작은 `{"action":"start","request_key":"<새 UUID>","release_id":"<조회한 정확한 배포 ID>"}`다. 시험에서 제공한 유형 하나만 선택 가능하다. 설치 경로, URL, 실행 인자와 임의 제품·버전은 받지 않는다.
- `pause`와 `resume`은 각 동작의 새 `request_key`, 해당 `job_id`와 현재 `seq`를 보낸다. `cancel`은 새 키와 `job_id`만 보낸다. 이미 허가된 작업은 취소할 수 없다. 같은 동작의 응답이 불분명하면 먼저 조회하고 같은 키로 재시도한다.
- 응답에는 `device_id`, `simulated: true`, `install_supported: true`, `operation`과 `release_id`, `job`이 있다. `setup`은 `fixture-gameday-setup-2026.11.9`, `update`는 `fixture-gameday-update-2026.11.9`다. 미설치나 잔여 파일을 이유로 유형을 바꾸지 않는다.
- 최초 `job`은 `null`이다. 작업이 있으면 `job_id, release_id, seq, phase, received, total, starts, reason, version`을 읽는다. `downloading`에서 정지하면 `paused`, 전송 중 통신이 끊기면 `interrupted`이며 같은 연결에서 명시적으로 재개한다. `verifying`까지는 취소를 요청할 수 있다. 이후 `installing`, `checking`을 거쳐 `completed`와 확인한 버전을 표시한다. 100% 수신만으로 성공 처리하지 않는다.
- `stopped`는 적용 전 중단, `failed`는 적용을 시작한 뒤 실패, `repair_required`는 복원 근거를 확인할 수 없는 상태다. 마지막 경우에는 시작 버튼을 숨긴다. 약관·구성 요소·방화벽·폴더 권한 누락은 각각 `terms_required`, `prerequisites_required`, `firewall_required`, `permission_denied`로 구분한다.
- 단말 권한 거절은 403, 배포·연결·순번 불일치나 늦은 취소는 409, 요청 형식 오류는 422다. 검증할 수 없는 WPF 응답은 502, 응답 시간 초과는 504다. 권한이 바뀌면 이전 사용자의 화면 상태와 재시도 키를 폐기한다.

아래는 기존 `gameday-update` 전용 계약이다.

## 요청

등록 단말의 기기 목록에 `game_download: true`가 있으면 앱은 PC 화면에서 **다운로드**를 표시한다. 서버는 다운로드 경로가 활성화되고 Agent가 다운로드를 지원하며 런처 인스턴스가 확인된 경우에만 이 필드를 보낸다. PC 수신 설정과 제품 자격은 WPF 요청 시 별도로 확인한다. 격리 설치 시험의 `game_install`과 동시에 표시하지 않는다. SDK의 `gameDownload(deviceId, controllerToken, control?)`은 control 생략 시 조회한다.

Owner 또는 [v8에서 허용된 Member](#원격-관리-권한)의 등록 단말에서 선택한 PC의 `id`를 쓴다. GET과 POST 모두 같은 로그인의 `Authorization: Bearer <access_token>`, `Client-Id: <client_id>`, QR로 받은 `Link-Controller-Token: <controller_token>`이 필요하다. v8에서 `permission_revision`을 받으면 `Link-Permission-Revision`에도 같은 값을 보낸다. PC 로그인과 Owner의 일치 여부는 현재 관리 정책으로 판단한다.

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

**취소 응답이 끊긴 경우** · 서버는 접수 기록이 있는 취소 가능 작업의 [취소 요청 키](../work/025-wpf-game-update.md#설치-허가-전-취소-기록)를 PC에 전달하기 전에 저장한다. 취소 완료 표시는 같은 작업에서 `stopped / canceled`를 확인한 뒤에만 한다. 응답을 받지 못하면 GET으로 확인하고 아직 취소할 수 있을 때 같은 키로 재전송한다.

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
- **WPF 재시작 후** 같은 Windows 사용자·PC 등록·런처 계정으로 GET부터 호출한다. 수신 중이던 작업은 같은 ID의 `interrupted`, 명시적으로 정지한 작업은 `paused`로 복구한다. 원래 승인이 유효하고 사용자가 최신 순번으로 `resume`을 선택할 때만 이어받는다. 이전 시작 키 재전송으로 재개되지 않는다. 완료한 파일도 재시작 후 `verifying`으로 돌아갈 수 있다. GET은 원본 요청·설치를 시작하지 않는다. [보관본 검증](../work/025-wpf-game-update.md#정식판-다운로드-복구)에서 손상된 사본은 `stopped / file_corrupt`였다.
- 403 `controller_required`·`owner_required`는 단말 자격·소유권, 403 `management_approval_required`는 PC 승인 필요, 409 `account_mismatch`는 정책 또는 로그인 확인이 필요한 경우다. 409 `simulator_busy`·`occupancy_unknown`·`session_locked`·`update_in_progress`면 사용 상태를 먼저 해결한다. `state_changed`·`request_key_conflict`·`release_changed`는 최신 상태와 원 요청을 대조한다. 404 또는 409 `unsupported_action`이면 미지원으로 처리한다. 422는 요청 형식 오류다. 429는 `Retry-After`를 따른다. 오프라인·런처 미응답·504는 복구 후 GET으로 확인한다.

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

창 제어 전용 모드를 끈 shared-pc 서버에서 `LINK_GAME_DOWNLOAD=1`, WPF 프로세스에서 `UNEEKOR_LINK_GAMEDAY_DOWNLOAD=1`로 각각 켠다. 기본값은 꺼짐이다. Windows Agent는 v6 이상 연결에서 `Link-Game-Download: 1`을 알린다. `game_download`와 `game_download_reply`는 4초 유효한 개별 호출이다. 서버는 최대 5초 기다리고 응답 시 요청자의 권한·단말·PC 세션·창 인스턴스를 재확인한다. 기존 v7 명령 목록, 앱 소켓, 90초 명령 이력에는 추가하지 않는다. 파일은 WPF가 순차 수신한다.

기본 [런처 내 처리](../work/025-wpf-game-update.md#런처-내-업데이트-구현)에는 설치 서비스가 필요 없다. WPF에서 `UNEEKOR_LINK_GAMEDAY_REVIEW=1`도 켠 경우에만 [이전 서비스 판정](../work/025-wpf-game-update.md#제품-서비스-판정과-재시작)을 연결한다. 두 경우 모두 서버가 `review_supported=true`를 알린 호출에서 WPF는 첫 접수에만 `new_job=true`를 회신한다. 서버는 최초 요청 키와 작업, 단말·연결·창을 결합해 저장하고 같은 키로 다시 시작할 때 `replay_job_id`를 전달한다. WPF에 해당 기록이 없으면 재실행하지 않는다. 이 세 필드는 서버와 PC 내부 전용이다.

## 모바일 작업본 대조

**2026-12-24** · Pixel QA에 반영한 `hj/new-app-test`의 `fc1c111d` 기반 작업본은 [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에서 설치 방식을 표시한다. [설치 요청](../../../uneekor-mobileapp/src/features/agent/use-game-install.ts)이 새 작업 ID를 받으면 [제품 재조회](../../../uneekor-mobileapp/src/features/agent/use-pc-software.ts)와 [실행 조건](../../../uneekor-mobileapp/src/features/agent/model/pc-manage.ts)을 거친다. [검수 결과](../work/025-game-download.md#appteam-pc와-pixel-실기)에서 번들 확인과 게임 실행을 구분한다.

**2026-12-22** · `uneekor-mobileapp`의 `jongmin/new-app-test` 커밋 `9fa3dd8b`에서 PC 제품 버튼은 `start` 또는 숨김으로 표시됐다. 런처 받기는 PC용 런처 주소 공유였다. 당시에는 GameDay 다운로드 API 호출이 없었다. 12월 23일 수정 작업본에는 [격리 설치 시험](#격리-설치-시험)용 요청과 제어가 추가됐다.

기존 [Link 클라이언트](../../../uneekor-mobileapp/src/data/client/link.ts#L168)의 로그인·단말 헤더와 선택 PC의 ID를 사용한다. `sendCommand`의 `args`로 보내면 안 된다. VIEW와 Refine+의 설치 결과는 [작업 단계별 표시](#작업-단계별-표시)를 따른다. 다운로드 완료만으로 게임 시작을 허용하지 않는다.

## 단말 연동 검수표

**2026-12-22 · 정식판 수신 전용 인계 당시** · 당시 제품 버튼은 `start | null`이었다. [PC API 경로](../../../uneekor-mobileapp/src/data/client/link-endpoints.ts)는 `DEVICES`를 기준으로 조합한다. 이 PC에서는 임시 Owner 도구로 [미등록 상태 차단](../work/025-wpf-game-update.md#이-pc의-업데이트-대상-확인)까지 확인했다. 이후 앱에 추가한 [격리 설치 시험](#격리-설치-시험)과 구분한다.

| 시점 | 단말에서 확인할 동작 |
| --- | --- |
| PC 선택·화면 복귀 | 온라인 Owner와 현재 단말 자격을 확인하고 GET으로 기존 작업을 복구한다. GET 200과 `job=null`은 API 지원만 뜻한다. `gameday.start` 권한이나 GET 성공만으로 업데이트 가능 여부를 판단하지 않는다. |
| 다운로드 탭 | GET의 배포 ID와 새 키를 저장한 뒤 `start` 한 번을 보낸다. 응답 전 중복 탭은 막는다. 계정·PC가 바뀌면 기존 응답을 버리고, 같은 작업의 순번만 비교한다. |
| 미등록 PC | POST가 200이어도 이어지는 GET에서 `stopped / not_installed`이면 **PC에서 GameDay 설치 상태를 확인해 주세요**로 종료한다. `received=0`, `starts=0`, `version=null`을 확인했다. `setup`·`install` 요청은 422다. 사용자가 새로 요청하기 전까지 재개·재시작하지 않는다. |
| 상태 변경·사용 중 | [현재 오류 변환](../../../uneekor-mobileapp/src/data/client/link-error.ts)은 미정의 409를 `registration-changed`로 분류한다. `state_changed`·`release_changed`는 GET 갱신, `account_mismatch`는 로그인 확인, `session_locked`·`simulator_busy`·`occupancy_unknown`·`update_in_progress`는 PC 상태 안내로 구분한다. 이때 PC 등록을 해제하지 않는다. |
| 앱 재시작·응답 유실 | 원래 PC·로그인·단말에서 GET부터 확인한다. 필요한 경우 저장했던 조작과 같은 키로 재전송한다. 화면 이탈 시 진행 조회를 중단하고 재진입 시 다시 조회한다. |
| 완료 표시 | `downloaded / hash_unverified`는 **다운로드 완료 · 자동 설치 미지원**이다. 시험 서비스의 `completed`를 제품 완료로 해석하지 않는다. 설치 확인·게임 시작은 별도 검증 후 지원한다. |

서울 DEV에서 네 제품 쿼리 전달과 설치 차단을 확인했다. [동일 Owner의 Pixel 검수](../work/025-game-download.md#네-제품-공통-다운로드)에서는 미설치 GameDay의 신규 파일 또는 기존 구버전의 업데이트 파일로 정지·재개·취소·완료와 설치기 실행 0회를 확인한다.
