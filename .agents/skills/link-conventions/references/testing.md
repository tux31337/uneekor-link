# 변경별 검증

아래 명령은 프로젝트 루트에서 실행한다. Windows 빌드에는 Rust stable MSVC와 Visual Studio C++ 빌드 도구를 사용한다.

| 변경 범위 | 실행할 검증 |
| --- | --- |
| Rust 코드 | `cargo fmt --all -- --check`로 형식을 확인하고 `cargo test --workspace --locked`로 워크스페이스 테스트를 실행한다. |
| 모바일 클라이언트 | TypeScript CLI가 있는 환경에서 `tsc --project packages/mobile-client/tsconfig.json`으로 strict 타입 검사를 실행한다. |
| 프로세스 간 메시지, 앱 요청·구독, 재연결 | `cargo build --workspace --locked` 후 Node 24 이상에서 `node scripts/smoke.mjs`를 실행한다. 스크립트가 `target/debug`의 서버와 실행기 바이너리를 직접 사용하므로 빌드를 먼저 한다. |
| 공유 PC와 단말 | [로컬 준비](../../../../docs/legacy.md#pc-공유-로컬-검증) 후 `node scripts/smoke-account.mjs --shared-pc --game-start`와 `node scripts/smoke-account.mjs --controllers --auto-setup`으로 모의 검증한다. |
| Windows Agent·WPF·런처 웹 | [격리 빌드](../../../../docs/legacy.md#pc-공유-wpf와-webview2-검증) 후 `node scripts/smoke-account.mjs --shared-agent --game-start`, `node scripts/smoke-account.mjs --shared-wpf --auto-setup --game-start`를 해당 범위에 맞게 쓴다. [실행본과 관찰 도구](../../../../docs/work/019-qa-prep.md)도 구분한다. |
| v8 권한과 공유 게임 제어 | [격리 빌드](../../../../docs/work/025-game-download.md#원격-관리-검증) 후 `LINK_TEST_ARTIFACTS`를 해당 경로로 지정한다. `node scripts/game-install/verify-management.mjs --game-control --windows-agent`로 [회수·재승인과 양쪽 단말](../../../../docs/work/026-permissions.md#검증-기준)을 검증한다. |
| 모바일 Agent 탭의 PC 화면 | SDK 타입 검사와 별도로 인접 앱에서 [명령 복구 회귀](../../../../docs/work/020-pc-readiness.md#검증-기록과-인계)를 실행한다. 앱 재시작·구독 복구 시 새 실행 0회를 확인한다. |
| 관리자 | [서울 웹 모의 절차](../../../../README.md#서울-개발용-관리자-페이지)는 `node scripts/smoke-account.mjs --seoul-admin`과 `.\scripts\verify-admin-access.ps1`을 사용한다. [초기화와 가상 PC](../../../../README.md#로컬-관리자-페이지)는 임시 DB·시험 키로 분리한다. |
| Agent 교체·복구 | [임시 프로필 검사](../../../../README.md#agent-교체와-복구-시험) `.\scripts\verify-agent-update.ps1`, 연결 포함 시 `-Connection`을 쓴다. [통합 시험](../../../../docs/work/023-agent-deployments.md#격리-시험)은 `.\scripts\verify-deployments.ps1`로 DEV·QA를 검증한다. |
| GameDay 모의 연동 | [로컬 검증](../../../../docs/work/025-game-download.md#로컬-런처-카드)에서 `.\scripts\verify-game-download.ps1`은 인자 없이 실행한다. Node 3개 시험과 모바일·런처 브라우저 시험을 구분한다. `LINK_ADMIN_BROWSER`는 설치한 Chromium과 맞는 `playwright-core` 폴더의 절대 경로다. |
| C# 모의 작업 | [작업 상태 모의 검증](../../../../docs/work/025-wpf-game-update.md#작업-상태-모의-검증)은 `dotnet run --project windows/GameUpdateTrial -c Release`와 `node scripts/game-install/compare-trial.mjs`로 실행한다. 이 검사는 WPF 연결이나 Windows 서비스 등록을 포함하지 않는다. |
| 설치 시험 도구 | 일반 권한 `.\scripts\game-install\verify-windows.ps1 -Iso`로 [시험 ISO](../../../../docs/work/025-game-install-service.md#1b-시험-iso)를 재생성하고 추출본·지문·만료를 확인한다. 서비스 등록과 복원은 [격리 게스트 검수표](../../../../docs/work/025-game-install-service.md#1b-게스트-검수표)에서만 확인한다. |
| 문서·스킬 | [API 문서 검사](../../../../docs/api/README.md#로컬-미리보기) `npm test --prefix scripts/api-docs`와 인자 없는 `node scripts/api-docs/publish.mjs`는 로컬 검증이다. 그 밖의 Markdown·HTML 상대 경로와 앵커, 인접 저장소 파일, 명령·환경 설정·검수본 지문을 별도로 확인한다. |

## 회귀를 확인할 위치

- 명령 상태나 기한을 바꾸면 메모리 SQLite와 명시적인 시각을 사용하는 서버 테스트를 확인한다. 같은 키의 재전송과 새 키의 연속 탭은 각각 어떤 명령 ID를 받는지, 기한 경계와 허가 전후 단절은 어떤 상태로 저장되는지 검증한다. [서버 저장소 테스트](../../../../crates/server/src/store.rs)
- 실행기 복구를 바꾸면 관찰을 마친 ID와 결과 없이 중단된 ID로 저널을 다시 연다. 어떤 결과를 재보고하는지, 서버 확인 뒤에는 전송 대기에서 빠지면서도 같은 ID의 두 번째 동작을 막는지 확인한다. [C# 저널](../../../../windows/Agent/Journal.cs) · [Windows 설치 검사](../../../../windows/VerifySetup/Program.cs) · [Rust 실행기 저널 테스트](../../../../crates/windows-agent/src/journal.rs)
- HTTP·WebSocket 계약을 바꾸면 공개 클라이언트로 기기를 조회하고 명령을 제출한 뒤 구독에서 같은 ID와 결과를 확인한다. 기존 스모크 시나리오는 미허용 입력, 오프라인 요청, 키 충돌, 서버 재시작 후 스냅샷 복원도 다룬다. 새 실패 조건은 이를 재현할 수 있는 가장 가까운 테스트에 추가한다. [스모크 시나리오](../../../../scripts/smoke.mjs)

## Windows 실기

초기 Rust 실행기의 `--simulate` 성공 결과는 `simulated_window_visible`이다. `--inspect-install`은 설치 등록과 파일 존재 여부를 읽는다. C# Agent는 [`--check`](../../../../docs/integration/launcher.md#연결-점검), 현장용 관찰 도구는 [`--build`](../../../../docs/work/019-qa-prep.md#12월-21일-현장-기록)로 구분한다. 실제 창 표시를 변경할 때는 설치된 배포본에서 콜드 스타트·트레이 복원·잠금 상태를 확인하고, Live Range 사용 중에는 기존 포커스와 샷 수신이 유지되는지 기록한다. [Windows 연동 통과 기준](../../../../docs/remote-control.md)
