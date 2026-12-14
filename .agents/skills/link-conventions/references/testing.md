# 변경별 검증

아래 명령은 프로젝트 루트에서 실행한다. Windows 빌드에는 Rust stable MSVC와 Visual Studio C++ 빌드 도구를 사용한다.

| 변경 범위 | 실행할 검증 |
| --- | --- |
| Rust 코드 | `cargo fmt --all -- --check`로 형식을 확인하고 `cargo test --workspace --locked`로 워크스페이스 테스트를 실행한다. |
| 모바일 클라이언트 | TypeScript CLI가 있는 환경에서 `tsc --project packages/mobile-client/tsconfig.json`으로 strict 타입 검사를 실행한다. |
| 프로세스 간 메시지, 앱 요청·구독, 재연결 | `cargo build --workspace --locked` 후 Node 24 이상에서 `node scripts/smoke.mjs`를 실행한다. 스크립트가 `target/debug`의 서버와 실행기 바이너리를 직접 사용하므로 빌드를 먼저 한다. |
| 문서·스킬 | 바뀐 상대 링크를 열고, 문서가 가리키는 명령·경로·코드 이름을 현재 구현과 대조한다. |

## 회귀를 확인할 위치

- 명령 상태나 기한을 바꾸면 메모리 SQLite와 명시적인 시각을 사용하는 서버 테스트를 확인한다. 같은 키의 재전송과 새 키의 연속 탭은 각각 어떤 명령 ID를 받는지, 기한 경계와 허가 전후 단절은 어떤 상태로 저장되는지 검증한다. [서버 저장소 테스트](../../../../crates/server/src/store.rs)
- 실행기 복구를 바꾸면 관찰을 마친 ID와 결과 없이 중단된 ID로 저널을 다시 연다. 어떤 결과를 재보고하는지, 서버 확인 뒤에는 전송 대기에서 빠지면서도 같은 ID의 두 번째 동작을 막는지 확인한다. [실행기 저널 테스트](../../../../crates/windows-agent/src/journal.rs)
- HTTP·WebSocket 계약을 바꾸면 공개 클라이언트로 기기를 조회하고 명령을 제출한 뒤 구독에서 같은 ID와 결과를 확인한다. 기존 스모크 시나리오는 미허용 입력, 오프라인 요청, 키 충돌, 서버 재시작 후 스냅샷 복원도 다룬다. 새 실패 조건은 이를 재현할 수 있는 가장 가까운 테스트에 추가한다. [스모크 시나리오](../../../../scripts/smoke.mjs)

## Windows 실기

`--simulate`의 성공 결과는 `simulated_window_visible`이다. `--inspect-install`은 설치 등록과 파일 존재 여부를 읽는다. 실제 창 표시를 변경할 때는 설치된 배포본에서 콜드 스타트·트레이 복원·잠금 상태를 확인하고, Live Range 사용 중에는 기존 포커스와 샷 수신이 유지되는지 기록한다. [Windows 연동 통과 기준](../../../../docs/remote-control.md)
