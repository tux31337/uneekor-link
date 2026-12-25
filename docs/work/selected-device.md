# ⑦ 계정별 선택 PC

2026-12-24 · [서울 DEV 배포 완료](command-history.md#서울-dev-배포와-복구) · 모바일 실기 두 대의 동기화 검수 대기

[모바일 연동](../integration/mobile.md#계정별-선택-pc)에서 여러 휴대폰이 같은 계정의 마지막 선택을 공유하도록 한다. ⑥ 명령 이력과 023 업데이트·다운로드는 별도 작업이다. Windows Agent와 명령 대상 결정 방식은 유지한다.

## 설계와 구현

- [HTTP](../api/openapi.yaml)의 `/v1/selected-device`에서 GET으로 조회하고 PUT으로 `{"device_id":"…"}`를 저장하며 DELETE로 지운다. 세 응답은 모두 `selected_device_id`를 담는다. 기존 앱 로그인으로 계정을 정하고 목록과 동일한 등록·소유·승인 조건을 적용한다. 선택만으로 명령 실행 권한을 부여하지 않는다.
- [저장소](../../crates/server/src/store.rs)는 기존 DB를 열 때 `selected_devices`를 추가한다. 계정 기본 키로 한 행만 유지하고 마지막 저장을 적용한다. 기존 계정의 초기값은 null이다. 등록 삭제와 [멤버 삭제](../../crates/server/src/store/shared.rs) 트리거는 해당 선택을 같은 트랜잭션에서 지운다. 재등록이나 재승인으로 복원하지 않는다.
- [SDK](../../packages/mobile-client/src/index.ts)는 첫 목록과 [WebSocket](../api/websocket.md#모바일-앱-구독)에서 같은 값을 읽는다. 다른 단말의 저장·초기화도 계정 구독에 반영한다. 연락이 끊기면 재연결 스냅샷으로 복원한다. 이전 서버는 필드를 생략한다. 기존 로컬 값을 자동으로 올리지 않는다.
- 배포 시 서버와 [프록시 경로](../../deploy/shared/routes.caddy)를 함께 반영해야 한다. 원복 시 이전 서버와 경로로 되돌리고 DB는 유지한다. 앱은 필드가 없는 서버에서 선택 API 호출을 중단한다.

## 요구사항과 검증

| 상황 | 결과와 근거 |
| --- | --- |
| 여러 PC, 온라인 여부와 무관한 선택과 변경 | [계정 통합 시험](../../scripts/account-qr/selection.mjs)에서 동일 Owner의 오프라인 PC 두 대를 등록하고 다른 단말에서 변경 확인 |
| 재로그인, 서버 재시작, 초기화 | 새 토큰과 다른 Client-Id로 저장값 확인. [모의 실행기 시험](../../scripts/smoke.mjs)에서 재연결과 반복 초기화 확인 |
| 접근 권한 | 타 계정과 승인 대기는 404, 승인 후 선택 성공. 회수 후 Member 구독에서 선택이 사라지고 Owner 선택 유지 |
| 탈퇴, 재승인, 등록 해제 | 저장소 단위 시험에서 삭제·재승인 후 null과 해제 실패 시 선택 복구 확인. 통합 시험에서 다른 PC로 자동 전환되지 않음 |

## 빌드·배포 기록

Windows 로컬, `6767b35` 기반 작업본, Node 24.14.1. 아래 검사를 통과했다. 계정 시험은 OpenSSL로 모의 인증 서버의 인증서를 만들고 루프백 Link 서버에 직접 연결한다.

- `cargo fmt --all -- --check`, `cargo test --workspace --locked` ⑦ 단독 90건과 ⑥ 포함 작업본 91건, `cargo build --workspace --locked`
- `tsc --project packages/mobile-client/tsconfig.json`, `node scripts/smoke.mjs`, `node scripts/smoke-account.mjs --selection`
- `npm test --prefix scripts/api-docs` 23건

12월 23일 검증 당시에는 서울 DEV 배포와 RN 화면 연결, 실기 두 대의 동기화 및 실제 프록시 경유 시험 전이었다.

## Agent에서 PC 선택

2026-12-24 · [모바일 Agent 작업본](command-history.md#agent-화면-연동)의 홈·대화·PC 상세에서 [공통 선택 처리](../../../uneekor-mobileapp/src/features/agent/chosen-pc-store.ts)를 사용한다. 첫 목록과 구독에 선택 필드가 있으면 서버 값을 적용한다. 명시적인 미선택과 권한 상실 시 PC를 다시 고르게 한다. 필드가 없는 서버에서만 기존 로컬 선택을 쓴다. [회귀 검사](../../../uneekor-mobileapp/tests/link-agent.cjs)에서 다른 단말의 최신 선택, 로그아웃 뒤에 도착한 저장 응답, 이전 서버에서의 동작을 확인했다. 서울 프록시에서 미인증 요청 차단을 확인했고 실기 두 대의 로그인 후 동기화 검수가 남았다.
