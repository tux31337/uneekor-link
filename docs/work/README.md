# 작업 기록

[인계 현황과 다음 단계](../handoff.md#다음-단계) · [실행 방법](../../README.md) · [제품 검수 순서](../remote-control.md#019-이후-개발-순서) · [기록 기준](../workflow.md)

## 변경 범위별 검토

[공용 스모크 진입점](../../scripts/smoke-account.mjs)은 아래 옵션별로 인자 처리, 서버 설정, 실행 분기를 함께 확인한다. 같은 파일의 다른 시험 설정을 배포 범위에 포함하지 않는다.

| 범위 | 확인할 문서 | 로컬 검증 경로 |
| --- | --- | --- |
| ② Power-U 리포트 중계 | [서버·SDK·RN 모의 검증](report-relay.md) · [필드 대조](report-mapping.md) | [모의 계정과 리포트 API](../../scripts/smoke-report.mjs)로 데이터 전송을 확인한다. 실측·외부 계약 확인 전이다. |
| ⑦ 선택 PC | [계정별 선택 저장·복원과 모바일 연동](selected-device.md) | `--selection`으로 두 단말의 동기화와 권한 상실 시 초기화를 확인한다. |
| ⑥ 내 명령 이력 | [계정별 이력 조회](command-history.md) · [⑥·⑦ 서울 DEV 배포와 복구](command-history.md#서울-dev-배포와-복구) | [모의 실행기 시험](../../scripts/smoke.mjs)으로 페이지 이동과 재시작 후 커서 복원을 확인한다. |
| 023 관리자 웹 | [서울 로그인·허용망](023-admin-web.md) · [진단과 R5](023-seoul-admin.md) · [개발자 등록 관리](023-developer-reset.md) | `--seoul-admin`은 서울 웹 모의 검사다. `--virtual-pc`와 `--allow-…`는 [격리 DB 시험](023-link-admin.md#로컬-시험-실행)이다. |
| 023 Agent 배포·복구 | [서울 DEV 설치와 복구](023-agent-release.md#재개-순서) · [교체와 롤백](023-auto-update.md) | `--deployments`와 `--shared-agent --update`로 [교체 예약, 단절과 결과 확인](023-agent-deployments.md#격리-시험)을 검증한다. |
| 025 다운로드·설치 | [다음 작업](025-game-download.md#다음-작업) · [Refine 통합판 적용](025-game-download.md#refine-통합판-신규-설치) · [계정 전환 후 파일 재사용](025-game-download.md#계정-전환-후-파일-재사용) · [제품별 모바일 제어](025-game-download.md#제품별-모바일-제어) · [제품별 배포와 실기 요건](025-game-download.md#제품별-배포와-실기-요건) · [재접속·양방향 제어 모의 검증](025-game-download.md#재접속과-양방향-제어-모의-검증) · [서울 DEV와 런처 재실행](025-game-download.md#서울-dev와-런처-재실행) · [수동·원격 설치 검수](025-game-download.md#런처-수동-설치와-link-원격-설치-분리) · [서비스 빌드](025-game-download.md#서비스-빌드와-검사) · [모바일 API](../api/game-download.md) | `--shared-wpf --game-…`는 [격리 WPF와 모바일 시험](025-wpf-game-update.md#격리-wpf와-모바일-시험)에서 사용한다. [이전 GameDay 서비스 시험](025-game-install-service.md)은 별도다. |

## 제품 검수와 기획

| 범위 | 요구사항과 근거 |
| --- | --- |
| 019 런처·장비 | [실기 검수본과 체크리스트](019-qa-prep.md) · [런처 종료와 제품별 실행](019-launcher-software.md) · [WPF 연동 분리](019-launcher-refactor.md) |
| 020~021 복구·전환 | [PC 준비 상태와 명령 복구](020-pc-readiness.md) · [게임 정상 종료와 전환](021-game-switching.md) |
| 022~023 등록·운영 | [휴대폰 관리와 이메일 OTP](018-unlink.md#022-휴대폰-관리와-이메일-otp) · [사내 시범 운영안](022-023-pilot.md) |
| 024 개인화 | [연습 리포트 작업 순서](024-assistant.md#다음-작업) · [구어체와 취소 판정](024-assistant.md#구어체와-취소-판정-계획) · [400문장 검증안](024-assistant.md#400문장-검증안) · [샷 시각 검증](024-assistant.md#자정을-넘긴-연습-기록) · [기본 PC·즐겨찾기·알림](024-assistant.md#개인화와-자동화) |

## 이전 배포와 연동 이력

당시 환경을 재현하거나 복구할 때만 사용한다. 현재 검수본은 [인계 현황](../handoff.md)을 기준으로 구분한다.

- **016~018** · [개발자 배포](017-developer-tools.md#016-개발자-배포와-문서) · [설치와 관리 도구](017-developer-tools.md) · [연결 해제와 재등록](018-unlink.md)
- **012~015** · [공유 PC와 Windows Agent](012-shared-pc.md) · [AWS 문서](013-aws-docs.md) · [서울 외부망 시험](012-shared-pc.md#014-서울-외부망-pc-공유-시험) · [실계정 연동](015-real-launcher.md)
- **008~011** · [기기 등록](008-device-registration.md) · [사내 파일럿](009-team-pilot.md) · [창과 장비 상태](010-launcher-controls.md) · [서울 v4 인계](011-internal-handoff.md)
- **001~007** · [AWS 접근과 비용](001-aws-guardrails.md) · [v1 연결·전달·콘솔](004-launcher-direct.md) · [WPF 연동](006-wpf-integration.md) · [LTE 시험](007-lte-direct.md)
