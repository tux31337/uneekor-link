# 002~005 PC 연결과 런처 제어 v1

2026-12-14~15의 시험 기록이다. 현재 연결은 [공유 PC와 Windows Agent](../integration/launcher.md)를 따른다.

[002 연결 방식](#002-pc-연결-방식) · [003 서버 전달](#003-서버에서-pc로-명령-전달) · [004 런처 명세](#004-런처-직접-연결-명세-v1) · [005 HTML 콘솔](#005-html-테스트-페이지)

## 004 런처 직접 연결 명세 v1

**2026-12-15 · 개인 AWS 배포 및 .NET 8 예제 WSS 검증 통과 · [WPF 구현과 시험 기록](006-wpf-integration.md#검증-기록)**

### 적용 범위

Uneekor Launcher가 시작되면 C# `ClientWebSocket`으로 Link 서버에 연결하고 트레이에서도 유지한다. 완전히 종료하면 오프라인이다. 기존 로컬 `/ws/v1`은 유지한다. 외부 수신 포트, 별도 EXE, Rust DLL은 필요 없다. 첫 원격 동작은 `launcher.open` 한 개이며 GameDay는 포함하지 않는다.

| 담당 | 구현할 내용 |
| --- | --- |
| Link 서버 | 기기 등록·인증, 소유자 확인, 시작 허가, 결과 저장과 앱 전달 |
| 런처 | 사용자별 등록과 토큰 보호, WSS 연결, 실행 기록, UI 스레드에서 점유 확인·창 복원·관찰 |
| 모바일 | 이름·코드로 등록 승인, 기기 선택, 명령 제출과 결과 표시. [앱 계약](../legacy.md#앱-연결-계약) 참고 |

### 런처 개발자가 시작할 곳

1. [로컬 검사](../legacy.md#런처-직접-연결-시험)로 서버와 [독립 실행 예제](../../examples/launcher/Program.cs)를 확인한다. 콘솔에는 창이 없어 `failed / occupancy_unknown`이 정상이다.
2. [LinkClient.cs](../../examples/launcher/LinkClient.cs)와 [Journal.cs](../../examples/launcher/Journal.cs)를 참고해 런처 시작 시 백그라운드에서 `RunAsync`를 한 번 실행한다. 트레이로 숨길 때는 유지한다. 완전 종료·로그아웃 때 취소하고 종료를 기다린다. 등록별로 다른 실행 기록 폴더를 사용한다.
3. 예제의 `OpenWindowAsync`를 기존 로컬 명령 처리와 공유하는 WPF 서비스에 연결한다. 기존 `launcher_show`는 UI 작업을 예약하고 응답하며 포커스를 바꿀 수 있다. 원격 요청은 점유·잠금 검사 후 UI 스레드에서 **실제 조작 직전** `canStart()`와 취소 여부를 확인한다. 기한이 지났다면 대기 중인 UI 작업도 실행하지 않는다.
4. 이미 목표 상태인 창은 다시 활성화하지 않는다. 창을 복원했다면 UI 처리 후 메인 창이 보이고 최소화가 해제됐는지 확인한다. 그 시점에만 `new WindowResult("window_visible", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())`를 반환한다. 예제는 콜백을 최대 10초 기다린다. 콜백은 비동기로 구현하고 취소 신호를 준수한다.

### 기기 등록과 인증

모든 HTTP 본문은 UTF-8 JSON이다. 계정 모드에서는 HTTPS를 사용한다. 아래 값은 형식 예시다.

| 호출자와 요청 | 응답과 다음 행동 |
| --- | --- |
| 런처 → `POST /v1/pairings` · `{"name":"HomePC","mode":"launcher"}` | 200 `{"code":"A1B2C3D4E5F6","secret":"<교환 비밀>","expires_in":300}`. 이름과 코드만 표시한다. |
| 로그인한 앱 → `POST /v1/pairings/approve` · `{"name":"HomePC","code":"A1B2C3D4E5F6"}` | 계정 Bearer와 `Client-Id`가 필요하다. 200 `{"approved":true}`. 이름·코드가 다르거나 만료되면 404다. |
| 런처 → `POST /v1/pairings/exchange` · `{"secret":"<교환 비밀>"}` | 202 `{"pending":true}`이면 약 3초 후 같은 비밀로 재시도한다. 201 `{"device_id":"<기기 UUID>","agent_token":"<기기 토큰>"}`은 한 번만 반환한다. 404면 새로 등록한다. |

- 런처는 기기 ID와 서버 주소를 함께 저장하고 토큰은 Windows 사용자 DPAPI 또는 자격 증명 관리자로 보호한다. 앱 자격, 기기 토큰, 교환 비밀을 서로 대체하거나 로그에 남기지 않는다. 예제는 등록이 끝난 뒤부터 동작하며 테스트용 환경 변수로 자격을 받는다.
- HTTP 429·503에는 `Retry-After`와 남은 등록 기한을 적용한다. 등록 해제는 소유자가 `DELETE /v1/devices/{id}`를 호출한다. 해제하면 소켓이 끊긴다. 이미 발급한 시작 허가는 회수되지 않는다.
- 런처가 `wss://<서버>/v1/agent` 업그레이드 헤더에 `Authorization: Bearer <기기 토큰>`을 넣는다. 401은 재접속을 중지하고 등록 상태를 확인한다. 일시적 단절은 1·2·4·8·16·20초 간격으로 재시도한다. 인증서 검증을 유지한다.

### 메시지 순서

각 행은 4 KiB 이하의 JSON 텍스트 메시지 한 개다. `<id>`는 서버가 발급한 같은 명령 UUID이며 시각은 Unix 밀리초다.

| 방향 | 예시 | 처리 |
| --- | --- | --- |
| 런처 → 서버 | `{"type":"hello","version":1,"mode":"launcher"}` | 연결 후 5초 이내 첫 프레임이다. 별도 hello 응답은 없다. |
| 서버 → 런처 | `{"type":"offer","command_id":"<id>","action":"launcher.open"}` | 현재 연결에서만 ID와 단조 시계의 수신 시점을 기억한다. |
| 런처 → 서버 | `{"type":"received","command_id":"<id>"}` | 아직 실행하지 않는다. |
| 서버 → 런처 | `{"type":"start","command_id":"<id>","start_by_ms":1800000030000,"remaining_ms":29500}` | 현재 제안의 ID와 대조하고 실행 전 디스크에 기록한다. |
| 런처 → 서버 | `{"type":"started","command_id":"<id>"}` | 현재 시각이 절대 기한보다 이르고 제안 수신 후 경과 시간이 잔여 시간보다 짧을 때만 동작한다. |
| 런처 → 서버 | `{"type":"finished","command_id":"<id>","result":{"kind":"window_visible","observed_at_ms":1800000001000}}` | 결과를 디스크에 먼저 저장한다. |
| 서버 → 런처 | `{"type":"result_ack","command_id":"<id>"}` | 서버 저장 완료. 재전송 대기만 해제하고 ID와 실행 기록은 보존한다. |

- 런처는 20초마다 `{"type":"heartbeat"}`를 보내고 서버는 `{"type":"heartbeat_ack"}`로 응답한다. 60초 무응답이면 재연결한다. 서버는 유효한 프레임이 60초 동안 없는 기기를 오프라인으로 처리한다.
- 재접속하면 `hello` 직후 미확인 결과만 재전송한다. 실행 전 기록만 남은 ID는 `interrupted`로 보고한다. 이미 기록한 ID는 다시 실행하지 않는다. 시작 기한은 30초이고 허가 후 90초 내에 결과가 없거나 연결이 끊기면 서버는 `unknown`으로 처리한다. 나중에 같은 기기·명령의 저장된 결과로 복구할 수 있다.
- 잘못된 버전, 등록 모드와 다른 `hello`, 중복 세션, 다른 기기의 결과나 허용되지 않은 결과는 소켓을 닫고 확인 응답을 보내지 않는다. 반복 시 등록 모드와 구현 버전을 먼저 점검한다.

### 결과와 앱 표시

앱은 [요청 예시](#서버에서-확인할-요청)에 따라 빈 `args`로 제출한다. 202는 접수다. 명령 ID로 조회하거나 구독에서 같은 ID를 찾는다. 재시도는 원래 `request_key`를 유지한다. 오프라인에서 새 키는 409 `device_offline`이다.

| 런처의 `result.kind` | 앱의 `state` | 의미 |
| --- | --- | --- |
| `window_visible` | `succeeded` | 잠금 해제된 사용자 세션에서 메인 창 표시와 최소화 해제를 확인했다. 양의 정수 `observed_at_ms`를 같이 보낸다. |
| `session_locked` | `failed` | 사용자 세션이 잠겨 있다. |
| `simulator_busy` | `failed` | Live Range 등 사용 중인 화면을 보호하기 위해 창을 올리지 않았다. |
| `occupancy_unknown` | `failed` | 점유 여부를 판단할 수 없어 조작하지 않았다. |
| `window_not_visible` | `failed` | UI 처리 후에도 창이 숨겨져 있거나 최소화 상태임을 확인했다. |
| `start_deadline_elapsed` | `expired` | 기한을 지나 시작하지 않았다. |
| `interrupted` | `unknown` | 실행 여부나 최종 상태의 근거가 없다. |

앱의 `outcome`은 위 코드와 같다. 성공 외 결과에는 `kind`만 보낸다. 앱에서 해당 `observed_at_ms`는 `null`이다. 서버는 허가 전 단절에 `failed / disconnected_before_start`를 기록할 수 있다. `updated_at_ms`는 서버 저장 시각이다. 창 경로, 진단 원문, 임의 명령은 보내지 않는다.

### 호환성과 원복

기존 v1 프레임을 유지한다. [공유 타입](../../crates/protocol/src/lib.rs)과 [모바일 공개 타입](../../packages/mobile-client/src/index.ts)에 모드와 결과를 추가했다. 기존 DB에 `devices.is_launcher`가 없으면 첫 실행 시 추가한다. 기존 기기와 등록 요청에서 모드를 생략한 기기는 `simulator`다. 모의 성공은 `simulated_window_visible`로만 저장한다. 모드를 바꾸려면 별도로 등록한다. 모드 검사는 기기 자격의 용도를 구분하며 실행 파일 자체를 인증하지 않는다.

신규 결과를 읽을 수 있는 앱과 서버를 준비한 뒤 런처 등록을 시작한다. 구버전 서버는 신규 등록 본문의 `mode` 필드와 신규 결과를 처리하지 못한다. 배포 전 서비스를 정지하고 실행 파일·설정·일관된 DB 사본을 백업한다. 원복 시 신규 요청을 중단하고 변경 후 DB를 보존한 뒤 이전 실행 파일·설정·백업 DB를 함께 복구한다. 백업 이후 등록·해제 및 명령 기록 차이를 대조하고 폐기 자격이 복원되지 않도록 확인한다.

### 빌드 및 검증 기록

2026-12-14 · 기준 커밋 `76bf3b3`과 작업 트리 변경 포함. Windows x64, .NET 8 대상, Node 24, 로컬 Caddy와 모의 계정에서 확인했다.

- Rust 형식 검사와 테스트 11개, TypeScript strict 검사, 개발 모드와 기존 모의 EXE·DLL 전환 검사가 통과했다. 이전 DB 읽기, 모드 분리, 성공·실패 코드와 늦은 성공 복구는 Rust 테스트에서 입력한 결과로 확인했다.
- 직접 연결 예제에서 로컬 WS 명령 수신과 재시도를 확인했다. [계정 모드 검사](../../scripts/smoke-account.mjs)에서 등록과 C# WSS 연결, 잘못된 모드 거부, 점유 미확인 응답, 오프라인 거절, 미확인 결과 재전송, 서버 교체 후 재접속과 새 명령, 등록 해제 후 401 종료가 통과했다.
- Linux x86_64 musl 서버를 기존 R3와 별도 경로 `target/launcher-server/x86_64-unknown-linux-musl/release/link-server`에 빌드했다. SHA-256은 `d51d849e73834e164f39b533ac4cc6a16786553db2a568b14cf5265f91ca6692`다. Linux 실행 및 AWS 배포 전이다.
- 실제 WPF 창과 실계정은 미연결이다. 다음은 [실기 기준](../remote-control.md#첫-명령의-성공-조건)에 따라 트레이·최소화 복원, 잠금, Live Range 포커스·샷 수신 보존, 완전 종료 후 오프라인을 확인한다.

2026-12-15 07:45 KST · 서울 개인 Lightsail 배포 및 검증

- `27a7575`의 인계 기록에 있는 004 Linux 빌드를 적용했다. 전송 전후와 실행 중인 프로세스의 SHA-256이 위 기록과 일치했다. Link 서비스를 정지한 뒤 기존 실행 파일·서비스 설정·개인 설정·SQLite 디렉터리 전체를 서버의 `/root/link-pre-004-20261215-eL4WbN`에 보관했다. 원복은 위 [호환성과 원복](#호환성과-원복) 절차를 따른다.
- [계정 모드 검사](../../scripts/smoke-account.mjs)에 원격 C# 검사를 추가했다. .NET 8 예제 빌드 후 첫 로컬 C# 연결은 시간 초과됐고, 샌드박스 밖에서 `--launcher --replace` 전체 검사가 통과했다.
- 관리망 Windows PC 한 대에서 모의 계정으로 `--remote --two-pcs --launcher --wait-restart`를 실행했다. 같은 이름의 모의 PC 두 대에 기기별로 전달했고 C# 예제는 모드 불일치 거부, `occupancy_unknown` 반환, 오프라인 거절, 미확인 결과 재전송을 통과했다. Link 서버를 재시작해 기존 결과 복구와 새 명령, 하트비트, 등록 해제 후 자격 거부를 확인했다. 전후 HTTPS 204·401이 유지됐다.
- DB 무결성 검사와 배포 전 사본 대조에서 기존 기기 5건, 명령과 요청 키 각 7건이 보존됐다. 시험 후 명령과 요청 키는 각 13건이고 유효한 등록은 0건이다. 실제 런처 창, RN 화면과 LTE 망 분리는 아직 검증하지 않았다.

## 002 PC 연결 방식

**2026-12-14 · Windows 로컬 모의 검증 통과 · 제품은 C# 직접 연결로 결정**

- [공통 모듈](../../crates/windows-agent/src/lib.rs)이 서버 연결, 시작 허가와 기한 확인, 실행 기록과 재접속을 맡는다. [기존 EXE](../../crates/windows-agent/src/main.rs)와 [내장 예제](../../crates/windows-agent/examples/link_embedded_sim.rs)가 각각 창 표시 동작을 제공한다. 서버·모바일 API, 프로토콜 v1, DB 형식은 유지했다.
- [C# 콘솔 예제](../../examples/embedded/Program.cs)는 로컬에서 DLL을 호출해 명령 수신을 확인한다. 제품용 DLL 인터페이스는 미정이다. 예제는 호출 스레드를 계속 사용하므로 WPF 연동 시 연결 작업을 UI 스레드에서 분리하고 종료 처리와 UI 스레드의 창 상태 확인을 추가해야 한다.
- 자동 전환은 없다. 내장 예제 종료 후 기존 EXE를 같은 기기 자격과 실행 기록으로 시작하면 돌아갈 수 있다. 실제 런처, 실계정, AWS 설정은 변경하지 않았다.

2026-12-14 · 기준 커밋 `76bf3b3`과 작업 트리 변경 포함. Windows x64, .NET 8 대상 콘솔 예제 및 Rust 디버그 빌드.

- [전환 시험](../legacy.md#pc-연결-방식-전환-시험)에서 별도 EXE → C# 예제 → 별도 EXE 순으로 같은 개발용 기기에 연결했다. 이전 요청 키로 저장된 결과를 조회했고 새 명령의 C# 콜백은 한 번 실행됐다. 같은 실행 기록을 열려는 두 번째 EXE가 종료됐다. 내장 예제를 닫은 뒤 새 요청은 `device_offline`으로 거절됐다.
- Rust 형식 검사와 테스트 9개, 로컬 개발 모드와 별도 EXE의 계정 모드 HTTPS·WSS 검사도 통과했다. 결과는 모두 모의 관찰이며 실제 창 표시와 Live Range 공존은 미검증이다.

## 003 서버에서 PC로 명령 전달

**2026-12-14 · 개인 AWS와 모의 PC 두 대의 지정 전송 통과 · 별도 PC 및 실제 런처 연결 전**

서버 담당자는 모바일 앱 없이 테스트 요청을 보내 등록한 PC에 명령이 도착하고 같은 명령 ID로 결과가 저장되는지 확인한다. PC에서 먼저 AWS로 WSS 연결을 열어 둔다. 서버는 이 연결로 명령을 보내므로 PC에 수신 포트를 열거나 런처의 로컬 API를 외부에 공개할 필요가 없다.

### 서버에서 확인할 요청

한 PC에서 자동 등록부터 해제까지 확인할 때는 [원격 검사](../legacy.md#tls와-배포-후-검증)를 쓴다. 연결을 유지한 채 대상 PC를 직접 지정할 때는 [PC 지정 테스트](../legacy.md#모바일-앱-없이-특정-pc로-명령-보내기)를 쓴다.

[계정 모드](../legacy.md#계정-모드에서-모의-pc-연결)에서는 PC가 등록을 요청하고 테스트 클라이언트가 이름과 코드를 확인해 승인한다. PC가 교환 비밀로 발급받은 기기 토큰은 PC에만 보관한다. 관리망의 테스트 클라이언트는 HTTPS 요청에 `Authorization: Bearer <테스트 액세스 토큰>`과 `Client-Id: <테스트 클라이언트 ID>`를 보낸다. 개인 서버에서는 모의 계정만 사용한다.

1. `GET /v1/devices`의 `devices`에서 대상 PC의 `id`, `online: true`, `supported_actions`를 확인한다.
2. `POST /v1/commands`에 아래 JSON을 보낸다. 새 요청마다 UUID를 생성하고 응답을 못 받았을 때는 같은 키로 재시도한다.

   ```json
   {
     "device_id": "<등록한 PC의 id>",
     "action": "launcher.open",
     "args": {},
     "request_key": "1a102d38-1e14-4d1a-907a-42a25710fa23"
   }
   ```

3. HTTP 202 응답의 `id`로 `GET /v1/commands/{id}`를 조회한다. 202는 접수를 뜻한다. `state`, `outcome`, `observed_at_ms`로 [처리 결과](../remote-control.md#명령과-복구)를 확인한다. `unknown`이면 같은 ID를 다시 조회한다.
4. 미인증은 401, 다른 소유자의 기기는 404, 오프라인 새 요청과 요청 키 충돌은 각각 409 `device_offline`, 409 `request_key_conflict`다. 지원하지 않는 명령이나 추가 인자는 422다.

[메시지 순서](#메시지-순서)는 두 모드가 같다. 모의 PC는 `hello`의 `mode`를 `simulator`로 보내며 성공 결과는 `simulated_window_visible`이다. 시작 기한 만료는 `start_deadline_elapsed`, 중단은 `interrupted`로 보고한다.

### 서버 전달 검증

2026-12-14 · 서울 개인 Lightsail 기존 배포 · Windows 관리 PC에서 Node 24 테스트 클라이언트와 별도 EXE 모의 실행기를 함께 사용했다.

- 전용 계정·인스턴스와 SSH 대상을 대조했다. HTTPS 상태 조회 204, 미인증 기기 조회 401을 확인했다.
- [원격 검사](../../scripts/smoke-account.mjs)의 `--remote`로 임시 PC 등록, WSS 접속, `launcher.open` 제출, `succeeded`와 `simulated_window_visible` 및 관찰 시각 수신을 확인했다. 앱 소켓 재구독, 같은 요청 키와 명령 ID로 결과 재조회, 등록 해제와 폐기한 기기 자격 거부가 통과했다.
- 테스트 명령 이력은 서버에 남는다. 서버 재시작·배포·방화벽 변경은 없었다. 실제 런처, 별도 네트워크의 PC, 실계정과 모바일 앱은 검증 범위에서 제외했다.

### 기기 ID별 전달과 별도 PC 준비

2026-12-14 · 기준 커밋 `76bf3b3`과 작업 트리 변경 포함. Windows x64 한 대에서 Node 24와 서로 다른 기기 자격·저널을 쓰는 모의 실행기 두 개를 사용했다. [실행기](../../crates/windows-agent/src/lib.rs)는 새 결과를 저널에 저장하면 명령 ID와 결과를 출력하고 서버 저장 확인을 받으면 해당 ID를 출력한다. 기존 결과 재전송은 새 실행으로 출력하지 않는다. 통신 규격과 DB 형식은 유지했다.

- 로컬 HTTPS·WSS와 개인 AWS 기존 배포에서 [기기 두 대 검사](../legacy.md#tls와-배포-후-검증)를 통과했다. AWS 대상 대조 후 HTTPS 204·401을 확인했다. 같은 계정·같은 이름의 두 기기를 [테스트 도구](../../scripts/launcher-test.mjs)로 번갈아 지정했다. 각각 자기 명령만 기록했고 관찰 시각이 서버와 일치했다. 같은 키로 대상을 바꾸면 409 `request_key_conflict`, 한 기기 종료 후 그 기기의 새 요청은 409 `device_offline`, 기존 키 재전송은 이전 결과를 반환했다. 임시 기기 두 대를 해제했다. AWS에는 테스트 이력이 남으며 배포·방화벽 변경은 없었다.
- Rust 형식 검사와 테스트 9개, [개발 모드와 C# 전환](../../scripts/smoke.mjs), 로컬 서버 교체 후 재접속과 결과 복구가 통과했다.
- [별도 PC용 ZIP](../legacy.md#별도-windows-pc용-모의-실행기-zip)의 EXE와 스크립트를 빌드 원본과 대조했다. 압축을 푼 뒤 임시 로컬 HTTPS 서버에서 PowerShell 등록·승인, 릴리스 EXE의 WSS 접속, 명령 ID·관찰 시각과 서버 저장 확인, 등록 해제를 검증했다. ZIP SHA-256은 `EE315DA9B5867A13CC4E1DF283F6C55E579449010D7CA44B75AAB4D0CD8C7F5C`이다.

## 005 HTML 테스트 페이지

2026-12-15 · 로컬 구현 및 개인 AWS 검증 완료 · 실제 창 표시 검증 전

[관리 PC 브라우저](../legacy.md#html-테스트-페이지)에서 [모의 계정](../../scripts/console/account.mjs)으로 승인과 명령 전송을 확인했다. [실제 WPF](006-wpf-integration.md)는 006에서 다룬다.

- [계정 준비](../../scripts/console/account.mjs)는 기존 [인스턴스 대조](../../scripts/ip.mjs)를 재사용한다. 개인 서버의 SSH 대상과 인증서가 유효한 HTTPS 응답을 확인하고 모의 계정 자격을 메모리로 읽는다.
- [Node 서버](../../scripts/console/server.mjs)는 127.0.0.1:8790에서 고정된 HTML·CSS·JS만 제공한다. [createLinkClient](../../packages/mobile-client/src/index.ts)가 HTTPS와 WSS를 맡는다. 활성 탭은 WSS 하나를 공유하며 마지막 탭이 구독을 닫으면 서버도 구독을 해제한다.
- [화면](../../scripts/console/console.js)은 같은 출처에서만 승인과 명령을 요청한다. 연결이 끊기면 이전 명령 결과를 유지하고 PC 상태를 미확인으로 표시한다. 로그는 탭 메모리에 최근 200줄만 유지한다. 계정·기기 자격과 교환용 secret은 브라우저로 전달하지 않는다.
- [임시 PC 도구](../../scripts/console/test-pc.mjs)가 등록을 요청하고 사용자가 승인하면 자격을 교환한다. 임시 저널을 사용하고 종료 시 자신의 기기 ID를 해제한다. 페이지를 중단하려면 로컬 Node 프로세스를 종료한다.

| 로컬 경로 | 요청과 응답 |
| --- | --- |
| GET `/events` | SSE로 `{"state":"connecting"}`, `disconnected` 또는 `{"state":"live","devices":[],"recent_commands":[]}` 형식의 상태를 전달한다. |
| POST `/approve` | `{"name":"HomePC","code":"<12자리>"}` → `{"approved":true}`. PC가 교환을 마치면 목록이 바뀐다. |
| POST `/open` | `{"device_id":"<UUID>","request_key":"<UUID>"}` → 명령 ID·기기 ID·상태·결과·관찰 및 기록 시각. 응답 유실 시 같은 탭의 sessionStorage에 보관한 키로 재전송한다. |

다른 Host·출처는 403, 잘못된 필드는 400, JSON 이외의 제출은 415로 거부한다. AWS 오류는 HTTP 상태와 허용한 오류 코드, 재시도 대기 초만 전달한다. 통신 오류는 502다. PC 이름과 등록 코드는 승인 요청 본문에만 함께 전송한다.

### 브라우저 검증

Windows, Node 24.22.1, Chrome, 기존 개인 AWS 서버에서 검증했다. 같은 PC에서 두 실행기를 동시에 연결했다. 시각은 KST다.

| 확인 항목 | 결과 |
| --- | --- |
| 등록과 대상 선택 | 최초 등록 0대. 페이지에서 두 등록 승인 후 서로 다른 ID의 simulator·launcher 온라인 표시와 선택 전환 확인 |
| 모의 PC | 08:08:45.125 관찰, 08:08:45.206 서버 기록. `succeeded / simulated_window_visible` |
| C# 예제 | 08:08:57.183 서버 기록. `accepted → delivered → running → failed`, `occupancy_unknown`, 관찰 시각 없음. 창 점유 정보가 없는 예제의 정상 거절 |
| 결과 대조와 정리 | 브라우저에 표시된 각 명령 ID를 PC 수신·서버 저장 확인과 대조했다. 두 임시 기기 모두 해제 후 목록에서 제거 확인 |
| 회귀 검사 | [로컬 서버 검사](../../scripts/console/server.test.mjs) 3개, IP 도구 검사 7개, 기존 `node scripts/smoke.mjs` 통과. .NET 8 대상 빌드 경고·오류 0건. Cargo를 찾지 못해 기존 debug 모의 실행기와 서버를 사용했다. |
