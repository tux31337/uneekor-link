# Uneekor Link 작업 규약

이 프로젝트는 휴대폰에서 PC의 런처를 열고 관찰 결과를 돌려받는 흐름을 구현한다. 현재 개발 환경은 루프백 서버, 모의 Windows 실행기 한 대, RN용 TypeScript 클라이언트로 구성된다. 실행 방법은 [개발 안내](README.md), 실제 Windows 연동과 제품 단계별 통과 기준은 [원격 제어 기획](docs/remote-control.md)을 따른다.

## 작업 시작점

| 작업 | 먼저 읽을 지침 |
| --- | --- |
| 진행 중인 작업 재개·인계 | [인계 현황](docs/handoff.md)에서 현재 단계와 다음 행동을 확인한다. 단계나 결정이 바뀌면 [개발과 인계](docs/workflow.md)에 따라 해당 작업 문서와 현황을 갱신한다. |
| 프로젝트 구조 설명·팀 공유용 도식 갱신 | [구조도 스킬](.agents/skills/link-architecture/SKILL.md)에서 배포 기록과 작업본을 대조하는 방법과 [구조도](docs/architecture.html)의 편집 기준을 확인한다. |
| Rust·TypeScript 구현, 리팩터링, 코드 리뷰 | [Link 개발 규약](.agents/skills/link-conventions/SKILL.md)에서 변경할 모듈과 함께 점검할 계약을 찾는다. |
| 테스트 선택, 버그 재현, 변경 검증 | [검증 가이드](.agents/skills/link-conventions/references/testing.md)에서 변경 범위에 맞는 명령과 확인 항목을 고른다. |
| 커밋 메시지 작성, 커밋 요청 처리 | [커밋 스킬](.agents/skills/commit-message/SKILL.md)에 따라 변경 범위와 영어 제목을 확인한다. |

## 공통 작성 기준

- 서버와 실행기가 주고받는 메시지·상수는 `link-protocol`에 둔다. 여러 crate가 공유하는 의존성은 루트 [Cargo.toml](Cargo.toml)의 `[workspace.dependencies]`를 사용한다. Windows 전용 의존성은 실행기 crate의 Windows 대상 설정에 둔다.
- Rust 함수·모듈은 `snake_case`, 타입은 `UpperCamelCase`로 쓴다. TypeScript 메서드·인자는 `camelCase`로 쓰고 JSON 필드는 Rust 직렬화 이름을 유지한다. 예를 들어 `openLauncher(deviceId, requestKey)`는 `device_id`와 `request_key`를 전송한다.
- 주석에는 시작 허가를 전송하기 전에 저장하는 이유처럼, 코드만 읽어서는 놓치기 쉬운 제약을 적는다.
- 실행 방법이나 앱 사용 계약이 바뀌면 README의 해당 부분을 고친다. 제품의 성공 조건이나 실기 통과 기준이 바뀌면 원격 제어 기획에 반영한다.

## 작업 공유

진행 단계가 바뀌거나 작업이 길어지거나 사용자 판단이 필요할 때, 분석·수정·검증 중인 파일이나 기능을 자연스러운 한국어로 짧게 알린다. 관련된 확인 작업은 묶어서 결과 중심으로 전달한다. 최종 보고에는 달라진 동작, 실제 검증 결과, 남은 제한을 적는다.
