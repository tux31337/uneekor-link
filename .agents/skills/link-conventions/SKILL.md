---
name: link-conventions
description: Uneekor Link의 공유 프로토콜, Rust 서버·Windows 실행기, RN용 TypeScript 클라이언트를 구현하거나 리뷰할 때 변경 위치와 명령의 재시도·복구 계약을 확인한다.
---

# Uneekor Link 개발 규약

## 변경할 위치

| 변경 대상 | 코드와 책임 |
| --- | --- |
| 메시지, 상태, 결과, 기한 | [공유 프로토콜](../../../crates/protocol/src/lib.rs)에서 양쪽 Rust 프로세스가 사용하는 타입과 상수를 정의한다. |
| HTTP 접수, 기기 접속 판정, SQLite | [서버 진입점](../../../crates/server/src/main.rs)의 `Hub`가 접속 확인과 접수를 조율한다. 요청 키·명령 상태 저장과 복구는 [store.rs](../../../crates/server/src/store.rs)가 맡는다. |
| WebSocket | [sockets.rs](../../../crates/server/src/sockets.rs)가 세션, 프레임 송수신, 앱 스냅샷 구독을 맡는다. 세션과 DB를 함께 다룰 때는 `App::with_hub`를 사용하고 소켓 송수신은 잠금 밖에서 처리한다. |
| Windows 실행기 | [main.rs](../../../crates/windows-agent/src/main.rs)는 허가·기한을 확인한다. 실행 기록은 [journal.rs](../../../crates/windows-agent/src/journal.rs), 창 동작과 관찰은 [launcher.rs](../../../crates/windows-agent/src/launcher.rs)의 `Launcher`, 설치 경로 진단은 [installation.rs](../../../crates/windows-agent/src/installation.rs)에 둔다. |
| 모바일 API와 구독 | [클라이언트 진입점](../../../packages/mobile-client/src/index.ts)의 `createLinkClient`를 사용한다. HTTP·WebSocket과 연결 수명은 이 패키지가 맡고, 화면은 반환된 메서드와 구독 해제 함수를 사용한다. |

## 통신 계약을 변경할 때

- 현재 `launcher.open`은 빈 `args`를 받는다. 허용할 동작·인자·결과는 공유 프로토콜에서 타입으로 정의한다. 설치 경로와 런처 진단 원문은 PC 안에서 다룬다.
- 앱에 전달하는 필드, 상태 또는 결과를 바꾸면 Rust 직렬화와 TypeScript 공개 타입의 이름·값·`null` 처리를 함께 확인한다. 실행기 프레임을 바꾸면 `Hello`의 `VERSION` 검사와 양쪽 송수신부를 확인한다. `Command`와 `AgentResult`는 SQLite에도 JSON으로 남으므로 기존 기록을 다시 읽을 수 있어야 한다.
- 앱은 요청·재연결 시점에 토큰 공급자를 호출한다. 앱 HTTP는 Bearer 헤더, 앱 소켓은 첫 `subscribe` 프레임, 실행기 소켓은 업그레이드 요청의 Bearer 헤더로 인증한다. 개발 서버는 루프백에서 서로 다른 `LINK_APP_TOKEN`과 `LINK_AGENT_TOKEN`을 사용한다.
- 앱 소켓은 변경 구독을 등록한 뒤 최신 스냅샷을 보낸다. 재연결해도 같은 순서를 유지한다. 화면에서는 마지막 명령 결과와 현재 연결 상태를 각각 표시하고, 화면 이탈·백그라운드 전환·로그아웃 때 구독을 해제한다.

## 명령을 재시도하거나 복구할 때

1. 앱은 한 사용자 의도의 HTTP 재전송에 같은 `request_key`를 쓴다. 서버는 오프라인 판정보다 먼저 기존 키를 조회한다. 새 키라도 같은 PC에서 같은 동작이 진행 중이면 기존 명령에 연결하고, 오프라인 PC에 대한 새 요청은 거절한다.
2. 서버는 시작 허가를 SQLite에 기록한 뒤 `Start`를 보낸다. 실행기는 현재 세션에서 제안받은 명령인지 확인하고 `Journal::begin`으로 ID를 남긴다. 실제 동작 직전에 `start_by_ms`와 `remaining_ms`를 모두 확인한다.
3. 실행기는 결과를 저널에 저장한 뒤 `Finished`를 보내고, 서버가 저장한 뒤 보낸 `ResultAck`를 받으면 확인 처리한다. 재연결 시 미확인 결과를 재전송한다. 이미 기록한 ID는 다시 실행하지 않는다.
4. 허가 전 단절은 실패 또는 기한 만료다. 허가 후 결과가 불명확하면 `unknown`으로 복구하고, 같은 명령 ID에 저장된 관찰 결과가 도착하면 반영한다. `observed_at_ms`는 실행기의 관찰 시각이고 `updated_at_ms`는 서버의 기록 시각이다.

변경한 경계에 맞는 단위 테스트, 모의 통합 검증, Windows 실기 기준은 [검증 가이드](references/testing.md)에서 고른다.
