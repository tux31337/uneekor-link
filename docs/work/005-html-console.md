# 005 HTML 테스트 페이지

2026-12-15 · 로컬 구현 및 개인 AWS 검증 완료 · 실제 창 표시 검증 전

[원격 제어 기획](../remote-control.md)의 모바일 요청을 [관리 PC 브라우저](../../README.md#html-테스트-페이지)에서 시험한다. 실제 WPF 연결은 후속 [006 작업](006-wpf-integration.md)에서 Codex가 진행하고 RN 화면은 모바일 담당자가 맡는다. 서버 API와 AWS 설정은 유지한다.

## 설계와 구현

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

## 검증 기록

Windows, Node 24.22.1, Chrome, 기존 개인 AWS 서버에서 검증했다. 같은 PC에서 두 실행기를 동시에 연결했다. 시각은 KST다.

| 확인 항목 | 결과 |
| --- | --- |
| 등록과 대상 선택 | 최초 등록 0대. 페이지에서 두 등록 승인 후 서로 다른 ID의 simulator·launcher 온라인 표시와 선택 전환 확인 |
| 모의 PC | 08:08:45.125 관찰, 08:08:45.206 서버 기록. `succeeded / simulated_window_visible` |
| C# 예제 | 08:08:57.183 서버 기록. `accepted → delivered → running → failed`, `occupancy_unknown`, 관찰 시각 없음. 창 점유 정보가 없는 예제의 정상 거절 |
| 결과 대조와 정리 | 브라우저에 표시된 각 명령 ID를 PC 수신·서버 저장 확인과 대조했다. 두 임시 기기 모두 해제 후 목록에서 제거 확인 |
| 회귀 검사 | [로컬 서버 검사](../../scripts/console/server.test.mjs) 3개, IP 도구 검사 7개, 기존 `node scripts/smoke.mjs` 통과. .NET 8 대상 빌드 경고·오류 0건. Cargo를 찾지 못해 기존 debug 모의 실행기와 서버를 사용했다. |

실제 WPF의 `window_visible`과 관찰 시각, 별도 PC와 휴대폰 연결은 [후속 작업](../handoff.md)에 남긴다.
