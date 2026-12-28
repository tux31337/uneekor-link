# Uneekor Link 작업 규약

휴대폰에서 등록된 Windows PC의 런처를 제어하고 장비·제품 상태와 명령 결과를 확인한다. 서울 개발 서버는 Rust `shared-pc`의 [앱·Agent v4~v8](docs/integration/README.md)과 [관리자 웹](docs/work/023-admin-web.md)을 제공한다. 실제 앱의 [Agent 탭 PC 화면](docs/work/README.md#모바일-소스-위치)은 자체 클라이언트를 사용하고 TypeScript SDK는 별도다. Windows용 C# Agent가 사용자별 Named Pipe로 WPF와 통신한다. 런처 웹은 WebView2를 통해 WPF와 연결된다.

지역·서비스·빌드별로 [배포 이력과 검수 대기](docs/handoff.md)를 구분한다. Rust 모의 실행기, 관리자 초기화·가상 PC, Agent 업데이트 시험과 게임 설치 시험은 각각 적용 범위가 다르다. [개발 안내](README.md)에서 실행 방법을, [제품 기획](docs/remote-control.md)에서 통과 기준을 확인한다.

[서울 통합 DEV](docs/work/028-unified-dev.md)는 `link-shared` 하나와 `/shared` 한 주소, `Link DEV` 앱을 사용한다. 기능 번호는 작업 이력으로만 쓴다. 서버·앱을 번호별로 복제하지 않는다. 지정 계정의 동기화와 본인 결과 조회만 허용하고 DB 초기화로도 Power-U 외부 생성이 켜지지 않게 한다. 실장비 검수는 별도로 진행하며 장비 조건을 건너뛰는 코드는 배포하지 않는다.

## 작업 시작점

| 작업 | 먼저 읽을 지침 |
| --- | --- |
| “계속 다음 작업 이어가”, “다음 단계 진행해” 등 작업명을 생략한 진행 요청 | 새 대화에서도 [인계 현황의 다음 단계](docs/handoff.md#다음-단계)를 먼저 읽고 연결된 작업 문서와 현재 작업본을 대조한다. 작업명을 다시 묻지 말고 지금 진행 가능한 첫 미완료 항목을 구현·검증한다. 사용자가 작업을 지정하면 해당 요청을 우선한다. |
| “다운로드쪽 작업 이어서 해” 등 게임 다운로드·무인 업데이트 재개 | 띄어쓰기와 관계없이 [025 게임 다운로드 인계](docs/handoff.md#025-게임-다운로드)와 [다음 작업](docs/work/025-game-download.md#다음-작업)을 읽고 해당 단계부터 이어간다. 019~024의 진행 순서는 유지한다. Link Agent 자체 다운로드·교체를 지정한 경우에는 [023](docs/work/023-auto-update.md)을 따른다. |
| 진행 중인 작업 재개·인계 | [인계 현황](docs/handoff.md)에서 현재 단계와 다음 행동을 확인한다. 단계나 결정이 바뀌면 [개발과 인계](docs/workflow.md)에 따라 해당 작업 문서와 현황을 갱신한다. |
| 프로젝트 구조 설명·팀 공유용 도식 갱신 | [구조도 스킬](.agents/skills/link-architecture/SKILL.md)에서 배포 기록과 작업본을 대조하는 방법과 [구조도](docs/architecture.html)의 편집 기준을 확인한다. |
| 관리자 웹·배포·실기 검수 | [공통 빌드·검수·복구](docs/work/028-unified-dev.md), [서울 개발 서버 설정](docs/work/023-admin-web.md#현재-설정과-진단-경로), [격리 시험 범위](docs/work/023-link-admin.md#다음-작업-시작점), [Agent 배포 시험](docs/work/023-agent-deployments.md), [현장 검수본](docs/work/019-qa-prep.md#검수본과-확인-결과)을 구분한다. |
| Rust·C#·TypeScript 구현, 리팩터링, 코드 리뷰 | [Link 개발 규약](.agents/skills/link-conventions/SKILL.md)에서 변경할 모듈과 함께 점검할 계약을 찾는다. |
| 테스트 선택, 버그 재현, 변경 검증 | [검증 가이드](.agents/skills/link-conventions/references/testing.md)에서 변경 범위에 맞는 명령과 확인 항목을 고른다. |
| 커밋 메시지 작성, 커밋 요청 처리 | [커밋 스킬](.agents/skills/commit-message/SKILL.md)에 따라 변경 범위를 확인하고 Link 커밋의 제목과 본문을 한국어로 작성한다. |

실기나 승인을 기다리는 항목은 대기 사유와 재개 조건을 남기고, 독립적으로 진행 가능한 작업을 이어간다. 작업을 마칠 때 해당 작업 문서에 결과를 기록하고 [다음 단계](docs/handoff.md#다음-단계) 맨 위에 다음 대화에서 바로 실행할 첫 작업과 검증 기준 링크를 남긴다. 진행 요청만으로 배포나 실사용 환경 변경을 승인한 것으로 간주하지 않는다.

## 공통 작성 기준

- 공유 메시지·상수는 `link-protocol`에서 정의하고 C# Agent·업데이트 도구와 앱·SDK의 직렬화 및 버전 협상을 함께 대조한다. PC 내부 파이프는 `windows/Shared`와 인접 WPF의 호환성을 확인한다. 여러 crate가 공유하는 의존성은 루트 [Cargo.toml](Cargo.toml)의 `[workspace.dependencies]`를 사용한다. Rust 실행기의 Windows 전용 의존성은 해당 crate의 Windows 대상 설정에 둔다.
- Rust 함수·모듈은 `snake_case`, 타입은 `UpperCamelCase`로 쓴다. TypeScript 메서드·인자는 `camelCase`로 쓰고 JSON 필드는 Rust 직렬화 이름을 유지한다. 예를 들어 `openLauncher(deviceId, requestKey)`는 `device_id`와 `request_key`를 전송한다.
- 주석에는 시작 허가를 전송하기 전에 저장하는 이유처럼, 코드만 읽어서는 놓치기 쉬운 제약을 적는다.
- 최신 커밋과 수정·미추적 파일을 함께 확인한다. 검수본은 경로·해시로 구분하고 이전 검증·배포 기록은 당시 환경과 함께 보존한다. 인접 저장소 파일은 해당 작업본에서 확인한다.
- 실계정 검수가 요청되면 루트의 Git 제외 파일 `accounts.txt`에서 해당 역할의 검수 계정을 사용한다. [복사용 예시](accounts.example.txt)에는 실제 값을 적지 않는다. 자격은 화면 기록·명령 인자·로그·배포 파일에 남기지 않고 격리 시험에는 임시 계정만 쓴다.
- 실행 방법이나 앱 사용 계약이 바뀌면 README의 해당 부분을 고친다. 제품의 성공 조건이나 실기 통과 기준이 바뀌면 원격 제어 기획에 반영한다.

## 작업 공유

진행 단계가 바뀌거나 작업이 길어지거나 사용자 판단이 필요할 때, 분석·수정·검증 중인 파일이나 기능을 자연스러운 한국어로 짧게 알린다. 관련된 확인 작업은 묶어서 결과 중심으로 전달한다. 최종 보고에는 달라진 동작, 실제 검증 결과, 남은 제한을 적는다.
