# 내 명령 이력

2026-12-23 · 실시간 구독은 최근 20건을 유지하고 [모바일 이력 조회](../integration/mobile.md)는 서버가 접수한 본인 명령을 끝까지 읽는다. 접수 중 새 명령이 들어와도 페이지 경계가 밀리지 않도록 마지막 명령 ID로 다음 조회를 시작한다. 현재 PC 접근 권한과 앱 버전을 매번 확인한다. 제품별 상세와 접수 전 거절은 목록에서 제외한다.

Windows 로컬에서 Rust 90건, TypeScript strict 검사, API 문서 23건과 모의 실행기 통합 시험을 통과했다. 23건 연속 조회, 같은 PC의 요청자 분리, 재시도 중복 제거, 등록 해제와 서버 재시작 후 커서 복원을 확인했다. 당시에는 서버 배포와 RN 화면 연결 전이었다.

## Agent 화면 연동

2026-12-24 · 모바일 `hj/new-app-test`의 `fc1c111d` 기반 미커밋 작업본. [PC 명령 탭](../../../uneekor-mobileapp/src/features/agent/agent-history-screen.tsx)과 PC별 전체 보기에 [이력 조회](../../../uneekor-mobileapp/src/features/agent/agent-history-store.ts)를 연결했다. 실시간 결과와 페이지를 명령 ID로 합치고, 권한이 바뀌거나 커서가 무효면 첫 페이지부터 읽는다. 구버전의 404·405에서는 최근 구독 및 기존 기기 기록 중 접근 가능한 PC만 표시한다. [PC 상세](../../../uneekor-mobileapp/src/features/agent/components/pc-linked.tsx)는 마지막 조작을 복원하고 채팅의 확인 카드는 해당 카드에서 보낸 결과만 추적한다.

- Windows · Node 24.22.1, Link `28d2f41` 기반 별도 빌드. 기존 12월 23일 실행본에서는 선택 필드 생략과 이력 405를 확인했다. 최신 빌드에서 `scripts/smoke.mjs`, `scripts/smoke-account.mjs --selection`, `--shared-pc --game-start`, `scripts/game-install/check-install-client.mjs`와 SDK 타입 검사를 통과했다.
- 앱 [HTTP 클라이언트](../../../uneekor-mobileapp/src/data/client/link.ts)와 구독 코드를 루프백 `shared-pc` v7과 모의 계정·Agent에 연결했다. 선택·해제, 21건을 20+1로 조회, 같은 키의 추가 실행 0회와 잘못된 커서 400을 확인했다. 모바일에서 아래 144건, 타입 검사와 변경 소스 포맷 검사 통과. ESLint 오류 0건, 기존 Axios 경고 1건.

```text
node --test "tests/agent-*.cjs" "tests/link-*.cjs" "tests/pc-*.cjs" tests/club-shot-recording.cjs tests/power-u-report-route.cjs tests/session-offer.cjs tests/device-settings-link.cjs
```

Android와 iOS 개발용 JavaScript 번들을 생성했다. 기기 설치, 기존 등록과 서울 서버는 변경하지 않았다.

**다음 검수** · [선택 PC](selected-device.md#agent에서-pc-선택)와 [다운로드 표시](../api/game-download.md#작업-단계별-표시)를 함께 확인한다. 서울 DEV 주소를 설정한 검수용 앱에서 두 단말로 같은 계정에 로그인해 선택 변경·해제, 이력 더 보기, 권한 회수 후 이전 이력 제거를 확인한다. 일반 앱의 로컬 환경 파일에는 `EXPO_PUBLIC_LINK_API_ENDPOINT`가 없다.

## 서울 DEV 배포와 복구

**2026-12-24 13:29 KST · `main`의 `28d2f41`** · 서울 `link-shared`에 내 명령 이력과 [계정별 선택 PC](selected-device.md)를 배포했다. 실행 중인 서버와 Linux x86_64 musl Release의 SHA-256은 `155a12002311e35188891ec4e4db277be2097c3906c8d243aba50e0c2227ad39`다. 기존 Caddy 설정에 [선택 경로](../../deploy/shared/routes.caddy)만 추가했다. 적용한 Caddyfile의 SHA-256은 `e19aab0af17c1a492e384cde6e7f938639ee433b22dc4aebd6cf2d2e7c0fee9d`다. 025 설정과 Agent 패키지, 설치본은 유지했다. Power-U 중계는 키와 실서버 설정을 넣지 않았고 공개 경로도 닫혀 있다.

- **사전 검증** · Rust 1.100.1 형식 검사와 테스트 114건, SDK 타입, API 문서 23건과 정적 파일 18개, 모의 명령·PC 선택·공유 PC v7·단말·서울 관리자와 관리망 검사를 통과했다. 로컬 HTTPS 프록시에서 모의 로그인 두 개로 선택 저장·조회·해제와 이력 조회를 확인했다. 서울의 격리 네트워크에서 DB 복제본으로 새 서버 → 기존 서버 → 새 서버 순으로 기동해 기존 테이블의 모든 행을 대조했다.
- **전환** · 전용 AWS 계정·서울 인스턴스·관리망과 SSH 호스트 키를 확인했다. 마지막 명령 이후 329초, 미완료 명령·다운로드·설치·교체 예약과 인증 대기 0건을 확인했다. `link-shared` 정지 후 SQLite 4개를 다시 백업하고 무결성과 외래 키를 검사했다. `link-shared`와 `link-proxy` 전환 시작 후 1.597초 안에 내부 HTTPS 검사를 마쳤다. 첫 v7 Agent 재연결은 1.218초 후였다. PC 등록 1건, 휴대폰 2건, 명령·요청 키 각 560건, 다운로드 17건과 관리자 2명의 기존 기록을 확인했다.
- **외부 HTTPS** · `/shared/healthz` 204. 미인증 `/shared/v1/selected-device` GET은 404에서 401로 바뀌었고 PUT·DELETE는 401, POST는 405였다. `GET /shared/v1/commands?limit=1`은 405에서 401로 바뀌었다. 관리자 로그인 화면과 DEV 다운로드 안내는 200, 보호된 관리자 API와 게임 다운로드 조회는 401, 리포트 중계는 404였다. 서울의 실계정으로 선택이나 명령을 변경하지 않았다.
- **13:32 KST 관찰** · 전환 전 등록된 PC와 같은 ID의 v7 연결과 앱 구독을 구분해 확인했다. 앱은 전환 시작 3.176초 후 다시 구독했다. 접근 가능한 PC 선택 1건이 저장됐고 새 `software.status` 2건이 성공했다. 206초 동안 두 서비스의 오류 로그는 0건이었다. 실기 두 대의 화면 동기화와 권한 회수 검수는 남았다.
- **복구** · 서버의 `/root/link-28d2f41-OmkZgoga/` 아래 `before/`에 [직전 서버](025-game-download.md#최초-승인-한-번과-view-무인-설치)와 프록시·서비스 설정, `online/`과 `final/`에 가동 중과 정지 후의 DB가 있다. 복귀 시 진행 작업이 없는지 확인하고 `link-shared`를 정지한다. 이전 `link-server-download-dev-025`와 `Caddyfile`을 각각 `/usr/local/lib/link-shared/`와 `/etc/link-personal/`에 기존 권한으로 복원한다. 현재 DB를 유지하고 `link-shared` 기동과 `link-proxy` 재시작 후 지문, HTTPS와 v7 재접속을 대조한다.
