---
name: link-architecture
description: Uneekor Link의 구조·기술 선택을 설명하거나 팀 공유용 구조도, 명령 시퀀스, QR 권한 및 장애 복구 흐름을 만들고 최신화할 때 사용한다. 배포된 동작과 로컬 개발 중인 기능을 구분한다.
---

# Uneekor Link 구조 설명과 도식화

## 먼저 설명할 기준을 정한다

- [인계 현황](../../../docs/handoff.md)과 거기서 가리키는 배포 기록, [연동 안내](../../../docs/integration/README.md)를 읽는다. 일반적인 “현재 구조”는 마지막으로 확인된 배포를 기준으로 잡고, 작업본과의 차이는 따로 표시한다. 질문이 개발 중인 구현에 관한 것이면 작업본을 기준으로 삼는다.
- 저장소 루트에서 `node .agents/skills/link-architecture/scripts/inspect.mjs`를 실행하면 소스의 버전·기한과 명세의 동작·상태를 따로 읽을 수 있다. 누락된 항목은 아래 원본에서 직접 확인한다. 로컬 패키지 버전, 전체 열거형, 계획된 API만으로 배포 여부를 판단하지 않는다.
- 제어 가능 여부는 협상한 버전, 해당 PC의 `supported_actions`, 실제 런처 지원, 로그인·단말과 역할을 함께 본다. 현재 상태, 마지막 명령의 결과, 검증을 마친 범위를 구분한다.

## 배포 경계를 나눈다

- 서울 개발 서버의 앱·Agent `/shared`와 허용망의 [관리자 웹](../../../docs/work/023-admin-web.md#서울-개발용-로그인-정책-배포) `/admin/`을 별도 화살표로 표시한다. 진단 조회, 관리자 계정 관리와 PC 제어 권한을 구분한다. 이전 SSH 전용 조회자 절차와 [격리 초기화·가상 PC](../../../docs/work/023-link-admin.md#다음-작업-시작점)를 실제 관리 메뉴로 그리지 않는다.
- 실제 앱의 [Agent 탭 PC 화면](../../../docs/work/README.md#모바일-소스-위치)은 자체 HTTP·WSS 클라이언트다. SDK는 별도로 표시한다. 사용자별 Agent ↔ WPF는 [Named Pipe](../../../windows/Shared/AgentPipe.cs), WPF ↔ 런처 웹은 [WebView2 브리지](../../../docs/integration/launcher.md#설정-화면과-네이티브-연동)를 사용한다. [현장 검수본](../../../docs/work/019-qa-prep.md)과 작업본의 차이를 확인한다.
- [Agent 배포·복구](../../../docs/work/023-agent-deployments.md#격리-배포-api)는 Windows 업데이트 도구와 서버 정책을 연결한다. [게임 업데이트](../../../docs/work/025-game-download.md#다음-작업)는 모바일·런처 모의 화면과 시험 서비스, [WPF 설계](../../../docs/work/025-wpf-game-update.md)를 나눈다. [설치 서비스](../../../windows/InstallTrial/Guest.cs)는 별도의 격리 VM 검수가 필요하다. 두 기능은 v4~v8 명령과 별도다. [제품별 설치 실기](../../../docs/remote-control.md#게임-완전-자동-설치)와 [공유 게임 제어의 검증 범위](../../../docs/work/026-permissions.md#서울-dev-배포와-복구)를 구분한다.
- 배포, 로컬·격리 검증, 기획 상태를 색과 글자로 함께 표시한다. 실험용 API는 [내부 계약](../../../docs/api/README.md#공개-명세와-내부-경로)을 확인하고, 서울 적용 여부는 배포 기록으로 확인한다.

## 필요한 그림의 근거를 추적한다

| 설명할 내용 | 대조할 원본과 놓치기 쉬운 구분 |
| --- | --- |
| 서비스 개요 | [시작하기](../../../README.md)와 [원격 제어 기획](../../../docs/remote-control.md). 휴대폰에서 누른 동작 하나를 골라 요청부터 실제 관찰까지 설명한다. |
| 시스템 구성 | [PC 화면 연동](../../../docs/integration/mobile.md), [모바일 SDK](../../../packages/mobile-client/src/index.ts), [공개 경로](../../../deploy/shared/routes.caddy), [서버](../../../crates/server/src/main.rs), [Agent 빌드](../../../windows/Agent/UneekorLinkAgent.csproj), [런처 연결](../../../windows/Agent/LauncherTarget.cs). 앱·Agent의 서버 연결과 PC 내부 통신을 나눈다. [Rust 모의 실행기](../../../crates/windows-agent/src/main.rs)와 배포되는 Agent를 구별한다. |
| 명령 시퀀스 | [HTTP](../../../docs/api/openapi.yaml), [WebSocket](../../../docs/api/websocket.md), [실제 메시지 처리](../../../crates/server/src/sockets.rs). 접수와 성공을 구분하고 시작 허가 저장, PC 기록, 관찰, 결과 확인 응답의 순서를 대조한다. HTTP 응답과 앱 구독 도착 순서는 고정되지 않는다. |
| 등록·권한 | [모바일](../../../docs/integration/mobile.md), [런처](../../../docs/integration/launcher.md), [PC 공유](../../../crates/server/src/shared_pc.rs), [단말 검증](../../../crates/server/src/first_pc.rs). 첫 소유자와 추가 사용자의 승인 주체, 신청 중과 승인 후의 차이를 그린다. |
| 연결 복구 | [저장·복구](../../../crates/server/src/store.rs)와 [Agent 저널](../../../windows/Agent/Journal.cs), [앱 복구 검증](../../../docs/work/020-pc-readiness.md), [공유 프로토콜](../../../crates/protocol/src/lib.rs). HTTP 재전송의 요청 키와 접수 후 명령 ID를 구분한다. 허가 기록 전후의 단절, 늦게 온 결과, 같은 등록에서의 재접속을 나눈다. |
| 기술 선택 | [워크스페이스](../../../Cargo.toml), [서버 의존성](../../../crates/server/Cargo.toml), [배포 서비스](../../../deploy/shared/link-shared.service). 기술마다 실제 사용 위치와 이점, 비용을 연결한다. 설계상의 이점과 측정된 성능을 구분한다. |

## 결과물 작성과 확인

- 비개발자에게는 역할을 일상어로 먼저 쓰고, 개발자에게는 같은 그림에 통신 방향과 메시지 이름을 더한다. 특정 주제만 요청받으면 그 부분에 집중한다.
- 팀 자료를 최신화할 때는 [한 파일로 여는 구조도](../../../docs/architecture.html)의 해당 절과 기준일을 갱신한다. 이 파일이 편집 원본이다. 다른 형식을 요청받으면 그 형식을 우선한다. 설명만 요청받은 경우에는 대화에서 답한다.
- 공유본에 실제 QR·토큰·개인 식별자·관리 주소를 넣지 않는다. 확인한 코드와 배포 문서가 다르면 두 기준을 명시하고 검증하지 않은 동작은 남겨 둔다.
- 변경한 사실을 원본과 대조하고 문서 내부 이동, 좁은 화면과 데스크톱에서 화살표·한글 줄바꿈을 확인한다. PDF는 같은 HTML의 인쇄 스타일로 내보낸 뒤 도식이 페이지 경계에서 잘리지 않는지 확인한다. 별도 배포나 실기 제어 없이 문서 기준과 확인 결과를 알린다.
