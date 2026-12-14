# 003 AWS 서버에서 PC로 런처 열기 전달

**2026-12-14 · 개인 AWS와 모의 PC 두 대의 지정 전송 통과 · 별도 PC 및 실제 런처 연결 전**

## 담당 범위

서버 담당자는 모바일 앱 없이 테스트 요청을 보내 등록한 PC에 명령이 도착하고 같은 명령 ID로 결과가 저장되는지 확인한다. PC에서 먼저 AWS로 WSS 연결을 열어 둔다. 서버는 이 연결로 명령을 보내므로 PC에 수신 포트를 열거나 런처의 로컬 API를 외부에 공개할 필요가 없다.

| 담당 | 연동 지점 | 확인 기준 |
| --- | --- | --- |
| AWS 서버 | 기기 등록·소유권 확인, 명령 접수, 연결된 PC에 전달, 결과 저장·조회 | 요청 키 재전송 시 같은 명령 ID, 오프라인 새 요청 거절, 재접속 후 결과 복구 |
| PC 연결 모듈 | `/v1/agent`에 접속하고 시작 허가를 받으면 런처를 제어한 뒤 결과 보고 | 동일 명령을 한 번만 처리하고 보고하지 못한 결과를 재전송 |
| 모바일 앱 담당자 | [기기 조회·명령 제출·결과 구독](../../README.md#앱-연결-계약) | 선택한 PC와 같은 명령 ID의 결과 및 관찰 시각 표시 |

## 서버에서 확인할 요청

한 PC에서 자동 등록부터 해제까지 확인할 때는 [원격 검사](../../README.md#tls와-배포-후-검증)를 쓴다. 연결을 유지한 채 대상 PC를 직접 지정할 때는 [PC 지정 테스트](../../README.md#모바일-앱-없이-특정-pc로-명령-보내기)를 쓴다.

[계정 모드](../../README.md#계정-모드에서-모의-pc-연결)에서는 PC가 등록을 요청하고 테스트 클라이언트가 이름과 코드를 확인해 승인한다. PC가 교환 비밀로 발급받은 기기 토큰은 PC에만 보관한다. 관리망의 테스트 클라이언트는 HTTPS 요청에 `Authorization: Bearer <테스트 액세스 토큰>`과 `Client-Id: <테스트 클라이언트 ID>`를 보낸다. 개인 서버에서는 모의 계정만 사용한다.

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

## PC 수신 규격 v1

PC가 `wss://<서버>/v1/agent`에 연결하면서 업그레이드 요청에 `Authorization: Bearer <기기 토큰>`을 넣는다. 아래 각 행은 하나의 JSON 텍스트 메시지다. `<id>`는 모든 단계에서 같은 명령 ID를 사용한다. 시각은 Unix 밀리초 예시다.

| 방향 | 메시지 예시 | 처리 |
| --- | --- | --- |
| PC → 서버 | `{"type":"hello","version":1,"mode":"simulator"}` | 접속 후 5초 안에 전송한다. |
| 서버 → PC | `{"type":"offer","command_id":"<id>","action":"launcher.open"}` | 제안만으로 실행하지 않는다. |
| PC → 서버 | `{"type":"received","command_id":"<id>"}` | 수신 확인 후 시작 허가를 기다린다. |
| 서버 → PC | `{"type":"start","command_id":"<id>","start_by_ms":1800000030000,"remaining_ms":29500}` | 현재 연결에서 받은 제안과 대조하고 실행 기록을 남긴다. |
| PC → 서버 | `{"type":"started","command_id":"<id>"}` | 동작 직전 절대 기한과 제안 수신 후 경과 시간을 모두 확인한다. |
| PC → 서버 | `{"type":"finished","command_id":"<id>","result":{"kind":"simulated_window_visible","observed_at_ms":1800000001000}}` | PC에 먼저 기록한 모의 결과를 전송한다. |
| 서버 → PC | `{"type":"result_ack","command_id":"<id>"}` | 서버 저장이 끝났다. PC는 결과 재전송을 중단한다. |

- 20초마다 PC가 `{"type":"heartbeat"}`를 보내면 서버는 `{"type":"heartbeat_ack"}`로 응답한다. 서버는 60초간 유효한 메시지가 없으면 오프라인으로 처리한다.
- 시작 기한을 넘기면 `result`에 `{"kind":"start_deadline_elapsed"}`, 실행 도중 중단되어 결과가 불명확하면 `{"kind":"interrupted"}`를 보낸다. 재접속 시 이전 명령을 다시 실행하지 않고 미확인 결과만 재전송한다.
- 개인 AWS 기존 배포는 모의 모드만 지원한다. 새 서버의 실제 모드·관찰 결과·실패 코드와 호환성은 [런처 직접 연결 명세](004-launcher-direct.md)를 따른다. 모의 성공을 실제 창 표시로 해석하지 않는다.

## 검증 기록

2026-12-14 · 서울 개인 Lightsail 기존 배포 · Windows 관리 PC에서 Node 24 테스트 클라이언트와 별도 EXE 모의 실행기를 함께 사용했다.

- 전용 계정·인스턴스와 SSH 대상을 대조했다. HTTPS 상태 조회 204, 미인증 기기 조회 401을 확인했다.
- [원격 검사](../../scripts/smoke-account.mjs)의 `--remote`로 임시 PC 등록, WSS 접속, `launcher.open` 제출, `succeeded`와 `simulated_window_visible` 및 관찰 시각 수신을 확인했다. 앱 소켓 재구독, 같은 요청 키와 명령 ID로 결과 재조회, 등록 해제와 폐기한 기기 자격 거부가 통과했다.
- 테스트 명령 이력은 서버에 남는다. 서버 재시작·배포·방화벽 변경은 없었다. 실제 런처, 별도 네트워크의 PC, 실계정과 모바일 앱은 검증 범위에서 제외했다.

### 기기 ID별 전달과 별도 PC 준비

2026-12-14 · 기준 커밋 `76bf3b3`과 작업 트리 변경 포함. Windows x64 한 대에서 Node 24와 서로 다른 기기 자격·저널을 쓰는 모의 실행기 두 개를 사용했다. [실행기](../../crates/windows-agent/src/lib.rs)는 새 결과를 저널에 저장하면 명령 ID와 결과를 출력하고 서버 저장 확인을 받으면 해당 ID를 출력한다. 기존 결과 재전송은 새 실행으로 출력하지 않는다. 통신 규격과 DB 형식은 유지했다.

- 로컬 HTTPS·WSS와 개인 AWS 기존 배포에서 [기기 두 대 검사](../../README.md#tls와-배포-후-검증)를 통과했다. AWS 대상 대조 후 HTTPS 204·401을 확인했다. 같은 계정·같은 이름의 두 기기를 [테스트 도구](../../scripts/launcher-test.mjs)로 번갈아 지정했다. 각각 자기 명령만 기록했고 관찰 시각이 서버와 일치했다. 같은 키로 대상을 바꾸면 409 `request_key_conflict`, 한 기기 종료 후 그 기기의 새 요청은 409 `device_offline`, 기존 키 재전송은 이전 결과를 반환했다. 임시 기기 두 대를 해제했다. AWS에는 테스트 이력이 남으며 배포·방화벽 변경은 없었다.
- Rust 형식 검사와 테스트 9개, [개발 모드와 C# 전환](../../scripts/smoke.mjs), 로컬 서버 교체 후 재접속과 결과 복구가 통과했다.
- [별도 PC용 ZIP](../../README.md#별도-windows-pc용-모의-실행기-zip)의 EXE와 스크립트를 빌드 원본과 대조했다. 압축을 푼 뒤 임시 로컬 HTTPS 서버에서 PowerShell 등록·승인, 릴리스 EXE의 WSS 접속, 명령 ID·관찰 시각과 서버 저장 확인, 등록 해제를 검증했다. ZIP SHA-256은 `EE315DA9B5867A13CC4E1DF283F6C55E579449010D7CA44B75AAB4D0CD8C7F5C`이다.

다음 검증은 허용망의 **다른 Windows PC**에서 ZIP을 실행하고 관리 PC에서 [대상 지정](../../README.md#모바일-앱-없이-특정-pc로-명령-보내기) 후 양쪽 기록을 대조하는 것이다. 별도 네트워크와 실제 창 표시는 각각 추가로 확인한다.
