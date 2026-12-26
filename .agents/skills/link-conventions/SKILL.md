---
name: link-conventions
description: Uneekor Link의 공유 프로토콜, Rust 서버·관리자 웹, C# Agent와 업데이트 도구, WPF 연동, 모바일 API와 TypeScript SDK를 구현하거나 리뷰할 때 변경 위치와 명령의 재시도·복구 계약을 확인한다.
---

# Uneekor Link 개발 규약

[인계 현황](../../../docs/handoff.md)과 [제품 기준](../../../docs/remote-control.md)에서 배포 대상과 실기 상태를 먼저 확인한다. `shared-pc`가 서울 개발 서버의 앱·Agent 모드다. 루프백 시험과 배포 대상으로 나가는 경로를 구분한다.

## 변경할 위치

| 변경 대상 | 코드와 책임 |
| --- | --- |
| 메시지, 상태, 결과, 기한 | [공유 프로토콜](../../../crates/protocol/src/lib.rs)에서 타입과 상수를 정의한다. [C# 메시지 처리](../../../windows/Agent/LinkClient.cs)와 [SDK](../../../packages/mobile-client/src/index.ts)의 필드·열거형·기한을 맞춘다. |
| HTTP 접수, 기기 접속 판정, SQLite | [서버 진입점](../../../crates/server/src/main.rs)의 `Hub`가 접속 확인과 접수를 조율한다. 요청 키·명령 상태 저장과 복구는 [store.rs](../../../crates/server/src/store.rs)가 맡는다. |
| WebSocket | [sockets.rs](../../../crates/server/src/sockets.rs)가 세션, 프레임 송수신, 앱 스냅샷 구독을 맡는다. 세션과 DB를 함께 다룰 때는 `App::with_hub`를 사용하고 소켓 송수신은 잠금 밖에서 처리한다. |
| 등록·공유와 휴대폰 | [shared_pc.rs](../../../crates/server/src/shared_pc.rs), [store/shared.rs](../../../crates/server/src/store/shared.rs)에서 설치와 Owner·Member 관계를 관리한다. [controllers.rs](../../../crates/server/src/controllers.rs)의 단말 이메일 OTP는 모의 발송만 검증했다. |
| 배포용 Windows Agent | [설치](../../../windows/Agent/AgentInstall.cs), [PC 자격](../../../windows/Agent/PcCredential.cs), [연결과 명령](../../../windows/Agent/LinkClient.cs), [저널](../../../windows/Agent/Journal.cs), [런처 연동](../../../windows/Agent/LauncherTarget.cs)을 대조한다. [독립 빌드](../../../windows/Agent/UneekorLinkAgent.csproj)는 [공통 파이프](../../../windows/Shared/AgentPipe.cs)를 포함한다. |
| WPF와 런처 웹 | 인접 런처의 Link 코드와 [설정 브리지](../../../docs/integration/launcher.md#설정-화면과-네이티브-연동), [실행 결과와 화면 전환](../../../docs/work/019-launcher-software.md#link-실행-후-런처-화면-전환)을 함께 점검한다. 기존 Agent와 새 WPF, 새 Agent와 기존 WPF의 양방향 호환을 확인한다. |
| 모바일과 SDK | 실제 앱의 [Agent 탭 PC 화면](../../../docs/work/README.md#모바일-소스-위치)은 [자체 클라이언트와 명령 이력](../../../docs/work/020-pc-readiness.md#앱-재시작-후-명령-복구)을 쓴다. SDK의 회사 계정 연결은 `createSharedAccountClient`가 HTTPS 원점에 `/shared`를 붙인다. `createLinkClient`는 초기 개발 경로다. |
| 관리자 웹 | [기동과 기록](../../../crates/server/src/admin.rs), [조회](../../../crates/server/src/admin/read.rs), [서울 웹](../../../crates/server/src/admin/seoul/web.rs), [프록시](../../../deploy/shared/admin-web.caddy)를 대조한다. 서울 진단·관리자 권한과 시험 초기화·가상 PC를 분리한다. |
| Agent 업데이트 | [HTTP 타입](../../../crates/protocol/src/updates.rs), [배포 정책](../../../crates/server/src/deployments.rs), [교체 예약](../../../crates/server/src/shared_pc/update_trial.rs), [Windows 도구](../../../windows/Updater/Program.cs)를 함께 본다. [격리 배포](../../../docs/work/023-agent-deployments.md)는 서울 웹과 별도다. |
| 게임 업데이트 | [브라우저 모의 상태](../../../scripts/game-install/simulation.mjs), [C# 모의 작업](../../../windows/GameUpdateTrial/GameUpdateCoordinator.cs), [시험 서비스](../../../windows/InstallTrial/Engine.cs), [WPF 이관 설계](../../../docs/work/025-wpf-game-update.md)를 구분한다. 025는 019~024 순서와 독립이다. |
| 초기 Rust 실행기 | [main.rs](../../../crates/windows-agent/src/main.rs), [journal.rs](../../../crates/windows-agent/src/journal.rs), [launcher.rs](../../../crates/windows-agent/src/launcher.rs)와 [installation.rs](../../../crates/windows-agent/src/installation.rs)는 로컬 모의·이전 실행 경로다. |

## 통신 계약을 변경할 때

- [첫 목록](../../../docs/integration/mobile.md#로그인과-첫-요청)은 `Link-Protocol: 6`으로 요청한다. v8을 지원하면 `Link-Game-Stop: 8`을 추가하고 응답이 7 또는 8이면 해당 버전으로 다시 조회·구독한다. 버전 생략·v4부터 v8까지 명령은 최대 5·6·7·11·15종이다. [v8 공유 실행과 게임 종료](../../../docs/integration/mobile.md#사용-상태와-게임-종료-v8)에 `args.revision`을 넣는다. 그 밖의 명령은 빈 객체를 사용한다.
- v5~v7은 런처 종료와 v7 게임 시작이 등록 Owner 전용이다. v8은 [회사 정책·역할·PC 동의](../../../docs/remote-control.md#기기-등록과-제어-권한)를 확인한다. [권한 이관](../../../docs/work/026-permissions.md#판정과-이관) 이후 정책은 SQLite에 저장된다. 역할·단말·`supported_actions`·런처 지원, 같은 단말의 유효한 제품 조회(최대 30초), 장비와 점유를 대조한다.
- [HTTP](../../../docs/api/openapi.yaml)·[소켓](../../../docs/api/websocket.md) 변경 시 Bearer, `Client-Id`와 단말 자격, 첫 `subscribe`와 Agent의 `hello` 협상, 필드·`null` 처리와 이전 SQLite·저널 기록 호환을 확인한다. 최초 등록 대기용 `LinkSetup`과 등록된 PC의 Bearer를 구분한다. `LINK_APP_TOKEN`·`LINK_AGENT_TOKEN`은 초기 루프백 시험용이다.
- 앱 소켓은 변경 구독을 등록한 뒤 최신 스냅샷을 보낸다. 재연결해도 같은 순서를 유지한다. 화면에서는 마지막 명령 결과와 현재 연결 상태를 각각 표시하고, 화면 이탈·백그라운드 전환·로그아웃 때 구독을 해제한다.

## 명령을 재시도하거나 복구할 때

1. 앱은 한 사용자 의도의 HTTP 재전송에 같은 `request_key`를 쓴다. 서버는 오프라인 판정보다 먼저 기존 키를 조회한다. 새 키라도 같은 사용자가 같은 PC에서 같은 동작을 진행 중이면 기존 명령에 연결하고, 오프라인 PC에 대한 새 요청은 거절한다.
2. 서버는 시작 허가를 SQLite에 기록한 뒤 `start`를 보낸다. 실행기는 현재 세션에서 제안받은 명령인지 확인하고 C# `Journal.Begin`으로 ID를 남긴다. 실제 동작 직전에 `start_by_ms`와 `remaining_ms`를 모두 확인한다.
3. 실행기는 결과를 저널에 저장한 뒤 `finished`를 보내고, 서버가 저장한 뒤 보낸 `result_ack`를 받으면 확인 처리한다. 재연결 시 미확인 결과를 재전송한다. 이미 기록한 ID는 다시 실행하지 않는다.
4. 격리 업데이트에서는 기존 키 조회를 먼저 처리하고 교체 예약 중 새 명령을 차단한다. [종료 확인 후 차단](../../../docs/work/023-auto-update.md#서버-재시작-후-b-확정-전-명령-접수)은 서버 재시작 뒤에도 원래 기한을 유지한다.
5. 허가 전 단절은 실패 또는 기한 만료다. 허가 후 결과가 불명확하면 `unknown`으로 복구하고, 같은 명령 ID에 저장된 관찰 결과가 도착하면 반영한다. `observed_at_ms`는 실행기의 관찰 시각이고 `updated_at_ms`는 서버의 기록 시각이다.

변경한 경계에 맞는 단위 테스트, 모의 통합 검증, Windows 실기 기준은 [검증 가이드](references/testing.md)에서 고른다.
