# 모바일 앱에서 Uneekor Link 연결하기

[연동 범위와 공동 검수표](README.md) · [공개 타입과 메서드](../../packages/mobile-client/src/index.ts) · [등록 API와 오류](../work/008-device-registration.md#첫-등록-시험-api)

## PC 공유 개발 기준

`shared-pc`에서는 본인 계정으로 로그인한 모바일 앱이 권한을 요청한다. 런처에서 사용하는 계정과 달라도 된다. PC별 역할과 휴대폰 자격을 구분한다. 현재 서울 v4와 새 모드의 QR 및 자격을 섞지 않는다.

1. `uneekor-link:register:v2:`로 시작하는 QR을 읽으면 `previewAccess(qr, controllerToken?)`을 호출한다. 기존 계정의 휴대폰 자격이 있으면 함께 보낸다. QR에서 서버 주소를 읽거나 로그인 토큰을 전달하지 않는다.
2. `intent`에 맞게 아래 화면을 표시한다. 첫 제어 단말에 발급된 `controller_token`은 사용자가 신청할 때 원점·계정별 보안 저장소에 먼저 보관한다. 기존 단말은 이미 보관한 값을 사용한다.
3. `requestAccess(qr, controllerToken)` 후 `devices()`와 `subscribe()`의 최신 목록으로 확인한다. 최초 등록은 런처에서, Member 신청은 Owner 앱에서 확정한다. 응답 유실 시 목록부터 확인한다.
4. Owner는 `access` 중 `can_manage`가 참인 항목의 PC와 신청자를 확인한다. `decideAccess(id, decision, controllerToken)`으로 대기 요청을 승인·거절하거나 기존 권한을 회수한다. 앱 알림은 구독 중 받은 목록 변경을 사용한다. 백그라운드 푸시 발송은 별도 범위다.

| intent | 화면 | 다음 동작 |
| --- | --- | --- |
| `claim` | 미등록 PC 이름과 Owner 권한 | 신청 후 `awaiting_pc`, PC에서 확인 |
| `request` | PC 이름, 마스킹된 Owner | 신청 후 `pending`, Owner 승인 대기 |
| `pending` | 기존 신청 대기 | 재신청하지 않고 목록 갱신 |
| `owner`, `member` | 해당 PC 제어 | 이미 승인된 휴대폰으로 선택 |

목록의 `devices[].role`과 `owner_hint`는 해당 PC의 역할과 마스킹된 Owner다. `access`는 본인 신청과 본인이 관리하는 요청만 제공한다. `approved`가 거짓인 요청에는 제어 버튼을 제공하지 않는다. 회수 후 선택한 PC가 목록에서 사라지면 해당 상태와 버튼을 즉시 지운다. 기존 자격이 필요한 403 응답을 받으면 새 Owner 등록으로 우회하지 않는다.

## 기존 first-pc 시험

**첫 화면 흐름**은 Link 진입 → PC 등록 QR 스캔 → 이름과 권한 확인 → 등록 → PC 온라인 대기 → 런처 열기 → 결과 확인이다. 이미 승인된 휴대폰은 저장한 자격으로 등록을 확인하고 PC 목록으로 이동한다.

서울 시험 서버는 [전용 시험 세션](pilot.md)을 사용한다. `createPilotClient(session)`에 별도로 받은 앱 시험 파일의 내용을 넘기면 HTTPS와 WSS 모두 `/pilot`으로 연결한다. 개인 AWS에 실계정 토큰을 보내지 않는다. 시험 런처는 창 열기·최소화·최대화와 `launcher.status`, `device.status`를 지원한다. `devices[].launcher.state`는 `normal`, `minimized`, `maximized`, `tray`, `unknown`이다. `launcher`와 `monitor`는 오프라인 또는 30초 미갱신 시 `null`이다.

## 일반 계정 API를 사용하는 환경

아래는 `uneekor-mobileapp`의 기존 코드에 연결하는 제안이다. [모바일 패키지](../../packages/mobile-client/package.json)는 현재 `private`이고 TypeScript 소스를 내보낸다. 로컬 시험용으로 Link 루트에서 `npm pack ./packages/mobile-client --ignore-scripts`를 실행해 생성한 `.tgz`를 앱에서 참조할 수 있다. 아래 실계정 예시는 로컬 또는 별도 승인된 환경에만 사용한다.

| 앱 코드 | 연결할 동작 |
| --- | --- |
| `src/components/home/home-screen/qr-scanner-modal.tsx` | `processQRCode`에서 `uneekor-link:register:v1:`로 시작하면 등록 처리로 분기한다. 잘못된 Link QR도 여기서 처리를 끝낸다. 기존 로그인 QR만 `getQrLoginClientId`와 `sendToken`으로 보낸다. |
| `src/utils/config.ts`, `src/utils/auth-utils.ts` | 앱 설정의 고정 Link 원점과 현재 로그인 정보를 사용한다. QR에서 서버 주소를 읽지 않는다. |
| `src/utils/storage.ts` | 네이티브 `Storage`에 서버 환경·계정별로 `controller_token`을 보관한다. QR과 토큰을 화면 경로, 분석 이벤트, 일반 캐시에 넣지 않는다. |

```ts
import { createLinkClient } from '@uneekor/link-client'
import { getAuthCredentials, getAuthGeneration, getClientId } from '@/utils/auth-utils'

export function forLinkSession(origin: string, accountUid: string) {
    const generation = getAuthGeneration()
    return createLinkClient(origin, async () => {
        const clientId = await getClientId()
        const { authData } = await getAuthCredentials()
        if (generation !== getAuthGeneration() || !authData?.access_token || authData.account_uid !== accountUid) {
            throw new Error('Link session changed')
        }
        return { access_token: authData.access_token, client_id: clientId }
    })
}
```

로그인 세션마다 `const link = forLinkSession(origin, accountUid)`로 클라이언트를 만든다. 요청·재접속 때마다 위 함수가 최신 자격을 읽는다. Link 클라이언트가 HTTP Bearer와 `Client-Id`, [앱 소켓 첫 프레임 인증](../api/websocket.md#모바일-앱-구독)을 처리한다. 앱의 기존 Axios 토큰 갱신은 Link의 `fetch`에 자동 적용되지 않는다. 갱신·재로그인은 앱 인증 흐름에서 처리한다.

## 첫 PC 등록

이 절의 `previewFirstPc`와 `confirmFirstPc`는 기존 `first-pc` 서버 전용이다. 공유 모드는 [PC 공유 개발 기준](#pc-공유-개발-기준)을 따른다.

| 시점 | 호출과 화면 동작 |
| --- | --- |
| 진입·앱 재시작 | 저장한 자격이 있으면 `link.controllerStatus(token)`의 `device_id`를 확인한다. 등록 PC가 보이더라도 이 휴대폰의 승인을 확인하기 전에는 제어를 막는다. 추가 휴대폰 승인은 후속 기능이다. |
| 스캔 | `link.previewFirstPc(qr)`를 한 번만 호출한다. `name`과 “이 휴대폰으로 이 계정의 모든 등록 PC를 제어할 수 있습니다”를 보여 준다. 취소하면 미리보기를 버린다. 다시 스캔하면 마지막 미리보기만 유효하다. |
| 사용자가 **등록** 선택 | 반환받은 `controller_token`을 보안 저장소에 먼저 저장한다. 저장 실패 시 중단한다. `link.confirmFirstPc(qr, token)`이 반환한 `default_device_id`로 PC를 선택한다. |
| 확정 응답 유실 | 같은 토큰으로 `link.controllerStatus(token)`을 조회한다. `device_id`가 오면 등록을 복원한다. `null`이면 아직 처리 중일 수 있어 자격을 유지하고 다시 확인한다. |

등록 QR은 발급 후 5분간 유효하다. 미리보기와 확정 사이 앱 로그인 토큰이 바뀌면 기존 미리보기가 거절될 수 있다. 확정 여부를 먼저 조회한 뒤 필요할 때 다시 스캔한다. `first-pc`에서는 코드 승인용 `approvePairing`과 `revokeDevice`를 사용하지 않는다.

## 구독과 명령

1. 화면에 포커스가 있고 앱이 활성 상태일 때 `const stop = link.subscribe(onSnapshot, onState)`로 시작한다. 첫 수신과 재접속 모두 전체 목록을 전달한다. 한 번만 조회하려면 `await link.devices()`를 쓴다. 늦게 도착한 HTTP 목록으로 최신 구독 값을 덮지 않는다.
2. `onState`는 앱과 Link 사이의 `connecting / live / disconnected`다. 연결이 끊기면 마지막 결과는 이력으로 두고 현재 PC·장비 상태는 확인 중으로 표시한다. 화면 이탈·백그라운드·로그아웃 때 `stop()`을 호출한다. 계정 변경 시 이전 화면 값을 비우고 늦게 온 응답을 무시한다.
3. 현재 스냅샷에서 선택한 `device.id`, `mode === 'launcher'`, `online`과 `supported_actions`를 확인한다. 명령 버튼은 승인된 휴대폰에서 해당 동작을 지원할 때 활성화한다. 사용자 동작 한 건마다 `expo-crypto`의 `randomUUID()`로 요청 키를 만들고 전송 전에 대상·동작과 함께 보관한다.

| 사용자 동작 | 호출 |
| --- | --- |
| 런처 열기 | `await link.openLauncher(deviceId, requestKey, token)` |
| 장비 수동 새로고침 | `await link.sendCommand(deviceId, 'device.status', requestKey, token)` |
| 접수한 명령 다시 확인 | `await link.command(id)` |

HTTP 202로 받은 `id`를 보관한다. 이미 도착한 스냅샷과 이후 `recent_commands`에서 같은 `id`를 찾는다. 최근 20건에 없으면 ID로 조회한다. HTTP 응답을 잃으면 같은 요청을 원래 키로 재전송한다. 명령 접수 시점에 성공 안내를 띄우지 않는다.

## 화면 개발용 예시

가상의 전체 스냅샷이다. 이 화면에는 **PC 온라인 · 장비 응답 확인 · 런처 열기 성공**이 함께 표시된다. 장비 응답만으로는 실제 연결을 알 수 없다.

```json
{
  "devices": [{
    "id": "00000000-0000-4000-8000-000000000002", "name": "연습실 PC", "mode": "launcher", "online": true,
    "last_seen_ms": 1800000001500,
    "supported_actions": ["launcher.open", "launcher.minimize", "launcher.maximize", "device.status", "gameday.status", "gameday.start"],
    "monitor": { "state": "reachable", "observed_at_ms": 1800000001500 }
  }],
  "recent_commands": [{
    "id": "00000000-0000-4000-8000-000000000001",
    "device_id": "00000000-0000-4000-8000-000000000002", "action": "launcher.open",
    "state": "succeeded", "outcome": "window_visible",
    "created_at_ms": 1800000000000, "start_by_ms": 1800000030000,
    "observed_at_ms": 1800000001000, "updated_at_ms": 1800000001020
  }]
}
```

- **명령 결과**는 `accepted / delivered / running`이면 진행 중이다. 실제 창 표시는 `succeeded / window_visible`과 PC 관찰 시각 `observed_at_ms`로 확인한다. `updated_at_ms`는 서버 기록 시각이다. `failed`는 [거절 사유](../work/004-launcher-direct.md#결과와-앱-표시)를, `expired`는 기한 만료를 표시한다. `unknown`은 결과 확인 불가로 표시하고 같은 ID의 후속 결과를 반영한다. 자동으로 다시 실행하지 않는다.
- **현재 장비**는 `devices[].monitor`를 사용한다. `null`이면 유효한 관찰이 없어 이전 연결 표시를 지운다. 수동 조회 결과는 명령 이력에만 반영한다. [상태별 문구와 구독 코드](../../README.md#앱에서-장비-상태-받기)를 참고한다.

## 오류가 나면

| `LinkHttpError` | 화면 처리 |
| --- | --- |
| 401, 403 `controller_required` | 401은 앱 로그인 상태를, 제어 자격 거절은 현재 계정의 저장 자격과 승인 상태를 확인한다. |
| 등록 403 `same_client`, 404 | PC와 앱의 클라이언트 ID가 달라야 한다. 404는 계정 일치, QR 만료·취소·사용 여부와 재스캔을 확인한다. |
| 409 `already_registered`, `launcher_session_changed` | 등록된 PC를 다시 조회하거나 런처 오너의 로그인 상태를 확인한다. |
| 409 `device_offline`, `unsupported_action`, `command_in_progress` | 최신 PC 상태와 지원 동작을 반영한다. 다른 명령이 진행 중이면 결과를 기다린다. 오프라인 명령을 예약하지 않는다. |
| 409 `request_key_conflict`, 422 | 기존 키의 대상·동작과 요청 형식을 확인한다. 새 키로 자동 재시도하지 않는다. |
| 429, 503 | `retryAfterSeconds`가 있으면 해당 시간 이후 재시도한다. 같은 요청의 키는 유지한다. |

앱 없이도 [등록과 창 열기 예제](../../scripts/wpf-first-pc/controller.mjs)와 [모의 등록·구독 시험](../../scripts/account-qr/first-pc.mjs)으로 호출 순서를 볼 수 있다. 실제 앱에서는 기존 로그인 QR 회귀, 등록 취소, 확정 직후 앱 종료·복귀, 연속 탭과 계정 전환을 [공동 검수표](README.md#공동-검수표)와 함께 확인한다.
