# 020 PC 준비 상태와 실행 진단

**2026-12-18 · 모바일 1차 구현과 모의 검증 완료 · [Pixel에서 런처 열기 결과 복구 확인](#pixel-결과-복구)** · [인계 현황](../handoff.md) · [019~024 개발 순서](../remote-control.md#019-이후-개발-순서) · [019 실기 검수](019-launcher-software.md#검수와-배포)

휴대폰의 **PC 탭**에서 선택한 타석으로 지금 연습을 시작할 수 있는지 확인한다. 시작할 수 없으면 이유와 해결 방법을 보고, 앱을 다시 열어도 마지막 조작의 결과를 확인할 수 있어야 한다. 모바일 담당자는 화면과 명령 복구를, Link 담당자는 서버·Agent·WPF의 판정 근거와 호환성을 확인한다.

**다음 검수** · [12월 21일 검수표](019-qa-prep.md#12월-21일-현장-기록)에서 [장비 판정 수정](019-launcher-software.md#장비-상태-판정-수정)을 PC 새로고침 전후로 대조한다. Pixel의 앱 재시작·Wi-Fi 재연결로 확인한 범위는 **Show** 결과 복구다. 게임 진행 중 복귀와 모바일망 전환은 미검증이다.

## 앱 재시작 후 명령 복구

**모바일 작업본** · `uneekor-mobileapp`의 `jongmin/new-app-test`에서 게임 실행 변경 `7d993b76`을 기준으로 구현했다. 019 배포 검증에 사용한 `hj/new-app-test`와 구분한다. PC 탭은 [앱 자체 HTTP 클라이언트](../../../uneekor-mobileapp/src/data/client/link.ts)를 사용한다.

[회귀 테스트](../../../uneekor-mobileapp/tests/link-recovery.cjs)는 선택한 PC의 `gameday.start` 한 건을 `recent_commands`에 넣고 네 상태마다 [명령 처리 훅](../../../uneekor-mobileapp/src/features/agent/use-link-command.ts)을 새로 마운트한다. 수정 전에는 네 경우 모두 명령 ID를 복원하지 못했다.

| 서버에서 받은 상태 | 수정 전 | 수정 후 모의 검증 결과 |
| --- | --- | --- |
| `running` | 진행 문구만 표시, 명령 ID 미복원 | 해당 ID를 따라가서 완료 결과까지 표시 |
| `unknown` | 결과 문구와 명령 ID 미복원 | 결과 미확인을 표시하고 같은 ID의 늦은 관찰 결과를 반영 |
| `succeeded` | 결과 문구와 명령 ID 미복원 | 마지막 조작의 성공과 관찰 시각을 표시 |
| `failed` | 결과 문구와 명령 ID 미복원 | 실패 사유와 가능한 조치를 표시 |

### 저장과 조회

- [명령 전송](../../../uneekor-mobileapp/src/data/link/link-command-sender.ts) 전에 요청 키가 저장됐는지 확인한다. 접수 응답이 없고 첫 요청 후 120초가 지나기 전에 사용자가 같은 단말에서 같은 PC의 같은 동작을 다시 요청하면 원래 키를 쓴다. 앱 복귀만으로 실행하지 않는다.
- [명령 이력](../../../uneekor-mobileapp/src/data/link/link-command-history.ts)은 서버·계정·등록 단말·PC별로 분리한다. 접수되면 마지막 조작의 ID와 동작을 남긴다. 상태 조회는 이 ID를 변경하지 않는다. [자동 제품 조회](../../../uneekor-mobileapp/src/data/link/link-actions.ts)는 실행 요청 키도 건드리지 않는다. 제어 자격과 제품별 판정은 이력에 저장하지 않는다.
- [결과 복구 계약](../integration/mobile.md#진행-상태와-결과-복구)에 따라 최근 20건에 없는 조작은 저장한 ID로 조회한다. [구독과 단건 결과](../../../uneekor-mobileapp/src/data/link/link-snapshot.ts)에서 같은 ID의 최신 `updated_at_ms`를 적용한다. [마지막 조작](../../../uneekor-mobileapp/src/features/agent/components/command-note.tsx)의 시각은 `observed_at_ms`가 있을 때만 표시한다. 화면을 떠나면 조회를 중지하고, 계정 전환 이전의 응답은 버린다. 권한을 잃은 PC와 단말의 이력은 정리한다.

## PC 탭 기획

**2026-12-26** · 현재 Agent 탭은 [계정별 선택 PC](selected-device.md#agent에서-pc-선택)가 해제되면 다시 고르게 한다. [구형 서버에서만](../../../uneekor-mobileapp/src/features/agent/model/pc-view.ts) 기존 로컬 선택과 온라인 PC 우선 표시를 사용한다. [v8 정상 종료](019-launcher-software.md#사용-상태와-게임-종료-검수)는 지원하는 앱과 PC에서 별도 검수한다.

아래는 12월 18일 v7의 기획 예시와 당시 검수 기준이다. 각 상태를 확인할 수 있는 근거와 시각이 있을 때만 해당 값을 보여 준다.

```text
My Golf Room                         온라인
런처                                  실행 중
EYE MINI CORE                         연결됨
보정                                  완료
타석                                  사용 가능

GameDay                               [실행]
VIEW                                  [실행]
Refine+                               필수 업데이트 필요
AIMY                                  사용권 필요

제품 상태 확인 2초 전                   [새로고침]
```

| 확인할 상황 | 표시와 다음 행동 | 확인할 구현 |
| --- | --- | --- |
| PC는 온라인이고 런처가 꺼짐 | 원격 열기 허용 여부에 따라 Show 또는 PC에서 열기를 안내한다. 지원 목록에서 `software.status`가 빠져도 종료 상태를 구분한다. | [PC 상태와 제품 조회 조건](../../../uneekor-mobileapp/src/features/agent/model/pc-manage.ts) |
| 장비가 응답하지만 연결 여부가 불명확함 | 네트워크 응답과 장비 연결을 구분한다. 연결·등록·보정 중 확인이 필요한 항목을 알 수 있으면 해당 조치를 안내한다. | [장비 판정과 대기 중 스캔](019-launcher-software.md#장비-상태-판정-수정) |
| 사용권은 유효하지만 실행 조건을 확인할 수 없음 | 새로고침이나 PC에서 확인할 항목을 안내한다. 사용권 없음, 설치 필요, 필수 업데이트, 타석 사용 중을 구분한다. | [WPF 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs) · [제품 조회 계약](../integration/mobile.md#이-pc의-소프트웨어) |
| 게임 실행 중 | 정상 종료를 지원하기 전까지 실행 중 상태만 표시한다. | [제품별 버튼](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx) |
| PC가 여러 대임 | 현재 선택이 없으면 첫 온라인 PC가 선택된다. 대상 PC 이름과 결과가 일치해야 한다. 기본 PC 지정·기억은 024에서 다룬다. | [PC 선택](../../../uneekor-mobileapp/src/features/agent/model/pc-view.ts) · [기본 PC 정책](../remote-control.md#기기-등록과-제어-권한) |

**설계할 부분** · 현재 WPF는 장비 연결·등록·보정이나 버전을 확인할 수 없을 때 여러 원인을 `check_failed` 하나로 전달한다. v7에서 알 수 있는 사유부터 안내한다. 보정 완료·타석 사용 가능 같은 개별 상태는 근거가 없으면 미확인으로 둔다. 019 실기에서 런처 판정과 앱을 대조한 뒤 PC 내부에 남길 진단과 앱에 추가할 정보의 범위를 정한다.

새 사유나 필드가 필요하면 [공유 프로토콜](../../crates/protocol/src/lib.rs), [서버의 제품 판정 처리](../../crates/server/src/software.rs), Agent·WPF, 앱과 [SDK](../../packages/mobile-client/src/index.ts), [HTTP](../api/openapi.yaml)·[WebSocket](../api/websocket.md) 명세를 함께 검토한다. 구버전에서 기존 사유로 표시할 수 있게 한다. 계정·사용권 원문과 장비 일련번호를 앱 진단에 포함하지 않는다.

## 검수 기준

| ID | 확인 방법과 통과 기준 | 상태 |
| --- | --- | --- |
| R1 | 앱 재시작, 망 전환, 접수 응답 유실, 최근 목록에서 밀림을 시험한다. 마지막 조작과 결과가 같은 ID로 복원되고 중복 실행이 없다. | 회귀·모의 검사 통과. [Pixel 앱 재시작과 Wi-Fi 재연결](#pixel-결과-복구) 후 Show 복구 확인. 모바일망 전환과 실제 게임은 미검증 |
| R2 | GameDay 단품·Ultimate 각각에서 장비 새로고침 직후와 대기 60초 후에 제품을 새로 조회한다. 연결을 끊으면 이전 판정으로 실행할 수 없고 안내가 런처와 일치한다. | [Pixel에서 63초 간격으로 두 번 조회](019-launcher-software.md#pixel-제품-판정)해 같은 판정 확인. 사용권별 비교와 장비 분리 대기 |
| R3 | 네 제품의 설치·사용권·업데이트·점유·확인 실패를 대조한다. 등록된 Owner 단말에서만 지원 제품의 유효한 판정으로 실행할 수 있다. 조회 후 30초 만료, 조건 변경, 실행 요청 후에는 다시 조회한다. | 모의 실행·실패·만료 확인. Pixel에서 사용권 4종, 필수 업데이트 3종과 30초 만료 확인. 실제 게임 창 대조 대기 |
| R4 | PC 두 대, Owner·Member, 계정 변경과 권한 회수를 시험한다. 다른 대상의 결과가 섞이지 않고 현재 지원하지 않는 조작을 실행할 수 있는 것처럼 표시하지 않는다. | 모바일 모의 전환과 격리 서버 권한 검사 통과. 실계정 교차 검수 대기 |

## 검증 기록과 인계

**2026-12-18 · 로컬 검증** · 모바일 기존 48건과 복구 16건, 앱·Link SDK 타입 검사, 변경 파일 포맷과 6개 언어 번역 검사를 통과했다. 로그인 정보를 읽거나 401 응답 뒤 토큰을 갱신하는 도중 계정이 바뀌면 기존 요청을 취소했다. 모바일 ESLint는 오류 0건, 기존 `axios.create` 경고 1건이다. Windows에서 번역 검사 도구의 절대 경로 import는 실행 시 파일 URL로 변환했다. Link 워크스페이스 빌드 후 `scripts/smoke.mjs`와 `scripts/smoke-account.mjs --shared-pc --game-start`로 모의 실행기 재접속, v7 중복 요청, 권한, 서버 재시작과 같은 ID의 복구를 확인했다.

**Android 모의 화면** · API 31 읽기 전용 에뮬레이터의 기존 x86_64 개발 앱에서 PC 탭의 연결 화면과 실제 저장소를 사용했다. 계정·제품 판정·명령 응답은 모의 데이터다. GameDay 확인 창에서 한 번 시작한 뒤 앱을 강제 종료했다. 빈 최근 목록으로 다시 열어 저장한 ID로 진행 중·미확인·늦은 성공 결과를 확인했다. 자동 재실행은 없었다. 제품 판정이 30초 뒤 사라져도 마지막 성공과 관찰 시각이 남았다. 독일어 화면에서는 사용권 실패와 후속 안내가 한 번씩 표시됐다.

### Pixel 결과 복구

**2026-12-18 · KST** · [등록된 Pixel 9 Pro와 PC](019-launcher-software.md#pixel-제품-판정)에서 11:35에 성공한 **Show**를 대조했다. 11:40에 Link QA 앱을 완전히 종료하고 Wi-Fi를 끊었다. 두 SIM 모두 이동통신 서비스 불가 상태여서 원래 Wi-Fi 연결을 복원한 뒤 11:41에 앱을 다시 열었다.

PC 탭에 원래 시각과 함께 **Last action · Show** 성공이 표시됐다. 재시작 전후 앱에 저장된 명령 ID와 Agent의 `window_visible` 완료 기록 ID를 해시로 대조해 모두 일치함을 확인했다. 복귀 직후 Agent에 추가된 기록은 11:41:40의 자동 제품 조회 `software_checked` 한 건이었다. 런처는 같은 프로세스를 유지했고 추가 열기나 게임 시작 요청은 없었다.

**다음 검수** · [장비 판정과 실행 조건 대조](019-launcher-software.md#수정-순서와-통과-기준)를 마치고 [019 R3·R5·R6](019-launcher-software.md#검수와-배포)와 함께 진행 중인 명령의 복구를 실제 창과 대조한다. 모바일망이 연결되는 단말에서 Wi-Fi와 모바일망 사이의 전환을 확인한다. 서울 서비스와 019 전달본은 변경하지 않았다.

**12월 18일 출근 전 준비** · 모바일 작업본에서 장비 설정과 자동 제품 조회를 포함한 아래 회귀 검사 72건과 TypeScript 검사를 통과했다. 휴대폰에 설치하거나 기존 등록을 변경하지 않았다. [12월 21일 검수표](019-qa-prep.md#12월-21일-현장-기록)에서 기존 v7 앱과 수정 앱의 결과를 구분한다.

```powershell
node --test tests/link-requests.cjs tests/link-socket.cjs tests/link-updates.cjs tests/pc-manage.cjs tests/pc-view.cjs tests/link-recovery.cjs tests/pc-software.cjs tests/device-settings-link.cjs
```

변경 범위에 따라 [Link 검증 가이드](../../.agents/skills/link-conventions/references/testing.md)와 [공동 검수표](../integration/README.md#공동-검수표)를 적용한다. 다음 인계에서는 위 표에 모의·실기 결과와 빌드 근거를 구분해 기록하고 [인계 현황](../handoff.md)에 다음 행동을 남긴다.
