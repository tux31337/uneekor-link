# 025 게임 다운로드와 무인 업데이트

**[서울 DEV 배포 · 2026-12-26](026-permissions.md#서울-dev-배포와-복구)** · 권한 정책은 최초 이관 후 DB에서 관리한다. 앱·Agent·런처는 기존 검수본을 유지했다. 아래 기록은 각 검수 시점의 환경을 기준으로 한다.

[다운로드만 할 때와 설치까지 할 때](#앱에서-선택한-동작) · [다음 작업](#다음-작업) · [제품별 지원표](../remote-control.md#제품별-지원-범위) · [모바일 API](../api/game-download.md#제품별-다운로드) · [인계](../handoff.md#025-게임-다운로드)

| 찾는 내용 | 바로가기 |
| --- | --- |
| 제품별 실기 | [VIEW 재설치](#view-재설치와-보관-파일의-계정) · [GameDay 설치](#gameday-자동-설치-실기-결과) · [Refine 통합판](#refine-통합판-신규-설치) · [Refine+ 업데이트](#refine-243-설치-결과와-진행-표시) · [AIMY 파일 수신](#aimy-다운로드-표시-누락) |
| 처음 설정할 때 | [서비스 등록](#런처-304-첫-실행과-서비스-등록) · [상주 Agent](#025-상주-agent) · [수동·원격 설치 차이](#런처-수동-설치와-link-원격-설치-분리) · [로그인별 승인](#link-owner와-런처-계정-분리) |
| 작업이 끊겼을 때 | [양방향 제어](#pc와-android-양방향-제어) · [계정 전환과 파일 재사용](#계정-전환-후-파일-재사용) · [설치 후 실행 취소](#설치-상태-조회와-자동-실행-취소) |
| 검수와 복구 | [제품별 준비물](#제품별-배포와-실기-요건) · [격리 검증 명령](#격리-검증-명령) · [승인본 복구](#승인본-갱신과-복구) · [이전 모의 시험](#복구와-검증-기록) |

## 앱에서 선택한 동작

[사용자 안내](README.md#다운로드와-설치) · [제품별 지원 범위](../remote-control.md#제품별-지원-범위) · [HTTP 계약](../api/game-download.md#제품별-다운로드) · [기존 제품별 시험](#제품별-모바일-제어)

| 제품 행에서 고른 항목 | 요청과 결과 | 확인 기준 |
| --- | --- | --- |
| 파일만 다운로드 또는 수신 전용 다운로드 | `start` → `downloaded` | 설치기 실행 0회(`starts=0`), 게임 실행 0회. 재조회·재연결·재개로 설치 요청이 생기지 않는다. |
| 지금 설치 또는 원격 적용 가능한 업데이트 | `setup` 또는 `update` → 파일 확인 → 최종 허가 → 설치 → 버전 확인 | 같은 요청으로 필요한 파일을 받는다. 허가 전 거절 시 설치 0회. 정상 완료는 `completed`와 `starts=1`, 설치된 버전 일치. 별도로 선택하지 않은 게임 실행은 0회다. |
| 파일만 받은 후 설치 | 별도 요청 키로 `setup` 또는 `update` | 현재 계정과 파일을 재검증하고 새 허가를 받는다. 이전 수신 이력은 설치 허가가 아니다. |
| 설치 후 실행 | 새 설치·업데이트와 해당 화면의 실행 예약 | 같은 신규 작업이 완료되면 실행 조건을 다시 읽고 시작한다. [연결을 잃거나 화면에서 나가면](#설치-상태-조회와-자동-실행-취소) 자동 실행을 복원하지 않는다. |

**같은 ‘업데이트’ 버튼의 두 경우** · [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)은 업데이트가 필요한 제품에 이 문구를 쓴다. [제안 판정](../../../uneekor-mobileapp/src/data/link/game-install.ts)에서 해당 파일의 원격 적용이 지원되지 않으면 ‘설치는 PC 런처에서 진행하세요’ 안내와 함께 `start`만 보낸다. 적용할 수 있으면 주 버튼이 설치까지 요청하며 별도 [파일만 다운로드](../../../uneekor-mobileapp/src/features/agent/use-game-install.ts)를 고르면 `start`로 고정된다. 기존 단독 Refine을 통합판으로 전환할 때는 ‘업데이트’로 표시하고 `setup`을 보낸다.

**2026-12-26 · 재확인** · Pixel QA의 [12월 25일 번들](#refine-통합판-신규-설치) 지문과 파일 전용 버튼·전송 분기, 설치 후 실행 코드를 읽기 전용으로 확인했다. [앱 설치 회귀 검사](../../../uneekor-mobileapp/tests/link-install.cjs) 41건 통과. 같은 Refine+ 제안에서 원격 적용 허용 여부만 바꾼 임시 모의 검사도 통과했다. 미허용은 안내와 `start`, 허용은 주 버튼의 `update`와 별도 파일 받기 버튼을 확인했다. [서울 서버의 설치 의도 검사](../../crates/server/src/shared_pc/game_download.rs)와 [PC 수신·적용 분기](../../../uneekor-launcher/UneekorLauncher/Link/GameUpdates/GameDayDownload.cs)를 대조했다. 이번 확인에서 실제 파일을 내려받거나 설치하지 않았다. 기존 실기 결과는 제품별 기록에 남겼다.

## 게임 공유와 관리 권한

**2026-12-26 · v8** · 기존 `ApprovedOwner`는 PC·Owner·런처 계정별 `pc_confirmation`과 수신 갱신·최종 허가를 사용한다. 그 승인으로 [공유 게임 제어](019-launcher-software.md#공유-게임-제어-검수)를 열지 않는다. 같은 승인 테이블에 `game_control_v1`과 Member 승인 범위를 별도 보관한다. 026은 기존 `member_management_v1`의 허용 범위를 `member_download`·`member_install`·`member_exit`로 나누고 회수할 때도 해당 범위만 지운다. 게임 공유 회수가 진행 중인 설치 관리 승인을 취소하지 않는다.

[서버 권한 설정](../../README.md)의 기본값은 기존 Owner 전용 관리를 유지한다. Member에게 별도로 허용한 기능도 PC의 Member 관리 승인과 현재 025 관리 권한이 필요하다. 수신과 설치는 시작한 단말, 당시 구성원과 원래 승인 ID를 확인한다. 재승인으로 이전 설치 작업을 되살리지 않는다. 설치 후 게임 실행은 게임 권한과 새 제품 조회가 모두 유효할 때만 가능하다. 12월 25일 검수 PC는 v7을 유지한다.

## 다음 작업

**현재 전송 확인** · [026 서버 배포](026-permissions.md#서울-dev-배포와-복구)와 [후속 024 배포](024-assistant.md#서울-dev-배포와-검증) 뒤에도 AIMY 작업 `5f8acef1`은 206,041,599바이트에서 일시정지 상태였다. 설치 허가·실행은 모두 0회였다. 현재 작업을 다시 조회한다. 다른 제품을 받기 위해 임의로 취소하지 않는다.

**Refine 통합판 2.4.3 · 서울 DEV·AppTeam PC·Pixel QA 적용** · [신규 설치와 차단 판정](#refine-통합판-신규-설치)에서 실제 기기의 설치 버튼 활성화까지 확인했다. [테스트 다운로드 정리](#테스트-다운로드-정리)로 공간을 확보했다. 사용자가 설치를 시작하면 Setup 전체를 받는다. 설치 후 [제품별 실기 요건](#제품별-배포와-실기-요건)에 따라 버전, 현재 계정의 실행 권한과 보호 기록을 대조한다.

**계정 전환 후 재사용 · 별도 검수 PC 대기** · [격리 검증](#계정-전환-후-파일-재사용)을 마쳤다. 검수본 적용이 승인되면 같은 PC의 다음 정상 설치에서 A의 완료 파일만 두고 B로 전환해 원격 관리 승인 전후와 사용권 회수 시 결과를 대조한다. 실제 설치는 유효한 새 허가로 한 번만 진행한다. AppTeam PC의 [VIEW 2026.7.30 재설치 결과](#view-재설치와-보관-파일의-계정)와 [Refine+의 기존 업데이트 기록](#기존-설치-상태와-검수-pc-선택)을 유지한다.

**2026-12-28(월) 예정 · GameDay 실행 실기** · [모의 검증](#재접속과-양방향-제어-모의-검증)을 마쳤다. [12월 25일 재설치](#refine-통합판-신규-설치) 이후 GameDay 2026.11.9의 현재 상태를 확인한다. 설치된 PC에서 실제 런치모니터와 확장 디스플레이 두 대를 연결하고 사용권이 유효한 Owner와 런처 로그인 계정을 맞춘다. Pixel에서 새로 조회한 실행 가능 상태를 확인한 뒤 [검수 순서 3](#검수-순서)에 따라 명령 한 건, 실제 게임 창과 프로세스, 런처 홈·Pixel의 실행 결과를 대조한다.

**제품별 후속** · [다섯 제품의 격리 결과](#제품별-모바일-제어)와 [실제 배포 입력물](#제품별-배포와-실기-요건)을 대조한다. 새 배포본을 받으면 적용 전 버전과 설치 방식을 먼저 고정하고 별도 검수 PC에서 다음 정상 설치·업데이트를 확인한다. 기존 PC의 설치본은 보존한다.

**별도 검수 PC의 다음 정상 설치·업데이트** · 검수용 삭제·재설치는 하지 않는다. AppTeam PC의 [설치 결과](#gameday-자동-설치-실기-결과), Owner A·QR·서비스·보호 기록·작업 이력과 [B의 승인 회수](#다른-계정의-원격-관리-실기)를 유지한다.

1. **GameDay 미설치 PC** · [설치 실기](#검수-순서)에서 **설치 후 실행**을 한 번 선택하고 앱 화면과 구독을 유지한다. 설치기 1회, 완료 후 최신 버전과 새 실행 조건 확인, 게임 실행 1회를 대조한다. [구독이 끊긴 경우](#설치-상태-조회와-자동-실행-취소)는 같은 작업을 복구하되 자동 시작 0건이 기준이다.
2. **중단 가능한 정상 전송** · 새 WPF와 웹, Pixel에서 [양방향 제어](#pc와-android-양방향-제어), [전송 중 승인 회수와 최종 허가](#권한-판정과-제품-사용권)를 확인한다. 회수 후 설치기 0회, 허가된 새 작업 1회가 기준이다. [수동·원격 설치](#수동-설치와-원격-설치-실기-기준)는 장비 미선택·미연결·검색 실패·정상 연결 및 [다른 PC의 사용권](#장비-없이-다운로드-가능-여부-확인)을 구분한다.
3. **VIEW 미설치 PC** · 설정에 머문 채 Link로 시작해 [홈 복귀](#런처-제품-카드와-화면-복귀)와 [Pixel의 같은 제품 행](#모바일-제품별-설치-표시)을 대조한다. 수신 중에만 퍼센트가 바뀌고 일시정지·중단은 마지막 수치를 유지한다. [파일 검증·설치·결과 확인](../api/game-download.md#작업-단계별-표시) 중 숫자, 별도 하단 표시, 중복 요청이 없어야 한다.

**범위** · 정식 배포용 회사 서명과 해당 서명본 검수는 장기 보류한다. 기존 파일 검증은 유지한다. [구버전 GameDay 업데이트의 제품 배포 연결](#기존-무인-업데이트-후속-작업)은 배포 입력물이 필요한 부분만 분리하고 나머지는 모의 검증한다. [실기 중 보존할 자료와 복원 절차](#최초-승인-한-번과-view-무인-설치)를 따른다. 실기에서 원본 재수신·재검증, 별도 설치기·ZIP 제작, Git 조작을 하지 않는다.

## Link 서버의 다운로드 설정

**2026-12-26 23:10 KST · [서울 DEV 적용](027-chat-report-sync.md#서울-dev-서버-교체)** · 일반 서버에 아래 변경을 적용했다. 기존 다운로드 32건과 AIMY 일시정지 상태를 대조했다. 제품별 조회는 인증 없이 401, 격리 설치 경로는 404였다. 실기기에서 수신을 재개하거나 취소하지 않았다.

**2026-12-26 · 로컬 작업본** · [다운로드 설정](../../crates/server/src/shared_pc/game_download.rs)은 서버 시작 시 한 번 읽는다. HTTP 경로와 [Agent 접속](../../crates/server/src/sockets.rs)에 같은 설정을 적용하고, 각 접속에서 버전과 제품별 지원 헤더를 확인한다. 설정을 바꾸면 서버를 다시 시작한다.

v5~v8 협상과 하위 호환, 제품별 지원 여부, 시험 설치와 일반 설치의 분리를 검증했다. Rust의 큰 다운로드 응답만 별도로 할당하고 기존 Agent JSON이 그대로 왕복하는지 확인했다. [Link 로컬 검증 범위](027-chat-report-sync.md#link-서버-정리와-로컬-검증)에 포함하며 실제 설치와 배포는 진행하지 않았다.

## 서울 DEV와 개발 문서 대조

**2026-12-25 22:24 KST · Link** · 서버·Agent 변경은 `4969462`, 격리 검증 도구는 `559e7b9`에 기록했다. 모바일 앱, 런처, 런처 웹과 실사용 PC의 설치본은 갱신하지 않았다. 이 문서의 기존 실기 기록에는 별도 작업본의 SDK와 모바일·런처 연동 도구도 포함된다. 해당 파일은 아래의 Link 단독 검증에 필요하지 않다.

| 대상 | 확인 결과 |
| --- | --- |
| 서울 DEV | [20:59~21:06 배포](#refine-통합판-신규-설치) 이후 소스에서 다시 빌드한 Linux 실행 파일, 서버 설치 파일과 실행 중인 프로세스의 SHA-256이 모두 `a3a50e9341fd2cc89242375c02722b8d1effb1ac0f2d3e76c1bf89a9b19b444d`였다. `025-download.conf`와 `025-management.conf`도 일치해 파일 교체와 재시작을 생략했다. |
| 외부 HTTPS | `/shared/healthz` 204, 인증 없는 선택 PC·명령 이력·제품 목록 조회 각각 401, 격리 시험용 `gameday-install` 404. |
| [개발 문서](../api/README.md) | OpenAPI 1.10.0으로 HTTP 23개와 소켓 2개를 안내한다. 프로토콜은 v4~v7을 유지한다. 정적 파일 18개의 S3 업로드 체크섬과 게시 후 목록을 대조했다. SHA-256 목록 지문은 `dgj26FuTVBP6kUqxmhFGIObk/kXVKVDff25nUcn8r1A=`이다. |
| 문서 접근 | 기존 Free 플랜과 사무실 IPv4 한 곳만 허용하는 설정을 유지했다. 외부망에서 HTTPS 20개, HTTP와 S3 직접 접근은 모두 403이었다. 로컬 브라우저에서 시작, 명령 상세, WebSocket, 모바일·Windows 연동과 Swagger 전체 목록을 열었다. |
| Link 단독 검증 | Rust 119건 통과, 측정 전용 1건 제외. 커밋 대상만 내보낸 사본에서 설치 모의 시험 113건, [원격 관리 승인·회수](../../scripts/game-install/verify-management.mjs)와 문서 검사 23건이 통과했다. 기존 SDK로도 게시 파일 18개의 목록 지문을 재현했다. |
| Windows 연동 | 설치 서비스 34건, 업데이트 32건과 모의 PC의 Windows Agent 등록·관리 승인·회수, 게임 실행 요청 검사가 통과했다. 별도 WPF 시험에서는 아래 항목이 남았다. |

**다음 확인** · 등록된 사무실망에서 [사이트 갱신 절차](../api/README.md#기존-사이트-갱신)에 따라 20개 URL의 200 응답과 보안 헤더, 파일 SHA-256을 확인한다. 이번 게시 때 사무실망에서는 확인하지 못했다.

**WPF 시험 대기** · [공유 PC 검사](../../scripts/account-qr/shared-wpf.mjs)의 `new login revision`에서 시간 초과가 발생했다. 시험은 Owner와 다른 런처 계정으로 재로그인한 뒤 `software_revision`을 기다린다. [서버의 제품 조회 조건](../../crates/server/src/main.rs)과 [계정별 승인 기준](../api/game-download.md#원격-관리-권한)을 적용하면 계정이 다른 경우 이 필드가 빠질 수 있다. 실사용 런처와 Agent가 없는 격리 환경에서 `management.state`와 `supported_actions`를 먼저 기록한다. 동일 계정에서는 세대 갱신을, 계정 불일치에서는 제품 조회 차단을 별도로 대조한다.

## 제품별 모바일 제어

**2026-12-25 · 로컬 작업본, 배포 전** · Link `0a56804`, 모바일 `fc1c111d`, 런처 `4b9c7a0`, 웹 `4acc1ed48` 기반의 미커밋 작업본이다. [실제 앱의 제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에서 파일만 받기와 설치·업데이트를 분리했다. [서버·SDK·Agent의 목록 협상](../api/game-download.md#제품별-다운로드)에 AIMY를 추가했다. 새 WPF는 구형 단말에 네 제품을 반환한다. 앱은 완료한 제품과 버전을 확인하고 새 실행 조건을 조회한다. 실행은 같은 화면에서 **설치 후 실행**을 확인한 작업에 한한다.

| 격리한 상태 | 모바일에서 선택한 동작과 실제 적용 대상 | 확인 결과 |
| --- | --- | --- |
| Refine·Refine+ 모두 미설치 | 해당 사용권의 `setup`으로 통합판 2.4.3을 설치한다. | 권한 없음·Refine만·Plus만·둘 다에서 각각 0·1·1·1회 적용했다. |
| 단독 Refine 2.3.9만 설치 | Refine의 **업데이트**는 새 통합판의 `setup`을 쓴다. Plus만 보유하면 신규 설치다. | 단독판 파일·등록은 2.3.9로 유지했다. 두 권한이 있으면 같은 Plus 배포 ID로 파일 한 쌍을 한 번만 받았다. |
| 통합판 2.4.2 | 사용권에 맞는 `update` 한 건을 통합판에 적용한다. | 2.4.3을 확인했다. Refine만 가진 경우는 세 경로 모두 Plus 실행 0건이다. |
| 통합판 2.4.3 | 최신 또는 사용권 필요로 표시한다. | 권한 네 조합 모두 새 전송·설치 0건이다. |
| VIEW·GameDay·AIMY | 제품마다 미설치 `setup`, 구버전 `update`, 최신을 검사했다. | VIEW 2026.7.29 → 2026.7.30, GameDay 2026.11.9 → 2026.11.10, AIMY 1.0.0 → 1.0.1을 사용했다. 시험용 버전이며 출시 정보로 쓰지 않는다. |

[WPF의 목록 선택](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)과 [격리 설치 호스트](../../windows/VerifyLauncherUpdate/ProductTrialHost.cs)를 모바일·서버·런처 화면 시험(`scripts/game-install/verify-products.mjs`)에 연결했다. 임시 계정·DB, 로컬 HTTPS, 앱의 통신과 화면 코드, 네이티브 뷰 대역, 브라우저의 런처 홈·설정, 격리한 WPF를 사용한다. 설치기는 1,000바이트 단일 파일 또는 합계 13,000바이트 두 파일을 검사하고 임시 폴더의 파일·등록 버전만 바꾼다. 실제 레지스트리·게임·서비스·Pixel·서울 DEV를 변경하지 않았다.

- **기본 25건** · Refine 4상태 × 4권한과 나머지 3제품 × 3상태다. 새 작업 15건은 확인을 반복해도 각각 허가·적용 1회였다. 최신 또는 권한 없음 10건은 수신 0회였다. 실행 가능한 12건은 완료 및 새 조회 후 각 1회, Refine만 가진 3건은 0회였다. 장비 연결과 확장 화면 두 대는 모의했다.
- **파일 수신과 설치** · 다섯 제품에서 각각 **파일만 다운로드**를 두 번 눌러도 수신 요청은 한 건이고 모의 설치와 실행은 0회였다. 같은 배포 ID에 **다운로드 완료 · 설치 안 함**을 표시하고, 설치·업데이트를 따로 선택하면 재수신 없이 한 번 적용했다. 사용권을 설치 허가 직전에 회수한 다섯 건은 모두 `license_required`로 중단돼 설치와 실행이 0회였다. 단독 Refine에서 통합판으로 전환할 때는 기존 설치본 보존을 안내한다. 2.3.9 설치 파일을 통합 업데이트로 표시한 목록은 서버와 앱이 모두 거절했다.
- **앱 재접속** · 다섯 제품에서 PC 홈의 일시정지 후 앱 구독을 끊었다. 재접속하면 조회만으로 같은 일시정지 상태와 수신량을 복원했다. 앱에서 재개·일시정지한 뒤 PC 설정에서 재개하고 한쪽에서 취소했다. 자동 실행을 선택한 Refine+ 통합 전환과 VIEW·GameDay·AIMY 업데이트는 설치 중 단절시키면 네 건 모두 같은 작업의 결과 확인과 실행 취소 안내를 복원했다. 완료까지 모의 설치는 각 1회, 실행은 0회였다.
- **제어·실패 복구** · 양쪽의 일시정지·재개·취소와 재접속 전후 작업 ID, 순번, 단계, 수신 바이트·전체 크기·퍼센트를 대조했다. 검증·설치·결과 확인에는 퍼센트를 숨긴다. AIMY 수신 중단 후 이어받기, VIEW 검증 중 취소, GameDay 등록 불일치 시 `repair_required`와 실행 차단을 확인했다. 관리 만료 타이머가 일찍 깨어나 전송이 남던 현상을 두 번 재현했다. [남은 시간 재예약](../../../uneekor-launcher/UneekorLauncher/Link/GameUpdates/ManagementLease.cs) 후 로그인 전환·승인 회수·만료를 포함한 격리 다운로드 검사를 3회 연속 통과했다.
- **허가 경계** · 기존 서비스는 VIEW·GameDay 신규 설치와 Refine+ 업데이트 세 조합만 허용한다. 로컬 Debug의 두 시험 설정, 시험 Agent와 [고정 파일 조건](../../scripts/wpf-pilot/ProductTrial.cs)을 모두 갖춰야 시험 허가가 나온다. 일반 서버의 시험 헤더 무시, 이전 단말 네 제품, 새 단말 다섯 제품, 일반 설치 경로의 시험 파일 거절을 확인했다. 등록 검사 34건과 세 제품의 정상·거절·불명·버전 불일치·공간 부족을 모의했다.

**재현 방법** · [격리 빌드 준비](#재접속과-양방향-제어-모의-검증)와 같은 로컬 도구를 사용한다. 아래 빌드 결과의 폴더를 검증 호스트에 지정한다. 실사용 런처를 실행하지 않는다.

```powershell
cargo build --locked -p link-server
$build = .\scripts\wpf-pilot\Build.ps1 -Configuration Debug -GameUpdateTrial
$env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
dotnet run --project windows/VerifyLauncherUpdate -p:NuGetAudit=false -- --downloads
python -B scripts/wpf-pilot/check_starts.py $env:LINK_WPF_DIR --products --sync
node scripts/game-install/check-install-client.mjs
node scripts/game-install/check-product-policy.mjs
```

검증용 WPF는 `target/pilot-73b1ccef/Build/Debug/UneekorLauncher.dll`, SHA-256 `51542FDE9635783CCA5EEC567A35A470D470EEE75651F65626D435DD6CB58B01`이다. `--products`는 임시 복사본에서 프로세스 생성을 대체한다. 목록·전송만 빠르게 확인할 때는 같은 준비 후 `node scripts/game-install/verify-refine.mjs --products --sync`로 실행 응답도 모의한다.

**2026-12-25 · 화면과 실행 대조** · 별도 출력 폴더를 쓸 때는 `LINK_VERIFY_LAUNCHER_DIR`에 검증 호스트의 DLL이 있는 폴더를 지정한다. 기본 Debug 출력과 `target/pilot-73b1ccef/VerifyScreens/VerifyLauncherUpdate.dll`의 SHA-256은 모두 `9A358A4D8DA1BBE950092887C0B311650627F3177C962D99B2B267CDB6CCA4B9`다. [WPF 실행 검사](../../scripts/wpf-pilot/StartProbe.cs)에서 선택한 제품의 모의 프로세스와 웹 알림이 12건 각각 한 번씩 발생했다. 장비 미연결에서는 네 제품의 시작이 차단됐고, GameDay는 확장 화면이 부족할 때도 차단됐다.

**회귀 검사** · Rust 118건, 설치 스크립트 120건, 모바일 Link·PC·Agent 156건, 런처 웹 홈·소프트웨어 557건, 다국어 제품 표시 180행, API 문서 23건을 통과했다. C# 모의 작업 32건을 통과하고 5개 시나리오의 1,605개 시점에서 미리보기와 일치했다. 일반 앱과 웹 모두 VIEW·Refine+의 시험 파일을 실제 설치 완료로 표시하지 않는다. SDK·앱·웹 타입 검사, Agent 빌드, Release 서버 검사, 로컬 구독·재시작과 v4~v7 호환 검사를 통과했다. 앱 린트에는 기존 `src/data/client/link.ts`의 `axios.create` 경고 1건이 남았다.

### 제품별 배포와 실기 요건

[런처의 배포 종류](../../../uneekor-launcher/UneekorLauncher/Software/Define.cs), [사용권](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs), [런처 웹 목록](../../../uneekor-launcher-web/src/features/software/lib/software-catalog.ts)을 대조했다.

| 제품 | 현재 제공 방식과 남은 입력 |
| --- | --- |
| VIEW | EXE 한 개다. 2026.7.30 신규 설치는 승인 범위다. 구버전별 업데이트 EXE와 실제 적용 후 판정 기준이 필요하다. |
| Refine·Refine+ | EXE와 NSISBIN 한 쌍이다. Refine+ 2.4.2 → 2.4.3은 기존 승인 범위다. [통합 신규 설치](#refine-통합판-신규-설치)는 격리 검증 후 AppTeam PC에 적용했다. 통합 신규 설치·단독판 보존 전환, Refine만 가진 계정의 통합 업데이트 실기 검수가 필요하다. 사용권별 실행을 구분한다. v7에는 단독 Refine 시작 명령이 없다. |
| GameDay | EXE와 NSISBIN 한 쌍이다. 2026.11.9 신규 설치는 승인 범위다. 기존 2026.11.9 업데이트 파일의 고정 주소·크기 검사를 유지했다. [실제 업데이트 연결](#기존-무인-업데이트-후속-작업)은 별도다. |
| AIMY | EXE와 NSISBIN 한 쌍이다. AIMY·AI Trainer·Champion·Ultimate의 활성 권한으로 확인한다. 신규 설치와 업데이트의 실물 검수가 모두 필요하다. |
| 런처·미니게임·Third-party Connector | 런처는 자체 갱신한다. [미니게임은 GameDay에 연결](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)하고 Connector는 런처 기능과 권한으로 처리한다. 별도 설치 배포 ID가 없다. |
| VIEW Air·모바일 앱·Pod·Optix·구독·코스·추가 기능 | VIEW Air는 App Store로 연결한다. 모바일·장비 전용 항목, 제품 사용권과 부가 기능에는 Windows용 단독 설치 파일이 없다. |
| IGNITE 계열·G2 Batter·G2 Room·G-Vision·Range | 현재 Windows 제품별 다운로드 분류에 활성 배포가 없다. 지원 대상과 설치 경로, 독립 배포 파일과 버전 판정 기준이 필요하다. |
| GSPro·E6 Connect/Apex·TGC/TGC2019·Creative Golf 3D·Protee Play·Pure Play | 외부 제품 연동이다. 공급사별 배포 권한과 자동 설치·버전 확인 방법이 필요하다. |

**실물 적용 전** · 제품별 적용 전·후 버전, 승인된 파일과 크기·해시·발행자, 무인 설치 옵션, 종료 코드, 사용자별 등록과 실행 파일 검사, 실패 시 복원 조건을 고정한다. 미설치·구버전이 자연스럽게 준비된 별도 PC에서 수동 설치와 원격 설치를 대조한다. 활성 사용권이 있으면 여기까지 장비 없이 확인할 수 있다. 장비와 빈 타석은 [실제 시작·창·실행 결과](#검수-순서)에 필요하다. 정식 회사 서명은 장기 보류한다.

**개발 PC 공간 확인** · 2026-12-25 16:44 KST 기준 C 드라이브의 여유 공간은 18.94 GiB다. [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)가 이 PC에서 계산한 Refine+ 적용 필요량은 20,445,321,967바이트(19.04 GiB)다. 다음 정상 업데이트는 해당 검수 PC에서 [공간 판정](../../windows/LinkDemo/DemoStorage.cs)을 다시 확인한다. 기존 GameDay 실행 실기에는 이 설치가 필요하지 않다.

### 제거 후 Refine 설치 표시

**2026-12-25 19:02~19:05 KST · AppTeam PC와 Pixel** · Debug 종료 후 상주 Agent에 고정된 EXE·DLL 지문을 대조하고 `Build\GameService025`를 실행했다. 서비스가 실행 중이고 Agent의 서울 DEV 연결을 확인했다. Windows 사용자 등록과 기본 설치 폴더는 네 제품 모두 없었다. Pixel에서 GameDay와 VIEW는 **Install Now**가 활성화됐다. Refine+와 Refine은 모두 **Downloaded · Not installed · 2.4.3**과 **Use the Launcher on your PC**를 표시하고 **Install**은 비활성화됐다. 설치나 파일 삭제는 하지 않았다.

두 제품은 [같은 통합 설치 파일](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)을 쓴다. 당시 PC에 등록된 서비스는 Refine+ 2.4.2 → 2.4.3 업데이트만 허용했다. 미설치 상태에는 [통합판 신규 설치](#refine-통합판-신규-설치)가 필요하다. 12월 24일의 `refine-2.4.3.claim`도 남아 있어 [같은 업데이트의 반복](../../windows/GameService/InstallClaims.cs)을 막는다. [모바일 앱](../../../uneekor-mobileapp/src/data/link/game-install.ts)은 파일 보관과 제품별 설치 허가를 구분한다.

### Refine 통합판 신규 설치

**2026-12-25 · 서울 DEV와 AppTeam PC 적용** · [Pixel의 비활성 상태](#제거-후-refine-설치-표시)는 설치 서비스가 미설치 상태에 맞는 동작을 제공하지 못한 경우다. 사용권이 없으면 `license_required`, 원격 관리 미승인은 [관리 거절](#권한-판정과-제품-사용권)로 처리한다. [신규 설치 계약](../api/game-download.md#refine-통합판-신규-설치)에 따라 서비스·이전 설치·설치 잔여물·실행 중인 프로그램·배포 불일치를 구분한다. 구버전에는 구체적인 차단 사유가 없으므로 앱은 PC의 서비스 확인을 안내한다.

**파일 확인** · 당시 `LinkGame025\Downloads`의 Refine+ 2.4.3은 2.4.2에서 받은 Update였다. 설치용 EXE 300,184바이트는 공식 배포처에서 받아 Uneekor, Inc의 유효한 서명과 설명 `Uneekor REFINE+ Setup`을 확인했다. [Setup 고정값](../../windows/GameService/RefineSetupPackage.cs)은 [기존 Update](../../windows/GameUpdateTrial/GameDayRefinePackage.cs)와 구분한다.

| 검증한 항목 | 결과 |
| --- | --- |
| Setup EXE | SHA-256 `F0DAED2E6FEB4F5AFE5CC82F60401A00FB316CC0F8A5B28F5D7077C8A181764D` |
| Setup NSISBIN | 16,571,794,300바이트, SHA-256 `576F0B28B16FA8AFE7EA7295E29B8C0BFBB552E09243DE761152DCB8A8C8F15A` |
| 공통 본체 | 시작부터 16,571,745,508바이트, 26,428개 항목과 13,700개 압축 구간의 CRC 검증. Update의 끝부분은 사용하지 않는다. |
| Setup 전용 끝부분 | 공식 배포의 `16571745508-16571794299` 범위 48,792바이트만 수신했다. 결합한 전체 본체의 50 MiB 단위 317개 조각 식별자가 공식 ETag `2ecc64df1da4d7f146c6472b2b58f72b-317`과 일치했다. 설치 서비스는 전체 SHA-256을 별도로 검사한다. |
| 설치 판정 | `C:\Uneekor\REFINE+`의 실행 파일, 제품명·버전·SHA-256·서명, HKCU 제품 경로와 버전, 제거 항목 버전, 런처 목록의 현재 버전을 확인한다. 기존 단독판은 유지한다. |

**전송과 허가** · 현재 PC의 동일한 Setup 보관본이 있으면 [완료 파일](../../windows/GameService/Client/RetainedPackage.cs)을 그대로 검증한다. 이전 Update만 있으면 같은 등록 PC에서 완료된 원본만 읽어, 현재 Setup EXE와 끝부분 합계 348,976바이트를 추가 수신한다. [지금 설치](../../windows/GameService/Client/RefineSetupParts.cs)는 공통 구간을 보호된 서비스 저장소로 바로 전송한다. **파일만 받기**는 새 작업 폴더에서 별도 Setup을 완성한다. 원본을 덮어쓰지 않는다. 해당 Update도 없으면 Setup 전체를 받는다. 서비스는 설치 시작 전 최소 37,829,602,449바이트가 필요하다. 앱은 36 GiB로 안내한다.

- 기존 Refine+ 업데이트와 분리된 `.RefineSetup` 예약 작업을 신규 등록 또는 명시적 갱신 때 추가한다. 최초 동의에 설치 위치와 게임 방화벽 규칙 갱신을 알린다. 사용자·런처·서비스 지문과 기존 예약 작업을 확인하고 갱신 실패 시 새로 추가한 작업만 되돌린다.
- `refine-2.4.3.claim`은 성공한 이전 작업 ID와 종료값 0을 확인했다. [설치 기록](../../windows/GameService/InstallClaims.cs)은 그대로 둔다. 불완전·실패·중복 기록은 재실행을 차단한다. 정상 제거 후에는 새 요청, 현재 계정의 사용권·관리 승인, 새 최종 허가를 확인한 뒤 다음 번호를 사용한다. `/S /D=C:\Uneekor\REFINE+`는 해당 Setup에만 적용한다.
- [모바일](../../../uneekor-mobileapp/src/data/link/game-install.ts)·SDK와 Agent가 `Link-Refine-Setup`을 지원해야 한다. [서버 검수 설정](../../deploy/shared/025-download.conf)의 `LINK_REFINE_SETUP=1`을 서울 DEV에 적용했다. 기존 버전에는 신규 설치를 제안하지 않는다.

**격리 검증** · `target/025-service-0ce21bba/launcher`의 WPF 3.0.4 DLL SHA-256은 `CE88FE77B17EAC22DF71BA78DD1322E2E6F07B13E8905F7B828D2CB6D5AA7CCF`, 서비스 EXE는 `D30300D4EDD3240D5AF394ED092E5413CAEC84A38AF0D579F985834BD7A476C1`, Agent DLL은 `77303A2C86EE5ED041306F65613DBD752600EC4FE22ABD840667B3A01A9969BB`다. `check_shared.py --game-service`와 [등록·서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)를 통과했다. 일반 WPF와 레거시 비교는 원본 `AgentPipe.cs`가 달라 실패한다. 검수본은 [서비스용 프로젝트 설정](../../windows/GameService/Client/GameService.props)에서 공유 파일을 직접 빌드한다.

- [실제 입력물 검사](../../windows/GameService/Tests/RefineSetupFixture.cs)에서 임시 저장본과 별도 파이프 전송의 전체 해시가 모두 일치했다. 임시 저장본은 검사 직후 정리했다. 설치기 실행·서비스 등록은 0회다.
- Rust 118건과 기본 통신 시험, SDK·앱 타입 검사, 모바일 설치 40건, 다섯 제품 180개 다국어 행, C# 작업 32건과 1,605개 단계 비교를 통과했다. Debug `target/pilot-818e60af`에서 25개 목록, 계정 전환과 다섯 제품 파일 재사용, 승인 회수와 중복 요청을 대조했다. 모의 서버에서 단독 Refine 전환과 두 행의 동일 Setup, 구형 폰, Member, 취소·중복·잘못된 버전, VIEW·GameDay·기존 Refine+ 업데이트를 검증했다.
- [격리 준비](#제품별-모바일-제어) 후 `node scripts/game-install/verify-refine.mjs --refine-setup`과 `--plus-setup`을 실행한다. 로컬 증거 파일이 있으면 `node scripts/game-install/inspect-refine.mjs <다운로드루트> --setup <검증자료폴더>`를 사용한다. 이 폴더에는 서명된 `refine-setup.exe`와 `setup-tail.bin`이 필요하다. [서비스 테스트](../../windows/GameService/Tests) 인자 `--stream-refine-setup <Update작업폴더> <검증자료폴더>`는 보호 저장소에 쓸 바이트를 익명 파이프로 검사한다. `--verify-refine-setup`은 별도 임시 폴더에 Setup 전체를 쓴 뒤 정리한다.

**2026-12-25 20:59~21:06 KST · 서울 DEV와 AppTeam PC 적용** · [승인본 갱신과 복구](#승인본-갱신과-복구)에 따라 진행 중인 명령과 게임 작업이 없을 때 반영했다.

- **서울 DEV** · 기존 SSH 호스트 키와 서울 리전, 직전 서비스·설정 지문을 확인했다. 서버와 설정, SQLite 4개를 `/root/link-refine025-ulbi5zs5`에 백업하고 무결성을 검사했다. 실행 파일 SHA-256은 `a3a50e9341fd2cc89242375c02722b8d1effb1ac0f2d3e76c1bf89a9b19b444d`, `025-download.conf`는 `46ff0de30f2341fceea6cbd861883ac230c1694311d9b1e0e7115a132957022a`다. `ApprovedOwner`, 프록시, PC 등록 1건, 컨트롤러 2건, 명령과 요청 키 각 735건, 다운로드 25건을 유지했다. HTTPS 상태 204, 무인증 목록 401, 시험 경로 404를 확인했다.
- **PC** · Pixel에서 런처를 정상 종료했다. `Build\GameService025`의 런처 DLL·동봉 Agent DLL·서비스 EXE만 위 검증본으로 교체하고 697개 파일을 대조했다. 같은 Windows 사용자 승인 후 등록 SHA-256이 `E33D921A…6161`에서 `E6A08520DE0A6ED2EFF4AB86E4537F3A8AEDEB6BA167C87D984369B0DECF94BA`로 바뀌었다. `.RefineSetup`의 실행 대상과 `--refine-setup`, 대기 상태를 확인했다. 기존 세 작업 XML, 보호 기록 6건, PC 자격·설정과 보관 파일 5개의 크기·수정 시각이 유지됐다. 자동 시작과 상주 Agent 한 개를 확인했다.
- **Pixel QA 1.0.12(82)** · 앱 데이터를 보존하고 USB 8796과 Metro로 번들을 다시 로드했다. 새 번들 SHA-256 `3348e63f6ec7f15e857725354cb11154752c684a67aaed80c163cd602df5aeb1`에서 두 Setup 배포 ID와 설치 기능을 대조했다. PC의 변경 전 파일과 서비스·예약 작업, 기존 번들 백업은 사용자 접근을 제한한 `target/refine-live-1225/before`에 있다. 계정이나 관리 권한을 바꾸지 않았다.

**실제 배포 응답과 최종 승인본 · 21:06~21:20 KST**

- 21:06~21:13에 별도 GameDay 설치 작업 `56202f8d`가 진행됐다. 이때 다른 제품 설치가 잠겼다. 완료 후 서버에서 `completed`, `starts=1`을 확인했다. 예약 작업 결과 0, HKCU와 두 실행 파일의 2026.11.9, [검증 지문](../../windows/GameService/GameDayPackage.cs)이 일치했다. 기존 여섯 기록을 유지하고 새 기록 한 건이 추가됐다.
- 다른 제품 잠금이 풀린 뒤에도 Pixel에 `release_changed` 안내와 다운로드만 표시됐다. 공식 배포 API의 `refine+`·`0.0.0`·`release`·`setup` 조회가 기존 Update EXE 299,360바이트와 연결된 주소를 반환했다. [런처 목록](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)은 [파일 확인](../../windows/GameService/Client/RefineSetupParts.cs)에서 두 Setup ID, 빈 설치 원본 버전, 2.4.3과 기존 Update의 주소·크기·ETag 쌍이 모두 일치할 때만 공식 Setup 두 파일을 다시 조회한다. Setup의 주소·크기·ETag를 대조한다. 서비스는 계속 전체 SHA-256과 서명을 확인한다.
- [회귀 검사](../../windows/GameService/Tests/RefineSetupFixture.cs)에서 두 사용권, 기존 업데이트와 다른 제품·버전, 파일 크기·ETag 변경을 대조했다. 등록 검사 34건과 서비스 시험, 공유 코드 검사, 실제 배포 응답을 사용한 두 ID의 HEAD 조회가 통과했다. `target/refine-live-1225/fixed/launcher`의 697개 파일 중 런처 DLL만 바뀌었다. 최종 DLL SHA-256은 `CD375B87A542FA8900B5ECDF7A4AF3E1219B224B125AA84E755DC523948D2534`, Windows 갱신 승인 후 등록 SHA-256은 `DC2E3D9A0ACE44ED2620FA98AADC7C71A546BF9A5514C9E038F42B465FA51499`다. 직전 상태는 `target/refine-live-1225/before-fix`에 보관했다. 기존 네 작업 정의, 보호 기록 7건, 원본 파일 5개와 등록 자격을 대조했다.
- **Pixel 실기** · AppTeam PC가 온라인이고 **Agent → Downloads and installs**에서 **Refine+ · Refine** 한 줄에 2.4.3과 **Install Now**가 활성화됐다. 실행 조건에는 런치모니터 미선택이 표시됐다. Refine 신규 설치기 실행 0회다. 21:20 KST C 드라이브 여유는 29.38 GiB다. 여유 공간 확보를 위한 기존 빌드 압축은 아직 진행하지 않았다.

**다음 실기** · 기존 기록과 단독판을 보존하고 Refine만 보유한 계정과 양쪽 보유 계정을 대조한다. 관리 미승인·사용권 회수 시 설치기 0회, 새 허가 발급 후 설치기 1회, 동일 키 재시도 시 추가 0회와 두 행의 버전을 확인한다. 기존 장비·실행 조건을 유지한다.

### 테스트 다운로드 정리

**2026-12-25 21:28 KST · AppTeam PC** · 사용자 요청으로 Refine+·VIEW·GameDay 테스트 설치 파일을 정리했다. C 드라이브 여유 공간은 29.38 GiB에서 93.85 GiB로 늘었다. `%LOCALAPPDATA%\Uneekor` 아래 `Link\GameDay`와 `LinkGame025\Downloads`에서 완료된 5건의 캐시를 지우고 작업 이력 `.job` 3개를 확인했다. 설치된 게임·서비스·등록은 변경하지 않았다.

검수 폴더 `target/025-live-1223/received`의 패키지 사본과 `target/qa-025`, `target/qa-025-view-check`, `target/refine-setup-qa/package`의 다운로드 파일도 정리했다. 캐시를 포함해 22개 파일 64.47 GiB를 삭제하고 기존 수신 기록과 지문은 유지했다. 다음 [Refine 신규 설치](#refine-통합판-신규-설치)에는 Setup 전체 약 15.43 GiB가 필요하다.

**21:35 KST · GameDay 사본 정리 완료** · 사용자 승인으로 `target/025-gameday-live/before`, `target/025-launcher-inline/replace/before`, `Review025\origin`의 GameDay 설치 파일과 중단된 전송 사본 9개(16.02 GiB)를 삭제했다. 9개 경로 모두 파일이 없음을 확인했다. 두 차례 합계 31개 파일 80.49 GiB를 삭제했고 C 드라이브 여유 공간은 109.75 GiB다. 당시 전송 상태를 이 사본으로 복원하거나 원본과 다시 대조할 수 없다. 21:28:39에 시작된 AIMY 0.1.22.0 다운로드는 유지했다.

### AIMY 다운로드 표시 누락

**2026-12-25 21:40 KST · AppTeam PC** · 런처 작업 기록에서 `aimy-release-setup-0.1.22` 세 건이 각각 348,813,695 · 122,021,709 · 126,184,185바이트를 받은 뒤 `canceled`로 끝났다. 두 건은 일시정지를 거쳤고 설치기 실행은 0회였다. 마지막 기록은 21:35:56이다.

실행 중인 `Build\GameService025`의 DLL은 [Refine 최종 승인본](#refine-통합판-신규-설치)과 일치했다. 정적 웹 488개는 오전 빌드 `target/025-demo-a251225b/web/build`와 모두 같았다. 홈과 설정이 공유하는 `3etzytbxicu9e.js`(SHA-256 `E99E197B1D4A534354FD8B533CE47CF5BCA3BBD5A75B966DC3AF29F3AA9364FB`)의 배포 ID 검사와 제품 매핑에는 GameDay·VIEW·Refine·Refine+만 있다. 이 파일의 상태 처리 코드를 격리 실행하니 네 제품은 통과했지만 AIMY의 수신·일시정지·취소 알림은 모두 무시했다.

**격리 검증** · [현재 웹 작업본](../../../uneekor-launcher-web/src/features/software/lib/link-download.ts)은 AIMY를 인식한다. [격리 화면](../../scripts/game-install/launcher/link-transfer.jsx)에 실제 배포 ID와 수신량을 넣어 홈 **AI 훈련**과 설정 **AIMY**에서 다운로드 중·일시정지됨 모두 3%와 120.34 MiB / 3.29 GiB를 확인했다. 취소 후 진행 표시가 사라졌다.

**21:53 KST · AppTeam PC 반영** · [정적 웹 별도 빌드](#서비스-빌드와-검사)에서 타입 검사와 38개 페이지 생성을 마쳤다. `target/025-demo-b49f2e5a/web/build`와 검수판의 `static` 488개 파일, 오전 빌드와 `static.previous-aimy-b49f2e5a` 488개 파일을 각각 대조했다. 새 `0wj-w50h8_of9.js`(SHA-256 `FDCB14ADB7C912BB1D352152E5E38F07AF4C04F19A4238933CA52A320DA4BE8B`)에서 AIMY 수신·일시정지·재개·취소와 기존 네 제품 수신을 확인했다. 재실행 중 열린 일반판 2.3.4를 정상 종료하고 등록과 일치하는 `Build\GameService025\UneekorLauncher.exe` 3.0.4를 직접 실행했다. 사용자가 AIMY 진행 표시를 확인했다. 상주 Agent와 설치 서비스는 유지했다.

### 기존 설치 상태와 검수 PC 선택

**2026-12-25 16:46~16:48 KST · AppTeam PC 읽기 전용 확인** · [적용본](#서울-dev와-런처-재실행)의 런처·Agent DLL과 등록된 서비스 EXE의 SHA-256이 기록과 일치했다. 서비스는 실행 중이었다. Windows 사용자 등록 경로와 실행 파일 버전, [VIEW·Refine+](../../windows/GameUpdateTrial/GameDayRefinePackage.cs) 및 [GameDay](../../windows/GameService/GameDayPackage.cs)의 실행 파일 4개 지문을 대조했다. 12월 24일 [설치 기록](../../windows/GameService/InstallClaims.cs) 5건은 작업 ID가 각각 달랐고 모두 종료 코드 0, `installed=true`였다. 이번에는 제품 삭제·설치·업데이트를 실행하지 않았다.

| 제품 | 현재 PC에서 확인한 상태 | Link가 허용하는 배포 조합 |
| --- | --- | --- |
| Refine+ | 2.4.3, 기존 성공 1건 | 2.4.2를 보존한 상태에서 2.4.3으로 업데이트 |
| VIEW | 2026.7.30, 기존 성공 3건 | 미설치 → 2026.7.30 |
| GameDay | 2026.11.9, 제거 등록과 두 EXE 일치, 기존 성공 1건 | 미설치 → 2026.11.9 |
| 단독 Refine · AIMY | Refine 2.3.0 등록과 실행 파일 일치, AIMY 등록 없음 | [현재 자동 설치 승인 범위](../../windows/GameUpdateTrial/GameDayRefine.cs) 밖이며 [실제 배포 입력물](#제품별-배포와-실기-요건)이 필요하다. |

**16:53~16:55 KST · 현재 PC에서 재확인** · 등록된 Windows 사용자와 런처 경로, 구성 파일과 서비스 지문이 일치했고 예약 작업 3개가 대기 중이었다. 검수 런처를 일반 권한으로 열었다. Pixel QA는 AppTeam PC가 온라인이고 런처가 열렸음을 표시했지만 [다른 계정의 원격 관리 승인](#다른-계정의-원격-관리-실기)이 필요했다. VIEW 제거 프로그램의 서명이 유효했고, 보관 작업 `fd54c8be`의 수신 기록은 승인된 지문과 1,380,713,424 B를 가리켰다. 제품과 승인 상태는 변경하지 않았다.

**17:03 KST · VIEW 재설치 준비** · 사용자가 이 PC에서 VIEW 검수를 재개하고 원격 관리를 직접 승인하기로 했다. 런처의 **설정 → Uneekor Link** 화면에서 AppTeam PC 연결을 확인했다. 사용자 전용 로컬 `target/025-view-local-1225-1702/`에 VIEW 설치 파일 918개와 VIEW·SubVIEW 설정 698개를 복사했다. 총 1,866,774,657바이트이며 1,616개 파일의 SHA-256이 원본과 일치했다. 사용자 등록 4개를 내보내고 기존 설치 기록 5개의 지문, 수신 파일 정보, 예약 작업 결과와 VIEW 방화벽 규칙 6개를 기록했다. 백업 후 C 드라이브 여유는 17.18 GiB였다. 백업은 로컬에만 보관한다. PC와 Pixel 모두 승인 대기였으며 제품은 제거하지 않았다.

- **VIEW** · [승인 계정과 파일 수신 계정이 다른 실기](#view-재설치와-보관-파일의-계정)를 확인했다. 통과 기준은 설치기 1회, 설치 중 추가 관리자 승인과 게임 시작 0회, 종료 코드 0, 파일·등록·런처·앱의 2026.7.30 일치다.
- **Refine+** · 보관 중인 2.4.2 실행 파일의 버전과 지문은 일치했다. [기존 성공 기록](../../windows/GameService/InstallClaims.cs)이 있으면 [같은 업데이트를 다시 제안하지 않는다](../../windows/GameUpdateTrial/GameDayRefineClient.cs). 구버전 복원만으로 재검수할 수 없다. 기존 보호 기록과 2.4.3을 보존한다.

### VIEW 재설치와 보관 파일의 계정

**2026-12-25 17:06~17:10 KST · AppTeam PC와 Pixel QA** · 사용자 승인 후 런처 B에는 **원격 관리 승인됨**, Pixel의 Owner A에게는 장비 미선택, VIEW 2026.7.30 최신, GameDay 사용권 없음이 표시됐다. [백업](#기존-설치-상태와-검수-pc-선택)과 대조 후 17:08에 서명된 VIEW 제거 프로그램을 열었다. VIEW 폴더와 사용자 제품·제거 등록이 사라지고 Pixel에 **Not installed · 2026.7.30**과 **Install Now**가 표시됐다.

**다른 계정에서 설치 중단** · 17:09:19에 Pixel의 **VIEW Install Now**를 한 번 눌렀다. 작업 `5a5c2000`은 수신 0 / 1,380,713,424 B, 순번 2, `stopped`, `file_corrupt`, 설치기 실행 0회로 끝났다. Pixel에는 **The files failed verification.**이 표시됐다. 기존 보호 기록 5개의 지문과 보관 파일 5개의 길이·수정 시각은 같았다. VIEW 예약 작업의 마지막 실행은 12월 24일 그대로였다.

새 요청과 기존 수신 작업 `fd54c8be`는 PC·버전·설치 파일 주소가 같고 런처 계정이 달랐다. 이전 보관 폴더의 VIEW 수신 작업도 새 계정과 일치하지 않았다. 당시 검수본은 B의 작업 기록에서 A의 파일을 찾지 못하면 `retained_job_mismatch`를 던졌고 다운로드 처리가 이를 `file_corrupt`로 표시했다. 화면 문구만으로 파일 손상을 판정할 수 없었다.

**17:12 KST · 복원 전 확인** · VIEW·SubVIEW 설정 파일 698개가 백업 지문과 일치하고 두 설정 키가 남아 있었다. GameDay 2026.11.9, 단독 Refine 2.3.0, Refine+ 2.4.3의 등록과 실행 파일을 확인했다. 사용자가 B의 임시 승인을 회수하고 런처에 기존 수신 계정 A로 로그인하면 [같은 PC의 새 설치 제안](../api/game-download.md#view-신규-설치-요청)을 확인한다. 설치 요청을 자동 재전송하거나 보호 기록을 삭제하지 않는다. 계정 전환이 어려울 때는 [공식 보관본으로 복원](#최초-승인-한-번과-view-무인-설치)하고 모바일 설치 결과와 구분한다.

**17:15~17:19 KST · 수신 계정 A에서 재설치 통과** · 장비를 선택하지 않은 상태로 Pixel QA에서 VIEW **Not installed · 2026.7.30**과 **Install Now**를 확인했다. 17:16:14에 한 번 눌러 새 작업 `02ca0468`을 접수했다. PC 등록·계정·파일 주소가 기존 수신 작업 `fd54c8be`와 일치했다. 보관한 1,380,713,424바이트를 재사용했고 Pixel에서 파일 검증과 설치 진행을 확인했다. 장비 설정을 건너뛴 뒤 런처 홈의 VIEW 카드에 **2026.7.30 · 설치 완료**, Pixel에 **Up to date · 2026.7.30**이 표시됐다. 게임 실행에는 장비 선택이 필요했다.

- **설치 결과** · 17:16:33.339~17:17:09.846에 `VIEW_Setup_2026.7.30.0.exe` PID 34184가 한 번 실행됐다. 예약 작업과 설치기 종료 코드는 0이었다. 새 보호 기록 `view-2026.7.30.claim.000003`의 작업 ID와 PID가 일치했고 `installed=true`였다. 설치 중 추가 승인 창이나 게임 실행을 관측하지 않았다.
- **서울 DEV 대조** · B의 `5a5c2000`은 허가 0건, 설치기 0회였다. A의 새 작업은 허가 1건, `completed`, 순번 6, 설치기 1회, 버전 2026.7.30이었다. 이 PC의 다른 계정 원격 관리 승인 0건과 17:06 이후 게임 시작 명령 0건을 확인했다.
- **설치 후 확인** · VIEW 제품 등록·제거 등록·실행 파일이 모두 2026.7.30이고 파일 경로·SHA-256·서명이 일치했다. 기존 보호 기록 5개와 수신 기록의 지문, 보관 파일 5개의 길이·수정 시각, VIEW·SubVIEW 설정 698개의 지문이 그대로였다. VIEW 방화벽 규칙 6개의 활성 상태·방향·동작·프로필도 일치했다. 다른 제품과 서비스, 서울 배포본은 교체하지 않았다.

### 계정 전환 후 파일 재사용

**2026-12-25 · 격리 검증 후 [검수본에 적용](#refine-통합판-신규-설치)** · Link `0a56804`와 WPF `4b9c7a0` 기반 작업본이다. 수정 전 A의 수신 기록만 넣은 [서비스 모의 시험](../../windows/GameService/Tests/ServiceTests.cs)에서 B의 VIEW 요청이 순번 2, 수신 0바이트, `stopped / file_corrupt`로 끝나는 현상을 재현했다.

- **파일 선택** · [다운로드 처리](../../windows/GameUpdateTrial/GameDayDownload.cs)는 현재 계정의 사용권과 배포 정보를 확인한 뒤 현재 폴더와 이전 폴더에서 [같은 PC 등록의 완료 파일](../../windows/GameService/Client/RetainedPackage.cs)을 찾는다. 같은 Windows 사용자로 보호된 [작업 기록](../../windows/GameUpdateTrial/GameDayJournal.cs)에서 실제로 수신을 끝낸 `start`만 후보로 쓴다. 설치·업데이트 구분, 버전, 공식 주소, 크기와 ETag가 일치해야 한다. Refine과 Refine+는 2.4 이상 통합판의 같은 파일 쌍일 때만 서로 다른 제품 ID를 허용한다.
- **파일 검증** · 수신 기록과 원래 작업의 연결, 파일별 길이와 SHA-256, 승인 배포의 고정 지문을 대조한다. 새로 받은 파일의 해시도 보호 기록에 보존한다. 파일만 받으면 원본을 읽기 전용으로 다시 검사하고 새 계정에는 별도 작업과 지문만 저장한다. 설치 시에는 [서비스로 복사하면서 해시를 검사](../../windows/GameUpdateTrial/GameDayRefineClient.cs)하고 기존 발행자 검증을 유지한다. 손상된 파일·기록은 `file_corrupt`로 중단한다. 다른 PC나 배포, 미완료 파일은 공유하지 않는다.
- **권한과 작업** · 새 계정은 이전 계정의 작업·요청 키·부분 파일·허가를 이어받지 않는다. 조회로 수신이나 설치가 시작되지 않는다. [원격 관리 승인과 제품 사용권](#권한-판정과-제품-사용권)을 새 요청에서 확인하며 설치 직전 재검사와 해당 작업의 일회 허가가 필요하다. 계정 전환만으로 [자동 설치 허용 범위](#제품별-배포와-실기-요건)가 바뀌지 않는다.

**검증 결과** · [격리 WPF 빌드와 검사](#제품별-모바일-제어)의 `--downloads`에 [계정 전환 시험](../../windows/VerifyLauncherUpdate/SharedDownloads.cs)을 추가했다. GameDay·VIEW·Refine·Refine+·AIMY 각각 신규 설치와 업데이트를 직접 요청하거나 파일만 받은 뒤 재접속해 요청했다. 20개 조합에서 A의 원본과 보호 기록을 보존했고 B의 추가 수신 0회, 새 허가 후 모의 설치 각 1회를 확인했다. 사용권 없음·설치 직전 사용권 회수·관리 승인 회수·이전 허가 재전송·파일 변조·잘림·수신 기록 변경에서는 설치가 시작되지 않았다.

- **조회 중 전환** · [로그인 복구 검사](../../windows/VerifyLauncherUpdate/ProductDownloads.cs)에서 완료 파일 재검사 도중 계정을 바꾸면 원본을 다시 찾지 못하는 경우도 재현했다. 조회 중에는 직전 완료 기록을 보존하고 로그아웃으로 검사가 취소돼도 원본을 정리하지 않는다. 수정한 격리 WPF `target/pilot-343f21e6/Build/Debug/UneekorLauncher.dll`(SHA-256 `800266151A99C6737E83AE62A64DFAA1E0C5214C9559D7E048557C832C266B9C`)로 다운로드 검사를 3회 연속 통과했다.
- **서비스와 Release** · [별도 빌드](../../scripts/game-install/build-launcher-service.ps1)의 `-StageOnly`와 기존 정적 웹 `target/025-demo-a251225b/web/build`를 사용했다. `target/025-service-84b678f1/launcher/UneekorLauncher.dll`의 SHA-256은 `303A2A0ABC82F0AA217B8318E67C4ADD426E1C17ED99AEDCB83A7D64FB466C2D`다. WPF 경고 8,171건, 오류 0건. [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 3.0.4 서비스 지문, 등록 34건, 파이프, 이전 형식 수신 기록과 세 배포의 모의 허가·실패·중복 실행 방지를 확인했다. 대용량 배포본은 메타데이터로 대체했고 바이트 변조 시험에는 격리용 소형 파일을 썼다.
- **회귀** · 로컬 서버의 [관리 승인과 회수](#원격-관리-검증), 다섯 제품의 앱·런처 제어, 수신 32건과 복구 14건, C# 상태 검사 32건과 미리보기 1,605개 시점, 설치 스크립트 120건, API 문서 23건과 정적 파일 18개 검사를 통과했다.

**실기 기준** · 별도 검수 PC의 같은 Windows 사용자로 A의 완료 파일만 준비한다. B로 전환 후 관리 미승인과 사용권 없음에서는 설치기 0회, 승인과 사용권이 유효한 새 요청에서는 원본 본문 수신 0회, 허가·설치기 각 1회, 정확한 설치 버전과 A의 원본 보존을 확인한다. 기존 AppTeam PC와 서울 DEV에는 적용하지 않았다.

### 최초 계획

**2026-12-25 · 새 작업 목표, 구현 전 기준** · Owner가 모바일 Agent의 **다운로드 및 설치**에서 모든 대상 소프트웨어의 다운로드·신규 설치·업데이트를 제어한다. 이전에 통과한 [전송·복구 시험](#재접속과-양방향-제어-모의-검증)만으로 제품별 자동 적용을 완료로 처리하지 않는다.

| 우선순위 | 작업 시작 당시 범위 | 최초 개발과 검증 계획 |
| --- | --- | --- |
| 1. Refine·Refine+ | [런처 배포 선택](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)에서 2.4 이상 통합 설치본을 공유할 수 있다. 현재 [자동 적용 판정](../../windows/GameUpdateTrial/GameDayRefine.cs)은 Refine+ 2.4.2 → 2.4.3 업데이트만 허용한다. | 두 제품 모두 미설치, 단독 Refine 2.3.x만 설치, 통합 2.4.2 설치, 통합 2.4.3 최신을 각각 모의한다. 단독에서 통합으로 전환할 때는 통합 신규 설치 파일이 필요하다. 통합본 업데이트와 구분하고 Refine만 보유한 경우·Plus 보유·둘 다 보유·권한 없음에서 실제 적용 대상과 작업 수를 확인한다. 공용 파일은 한 번만 받고 Refine 권한으로 Plus 실행을 허용하지 않는다. |
| 2. VIEW·GameDay | VIEW 2026.7.30·GameDay 2026.11.9 신규 자동 설치는 검수했다. GameDay의 소형 업데이트 시험은 격리 경로다. | 각 구버전에서 실제 제품 목록을 통한 업데이트 제안·적용·완료와 신규 설치를 각각 검증한다. 자동 실행은 별도 선택과 완료 후 새 실행 조건 조회가 필요하다. |
| 3. AIMY 및 나머지 제품 | AIMY는 원격 실행만 지원했고 당시 [다운로드 목록](../../crates/protocol/src/game_download.rs)에 없었다. | 런처의 전체 소프트웨어 목록과 실제 배포·설치 방식을 대조한다. 누락된 모바일 제어를 연결하고 직접 설치 패키지가 없는 제품은 제공 방식과 필요한 입력물을 명시한다. |

**검증 순서** · [격리 WPF 시험](../../windows/VerifyLauncherUpdate/ProductDownloads.cs)에 미설치·구버전·최신 상태별 실패 재현부터 추가한다. 앱의 [제품별 동작 선택](../../../uneekor-mobileapp/src/data/link/game-install.ts), 서버·SDK·Agent·WPF·설치 서비스의 허가와 결과까지 대조한다. 파일만 받는 `start`, 신규 설치 `setup`, 업데이트 `update`를 분리한다. 설치·업데이트 요청은 전송부터 설치 버전 확인까지 모바일에서 마쳐야 한다. 동작 이름과 실제 설치 파일 종류가 다르면 전환 이유를 남긴다.

- 장비 없는 PC의 활성 사용권으로 시작한다. 수신 중 양방향 일시정지·재개·취소, 재접속, 진행률·바이트 동기화, 중복 방지와 설치 직전 허가 회수를 확인한다. 취소·권한 회수 시 설치기 0회, 정상 설치·업데이트는 1회, 최신 버전은 재요청 0회다. PC 파일·등록·앱과 런처의 완료 버전을 대조한다.
- 기존 PC의 게임·등록·파일은 보존한다. 제거 후 상태는 임시 폴더와 격리된 등록 정보로 재현한다. 실제 설치기나 별도 PC가 필요한 이유와 런치모니터가 필요한 실행 실기를 구분한다. 정식 회사 서명과 배포는 작업에서 제외한다. 승인된 배포본이 없는 조합은 시험용 자료로 개발·검증하고 실제 실행 허가를 확대하지 않는다.

## 재접속과 양방향 제어 모의 검증

**2026-12-25 · 로컬 작업본, 배포 전** · Link `0a56804`, 앱 `fc1c111d`, WPF `4b9c7a0`, 웹 `4acc1ed48` 기반의 미커밋 변경을 포함한다. 런치모니터 연결과 확장 화면 두 대를 가정했다. 임시 계정·DB와 로컬 서버를 사용했다. 기존 AppTeam PC의 설치·등록·설정, Pixel과 서울 DEV는 변경하지 않았다.

| 시험 | 확인 결과 |
| --- | --- |
| 앱과 런처 홈·설정(`scripts/game-install/verify-transfer-sync.mjs`) | GameDay·Refine+는 4 GiB와 5 GiB, VIEW는 50%와 75%에서 양쪽 수치를 대조했다. PC 정지 → 홈 다시 열기 → 앱 재개, 앱 정지 → 설정 재개를 거쳤다. 앱 연결이 끊긴 사이 PC 수신도 중단했다. 재접속하면 같은 ID·순번·바이트·퍼센트를 복원하고 사용자가 누른 뒤에만 재개했다. 세 제품 모두 수신 중 PC 취소와 파일 검증 중 앱 취소에서 설치 허가 0건이었다. |
| 설치 후 실행(`scripts/game-install/verify-install-play.mjs`) | GameDay 2026.11.9·VIEW 2026.7.30 신규 설치와 Refine+ 2.4.3 업데이트에 실제 앱의 통신·화면 코드와 네이티브 뷰 대역, Rust 서버, 격리 WPF의 실행 판정을 사용했다. 확인을 두 번 눌러도 제품별 요청·허가는 각 1건이었다. 다른 게임이 실행 가능해도 선택한 제품의 완료·버전 일치 후 재조회했다. 시작 명령·모의 프로세스·웹 알림 각 1건과 해당 제품의 실행 결과를 확인했다. |
| [구독 단절](../../scripts/wpf-pilot/check_starts.py) | 세 제품 각각 `installing`에서 이전 GET 응답을 보류하고 앱 소켓을 끊었다. 재연결 후 자동 GET으로 같은 ID의 `checking`과 실행 취소 안내를 복원했다. 뒤늦은 응답이 단계를 되돌리지 않았다. 설치는 대상 버전으로 1회 완료됐고 추가 설치·시작 명령·웹 알림은 각각 0건이었다. |
| [서버와 앱 제어](../api/game-download.md#전송-제어와-재접속) | 이전 버튼이 새 작업을 취소하거나 최신 순번으로 제어하지 않도록 수정했다. 다른 ID의 응답·수신량 감소·설치 단계 역행과 다른 키로 기존 GameDay 작업의 자동 실행을 예약하는 경우를 차단했다. GameDay·VIEW·Refine+에서 허가 후 제어 요청이 PC로 전달된 횟수는 0건이었다. |
| [권한과 재시작](../../scripts/game-install/verify-management.mjs) | 두 PC의 권한 분리, 취소·계정 변경·승인 회수, 재승인·Agent 재접속·서버 재시작 후에도 이전 설치 요청을 되살리지 않는 것을 확인했다. |
| [Android와 격리 WPF](#android-버튼과-전용-프로그램) | 별도 API 31 에뮬레이터에서 실제 앱 화면과 현재 런처 웹을 사용했다. 설정 꺼짐, 일시정지 후 복귀, 재개·취소, 손상 파일 차단과 절전 중 완료, 앱 재시작 뒤 같은 결과를 확인했다. |
| 신규 설치 시험(`scripts/game-install/launcher-install.mjs`) | `run-link-trial.ps1 -LauncherInstall setup`에서 약관·사용권·구성 요소·방화벽·설치 폴더 권한을 전송 전에 각각 구분했다. 설치 허가 전 취소·창 종료·Agent 교체·단말 승인 회수·손상 파일은 적용 0회였다. 등록 도중 종료 시 한 번 복구했고 정상 완료 뒤 재접속·재요청해도 설치를 반복하지 않았다. |

**재현** · [격리 빌드](../../scripts/wpf-pilot/Build.ps1)의 `-GameUpdateTrial`은 서비스용 프로젝트와 같은 공통 파이프·다운로드 소스를 임시 복사본에 반영하고 컴파일할 파일을 대조한다. 서비스는 등록하지 않는다. 인접 앱·웹 의존성과 로컬 시험용 OpenSSL·Caddy·Chromium이 필요하다. Chromium 경로는 `LINK_TEST_CHROMIUM`으로 지정할 수 있다.

```powershell
cargo build --workspace --locked
$build = .\scripts\wpf-pilot\Build.ps1 -Configuration Debug -GameUpdateTrial
$wpf = Split-Path -Parent $build[-1].Path
python -B scripts/wpf-pilot/check_starts.py $wpf --install-play --sync
node scripts/game-install/verify-refine.mjs
node scripts/game-install/verify-refine.mjs --view
node scripts/game-install/verify-refine.mjs --gameday
node scripts/game-install/verify-refine.mjs --view --gameday
node scripts/game-install/verify-management.mjs
```

**세 제품 검증본** · `target/pilot-e972c7e9/Build/Debug/UneekorLauncher.dll` SHA-256 `1DE6C301701ACC0E2E773026C3A00493AF87E189C3470A4AF8216CAF77B25648`와 [다섯 제품 검증본](#제품별-모바일-제어)에서 정상 완료와 구독 단절 6건, 실행 조건 112건, Link 목록 켬·끔에서 수동 설치 각 108건, 세션·로그인·창 복귀 검사를 통과했다. 실제 설치기와 게임 프로세스는 실행하지 않았다.

**이전 GameDay 검증본** · `target/pilot-a6e212f7/Build/Debug/UneekorLauncher.dll` SHA-256 `32FA47C8118A1ACDB6248C49160370647A45B677A90722B8DDD6772931891120`. 실행 조건 112건, Link 목록 켬·끔에서 수동 설치 각 108건, 세션·로그인·창 복귀 검사를 통과했다.

- **신규 설치 연동** · `target/pilot-441ce27a/Build/Debug/UneekorLauncher.dll` SHA-256 `4BFD449ECFF5EF05A244085D29C83960F7121D6EF90F83DF81C3257C2578B301`. `target/025-install-flow/setup-c35bc8eb-52f8-4bbb-94b0-03355c724c78.json`에서 모의 설치 1회와 완료 버전 2026.11.9, PC·앱 양쪽의 파일 41개 일치, 실제 배포처 요청 0건을 확인했다.
- **PC와 서비스** · `VerifyLauncherUpdate --downloads`에서 사용권 54건, 네 제품의 다운로드·제어·저널 복구와 계정 전환, VIEW·Refine+의 캐시·취소·거절·회수·버전 불일치·종료·유실을 확인했다. [서비스 모의 시험](../../windows/GameService/Tests)에서 세 제품의 정상 설치, 허가 거절, 허가 유실, 공간 부족과 기존 파일 보존을 확인했다. `verify-launcher-update.ps1 -SetupTrial`에서 업데이트·복구 42건, 모의 신규 설치 14건, WPF 신규 설치·복구 25건을 통과했다. 기록은 `target/025-launcher-update/run-2cb9aa588b2b4161b44288daa89b2336`에 있다.
- **회귀 검사** · Rust 117건, 게임 설치 스크립트 120건, 앱 Link·PC·Agent 152건, 런처 웹 홈·소프트웨어 546건, 다국어 제품 표시 144행, API 문서 23건을 통과했다. C#·JavaScript 모의 상태 1,605건, SDK와 앱 타입, 앱 변경 소스 린트·서식도 확인했다. 실제 게임 데이터나 서명본을 새로 요청하지 않았다.

## Link Owner와 런처 계정 분리

**2026-12-25 KST · 서울 DEV 및 AppTeam PC 검수본** · 매장 관리자 A가 여러 타석의 PC를 관리할 때 각 타석에는 B·C 등 서로 다른 계정의 제품 사용권이 있을 수 있다. 가정에서도 같은 기준을 적용한다. 한 PC의 승인을 다른 타석에 쓰거나 관리자의 라이선스로 다른 계정의 게임을 설치할 수 없다.

### 설정과 원복

026을 적용한 서버는 [관리자 웹](026-permissions.md#저장-구조와-호출-순서)에서 계정 일치를 저장한다. 026 적용 전에는 기존 `shared-pc`의 기능별 설정을 유지하고 **서버 프로세스**의 `LINK_MANAGEMENT_POLICY`만 정한 뒤 재시작한다. PowerShell에서 격리 서버 실행 전에 `$env:LINK_MANAGEMENT_POLICY = 'ApprovedOwner'`로 설정한다. 원복할 때는 `$env:LINK_MANAGEMENT_POLICY = 'StrictAccountMatch'`로 바꾸고 같은 DB로 재시작한다. 앱·Agent·WPF를 바꾸거나 등록을 초기화할 필요가 없다.

| 서버 값 | 같은 계정 Owner | 다른 계정 Owner |
| --- | --- | --- |
| `StrictAccountMatch`, 미설정, 오타, 미지원 값 | 기존 단말·등록 검사 후 허용 | 저장된 승인도 비활성화한다. PC에서 회수는 가능하다. |
| `ApprovedOwner` | 추가 승인 없음 | 해당 PC의 현재 런처 계정으로 명시적으로 승인한 경우에만 허용 |
| `VerifiedOwner` | 현재는 계정 일치 정책 적용 | 미지원으로 차단한다. PC 확인만으로 이메일 인증을 대체할 수 없다. |

원복하면 다른 계정의 새 요청·전송 갱신·최종 설치 허가를 막는다. `ApprovedOwner`를 다시 적용하면 회수하지 않은 승인만 유효하다. 모바일의 요청 본문·헤더나 웹 설정으로 정책을 정할 수 없다.

### 등록과 회수

1. 새 PC는 기존 QR 신청과 PC의 **Owner로 등록**을 마친다. 이미 등록한 PC는 기존 등록을 사용한다. 등록된 제어 단말과 PC별 Owner 역할을 확인한다. Member에게 관리 권한을 추가하지 않는다.
2. 다른 계정에는 PC의 **Settings → Uneekor Link**에서 마스킹된 Owner와 관리 범위를 보여 준다. 사용자가 **원격 관리 승인**을 선택해야 권한이 생긴다. 이전 QR·등록 기록만으로 승인을 추론하지 않는다. [설정 화면 계약](../integration/launcher.md#025-원격-관리-승인)은 현재 표시한 PC, 화면과 네이티브 로그인 세대에 묶는다.
3. [저장소](../../crates/server/src/store/management.rs)는 등록 PC ID·Owner·PC별 런처 계정 태그·승인 수단을 키로 별도 승인 ID를 저장한다. 기존 등록과 QR 흐름, 설치 기록을 유지하며 `game_downloads`에 원래 승인 ID를 담는 선택 열을 추가한다. 로그인 세대는 새로 발급해도 같은 계정의 승인 기록은 유지한다. B에서 C로 바꾸면 C의 승인을 검사하고 B로 돌아오면 유효한 B의 승인을 쓴다.
4. **승인 회수**는 현재 조합의 승인을 삭제한다. 다시 승인하면 새 ID를 발급한다. 등록 해제 시 해당 PC의 모든 승인과 마지막 계정 태그를 함께 삭제한다. 단말 회수는 그 단말의 요청과 그 단말에서 시작한 작업의 권한을 무효화한다. 다른 PC의 승인은 유지한다.

### 권한 판정과 제품 사용권

- [정책과 승인 발급](../../crates/server/src/shared_pc/management.rs)에서 `Policy::authorize`가 Owner와 승인 근거를 판단한다. `confirm`은 등록 PC 자격과 최신 WPF 로그인을 확인해 `pc_confirmation`만 발급한다. 커머셜 대상 제한을 도입하면 정책에서 적용 대상을 선택한다. 향후 OTP는 서버가 런처 계정의 **인증된 이메일**을 확인하고 최초 1회 검증을 완료한 뒤 같은 조합에 별도 인증 수단으로 저장한다. `VerifiedOwner`는 이 근거만 읽도록 추가한다. 휴대폰 추가 등록 OTP와 독립적이다. 이번 변경에는 메일 발송·인증 성공 처리·임시 코드가 없다.
- [서버 다운로드](../../crates/server/src/shared_pc/game_download.rs)와 창 열기·정상 종료는 같은 정책을 쓴다. `start`·`setup`·`update`·`pause`·`resume`·`cancel`과 목록·진행 조회에 적용한다. [앱](../integration/mobile.md#025-원격-관리-상태)은 승인 상태와 화면 갱신용 값만 추가로 받는다. 로그인 UID·토큰·구매 정보·PC 전용 승인 데이터는 전달하지 않는다.
- [WPF 권한 검사](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/RemoteManagement.cs)는 실제 로그인과 등록 PC, 창 인스턴스, 현재 로그인 세대, 서버 허가를 실행 직전에 대조한다. [제품 판정](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/DownloadLicenses.cs)은 런처 계정의 조회 결과 중 현재 PC의 `machine_code`와 일치하는 활성·유효 라이선스만 사용한다. [수동 설치의 장비 연결 요건](#런처-수동-설치와-link-원격-설치-분리), Link의 별도 장비 정책, 점유·잠금 검사와 게임 실행 요건은 유지한다. 타 계정으로 실행 조건 조회와 게임 시작·설치 후 실행은 허용하지 않는다.
- [전송 감시](../../../uneekor-launcher/UneekorLauncher/Link/GameUpdates/ManagementLease.cs)는 진행 중인 작업과 최초 단말·승인 ID를 재검사한다. 로그인 종료나 거절이면 허가 전 작업을 중단한다. 통신이 끊기면 최대 15초 후 수신을 중단하고 복구 정보를 저장한다. 단순 조회는 재개가 아니다. 설치 전에는 서버가 최초 작업·로그인·단말·승인과 취소 기록을 대조하고 WPF가 사용권과 실행 조건을 재검사한다. 최종 허가를 먼저 기록해 설치기를 한 번만 시작한다. 이미 허가한 설치는 강제 종료·재시도하지 않고 결과를 확인한다.
- [관리 채널](../api/websocket.md#원격-관리-채널)은 v6·v7에서 `Link-Management: 1`을 양쪽이 협상한다. 관리 이력이 없는 구버전 PC는 019 창 제어 범위와 다운로드의 `requester_tag` 대조를 유지한다. 한 번 관리 로그인을 보고한 PC의 구버전 복귀, 지원하지 않는 협상, v4·v5에서의 관리 헤더와 중복 헤더는 열기·종료와 다운로드 권한을 주지 않는다. 구버전 사용으로 승인을 우회할 수 없다. 동일 빌드에서 정책만 원복하는 것이 안전하다.

### 025 상주 Agent

런처를 닫은 뒤에도 명령을 받을 프로세스가 필요하다. 기본 동반 Agent는 런처를 따라 종료된다. 설치 서비스는 대화형 사용자 세션과 분리돼 있고 PC 자격이나 모바일 명령을 처리하지 않는다. 검수 PC는 [상주 설정 스크립트](../../scripts/game-install/set-resident-agent.ps1)로 일반 Windows 사용자 세션에서 실행할 Agent를 지정한다.

1. 기존 서울 DEV 프로필에 활성 PC 자격과 `AllowLaunch=true`가 있어야 한다. 일반 사용자로 `-Action Status`를 확인한다. 활성 전송·설치가 없고 런처가 닫힌 상태에서 `-Action Enable`을 사용한다. HKCU의 `Run`에 `Uneekor Link 025` 한 항목을 두고 검수 빌드의 Agent 경로, `--resident`, 런처 EXE와 DLL의 SHA-256을 고정한다. 사용자 로그인 시 시작한다. 로그인 전에는 연결되지 않는다.
2. [시작과 인계](../../windows/GameService/Client/GameAgent.cs)는 기존 설정과 PC 자격을 읽고 기존 설치와 같은 잠금을 사용한다. 기존 감시 도구와 시작프로그램을 유지한다. 같은 세션의 상주 프로세스가 준비되면 WPF는 동반 Agent를 추가로 띄우지 않는다. 실행 중 설정 해제도 감지한다.
3. 서버는 마지막으로 확인한 런처 계정과 **현재** 승인·정책을 검사한다. 명시적 로그아웃은 마지막 계정을 지운다. [Agent](../../windows/Agent/LauncherTarget.cs)는 실행 직전 허용 설정과 파일 지문, 설치·타 세션 혼동·중복 실행·잠금·점유를 확인한다. 창 파이프가 먼저 준비되면 로그인 복원까지 상태만 조회한다. 실제 계정이 다르거나 기한이 끝나면 성공으로 보고하지 않는다. 이미 보낸 열기 명령을 재전송하지 않는다.
4. 끄거나 빌드를 교체할 때는 정상 종료 후 `-Action Disable`을 실행한다. 기존 감시 도구가 설치된 Agent를 다시 시작하는지 확인한다. 새 검수본은 등록 지문을 검증하고 다시 활성화한다. PC를 해제하거나 `pc.dpapi`를 교체하지 않는다.

### 원격 관리 검증

[로컬 TLS 준비](../legacy.md#pc-공유-wpf와-webview2-검증)와 Node 24, 모의 계정 및 임시 SQLite를 사용한다. [통합 검사](../../scripts/game-install/verify-management.mjs)는 격리 서버를 `ApprovedOwner`로 시작하고 같은 DB로 정책을 전환한다. Windows에서 `--windows-agent`를 추가하면 실제 Agent와 모의 런처 사이의 QR, 설정·명령 파이프와 WPF 권한 검사도 실행한다.

```powershell
cargo build --workspace --locked
cargo test --workspace --locked
node scripts/game-install/verify-management.mjs
node scripts/smoke-account.mjs --shared-pc --game-start

# Windows Agent와 모의 런처를 함께 검사할 때
$artifacts = 'target/025-approval-agent'
dotnet build windows/Agent/UneekorLinkAgent.csproj --artifacts-path $artifacts -p:NuGetAudit=false
dotnet build windows/Verify/VerifyShared.csproj --artifacts-path $artifacts -p:NuGetAudit=false
$env:LINK_TEST_ARTIFACTS = (Resolve-Path $artifacts).Path
node scripts/game-install/verify-management.mjs --windows-agent
node scripts/smoke-account.mjs --shared-agent --game-start
```

| 요청한 회귀 시나리오 | 격리 결과 |
| --- | --- |
| 1~3 동일 계정과 다른 계정의 승인 전후 | 기존 QR·동일 계정 허용, 다른 계정의 승인 전 차단과 승인 후 조회·수신·설치, 창 열기·종료, 일시정지·재개·취소를 확인했다. |
| 4~6 여러 PC, 다른 PC의 승인, Member·미등록 단말 | Rust에서 한 Owner와 12대의 모든 조합을 대조했다. 실제 서버와 SDK로 두 PC의 독립 승인, 잘못된 PC·로그인·단말과 Member 차단을 확인했다. |
| 7 라이선스 | [WPF 격리 검사](#네-제품-다운로드-검증)에서 없음·만료·회수·타 PC를 포함한 사용권과 실행 제한 54건을 확인했다. |
| 8~10 로그인 변경·복귀, 전송 중 변경·회수, 최종 허가 경쟁 | [WPF 수신](../../windows/VerifyLauncherUpdate/ManagementChecks.cs)과 [VIEW·Refine+ 모의 설치](../../windows/VerifyLauncherUpdate/RefineChecks.cs)에서 로그인 종료·통신 만료·회수 시 중단, 허가 전 회수 시 실행 0회와 정상 허가 1회를 확인했다. 재승인해도 이전 작업의 허가는 복원되지 않았다. |
| 11~12 설정 원복과 승인 기록 보존 | 동일 DB에서 엄격 정책·미설정·오타·미지원 값으로 바꿔 타 계정 거절과 기존 승인 비활성 상태를 확인했다. 다시 승인 정책으로 바꾸면 유효한 승인은 유지됐다. |

**2026-12-25 로컬 결과** · Rust 작업공간 116건, SDK 타입, v4~v7 모의 연동, 웹 26건·타입·린트, 모바일 71건·타입, API 문서 23건을 확인했다. 인메모리 DB로 [이전 스키마 전환](../../crates/server/src/store/game_download.rs)을 재현해 PC ID·Owner·기존 작업 키가 보존되고 계정 간 승인이 생기지 않는 것을 확인했다. 모바일은 승인 회수 시 이전 목록과 요청을 비우고 설치를 재전송하지 않았다. 모바일 변경 파일 린트에는 기존 axios 경고 1건이 남았다. [격리 Debug](#네-제품-다운로드-검증) `target/pilot-5e14d311/Build/Debug`의 WPF DLL SHA-256은 `9EBD37292B0667D172B37835EB0ED2ABF82CD1E996F632484D35E2548F2D1D3B`이다. 게임 실행 조건 96건, 장비 관련 수동 설치 108건씩 두 모드를 확인했다.

`target/025-demo-653787e8/web/build`의 정적 화면 38개로 [서비스 빌드](../../scripts/game-install/build-launcher-service.ps1)에 `-StageOnly`를 사용했다. `target/025-service-218832b5/launcher`의 WPF DLL은 `3A35C298E03AC9E7101DDDCBF6D0C4BA317C4326153A23BDC72FF969BA1B2216`, Agent DLL은 `45FA3D13FC920D8C21498849C9DDA4DE842629DB2CE0C5E755ACCCCC7F3483F6`이다. WPF 경고 8,173건, 오류 0건. [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 등록 34건, WPF 3.0.4 지문·파이프, 세 제품의 모의 허가와 중복 실행 방지를 확인했다.

위 두 빌드는 배포 전 격리 시험본이다. 실제 반영본은 아래 지문으로 구분한다.

### 서울 DEV와 런처 재실행

**2026-12-25 KST** · Link `0a56804`, WPF `4b9c7a0`, 웹 `4acc1ed48`, 앱 `fc1c111d`와 각 저장소의 미커밋·미추적 파일을 포함한다. 운영 서버, 기존 등록·Owner와 설치 게임은 변경하지 않았다.

**리뷰 후 변경**

- 서버에서 미지원 협상과 구버전 복귀를 통한 권한 우회를 차단했다. Member와 승인받은 다른 계정의 게임 실행 권한은 확대하지 않았다. 승인·회수 때 화면 갱신 값을 바꾸고 회수 시 감시 중인 전송에 즉시 거절을 보낸다. 통신 단절 시 기존 만료 한도 15초를 유지한다.
- WPF는 협상 후 관리 허가가 빠진 요청을 거절한다. 사용권 응답 뒤에도 로그인·토큰과 대상 PC가 유효한지 확인한다. 계정 전환 시 작업을 중단하면서 다른 계정의 파일과 지난 설치 기록을 지우던 경로를 수정했다. 같은 계정으로 돌아와도 자동 재개·설치하지 않는다.
- 앱은 계정·PC·단말·권한이 바뀌면 이전 종료 확인을 닫는다. 실행할 수 없는 GameDay 제안을 홈과 채팅에서 숨긴다. 재기동 중 로그인 정보가 늦게 도착할 때 다른 계정이라고 단정하지 않는다. 기존 웹의 승인·회수 화면은 빌드와 설정 브리지, 마스킹과 온라인 조건을 확인했다.

**격리 시험** · Rust 116건, SDK 타입, v4~v7 모의 연결, 기존 12개 시나리오, WPF 사용권 54건과 네 제품의 설치·업데이트 대상, 재사용·ETag·중단 복구, 일시정지·재개·취소, 허가 전 회수·계정 변경·라이선스 실패와 중복 실행 억제를 확인했다. 모의 설치 서비스는 등록 34건과 세 제품의 성공·거절·공간 부족·결과 불명 등을 확인했다. 웹 관련 499건, 모바일 121건, 두 클라이언트의 타입과 변경 범위 린트, API 문서 23건과 정적 파일 18개 검사를 통과했다.

위 격리 빌드에서 실제 런처와 게임을 모두 닫고 잠금을 해제한 Windows 검수 세션에 한해 `node scripts/game-install/verify-management.mjs --windows-agent --cold-launch`를 실행한다. 실제 Windows Agent와 별도 QR로 등록한 **모의 런처**에서 다른 계정 승인, 정상 프로세스 종료, 온라인 유지, 새 프로세스 실행과 로그인 지연, 기존 승인 확인, 회수 뒤 열기·종료·다운로드 차단까지 통과했다. 실계정 B·C는 사용하지 않았다. `python scripts/wpf-pilot/check_shared.py --game-service`로 025 Release x64의 실제 컴파일 경로와 파이프·직렬화·업데이트 계약을 대조했다. 기본 비교는 일반판 복사본을 대상으로 하며 025의 별도 파이프·다운로드 소스와 차이가 있다.

**배포와 복구** · 11:12 서울 DEV의 고정 SSH 호스트 키, 실행 경로·기존 지문, 유휴 상태와 대상 등록을 확인했다. `/root/link025-owner-tfc60pv9`에 실행 파일·설정과 프록시·서비스 설정을 `before`로, SQLite 4개를 온라인과 정지 후 각각 `online`·`final`로 백업했다. 전체 무결성과 외래 키 검사를 통과했다. 기존 025 다운로드 설정을 유지하고 [정책 파일](../../deploy/shared/025-management.conf)을 `link-shared.service.d`에 추가했다. [공유 경로](../../deploy/shared/routes.caddy)에 관리 요청을 열었다. Caddy 검증 후 두 서비스를 기동했고 HTTPS 확인까지 1.868초가 걸렸다. 외부 상태 204, 무인증 관리 요청 401, 등록 발급·격리 설치 경로 404를 확인했다.

| 대상 | 교체 전 → 적용본 SHA-256 |
| --- | --- |
| 서울 `link-server-download-dev-025` | `3e3cf1e270be7378bdf15580654be1da425220b75dbd5ebbbd54915a661fab6c` → `6d97379d508ced590658ee0341cf8974cd086962bcaa60e0bf8f9eff926471f4` |
| Caddyfile | `e19aab0af17c1a492e384cde6e7f938639ee433b22dc4aebd6cf2d2e7c0fee9d` → `bfd9ad616f03af449932e6e432e2f0d99ec27ea5ed152326f6d58cecf232505d` |
| WPF 3.0.4 DLL | `B799E7D31A9C205257763457AA34E763A767C449CF71D4EE94D7CDD7079F5AFD` → `BA3CE38395CFAFAA71B6A37B9CFD6D98FB517C1DC4A0CE3435F2E3F01A211B76` |
| 025 Agent DLL | `26ED922B8F26FB480CBA66868E76EDADFE056D3A8190D222555C573398437559` → `EDA977175DF936A43E0E6DDC7D0BF2747BBE7CBF2DC4C1841D6CAC220ED0510A` |
| 런처 웹 26.12.3 `settings/link/index.html` | `7651CACCD49E54470010DE70932C8B5924226DE46027754ABE6A08E61318868C` → `E48B46D049FD479C56F96EF343D4DBDBF5AC2EA451214D3432F4B884DFEA1EE1` |
| 설치 서비스 등록 파일 | `5B96B7DB497EF22913A85DB7669B26568EC5E18284613491F9558721828DAA12` → `E33D921AB9702B5779AD642D22D3010F883868D7B42E67B83B4F16B3BCD36161` |
| Pixel QA `com.uneekor.app.linkqa` 1.0.12 (82) APK | `1D84F59F5B8DE7AF889730E7D41A74FF2173464136761C5A8CBFD4894910953F` → `0F2EBF7908D42D12E59A0C100F3544E734D85091CF1093514CB202E40BE8417C` |
| Pixel 개발 번들 | `C9F34934369DF3298B5E77EF4E79D2E4EE87211D6077A370728833A21928C336` → `3BD6E7305DE6185517C01F3BE2F3E314AD90FDB167B870B9220528B88F79C588` |

- **PC와 단말** · 접근을 제한한 로컬 `target/025-owner-1225/before`에 기존 런처, 사용자 설정, 서비스와 작업 XML 3개, 시작프로그램, 자격·저널, 파일 목록과 Pixel APK·개발 번들을 백업했다. 대용량 파일은 원위치에 보존했다. `target/025-demo-a251225b/web/build`의 38개 화면으로 `target/025-service-cde8de42/launcher`를 별도 빌드했다. WPF 경고 8,173건, 오류 0건이다. 기존 `Build\GameService025`에서 두 DLL과 정적 웹만 교체했다. 새 지문 등록 전에 한 번 받은 `409 registration_changed`는 등록 갱신 후 해소됐다. 배치 파일 697개와 웹 488개를 대조했다. 서비스 실행 파일 `F4B19F0FC2A9FA55FD95D38E24A0B77EF839F68EF54B97055DBD4A8D4CC252BC`는 그대로다. Pixel은 서울 QA 전용 arm64 Debug를 데이터 유지 설치하고 USB 역방향 연결로 로컬 Metro 8796의 번들을 다시 로드했다. [번들 검사](../../scripts/game-install/check-install-client.mjs)로 권한 안내와 설치 계약을 확인했다.
- **서버 복구** · 정책만 바꿀 때는 명령·전송·설치가 없는지 확인하고 SQLite와 설정을 백업한다. `025-management.conf` 값만 바꾸고 systemd 설정을 다시 읽어 `link-shared`만 재시작한다. 코드 장애 시 전환 직전의 최신 DB를 따로 보존하고 최초 백업 `before`의 서버·설정·프록시를 각각 기존 경로·권한으로 되돌린다. 지문·Caddy 검증, 기동과 상태·재접속을 확인한다. 이전 DB로 최근 명령·승인·설치 결과를 덮어쓰지 않는다. 이전 실행 파일 복귀는 별도 장애 복구이며 관리 정책 원복은 새 버전에서 한다.
- **PC 복구** · 전송·설치가 끝나면 정상 종료하고 상주 설정을 해제한다. `before/GameService025`의 두 DLL과 직전 정적 웹만 복원한 뒤 [등록 갱신 절차](#승인본-갱신과-복구)에 현재 등록 지문을 사용한다. 기존 서비스 기록이나 등록 파일을 수동으로 덮어쓰지 않는다. 원래 감시 도구, 시작프로그램과 단일 Agent, PC ID와 단말 연결을 대조한다. Pixel은 동일 서명 APK를 유지 설치하고 호환되는 개발 번들을 함께 복원한다. 앱 데이터는 지우지 않는다.

**실기 결과** · 기존 Owner A, 런처 A, AppTeam PC `dc489378`, Pixel의 등록된 단말을 사용했다. 각 행에서 Pixel의 종료 확인 → WPF 프로세스 소멸 → 온라인·종료됨 → **Show** → 새 PID와 표시 성공을 서버 이력과 대조했다.

| 종료 → 재실행 KST | 서버 명령 앞 8자리 | 확인 결과 |
| --- | --- | --- |
| 11:21:03 → 11:23:21 | `93225708` → `be15a331` | ApprovedOwner. 상주 Agent PID 14528 유지, 새 WPF PID 10404. 첫 재실행의 임시 계정 오표시는 앱 수정 후 재검증했다. |
| 11:24:27 → 11:29:15 | `2fa8bc4e` → `adefcc7b` | 종료 후 StrictAccountMatch로 전환했다. 상주 설정을 끄자 기존 Agent 10748이 복귀했다. 다시 켜니 025 Agent 12144만 남고 중복 시작 요청은 정상 종료됐다. 새 WPF PID 25196. |
| 11:29:52 → 11:32:04 | `e5c6d7fb` → `30b3c3d5` | StrictAccountMatch에서 종료하고 ApprovedOwner 복원 후 열었다. 새 WPF PID 6596과 같은 Agent 12144, 감시 도구 15052를 확인했다. |

- 정책 전환 백업은 순서대로 `/root/link025-policy-exzi1zsr`, `/root/link025-policy-w_t49z5f`다. 각 전환 전후 명령·요청 키 700건과 705건을 보존했다. 이때는 다른 계정 승인 0건이었다. 유효한 승인을 둔 전환은 아래 [B 계정 실기](#다른-계정의-원격-관리-실기)에서 확인했다.
- 11:32 대조 시 원래 등록 1대, 단말 2개, 선택 PC 1건, 등록별 설치 정보 3건, 명령·요청 키 각 692건이 유지됐다. 이후 종료·열기 6건 모두 성공했다. 제품 조회는 기동 중 5건이 `interrupted`, 7건이 `software_checked`였다. 이전 조회는 실행에 사용하지 않았다. 각 기동 뒤 최신 조회는 성공했다. 최종 명령 710건 중 신규 게임 실행 0건, 기존 다운로드 23건과 누적 설치기 시작 5회는 그대로다.
- WPF 설정에 AppTeam PC·연결됨·마스킹된 Link Owner가 보이고 같은 계정에서 승인·회수 버튼이 숨겨졌다. 웹과 Pixel에 GameDay 2026.11.9, VIEW 2026.7.30, Refine+ 2.4.3이 일치했다. 장비 미연결로 실행은 차단됐다. PC 자격·Agent 설정과 기존 시작프로그램, 서비스의 나머지 12개 파일, 예약 작업 3개가 동일했다. 저널은 다시 저장됐지만 보호된 내용 16건이 백업과 일치했다. 체크포인트 3개는 해시가 같고 `.part` 5개 합계 25,634,696,348바이트는 크기와 수정 시각이 일치했다.

### 다른 계정의 원격 관리 실기

**2026-12-25 KST · 서울 DEV, AppTeam PC와 Pixel** · 기존 등록 `dc489378`과 제어 단말의 Owner A를 유지했다. 사용자가 런처에 B로 로그인했다. 신규 등록·QR 생성과 장비 설정은 하지 않았다. 승인 전 설정과 SQLite 4개를 `/root/link025-review-b-33owils_`에 백업하고 무결성·외래 키와 등록 상태를 확인했다.

| 실제 조작 | 런처와 Pixel에서 확인한 결과 |
| --- | --- |
| 승인 전 | 서버에 다른 계정 로그인과 승인 0건을 확인했다. PC는 온라인이고 모바일 열기·종료는 비활성 상태였다. PC 설정에서 명시적으로 승인하라는 안내가 보였다. |
| 11:49:24 PC에서 승인 | PC의 마스킹된 Owner와 권한 범위를 대조하고 **원격 관리 승인**을 눌렀다. `pc_confirmation` 1건이 A·해당 PC·B에 저장됐다. 런처에 **원격 관리 승인됨**과 **승인 회수**가 표시되고 Pixel에서 열기·종료·제품 조회가 활성화됐다. |
| 장비 미선택 상태의 제품 목록 | A에게 사용권이 있던 GameDay는 B에서 **No license**로 표시됐다. VIEW 2026.7.30과 Refine+·Refine 2.4.3은 최신으로 표시됐다. 다른 계정의 게임 실행은 허용되지 않았다. |
| 11:50~11:51 정책만 전환 | StrictAccountMatch에서 PC에 기존 승인 비활성과 회수 버튼이 표시됐다. Pixel의 열기·종료가 차단되고 제품별 판정과 갱신 버튼이 사라졌다. ApprovedOwner 복원 후 재승인 없이 두 화면이 갱신됐다. 기존 승인 ID·수단·시각과 명령·요청 키 각 712건을 대조했다. 백업은 순서대로 `/root/link025-policy-l8rlqcjv`, `/root/link025-policy-tjrap5jl`이다. |
| 11:52:27 원격 종료 | Pixel에서 AppTeam PC 이름을 확인하고 종료했다. 명령 `fef4fdf7`이 `launcher_exited`로 끝나고 WPF PID 6596이 사라졌다. 상주 Agent 12144 한 개와 감시 도구 15052가 남았다. Pixel에 **Online · Launcher closed**와 활성화된 **Show**가 보였다. |
| 11:53:04 원격 기동 | Pixel에서 **Show**를 한 번 눌렀다. 새 WPF PID 5728과 명령 `7706aeb1`의 `window_visible`을 확인했다. 로그인 복원 뒤 B의 기존 승인 ID와 단말의 열기·종료·제품 관리가 유지됐다. 장비 미선택 계정에서는 런처에 기기 추가 안내가 먼저 열린다. 안내만 닫고 홈으로 복귀했다. |
| 11:55 제품 새로고침 | Pixel에서 장비 미선택 상태로 **Check software**를 눌렀다. B의 제품별 표시가 동일했고 설치·실행을 누르지 않았다. |
| 11:59~12:00 B → C | 서버에서 A·B와 다른 런처 로그인과 C 승인 0건, B의 원래 승인 1건을 확인했다. AppTeam PC가 온라인인 채로 Pixel의 **Show**와 **Turn off Launcher**가 비활성화되고 승인 안내가 표시됐다. B의 사용권·버전과 제품 조회 버튼은 사라졌다. 런처 설정에 마스킹된 Link Owner와 **원격 관리 승인**이 표시됐고 **승인 회수**는 보이지 않았다. C에 승인하지 않았다. |
| 12:04 C → B | 다시 승인하지 않고 11:49:24에 발급된 승인 ID·수단·시각이 `/root/link025-policy-l8rlqcjv/final`과 일치함을 확인했다. 런처에 **원격 관리 승인됨**과 **승인 회수**가 돌아왔고 Pixel에서 **Show**, **Turn off Launcher**, **Check software**가 활성화됐다. GameDay는 사용권 없음, VIEW 2026.7.30과 Refine+·Refine 2.4.3은 최신으로 다시 표시됐다. |
| 12:05:46~12:06:12 종료 확인 중 승인 회수 | Pixel에서 AppTeam PC의 종료 확인창만 열고 12:06:09 PC에서 **승인 회수**를 한 번 눌렀다. 회수 후 시작한 첫 화면 조회에서 별도 터치나 새로고침 없이 확인창이 닫혔고 열기·종료가 비활성화됐다. 제품 판정과 갱신 버튼이 사라지고 PC 승인 안내가 표시됐다. 런처도 **원격 관리 승인**으로 바뀌었다. |

**회수 직후 대조** · 서울 DEV는 `ApprovedOwner`이고 B 로그인은 유지됐다. 서버의 관리 승인과 회수 시점의 추가 명령은 각각 0건이었다. WPF PID 5728과 상주 Agent PID 12144가 그대로였고 PC는 온라인이었다. 명령과 요청 키는 각각 714건, 다운로드 23건과 누적 설치기 시작 5회로 유지됐다. SQLite 무결성·외래 키 검사를 통과했다. 이 시험은 대기 중인 종료 확인 취소를 검증했다. 진행 중인 실제 다운로드는 없었다.

기동 뒤 DB의 명령은 712건에서 714건으로 늘었고 추가된 동작은 종료·열기였다. 다운로드 23건, 누적 설치기 시작 5회, 기존 등록·선택 PC·단말·역할, 서비스 등록·설치 기록과 세 예약 작업은 유지됐다. 보관 파일 5개의 크기와 수정 시각도 일치했다. 승인 전 확인은 앱의 제어 비활성과 서버의 승인 0건을 기준으로 했다. 승인 없는 명령의 API 거절은 격리 시험에서 검증했다.

### Windows 재부팅 후 검증

**재부팅 전 기준 · 2026-12-25 12:15:54 KST** · 마지막 부팅은 같은 날 10:09:40이었다. AppTeam PC에서 WPF 5728, [025 상주 Agent](#025-상주-agent) 12144, LinkUpdater 15052가 실행 중이었다. 현재 사용자의 시작 항목 `Uneekor Link 025`가 검수본 경로와 런처 EXE·DLL 지문에 일치했다. `AllowLaunch=true`이고 `agent.json`과 `pc.dpapi`는 [적용 전 백업](#서울-dev와-런처-재실행)과 일치했다. 기존 Updater 바로가기와 실행 중인 설치 서비스도 확인했다.

**2026-12-25 12:18~12:27 KST · AppTeam PC와 Pixel 실기 통과** · 런처를 열지 않은 상태에서 기존 등록으로 자동 접속했고, [회수한 관리 승인](#다른-계정의-원격-관리-실기)은 복원되지 않았다.

| 시각 KST | 확인 결과 |
| --- | --- |
| 12:18:59~12:20:40 | Windows 부팅 후 12:19:24 사용자 세션 1에서 Explorer 10588이 시작됐다. 12:20:36에 시작한 첫 조회에는 런처와 Agent가 없었다. 12:20:40 같은 사용자의 Explorer가 아래 검수 경로의 Agent 26580을 `--resident`로 시작했다. |
| 12:20:41.670 | 서울 DEV의 기존 AppTeam PC `dc489378`에 v7 연결이 한 건 생겼다. 이전 연결은 12:18:27에 종료됐다. 12:24:20 대조 시 마지막 통신은 12:24:01이었고 부팅 후 추가 연결은 없었다. |
| 12:21:28~12:27:54 | 기존 감시 도구 `%LOCALAPPDATA%\Uneekor\LinkAgent\updater\LinkUpdater.exe` 31004가 시작됐다. 이후에도 동일 Agent 한 개만 실행됐고 WPF는 없었다. 시작 항목과 실행 인자, 런처 EXE·DLL 지문이 일치했다. [적용본](#서울-dev와-런처-재실행)의 WPF·Agent DLL, 기존 설정·PC 자격·Updater 바로가기를 대조했다. `AllowLaunch=true`, 설치 서비스 실행 중이었다. |
| 12:22~12:27 | Pixel 9 Pro의 기존 Owner A 화면에 **AppTeam PC · Online · Launcher closed**가 표시됐다. **Show**와 **Turn off Launcher**는 비활성화됐고 제품 조회 대신 PC에서 원격 관리를 승인하라는 안내가 보였다. 11:53의 **Show** 성공은 마지막 명령 이력에만 남았다. QA 1.0.12 (82) APK와 기기에 남은 번들 지문이 적용본과 일치했다. [번들 검사](../../scripts/game-install/check-install-client.mjs)도 통과했다. |

**서울 DEV 읽기 전용 대조** · AWS CLI 세션이 만료돼 Lightsail API는 재조회하지 못했다. 전용 프로필과 Agent 원점, 고정 SSH 호스트 키, HTTPS 상태 204와 실행 경로·지문을 대조했다. 실행 정책은 `ApprovedOwner`였다. 마지막 런처 계정 태그는 회수 전 백업의 B와 일치했고 해당 PC의 승인은 0건이었다. 등록·Owner·선택 PC·단말·구성원·설치 정보가 유지됐다. 명령과 요청 키 각 714건, 다운로드 23건, 누적 설치기 시작 5회로 변화가 없었다. 마지막 명령은 `7706aeb1`이고 부팅 후 새 명령은 0건이었다. SQLite 무결성과 외래 키 검사를 통과했다.

**격리 회귀** · [원격 관리 검증](#원격-관리-검증)의 기본 시나리오에 승인 회수 후 런처 없이 Agent만 재접속하는 경우와 같은 DB로 서버까지 재시작하는 경우를 추가했다. 두 경우 모두 런처가 설치돼 있고 기동 설정이 켜져 있어도 열기·종료는 403 `management_approval_required`, 런처 종료 중 설치 요청은 409 `launcher_unavailable`이었다. Agent에 명령이나 설치 요청이 전달되지 않았고 명령 이력은 그대로였다. 다른 PC의 유효한 승인과 열기 권한은 유지됐다. 실제 PC에는 열기·종료·설치 요청을 보내지 않았다.

**로컬 검증** · Rust 형식 검사·빌드와 워크스페이스 테스트 116건, 원격 관리 기본 시험과 공유 PC 게임 시작 모의 시험을 통과했다. API 문서 23건과 정적 파일 18개, 작업 문서와 인계의 상대 경로·앵커도 확인했다.

**재검증 방법** · 사용자가 직접 재부팅한 뒤 같은 Windows 계정으로 로그인한다. 런처와 Agent를 수동으로 시작하기 전에 다음 항목을 조회한다.

```powershell
(Get-CimInstance Win32_OperatingSystem).LastBootUpTime
Get-Process -Name UneekorLinkAgent,LinkUpdater,UneekorLauncher -ErrorAction SilentlyContinue |
    Select-Object Id,SessionId,StartTime,Name,Path | Format-List
.\scripts\game-install\set-resident-agent.ps1 -Action Status
```

1. 부팅 시각이 위 기록 시점보다 늦은지 확인한다. 로그인 직후라면 잠시 뒤 다시 조회한다. 시작 항목을 다시 등록하거나 프로세스를 종료하지 않는다. WPF가 이미 실행 중이면 경로와 시작 순서를 기록하고 런처 없이 기동한 것으로 판정하지 않는다.
2. 같은 사용자 세션에서 `C:\work\uneekor-launcher\Build\GameService025\LinkAgent\UneekorLinkAgent.exe`가 `--resident`로 한 개만 실행되고 기존 설치본 Agent와 중복되지 않아야 한다. LinkUpdater는 별도 프로세스다. 시작 항목의 런처 지문과 등록 파일도 재대조한다.
3. 서울 DEV의 `ApprovedOwner`, 기존 AppTeam PC `dc489378` 온라인, 런처 B의 관리 승인 0건을 확인한다. Pixel의 Owner A로 PC 탭에서 런처 종료 상태와 **Show** 비활성화를 대조한다. B 재승인·재등록 없이 관찰 결과와 미확인 항목을 구분해 여기에 기록하고 인계 현황을 갱신한다.
4. Pixel QA 앱(`com.uneekor.app.linkqa`)이 번들을 불러오지 못하면 기존 USB 연결과 모바일 저장소의 Metro 8796, `adb reverse tcp:8796 tcp:8796`을 확인한다. 앱 데이터와 기존 로그인은 유지한다.

**이후 설치 검수** · 미설치 또는 정상 업데이트 대상이 있는 별도 검수 환경에서 내려받기·일시정지·재개·취소와 전송 중 회수를 확인한다. 설치 직전 다른 PC·만료·회수된 사용권은 0회, 유효한 승인과 사용권은 1회가 기준이다. 기존 게임 삭제나 재설치로 상태를 만들지 않는다.

## 런처 수동 설치와 Link 원격 설치 분리

**2026-12-24 KST · 로컬 작업본, 배포 전** · Link `0a56804`, WPF `4b9c7a0`, 웹 `4acc1ed48` 위의 미커밋·미추적 파일을 포함한다. [제품 기준](../remote-control.md#원격-파일-다운로드)은 GameDay·VIEW·Refine+·Refine에 적용한다. 기존 단일 작업과 앱·Agent 계약을 유지한다. 다중 다운로드 대기열은 별도 작업이다.

| 확인 항목 | 런처에서 직접 요청 | 모바일 Link에서 요청 |
| --- | --- | --- |
| 장비 미선택·미연결·검색 실패 | 홈·설정·상세의 설치·업데이트·재설치를 숨긴다. WPF도 다운로드와 기존 파일 사용 전에 거절한다. | 등록된 Owner와 해당 PC의 유효한 활성 라이선스를 확인한다. 장비와 듀얼 디스플레이가 없어도 다운로드와 승인된 무인 설치를 허용한다. |
| 장비 정상 연결 | 기존 장비 안내·버전 선택·라이선스·화면 조건을 따른다. | 같은 PC 사용권과 설치 허가가 필요하다. 수동 요청과 중복 시작할 수 없다. |
| 완료 뒤 실행 | 설치 버전과 현재 장비 상태를 다시 표시한다. | 설치 권한을 실행 권한으로 쓰지 않는다. 별도 실행 요청에서 장비·라이선스·타석·디스플레이를 다시 검사한다. |

- 웹은 [카드·설정 상태](../../../uneekor-launcher-web/src/features/software/hooks/use-software-state.ts)와 [시작·재시도](../../../uneekor-launcher-web/src/features/software/hooks/use-start-download.ts)에서 현재 검색 결과를 확인한다. 60초가 지나면 수동 요청 전에 같은 장비를 다시 찾는다. [WPF 진입점](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)은 배포 정보 조회 전후에 같은 로그인·선택 장비·검색 결과를 확인하고 [모델별 연결 확인](../../../uneekor-launcher/UneekorLauncher/Software/Availability/SelectedMonitor.cs)을 거친다.
- [PC 활성 라이선스](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/DownloadLicenses.cs), 사용자·PC 일치, 만료·회수, 설치 직전 허가, 파일 재사용과 해시·서명 검증은 유지한다. 자동 설치 승인 범위는 GameDay 2026.11.9·VIEW 2026.7.30 신규 설치와 Refine+ 2.4.2 → 2.4.3 업데이트다. 단독 Refine은 승인된 무인 설치본이 없어 다운로드까지만 지원한다. 통합 Refine은 기존 단일 작업을 공유한다.
- [서비스용 다운로드](../../windows/GameUpdateTrial/GameDayDownload.cs)와 [런처 자체 다운로드 처리기](../../../uneekor-launcher/UneekorLauncher/Link/GameUpdates/GameDayDownload.cs)는 실제 요청 접수와 복원한 일시정지·중단 작업을 [런처 구독](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)에 전달한다. 목록 조회, 보관 파일 내부 재검증과 지난 완료 기록은 진행 화면을 열지 않는다. 짧은 검증·버전 확인도 단계가 바뀔 때 전달한다.
- [웹 구독](../../../uneekor-launcher-web/src/features/software/hooks/use-link-download.ts)은 화면 이동과 재접속 때 같은 작업을 다시 읽는다. 수신 중에만 용량과 퍼센트를 표시한다. 설치 완료 시 버전을 다시 읽고 진행 중이던 카드와 설정에만 3초 동안 결과를 표시한다. 단독 Refine 작업도 홈의 공용 카드에서 확인할 수 있다.

### 격리 검증 결과

- [WPF 수동 요청](../../scripts/wpf-pilot/ManualInstallProbe.cs)과 [실행 검사](../../scripts/wpf-pilot/check_starts.py)에서 제품 4종 × 설치·재설치·업데이트 × 장비 조건 9종을 Link 활성·비활성 각각 108건 확인했다. 실제 수신과 실행 호출은 대역으로 바꿨다. 실행 96건, 장비·실행 가능 여부 298건, [PC 사용권과 오프라인 실행 제한](../../windows/VerifyLauncherUpdate/DownloadLicenseChecks.cs) 54건과 [재로그인·중단 복구·파일 재사용](../../windows/VerifyLauncherUpdate/ProductDownloads.cs)을 통과했다.
- 웹 전체 3,828건 통과, 1건 건너뜀. 타입 검사·린트와 정적 페이지 38개 빌드 통과. [브라우저 시험](../../scripts/game-install/check-launcher-transfer.mjs)에서 직접 요청 버튼, 연결 해제·복구, 네 제품의 표시, 화면 이동 및 알림 유실 후 복원, 설치 버전 갱신과 장비 미연결 시 실행 차단을 확인했다. [정책 비교](../../scripts/game-install/check-product-policy.mjs)에서 다국어 제품 행 144건을 대조했다.
- 로컬 서버와 SDK(`scripts/game-install/verify-refine.mjs`)에서 Member 조회·변경 거절, Owner 설치 허가 1회, 취소·중복 요청·버전 불일치, GameDay 허가 전 조회 재시도를 확인했다. 20:57 빌드는 재시도 검사를 통과하지 못해 현재 소스로 로컬 서버를 다시 빌드한 뒤 Refine+·VIEW·GameDay·VIEW와 GameDay 동시 제공 조건 모두 통과했다.
- [임시 Debug 빌드](../../scripts/wpf-pilot/Build.ps1) `-GameUpdateTrial`과 [Release 격리 빌드](../../scripts/game-install/build-launcher-service.ps1) `-StageOnly` 통과. WPF 빌드 경고 8,173건, 오류 0건. [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 WPF 3.0.4와 서비스 지문, 등록 검사 34건, 로컬 파이프, 승인된 세 배포본의 모의 설치·단계 순서·재실행 방지·실패 처리를 확인했다.

| 로컬 검수본 `target\025-service-dd380f52\launcher` | SHA-256 |
| --- | --- |
| `UneekorLauncher.dll` | `2DA4CCBC08BE69AA93FBFADAB7340C57FDBED6DF0D18CADE64C04037135E67C2` |
| `GameService\UneekorGameService.exe` | `F4B19F0FC2A9FA55FD95D38E24A0B77EF839F68EF54B97055DBD4A8D4CC252BC` |
| `LinkAgent\UneekorLinkAgent.dll` | `26ED922B8F26FB480CBA66868E76EDADFE056D3A8190D222555C573398437559` |

### 장비 없이 소프트웨어 제거

**2026-12-25 KST · 런처 웹 `jm/link-test` 로컬 작업본** · [설정 메뉴](../../../uneekor-launcher-web/src/features/settings/lib/settings-menu.ts)에서 소프트웨어 항목의 런치모니터 조건을 해제했다. 오너는 장비가 없어도 설치된 제품의 상세 화면에서 **제거**를 열 수 있다. 게스트·실행 중 메뉴 제한, 진행 중인 제품의 제거 차단, 확인창과 기존 수동 설치·업데이트·실행 조건은 유지한다.

설정·소프트웨어 관련 테스트 587건, 타입 검사·린트·서식을 통과했다. 장비 목록이 빈 모의 WebView에서 GameDay·VIEW·Refine·Refine+·AIMY 각각 **설정 → 소프트웨어 → 제품 상세 → 제거 → 취소**를 확인했다. 검수 PC에서도 취소 후 제품이 설치 상태로 남아야 한다. 실제 제거와 배포는 하지 않았다.

### 수동 설치와 원격 설치 실기 기준

1. 새 웹과 WPF가 함께 준비된 별도 검수 PC에서 네 제품을 대조한다. 장비 미선택·미연결·검색 실패 각각에서 홈·설정·상세의 수동 버튼과 WPF 직접 요청에 의한 수신·설치가 모두 없어야 한다. 연결 후 정상 동작과 재시도 직전 연결 해제도 확인한다.
2. 듀얼 디스플레이와 장비가 없는 상태에서 목록만 열거나 보관 파일을 내부 확인할 때 진행 표시가 없어야 한다. 다음 정상 설치에서 유효한 Owner 요청에만 [단계별 표시](../api/game-download.md#작업-단계별-표시)가 나타나는지, 화면 이동과 재접속 후 같은 작업이 복원되는지 기록한다. 다른 PC의 사용권·만료된 사용권·Member 요청은 차단한다.
3. 설치 완료 후 버전이 갱신되고 장비 안내로 돌아가야 한다. 설치기 1회, 장비 미연결 시 게임 시작 0회가 기준이다. [정상 실행 검수](#검수-순서)는 장비와 타석 등 실행 조건을 갖춘 뒤 진행한다.

이번 작업에서 실기 설치·실행, 서비스 등록·교체와 서버 배포는 하지 않았다. AppTeam PC의 GameDay 2026.11.9·VIEW 2026.7.30·Refine+ 2.4.3, 수신 파일, Owner와 QR은 유지한다.

## GameDay 설치와 실행

**2026-12-24 저녁 · 격리 빌드와 모의 검증 통과, 배포 전 기록** · AppTeam PC에서 17:00 KST에 수신을 마친 작업 `b91cddc5`의 GameDay Setup 2026.11.9 EXE와 NSISBIN은 합계 7,681,889,413바이트(7.15 GiB)였다. 파일 크기와 수신 기록을 확인했다. 기본 설치 폴더는 없었다. 서울 DEV의 기존 `start` 요청은 `downloaded`에서 끝나므로 설치기와 게임 모두 시작하지 않는다. 보관 파일을 다시 받거나 직접 실행하지 않았다.

| 제품 | 지금까지 실기에서 확인한 범위 | 남은 확인 |
| --- | --- | --- |
| VIEW | 2026.7.30 설치와 실제 실행, GameDay 설치 후 최신 유지와 장비 미연결 시 실행 차단 | 다음 정상 설치에서 홈·설정 복귀와 폰의 단계별 표시 |
| Refine+ | 2.4.2에서 2.4.3으로 업데이트, 시작 가능 표시, GameDay 설치 후 최신 유지와 장비 미연결 시 실행 차단 | 실제 실행과 별도 검수 PC의 복구 조건 |
| GameDay | [보관 파일로 2026.11.9 무인 설치](#gameday-자동-설치-실기-결과)와 장비 미연결 시 실행 차단 | 설치 직후 자동 실행과 홈의 결과 확인 단계 실기. 기존 버전의 [업데이트](#기존-무인-업데이트-후속-작업)는 별도 |
| Refine | 제품별 다운로드와 Refine+ 공용 파일 분기 | 단독 설치·전환에 대한 별도 검수 |

**동작** · [신규 설치 요청](../api/game-download.md#gameday-신규-설치-요청)은 VIEW와 별도로 협상한다. WPF가 이전 수신 기록을 불러오면 마지막 작업의 파일을 먼저 다시 검사할 수 있다. 새 요청을 받으면 [같은 PC·배포의 보관 파일](#계정-전환-후-파일-재사용)을 우선 사용한다. 권한·경로·크기·해시·서명이 모두 맞아야 [Windows 작업](../../windows/GameService/GameDayPackage.cs)이 실행된다. 사용자 등록과 두 실행 파일, 런처 웹의 배포 판정이 모두 맞아야 설치 완료다. 설치 전 판정은 폐기한다.

- **지금 설치**는 파일 수신부터 설치 확인까지 진행한다. **설치 후 실행**은 폰의 확인 창을 거쳐 같은 작업의 완료와 최신 버전을 확인한 뒤 v7 제품 상태를 새로 조회한다. 장비와 사용권이 유효한 경우에만 폰이 한 번 실행을 요청한다. 화면 이탈·계정 변경·연결 유실·일시정지·중단 후에는 자동 실행하지 않는다.
- 새 검수본은 `target/025-service-b8f25377/launcher`, 웹은 `target/025-demo-63b7c60e/web/build`에 있다. WPF DLL SHA-256은 `B799E7D31A9C205257763457AA34E763A767C449CF71D4EE94D7CDD7079F5AFD`, 서비스 EXE는 `F4B19F0FC2A9FA55FD95D38E24A0B77EF839F68EF54B97055DBD4A8D4CC252BC`, Agent DLL은 `26ED922B8F26FB480CBA66868E76EDADFE056D3A8190D222555C573398437559`다. 이 경로는 실행 중인 승인본과 분리했다.
- Rust 114건, 로컬 HTTP·소켓 연동과 제품별 서버 검사(`scripts/game-install/verify-refine.mjs`) 통과. 기본 실행과 `--view`, `--gameday`, `--gameday --view`로 각각 권한 거절, 재전송, 취소, 최종 허가 1회, 버전 불일치, 구형 앱과 동시 제안을 확인한다.
- [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 격리 WPF와 서비스 지문, 모의 등록 34건, 로그인 사용자 파이프, 세 제품의 성공·거절·결과 유실·버전 불일치·공간 부족과 보관 파일 재사용을 확인했다. 세 예약 작업 정의는 메모리에서 검증했다. 실제 계정의 설치기와 예약 작업은 실행하지 않았다.
- 모바일 173건과 앱·SDK 타입 검사, 런처 웹 소프트웨어 458건, 144개 현지화 사례, 정적 페이지 38개와 WPF 빌드, 홈·설정 복귀 검사 통과. 모바일 화면 모의 시험은 확인 창 취소와 새 설치 1회 → 재조회 → `gameday.start` 1회를 대조했다. 6개 언어에서 320·427 폭의 제품 행 11개를 브라우저로 검사했다. 이후 [Pixel 설치 실기](#gameday-자동-설치-실기-결과)를 진행했다.
- WPF가 설치 완료 시 이전 실행 판정을 폐기하면 Agent가 새 `software_revision`을 전달하기 직전에 첫 조회가 중단될 수 있다. 첫 조회에서 결과를 받지 못하고 10초 안에 새 상태가 도착한 경우에만 자동 실행용 조회를 한 번 더 한다. 이미 장비·사용권이 거절된 경우, 두 번째 중단 또는 늦은 갱신으로 자동 실행하지 않는 것을 확인했다.

### 검수 순서

1. **배포와 등록** · 승인 후 검수 서버에 새 빌드와 `LINK_GAME_DOWNLOAD=1`, `LINK_GAMEDAY_SETUP=1`을 반영한다. 서버 복구 시 새 설정을 제거하고 기존 빌드로 복원한다. 검수 앱과 [승인본 갱신](#승인본-갱신과-복구)이 끝난 PC의 같은 Owner로 GameDay 설치 제안을 확인한다. 기존 VIEW와 Refine+ 동작, QR과 보호 기록을 보존한다.
2. **설치 실기** · 복원 가능한 PC에서 [활성 사용권](#장비-없이-다운로드-가능-여부-확인), Owner 권한, 잠금·점유, 미설치 상태와 두 HKCU 키 부재, [선행 구성 요소와 방화벽](#신규-설치와-업데이트-비교), 여섯 프로세스 부재, 수신 후 C 드라이브 약 17 GiB의 추가 여유를 확인한다. 런치모니터 미연결과 단일 화면은 Link 설치를 막지 않는다. Pixel의 두 버튼을 확인하고 **설치 후 실행**만 한 번 선택해 확인한 화면을 유지한다. 재수신 생략, 설치기 1회, 추가 UAC 없음, 두 실행 파일과 사용자 등록 2026.11.9, 런처 홈·설정과 Pixel의 단계별 표시를 대조한다. 실패 시 자동 재실행하지 않고 기록과 변경 전 자료를 보존한다.
3. **실행 실기** · 설치 후 새로 조회한 장비·사용권·점유와 듀얼 디스플레이 조건이 충족되면 [실제 실행 결과](../remote-control.md#게임-완전-자동-설치)를 대조한다. 장비나 화면이 부족하면 설치 완료와 실행 차단 사유, 시작 요청 0건을 확인한다. 이후 장비를 준비해 별도 시작을 확인하더라도 설치 직후 자동 실행은 별도 미검수로 기록한다. 검수를 위해 설치된 제품을 제거하지 않는다.

사내 빌드는 [기존에 검토한 Setup의 지문](../../windows/GameInstaller/GameDayPayload.cs)을 고정했다. [배포팀 서명 목록](#배포팀-파일-목록-대조)과 [회사 서명본 검수](#서명본-준비와-최초-승인-검수)가 남아 있다.

### 런치모니터와 듀얼 화면 모의 검증

**2026-12-25 · 로컬 통과** · 앱의 PC 화면과 로컬 서버를 연결한 시험(`scripts/game-install/verify-install-play.mjs`)에 [격리 WPF](../../scripts/wpf-pilot/StartWindowProbe.cs)를 붙였다. 동일한 모의 Owner, 유효한 사용권, 연결·등록·보정된 런치모니터, 확장 화면 두 대와 빈 타석을 가정했다. 앱 화면의 버튼과 상태 처리, 서버의 승인과 명령 처리, 런처의 실행 조건 판정과 시작 코드를 사용했다. Agent, 설치 단계, 장비·화면 관측, 프로세스 생성, 게임 창과 웹 알림 수신부는 대역이다.

- 설치 전 `not_installed`에서 **설치 후 실행** 확인을 연달아 두 번 눌렀다. 설치 요청 1건과 허가 1회를 확인했고 두 번째 허가 요청은 거절됐다. 설치 결과 확인 중에 런처가 먼저 `ready`를 알려도 시작 요청은 0건이었다.
- 같은 작업의 2026.11.9 완료 후 앱이 제품 상태를 다시 조회했다. `gameday.start` 1건, 모의 프로세스 생성 1회, 웹 알림 호출 1회와 앱의 `gameday_running` 결과를 확인했다. 화면을 다시 그려도 중복 요청은 없었다.
- [WPF 실행 검사](../../scripts/wpf-pilot/StartProbe.cs)에서 장비 미연결·연결 불명·미등록·미보정·단일 화면·화면 불명·타석 점유 7개 조건은 모두 실행 시도와 알림 0회였다. 실행 112건, Link 사용 여부별 수동 설치 108건씩, 런처 실행 조건 298건, 모바일 관련 테스트 151건을 통과했다. 격리 Debug 빌드 경고 8,177건, 오류 0건.
- 앱 `fc1c111d`와 런처 `4b9c7a0`의 로컬 변경·미추적 파일을 포함했다. 기준 Debug DLL은 `target/pilot-5e14d311/Build/Debug/UneekorLauncher.dll`(SHA-256 `9EBD37292B0667D172B37835EB0ED2ABF82CD1E996F632484D35E2548F2D1D3B`)이다. 실제 게임 창과 런처 홈 표시는 [실행 실기](#검수-순서)에서 확인한다. AppTeam PC의 설치·권한·모니터 설정과 서울 DEV는 변경하지 않았다.

재검증에는 [로컬 TLS와 서버 빌드](../legacy.md#pc-공유-로컬-검증), Python, 인접 런처와 모바일 앱의 개발 의존성이 필요하다. [검사 스크립트](../../scripts/wpf-pilot/check_starts.py)가 임시 복사본을 만들어 게임 실행 호출을 교체하고 종료 시 정리한다. 실제 시리얼 번호는 필요 없다.

```powershell
$build = .\scripts\wpf-pilot\Build.ps1 -Configuration Debug -GameUpdateTrial
$wpf = Split-Path -Parent $build[-1].Path
python -B scripts/wpf-pilot/check_starts.py $wpf --install-play
```

### 서울 DEV와 AppTeam PC 갱신

**2026-12-24 KST · 검수 환경만 적용** · 운영 서버, 일반 배포와 기존 게임 설치본은 변경하지 않았다.

- **21:19 서울 DEV** · 전용 AWS 계정과 인스턴스, SSH 호스트 키, [직전 실행본](command-history.md#서울-dev-배포와-복구)을 대조했다. 첫 전환에서 systemd가 기동을 마치기 전에 실행 파일을 검사해 직전 실행본으로 복귀했다. 실제 프로세스 경로 확인 후 지문을 읽도록 수정했다. 두 번째 전환에서 Linux x86_64 musl Release와 가동 프로세스의 SHA-256은 `ed91f08c656c27b2a2078484c2e770151a6cf4c224adb0adf3134ef16e3600cb`로 일치했다. [025 설정](../../deploy/shared/025-download.conf)에 GameDay만 추가했다. 기존 다운로드·VIEW·Refine+ 설정과 Caddy 지문을 유지했다.
- **보존 확인** · 등록 PC 1대와 Owner, 단말 2개의 자격, 설치 자격 3건, 선택 PC 1건, 명령과 요청 키 각 674건, 다운로드 22건을 전환 전 자료와 대조했다. 두 번째 전환 시작부터 내부 HTTPS 확인까지 1.268초였다. 외부 HTTPS에서 상태 204, 비인증 제품 목록·선택 PC·명령 이력 401, 격리 설치 경로 404, 관리자 화면 200을 확인했다. 기존 `dc489378`의 v7 Agent가 다시 연결됐다.
- **21:20~21:25 AppTeam PC** · 위 검수본의 697개 파일과 실제 `Build\GameService025`를 대조했다. 정적 웹 488개를 포함한다. WPF와 동봉 Agent를 실행하고 [승인본 갱신](#승인본-갱신과-복구)으로 21:24:58에 `Installed (0)`을 확인했다. 등록 지문은 `93DBD2FE…CA44`에서 `5B96B7DB…AA12`로 바뀌었다. Windows 사용자와 서비스·WPF·Agent 지문, 기존 등록 자격, 두 작업 XML과 기존 보호 기록 4개의 일치를 확인했다. 신규 `.GameDay` 작업은 같은 사용자의 서비스 EXE에 `--gameday`만 전달한다. 세 작업 모두 트리거 없이 대기했다.
- **설치 전** · 보관 폴더 `%LOCALAPPDATA%\Uneekor\LinkGame025\Downloads\b91cddc5-0efb-4ac1-894b-5b6eb7b9f90c`의 EXE와 NSISBIN을 [서비스의 크기·SHA-256](../../windows/GameService/GameDayPackage.cs)과 대조했다. EXE 사본의 Uneekor 서명은 유효했다. PC와 DEV 모두 `downloaded`, 순번 1836, 7,681,889,413 B, 실행 0회였다. 설치 폴더와 HKCU 두 키, 충돌 프로세스 6종은 없었다. VC14 x86·x64는 14.51.36247, 두 게임 EXE의 인바운드·아웃바운드 방화벽 규칙은 총 4개다. VIEW 2026.7.30과 Refine+ 2.4.3의 등록 버전과 EXE 버전이 일치하고 서명이 유효했다.
- **Pixel** · 기존 `com.uneekor.app.linkqa` 1.0.12에 USB Metro 8796으로 `hj/new-app-test`의 `fc1c111d` 기반 미커밋 앱을 반영했다. [단말 번들 검사](../../scripts/game-install/check-install-client.mjs)로 세 제품 헤더와 배포 ID를 확인했다. 설치된 APK와 앱 데이터는 유지했다.

**원복 자료** · 서버의 `/root/link025-gameday-y1tg879r/`에 직전 서버·서비스·프록시 설정과 가동 중 및 정지 후 SQLite 4개를 각각 보관했다. 무결성과 외래 키 검사를 통과했다. 복귀 시 진행 중인 작업이 없을 때 `link-shared`만 정지하고 `before/`의 `link-server-download-dev-025`와 `025-download.conf`를 각각 `/usr/local/lib/link-shared/`와 `/etc/systemd/system/link-shared.service.d/`에 기존 권한으로 복원한다. systemd 설정을 다시 읽고 서비스를 기동해 지문, HTTPS와 v7을 재확인한다. 최신 DB와 프록시를 유지한다.

PC의 사용자 전용 `target/025-gameday-live/before/`에 이전 런처 1,897개 파일, 서비스 폴더 10개 파일, 작업 XML, 설정·등록과 방화벽 규칙, 다운로드 기록과 GameDay 원본 사본, Pixel 이전 개발 번들을 보관했다. 외부 공유와 커밋을 하지 않는다. [승인본 복구](#승인본-갱신과-복구) 시 새 보호 기록과 현재 저널은 유지한다. 방화벽은 두 게임 경로와 기존 규칙만 비교한다. 재검수 전에 여유 공간이 서비스 하한 17,615,969,634 B 이상인지 다시 확인한다.

### AppTeam PC와 Pixel 실기

**2026-12-24 21:42 KST · 요청 전** · PC 설정의 Uneekor Link에서 **AppTeam PC · 연결됨 · Link Owner**를 확인했다. 재등록과 QR 발급은 하지 않았다. 서울 DEV의 기존 Owner 및 제어 단말 정보와 활성 v7 세션을 대조했다. 런처 홈의 GameDay는 **지금 설치**, 설정의 소프트웨어 목록은 **듀얼 디스플레이를 활성화하여 플레이하세요**였다. VIEW 2026.7.30과 Refine+ 2.4.3은 설치됨으로 표시됐다.

- Pixel 9 Pro는 USB로 QA 앱을 열었으나 계정 조회가 `Network Error`로 실패했다. Wi-Fi 설정에서 `Saved / Check password and try again`이 표시됐고 기본 인터넷 경로가 없었다. PC는 인터넷 연결 정상이다. 런처에서 선택한 EYE XO PRO MAX 검색은 4회 모두 응답 0건이고 Windows가 내장 화면 1개만 인식했다.
- **21:45 회귀 확인** · 실제 승인본 경로로 WPF 3.0.4의 서비스 지문과 SCM 등록을 확인했다. 별도 검사에서 등록 34건, 세 제품의 사용자 파이프와 설치 결과·재전송·공간 부족, 동일 프로필 GameDay 파일 재사용을 통과했다. 로컬 서버에서 VIEW·GameDay 동시 제안과 Refine+ 업데이트, 구형 앱 차단과 최종 허가 1회, 모바일·웹 144개 다국어 상태를 확인했다. API 문서 검사 23건과 정적 파일 18개 통과. 이 검사에서는 실제 설치기를 실행하지 않았다.
- **21:48 실기 대기** · USB 8796과 Metro는 연결됐지만 Pixel의 기본 인터넷 경로가 없다. 런처에서 등록 장비를 찾지 못했고 화면은 1개다. 기존 수신 파일들의 길이·수정 시각과 방화벽 규칙 4개는 백업과 같았다. C 드라이브 여유 18,294,059,008 B. GameDay 설치 폴더와 보호 기록은 없고 신규 작업·설치기·게임 실행은 0회다. 기존 작업의 `hash_unverified`는 수신 전용 결과이며 이번 로컬 대조로 그 기록을 바꾸지 않았다. Pixel의 두 설치 버튼, 실제 파일 재사용, 추가 UAC 유무, 양쪽 단계 표시와 실행 성공은 미검수다.
- **22:04 재개 가능** · Pixel의 기본 인터넷 경로가 `VALIDATED`로 복구됐다. USB 재연결로 풀린 8796 포트 연결을 복원하고 Metro 응답을 확인했다. 승인본 런처와 동봉 Agent가 실행 중이고 GameDay 예약 작업은 대기, `b91cddc5`는 수신 완료, 설치 폴더는 없다. Pixel QA 앱으로 돌아가 계정·PC와 제품 목록을 다시 조회한다. [설치 직전 사용권 검사](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/DownloadLicenses.cs)에는 런치모니터와 듀얼 디스플레이가 필요 없다. 두 조건은 [게임 시작](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs)에서 검사한다. [검수 순서](#검수-순서)에 따라 실제 설치와 실행 결과를 구분한다.

### GameDay 자동 설치 실기 결과

**2026-12-24 KST · Pixel 9 Pro QA 1.0.12 → 서울 DEV → AppTeam PC** · 기존 Link Owner로 **Downloads and installs**에서 GameDay의 사용권 유효·미설치·2026.11.9와 **Install Now**, **Install & play** 두 버튼을 확인했다. PC에서 선택한 런치모니터가 연결되지 않았고 Windows 화면은 1개였다. C 드라이브 여유 18,285,109,248 B. 22:12:24에 **Install & play**만 한 번 확인한 뒤 Pixel의 제품 화면을 유지했다. PC에서는 표시 대조를 위해 홈과 설정만 전환했다. 추가 UAC, 설치 창 조작과 실행 재시도는 없었다.

| 시각 | 실제 PC와 서울 DEV에서 확인한 작업 `5b2b3e40` |
| --- | --- |
| 22:12:25.380 → 22:12:26.112 | 순번 1 수신 0 B에서 순번 2 파일 검증 7,681,889,413 B로 전환. 기존 `b91cddc5`의 EXE와 NSISBIN을 재사용했다. 새 수신 폴더가 없고 기존 두 파일의 크기와 수정 시각이 그대로였다. |
| 22:12:26 → 22:12:54.532 | 예약 작업 `.GameDay`와 작업 프로세스 PID 7968을 확인했다. [크기·해시·서명 검사](../../windows/GameService/GameDayPackage.cs) 후 서버의 시작 허가가 한 번 기록됐다. |
| 22:12:54.855 → 22:17:51.296 | 순번 3 허가 후 4 설치 중. `GameDay_Setup_2026.11.9.0.exe` PID 1932 한 개를 관측했다. 보호 기록 `gameday-2026.11.9.claim`의 작업 ID와 PID가 같고 종료값 0, `installed=true`, 예약 작업 결과 0이다. |
| 22:17:55.996 → 22:17:57.801 | 순번 5 결과 확인 후 6 완료. PC와 DEV 모두 `completed`, `starts=1`, `version=2026.11.9`. 수신 전용 `b91cddc5`는 순번 1838, `downloaded`, 설치기 실행 0회다. |

| 화면 | 파일 검증 | 설치 중 | 버전 확인 | 완료 후 |
| --- | --- | --- | --- | --- |
| Pixel | Verifying files | Installing | Checking version | Up to date · 2026.11.9 및 장비 미연결. [수정 후](#설치-상태-조회와-자동-실행-취소) 설치 완료 문구도 확인했다. |
| 런처 홈 | 파일 확인 중 | 설치 중 | 약 1.8초간 설정을 보고 있어 직접 보지 못했다. | GameDay 카드의 진행 표시와 지금 설치가 사라지고 실행은 비활성이다. 홈 카드에는 버전이 따로 표시되지 않는다. |
| 런처 설정 | 파일 확인 중 | 설치 중 | 설치 결과 확인 중 | 설치됨, 2026.11.9와 듀얼 디스플레이 안내를 함께 확인했다. |

**설치 결과와 보존** · `C:\Uneekor\GameDay\G3_Main.exe`와 하위 `Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe`의 제품·파일 버전이 모두 2026.11.9다. Uneekor 서명과 [고정 SHA-256](../../windows/GameService/GameDayPackage.cs) 두 개가 일치했다. `HKCU\Software\Uneekor\Software\GameDay`의 Version과 Path, `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor GameDay`의 DisplayVersion도 대조했다. 두 경로의 방화벽 인바운드·아웃바운드 허용 규칙 4개는 식별자를 제외한 내용이 설치 전과 같았다. 별도 규칙은 추가하지 않았다.

- **VIEW·Refine+** · Pixel과 런처 설정의 설치 버전, HKCU와 서명된 `VIEW.exe` 2026.7.30 및 `REFINE+_Run.exe` 2.4.3이 일치했다. 기존 보호 기록 4개의 지문과 두 예약 작업의 마지막 실행 시각은 그대로다. 등록 자격과 다운로드 원본을 유지했다. 제품 제거·재설치·업데이트는 하지 않았다.
- **실행 판정** · 완료 직후 22:17:59와 22:18:01의 `software.status`가 성공했다. Pixel은 장비 미연결을 표시했고 세 제품의 시작 버튼이 없었다. 설치 중 앱 구독도 끊겼으므로 **최초 자동 실행이 장비 조건만으로 차단됐다고 단정하지 않는다**. 아래 별도 실행 조회로 장비 차단을 확인했다. 장비·듀얼 디스플레이를 갖춘 미설치 PC에서 구독을 유지한 채 [실제 자동 실행](../remote-control.md#게임-완전-자동-설치)을 확인해야 한다.
- **검수 자료** · 로컬 `target/025-gameday-live/observe-221140.log`에 프로세스와 작업 단계 관측 기록이 있다. Pixel 캡처는 같은 폴더의 `before/screens-221140/`, `after-reload.png`, `block-after-reload.png` 등에서 확인한다. 검수 자료와 복구본은 외부 공유·커밋하지 않는다.

### 설치 상태 조회와 자동 실행 취소

**관측과 수정** · 22:12:47에 Pixel의 파일 검증 GET이 409(`launcher-restarted`)로 실패해 자동 실행 의사가 지워졌다. 다음 조회는 복구됐고 WPF와 Agent의 프로세스는 유지됐다. 22:17:07.229에는 앱 구독이 종료돼 22:17:08.534에 재접속했다. 진단 기록만으로는 최초 409의 내부 원인과 구독 종료 사유를 확정하지 못했다. 두 시점 모두 PC 설치는 계속됐다.

- [서버](../../crates/server/src/shared_pc/game_download.rs)는 GameDay 설치를 요청한 Owner 단말의 GET에 작업 없이 `unavailable`이 돌아왔을 때 같은 Agent 세션·런처 인스턴스·작업인지 다시 확인한다. [저장 상태](../../crates/server/src/store/game_download.rs)가 파일 검증 중이고 허가·취소·거절·연결 변경이 없을 때만 한 번 더 조회한다. 다른 작업의 응답은 거절한다. 설치 요청과 실행 명령을 재전송하지 않는다.
- [모바일](../../../uneekor-mobileapp/src/features/agent/use-game-install.ts)은 조회 오류나 구독 단절로 취소된 자동 실행을 복원하지 않는다. 같은 작업이 진행 중이면 [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에 취소를 안내한다. 완료 작업과 최신 목록의 GameDay 버전이 일치할 때 설치 완료를 표시한다. 6개 언어를 반영했다.
- **22:29 서울 DEV** · 진행 중인 명령과 전송이 없는 것을 확인하고 `link-shared` 실행 파일만 교체했다. musl Release와 가동 프로세스 SHA-256은 `3e3cf1e270be7378bdf15580654be1da425220b75dbd5ebbbd54915a661fab6c`다. 서비스 설정, 프록시와 설치 플래그는 유지했다. HTTPS 확인까지 0.798초, 상태 204, 비인증 목록 401, 격리 설치 경로 404, 기존 v7 Agent 재접속을 확인했다. 등록 1건, 단말 2건, 설치 자격 3건, 선택 PC, 명령과 요청 키 각 685건, 다운로드 23건, Agent 패키지 2건을 대조했다.
- **복구** · `/root/link025-gameday-read-kd0ymaw2/`의 가동 중·정지 후 SQLite 4개씩 무결성과 외래 키 검사를 통과했다. 복귀가 필요하면 유휴 상태에서 `link-shared`만 정지하고 `before/link-server-download-dev-025`를 `/usr/local/lib/link-shared/`에 기존 권한으로 복원한다. [21:19 실행본](#서울-dev와-appteam-pc-갱신)의 지문, HTTPS와 v7을 다시 확인한다. 현재 DB, 설정과 프록시는 유지한다.
- **22:31~22:33 Pixel 재검증** · QA 앱 데이터를 유지하고 8796 개발 번들을 다시 불러왔다. [번들 검사](../../scripts/game-install/check-install-client.mjs)와 실제 화면에서 `2026.11.9 installed`와 최신·장비 미연결을 함께 확인했다. 앱 Agent에서 GameDay, VIEW, Refine+를 각각 시작하려 하자 모두 `Launch monitor not connected`를 안내했다. 22:09부터 22:33까지 서버 명령은 제품 상태 조회 16건뿐이고 세 제품의 시작 명령과 실행 프로세스는 0건이었다. 새 세션 조회로 기존 설치의 `context_lost`가 1로 바뀌어도 허가 시각·결과·실행 횟수는 유지됐다.
- **격리 검증** · Rust 114건과 HTTP·WebSocket 연동, 서버 제품별 검사(`scripts/game-install/verify-refine.mjs`) 4가지 조합, 모바일 Link·PC·Agent 148건, 타입·변경 소스 린트·서식, 현지화 144개 사례와 [런처 홈·설정 복귀](../../scripts/game-install/check-launcher-transfer.mjs), API 문서 23건과 정적 파일 18개 검사 통과. 조회 오류와 작업 변경, 설치 후 장비 또는 화면 부족 시 시작 0건, 준비 완료 시 1건을 확인했다. 수정 후 파일 검증 중 재조회와 자동 실행 취소 문구, 홈의 설치 결과 확인은 격리 검사로 확인했다. 실기 설치는 반복하지 않았다.

## 런처 제품 카드와 화면 복귀

**2026-12-24 16:58 KST · AppTeam PC 반영** · 기존 게스트 홈에서 웹이 구독을 생략해 GameDay는 하단에만 일시정지 상태가 표시됐다. 게스트도 로그인한 계정의 진행 상태를 읽도록 수정했다. 게스트 화면에는 제어용 화면 ID와 디스크 오류 상세를 전달하지 않는다. 소유자 권한이 있을 때만 일시정지·재개·취소를 제공한다. 최종 웹은 관련 검사 552건과 정적 페이지 38개 빌드를 통과했다.

- `C:\work\uneekor-launcher\Build\GameService025`에 아래 Release DLL과 게스트 수정본 `target/025-demo-5c478d3d/web/build`의 488개 파일을 적용했다. 각 파일의 SHA-256이 일치했다. [공식 갱신 절차](#승인본-갱신과-복구)에서 `Installed (0)`을 확인했다. 서비스 실행과 기존 Windows 사용자, 등록 경로·지문을 대조했다. 두 예약 작업은 대기 상태이고 XML과 기존 보호 기록 4개가 교체 전과 일치했다.
- 기존 런처 1,409개 파일과 서비스 폴더, 설정·등록 및 일시정지된 파일은 사용자 전용 `target/025-launcher-inline/replace/before`에 보관했다. 런처와 동봉 Agent를 다시 실행한 뒤 실제 GameDay 카드에서 **일시정지됨 16% · 1.21 GiB / 7.15 GiB**와 이후 **다운로드 중 39%**를 관측했다. 하단 검수용 표시와 게스트 제어 버튼은 없었다. 검증 과정에서 다운로드·설치·제어 명령은 보내지 않았다.

**2026-12-24 · 런처 웹과 WPF 작업본** · [기본 창](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.xaml)의 검수용 하단 진행률과 조작 버튼을 제거했다. Link로 시작한 작업은 [홈 카드와 설정에서 공유하는 진행 표시](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)를 쓴다. 진행 중에는 같은 제품을 다시 설치하거나 실행할 수 없다. 수신 중에만 퍼센트를 갱신하고 파일 확인·설치·결과 확인은 단계 이름을 보여 준다.

- [WPF](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)는 소유자와 로그인 세션을 확인한 뒤 구독 요청에 현재 작업 또는 작업 없음을 회신한다. [웹](../../../uneekor-launcher-web/src/features/software/hooks/use-link-download.ts)은 로그인 공통 영역에서 구독을 유지하고 화면 이동·창 복귀 때 같은 화면 ID로 재조회한다. 첫 응답이 없거나 작업 중 알림이 3초간 끊겨도 다시 조회한다. WPF에서 구독이 끊겼을 때 보내는 재연결 요청에는 작업 내용이 없다. 로그인이나 권한이 바뀌면 이전 화면의 응답을 폐기한다.
- **검수 기준** · 설정에 머문 상태에서 Link로 VIEW 설치를 요청하고 홈으로 돌아간다. 홈 VIEW 카드와 설정의 VIEW 항목을 번갈아 열어 현재 단계가 한 곳에만 보이는지 확인한다. 완료 후 설치 버전을 다시 읽는다. 중복 다운로드·설치 요청과 하단 표시가 없어야 한다. 화면 검수를 위해 재설치하지 않는다.
- **격리 검증** · [브라우저 검사](../../scripts/game-install/check-launcher-transfer.mjs)에서 VIEW 화면 전환과 Refine+ 양방향 조작을 확인했다. x64 Debug `target/pilot-7a6d471a/Build/Debug`와 실제 WebView2에 모의 VIEW 작업을 연결했다. 첫 구독 응답 누락, 홈 복귀, 화면 이동 없는 재연결, 완료 알림 누락과 2026.7.30 갱신을 확인했다. 외부 요청과 설치·시작·제어 요청은 0회다. 화면은 `target/025-launcher-inline/wpf-view-install.png`에 보관했다.
- **게스트 수정 전 런처 웹** · `jm/link-test` 작업본 테스트 3,789건 통과, 1건 건너뜀. 타입 검사, `src` 린트, 38개 정적 페이지 빌드와 [제품 표시 대조](../../scripts/game-install/check-product-policy.mjs) 통과. 저장소 전체 린트에는 별도 작업 트리의 소스와 생성물이 포함돼 실패했다.
- **격리 Release** · [서비스 빌드](../../scripts/game-install/build-launcher-service.ps1)의 `-StageOnly`로 `target/025-demo-a78f12a5/web/build`를 `target/025-service-2008703f/launcher`에 포함했다. `UneekorLauncher.dll` SHA-256은 `1BE45F4237E5B87293AA0245D513DEC1ED936D643FF17E98FF88C5994F328E2B`다. Debug와 Release 모두 빌드 오류 0건, 경고 8,173건이다.

## 모바일 제품별 설치 표시

**2026-12-24 14:56 KST · Pixel 9 Pro 검수 앱** · PC 상세와 **Downloads and installs**에서 VIEW 2026.7.30의 **Canceled**와 **Install Now**를 같은 행에서 확인했다. GameDay는 **Not installed · 2026.11.9**, **Download**와 **Install in the PC Launcher**를 표시했다. [14:27 실행 이력](#appteam-pc-승인본과-pixel-대조)과 구분한다. 이번에는 목록만 확인했다. 전후 화면은 `target/025-appteam-1224/`의 `software-current-a.png`, `software-downloads-d.png`, `software-detail-f.png`다.

- [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx) 밖에 있던 진행률·상태·조작부를 [목록 행](../../../uneekor-mobileapp/src/ui/list-row.tsx) 안으로 옮겼다. [요청한 제품](../../../uneekor-mobileapp/src/features/agent/use-game-install.ts)을 기억해 재시도 직후 이전 취소 문구를 요청 중 표시로 바꾼다. 제품에 해당하는 오류의 상태 확인 버튼은 조회만 한다.
- [다운로드 전용 제안](../api/game-download.md#제품별-다운로드)에는 PC 런처 안내를 짧게 표시한다. GameDay 정식판의 `start`는 파일만 받는다. [VIEW 신규 설치](../api/game-download.md#view-신규-설치-요청)와 [Refine 업데이트](../api/game-download.md#refine-업데이트-요청)의 개별 허가 조건은 유지한다.
- [모바일 회귀 검사](command-history.md#agent-화면-연동) 152건, 타입·변경 소스 린트·서식 검사, [제품 대조](../../scripts/game-install/check-product-policy.mjs) 144건과 [검수 앱 번들 검사](../../scripts/game-install/check-install-client.mjs) 통과. [모의 응답](../../../uneekor-mobileapp/tests/link-install.cjs)으로 취소 후 재요청, 진행·검증·설치·완료와 오류 후 조회를 확인했다. React Native Web에서 6개 언어, 320·427px 너비의 11개 행을 대조했다. 실제 전송 중인 Android 화면은 미검증이다.

## AppTeam PC 승인본과 Pixel 대조

**2026-12-24 KST** · Pixel 9 Pro의 `com.uneekor.app.linkqa`와 USB Metro 8796, 등록된 Owner의 AppTeam PC에서 확인했다. 기존 런처 홈은 VIEW **지금 설치**가 활성이고 앱은 **Downloaded · Not installed**와 비활성 **Install**이었다. Pixel에서 런처를 정상 종료하고 새 로컬 빌드를 적용했다. 14:15:59~14:16:00 서비스가 재시작하고 등록 결과 `Installed (0)`을 기록했다. Agent와 장비가 다시 연결됐다. 재접속 직후 로그인 복원보다 먼저 시작한 조회에서 계정 불일치가 남아, 모바일이 이전 제안을 비우고 목록만 최대 두 번 다시 묻게 했다. 실제로 계정이 다르면 계속 차단한다.

**설치 전** · 14:23까지 기존 보호 기록 2개는 백업 SHA-256과 같았다. VIEW의 설치 폴더와 HKCU 키가 없고 기존 설치기 1,380,713,424 B를 유지했다. 마지막 완료 작업은 Refine+ `518aaa12`였고 새 설치 요청과 실행은 0건이었다. 14:23:57 Pixel PC 상세에 VIEW 2026.7.30 **Install Now**가 활성으로 표시됐다. [QA 번들 검사](../../scripts/game-install/check-install-client.mjs)에서 두 설치 헤더와 배포 ID를 확인했다. 화면 근거는 `target/025-appteam-1224/evidence/before.png`, `renewed-readonly.png`다.

**설치와 실행 결과** · Windows 화면 제어가 Esc로 중단된 사이 새 VIEW 작업이 완료됐다. 이후 조회만 했으며 설치나 실행을 다시 요청하지 않았다.

- 14:25:31~14:26:05 새 작업 `a2b301fa`의 설치기가 종료 코드 0으로 끝났다. `view-2026.7.30.claim.000001`의 작업 ID와 결과 ID가 같고 `installed=true`다. 기존 VIEW `73a2425c`와 Refine+ `518aaa12` 보호 기록의 SHA-256은 모두 백업과 일치했다.
- 저장된 작업은 `completed`, 순번 6, 1,380,713,424 / 1,380,713,424 B였다. [기존 파일 재사용 경로](../../windows/GameUpdateTrial/GameDayDownload.cs)와 일치하며 원본의 수정 시각은 12월 23일 그대로였다. 이 수치는 새로 내려받은 양을 뜻하지 않는다. HKCU와 `C:\Uneekor\VIEW\VIEW.exe`가 모두 2026.7.30이고 14:26:44 런처가 같은 최신 버전을 확인했다.
- 14:27:09 WPF가 VIEW 2026.7.30의 시작을 기록하고 14:27:12 프로세스를 감지했다. 14:27:52 런처가 종료됐다. 이후 Pixel의 AppTeam PC 상세에 **Started VIEW**, **The game started on the PC.**, **Online · Launcher closed**가 남았다. 화면 근거는 `target/025-appteam-1224/evidence/view-started-history.png`다. 서비스와 Agent는 실행 중이었다.
- 이번 설치 버튼을 누른 순간, 전송·설치 도중 양쪽 화면과 실행 버튼 전환은 직접 관찰하지 못했다. 다음 정상 전송에서 실제 수신 중에만 용량과 퍼센트를 표시하고 검증·설치·확인 중에는 단계만 표시하는지 대조한다.

| 제품 | 런처와 앱의 판정 | 원격 범위 |
| --- | --- | --- |
| VIEW | 미설치이고 정식 설치본이 있으면 설치 대상이다. 이전 성공 이력만으로 차단하지 않는다. 재설치 후 2026.7.30 최신과 실행을 확인했다. | `setup_release`와 개별 제안이 일치한 2026.7.30만 자동 설치한다. 다른 제안은 파일 수신만 가능하다. |
| GameDay | 2026.11.9 최신. 장비와 듀얼 디스플레이를 확인해야 실행한다. | 신규·업데이트 파일을 받는다. 필수 업데이트 중에는 실행할 수 없다. |
| Refine | HKCU 단독본 2.3.0과 통합본의 현재 버전을 구분한다. 이 PC의 제품 행에는 2.4.3이 표시됐다. | 2.4 이상 통합 배포는 인가된 하나의 작업을 공유한다. v7에 단독 실행 명령이 없다. |
| Refine+ | 2.4.3 최신. Refine 전용 권한으로 Plus 실행을 허용하지 않는다. | 2.4.2에서 승인된 2.4.3으로만 자동 업데이트한다. |
| AIMY | PC 등록 0.1.22. 앱에서 사용권과 실행 가능 여부를 조회한다. | 원격 시작 대상이다. 전송 목록에는 없어 설치·업데이트가 필요하면 PC 안내를 표시한다. |

앱과 웹은 [공통 설치·업데이트·진행 판정](../../../uneekor-mobileapp/src/data/link/software-policy.ts)을 각 저장소에 두고 [대조 검사](../../scripts/game-install/check-product-policy.mjs)에서 비교한다. 선택 업데이트는 실행 자격이 유효하면 시작 버튼도 유지한다. 등록된 Owner, PC 허가, 최근 30초 이내의 실행 조회, 장비·점유 및 서비스 검사는 별도다. 실행 가능 표시만으로 설치나 게임 시작을 요청하지 않는다.

**검사** · 모바일 150건, 런처 웹 `jm/link-test` 소스 사본 3,685건 통과와 1건 건너뜀, 양쪽 타입·서식 검사, 웹 린트와 정적 페이지 38개 빌드 통과. 모바일 린트 오류 0건, 기존 Axios 경고 1건. [제품 대조 검사](../../scripts/game-install/check-product-policy.mjs)로 다섯 제품의 권한·실행 조건 및 6개 언어의 전송 상태 144건을 대조했다. 별도 WPF 실행 판정 298건, 활성 라이선스 54건, 네 제품의 파일 전송과 두 제품의 모의 설치·거부·복구, 서비스 지문·등록·이전 작업 재실행 차단을 확인했다.

**소스 범위** · Link에만 변경을 기록한다. 모바일 `hj/new-app-test`와 WPF는 미커밋 작업본이다. 검수 중 런처 웹 작업본의 브랜치가 바뀌어 빌드 당시 소스와 원래 브랜치의 검사 설정으로 재검증했다. 이 PC에서는 `node scripts/game-install/check-product-policy.mjs target/025-appteam-1224/link-web`로 재현한다. 인자를 생략하면 인접 웹 저장소에서 같은 변경을 읽는다.

## 승인본 갱신과 복구

**Refine 통합판 검수본** · 기존 작업을 유지하고 누락된 `.GameDay`와 `.RefineSetup`만 추가한다. [등록 코드](../../windows/GameService/ServiceRegistration.cs)와 실제 대상의 차이를 확인한다. 기존 세 작업을 보유한 AppTeam PC는 `.RefineSetup`만 추가했다. 갱신 후 네 작업을 모두 대조한다.

**이전 GameDay 검수본의 차이** · 아래는 VIEW·Refine+ 두 작업을 사용하던 승인본 기준이다. 새 검수본은 갱신 승인 시 기존 두 작업을 확인하고 `.GameDay` 작업이 없으면 하나만 추가한다. 세 작업의 사용자와 실행 대상, 보호 기록을 갱신 전후에 대조한다. 갱신 실패 시 이번에 추가한 작업을 함께 원복한다. 두 작업을 쓰던 빌드로 수동 복원할 때는 승인된 범위에서 이번에 추가한 작업만 제거하고 백업한 정의와 대조한다.

1. [서비스 빌드](#서비스-빌드와-검사)에 `-StageOnly`를 추가한다. 출력된 `target/025-service-*/launcher`와 그 부모 폴더를 각각 런처 검사 경로와 `GameServiceBuild`에 사용한다. 게임·전송·설치가 없고 기존 예약 작업이 모두 대기 상태인지 확인한다.
2. 이전 등록 파일과 서비스 실행본, 모든 보호 기록과 예약 작업 XML, 런처 폴더, 앱 설정과 레지스트리를 로컬에 백업한다. 실행 중인 승인본을 정상 종료한다. 기존 Owner와 서비스·런처 지문을 대조한 다음 검증된 새 폴더 내용을 같은 경로에 반영한다.
3. 기존 `%ProgramFiles%\UneekorLauncherGameInstall025\registration.json`의 SHA-256을 구해 일반 권한으로 `UneekorLauncher.exe /renewGameService <이전 등록 파일 SHA-256>`를 실행한다. 같은 콘솔 사용자가 관리자 승인을 한다. [갱신 코드](../../windows/GameService/ServiceRegistration.cs)는 사용자·경로·기존 등록·서비스 구성·예약 작업을 확인한 뒤 서비스 EXE와 등록 파일만 교체한다. 기존 보호 기록과 작업 정의는 갱신 대상에서 제외한다. 일반 시작에서는 충돌한 등록을 교체하지 않는다.
4. 적용 후 서비스 실행, 등록과 실제 파일의 지문, 대상 버전의 예약 작업과 이전 보호 기록을 대조한다. 갱신 실패로 이전 등록을 유지한 경우에는 런처도 종료하고 그 등록과 일치하는 이전 실행 폴더를 복구한다. 승인 뒤 되돌릴 때는 전송·작업이 없는 상태에서 이전 승인본과 보호 폴더의 대응하는 EXE·등록 파일 백업을 함께 복구하고 서비스와 런처를 재검증한다. 이전 시점의 작업 저널이나 보호 기록을 현재 기록 위에 복사하지 않는다.

**AppTeam PC** · `target/025-appteam-1224/before`에 기존 런처 922개와 서비스 폴더 4개 파일의 해시, 실행본과 설정을 보관했다. 서비스 폴더에도 이전 EXE와 등록 파일의 `.bak`가 있다. `target/025-service-a71f4c0f/launcher`의 x64 Release WPF DLL SHA-256은 `712BCBD36F85C886EA6CAA0FA82F95E17E43FEE55ACF1FAC5AC646A247F55886`, 서비스는 `F1A83F52F7D3DA11D4EB543F592FB2EAE60E0CD54A86EFFC5DC10ECCF3F6CA92`다. 실제 적용 위치는 `C:\work\uneekor-launcher\Build\GameService025`이고 정적 웹은 `target/025-demo-1224ac01/web/build`의 487개와 일치했다. 백업과 검수 자료는 외부에 공유하거나 커밋하지 않는다.

## VIEW 설치 판정 대조

**2026-12-24 · 승인본 갱신 전** · [런처 웹](../../../uneekor-launcher-web/src/features/software/lib/software-state.ts)은 현재 설치 상태와 배포 가능한 버전을 확인한다. [기존 승인본](#모바일-설치-버튼-확인)은 같은 버전의 보호 기록이 있으면 VIEW를 제거한 뒤에도 원격 설치를 차단했다.

- [PC의 제품 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)는 런처 카드와 같은 `Util.IsInstalled`를 확인한다. 별도 파일 검사와 결과가 다르거나 설치 중이면 새 설치를 제안하지 않는다. 사용권, 정식 배포본, 실행 중인 프로세스와 원격 설치 동의도 확인한다.
- [런처·서비스·실행 작업의 공통 검사](../../windows/GameService/InstallClaims.cs)는 지난 작업의 ID와 정상 종료, 설치 성공을 모두 확인한다. 새 작업만 최종 허가 후 별도 보호 기록을 만든다. 기존 기록을 덮어쓰지 않으며 중복·미완료·실패·손상 기록은 계속 차단한다. Refine+의 기존 차단 기준은 유지한다.
- [모바일 제품별 판정](../../../uneekor-mobileapp/src/data/link/game-install.ts)은 과거 완료 이력보다 현재 제품 제안을 우선한다. [VIEW 설치 조건](../api/game-download.md#view-신규-설치-요청)을 충족하면 **지금 설치**가 활성화된다. 다운로드만 가능한 경우에는 설치 요청을 보내지 않는다.
- **검증** · 기존 PC에서 변경한 코드를 읽기 전용으로 검사했다. 두 경로 모두 VIEW를 미설치로 판정했고 기존 작업 ID를 거부하며 새 ID를 위한 별도 기록 경로를 선택했다. 원본은 그대로였다. [서비스 모의 검사](../../windows/GameService/Tests/ServiceTests.cs), 런처 웹 146건, 모바일 148건과 6개 언어의 양쪽 화면 비교 36건을 통과했다. 실제 설치와 승인본 교체는 하지 않았다.
- **격리 빌드** · `target/025-view-parity-94a7d2e1/launcher` 아래 `UneekorLauncher.dll`의 SHA-256은 `BF72F79519CE6915A6DCEA969674F97C86E4112298F506CAC5B589A53157EE14`, `GameService/UneekorGameService.exe`는 `AC88EA7332100D676F6E459B6629C7A562CAA6818042B2FF7284E7FE4502B3A5`다. 기존 PC에 등록한 파일과 구분한다.
- **후속 확인** · [AppTeam PC의 갱신 결과](#appteam-pc-승인본과-pixel-대조)에서 VIEW의 정상 설치 이력이 남고 현재 파일과 등록이 없는 상태를 검수했다. 단순 조회와 재진입만으로 전송·설치가 시작되지 않아야 한다.

## 모바일 설치 버튼 확인

**2026-12-24 오후 · Pixel 9 Pro와 AppTeam PC** · 모바일 `hj/new-app-test`의 `fc1c111d` 기반 작업본을 기존 검수용 앱에서 USB 8796으로 열었다. Agent에서 기존 PC를 선택하고 **다운로드 및 설치**로 들어가 [PC 상세와 같은 목록](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)을 확인했다. 조회 당시 GameDay 2026.11.9와 Refine+ 2.4.3은 최신이고 AIMY와 함께 시작 가능했다. Refine은 2.4.3 최신으로 표시됐다.

- **VIEW 2026.7.30** · 사용권은 유효하고 실행 판정은 `not_installed`였다. 목록은 `downloaded`, `release_id=null`이고 `setup_release`가 없었다. `install_supported=true`는 마지막 작업인 Refine+의 완료 이력으로도 설정된다. [앱의 제품별 판정](../../../uneekor-mobileapp/src/data/link/game-install.ts)으로 VIEW 설치를 비활성화하고 PC 런처 안내를 표시했다.
- **오전 결과와 기존 승인본** · 두 제품의 보호 기록은 작업 ID가 일치하고 종료 코드 0, `installed=true`였다. 당시 VIEW의 설치 폴더와 HKCU 제품 키가 없고 서비스의 `view-2026.7.30.claim`은 남아 있었다. 기존 승인본의 런처와 서비스가 같은 버전의 재실행을 차단했다. 앱 응답에는 개별 차단 사유가 없었다. 보호 기록, 등록, 수신 원본은 변경하지 않았다.
- **검증** · [모바일 회귀 검사](../../../uneekor-mobileapp/tests/link-install.cjs) 147건, 타입 검사와 변경 소스의 린트·포맷 검사를 통과했다. [앱 검사](../../../uneekor-mobileapp/tests/link-install.cjs)에서 다운로드 전용, 허용된 설치, 목록 갱신 직전의 옛 버튼과 중복 탭, 다른 제품 복구 중 차단을 확인했다. [클라이언트 검사](../../scripts/game-install/check-install-client.mjs)에서 두 요청 헤더와 모의 설치·업데이트를 대조했다. 실기에서는 설치기나 게임을 실행하지 않았다.
- **다음 확인** · [VIEW 설치 조건](../api/game-download.md#view-신규-설치-요청)을 만족하는 별도 PC에서 `setup_release`와 VIEW의 배포 ID가 같을 때만 설치 버튼이 활성화되는지 확인한다. Refine+는 [업데이트 조건](../api/game-download.md#refine-업데이트-요청)을 적용한다. 조회와 화면 재진입만으로 설치·전송을 시작하지 않아야 한다.

## 장비 없이 다운로드 가능 여부 확인

**2026-12-24 · AppTeam PC 반영, 선택 장비 미연결 실기 완료** · 기존 [실행 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs)는 선택한 장비 모델과 일련번호가 있어야 시작하며 장비와 제품의 사용권을 함께 인증했다. [Link 다운로드 조회](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/DownloadLicenses.cs)는 로그인한 Owner와 현재 PC만 기준으로 삼는다. 기존 런처의 수동 설치·게임 시작, Agent, 서버와 모바일의 메시지 형식은 유지한다.

- [읽기 전용 요청](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs)으로 [계정의 소프트웨어 목록](../../../uneekor-api/src/launcher/device/launcher-device.controller.ts#L195)을 조회한다. `status=activated`이고 `machine_code`가 이 PC와 일치하며 만료되지 않은 항목의 `name`을 [단품·구독별 권한](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs)에 대조한다. 장비 일련번호, 스캔 결과와 판매용 표시 이름은 사용하지 않는다. 권한이 없으면 `license_required`, 조회 실패나 판정 불명이면 `check_failed`로 처리한다.
- [Link 명령 처리기](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)가 [네 제품 목록과 GameDay 전용 요청](../../../uneekor-launcher/UneekorLauncher/Software/Availability/DownloadCatalog.cs)에 같은 기준을 쓴다. 시작·재개와 설치 허가 직전에 다시 검사한다. 정식판 버전과 배포 파일, 잠금·점유 및 Owner 허가 검사는 유지한다. 설치 후 등록·파일·런처 버전을 확인하고 이전 실행 조회를 무효화한다. 게임 시작은 기존 장비 검사를 통과해야 한다.

**격리 검증** · Link `6767b35`와 런처 `4b9c7a0` 기반 작업본. x64 Debug `target/pilot-7d6b176b/Build/Debug`의 DLL `5353763A…E035`, 서비스용 Release `target/025-link-licenses-2df3c42c/service-output`의 DLL `27B83C1D…A90E`를 빌드했다. 각 빌드 오류 0건, 경고 8,171건이다. [서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)의 등록 34건, WPF·서비스 지문, 파이프와 두 제품의 모의 설치를 통과했다.

- [다운로드 검사](#네-제품-다운로드-검증)에서 [활성 라이선스 54건](../../windows/VerifyLauncherUpdate/DownloadLicenseChecks.cs), 네 제품의 신규·업데이트 전송과 VIEW·Refine+ 설치 직전 권한 회수 차단을 확인했다. [실행 판정 298건](../../../uneekor-launcher/tests/GameAvailability/Program.cs)과 `python scripts/wpf-pilot/check_starts.py $env:LINK_WPF_DIR`의 실행 경로 96건, [장비 미설정·스캔 교체·PC 변경·재로그인](../../scripts/wpf-pilot/SessionProbe.cs)도 통과했다.
- 별도 복사본 `target/025-link-licenses-2df3c42c/offline`에서 장비 설정을 비우고 HTTP 응답과 설치 상태를 모의했다. 17개 검사에서 VIEW `setup`, GameDay·통합 Refine `update`, 최신 `current`, 다른 PC·권한 회수·조회 실패, 베타와 계정 전환 차단을 확인했다. 장비 조회와 외부 요청, 실제 설치기 실행은 0회다.

**실기 기준** · 별도 검수 PC에서 같은 Owner로 장비 미선택과 선택 후 미연결 상태를 각각 준비한다. 휴대폰에서 전송을 시작하지 않고 목록을 새로 조회한다. 두 상태에서 해당 PC의 활성 제품과 버전별 표시가 같고, 다른 PC의 권한으로 파일을 받을 수 없으며, 시작 버튼이 활성화되지 않아야 한다. [Debug 실행 경로](#로컬-debug-x64에서-실행)는 승인본으로 실행을 넘길 수 있어 실제 실행 경로와 지문을 먼저 확인한다. AppTeam PC의 [GameDay 설치 실기](#gameday-자동-설치-실기-결과)는 장비를 선택했지만 연결되지 않은 상태였다.

## 런처 3.0.4 첫 실행과 서비스 등록

**2026-12-24 · 사내 검수** · [WPF 런처](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj) 첫 실행에서 직접 동의를 받고 서비스를 등록한다. [이전 VIEW 사전 설치안](#view-시연용-사전-설치와-등록)은 종료했다. 기존 검수 PC에서는 최초 등록을 반복하지 않는다.

- **08:48~08:49 KST** · 사용자의 첫 승인 뒤 서비스와 같은 사용자 작업 두 개가 등록됐다. 재실행 로그는 `AlreadyRegistered`였다. 기존 QR을 유지했다. 이전 Pixel QA 코드는 두 설치 헤더가 없어 VIEW `fd54c8be`와 Refine+ `8aa2d43e`가 수신 전용 `start`로 들어왔다. APK 교체 없이 최신 개발 코드를 USB 8795로 불러왔다. [클라이언트 검사](../../scripts/game-install/check-install-client.mjs)는 모의 요청에서 두 헤더와 작업 종류, 공간 부족 후 새 요청을 확인한다. 선택적으로 단말의 캐시된 개발 번들에서도 설치 지원 여부를 확인한다.
- **09:00~09:06 KST** · 같은 Owner의 VIEW `setup` 작업 `73a2425c`가 보관 파일을 사용했다. 자동 실행 작업과 설치기 종료 코드 0, 보호된 결과 `installed=true`, HKCU 및 VIEW.exe 2026.7.30, 런처 설치 확인과 휴대폰 버전 확인을 대조했다. 장비 재연결 뒤 Pixel의 `Ready · Up to date`와 활성화된 `Start VIEW`를 확인했다. 게임 실행 자체는 미검수다.
- **Refine+** · 첫 `update`는 사용권 확인에서 멈췄다. 이후 `ad04bc4d`는 기존 파일을 찾아 서비스까지 도달했고 실행 작업 종료 코드 3, `disk_full`, 설치기 실행 0회였다. 당시 여유 공간 약 11.25 GiB, 서비스 계산값 20,518,962,815 B. 이후 여유 공간 40 GiB 이상을 확인했다. 직전 실패 문구는 다음 요청까지 유지된다.
- **저장 공간 안내** · [휴대폰의 게임 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에서 같은 Refine 작업을 하나로 묶어 6개 언어로 안내한다. [런처 홈·설정](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)에 경고를 표시하고 [런처 알림](#런처-다운로드-화면-동기화)에서 C 드라이브의 반올림된 여유 공간과 재시도 방법을 표시한다. 수신을 마친 해당 설치 파일에만 VIEW 6 GiB와 Refine+ 20 GiB를 권장한다. 실제 승인에는 [서비스의 공간 검사](../../windows/LinkDemo/DemoStorage.cs)를 적용한다. Pixel 실화면, 모바일 타입·린트, 웹 검사 17건과 정적 페이지 38개 빌드가 통과했다. 기존 런처 폴더의 정적 파일 486개를 새 출력과 대조하고 등록 지문 유지까지 확인했다. 실행 중인 런처는 재시작하지 않았다.

### Refine+ 2.4.3 설치 결과와 진행 표시

**2026-12-24 KST** · `Build\GameService025` 런처와 동봉 Agent가 10:20:53~55에 시작했다. 런처에 `AlreadyRegistered`가 기록됐다. 10:23:04에 실행 작업 `518aaa12`가 시작됐고 설치기 `RefineUpdate`(PID 39940)가 10:23:41부터 10:32:38까지 약 8분 56초 동작했다. 작업 실행과 설치기 종료 코드는 모두 0이었다. 서비스 결과 `installed=true`, HKCU와 `REFINE+_Run.exe`의 2.4.3 일치를 확인했다. 10:32:42에 작업이 갱신됐고 휴대폰이 `Version 2.4.3 confirmed`와 `Start Refine+`로 자동 전환됐다. 30초 유효 시간이 지난 뒤 10:34:18에 휴대폰에서 소프트웨어 상태만 새로고침해 시작 버튼 활성화를 다시 확인했다. 게임은 실행하지 않았다. PC 화면과 사용자 승인 창 발생 횟수는 직접 관측하지 않았다.

**Link 쪽 단계 구분** · 앞선 실기에서 휴대폰이 `Installing · 15.43 GiB / 15.43 GiB`를 유지했고 완료한 뒤에도 같은 용량을 표시했다. 기존 `job.phase`와 수신 바이트 전송 형식을 유지했다. [공통 작업 상태](../../windows/GameUpdateTrial/GameUpdateJob.cs)와 [런처 홈·설정](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)은 다운로드 중에만 실제 퍼센트와 용량을 갱신한다. 일시정지·전송 중단은 마지막 수치를 유지한다. 파일 확인·설치·설치 결과 확인은 단계 문구와 움직이는 게이지를 쓴다. 완료·중단·오류 시 진행 게이지를 제거한다. 설치 퍼센트와 남은 시간을 추정하지 않는다. [모바일 구현 기준](../api/game-download.md#작업-단계별-표시)을 정리했고 앱은 수정하지 않았다.

**검증과 반영** · Debug x64 DLL `90D48032…9601` 빌드와 [단계·서비스 검사](../../windows/GameService/Tests/ServiceTests.cs)를 통과했다. [WPF 하단 표시](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)는 새 Debug에 포함된다. 기존 승인본은 DLL `276E3A6B…358B`와 서비스를 유지하고 홈·설정의 정적 화면을 갱신했다. 두 폴더에 `target/025-demo-09542936/web/build`의 487개 파일이 모두 일치했다. 실행 중인 창을 재시작하지 않았다. 런처 웹 테스트 438건, 타입·서식·린트와 38개 페이지 빌드, [모의 화면 검사](../../scripts/game-install/check-launcher-transfer.mjs)를 통과했다. 홈과 설정에서 59% 다운로드, 일시정지와 중단 후 재개, 파일 확인, 다운로드 전용 완료, 설치, 결과 확인, 2.4.3 갱신과 동작 줄이기를 검증했다. 실제 다운로드·설치는 반복하지 않았다.

### 로컬 Debug x64에서 실행

**2026-12-25 21:55 KST · AppTeam PC** · 실행 중인 런처와 상주 Agent는 모두 `Build\GameService025`에 있다. 현재 설치 서비스와 등록 지문은 `D30300D4…76C1`이다. 18:15에 빌드한 `Build\Debug\UneekorLauncher.dll`은 이전 서비스 지문 `F4B19F0F…52BC`를 포함해 인자 없이 실행해도 [승인본 선택 조건](../../windows/GameService/Client/Debug/DebugGameStartup.cs)을 충족하지 않는다. 새 Debug 빌드에서 조건이 일치해도 모바일 제어 대상은 실행을 넘겨받은 승인본이다. [개발 서버 자동 선택](../../../uneekor-launcher/UneekorLauncher/WebViewModule/WebViewStaticHost.cs)은 Debug 전용이다. 웹 개발 서버만 켜면 승인본은 계속 정적 웹을 사용한다. 이번에는 실행 경로와 지문을 대조했고 Debug를 다시 실행하지 않았다.

**2026-12-25 · 로컬 웹과 F12 확인** · 기존 런처 메뉴에서 **런처 종료**를 선택하고 웹 개발 서버를 켠 상태에서 `Build\Debug\UneekorLauncher.exe /restart 0`을 실행했다. 인수가 있으면 [Debug 진입점](../../windows/GameService/Client/Debug/DebugGameStartup.cs)은 승인본으로 넘기지 않는다. `localhost:3004`에서 장비 없이 소프트웨어 메뉴가 활성화됐고 Refine+ 상세에서 F12로 WebView2 개발자 도구를 열었다.

같은 PC의 `GameService025` 상주 Agent는 서울 DEV와 연결을 유지했다. [파이프](../../windows/Shared/AgentPipe.cs)는 [같은 빌드 폴더의 런처와 Agent](../../windows/GameService/Client/GameAgent.cs)를 확인한다. Debug 동반 Agent는 종료 코드 1로 끝났고 설치 서비스 등록 검사도 `Conflict`였다. 이 상태에서 Debug 창을 휴대폰으로 제어할 수 없다. 원격 검수는 Debug를 정상 종료하고 기존 승인본을 실행해 **설정 → Uneekor Link → 연결됨**을 확인한 뒤 진행한다. PC 재등록이나 서비스 교체는 하지 않았다.

**2026-12-24 · 개발 PC** · 이전 Debug는 일반 Agent를 사용해 모바일에 설치 기능을 알리지 못했다. 인접 [WPF 프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj)의 [Debug 설정](../../windows/GameService/Client/Debug.props)에서 서비스, 지문, 호환 Agent와 [WPF 설치 코드](../../windows/GameService/Client/GameService.props)를 함께 빌드한다. 기존 빌드 이벤트의 폴더 삭제, 강제 종료와 압축 해제를 생략한다. 정식 Release에는 이 설정을 적용하지 않는다.

1. 기존 런처가 실행 중이면 트레이에서 종료한다. Visual Studio 2022에서 `UneekorLauncher.sln`의 `UneekorLauncher`를 시작 프로젝트로 선택해 일반 권한으로 Debug x64 F5를 누르거나 `C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe`를 인자 없이 직접 실행한다.
2. 이 PC는 최초 승인한 `Build\GameService025`에 서비스 등록이 묶여 있다. [Debug 시작 코드](../../windows/GameService/Client/Debug/DebugGameStartup.cs)가 현재 사용자, 실행 중인 서비스, 지정된 형제 폴더의 경로와 EXE·DLL·런타임 설정·종속 파일·서비스 지문을 확인한 뒤 승인본에 실행을 넘긴다. 이때 Debug 프로세스는 종료되므로 이후 WPF의 새 Debug 중단점은 동작하지 않는다. 승인본과 등록 정보를 덮어쓰지 않는다.
3. 미등록 PC는 Debug 자체에서 [최초 안내](#신규-pc의-최초-검수-순서)를 진행한다. 동일한 Debug 경로와 지문으로 등록된 PC도 Debug 자체에서 실행한다. 등록 후 바이너리가 달라지면 기존 승인을 자동으로 옮기지 않는다. 서비스 미승인·중지·불일치 상태에서 설치를 허용하지 않는다. QR 연결은 계속 사용할 수 있다.
4. 기존 검수 PC에서는 런처의 `AlreadyRegistered`, 승인본 아래 `LinkAgent\UneekorLinkAgent.exe`와 휴대폰의 온라인 상태를 확인한다. [Refine+ 설치](#refine-243-설치-결과와-진행-표시)가 끝난 PC는 업데이트를 반복하지 않는다.

**빌드 및 검사** · Visual Studio 2022 MSBuild로 별도 시연 옵션 없이 기본 Debug x64 경로에 빌드했다. DLL `3BCD1E58…CCF3`, 서비스 `EEB33B38…F562`, 호환 Agent DLL `7C7CF44F…D8D4`였다. [검사 프로그램](../../windows/GameService/Tests/ServiceTests.cs)으로 두 출력의 등록 검사 34건, WPF 시작 메서드와 서비스 지문, 파이프, VIEW·Refine+ 모의 설치를 확인했다. Debug 진입점에서 기존 승인본 선택과 다른 경로 거절도 확인했다. 이 검사에서는 런처를 띄우거나 설치기를 실행하지 않았다. Debug 검사에 쓰는 `GameServiceBuild`는 `C:\work\uneekor-launcher\UneekorLauncher\obj\LinkGameDebug`다.

### 신규 PC의 최초 검수 순서

1. 사용자가 `C:\work\uneekor-launcher\Build\GameService025\UneekorLauncher.exe`를 일반 권한으로 직접 실행한다. [첫 화면](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.GameService.cs)에서 **게임 자동 설치** 안내가 한 번 나오는지 보고 **예**를 누른다. 동일한 Windows 계정에서 `UneekorGameService.exe`에 관리자 승인을 한 번 한다. 회사 코드 서명이 없어 게시자가 확인되지 않을 수 있다.
2. Windows 서비스 `UneekorLauncherGameInstall025`가 실행 중인지 확인한다. 런처 완전 종료와 재실행 후 안내와 UAC가 없어야 한다. 기존 Owner 등록을 유지한다. 거절·취소하면 이후 일반 실행에서 다시 안내한다. 중지된 서비스와 같은 이름의 다른 서비스는 재등록하지 않는다.
3. 같은 Owner와 선택된 장비, 정식판 설정으로 로그인한다. 여유 공간을 고려해 **Refine+ 업데이트**를 먼저 누른 뒤 **VIEW 설치**를 권장한다. 기존 수신 작업 `05b8e220`과 `892f2f11`의 등록·계정·배포 정보가 맞을 때 재사용한다. 다운로드 전용인 `start`에는 설치 권한이 없다. 설치 요청별로 최종 허가 1회, 실행 1회, 추가 PC 조작과 UAC 0회를 확인한다.
4. 설치기 종료 0, HKCU와 실행 파일, 런처 버전이 각각 2.4.3과 2026.7.30이어야 한다. 휴대폰과 런처 홈·설정에서 재조회하고 장비·사용권 조건 충족 시 실제로 시작한다. 장비 미연결은 실행 조건으로 표시한다. 설치 결과 불명확 시 `.claim`을 보존하고 재실행하지 않는다.

**구현 경계** · [시연 빌드](../../windows/GameService/Client/GameService.props)에서만 런처 자동 교체와 바로가기 수정을 생략한다. [등록 흐름](../../scripts/wpf-pilot/registration/RegistrationFlow.cs)은 동의 직전과 등록 직후에 Windows 상태를 다시 확인한다. [서비스 등록 코드](../../windows/GameService/ServiceRegistration.cs)는 현재 콘솔 계정으로 Program Files에 서비스 자신과 등록 정보를 기록한다. 동일 SID의 대화형 실행 작업 `.VIEW`, `.RefinePlus`를 함께 등록한다. [서비스](../../windows/GameService/GameInstallService.cs)가 런처 경로와 지문, 사용자 및 세션, 프로세스와 작업 ID를 대조해 해당 작업을 호출한다. 사용자 레지스트리를 유지하도록 [실행 도구](../../windows/RefineUpdater/Program.cs)가 같은 사용자 세션에서 동작한다. 예약 시각과 로그인 트리거는 없고 암호를 저장하지 않는다. 서비스가 승인한 작업과 일치하지 않으면 설치할 수 없다.

**휴대폰과 분리** · [호환 Agent](../../windows/GameService/Client/GameAgent.cs)는 서비스와 독립적으로 시작한다. 기존 서울 Agent가 실행 중이면 정상 종료 신호로 프로필을 인계받고 런처가 종료되면 잠금을 돌려준다. 기존 감시 도구와 시작 설정을 유지한다. 기존 설정이 없는 PC만 별도 시연 프로필을 쓴다. [원본 파일 조회](../../windows/GameService/Client/RetainedPackage.cs)는 기존 작업을 읽기 전용으로 취급한다. 새 작업은 `%LOCALAPPDATA%\Uneekor\LinkGame025\Downloads`에 기록한다. 런처와 서비스에서 파일 지문을 확인하고 정식 게임 설치기 서명, Refine+ 고정 목록 서명 및 [Owner 최종 허가](../../windows/GameUpdateTrial/GameDayRefine.cs)를 요구한다. 정식 [배포 검증](../../windows/RefineUpdater/Deployment.cs)은 회사 서명 검사를 유지한다.

**최초 실행 전 검증** · x64 Release 3.0.4.0의 EXE SHA-256 `A4258C7E…6B10`, DLL `276E3A6B…358B`, 서비스 EXE `EEB33B38…F562`, 호환 Agent DLL `7C7CF44F…D8D4`. [등록 및 모의 설치 검사](../../windows/GameService/Tests/ServiceTests.cs)에서 34개 등록 검사, 실제 실행본의 시작 메서드와 서비스 지문, 로컬 파이프 상호 확인, 두 제품별 정상·거부·결과 유실·버전 불일치·공간 부족과 중복 억제를 확인했다. [작업 정의 검사](../../windows/VerifyRefineSetup/Program.cs)에서 시연용 및 정식용 XML과 메모리 등록·복구를 검증했다.

## 서비스 빌드와 검사

**일반 권한 Windows x64 콘솔**에서 [서비스 단독 검사](../../README.md#025-런처-첫-실행과-게임-설치-서비스)를 실행한다. .NET 8 Windows Desktop을 대상으로 빌드할 SDK와 NuGet 의존성이 필요하다. 아래 WPF 빌드는 생략할 수 있다.

- [서비스와 테스트가 공유하는 소스](../../windows/GameService/ServiceSources.props)는 RefineUpdater, GameUpdateTrial의 패키지·작업 정의, LinkDemo의 공간 검사와 `refine-space.json`이다. 설치기나 시연 프로그램 전체를 빌드하지 않는다.
- [테스트 프로젝트](../../windows/GameService/Tests/ServiceTests.csproj)는 [서비스 프로젝트](../../windows/GameService/UneekorGameService.csproj)를 먼저 게시한다. 단일 EXE를 게시한 직후 `WriteGameServicePin`이 그 SHA-256으로 `GameServicePin.g.cs`를 만든다. 기본 경로는 `windows/GameService/Tests/obj/Release/net8.0-windows/service-build/`다. 생성 파일은 커밋하거나 다른 빌드에서 복사하지 않는다.
- 인자가 없으면 모의 등록·서명 목록·로컬 파이프·설치 상태를 검사한다. 런처 폴더를 넘기면 WPF 시작 메서드와 런처 DLL에 기록한 지문, 동봉 서비스와 시험 빌드의 지문까지 대조한다. 런처를 실행하지 않는다.

**새 PC에서만 전체 빌드** · 인접 웹의 `jm/link-test`(`510cd59c8`에서 Link 설정·다운로드 알림 파일 확인)와 [WPF 프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj), `Build\Debug`의 보조 DLL과 `UneekorLauncher\obj\x64\Debug\Interop.IWshRuntimeLibrary.dll`을 준비한다. [빌드 스크립트](../../scripts/game-install/build-launcher-service.ps1)는 `target\025-service-start`에 서비스와 지문, 호환 Agent를 만든 뒤 `..\uneekor-launcher\Build\GameService025`에 출력한다. 등록된 위치를 덮어쓰면 지문이 바뀐다. 마지막 명령만으로 기존 빌드를 확인할 때는 같은 빌드의 절대 경로를 `GameServiceBuild`에 지정한다.

```powershell
$stage = Join-Path 'target' ('025-demo-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $stage
node scripts/game-install/build-demo-web.mjs $stage --static-only
.\scripts\game-install\build-launcher-service.ps1 -WebRoot "$stage\web\build"
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false "-p:GameServiceBuild=$PWD\target\025-service-start" -- ..\uneekor-launcher\Build\GameService025
```

**2026-12-24 재현 확인** · 기존 `target`·`bin`·`obj`와 인접 프로젝트 없이 소스 48개만 복사해 .NET SDK 9.0.314에서 실행했다. 모의 등록 34건, 양방향 파이프와 VIEW·Refine+ 각각 정상·거부·결과 유실·버전 불일치·공간 부족 5건 통과. 별도 경로에 게시한 EXE와 생성 지문은 단독 검사 및 기존 3.0.4 검수본(`EEB33B38…F562`)과 일치했다. 런처는 읽기 전용으로 대조했고 지정한 폴더에 지문이 없으면 빌드가 중단되는 것도 확인했다. WPF 재빌드·서비스 등록·실제 설치는 하지 않았다.

## PC와 Android 양방향 제어

**2026-12-24 · 전송만 검증** · [보관본으로 시험](#gameday-다운로드만-검증)하며 기존 계정·서울 DEV를 유지했다. 설치 허가는 이 시험에 포함하지 않는다.

- 임시 Android 앱의 PC 탭에서 전송을 시작한다. [검수 화면](../../scripts/game-install/launcher/transfer-controls.jsx)은 런처 웹의 홈 카드와 설정 행을 같은 WebView2에 표시한다. [격리 호스트](../../windows/VerifyWpf/GamePage.cs)가 로컬 화면의 구독·제어 메시지를 WPF의 `HandleDownloadView`로 전달한다. 수동 설치·실행은 연결하지 않는다.
- 제어 검사(`scripts/game-install/android-download.mjs`)는 PC 홈 정지 → PC 화면 새로고침과 앱 PC 탭 재진입 → 폰 재개·정지 → PC 설정 재개·취소 순으로 진행한다. 멈춘 시점의 작업 ID·순번·수신량과 양쪽 표시, 재구독 후 새 화면 ID, 재개 시 파일의 시작 위치를 대조한다. 다음 전송의 취소는 폰에서 요청한다. 마지막 새 작업의 두 파일은 이전 수신 기록과 크기·해시를 대조한다. 모든 작업에서 설치 허가와 설치기 실행은 0회여야 한다.
- [앱 제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에서 제품 조회는 업데이트 필요 또는 미설치인데 이전 다운로드 목록이 최신이라고 응답하는 상황을 재현했다. 충돌하는 최신 문구와 버전만 숨기고 제품 조회 결과를 유지한다. 정상 최신 표시는 유지한다. [회귀 검사](../../../uneekor-mobileapp/tests/link-install.cjs) 포함 Link·PC 80건, 앱 타입·해당 컴포넌트 린트와 서식 검사 통과. Refine+ 홈과 설정의 진행·정지·검사·다운로드 완료와 모의 설치 후 2.4.3 표시도 브라우저에서 확인했다.

**07:37 KST · 격리 연동 통과** · 에뮬레이터에서 임시 계정으로 로그인하고 카메라 QR과 WPF Owner 승인을 확인했다. `target/025-transfer-controls/download-qczagY/`의 `result.json`, `receipt.json`과 화면 20장을 대조했다. 시연 자료(`scripts/game-install/transfer-report.mjs`)로 같은 폴더에 만든 `index.html`은 외부 요청 없이 브라우저에서 10단계 이동·방향키·버튼과 폭 390px을 확인했다.

| 검수 단계 | 결과 |
| --- | --- |
| 런처 홈 정지와 양쪽 재진입 | 작업 `283dc12e`, 순번 25, 92,344,552 B 유지. 화면 ID만 교체됐다. 앱 88.07 MiB, 홈·설정 88.07 MB로 두 구현 모두 1024 기준이다. |
| 폰 재개·정지, 설정 재개·취소 | 두 번째 정지 138,481,896 B. EXE 69,864 B를 뺀 데이터 파일의 92,274,688 B와 138,412,032 B부터 각각 재개했다. 전송 중에는 각 화면의 조회 시점에 따라 수신량이 달랐고 정지 후에는 일치했다. |
| 폰에서 새 작업 취소와 최종 수신 | `517ffd0b`는 42,012,904 B에서 취소됐다. 새 작업 `f0a82b48`은 7,681,888,456 B 완료, 두 SHA-256 일치. 발행자 확인 상태는 `hash_unverified`다. 설치 허가·실행 0회, 기존 버전 표시 유지. |

**검수 환경** · 임시 Rust 도구가 없어 12월 23일 17:26의 `target/debug/link-server.exe` SHA-256 `210DB3CB…4CCA`를 재사용했다. WPF `target/pilot-0e90b94c/Build/Debug` DLL `AAB1F546…FFC2`, `target/025-transfer-controls`의 Agent DLL `FDCF317D…B756`과 VerifyWpf DLL `6EB69E05…149E`는 새로 빌드한 뒤 `-TransferControls -SkipBuild`로 실행했다. 임시 Android APK `C6AB3288…A912`. 공통 파이프, GameDay PowerShell 모의 검증과 Node 120건, API 문서 23건·정적 파일 18개 통과. 에뮬레이터와 임시 프로필은 정리됐다. 기본 Agent와 감시 도구, VIEW·Refine+ 보관본, Refine+ 2.4.2는 유지했다.

**다음 실기** · 기존 Pixel QA와 검수 Agent·런처가 준비되고 안전하게 중단할 별도 전송이 있을 때 [양쪽 화면](#런처-다운로드-화면-동기화)에서 같은 순서를 확인한다. 이때 Refine+ 복원 후 최신·업데이트 필요 중복 표시가 사라졌는지도 확인한다. 기존 PC의 기본 Agent를 중단하거나 서울을 변경하지 않는다. GameDay 설치기 두 후보 입력을 다시 확인했으며 배포 EXE 누락과 전용 도구 포함 미확인은 그대로다. 별도 PC는 [이전 버전과 보관 파일 확인](#별도-pc에서-상태-비교)부터 시작한다.

## 격리 검증 명령

[네 제품](#네-제품-다운로드-검증) · [VIEW](#view-설치-파일-재사용-검증) · [Refine+](#refine-업데이트-검증) · [GameDay](#gameday-다운로드만-검증) · [모의 화면](#기존-브라우저-검증) · [GameDay 보류 조건](#기존-무인-업데이트-후속-작업)

일반 권한 Windows에서 원본 서버 요청과 서비스 등록 없이 검사한다. 모의 화면에는 Node 24, 런처 카드에는 인접 웹 의존성도 필요하다.

### 네 제품 다운로드 검증

정식판 GameDay·Refine·Refine+·VIEW의 `start`는 파일만 받는다. 서버 `LINK_GAME_DOWNLOAD=1`과 WPF `UNEEKOR_LINK_GAMEDAY_DOWNLOAD=1`이 모두 필요하다. 앱 PC 탭의 **이 PC의 소프트웨어**와 런처의 홈·설정에서 같은 작업을 확인한다. 같은 Refine 배포는 한 줄로 합친다. 등록된 Owner와 PC의 로그인·버전·사용권을 확인한다.

[격리 WPF](../legacy.md#pc-공유-wpf와-webview2-검증)에서 수신·제어와 검수 Agent 동시 기동 차단을 검사한다. 웹은 인접 런처 웹 의존성과 Playwright Chromium을 준비한 뒤 `node scripts/game-install/check-launcher-transfer.mjs`로 검사한다. 별도 Chromium은 `LINK_TEST_CHROMIUM`으로 지정한다.

```powershell
$build = .\scripts\wpf-pilot\Build.ps1 -GameUpdateTrial
$env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
dotnet run --project windows/VerifyLauncherUpdate -p:NuGetAudit=false -- --downloads
dotnet run --project windows/VerifySetup -p:SeoulRelease=true -p:NuGetAudit=false -- --review-lock
```

### GameDay 다운로드만 검증

[격리 Android 환경](025-wpf-game-update.md#격리-wpf와-모바일-시험)과 보관 파일을 준비한다. 아래 명령의 결과 폴더는 실제 출력으로 바꾼다.

```powershell
.\scripts\game-install\run-link-trial.ps1 -TransferControls
node scripts/game-install/transfer-report.mjs target/025-transfer-controls/download-XXXXXX
```

`index.html`의 10단계와 [재개 위치·화면](#pc와-android-양방향-제어)을 대조한다. 수신 복구만 보려면 `-TransferControls` 대신 `-CacheRecovery -Android -WebSnapshot`을 사용한다. `target/qa-025`의 두 파일과 [이전 수신 기록](#실제-파일-수신과-화면)이 필요하다.

### VIEW 설치 파일 재사용 검증

위 검수 WPF를 준비한 뒤 `dotnet run --project windows/VerifyLauncherUpdate -p:NuGetAudit=false -- --view-cache <작업폴더>`로 `installer.part`가 있는 폴더를 지정하면 다운로드나 설치기 실행 없이 임시 복사본과 원본의 크기·SHA-256 및 설치기 버전을 확인한다. 임시 공간은 약 1.3 GiB가 필요하다.

### Refine 업데이트 검증

위 `--downloads` 검사에는 설치 결과를 모의하는 시험이 포함된다. 아래 검사는 실제 설치기 실행과 Windows 작업 등록 없이 진행한다. 첫 명령은 현재 계정의 `%LOCALAPPDATA%\Uneekor\Link\GameDay` 아래에 완료된 동일 패키지가 하나 있을 때 사용한다. 보관 중인 상위 폴더를 인자로 지정할 수도 있다. 두 번째 검사는 로컬 디버그 서버 빌드, Node.js 24, `scripts/account-qr` 의존성, OpenSSL과 Caddy가 필요하다.

```powershell
node scripts/game-install/inspect-refine.mjs
node scripts/game-install/verify-refine.mjs
```

### VIEW 최초 승인 검증

**정식 배포용 입력 검사**다. 이전 설치기 후보와 회사 서명본이 대상이다. 위 `LINK_WPF_DIR`로 작업 정의와 메모리 모의 등록을 검사한다. `-SyntaxOnly`는 설치기를 만들지 않는다.

```powershell
dotnet build windows/RefineUpdater -c Release --artifacts-path target/025-approval-view
dotnet run --project windows/VerifyRefineSetup -c Release
.\scripts\game-install\prepare-view-setup.ps1 -SyntaxOnly -Launcher $env:LINK_WPF_DIR -Updater target/025-approval-view/bin/UneekorRefineUpdater/release
node scripts/game-install/verify-refine.mjs --view
```

배포용 입력은 일반 권한에서 `.\scripts\game-install\prepare-view-setup.ps1`로 확인한다. 기본 입력은 [설치기 후보](#런처-설치기와-전용-프로그램)의 `Deploy\Launcher`와 `Deploy\RefineUpdater`다. `-Launcher`와 `-Updater`로 별도 폴더를 지정할 수 있다. 회사 서명된 EXE·DLL, deps.json, runtimeconfig.json과 런처 종속성이 필요하다. 검사를 통과하면 `target/025-approval-view` 아래에 별도 설치기 소스와 입력을 준비한다. 전체 런처 설치기의 빌드·서명·실행은 포함하지 않는다.

### GameDay 업데이트 권한 시험

[기존 설치기의 반복 승인 문제](#기존-설치기-관리자-승인-검증)만 확인한다. Windows x64의 일반 권한 PowerShell에서 NSIS 3, .NET SDK와 .NET Framework 4.8 참조 어셈블리를 사용한다. 인자 없이 `.\scripts\game-install\verify-update-approval.ps1`을 실행하면 모의 설치기 두 개, 설치 화면 생략, 로그인 세션·프로필, 권한 상승 필요 오류와 작업 정의를 검사한다. 작업 등록과 관리자 권한 요청은 없다. 기록은 `target/025-approval/<검수 ID>/checks.txt`에 남는다.

`-TemporaryTask`는 사용자가 직접 승인하는 최초 등록·원복 실기다. [완료한 시험과 중단 시 원복](#기존-설치기-관리자-승인-검증)을 확인하고 기존 PC에서 반복하지 않는다.

### GameDay 원격 업데이트와 기존 런처 화면

[격리 WPF와 모바일 시험](025-wpf-game-update.md#격리-wpf와-모바일-시험) 환경에 NSIS 3, .NET Framework 4.8 참조 어셈블리와 인접 런처 웹이 필요하다. [모의 Owner 요청](#owner-업데이트와-기존-런처-화면)과 [시험 패키지](#런처-설치기와-전용-프로그램)를 별도로 검증한다.

```powershell
.\scripts\game-install\run-link-trial.ps1 -RemoteUpdater
.\scripts\game-install\verify-game-updater-bundle.ps1
```

`node scripts/game-install/remote-updater-report.mjs <결과 JSON 경로>`로 `target/025-remote-updater/`의 화면과 지문을 대조한다. [Android](#android-버튼과-전용-프로그램)는 `target/025-remote-android/android-update-<세션>/result.json`을 전달한다. [보관본 복구](#보관본으로-중단과-복구-검증)는 `verify-launcher-update.ps1 -RemotePair -ArchiveTrial`로 확인한다. `-TemporaryTask`를 붙이는 [등록 실기](#windows-작업-등록과-원격-요청-검증)는 별도 승인 대상이다.

## VIEW와 Refine 배포 준비 이력

**12월 23~24일 전환 전 기록** · 아래 경로는 당시 정식 배포 준비와 수동 복원 근거다. 현재 사내 검수는 [런처 첫 실행](#런처-304-첫-실행과-서비스-등록)을 따른다.

### VIEW 시연용 사전 설치와 등록

2026-12-24에 별도 설치기와 [동의 키](../../windows/Shared/ViewSetupConsent.cs)를 쓰는 방안을 검토하다가 런처 직접 등록으로 전환했다. 당시 기존 런처 2.3.4.0, 기본 Agent와 Refine+ 2.4.2를 확인했다. 보호 경로의 런처·전용 도구, VIEW 동의 키·설치 폴더·등록은 없었다. 작업 `892f2f11`의 1,380,713,424 B 파일과 SHA-256은 일치했다. 사전 설치는 실행하지 않았다.

### 서명본 준비와 최초 승인 검수

**12월 23일 18:08 KST · 정식 배포 보류** · 검수 PC와 서울 DEV는 [17:32 상태](#최초-승인-한-번과-view-무인-설치)를 유지했다. 설치된 서명 런처는 2.3.4.0이고 새 검수본 네 파일은 미서명이다. 후보 설치기의 `Deploy`에 회사 서명 3.0.4.0 런처·UneekorRefineUpdater의 EXE와 DLL, 런타임·종속성, 정적 웹과 x64 WebView2 로더가 필요하다. [입력 검사](#view-최초-승인-검증)를 생략하거나 테스트 키를 등록하지 않는다.

- **최초 설정안** · 준비 스크립트(`scripts/game-install/prepare-view-setup.ps1`)는 후보 두 개의 격리 사본에 VIEW 선택 항목(`windows/LauncherSetup/LinkView.iss`)과 바로가기·등록 경로, 갱신 후 일반 권한 실행을 연결했다. 서명과 복원 준비 후 대화형 설치에서 한 번만 승인한다. 기존 보호 폴더는 유지한다.
- **등록 조건** · [기존 클라이언트](../../windows/GameUpdateTrial/GameDayRefineClient.cs)와 [설정 도구](../../windows/RefineUpdater/Setup.cs)는 콘솔·승인 계정의 SID, [보호 경로와 서명](../../windows/RefineUpdater/Deployment.cs), 설치 가능 여부와 작업 정의를 검사했다. `%ProgramFiles%\Uneekor\Launcher\UneekorLauncher.exe` 옆 `RefineUpdater\UneekorRefineUpdater.exe`로 요청 시에만 실행한다. [HKLM 64비트 동의](../../windows/Shared/ViewSetupConsent.cs)에 맞는 사용자만 VIEW `--enable-view <SID>`, [Refine+ 서명 확인](#refine-무인-업데이트) 후 `--enable <SID>`를 허용한다. Debug·암호 저장·UAC 우회는 금지한다.
- **정식 검수 조건** · 기존 검수 환경 변수를 유지하고 같은 사용자로 새 Agent와 보호된 WPF를 일반 권한으로 시작한다. Pixel의 [setup_release](../api/game-download.md#view-신규-설치-요청) 한 번에 캐시 재사용, 원본 요청 0회, Owner 허가·실행 각 1회, 추가 UAC·창 조작 0회와 종료 0을 확인한다. VIEW 2026.7.30의 서명·파일·HKCU·시작 판정·앱 결과가 일치해야 한다. 재부팅 뒤 동의 유지와 해제 후 원복은 미검수다.

| 12월 23일 격리 검수본 | 결과 |
| --- | --- |
| Inno Setup 6.7.3 · [Windows 작업 정의](../../windows/VerifyRefineSetup/Program.cs) | 출력 없이 컴파일, 삽입 위치 2곳과 계정·Program Files 권한 확인. 서명·입력 누락 차단. 메모리에서 제품별 등록 1회·요청 2회, 중복·변조 거부, 비활성 유지, 제거·실패 정리를 확인했다. [임시 작업 2/2](#기존-설치기-관리자-승인-검증)는 별도 모의 NSIS 시험이다. |
| `target/pilot-958a1cad/Build/Debug` WPF DLL `571F27C7…8E78`, `target/025-approval-view/bin` Agent Release DLL `B932035C…AD8D`, 설정 도구 Release DLL `A82443F2…9639` | 네 제품·모의 설치 16건, 전송 32건, 복구 14건, Agent·감시 도구 배타 실행, VIEW Owner 허가·Member 거부 통과. VIEW 백업 복사·해시·버전·서명 확인, HTTP·승격·실제 등록·설치·배포 0회. |
| 18:10 `target/pilot-685cc4b4/Build/Release` WPF DLL `9E7AD805…03FF` | 미서명, 정적 웹 제외. 빌드·파이프 메타데이터, API 문서 23건·정적 파일 18개 통과. |

### 최초 승인 한 번과 VIEW 무인 설치

**12월 23일 17:45 KST · 복원 기준** · 당시 검수 PC는 수신 전용이었다. 최초 설정에서만 승격하고 폰 요청에는 추가 승인을 받지 않기로 했다. 수동 설치와 모의 결과는 원격 성공에서 제외한다. 불명확한 결과는 `repair_required`와 실행 기록을 유지한다.

**원본 보존** · 17:43에 `%LOCALAPPDATA%\Uneekor\Link\GameDay`의 완료 작업 `b545f2aa`·`c3f8f9b3` 폴더가 없었다. 같은 UID 재로그인 시 삭제되는 동작은 재현했으나 당시 원인은 미확정이다. [로그인 교체](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs) 시 이전 권한을 만료하고 같은 계정의 파일·작업만 보존한다. [검증](../../windows/VerifyLauncherUpdate/ProductDownloads.cs)에서 재사용·중단 복구와 로그아웃·계정 변경 시 정리를 확인했다.

`target/025-live-1223/received/`에 원본과 수신·보호 기록을 보관했다. [12월 25일 정리](#테스트-다운로드-정리) 후에는 기록만 남았다. 기록을 삭제하거나 외부에 공유하지 않는다.

| 제품과 폴더 | 보존 당시 확인 |
| --- | --- |
| VIEW `892f2f11-bc2a-47a3-ac00-ea0ca0b3361b` | 1,380,713,424 B, 기존 SHA-256 일치, 서명 Valid |
| Refine+ `05b8e220-4f49-4131-90fd-0a48ee22f243` | EXE 299,360 B, 데이터 16,571,794,151 B, 두 SHA-256 일치 |

**PC 직접 설치 및 복원** · 공식 캐시를 검증한 뒤 Windows 승인으로 실행했다. 17:13 VIEW `/S /D=C:\Uneekor\VIEW`, PID 29496, 종료 0, HKCU와 `VIEW.exe` 2026.7.30, 방화벽 6개 규칙 반영. 17:21–17:28 Refine+ `RefineUpdate.exe`는 무인 인자 없이 PID 44228, 종료 0, HKCU와 `REFINE+_Run.exe` 2.4.3. 둘 다 서명·해시·WPF `LocalChecks.Installation` 검사 통과. Pixel에서 두 설치 버전을 확인했고 장비 연결 후 Refine+의 Ready/Start를 확인했다. VIEW 시작 가능 판정과 실제 게임 실행은 미확인이다. 사용자가 VIEW를 제거했고 요청에 따라 17:41 Refine+ 전체 파일과 등록 버전을 2.4.2로 복원해 서명과 해시를 확인했다.

**복구 자료** · `target/025-live-1223`의 `before`에 이전 Refine+ 전체 파일 26,434개, VIEW·SubVIEW 설정과 레지스트리, 방화벽 및 검수 설정, `after`에 2.4.3 전체 설치본과 해당 레지스트리·방화벽이 있다. `view-result.json`, `refine/refine-result.json`은 실행 근거다. 삭제·외부 공유 금지. 복원 시 게임과 캡처 프로그램 종료를 확인하고 현 폴더를 보존한 뒤 해당 설치본, Version과 DisplayVersion을 함께 복원하고 서명·등록을 재검증한다. VIEW는 검증한 원본으로 설치해야 한다.

**12월 23일 서울 DEV 배포와 복구** · `link-shared` 17:32 KST 서버 SHA-256 `912e35414d33d28a790fd30e1333b23cafd930e43e5c6b4e38a955d96c7a24c7`, [서비스 설정](../../deploy/shared/025-download.conf) `cefa3321…39ab`, 프록시 유지, 내부·외부 health 204. 백업 `/root/link025-setup-yVSpHFei`에 이전 바이너리와 설정, 프록시, SQLite 4개가 있다. 무결성·외래 키 및 등록/명령/수신 건수를 대조했다. 복귀 시 서비스 정지 후 기존 바이너리와 설정만 복원하고 daemon-reload·시작·상태 확인한다. 현 DB는 유지한다.

같은 Owner의 AppTeam PC `dc489378`, Pixel 9 Pro `com.uneekor.app.linkqa`와 Metro 8795, 런처 웹 개발 서버 3004. `target/025-live-1223/agent` Release `6356A174…2775`, `live/Build/Debug` WPF `B5A9E074…2F83`, `%LOCALAPPDATA%\Uneekor\Review025\setup-025-1223.json`. 두 프로세스에서 다운로드와 VIEW·Refine+ 환경 설정을 켰다. 기본 등록·자격은 유지했다. 복귀 대상은 `target/025-catalog-dev`와 `catalog-025.json`이다. 웹과 앱은 개발 서버로 반영했고 새 배포 APK를 설치하지 않았다.

**검증 구분** · Rust 106건, C# 수신 32건, 검수 WPF `pilot-c89c0cec`에서 네 제품과 VIEW·Refine+ 모의 설치 16건, 로컬 Owner·Member와 1회 허가, 실제 두 캐시의 로컬 검사, SDK·앱·웹 타입 검사, 앱 80건과 웹 480건 통과. 서울에 시험용 `gameday-install` 경로를 열지 않았다. 이날은 PC 수동 설치까지 확인했다. [Pixel의 VIEW 설치](#런처-304-첫-실행과-서비스-등록)는 다음 날이다.

### VIEW 실기와 설치 파일 재사용

**2026-12-23 16:43 KST · Pixel 9 Pro → 서울 DEV → 검수 PC** · 기존 Agent와 WPF `0CD3CC15…3F2B`에서 VIEW 2026.7.30 다운로드를 확인했다. 앞선 취소 2건과 구분되는 작업 `b545f2aa`의 요청 기록은 시작 → 일시정지(35) → 재개(36)다. 같은 ID에서 순번 333으로 마쳤다. 단일 EXE 1,380,713,424바이트(1.29 GiB), SHA-256 `4D8C8AF3DE67EFF00D1A3B362BA160942D5B01503983A6E42D320DEFCC26100A`가 수신 기록과 일치한다. Uneekor, Inc 서명이 유효하며 파일 정보는 Uneekor VIEW Setup 2026.7.30.0이다. Pixel과 런처 설정 모두 다운로드 완료·미설치, 실행 0회, VIEW 등록 키와 기본 폴더 없음. 기존 Refine+ 캐시도 유지됐다.

**원인과 변경** · 배포된 `start`는 WPF의 파일 검증이 끝나면 `downloaded`로 종료한다. 이 경로는 설치 완료 콜백을 호출하지 않는다. 새 작업본의 [PC 설치 버튼](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)은 같은 계정과 정식판·URL·버전이 맞으면 [캐시](../../windows/GameUpdateTrial/GameDayRefineClient.cs)를 재사용한다. VIEW 신규 설치와 Refine+ 업데이트만 지원한다. 파일 검사, Windows 승인과 기존 설치기, 정상 종료, HKCU와 실제 실행 파일 지문, 런처의 최신 버전 판정까지 확인한다. 휴대폰의 VIEW 요청은 아직 다운로드 전용이다. 실제 설치기에는 세 프로세스 강제 종료, 폴더 삭제와 방화벽 규칙 변경이 포함된다. [설치 위치 창과 영향](#view-설치-위치-창-확인)을 먼저 확인한다.

**일시정지 표시** · 실기에서 PC 일시정지가 앱에 보이지 않았다는 보고가 있었다. PC 기록에는 정지와 재개가 남았다. 두 조작 사이의 시간과 당시 앱이 받은 응답은 알 수 없다. [앱](../../../uneekor-mobileapp/src/features/agent/use-game-install.ts)은 수신·일시정지 중 조회 대기 시간을 1.5초에서 0.5초로 줄이고 일시적인 작업 충돌 뒤에도 같은 ID를 재조회한다. 정지 문구를 강조했다. 조회 사이에 이미 재개된 경우는 최신 상태만 표시한다. 앱 79건과 타입 검사, WPF의 로컬 제어 직후 조회·이전 순번 무시·재개 검사를 통과했다.

**16:56 KST · 격리 검증** · 새 WPF `target/pilot-c938e861/Build/Debug/UneekorLauncher.dll` SHA-256 `B0752BC3F8A1EB96DFD8A8CFCEE6C5175B301E805E4B8A16EDF8D795EA8B6E6E` 빌드 오류 0건. [VIEW 캐시 복사](#view-설치-파일-재사용-검증)에서 실물 전체 파일의 복사와 해시·버전 확인을 통과했다. HTTP 요청과 설치기 실행은 0회다. 수동 설치 버튼 이후 실제 Windows 승인·설치 결과와 수정된 앱의 일시정지 실기는 아직 확인하지 않았다. 사용 중인 검수 런처나 실사용 설치본은 교체하지 않았다.

[이후 PC 직접 설치와 복원](#최초-승인-한-번과-view-무인-설치) · [12월 24일 휴대폰 설치 결과](#런처-304-첫-실행과-서비스-등록)

### Refine 무인 업데이트

**2026-12-23 · 로컬 작업본** · Refine+ 2.4.2 → 2.4.3 한 조합을 연결했다. 서울 DEV, 사용 중인 Agent·런처·앱과 Windows 설정은 그대로다. 실제 설치기 실행 0회, 이 PC의 `HKCU\Software\Uneekor\Software\REFINE+`와 `C:\Uneekor\REFINE+\REFINE+_Run.exe`는 2.4.2다.

1. **정식 배포 조건** · 배포팀의 무인 적용 승인 자료와 2.4.2 복원 절차를 확인한다. [실제 파일 검사](#refine-업데이트-검증)로 대조한 지문과 [패키지 계약](../../windows/GameUpdateTrial/GameDayRefinePackage.cs)의 `Inventory()`가 일치해야 한다. 필요한 파일은 배포팀 공개키 `publisher.p256`(비압축 65바이트), 정확한 UTF-8 본문 `refine.json`, ECDSA P-256/SHA-256 서명 `refine.sig`(P1363 64바이트)다. 공개키는 신뢰하는 설치 경로로 별도 공급한다. 로컬 관측값이나 시험 키로 이 승인을 대신할 수 없다.
2. **설치기 연동** · [전용 프로그램](../../windows/RefineUpdater/Program.cs)과 [최초 설정](../../windows/RefineUpdater/Setup.cs)을 승인된 런처 설치기에 포함하는 작업이 남았다. 표준 사용자가 변경할 수 없는 `%ProgramFiles%\Uneekor\Launcher\UneekorLauncher.exe`와 같은 상위 경로의 `RefineUpdater\UneekorRefineUpdater.exe` 및 위 세 파일을 전제로 한다. 같은 계정으로 최초 동의한 경우에만 요청 시 실행할 Windows 작업을 등록하고, 재부팅·해제·복구를 격리 PC에서 확인한다. 현재 PC에는 이 구성이 없다.
3. **실기 기준** · [승인과 원복 조건](#권한-시험-이후-보류-항목)에 따라 게임 파일·등록 정보·방화벽을 백업하고 공간과 사용권을 확인한다. 설치기는 Refine+ 및 스윙 캡처 등 6개 프로세스 종료와 방화벽 변경을 시도하므로 해당 프로세스가 있으면 적용을 차단한다. 승인된 검수 환경에서 같은 Owner의 휴대폰으로 한 번만 요청하고 설치기 실행 1회, 추가 조작 없이 정상 종료, HKCU와 실행 파일 2.4.3, 런처 재조회 후 홈·설정의 업데이트 버튼 해제와 시작 가능 상태, 앱 결과까지 확인한다. 자동 게임 실행은 하지 않는다. 실패나 결과 유실 시 `repair_required`와 실행 기록을 보존하고 자동 재시도를 막는다.

**당시 동작** · [업데이트 요청](../api/game-download.md#refine-업데이트-요청) 때만 WPF가 완료 캐시를 재사용하거나 파일을 받고, 최종 사용권과 Owner 허가를 확인해 전용 프로그램에 실행을 허용한다. 다운로드 완료 이력만으로 설치하지 않는다. 런처에서 직접 업데이트를 눌러도 같은 세션에서 확인된 동일 배포의 두 파일이 있으면 복사하며 크기·해시를 대조하고 기존 Windows 승인 절차를 유지한다. 수동 설치 결과를 휴대폰의 설치 요청 성공으로 기록하지 않는다.

**실제 파일 확인** · 15:46 작업과 별개로 16:20에 끝난 `c3f8f9b3`의 EXE 299,360바이트와 NSIS 데이터 16,571,794,151바이트를 읽었다. EXE와 내부 실행 파일의 Authenticode 서명, 26,428개 추출 항목, 중복을 제외한 13,700개 블록의 CRC와 SHA-256 지문을 대조했다. 설치기의 등록 예정 버전과 내부 실행 파일은 2.4.3이다. 캐시 복사 시험에서 16,572,093,511바이트를 다시 검증했고 HTTP 요청과 설치기 실행은 모두 0회였다. `target/025-refine/inspection.json`은 이 PC에서 관측한 결과다.

**격리 검증** · 검수 WPF `target/pilot-6d238eb5/Build/Debug`의 DLL SHA-256은 `87C80509EEA84E6B34B03BE1CA1CB685D514AA2CD451F0322C4C1F876EED57DC`다. 네 제품 수신·복구, Refine+ 모의 정상·캐시·취소·거부·사용권 회수·버전 불일치·실패·응답 유실 8건과 재시작 검사를 통과했다. Rust 105건, 로컬 서버와 모의 Agent의 Owner·Member 및 일회 허가, C# 32건과 미리보기 1,605개 지점, 앱 78건, 런처 웹 479건을 확인했다. 모의 WebView의 홈과 설정에서 2.4.3 재조회 후 업데이트 버튼이 사라졌다. 실제 설치기의 무인 동작과 Windows 작업 등록은 아직 검증하지 않았다.

## 다운로드와 서울 DEV 배포 이력

### 네 제품 공통 다운로드

**2026-12-23 로컬 작업본** · Link `6767b35`, 3.0.4 런처 `4b9c7a0`, 런처 웹 `d792ce23a`, 앱 `9fa3dd8b`의 현재 수정·미추적 파일 기준이다. 아래 서울 DEV GameDay 전용 배포 이력과 구분한다.

**다음 실기** · [런처 다운로드 화면 동기화](#런처-다운로드-화면-동기화) 검수본에서 [Pixel 제품 판정](#pixel-refine-업데이트-버튼)과 일반 권한 3.0.4 수동 화면을 대조한다. 이 PC의 GameDay는 이미 최신이다. 신규 다운로드는 미설치 VIEW 또는 별도 미설치 GameDay 검수 PC를 사용한다. 전송을 중단해도 되는 시험 작업에서 PC와 휴대폰의 정지·재개·취소, 복구 시 같은 작업 ID와 수신량, 설치기 실행 0회와 기존 설치 상태 유지를 확인한다. 실제 Member의 403 검사는 별도 단말과 승인된 공유가 필요하다.

| 제품 | 배포명과 구성 | 정식판 선택 기준 |
| --- | --- | --- |
| GameDay | `gameday` EXE + NSISBIN | 등록 경로가 없으면 Setup, 설치된 두 실행 파일의 버전이 일치하면 Update 비교. 2026.11.9 Update는 기존 SHA-256 두 개와 전체 크기를 유지한다. |
| VIEW | `view` EXE | VIEW.exe의 버전을 비교한다. 단일 파일에 데이터 파일을 추가하지 않는다. |
| Refine | `refine` EXE + NSISBIN | 통합 전에는 별도 사용권·설치를 본다. Refine+ Setup이 2.4.0 이상이면 구형 Refine의 Update 버튼도 통합 Setup을 받는다. |
| Refine+ | `refine+` EXE + NSISBIN | 설치된 Refine+ 2.4.0 이상이면 설치본을 공유하고 활성 Plus, Refine 순서로 배포를 선택한다. 하위 사용권만 있어도 공용 파일을 받을 수 있으며 Plus 실행 권한은 생기지 않는다. |

- 12월 23일에는 계정·장비의 라이선스 검사를 함께 사용했다. [12월 24일 작업본](#장비-없이-다운로드-가능-여부-확인)은 현재 PC의 활성 라이선스로 같은 제품별 권한을 확인한다. GameDay는 개별 또는 Ultimate, VIEW는 개별 또는 Player·Pro·Champion·Ultimate, Refine은 개별 또는 Pro, Plus는 개별 또는 Champion·Ultimate 후보를 확인한다. 판정 불명·베타는 차단한다.
- 수동 다운로드의 `POST dist/software`에 모델명, 현재 버전(미설치 0.0.0), release와 setup/update를 보낸다. [수동 파일 목록](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs)을 재사용하고 PC가 공식 HTTPS 배포처의 HEAD로 파일별 크기와 강한 ETag를 확인한다. Range와 If-Range, 체크포인트와 전체 파일 SHA-256 재검사를 사용한다. 신규 배포의 SHA-256은 수신 중 계산한 값과 디스크 재검사 비교이며 발행자 서명을 대신하지 않는다. URL·경로는 앱에 전송하지 않는다.
- [런처 홈·설정](#런처-다운로드-화면-동기화)과 [모바일](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)이 한 작업을 사용한다. 수동 설치의 자동 실행 콜백은 연결하지 않는다. 수신 중에는 수동 작업 및 게임 시작과 충돌하지 않도록 런처의 작업 잠금을 유지한다. 검수 Agent는 shared 연결 시 기본 프로필의 agent.lock도 점유한다. 기본 Agent가 실행 중이면 검수 Agent는 연결하지 않으며 검수 종료 시 기존 감시 도구가 다시 시작할 수 있다.
- [격리 검사](#네-제품-다운로드-검증)에서 `target/pilot-2d04599b/Build/Debug/UneekorLauncher.dll` SHA-256 `4816370A446F1688126B940BCA3757F0A16993A6D89BF08B36A3BADDC45C41E6`로 4종 × 신규·업데이트 2가지 요청의 모의 전송, Refine 경계·자격, PC 제어와 요청 제어, 중복·잘못된 ETag 차단, 복구를 통과했다. 검수 Agent와 감시 도구 잠금은 임시 프로필에서 양방향 및 복귀를 확인했다. C# 전송 32건·복구 14건·시점 1,605개, Rust 104건·형식·Release 검사, 앱 Link·PC 76건 및 앱·SDK 타입 검사를 통과했다. 앱 린트의 기존 Axios 경고 1건은 남아 있다. 정식 배포 서버의 신규 제품별 실제 응답·전송과 Pixel 화면은 미검수다.

**14:24 KST · 기존 GameDay 회귀 통과** · 공유 소스 대조에서 검증기 복사본 차이를 발견해 전송 엔진과 새 StagingPlan을 동기화했다. 격리된 로컬 서버 `369E3B16…089D`, 검수 Agent DLL `4E23979B…DAF2`와 위 WPF로 QR 등록, Member 거부, 단일 Agent, 전송 중 WPF 종료와 복구를 검증했다. EXE 69,864 B와 NSISBIN 7,681,818,592 B 중 후자를 4,194,304 B부터 재개해 기존 SHA-256 두 개가 일치했다. 완료 후 재기동·같은 키 재조회에서 추가 수신 없이 캐시를 검사했고 임시 EXE 손상 시 `file_corrupt`로 중단했다. 설치기 실행 0회, 원본 배포처 요청 0회. 기록은 `target/025-recovery-wpf/recovery-112a75e7-ff4a-4faf-8389-e6f12966199f.json`이다. API 문서 23건·정적 파일 18개 검사 통과.

### 네 제품 서울 DEV 배포

**2026-12-23 14:43:30 KST · 다운로드 전용** · 위 작업본의 Rust 형식 검사와 테스트 104건을 통과했다. 서울 전용 프로필의 계정 끝자리 4606과 인스턴스, SSH 호스트 키를 대조했다. `link-shared`만 정지 후 교체했다. Linux x86_64 musl Release와 실행 중인 `/usr/local/lib/link-shared/link-server-download-dev-025` SHA-256은 `5a384dd6afc73466c2b01e2ae9aea1cdd44ab8d5ea181c6ab2a925fe7d22b467`다. 기존 025 설정과 Caddyfile 지문은 동일하다. 14:43:31에 기존 Agent의 v7 재연결을 확인했다.

- **백업과 원복** · 서버의 `/root/link025-catalog-wk0mTWdy/before/`에 직전 GameDay 전용 실행본 `6eccd0fa…2635`, 서비스 설정과 Caddyfile을 보관했다. `online/`과 서비스 정지 후 `final/`의 SQLite 4개는 무결성과 외래 키 검사를 통과했다. 전환 직후 PC 1대, 휴대폰 2대, 공유 1건, 설치 자격 3건, 명령·요청 키 각 294건, 다운로드 0건을 행 단위로 대조했다. 원복이 필요하면 진행 중인 작업을 확인하고 `link-shared`를 정지해 `before/link-server-download-dev-025`를 같은 실행 경로에 복원한다. 최신 DB와 프록시를 유지하고 서비스를 기동해 지문과 HTTPS, Agent 연결을 재확인한다.
- **사무실 HTTPS** · `/shared/healthz` 204, 기존 조회와 `?catalog=true` GET·POST 미인증 401, 잘못된 `?catalog=invalid` GET·POST는 전환 전 401에서 전환 후 400으로 바뀌었다. 설치 GET·POST와 다운로드 DELETE 404, 관리자 및 DEV 설치 안내 200을 확인했다. 실계정 제품 자격과 Member 403은 별도 검수한다.
- **14:51 KST 후속 검사** · 서울 DEV에서 기존 PC의 활성 v7 세션 1개와 health 204, 다운로드 0건을 재확인했다. 별도 `target/025-catalog-dev/catalog-smoke.mjs`로 로컬 서버 `369E3B16…089D`, 임시 QR 계정, SDK, 모의 Agent를 연결했다. 온라인·오프라인 Member의 목록 GET·POST 모두 `403 owner_required`, Agent 전달 0회였다. Owner는 네 제품별 동일 키 재전송과 정지·재개·취소·재조회에서 같은 ID와 실행 0회를 확인했다. API 문서 검사 23건, 정적 파일 18개 통과.
- **Pixel 9 Pro** · Link QA의 App Team 계정에서 AppTeam PC(`4064331e`)가 보이고 다른 휴대폰이 등록돼 있다는 안내를 확인했다. [일반 등록 관리](023-developer-reset.md#반복-테스트)는 현재 PC의 중단된 제품 조회 2건과 이전 해제 PC의 과거 명령 15건이 `unknown`이라 초기화를 차단한다. 현재 두 건(`f19729ae`, `c235a62e`)은 서버 수신 기록과 Agent의 `interrupted` 완료 저널이 일치한다. 백업의 메모리 사본에서 Owner 휴대폰 1대와 PC 1대, 해당 PC의 공유 1건만 해제하고 다른 계정의 휴대폰, 설치 자격과 명령·요청 키를 보존한 뒤 롤백했다.
- **실기 검수본** · `target/025-catalog-dev/Build/Debug/UneekorLauncher.dll` 3.0.4.0 `5E8EE18A…2F52`, `target/025-catalog-dev/agent/UneekorLinkAgent.dll` Release `EB0827D3…6D82`를 별도 빌드했다. 런처의 Link·Software 소스를 대조했고 검수 복사본에서만 자동 업데이트와 바로가기 갱신을 생략했다. 검수 시 기본 Agent와 중복 없이 연결하고 종료 후 기존 프로필 복귀를 확인한다. 실사용 설치본과 게임은 변경하지 않았다.

**14:54 KST · AppTeam PC 재등록을 위한 초기화 완료** · 요청자가 확인한 기존 PC(`4064331e`) 1대, Owner 휴대폰 자격 1건과 해당 PC의 승인된 Member 공유 1건을 해제했다. 일반 관리자 경로가 과거 미확인 명령을 차단해 서울 DEV에서 대상과 중단 수신 기록을 재대조하고, 진행 중인 명령·다운로드·Agent 교체 예약이 없을 때 `link-shared`를 잠시 정지했다. `/root/link025-catalog-wk0mTWdy/before-reregister-OeDkpfOr/`에 SQLite 4개를 백업하고 단일 트랜잭션으로 등록 및 첫 등록 표시를 정리했다. `admin_account_resets` 작업 `ca0e56ae-e64c-4c07-af53-e648a25a2c1c`의 결과는 `removed`다.

- 직후 등록 PC 0대, 공유 0건, 다른 계정의 휴대폰 1대와 설치 자격 3건 유지. 기존 명령·요청 키 각 294건과 중단 기록을 그대로 보존했다. 무결성·외래 키 검사 통과, 동일 실행본 재기동과 HTTPS 204 확인.
- PC에서 **이 PC 등록**, App Team으로 로그인한 Pixel에서 **Scan QR code**가 나타났다. 기존 이름 `AppTeam PC`를 입력하고 새 QR을 표시했다. 스캔 후 같은 계정의 신청을 PC에서 승인하면 새 등록 ID가 발급된다. 기존 Member가 다시 접근하려면 별도 신청과 승인이 필요하다.

### Pixel Refine 업데이트 버튼

**2026-12-23 15:34~15:47 KST · 서울 DEV** · AppTeam PC의 새 등록 `dc489378`과 이전 `4064331e`의 Owner와 설치 자격이 일치하고 해당 Owner의 등록 단말이 1대임을 대조했다. 재등록과 초기화를 반복하지 않는다. Pixel 9 Pro Link QA 1.0.12(82)의 App Team과 런처의 App Team 계정으로 실기 검수했다.

- **실행본** · 기존 Agent에는 다운로드 기능이 없었다. 기본 Agent를 정상 종료하고 같은 등록을 사용하는 별도 검수 Agent `EB0827D3…6D82`와 `target/025-catalog-dev/Build/Debug/UneekorLauncher.dll` 3.0.4.0 `5EF1BB11DEECC1EA288A7A7CC1A885B3BC9D92D2356075F90EC724B6881A09AF`를 연결했다. 검수 복사본에서만 런처 웹의 기존 로그인 주소 `localhost:3004`를 사용하고 자동 업데이트와 바로가기 갱신을 생략했다. 검수 프로필은 `Review025/catalog-025.json`, `AllowLaunch=false`이며 런처 경로가 다르면 연결되지 않는다. PC 설치본과 시작 설정을 교체하지 않았다.
- **앱** · 인접 모바일 작업본의 [제품 목록](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)과 [제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)을 Pixel QA 전용 Metro 8795로 검수했다. Owner의 제품명 오른쪽에 업데이트·다운로드를 표시한다. 상태만 확인되고 배포 ID가 없으면 요청을 막고, 미지원 PC 안내와 조회 실패 시 재시도를 제공한다. 동일 배포의 Refine과 Refine+는 각각 시작할 수 있고 진행 중에는 제어 버튼이 한 쌍이다. 일반 앱과 APK는 교체하지 않았다.
- **실측** · GameDay 2026.11.9 최신, VIEW 2026.7.30 다운로드, Refine+와 Refine 2.4.3 업데이트를 확인했다. 두 업데이트는 `refine_plus-release-update-2.4.3`을 공유한다. 설치된 `REFINE+_Run.exe`는 2.4.2, SHA-256 `D0A4CAEC7757CA320336965D8B2AB953891311B1DB1403B4F56DF8E1BF074450`이다.
- **복구** · 15:35:51 수신 시작. 런처와 앱에서 19%를 확인했다. QA 앱 콜드 스타트 전후 서울 작업 `ed1e0387`의 수신량이 4,482,222,906 B에서 6,153,949,834 B로 증가했고 새 작업은 없었다. 두 번째 재실행 후 59%에서 한 줄로 합친 진행률과 제어 버튼을 확인했다. 자동 승인 검토가 진행 중인 실전송에 대한 PC 일시정지 조작을 거절해 실행하지 않았다. 실기 재개·취소도 미검수다. 로컬 화면 근거는 `target/025-catalog-dev/pixel-update-list.png`, `pixel-refine-shared.png`이다.

- **15:46:26 완료** · EXE 299,360 B와 NSISBIN 16,571,794,151 B를 수신했다. 서울 DEV 작업 `ed1e0387`은 순번 3,947에서 검증 중, 3,948에서 `downloaded`, 16,572,093,511 / 16,572,093,511 B, 설치기 실행 0회, 설치 허가 없음이었다. 런처 하단 100%와 Pixel의 두 제품 모두 다운로드 완료·미설치를 표시했다. PC의 Refine+ 수동 업데이트와 VIEW 설치 버튼도 확인했다. 설치된 2.4.2 실행 파일의 해시는 동일했다. 파일은 검수 캐시에 남아 있다. 확인 화면은 `target/025-catalog-dev/pixel-refine-completed.png`이다.
- **최종 앱 검사** · Link·PC 테스트 77건, 앱 타입 검사, 변경 컴포넌트 2개 ESLint와 6개 언어를 포함한 서식 검사 통과. 전송 중 다른 제품이 업데이트 중으로 잘못 표시되지 않는지 Pixel에서 96% 시점에 확인했다. 검수 Agent, 런처와 QA 개발 서버를 유지했다. 기본 Agent 복귀 시 두 프로필의 미확정 결과와 완료 저널을 먼저 대조한다.

### 런처 다운로드 화면 동기화

**2026-12-23 · WPF 3.0.4 검수본과 런처 웹 개발 작업본** · 기존 런처 웹은 수동 설치용 `downloadNotification`만 받았다. Link의 `gameDayDownloadNotification`이 제품 카드에 반영되지 않아 창 아래에는 완료율이 보이는데 같은 제품 카드에는 업데이트 버튼이 남았다. [홈](../../../uneekor-launcher-web/src/features/home/components/software-card-action.tsx)과 [설정](../../../uneekor-launcher-web/src/features/software/components/software-update-banner.tsx) 모두 [기존 진행 표시](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)를 쓴다.

**16:06 KST 검사** · WPF 격리 빌드 오류 0건, 경고 8,164건. 런처 웹 타입 검사와 서식 검사 통과, Vitest 260개 파일 3,676건 통과·1건 건너뜀. 전체 린트는 별도 `.claude/worktrees` 내부의 오류를 포함했다. 현재 `src` 전체 및 별도 작업본을 제외한 저장소 린트는 경고 없이 통과했다.

| PC 작업 상태 | 런처 홈·설정 동작 |
| --- | --- |
| 수신 중 | 기존 버튼 자리에 용량·백분율·진행 막대와 일시정지·취소를 표시한다. 설정에는 휴대폰에서 시작했다는 안내와 대상 버전을 보여 준다. |
| 일시정지·연결 중단 | 마지막 수신량을 유지하고 재개·취소를 제공한다. 통합 Refine은 두 제품명이 같은 작업을 가리킨다. |
| 파일 검사 | 100% 수신 후에도 파일 확인 중으로 표시하고 취소만 허용한다. |
| 다운로드 완료 | 설치 정보를 다시 조회한다. 다운로드한 버전과 미설치 안내를 표시하고 기존 수동 설치·업데이트 버튼을 복원한다. 이 버튼은 기존 PC 수동 흐름이며 Link 캐시 재사용과 자동 설치는 구현 범위 밖이다. |
| 취소·중단 | 진행 표시를 해제하고 설치 정보를 다시 조회한다. 수동 작업의 재시도·취소 대상은 바꾸지 않는다. |

- **당시 검수본** · [WPF](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)는 로그인·Owner·화면 ID를 확인하고 현재 작업 ID와 순번을 기준으로 제어했다. 런처 웹 `510cd59c8`은 구독한 웹에서 표시하면 WPF 하단을 숨겼고 구형 웹에서는 하단을 유지했다. 이후 [제품 카드와 화면 복귀](#런처-제품-카드와-화면-복귀) 작업에서 하단 표시를 제거했다.
- **기존 전송 이력과 캐시** · 15:46 당시의 다운로드 완료 기록은 서울에 남아 있다. 이후 FE 수정 전부터 PC 캐시 폴더의 최종 변경 시각은 15:48:41이었고 15:56 확인 시 파일이 없었다. Pixel에는 다시 2.4.3 업데이트가 표시됐다. 로그인 세션 종료 시 WPF가 캐시를 정리하는 경로는 있으나 이번 정리 원인은 확정하지 않았다. 서버의 완료 이력만으로 PC에 파일이 있다고 표시하지 않는다.
- **검수본** · 기존 검수 DLL은 `target/025-catalog-dev/pre-fe-5EF1BB11.dll`에 보존했다. 새 검수 DLL `target/025-catalog-dev/Build/Debug/UneekorLauncher.dll` SHA-256 `0CD3CC15D7308DE7E2C1BFCDC8AA2D26EFEBE573B11A25F6B0B4D3C648AD3F2B`과 웹 `localhost:3004`로 홈·App Team 로그인과 동일 Owner Pixel의 VIEW·Refine·Refine+ 버튼 복귀를 확인했다. 실사용 설치본은 변경하지 않았다.
- **화면 검증** · [독립 검사](../../scripts/game-install/check-launcher-transfer.mjs)는 네트워크와 실제 설치를 차단하고 웹 작업본의 HomeTile과 UneekorSoftwareRow에 한 작업을 보냈다. 두 화면의 59% 수신, 홈 일시정지 → 설정 재개, 100% 파일 검사와 완료·미설치가 일치했다. 런처 웹 `510cd59c8`의 `src/features/software/components/link-download.test.tsx`에서 제어 대상과 취소·완료 후 재조회도 확인했다. 캡처는 `target/025-catalog-dev/launcher-{downloading,paused,verifying,downloaded}.png`이다. 새 WPF와 Pixel의 실제 파일 전송은 반복하지 않았다.

### 서울 DEV와 Pixel 실기

**2026-12-23 13:26 KST** · 서울 DEV와 실기 검수만 승인됐다. 운영 변경, GameDay 설치, UAC와 자동 설치는 제외한다.

1. **13:33 KST 서울 DEV 전환 완료** · 재인증 후 [개인 프로필](001-aws-guardrails.md) STS 끝자리 4606, 서울 Lightsail `uneekor-link-test` 주소와 SSH 키를 대조했다. 실제 이전 실행본은 `link-server-dev-0101fabb`였다. `/root/link025-Sbj2vfj6/before/`에 실행본·서비스 설정·Caddyfile, `online/`과 정지 후 `final2/`에 SQLite 4개를 백업하고 무결성을 검사했다. 첫 내부 검사에서 전달 주소 누락으로 400이 발생해 원복했다. 로컬 검사에 X-Forwarded-For를 포함해 재전환했다. 복구 시 기존 Caddyfile을 복원하고 [025 drop-in](../../deploy/shared/025-download.conf)만 비활성화한 뒤 systemd 설정을 다시 읽고 두 서비스를 재시작한다. 이후 추가된 기록이 있으므로 DB를 덮어쓰지 않는다.
2. Linux Release `target/release-023-web/linux/x86_64-unknown-linux-musl/release/link-server`와 실행 중인 서버 SHA-256 `6eccd0fabdfc9f671974353af67d74b4070beeabfb2a05f841dae1910ed12635` 일치. [GET·POST 규칙](../../deploy/shared/025-download.caddy)을 기존 shared 블록의 `@shared path` 앞에 추가한 Caddyfile SHA-256은 `3710b22d07362a9918c4a87a2c0efaff05b837610e0587b7100c79b9a9fa4ff8`이다. 사무실 HTTPS health 204, 무인증 다운로드 GET·POST 401, 설치 GET·POST 및 다운로드 DELETE 404, 관리자와 DEV 배포 안내 200. 등록 1건·단말 2건·기존 명령과 요청 키 각 259건 보존.
3. 실기 사용자 폴더 `%LOCALAPPDATA%\Uneekor\Review025\backup`에 설치 런처 2.3.4, Agent가 가리키던 Debug 3.0.4, Agent 0.23.1을 복사했다. 잠금 파일 제외 909·205·240개 해시 차이 0건. 등록 자료는 외부 전송 금지. `target/025-real-pc/Build/Debug/UneekorLauncher.dll` 3.0.4.0 `258D5F5E…8A67F`는 검수용 복사본에서 런처 자동 업데이트와 바로가기 갱신을 건너뛰고 웹을 127.0.0.1:3004로 연결했다. WebView 홈 로드 성공. 별도 Release Agent DLL `B4DD1DF4…B13DB`와 같은 검수 폴더의 agent.json을 두 프로세스에 지정했다. 검수 후 기본 Agent로 복귀했고 조회 완료 두 건을 기존 저널에도 보존했다. 기존 Agent 감시가 재기동할 수 있어 다음 장기 시험 전 중복 세션을 점검한다.
4. Pixel 9 Pro Link QA 1.0.12(82) APK `1D84F59F…0953F`에 모바일 작업본을 USB 8794로 연결했다. 기존 Member의 AppTeam PC 조회에서 `software_checked`(dad70062), `window_maximized`(a7831521)를 확인했다. 증거는 `target/025-real-pc/pixel-status.png`다. PC 로그인 불일치로 제품 자격 미확인. HKCU GameDay 등록과 기본 경로 두 실행 파일이 모두 없다. 구버전이 설치된 검수 PC에서 이용 자격 있는 동일 Owner로 로그인해 QR 등록 후 [다운로드 전용](#304-다운로드-전용-연결) 진행률·정지·재개·취소·새 작업 100%·실행 0회를 양쪽에서 확인한다. 기존 Member 등록을 지우거나 설치 조건을 우회하지 않는다. 배포 후 13:34 KST 같은 단말에서 최대화와 계정 불일치를 재확인했다(`target/025-real-pc/pixel-post-dev.png`, `pixel-post-products.png`). 기존 Agent가 검수 도중 자동 재기동됐다. 제품 조회 완료 4건을 기존 저널에 보존하고 기본 Agent 한 대의 재연결을 확인했다. 서버 명령·요청 키 각 263건, 다운로드 0건이다.
5. 공식 배포처에서 `Review025\origin`으로 정식 Update EXE와 NSISBIN을 직접 수신했다. 첫 1 MiB와 이어받기 모두 206, 총 7,681,888,456 B, [보관본](#다운로드와-해시-대조) SHA-256 두 개 일치, EXE 서명 유효. 설치기 실행 0회. 모바일 원격 수신과 별도 결과다.

**12월 23일 당시 범위** · [다운로드 전용 3.0.4](#304-다운로드-전용-연결)는 설치기 실행·자동 적용·Windows 작업 등록을 포함하지 않았다.

### 3.0.4 다운로드 전용 연결

- [실행 환경과 검증 방법](#gameday-다운로드만-검증) · Android의 등록된 Owner가 [PC 탭](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)에서 조작한다. 서버가 `game_download`를 표시하면 [정식판 API](../api/game-download.md#요청)를 쓴다. 기존 Agent가 WSS와 사용자별 파이프로 전달하고 [3.0.4 WPF](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs)가 실제 전송 상태를 창 하단에 표시한다. 수동 설치 버튼을 호출하지 않는다.
- 격리 검수본은 `target/pilot-dcc5da0b/Build/Debug/UneekorLauncher.dll` 3.0.4.0 SHA-256 `1BD8830E7B835398A39A9247AB70D1ED27418776DA0C422FBE207742EE21839E`, `target/debug/link-server.exe` `52BE8431…FF7B`, `target/025-download-android/publish/UneekorLinkAgent.dll` `F59C4BD7…075C`다. 서버 테스트 100건과 SDK 타입 검사를 통과했다.
- [검증 호스트](../../windows/VerifyWpf/GamePage.cs)는 WPF의 상태 표시줄과 고정 웹 홈을 함께 연다. 임시 계정·제품 자격과 로컬 Range 응답을 쓰며 원본 보관 파일은 읽기 전용이다. Android 검증(`scripts/game-install/android-download.mjs`)은 모바일 버튼, 서버 작업 ID·허가, 런처 표시와 두 파일의 수신 기록을 대조한다. 실제 계정·라이선스·배포망 및 일반 런처 기동은 별도 검수한다.

- **검증 통과** · `target/025-download-android/download-E6JimL/`의 `result.json`, `receipt.json`과 Android·WebView 캡처 10장. Android 로그인부터 QR 등록 후 첫 작업은 104,927,464 B에서 일시정지했다. EXE 69,864 B를 제외한 NSISBIN의 104,857,600 B부터 재개하고 117,510,376 B에서 취소했다. 새 작업 `4bc1de95-caea-4402-a174-975b4b08be01`은 7,681,888,456 B를 수신했다. 두 SHA-256이 이전 기록과 일치했고 WPF 하단과 앱은 다운로드 완료·미설치, 서버는 허가 없음·실행 0회·버전 없음이었다. 발행자 확인은 `hash_unverified`다. WPF 하단 문구는 JSON의 `nativeDownload`에서 확인한다. 앱 타입 검사 통과, 린트는 기존 Axios 경고 1건이다.

## 기존 무인 업데이트 후속 작업

**GameDay 정식판** · [Android 시험](#android-버튼과-전용-프로그램)과 [Windows 작업](#windows-작업-등록과-원격-요청-검증)은 소형 모의 패키지로, [복구](#보관본으로-중단과-복구-검증)는 실제 Update 파일로 검증했다. 이 PC에서 임시 등록·UAC 시험을 반복하지 않는다.

1. **실제 런처** · 배포용 Setup·Update 원본과 `Installer\Deploy\Launcher\UneekorLauncher.exe`가 준비되면 `.\scripts\game-install\verify-game-updater-bundle.ps1 -ReviewInputs`로 [기준본과 구성](#런처-설치기와-전용-프로그램)을 대조한다. 제품용 실행 파일과 설치기 연결 지점을 확인하고 격리 복사본에서 [작업 수명 주기와 원격 요청](#windows-작업-등록과-원격-요청-검증)을 연결한다. 배포 배치와 원본 설치기는 실행하지 않는다.
2. **검수 PC** · 등록된 이전 버전과 복원 수단이 있는 별도 PC에서 [두 파일과 변경 전 기록](#별도-pc에서-상태-비교)을 먼저 확인한다. [기존 설치기 동작](#업데이트의-추가-설정)과 [제품 기준](#pc별-최초-설정과-일상-사용)에 맞춰 실제 종료·방화벽·재시작 후 결과를 구분한다.
3. **모바일 안내 · 로컬 완료** · [격리 시험 경로](../api/game-download.md#전송-제어와-재접속)에서 PC 설정 꺼짐과 설치 폴더 권한 부족을 구분했다. [이전 Android 기록](#android-버튼과-전용-프로그램)의 `permission_denied`만으로 당시 차단 원인을 판정하지 않는다.

**2026-12-25 범위 확인** · 1번의 배포용 런처 EXE는 인접 설치기 디렉터리에 없었다. 구버전의 제품 배포 연결과 정식 배포용 회사 서명은 이번 검증 범위에서 제외했다.

### 권한 시험 이후 보류 항목

1. **정식판 대조** · `node scripts/game-install/review-release.mjs --local`로 보관본 크기·지문을 검사한다. 배포팀 자료를 받으면 [발행자 확인](#배포팀-파일-목록-대조)을 별도로 추가한다. 서명 확인 실패를 로컬 일치로 대체하지 않는다. 지원 이전 버전과 복원 절차도 확인한다. 이 PC는 기본 폴더와 두 등록 키가 없고 기존 방화벽 규칙 4개가 남아 있다.
2. **원본 서버 추가 요청 금지** · 아래 수신 기록과 기존 보관본을 이용한다. `-GameDayRelease`와 `-DownloadGameDayRelease`는 재실행하지 않는다. 기존 파일이 없으면 데이터가 없는 상태로 기록한다. 임시 계정·로컬 서버와 실사용 서버를 구분한다.
3. **실제 무인 업데이트** · [배포 파일의 적용·복원 조건](025-game-install-service.md#배포팀과-확인할-항목), 실제 등록·사용권, 경로 권한과 [최종 Owner 허가](025-wpf-game-update.md#제품-서비스-결과와-복구-계약)를 확인한다. 실제 설치·제거, 런처나 Agent 교체, 서버 배포 각각의 영향·원복을 설명하고 실행 직전 승인을 받는다. [R1~R6](#요구사항과-검증)과 실제 등록 휴대폰에서 설치 후 버전까지 확인해야 완료다. 신규 설치로 자동 전환하지 않는다.
4. **신규 PC 준비** · [런처 설치기 후보](#런처-설치기와-전용-프로그램)와 실제 배포 기준본을 대조한다. [최초 설치와 일반 권한](025-game-install-service.md#런처-최초-설치와-일반-권한)에 따라 승인된 런타임·네트워크 정책과 깨끗한 PC를 확보한다. 방화벽 변경·서비스 등록은 별도 승인 대상이다. 기존 Update가 중단되면 Setup을 자동으로 받지 않는다.

## 기존 설치기 관리자 승인 검증

**2026-12-23 · R2 권한만 분리한 시험** · 현재 [설치 호출](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs#L20)은 일반 권한 런처에서 [`runas`](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shellexecutew)와 [NSIS `/S`](https://nsis.sourceforge.io/Docs/Chapter3.html#installerusage)를 함께 쓴다. `/S`는 설치 마법사를 생략한다. [설치기의 관리자 권한 요구](#windows-권한-검사)는 그대로다. GameDay는 [사용자별 제품·제거 정보](#업데이트의-추가-설정)를 쓰므로 실행 계정이 달라지면 [HKCU](https://learn.microsoft.com/en-us/windows/win32/sysinfo/predefined-keys)도 달라질 수 있다.

**시험 방식** · [Windows 작업 스케줄러](https://learn.microsoft.com/en-us/windows/win32/taskschd/security-contexts-for-running-tasks)에서 같은 로그인 사용자로 요청 시에만 실행하는 방식을 검증한다. 처음 설정하는 로컬 관리자에게만 한 번 승인을 요청한다. 런처·Agent는 일반 권한을 유지한다. 현재 시험은 UAC가 켜져 있고 같은 사용자에게 일반 권한과 관리자 권한이 구분된 PC만 지원한다. 별도의 관리자 계정이 필요한 표준 사용자와 로그아웃 상태는 제외한다. 관리자 암호를 저장하지 않는다.

| 확인 단계 | 기준과 결과 |
| --- | --- |
| 일반 권한 비교 | [모의 NSIS](../../windows/VerifyGameDayApproval/Probe.nsi)를 일반 권한과 관리자 권한 두 종류로 빌드했다. 일반 권한에서 `/S`와 동일 세션·HKCU 프로필이면 0, `/S` 누락은 21, 다른 세션은 24, 다른 프로필은 25였다. 관리자 권한이 필요한 모의 설치기는 `/S`를 붙여도 직접 실행 전 Windows 오류 740으로 중단됐다. |
| 등록 전 검사 | [작업 정의](../../windows/VerifyGameDayApproval/ApprovalTask.cs)를 [Windows 검증 전용 모드](https://learn.microsoft.com/en-us/windows/win32/taskschd/taskfolder-registertaskdefinition)로 검사했다. 메모리에서 계정·권한 수준·인자·경로 변경, 자동 실행 조건 추가와 일반 사용자의 작업·폴더 쓰기 허용을 거부했다. 등록 0건, 관리자 승인 요청 0회다. |
| 임시 등록과 실행 · 2/2 통과 | [검수 프로그램](../../windows/VerifyGameDayApproval/Program.cs)이 등록 시에만 `runas`를 1회 호출했다. 일반 권한 호출자가 등록된 작업을 두 번 요청했다. [실행별 검사](../../windows/VerifyGameDayApproval/ApprovalTask.cs)에서 서로 다른 실행 ID와 새 실행 시각, 모의 NSIS `/S`, 관리자 권한, 동일 세션·HKCU 프로필, 종료 코드 0을 각각 확인했다. 실행 중 추가 승격 요청은 0회였다. |
| 원복 · 통과 | 등록 프로세스가 해당 작업과 전용 파일·빈 폴더를 제거하고 일반 권한 호출자가 부재를 확인했다. 09:48:09 KST에 작업 스케줄러 루트와 `Program Files`를 다시 조회해 시험 작업·폴더 및 시험 프로세스 모두 0개를 확인했다. Windows 이벤트 기록은 남을 수 있다. |

**일반 권한 검수본** · Link `6767b35` 기반 작업본, Windows 로그인 세션 1, UAC 활성, 분할 토큰 확인. 같은 빌드로 3회 통과하고 09:42에 시험 작업·전용 폴더 0개를 확인했다. `target/025-approval/46aaad2e6ea0468b8016923edb6a0154/`의 `checks.txt`, `repeat-2.txt`, `repeat-3.txt`에 기록했다. 검수 프로그램의 SHA-256은 `D186C322409F14759FACBF08B45E8995379EEB0B3776D8B9D1B076A0EFFA6D34`, 관리자 권한 모의 설치기는 `74FE8E8A30F65BA060F170B2438B82BE569DE903F5A8EC916362B032356C2523`이다.

**2026-12-23 09:47:43~09:47:51 KST · 이 PC의 [임시 등록 실기](#gameday-업데이트-권한-시험)** · 검수 프로그램과 모의 설치기의 SHA-256이 위 검수본과 일치했다. 격리 계정에서는 프로필 불일치(25)로 등록 전에 중단됐다. 실제 로그인 계정의 일반 권한에서 사전 검사를 통과하고 기존 시험 작업·폴더 0개를 확인한 후 실행했다. UAC 활성, 분할 토큰, 세션 1에서 `UneekorLink025Approval-d146ec3c96ad4a799017b98faf1d7043` 한 개를 임시 등록했다. 검수 프로그램 종료 코드는 0이다.

**검수 기록** · 로컬 `target/025-approval/a4b433be9ac84a8d8e9faf8aab1a4b41/checks.txt`의 SHA-256은 `7E70895C11B06E2A7A3BF28C76A5AD9B26A657063AD4B1D78C2EAF68143FA757`이다. 승격 요청 횟수는 실행 코드와 결과를 대조했다. 사용자가 화면에서 본 UAC 창 횟수는 별도 확인 전이다.

**중단 시 원복** · 호출자가 끊기면 등록 프로세스가 최대 90초 대기 후 정리를 시도한다. 강제 종료·전원 중단으로 남은 경우 해당 검수 기록의 작업명, 경로와 파일 지문을 대조하고 원복한다.

**제품 적용 경계** · 이 시험은 등록과 실행 권한만 확인한다. 실제 제품에서는 관리자만 변경 가능한 전용 프로그램이 허용된 GameDay 업데이트와 [최종 Owner 허가](025-wpf-game-update.md#서명-시험과-최종-허가)를 확인해야 한다. 사용자가 쓸 수 있는 다운로드 경로의 실행 파일을 작업 대상으로 등록하거나 휴대폰에서 경로·인자를 전달하지 않는다. [실제 설치기의 강제 종료·방화벽 동작](#업데이트의-추가-설정), 사용자 등록 결과와 [나머지 통과 기준](#요구사항과-검증)은 별도 검수 대상이다. [이전 서비스 시험](025-game-install-service.md#이-pc의-서비스-검증)과 [WPF 직접 교체 시험](#모바일-설치-검수) 결과는 각각 당시 방식에 한정한다.

## Owner 업데이트와 기존 런처 화면

**2026-12-23 · 개발 범위** · 기존 WPF와 프론트 작업본, 수동 업데이트, GameDay 원본과 다운로드 서버를 유지한다. Git과 브랜치를 조작하지 않는다. Link에서 격리 WPF와 전용 실행 파일을 한 솔루션으로 빌드(`scripts/game-install/build-game-updater.ps1`)한다. 런처 설치본에 두 파일을 함께 배포하는 것이 목표다. 현재 통합 지점은 [검수 호스트의 원격 설치 팩터리](../../windows/VerifyWpf/LauncherInstallFixture.cs)다. 배포 런처에는 아직 이 팩터리를 연결하지 않았다.

1. 로컬 앱 요청 모듈 → Rust 서버 → C# Agent → WPF에서 기존 설치 요청과 최종 Owner 허가를 사용한다. [전용 프로그램 연결](../../windows/VerifyWpf/RemoteUpdaterTrial.cs)은 서명 시험용 GameDay 업데이트에만 주입한다. 수동 PC 요청, 신규 설치, 조회와 단순 다운로드는 제외한다.
2. WPF가 검증한 시험용 서명 목록과 데이터, 작업 ID를 [UneekorGameUpdater](../../windows/UneekorGameUpdater/Program.cs)에 전달한다. 프로그램은 일반 권한에서 세션·사용자·서명·배포 ID·두 지문을 대조하고 작업별 시작을 한 번만 기록한다. 시험용 키와 무해한 NSIS만 허용한다. 모의 설치기가 정상 종료한 후 기존 WPF 시험 엔진이 임시 파일 41개와 전용 하이브를 갱신하고 버전을 확인한다.
3. [WebView2](../../windows/VerifyWpf/GamePage.cs)는 휴대폰의 추가 조회 없이 로컬 진행 상태를 읽어 `downloadNotification`을 보낸다. [검수 화면](../../scripts/game-install/launcher/remote-updater.jsx)이 원래 `HomePage`와 설정의 `UneekorSoftwareRow`를 사용한다. 카드·설정의 설치 문구나 버튼을 교체하지 않는다. 화면은 관찰 전용으로 PC 버튼은 누르지 않는다.

**10:09 KST · 일반 권한 첫 연동** · `target/025-remote-updater/update-6ac309ee-f1b5-4e8a-9f8a-39c0de965fda.json`과 `screens/459f03ab-dd4b-4332-9200-e48da3afa889`의 홈·설정 10장. 처음에는 일반 권한 모의 설치기를 전용 프로그램에서 직접 실행했다. 다운로드 5%, 설치 중 100%, 결과 확인 중 100%, 설정 버전 `2026.7.21` → `2026.11.9`와 홈 실행 가능을 확인했다. 등록 중 강제 종료와 정상 완료는 각각 다른 작업이며 재전송 시 추가 실행은 0회였다.

**10:14 KST · 일반 권한 경로** · `target/025-remote-updater/update-30eb9fed-40fe-4eff-beef-127e0b763ad7.json`과 `screens/9f34de0d-531a-4efc-9e35-ce03f119958b`에 기록했다. 사용자와 세션, 프로그램 지문을 검사하는 [로컬 파이프](../../windows/VerifyGameDaySetup/UpdateRequests.cs)에는 작업 ID만 전달한다. 일반 검증에서는 작업 등록과 승격 요청이 없다.

**10:17 KST · 임시 등록과 원격 요청 2건** · 동일 Windows 로그인 세션 1, UAC 활성 상태다. [등록 프로세스](../../windows/VerifyGameDayApproval/Program.cs)가 한 번만 승격을 요청했다. 전용 프로그램은 일반 권한을 유지하고 등록된 작업은 보호 폴더에 고정한 모의 NSIS만 `/S`로 실행했다. 실행별 승격 요청은 0회다. 화면의 UAC 창을 별도로 계수하지 않았다.

| 원격 작업 ID | Windows 작업 실행 ID | 결과 |
| --- | --- | --- |
| `336b681e-2f51-4281-95c1-53a03ce59a38` | `994da02c-cfd4-4e0f-af99-a1cade27d4b6` | 모의 설치기 정상 종료 후 시험 레지스트리 반영 중 WPF 강제 종료. 이전 버전 복구, 같은 요청 재실행 0회 |
| `f5879fb6-a025-4a3a-ad2a-ea48f65066d1` | `61174ac2-3a1d-4e30-a91e-d177ca8d1cf7` | 모의 설치기 정상 종료. 시험 파일 41개와 버전 확인, 서버·Agent·WPF 재연결 및 동일 요청 재전송 후에도 실행 1회 |

비소유자, 다른 작업 종류, 임의 경로, 취소, 손상, 연결 변경, 휴대폰 권한 회수는 전용 실행 0회였다. PC 직접 요청은 별도 시험 폴더에서 한 번만 적용했고 위 두 건에 추가된 실행은 없다. 두 번 모두 관리자 권한과 같은 로그인 세션·HKCU 프로필을 확인했다. 설치된 제품의 서명·경로 검증과 영구 등록은 미연결이다.

**로컬 근거** · `target/025-remote-updater/` 아래 `update-f5879fb6-a025-4a3a-ad2a-ea48f65066d1.json`, `screens/d3bfdbac-a2d7-49a3-b5d8-5d3064d4272f/`의 `registration.txt`, `observations.json`, 홈·설정 각 5장이다. `approval-84c6a24deda14b33ab946584a58185de/`의 전후 기록에서 임시 작업, 보호 폴더, 시험 프로세스가 모두 0개였다. 이 시점의 WPF DLL은 `3DF7F548ECFA41FF09B880D2553186D4EB61D6B896F126E0CF7571D3DAA7E0A0`, 전용 프로그램은 `DFCFB435C90FDB2F93AF2D1BF39F48F15A3CD32EE108C76F90FB98C6D53CFD75`, 등록 검수본은 `80701503D5EAB2FFF00750E44243B7F88192178A3C32BC28538C1033543EB267`이다.

**10:20 KST · 기존 경로 회귀 검사** · 전용 프로그램을 사용하지 않은 격리 WPF에서 기존 PC·앱 요청 두 유형도 통과했다. `target/025-install-flow/`의 `update-22ec959d-56b6-4f07-8ae3-0d4efef86fcb.json`, `setup-9e7590a2-aa76-4d88-8fd4-7828b0e2c6ab.json`에 41개 파일과 버전 확인, 취소·손상·재전송 및 중단 복구를 기록했다.

### PC에서 허용한 경우에만 원격 수신

**2026-12-23 10:57 KST** · [설치 상태 판정](../../windows/VerifyGameDaySetup/SetupPolicy.cs)을 [임시 프로필](../../windows/VerifyWpf/TrialRegistration.cs)과 [격리 WPF](../../windows/VerifyWpf/LauncherInstallFixture.cs)에 연결했다. 현재 로그인 사용자의 식별자, 전용 프로그램 지문과 활성 상태를 검사한다. 검수용 PC 조작은 로컬 시험 파이프에만 있다. 임시 기록 자체는 관리자 권한을 부여하지 않으며 실제 Windows 작업의 신뢰 근거로 쓸 수 없다.

이전 시험에서 미등록·꺼짐·WPF 재시작 후 꺼짐·다른 사용자·지문 손상·제거 후 요청 6건은 `permission_denied`로 수신·허가·실행 0회였다. 재설치해도 중복 등록이 없고 갱신해도 비활성이 유지됐다. 외부 사용자 항목 제거를 거부했고 PC에서 복구한 뒤 정상 수신했다. 다운로드 이후 기능을 껐을 때도 최종 허가와 실행이 없었다. `target/025-remote-updater/screens/691cc8f4-9d9a-4bb9-84c4-3596dd8fb020/observations.json`은 이 검사 후 Android 빌드와 겹쳐 WPF 재시작 대기 시간이 초과된 중간 기록이다.

**2026-12-25 · 현재 웹과 격리 WPF** · `-RemoteUpdater` 일반 권한 모의 시험에서 꺼짐 2건은 `update_disabled`, 나머지 등록 문제 4건은 `prerequisites_required`로 수신·허가·실행 0건이었다. 다운로드를 마친 뒤 설정을 꺼도 같은 설정 안내가 전달되고 설치 허가는 없었다. WPF·Agent 재시작, 단말 교체, 취소, 손상, 설치 중 종료와 복구, 정상 완료 후 동일 키 재요청을 대조했다. 정상 작업의 모의 적용은 1회였고 PC와 앱의 41개 파일 지문 및 버전이 일치했다. `target/025-remote-updater/update-6c3b6ef9-53e8-4f55-88a1-54a29a9e8330.json`과 `screens/432c683b-0929-426d-ad1d-07f80d164423/index.html`의 작업 ID와 캡처 지문도 대조했다. 임시 Windows 작업이나 서비스를 등록하지 않았다. 구형 시험의 `downloadNotification`과 [제품별 Link 전송 표시](#재접속과-양방향-제어-모의-검증)는 별도로 검사했다.

**11:06 KST · 일반 권한 전체 재검증 통과** · 같은 WPF 빌드를 단독 실행했다. 위 6종과 수신 후 비활성 차단, 일반 권한 모의 설치기 2회, 중단 복구와 정상 완료, 서버·Agent·WPF 재시작, PC 직접 요청과 기존 홈·설정 표시를 모두 확인했다. `target/025-remote-updater/update-80e4bcf3-ee25-4698-9cbf-ceab4ef235aa.json`과 `screens/69403593-2857-4238-a918-2a0cadf69edb/`에 기록했다. 앞선 Windows 임시 등록 검증 이후의 PC 준비 상태·두 파일 검사는 일반 권한으로만 재검증했다.

### Android 버튼과 전용 프로그램

**2026-12-25 · 현재 앱 경로** · 임시 단말 시험(`scripts/game-install/android-trial.mjs`)은 Agent 탭 → QR 연결 → **Choose a PC**에서 **Link QA** 선택 → **Downloads and installs**에서 GameDay 제품명이 붙은 제어 버튼을 누른다. 홈 탭에 다녀오거나 앱을 다시 실행한 뒤 같은 목록으로 돌아온다. 시험 전용 Metro 설정(`scripts/game-install/android/metro.config.cjs`)에서 가상 후면 카메라를 찾지 못할 때만 스캔 결과 입력을 대체한다. 임시 WPF가 발급한 일회용 값, 앱의 미리보기와 연결 신청, PC의 Owner 확인을 그대로 거친다. 결과의 `scanner`로 카메라와 모의 입력을 구분한다. 실제 앱과 단말의 카메라 코드는 변경하지 않는다.

**14:54~14:56 KST · Android API 31과 현재 웹·WPF 통과** · 별도 AVD에서 `-RemoteUpdater -Android`를 검증했다. PC 빌드를 유지한 마지막 재검사에 `-SkipBuild`를 사용했다. 가상 카메라로 QR을 직접 읽었고 발급 요청부터 연결 버튼까지 8,342 ms가 걸렸다. `scanner=camera`였고 모의 스캔 입력은 사용하지 않았다.

- PC 설정을 끈 작업은 `update_disabled`, 0 B였다. 작업 `0d057f85`는 16 KiB / 272 KiB에서 5%로 정지하고 화면 복귀 후 같은 ID·순번·수신량을 유지했다. 이어받기 후 취소했고 손상 파일도 따로 확인했다. 세 경우 모두 설치 허가와 실행은 0회였다.
- 정상 작업 `ed5c16af-31bb-46f7-b766-c36f408934f4`는 절전 중 완료됐다. 절전 해제·화면 재진입·앱 프로세스 재시작 후 동일 작업, 모의 적용 1회, 2026.11.9와 파일 41개 일치를 확인했다. 실제 게임과 설치 서비스를 사용하지 않았다.
- 결과는 `target/025-remote-android/android-update-EpmxTl/result.json`, APK SHA-256은 `317065E55DCACEC201734B6964B6974AF5D48A5206EEAB1CD7B804DE9177C945`다. 화면 대조 도구(`scripts/game-install/remote-updater-report.mjs`)로 같은 시험의 `target/025-remote-android/screens/776b0327-49f6-48ed-aa74-d54b3f83fafd/index.html`을 만들었다. 폭 390·1366 px에서 8개 화면 전환과 이미지 19개, 외부 요청 0건을 확인했다.

**재현** · 일반 권한에서 `.\scripts\game-install\run-link-trial.ps1 -RemoteUpdater -Android -WebSnapshot`을 단독 실행한다. 화면 준비(`scripts/game-install/link-trial.mjs`)는 인접 웹의 `d792ce23ae29801e3a71114ae7a28439f1441959`에서 홈·설정을 읽어 고정한다. 브랜치를 바꿀 필요가 없다. 현재 웹 작업본으로 시험하려면 `-WebSnapshot`을 빼고 두 기능의 존재를 확인한다. PC 빌드가 같을 때만 `-SkipBuild`를 쓴다. [화면 검수](#gameday-원격-업데이트와-기존-런처-화면)는 결과 JSON과 등록 기록, 캡처 지문을 대조한다.

**11:44 KST · 합동 검사 통과** · `target/025-remote-android/android-update-fpsOty/result.json`에서 로그인 뒤 카메라 QR 등록과 Owner 승인, 비활성 차단, 취소·손상, 정상 적용 후 절전 해제·탭 복귀·앱 재실행을 확인했다. 작업 `67d14bce-9c11-410f-9498-023434a39823`, 버전 `2026.11.9`, 실행 1회, 파일 41개가 일치했다. `screens/bb680a1f-4e9b-4e15-a95c-8d04f1341746/index.html`에 차단·취소·손상 화면을 포함했다. 앱 SHA-256은 `CE7B098831A9EBFBFECF00483A71A6ABBC2C118EC5A1BBC7FDDFC1669474C127`이다.

**11:56 KST · 전체 재빌드 통과** · `target/pilot-fa784930/`의 격리 런처, 일반 권한 모의 작업, API 31 에뮬레이터에서 로그인 후 QR 발급 요청부터 연결 버튼을 누르기까지 15,268 ms가 걸렸다. 유효 시간은 늘리지 않았다. Owner 승인 후 PC 비활성은 `permission_denied`와 수신 0 B, 취소와 손상도 허가·실행 0회였다. 정상 작업 `de66ec37-474e-478e-85e1-2f1a69bac2d6`은 절전 중 완료됐고, 복귀·재실행 후에도 버전 `2026.11.9`, 실행 1회와 41개 일치를 확인했다. 휴대폰 실기와 제품 설치기는 사용하지 않았다.

근거는 `target/025-remote-android/android-update-ePcB87/result.json`과 모바일·WPF 각 11장, `screens/948a5978-506e-4f0b-ae12-741f78f2fbfb/index.html`과 홈·설정 각 5장이다. APK SHA-256은 `E8E5019D2FB482FE592CD2F980A7843A691694A970773047451D6E7164B76771`, 런처 DLL은 `D0A58EAE9514C898C5E35965946448E72E4EBFA07F9AC6F80FE370ED9ECFDB12`이다. 자동 검사 120건과 API 문서 검사 23건, 정적 파일 18개를 확인했다.

- 12월 25일 작업본에서 PC 설정을 끄고 앱에서 Update를 누른 `00-disabled`는 `update_disabled`, 수신 0바이트, 허가·실행 0회여야 한다. 다시 켠 뒤 취소·손상도 실행 0회, 정상 작업은 절전 중 완료와 앱 재실행 후 같은 ID·버전·실행 1회·파일 41개 일치가 기준이다.
- [앱 제품 행](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx)의 설정 켜기와 [설치 폴더 권한 확인](../../../uneekor-mobileapp/src/i18n/locales/ko/translation.json#L2195) 안내를 6개 언어로 구분한다. 이전 기록은 기존 사유와 당시 캡처를 유지한다.

**11:25 KST · 재검증 대기** · 10:50 통과 이후 PC 등록 검사를 추가했다. 첫 재검증에서 앱 기동 중 QR이 만료돼 발급 시점(`scripts/game-install/android-trial.mjs`)을 로그인 후 스캔 직전으로 옮겼다. 유효 시간은 그대로다. 이후 웹 작업본에서 Link 설정과 설치 단계 표시가 빠져 합동 검증을 마치지 못했다. Android 빌드 전에 화면을 먼저 묶어 재사용하도록 바꿨다. 화면 누락 시 빌드 전 중단과 GameDay 자동 검사 119건을 확인했다. 런처 배포 EXE 누락, 두 설치기 후보의 전용 파일 포함 미확인, 보관본 `hash_unverified`는 재확인했다.

**11:33 KST · 별도 검증** · 임시 API 31 단말을 빈 카메라 이미지로 부팅한 뒤 모의 QR로 교체하고 기본 카메라에서 표시를 확인했다. `target/025-remote-android/camera-test-SXujRU.png`에는 등록할 수 없는 시험값만 있다. 임시 단말을 종료·정리했다. 새 발급 시점으로 앱의 QR 등록과 PC 비활성 차단을 함께 검증하는 작업이 남아 있다. 인접 WPF 소스 385개의 경로·파일 지문은 시작 시점과 동일했다. 문서 검사 23건과 정적 파일 18개도 통과했다.

**2026-12-23 10:50 KST** · Android 시험(`scripts/game-install/android-install.mjs`)에서 임시 단말의 앱으로 QR 등록·Owner 확인 후 PC 탭의 Update를 눌렀다. 5%에서 일시 정지, 탭 복귀, 재개, 취소를 확인했다. 취소와 손상 파일은 승인·실행 0회였다. 정상 요청은 휴대폰 절전 중 기존 홈 카드와 설정 행에서 설치 중·결과 확인·완료를 관찰했다. 절전 해제, 탭 복귀, 앱 재실행 후 모두 같은 작업 `d670d83c-dc10-489c-8141-9094517ca836`과 버전 `2026.11.9`, 실행 1회와 41개 파일 일치를 확인했다. Android 시험은 일반 권한 모의 설치기만 사용한다. 위 [Windows 임시 작업](#owner-업데이트와-기존-런처-화면)은 앱 요청 모듈로 검증한 별도 실행이다.

근거는 `target/025-remote-android/android-update-3B4eUT/result.json`과 모바일·PC 각 10장, `screens/c505b662-4a93-4461-a3a5-f7d468468fbc/`의 홈·설정 각 5장과 `index.html`이다. 앱 SHA-256은 `EBC18769EB6E01FFA94055152D330251A16730D8FDD86518D38D3138142A090F`, 격리 런처 DLL은 `A5920143B2BE64631EE7E57A9E9AA5D3F01823050DB350AACAA74D792DAF57F6`이다.

**재현 시 주의** · 첫 시도는 Metro 시작이 60초를 넘겨 대기를 180초로 조정했다. 다음 시도는 화면 캡처 중 시험용 전송을 정지해 WPF의 10초 수신 제한을 초과했다. 시험 서버가 2초마다 4 KiB를 전송하도록 복구했다. 기존 런처는 4 MiB 단위 또는 파일 끝에서 진행률을 기록하므로, 소형 시험에서는 보조 파일을 계속 받으면서도 5%가 유지된다. WPF 수신 제한은 그대로다.

### 원격 업데이트 파일 대조

**10:46 KST · [수신 파일 검사](../../windows/VerifyLauncherUpdate/RemoteUpdatePair.cs)** · [WPF의 원격 전달부](../../windows/VerifyWpf/RemoteUpdaterTrial.cs)는 같은 작업 폴더의 `installer.part`와 `data.part`를 수신기가 열어 둔 상태로 대조한다. 소형 시험용 배포 ID, 두 파일의 길이·해시, 서명 확인을 마친 목록의 일치 여부를 검사한다. 서버가 지정한 경로나 임의 실행 인자를 받지 않는다.

[일반 권한 검증](../../windows/VerifyLauncherUpdate/RemotePairChecks.cs)에서 WPF 업데이트·복구 42건 통과, 파일 누락·다른 작업과 혼합·다른 제품·신규 설치·이전 버전·실제 배포 ID·전송 기록 불일치 등 13건 거부, 정상 입력 1건의 복사본 유지 확인. 기존 보관본 EXE·NSISBIN 총 7,681,888,456바이트의 전체 SHA-256은 로컬 기록과 일치했다. 배포팀 서명 검증 자료가 없어 `hash_unverified`였고 설치기 실행 0회다. 실제 파일은 서명 시험 키를 사용하지 않는다.

근거는 `target/025-launcher-update/run-0b9c97f908b74b15a9e251d8c395813c/`의 `checks.txt`, `remote-pair.txt`, `launcher.txt`다. WPF SHA-256은 `C4C46C80FA7D6C37C2A5AE125699205CB80B5658B818BA9900AEE6AE2113F748`이다.

## 보관본으로 중단과 복구 검증

**2026-12-23 11:36 KST · 실제 Update 두 파일, 격리 적용** · `node scripts/game-install/review-release.mjs --local`은 수신 당시 기록과 EXE·NSISBIN 총 7,681,888,456바이트의 전체 SHA-256을 비교한다. `local_hashes_match=true`, `publisher=hash_unverified`, `install_supported=false`다. 배포팀 별도 서명과 시험 키를 사용하지 않았다. `--local <폴더>`는 원래 파일명을 사용하며 이 PC의 수신 로그가 필요 없다. [기존 서명 검증](#배포팀-파일-목록-대조)은 독립된 경로로 유지한다.

`.\scripts\game-install\verify-launcher-update.ps1 -RemotePair -ArchiveTrial`에서 WPF 복구 42건, 두 파일 조합 거부 13건을 확인했다. [격리 검증기](../../windows/VerifyLauncherUpdate/ArchiveTrial.cs)는 시험용 이전 파일과 전용 레지스트리에 실제 41개 파일 7,786,663,917바이트를 적용한다. 버전 하나를 기록한 직후 자식 검증 프로세스를 종료하고 재기동해 41개와 버전 두 개가 이전 상태로 돌아왔음을 확인했다. 같은 요청은 재실행되지 않았다. 새 요청 `e1ba2033-6707-4d29-93c4-f76579ac6183`은 전 파일과 버전 두 개 `2026.11.9` 일치, 저장 파일 유지와 중복 방지를 통과했다. 시험 폴더를 정리했다.

근거는 `target/025-launcher-update/run-44b457886273425c8932b1d511d4ab72/`의 `archive-trial.txt`, `checks.txt`, `remote-pair.txt`, `update-actions.json`이다. WPF SHA-256은 `D813A8DBAC822AB694FC419E06DD0E5EF2CF8AC46F7442708C56296E951A64AC`이다. 실제 NSIS 실행, 외부 게임 프로세스 종료, Windows 방화벽 변경과 재부팅은 없었다.

## 별도 PC에서 상태 비교

[검수 절차](../../scripts/game-install/field-review.md)에 따라 [기록 도구](../../scripts/game-install/observe-update-pc.ps1)를 같은 Windows 계정에서 `Before`, `After`, `Rebooted` 순으로 실행한다. 이전 단계 JSON, PC·계정 조합과 부팅 시각, 6개 프로세스 이름, 두 등록 버전, 기본 경로 파일 3개, 작업 수와 방화벽 ActiveStore를 대조한다. 등록 버전 두 개와 3개 지문, 실제 통신, 종료 원인과 재부팅 뒤 동작을 각각 확인한다. PID 변화는 강제 종료의 증거로 충분하지 않다.

**11:50 KST · 개발 PC에서 대조** · `target/025-launcher-update/observations-2b272e62ba2d44df9a305fa5ed0dc89b/`에서 설치 파일 3개 없음, 작업 0개, 기존 활성 규칙 4개, 부팅 시각·규칙 변화 없음과 단계 순서 오류 거부를 확인했다. 실제 재부팅 없이 `Rebooted`로 기록해도 `BootChanged=false`였다. 실기 통과로 계산하지 않는다.

검수용 코드·안내 5개를 담은 `target/025-launcher-update/field-4a4de416755e4d449bb8e2db9151a6f5/GameDay-2026.11.9-review.zip`의 SHA-256은 `C0EC1F388482D6E3FCFBA72869D33D0D637AE34CC3795A3745A7AA03BE08FFA3`이다. 압축 해제 후 원본 지문을 대조했다. 게임 파일·실행 프로그램·실측 JSON은 포함하지 않는다.

## 런처 설치기와 전용 프로그램

**2단계 시작점 · 2026-12-23 읽기 전용 대조** · Link와 연동한 [WPF 작업본](../../../uneekor-launcher/UneekorLauncher/Properties/AssemblyInfo.cs#L54)은 `uneekor-launcher`의 `sj.jung/3.0-2`, `4b9c7a0` 기반 `3.0.4.0`이다. 이 작업본에는 최초 설치기 제작 파일이 없다. 별도 [런처 작업본](../../../uneekor_launcher_new/UneekorLauncher/UneekorLauncher/Properties/AssemblyInfo.cs#L54) `uneekor_launcher_new`의 `sj.jung/3.1-test`, `ddfc79e9` 기반 `3.0.1.0`에서 아래 Inno Setup 원본 후보를 찾았다. 두 스크립트 모두 버전을 빌드 입력인 `Installer\Deploy\Launcher\UneekorLauncher.exe`에서 읽는다. 현재 그 파일이 없어 실제 패키지 버전과 배포 기준본은 미확정이다.

| 후보와 SHA-256 앞 16자리 | 확인한 설치·제거 지점 |
| --- | --- |
| [신규 런처 Setup](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Setup.iss#L73) · `14DADC4401BCC12E` | 관리자 권한, [파일 배치](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Setup.iss#L102), [설치 후 처리](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Setup.iss#L979), [제거 시작](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Setup.iss#L1089) |
| [기존 런처 Update](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Update.iss#L72) · `230A025CE4B9BCEC` | 같은 AppId와 관리자 권한, [파일 배치](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Update.iss#L101), [설치 후 처리와 자동 실행](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Update.iss#L907), [제거 시작](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Update.iss#L1000) |

[Setup](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Setup.iss#L975)과 [Update](../../../uneekor_launcher_new/UneekorLauncher/Installer/UneekorLauncher_Update.iss#L894)가 설치 중 `{app}\Launcher`를 지운다. 전용 프로그램은 이 경로와 다운로드 폴더 밖의 관리자만 변경 가능한 고정 경로에 둔다. 설치기 후보·배포 배치 파일은 실행하거나 변경하지 않았다.

**11:04 KST · [빌드 입력 읽기 전용 검사](../../scripts/game-install/verify-game-updater-bundle.ps1)** · `-ReviewInputs`가 두 후보의 동일 AppId, 관리자 권한, 삭제 폴더와 제거 처리 지점을 확인했다. `target/025-remote-updater/input-review.json`에 기록한 미확정 사항은 두 스크립트의 전용 파일 포함 여부와 배포용 런처 EXE 누락이다. WPF 참조 버전은 `3.0.4.0`이다. 이 검사는 설치기 스크립트의 텍스트와 빌드 입력만 대조하며, 내부 와일드카드의 실제 내용과 배포 승인을 증명하지 않는다.

**일반 권한 검사와 패키지 검증** · [설치 상태별 판단](../../windows/VerifyGameDaySetup/SetupChecks.cs) 29건과 [작업 정의 검사](../../windows/VerifyGameDayApproval/ApprovalTask.cs)를 통과했다. 신규 동의·거부, 중복 등록 방지, 기존 비활성 유지, 타 사용자와 외부 항목 차단, 손상·복구와 제거는 메모리에서 검사했다. 실제 설정·복구·제거 UI와 영구 등록은 별도다.

**10:20 KST · [격리 빌드](../../scripts/game-install/verify-game-updater-bundle.ps1)** · 서명이 유효한 `ISCC.exe`와 `ISCmplr.dll`로 Link의 [시험용 Inno 스크립트](../../windows/VerifyGameDaySetup/BundleTrial.iss)를 컴파일했다. 런처 EXE·DLL과 전용 EXE만 임시 폴더에 풀어 각각의 SHA-256을 대조하고 전용 프로그램의 일반 권한 자체 검사를 실행했다. 이 두 시험본은 패키지 구성 검사용이다. 런처 실행, 게임 설치, 작업 등록, UAC 요청 0회였다. 배포용 설치기나 런처 의존성 전체를 포함하지 않는다.

근거는 `target/pilot-34e5f0eb/UneekorLauncher.sln`과 `target/025-remote-updater/bundle-6eb4ed1ae19e411da8d6cfb3db54b14e/`의 `result.json`, `Setup.log`, `Update.log`다. `VerifyLauncherSetupBundle.exe` SHA-256은 `BB6D9D1A997764829D56A49B630087ACC8638DDD1DE2E0938143C79CBFE23C73`, `VerifyLauncherUpdateBundle.exe`는 `A6C04B74124145399E6DCA0F2E43C62780B0690F9E1F27B8EBB737C2CED47833`이다.

**10:33 KST · 전용 프로그램 입력 검사** · [실행 파일 직접 검사](../../scripts/game-install/verify-updater-input.mjs) 14건에서 모의 설치기 실행 0회였다. 임의 인자, 빈 작업 ID, 다른 사용자·세션, 서명·배포 ID·대상 버전·지문·보조 데이터 불일치, 잘린 입력과 추가 바이트를 거부했다. 유효한 요청도 등록 경로가 없으면 중단했고 같은 작업의 재전송은 기존 시작 기록으로 차단했다. `bundle-1f77542260a24b5a93f72aeb95ef6f3f`에서 두 패키지를 다시 빌드해 직전 SHA-256과 일치함을 확인했다.

**11:07 KST · 최신 일반 권한 검수본** · `target/pilot-934a749b/UneekorLauncher.sln`의 런처 DLL SHA-256은 `B723182042F2DB9AD15E7007C203A8DDC5882D06B962FC0B45E01350BAE3CB4E`이다. 전용 프로그램의 지문은 임시 등록 시험과 같다. 입력 거부 14건과 두 패키지 자체 검사를 다시 통과했다. `target/025-remote-updater/bundle-93366f0920e749dcbfaffc2047385237/`의 Setup 지문은 `1471FE0129365E02915A35ABBF7988ED9B7733A39BF9B6B9CAD37CA7C42B74FA`, Update는 `1E13A14DF79AE6EDC3BC874E2BBE3C91726E211ECC811BAB3AAA344D56844B96`이다.

### Windows 작업 등록과 원격 요청 검증

**2026-12-23 11:46 KST · 격리 실행** · 설치기용 작업 코드(`windows/LauncherSetup/GameDayTask.cs`)는 설치 ID와 Windows 사용자, 고정된 실행 파일의 지문과 접근 권한을 검사한다. 설치·유지·비활성화·복구·제거와 요청 실행을 분리한다. [검증기](../../windows/VerifyGameDaySetup/TaskChecks.cs)는 Windows에서 XML을 검증하고 등록 저장소와 요청 실행은 메모리에서 대체한다. 정책 29건, 정의 변경·소유권·중복·실행 중 거부, 등록 직후 불일치 때 정리, 비활성 유지와 삭제를 확인했다. 실제 Windows 영구 등록은 0건이다.

`.\scripts\game-install\run-link-trial.ps1 -RemoteUpdater -WebSnapshot`에서 원격 요청 2건이 서로 다른 모의 작업으로 처리됐다. `target/025-remote-updater/update-4f12c8c6-736e-4c22-a873-9ad4d667b74b.json`과 `screens/070e71b6-f0f6-4e13-b5ff-a5d8216a2d2b/registration.txt`에 기록했다. `target/pilot-ee0ac919/` WPF SHA-256은 `B0417F47B21F7A7FF8A2489ED82D3ECBD20FADBFD080A91DBADC310608C1BBC8`이다. 입력 거부 14건과 `bundle-6f9bfcb49f444b1ea91bd4e85e9c9d7a/`의 시험용 Setup·Update 검사를 통과했다.

**제품 연결에 남은 조건** · `target/025-remote-updater/input-review-20261223-2.json`에서 위 두 후보의 지문·AppId가 유지됐으나 배포 EXE와 두 프로그램의 배치 근거가 없었다. 설치된 `C:\Uneekor\Launcher\UneekorLauncher.exe`는 `2.3.4.0`이고 연동 소스는 `3.0.4.0`이다. `%ProgramFiles%\Uneekor\GameDayUpdater\UneekorGameDayWorker.exe`는 보호된 전용 실행 파일의 제안 경로다. 현재 일반 권한 시험용 `UneekorGameUpdater.exe`와 구분한다. 실제 실행 파일 제공, 설치기 연결과 보호된 작업의 최종 Owner 승인·결과 전달은 아직 제품에 적용하지 않았다.

## 다른 PC 적용 절차

**GameDay 업데이트 제안 · 2026-12-23 미배포** · PC와 Windows 사용자별로 한 번 승인한다. 검수 도구(`scripts/game-install/verify-update-approval.ps1`)는 종료할 때 임시 작업을 지우므로 배포하지 않는다.

### 개발팀이 제품에 넣을 기능

1. [서명한 런처 설치기](#런처-설치기와-전용-프로그램)에 전용 프로그램과 등록·복구·제거를 포함한다. 기본값은 꺼짐이다. 명시적 동의와 승인 계정 일치 시에만 보호된 고정 경로에 설치하고 [사용자별 작업](https://learn.microsoft.com/en-us/windows/win32/taskschd/security-contexts-for-running-tasks) 한 개를 등록한다. 갱신 때 중복을 막고 비활성 설정을 유지한다. 자동 실행 예약은 없다.
2. 최초 실행은 사용자·세션·경로·작업 정의의 자체 검사로 제한한다. 일반 권한 런처는 상태 조회와 실행 요청만 한다. [다운로드 큐](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs#L612)와 [수동 경로](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs#L20)는 유지한다.
3. [정식판 응답](../../crates/server/src/shared_pc/game_download.rs#L377)은 `install_supported=false`다. 지원 PC·Owner에게만 요청을 열고 설치 직전 PC·사용자·작업·버전·사용권·점유·잠금·중복과 일회성 허가를 대조한다. 보호된 EXE와 NSISBIN이 승인본과 일치할 때만 `/S`로 실행한다. 사용자 입력 경로나 명령은 승격하지 않는다. 종료 코드·두 게임 EXE 버전·해당 사용자 런처의 인식 결과를 앱에 보낸다.
4. 비활성화·권한 회수·계정 변경·손상·승인 취소 시 실행을 차단한다. 복구는 PC에서만 요청하고 보호 파일 교체 시 다시 승인한다. 실패·제거 시 소유가 확인된 항목만 지운다.

### PC별 최초 설정과 일상 사용

- **최초 설정** · 정식판과 사용권, Owner를 확인한다. 새 PC는 설치 중, 기존 PC는 갱신 뒤 제안 메뉴 **설정 → Link → 휴대폰에서 GameDay 업데이트 허용**에서 한 번 승인한다. 기존 게임과 등록을 유지한다. PC나 사용자가 바뀌면 새로 설정한다.
- **이후 요청** · [같은 로그인 세션](https://learn.microsoft.com/en-us/windows/win32/api/taskschd/ne-taskschd-task_logon_type)과 [계정별 설치 정보](https://learn.microsoft.com/en-us/windows/win32/sysinfo/predefined-keys)를 사용한다. 잠금 해제·런처와 Agent 온라인·빈 타석에서 Owner가 요청한다. 다른 관리자 암호가 필요하거나 작업 실행이 차단된 PC는 수동 업데이트를 유지한다. 암호를 저장하거나 UAC를 끄지 않는다.
- **확대 조건** · [임시 등록 시험](#기존-설치기-관리자-승인-검증) 후 복원 가능한 별도 PC에서 실제 Setup·Update의 유지·복구·제거를 확인한다. 재부팅·재로그인 후 작업 1개, 추가 승인 0회, 다른 계정·회수·손상 시 실행 0회, 제거 후 잔여 작업 0개와 [설치기 부수 동작](#업데이트의-추가-설정)·[R1~R6](#요구사항과-검증)을 확인한다.

## 모바일 설치 검수

[최종 허가와 적용 기록](025-wpf-game-update.md#서명-시험과-최종-허가) · [실제 앱의 요청 코드](../../../uneekor-mobileapp/src/data/link/game-install.ts) · [PC 탭](../../../uneekor-mobileapp/src/features/agent/components/game-install.tsx) · [앱 요청 모듈 검사](../../scripts/game-install/mobile-install.mjs) · Android 화면 검증(`scripts/game-install/android-install.mjs`)

**Android API 31 · 2026-12-23** · [실행 방법](025-wpf-game-update.md#격리-wpf와-모바일-시험). 매번 새 x86_64 에뮬레이터에서 앱의 이메일 로그인 화면을 사용한다. 로컬 계정 서버(`scripts/game-install/android-account.mjs`)는 앱이 생성한 Client-Id와 임시 계정을 묶어 로그인 응답을 발급한다. 앱의 SecureStore·HTTP·WebSocket·QR 스캐너는 교체하지 않는다. 격리 WPF 설정 화면에서 읽은 QR을 가상 카메라용 이미지로 만들고, 앱에서 연결을 요청한 뒤 WPF에서 Owner 등록을 승인한다. 로그인과 제어는 로컬 TLS로만 통신한다.

격리 WPF의 [시험 창](../../windows/VerifyWpf/GameTrial.cs)은 PC가 앱의 조회·조작에 응답한 작업 상태를 [WebView2](../../windows/VerifyWpf/GamePage.cs)에 전달한다. 별도 조회나 설치 요청을 보내지 않는다. 앱의 영문 표시와 WPF의 한글 표시, 작업 ID·순번·수신량·버전, SQLite의 허가 기록과 파일 적용 횟수를 비교한다. PC 탭의 시험 결과와 기존 v7 제품 조회는 별개다. 실사용 런처의 화면과 게임 상태는 이 시험에서 바뀌지 않는다.

| 검수 기준 | 2026-12-23에 확인한 범위 |
| --- | --- |
| 등록된 Owner와 지원 PC에서만 보임 | 로컬 서버가 멤버의 기능 표시와 요청을 거부했다. 앱은 지원 표시와 Owner·단말·연결 상태를 함께 확인한다. 기존 v7 실행과 수동 경로는 유지한다. |
| 신규 설치·업데이트 구분과 이어받기 | Android에서 기존 시험 버전 `2026.7.21`에는 `Update`, 별도의 빈 경로에는 `Install`이 표시됐다. 두 화면 모두 5%였고 WPF 수신량 16,384 / 278,528 B가 서버 기록과 일치했다. 일시 정지 후 홈 탭을 거쳐 돌아와도 같은 작업과 순번 3을 유지했다. 재개 시 서명 목록을 다시 요청하지 않았다. |
| 취소와 손상 차단 | 각 유형에서 첫 작업은 재개 후 취소하고 두 번째 작업에는 손상된 데이터를 보냈다. 앱과 WPF가 각각 취소와 파일 확인 실패를 표시했다. 두 작업 모두 최종 허가와 파일 적용은 0회였다. |
| 절전 중 완료와 화면 복귀 | 각 유형의 세 번째 작업에서 Android 절전 중 PC가 시험 파일 41개를 한 번만 적용했다. 모든 SHA-256이 일치했다. 절전 해제 후, PC 탭 복귀 후, 앱 강제 종료·재실행 후 모두 같은 작업 ID·순번 6·버전 `2026.11.9`였다. WPF가 처리한 조작은 유형별 총 6회(시작 3회, 정지·재개·취소 각 1회)였고 복귀 시 조회만 늘었다. |
| 별도 회귀 시험 | 앱 요청 모듈의 응답 유실 시 동일 키 재시도, 계정 변경 전 응답과 중복 탭 차단, 6개 언어 표시는 기존 검증 범위다. [WPF 직접 시험](025-wpf-game-update.md#서명-시험과-최종-허가)을 두 유형 모두 다시 실행해 허가 전 권한 회수 시 적용 0회, 등록 중 강제 종료 시 복원 1회, 완료 후 재접속 시 추가 적용 0회를 확인했다. |
| 남은 실기 | 물리 단말·실사용 계정과 승인된 정식판을 사용한 검수, 실제 게임 수신부터 설치·런처 인식까지의 [R1~R6](#요구사항과-검증)은 남아 있다. |

**검수본과 기록** · Link `6767b35`, 모바일 `9fa3dd8b`, WPF `4b9c7a0`, 런처 웹 `d792ce23a` 기반의 로컬 변경 포함 작업본이다. `target/pilot-264ae6c7/Build/Debug/UneekorLauncher.dll`의 SHA-256은 `76C19B72FB29151ABBA05C5CD12667671CA2B37159164D6232D718123B1AA739`다. `target/025-install-flow/android-update-j7Y5Y2/result.json`과 `target/025-install-flow/android-setup-dbO1Gn/result.json`에 APK·검수 도구·런처·Agent 지문과 요청·상태·적용 기록을 남겼다. 각 폴더에 Android와 WPF의 10단계 화면 20장씩을 보관했다. 임시 인증서와 에뮬레이터는 실행마다 교체한다.

**2026-12-23 회귀 결과** · 앱 PC 탭·Link 요청과 복구 80건, 앱과 SDK 타입 검사, 설치 관련 Node 119건, PowerShell 모의 87건, API 문서 23건과 로컬 생성 검사 18개 파일이 통과했다. 임시 로그인 시험(`scripts/game-install/android-account.test.mjs`)은 잘못된 비밀번호·단말·토큰을 거절하고 동시에 로그인해도 세션이 하나만 발급되는지 확인한다.

## 신규 설치 가능성 검증

**2026-12-23 · 초기 모의 14건 당시 · 제품 기능 미개방** · 기존 정식판 수신 API는 업데이트 전용이다. 신규 설치 요청은 거절하고 기존 요청에 등록이 없으면 `not_installed`로 중단한다. 시험용 호스트는 [별도 검증 프로그램](../../windows/VerifyLauncherUpdate/SetupChecks.cs)에만 들어 있다. 실사용 런처·설치기·서비스·HKCU·방화벽 설정을 변경하지 않았다. 이후 [WPF 공통 엔진 25건과 최종 허가](025-wpf-game-update.md#서명-시험과-최종-허가)를 추가했다.

| 확인한 범위 | 결과 |
| --- | --- |
| [실제 Setup 보관본](../../windows/VerifyLauncherUpdate/Archive.cs) | `C:\Uneekor\Download\GameDay`의 2026.11.9.0 두 파일 7,681,889,413 B를 읽기 전용으로 검사했다. 두 전체 해시와 게임 블록 40개의 해제 후 크기·해시를 확인했다. 외부 요청·설치·게임 실행은 0회다. |
| [Setup 고유 설정](../../scripts/game-install/inspect-payload.mjs) | EXE가 `requireAdministrator`를 선언한다. 경로 콜백의 종료 명령 6개, 본 섹션의 방화벽 동명 규칙 삭제 1개와 추가 4개, HKCU 값 8개, 별도 제거 프로그램을 확인했다. 제거 파일은 67,904 B이며 SHA-256은 `C6AA76A5AA8FAA5E609A3E42318E9D2A9EDE3F0A088CDCC45D30EFC8F139599F`다. Update의 67,344 B 파일과 다르다. 관측값은 배포처의 서명된 목록을 대체하지 않는다. |
| 로그인 사용자 읽기 전용 | 비승격 프로세스에서 GameDay 폴더와 두 등록 키가 없었다. HKCU 32·64비트의 제품·제거 상위 키를 `CreateSubKey` 접근으로 열 수 있었고 `C:\Uneekor`에는 수정 허용 항목이 있었다. 실제 위치에서 생성·삭제하지 않았다. |
| 이 PC의 방화벽 | ActiveStore에서 기본 위치의 두 EXE에 대한 인바운드 두 규칙에 `Enforced`가 있었다. 아웃바운드 두 규칙은 `OptimizedOut`이고 세 프로필의 기본 송신 정책은 허용이었다. 이전 설정이 남은 PC의 관측으로, 신규 PC의 동작이나 실제 통신을 보증하지 않는다. [Windows 방화벽 규칙 우선순위](https://learn.microsoft.com/en-us/windows/security/operating-system-security/network-security/windows-firewall/rules)도 고려한다. |
| 빈 폴더와 전용 Windows 하이브 | 모의 Owner 요청에서 실제 WPF의 수신기·작업 상태·예약과 설치 판정을 사용했다. 메모리로 제공한 시험 패키지를 수신·검증하고 시험용 파일 41개를 새 폴더로 옮긴 뒤 두 키의 값 8개를 기록했다. 닫았다가 다시 열어 두 EXE와 버전 `2026.11.9`를 확인했다. 같은 요청을 다시 처리해도 한 번만 반영했다. |
| 차단과 실패 | 기존 경로·부분 등록, 약관·필수 구성 요소 미충족, 방화벽 준비 누락·미확인, PC 잠금, 수신 데이터 변조, 허가 중 취소·회수와 허가 후 정책·경로 변경을 차단했다. 제품 키만 만든 시점에 기록 오류를 주입해 설치 경로와 두 등록 키가 없는 상태로 복원했다. 이 단계에서는 신규 설치 중 프로세스 강제 종료를 시험하지 않았다. |

[재현 방법](025-wpf-game-update.md#격리-wpf와-모바일-시험) · `target/025-launcher-update/run-fa654a2f0afa451e860d298ac38598ec`에서 기존 42건과 신규 14건을 확인했다. 신규 14건은 같은 격리 DLL로 3회 연속 통과했다. `target/pilot-46b409ad/Build/Debug/UneekorLauncher.dll`의 SHA-256은 `8788805AC27F6DAA3459810CABDB3638C48A80A1DFC5C00529BE0B75E6A32162`다. 두 보관본의 대조 결과는 `target/025-launcher-update/setup-review-5a1163175b3540aba3324ed5309529ac/comparison.json`에 있다.

**실사용 조건** · 기존 수동 설치기의 `runas /S`에는 [Windows 권한 확인](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/user-account-control/how-it-works)이 남는다. 런처가 일반 권한으로 처리할 때는 제품이 지원하는 파일 단위 설치 방식, 공식 Setup 배포 목록과 승인된 설치 경로, 사용권·약관, 저장 공간, 필수 구성 요소, 방화벽 정책과 최종 Owner 허가를 미리 확인해야 한다. 관리자 작업이 필요한 PC에는 사전에 해당 설정만 준비하는 방안을 별도로 검토한다. 권한이 없거나 상태가 불분명하면 모바일에 준비가 필요한 이유를 표시하고 중단하는 것이 목표다. 이번에는 준비 조건과 Owner 허가를 모의로 입력했다. 실제 휴대폰·서버에서 신규 설치를 요청하거나 게임을 실행하지 않았다.

## 업데이트의 추가 설정

**2026-12-23 · 기존 Update 보관본 읽기 전용** · [분석 도구](../../scripts/game-install/inspect-payload.mjs)에서 `node scripts/game-install/inspect-payload.mjs --actions`는 고정된 EXE 지문을 확인하고 NSIS 헤더와 보조 파일의 마지막 블록만 읽는다. 전체 해시는 [WPF의 오프라인 검증](025-wpf-game-update.md#격리-검증-결과)에서 대조했다. 아래는 이 빌드의 명령이며 모든 동작의 제품 필수 여부와 파일 단위 대체 지원은 배포팀 확인 대상이다.

| 명령 위치 | 기존 업데이트의 동작 | 런처에서의 처리 |
| --- | --- | --- |
| 37~46 | 임시 플러그인 폴더, System.dll과 설치기 중복 실행 방지 뮤텍스, 중복 실행 시 메시지와 중단 | 설치기를 실행하지 않는다. 런처 작업 예약과 경로별 잠금으로 중복 적용을 막는다. 외부 수동 설치기와의 동시 실행 검수는 남았다. |
| 49~54, 55~143 | [프로세스 6개 강제 종료](#설치-절차와-실행-파일-대조) 후 폴더를 선택해 40개를 기록한다. `UE4PrereqSetup_x64.exe`도 파일 중 하나다. 10개 외부 실행 명령은 강제 종료 6건과 방화벽 4건으로, 해당 빌드에서 재배포 패키지 별도 실행이나 게임 자동 시작은 관찰되지 않았다. | 사용 중이거나 잠금·점유 상태가 불명이면 진행하지 않는다. 파일별 교체만 하며 설치 폴더 전체를 제거하지 않는다. |
| 144~147 | `Uneekor GameDay` 규칙을 두 EXE마다 인바운드·아웃바운드, 모든 프로필로 추가한다. | 이 PC의 로컬 방화벽 저장소에는 기본 위치 두 경로에 활성 허용 규칙 4개가 남았다. 현재 설치 여부나 유효 정책을 의미하지 않는다. 추가·삭제는 하지 않았다. 필수 규칙이 빠진 경우의 처리만 별도 권한 검토 대상으로 둔다. |
| 151~152 | HKCU 제품 키의 `Path`는 설치 폴더의 `G3_Main.exe`, `Version`은 `2026.11.9`다. | 기존 경로를 검증하고 버전만 갱신한다. 미등록 상태는 차단한다. |
| 153 | 설치 폴더에 `Uninstall.exe`를 쓴다. 게임 파일 목록과 별도인 오프셋 7,681,769,950의 블록이며 해제 시 67,344 B, SHA-256 `43427B9A0EE7913983660074FEDB367C3A7654B292BC8FAFEEF25A985335ED88`이다. | 제거 프로그램도 별도로 검증하고 백업·복구 대상에 포함했다. 내부 제거 섹션 40~43은 설치 폴더와 두 HKCU 키의 제거 명령이다. 업데이트에서는 실행하지 않는다. |
| 154~159 | HKCU 제거 키에 `UninstallString`은 제거 EXE, `DisplayName`은 Uneekor GameDay, `DisplayIcon`은 시작 EXE, `DisplayVersion`은 목표 버전, `URLInfoAbout`은 `https://www.uneekor.com`, `Publisher`는 Uneekor를 기록한다. | 기존 등록 검사(`windows/LauncherUpdate/GameDayProduct.cs`)에서 버전 외 항목이 다르면 중단한다. `DisplayVersion`과 제품 버전을 함께 복원하며 목록 외 값은 보존한다. |

## 기존 패키지의 게임 파일

**2026-12-22 재검증 완료** · [오프라인 검사](../../scripts/game-install/inspect-payload.mjs)에서 Setup·Update의 게임 파일 40개 경로·오프셋·블록 CRC와 압축 구간 [7018, 7681769950)의 SHA-256이 일치했다. 전체 보조 파일 해시는 다르다. Update를 메모리에서 순차 해제해 7,786,596,573 B의 [개별 크기와 SHA-256](../../windows/GameInstaller/GameDay20261109.json)을 기록했다. 최초 근거는 `target/025-pc-gameday/content-review.json`이다. 읽기 루프 수정 후 `node scripts/game-install/inspect-payload.mjs`에서 목록 전체와 압축 구간 지문 `392E018F429161CD46213D14C239C0653150B584C004344C9FE1EFEAEAECBB3A`을 재확인했다. 원본 요청·게임 설치 0회.

Update 강제 종료는 본 섹션이다. Setup은 경로 화면의 콜백에 있고 [NSIS 무인 분기](https://github.com/kichik/nsis/blob/master/Source/exehead/Ui.c#L366-L433)와 [일반 권한 샘플](../../scripts/game-install/silent-sections.nsi)에서 /S와 /S /D 결과 10·11로 화면 생략을 확인했다. 두 빌드 모두 본 섹션의 방화벽과 HKCU 기록은 남는다. 실제 설치기는 실행하지 않았다.

**[이전 서비스 검증](025-game-install-service.md#제품-패키지-본문-검증)** · 시험 키로 두 파일의 임시 사본과 40개 게임 파일을 대조했다. 제품 기본값은 `publisher_missing`이다. 현재 [WPF 검증](025-wpf-game-update.md#격리-검증-결과)은 제거 EXE와 등록 복원까지 별도로 검사한다.

**배포팀에 필요한 부분** · 최종 배포본의 독립 서명 자료와 기존 패키지의 파일 단위 적용 지원 여부, 허용 이전 버전·필수 등록 및 복원 조건을 확인한다. 새 설치기 요청은 이 방식의 지원 여부를 확인한 뒤 판단한다. 관측 목록은 배포 서명을 대신하지 않는다.

## 신규 설치와 업데이트 비교

**2026-12-22 16시 · 읽기 전용** · `C:\Uneekor\Download\GameDay`에서 기존 `GameDay_Setup_2026.11.9.0.exe`와 `.nsisbin`을 찾았다. EXE는 `Uneekor, Inc`의 유효한 서명, `Uneekor GameDay Setup`, 관측 SHA-256 `0E63B6E8289077F0A2EF590E295206C3F12AC06D3DCB90947BEED0E7E057A494`였다. 두 EXE의 NSIS 헤더를 메모리에서 읽어 [기존 분석](#설치-절차와-실행-파일-대조)과 대조했다. 아래 번호는 0부터 센 명령 위치다. 설치기를 실행하지 않았으며 신규 설치용 보조 파일은 길이만 확인했다.

| 구분 | `update` 보관본 | `setup` PC 캐시 |
| --- | --- | --- |
| EXE / NSISBIN 크기(B) | 69,864 / 7,681,818,592 | 70,664 / 7,681,818,749 |
| 권한과 강제 종료 | `requireAdministrator`, 49~54 | `requireAdministrator`, 11~16 |
| 방화벽 변경 요청 | 144~147 추가 4건 | 155 동명 규칙 삭제 후 156~159 추가 4건 |
| HKCU 제품 경로·버전 / 제거 정보 | 151~152 / 154~159 | 163~164 / 166~171 |
| 다른 설치기 실행 중 메시지 | 44 | 62 |

`target/025-pc-gameday/installer-actions.json`에 기록했다. 같은 버전이어도 두 쌍을 섞거나 한쪽의 서명·해시를 다른 쪽에 적용하지 않는다. 설치기 내부 명령은 실제 변경 횟수를 뜻하지 않는다. [공식 무인 처리와 복구](025-game-install-service.md#배포팀과-확인할-항목)는 배포팀 확인이 필요하다.

## 배포팀 파일 목록 대조

**배포팀에 요청할 자료**

> GameDay 정식판 `2026.11.9` 업데이트를 검수 중입니다. 배포 직전의 최종 `GameDay_Update_2026.11.9.0.exe`와 `GameDay_Update_2026.11.9.0.nsisbin` 두 파일의 이름·바이트 수·SHA-256이 담긴 목록, 목록의 분리 서명, 배포 공개키를 별도 경로로 확인할 방법을 부탁드립니다. 사내 표준 서명 형식이 있으면 검증 규격도 알려 주세요. 원본 파일 재전송이나 개인키 공유는 필요하지 않습니다.
>
> 기존 설치에서 런처가 직접 파일을 교체할 수 있는지, 지원하는 이전 버전과 필수 등록 정보, 제거 프로그램을 포함한 교체·실패 복원 절차도 확인 부탁드립니다.

[검토 도구](../../scripts/game-install/review-release.mjs)는 `2026.11.9` 정식판 업데이트 두 파일의 동일성만 대조한다. 배포팀과 협의할 **제안 형식**이다. 서비스 권한·설치 방법·허용 이전 버전은 별도로 검증해야 한다. 모든 결과에서 `install_supported=false`다.

1. **현재 PC** · Node 24.22에서 `node scripts/game-install/review-release.mjs`로 `target/025-product`와 `target/025-recovery-wpf`의 실제 완료 기록, 파일별 크기·해시와 `target/qa-025` 두 파일의 길이를 대조했다. 기록끼리 일치했고 `hash_unverified`였다. 원본 요청과 대용량 파일 재해시는 없었다.
2. **배포팀의 보관소** · 최종 서명이 끝난 배포 직전 원본 폴더에서 `node scripts/game-install/review-release.mjs --archive <원본폴더> <새목록.json>`을 실행하면 원래 파일명 두 개를 순서대로 읽어 길이와 SHA-256을 기록한다. `release_id`, 제품·채널·유형·목표 버전과 예상 서명자도 포함한다. 기존 파일을 덮어쓰지 않는다. 이 PC의 다운로드본으로 배포 근거를 만들지 않는다.
3. **서명과 대조** · 배포팀이 생성한 JSON의 바이트 그대로를 게임 배포 전용 ECDSA P-256/SHA-256 키로 서명하고 64 B IEEE P1363 분리 서명을 제공한다. 공개키는 독립적으로 확인한 비압축 65 B 16진수 값이다. `node scripts/game-install/review-release.mjs --verify <목록.json> <서명.sig> <공개키>`는 서명과 목록이 모두 일치할 때만 로컬 보관본 두 개를 다시 해시한다. `matched_supplied_key`는 제공된 키 기준 일치다. Agent 배포 키나 시험 키를 사용하지 않는다. 다른 공식 서명 형식이 있으면 배포팀 규격부터 대조한다.

[검증](../../scripts/game-install/review-release.test.mjs) 8건 통과. 서명 위조·누락, 신규 설치·알파판·추가 인자·보조 파일 변경·누락·크기·이름 변경을 거절했다. 실제 배포팀 원본과 키는 미확보다.

## 보관본과 재시작 검증

**2026-12-22 15시 · 이 PC** · [정식판 다운로드 복구](025-wpf-game-update.md#정식판-다운로드-복구)에서 기존 `target/qa-025` 두 파일과 `target/025-product`의 수신 기록을 대조했다. 로컬 서버 → Agent → WPF에서 수신 중·완료 후·임시 파일 손상 후 WPF를 강제 종료하고 같은 작업을 복구했다. 원본 서버 요청과 설치 실행 0회. [실제 설치 전제](025-game-install-service.md#이-pc의-실제-설치-전제)에서는 사용자 등록과 설치된 정식판을 확인하지 못했다. [모바일 소스 대조](../api/game-download.md#모바일-작업본-대조)는 읽기 전용으로 마쳤다.

현재 [검사 도구](../../scripts/verify-game-download.ps1)의 `-CheckGameDayCache`는 로그인 사용자의 64비트 제품 키 `Path`가 가리키는 로컬 고정 디스크 위치를 먼저 확인한다. `-InstalledDirectory`로 다른 폴더를 지정해도 사용자 등록 불일치를 별도로 표시한다. 두 파일이 같은 이전 버전이고 사용자 경로도 맞아야 `existing_update_candidate`가 된다. 이 판정은 사용권·무인 설치 허가를 의미하지 않는다. 미등록·판정 불가·경로 불일치 등 7건을 추가해 PowerShell 87건 통과.

## 실제 파일 수신과 화면

**2026-12-22 · 이 PC의 로컬 shared-pc → Windows Agent → WPF → 정식판 2026.11.9** · 등록 Owner 역할의 요청 도구가 [실제 다운로드 API](../api/game-download.md)를 호출했다. 임시 계정과 격리 프로필에서 설치 버전·사용권·배포 응답의 사전 판정만 시험값으로 대체했다. 인접 런처의 실제 요청 처리기와 파일 수신 코드를 사용했다. 기존 실행 중인 런처와 서울 서버, 모바일 코드는 변경하지 않았다.

| 확인 항목 | 결과 |
| --- | --- |
| 차단 | 미등록 단말, 다른 Owner·런처 계정, 임의 URL, 다른 배포, 게임 사용 중, 첫 샷 전 Live Range 연결, 점유 확인 불가, 수동 업데이트 중 요청을 거절했다. [설치 직전 차단](025-wpf-game-update.md#점유와-잠금-재검사)은 서명 시험 경로에서 별도 확인했다. |
| 중복과 취소 | 같은 키 재전송과 다른 키의 추가 시작이 한 작업으로 합쳐졌다. 170,722,926 B에서 취소하고 해당 작업의 임시 폴더 삭제를 확인했다. 새 작업 중 이전 키를 재전송해도 이전 취소 상태만 반환했다. |
| 정지와 이어받기 | 4,268,846 B에서 정지해 로컬 서버 재시작 후에도 같은 작업과 순번 263을 조회했다. EXE 69,864 B는 재수신하지 않았다. 데이터의 4,198,982 B부터 HTTP 206으로 이어받고 이전 구간의 정지 요청은 거절했다. |
| 파일 검증 | 데이터 7,681,818,592 B, 두 파일 합계 7,681,888,456 B. 전체를 다시 읽어 [기존 관측 SHA-256](#다운로드와-해시-대조)과 일치했다. 최종 순번 440089, `downloaded / hash_unverified`, `version=null`, `starts=0`이다. |
| 원본 이용량 | 두 파일 정보 조회와 순차 수신만 했다. 취소분 포함 로컬 기록 7,852,611,382 B. 원본 측 실제 송신량은 측정하지 않았다. 병렬 수신·부하 시험은 없었다. 진행 조회와 재시작은 로컬 Link에서만 했다. 시험용 사본은 종료 시 정리했고 기존 보관본은 유지했다. |
| 화면 | 새 런처 웹 작업본으로 기록을 다시 재생했다. 일시 정지, 수신 50%, 파일 확인 중, 다운로드 완료를 WebView2에서 대조했다. 기존 ‘지금 업데이트’ 버튼 유지, 외부 요청과 변경 요청 0건. 수신 당시와 화면 검증의 빌드는 다르다. |

**로컬 근거** · `target/025-product/release-0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361.json`은 요청 키·작업 상태·파일 대조 기록이다. 같은 폴더의 `release-{paused,downloading,verifying,downloaded}.png`는 [재생 검증](../../scripts/game-install/check-release.mjs) 화면이다. Git에는 포함하지 않는다. 원본 수신 당시에는 WPF를 종료하지 않았다. 후속 [복구 검증](#보관본과-재시작-검증)과 APK·실사용 계정, 서울 원격 주소, 실제 설치 결과를 구분한다.

## 이전 검증 기록

- 12월 22일 [수동 작업과 원격 예약](025-wpf-game-update.md#수동-작업과-원격-설치-예약) 3종, 21일 [1B 설치 클라이언트](025-game-install-service.md#1b-설치-클라이언트-검증) 원본·ISO 각 140건, C# 모의 30건, 미리보기 1,605개 시점, 다운로드 모의 80건과 Node 109건을 확인했다.
- [등록 시험용 Debug](#로컬-서비스-등록-테스트)와 [수동 GameDay 설치](#gameday-설치-마법사-생략)는 휴대폰 설치와 별개다.

**2026-12-20 개발 순서** · [C# 모의 검사](025-wpf-game-update.md#작업-상태-모의-검증), [WPF 화면](#link와-wpf-연동-검증), [모바일 API 인계](../api/game-update-trial.md) 순으로 진행했다. 당시 [1B·1C](#보류한-실기)는 보류했다.

## 격리 WPF 서명 파일 다운로드

**2026-12-22 · [로컬 통합 검증](025-wpf-game-update.md#격리-wpf의-http-다운로드)** · Owner 요청 도구 → Rust 서버 → C# Agent → 격리 WPF → WebView2 홈 카드에서 시험 파일 6,389 B의 진행률과 상태를 대조했다. [실행 안내](025-wpf-game-update.md#격리-wpf와-모바일-시험)의 `-DownloadChecks -LauncherSnapshot -WebSnapshot`으로 수신·단말 회수를, `-InstallService -LauncherSnapshot -WebSnapshot`으로 기존 설치 회귀까지 확인한다. 76 B 메모리 시험은 별도로 유지했다.

- **R1** · HTTP 수신 중 데이터 손상, 정지한 EXE 부분 파일의 같은 길이 변조, 인계 직전 데이터 변경을 모두 차단했다. 파일 확인 실패와 사용자 취소는 서명 허가·실행·프로필 변경 0건이었다.
- **R5** · 2,048 B에서 정지한 EXE와 4 B에서 응답이 잘린 데이터를 각각 남은 구간만 요청했다. 완료 뒤 WPF를 강제 종료해도 같은 작업의 시작 수는 1회였다. 허가 전 세션이 사라지면 재개 후 파일 확인에서 멈추고 설치하지 않는다. 허가 뒤의 결과 조회는 기존 [조회 전용 복구](025-wpf-game-update.md#wpf-프로세스-재시작)를 유지했다.
- **범위** · 일반 권한의 서명 시험 파일과 임시 프로필만 사용했다. [GameDay 보관본](#다운로드와-해시-대조)의 기존 관측값은 다시 일치했다. 공식 해시·설치 인식과 [격리 게스트](025-game-install-service.md#1b-게스트-검수표) 검수는 여전히 필요하다.

## 설치 허가 전후의 휴대폰 교체

**2026-12-22 · R5 격리 시험 통과** · [실행 안내](025-wpf-game-update.md#격리-wpf와-모바일-시험)의 `-PhoneChecks -LauncherSnapshot -WebSnapshot`으로 [모의 이메일 인증](../../scripts/account-qr/controllers.mjs)을 거쳐 같은 Owner의 휴대폰을 교체했다. [서명 시험 파일을 사용하는 격리 WPF](../../windows/VerifyWpf/InstallSession.cs)에서 최초 요청 단말의 권한을 확인한다. 실제 게임·Windows 서비스·서울 서버·모바일 앱은 변경하지 않았다.

| 교체 시점 | 확인 결과 | 화면·HTTP 기록 ID |
| --- | --- | --- |
| 다운로드 중 `revoke` | 2,048 / 6,389 B에서 교체했다. 새 단말의 조회와 기존 키 재전송 후에도 원래 단말을 기준으로 서버가 거절했다. 파일 확인 순번 6 → `stopped/permit_denied` 순번 7, 서명 허가·조회권·시작 기록·실행·프로필 변경 0건이었다. 새로고침 후에도 **설치 전 중단**, 기존 버전 `1.0.0`이었다. | `72c0acbf-9fc2-4162-a54f-ee4a0364b0ee` |
| 허가 직후 `granted` | 허가 서명 후 실행 기록과 프로필 변경이 아직 0건일 때 교체했다. 새 단말이 같은 허가 상태를 조회하고 설치가 한 번만 완료됐다. | `3fe6bd3b-890b-44d8-9436-3e7f53f1b856` |
| 결과 확인 중 `replace` | 순번 9에서 교체했다. 같은 작업이 순번 10에서 `1.1.0`으로 완료됐다. 실행 기록 1줄과 프로필 최종 쓰기 시각이 유지됐다. | `f358f952-55d5-4f09-b5d2-039d47ac831e` |

세 경우 모두 회수한 단말의 GET과 같은 키 POST는 `403 controller_required`였다. 새 단말은 같은 작업 ID와 배포 지문을 확인했다. 시험 요청 도구(`scripts/game-install/link-trial.mjs`)는 전용 관찰 파이프로 서버의 명시적 거절과 로컬 서명 미발급을 따로 확인해 단순 시간 초과와 구별한다. `target/game-install-trial/screens/<기록 ID>/`에 화면 총 20장과 요청·응답 59건이 있다.

**판정 범위** · [로컬 서버](../../crates/server/src/shared_pc/game_trial.rs)는 신규 시작에 한해 원래 단말 자격의 해시와 Client-Id를 Agent 세션에 보관한다. [시험 Agent](../../windows/Agent/LinkClient.cs)는 휴대폰 조회와 독립적으로 파일 확인 후의 재검사 요청을 전달한다. 서버가 [같은 잠금 안에서](../../crates/server/src/sockets.rs) PC 소유권·단말·런처 인스턴스·작업·배포 지문과 Agent 교체 예약을 확인하고 판정 기회를 한 번만 사용한다. 대기 중 Agent 세션이 사라지거나 4초짜리 승인 응답을 제때 받지 못하면 서명하지 않는다. 허가 후 휴대폰 교체는 시작을 취소하지 않는다. [시험 통신 버전 2](../api/game-update-trial.md)와 PC 시험 발급자로 검증했으며 제품 서버의 허가 서명·영속 저장과 별개다.

**검수본** · Link `6767b35` 기반 작업본, 웹 `d792ce23a`, 인접 런처 `4b9c7a0`에 Link가 없어 계약과 DLL 지문을 대조한 `target/pilot-af8fcc4a`(`D29960E9…C890`)를 사용했다. 기존 실행 중인 서버를 유지하고 `target/qa-025-rust/debug/link-server.exe`(`900CD008…FEB6`)에서 시험했다. `target/game-install-trial/`의 `publish/UneekorLinkAgent.dll`은 `19CB959F…6197`, `bin/VerifyWpf/debug/VerifyWpf.dll`은 `BA7FAC71…1BC3`, 서명 시험용 `Trial.exe`는 `25E08A97…1703`이다. VM용 ISO는 따로 서명했다.

**회귀** · `target/qa-025-revoke`의 시험 Agent(`9E2CBF4A…F444`)·VerifyWpf(`315D21E9…1C18`)와 서버(`D93A2DF8…9486`)로 91.005초 후 Agent 재연결, 두 버전 각각 1회 적용, 호스트 중단 세 시점의 0·1·1회 실행을 확인했다. Rust 96건과 Release 구성 검사, 기본 통신·공유 PC v7·단말 교체와 기존 v7 Agent 시험, 다운로드 80건, Node 109건, C# 30건과 1,605개 시점 대조를 통과했다.

## 다운로드 중단과 휴대폰 교체

**2026-12-22 · Windows x64 일반 권한 · 로컬 시험 통과** · [실행 안내](025-wpf-game-update.md#격리-wpf와-모바일-시험)와 [모바일용 API](../api/game-update-trial.md#다운로드-중단과-파일-손상)를 대조했다. 기존 게임과 실제 Windows 서비스, 서울 서버, 모바일 앱은 변경하지 않았다.

| 검증 | 확인 결과 |
| --- | --- |
| 런처 홈과 다운로드(`scripts/game-install/link-trial.mjs`) | 16 / 76 B에서 정지하고 새로고침과 서버 재시작 후 같은 위치에서 재개했다. 40 B(52%)에서 전송이 끊긴 뒤 이전 순번 6의 재개는 409, 중단 순번 14의 재개는 순번 15와 40 B를 반환했다. 직접 조작 시험에서도 40 B부터 같은 작업을 이어받아 `1.1.0`으로 완료했다. |
| [상태 표시](../../scripts/game-install/launcher/wpf-action.jsx)와 손상 | [격리 화면](../../scripts/game-install/launcher/wpf.css)에서 일시 정지·전송 중단·이어받기일 때 기본 ‘다운로드 중’ 문구와 중복되지 않게 했다. 검증 중 취소와 100% 수신 후 보조 파일 손상은 각각 `canceled`, `file_corrupt`로 시작 0회였다. 손상된 요청을 같은 키로 다시 보내도 재설치되지 않았다. |
| [설치 결과 확인 중 휴대폰 교체](../../scripts/account-qr/shared-wpf.mjs) | `--game-install-replace`에서 모의 이메일 인증으로 같은 Owner의 새 로그인과 단말 자격을 발급했다. 기존 단말의 GET·동일 키 POST는 확인 중과 완료 후 모두 `403 controller_required`만 반환했다. 새 단말은 GET으로 같은 PC·작업 ID·배포 지문·순번 9와 순번 10의 완료를 확인했다. |
| [설치 호스트](../../windows/VerifyWpf/InstallSession.cs) | 교체 전후 ‘설치 결과 확인 중’ 화면의 SHA-256과 호스트 PID가 같았다. 서명 파일 6,389 B를 적용해 `1.1.0` 완료, 실행 기록 1줄, 조회 서명과 등록 정보 유지, 추가 프로필 쓰기 0건을 확인했다. |
| [미지원 Agent](../../scripts/account-qr/shared-agent.mjs) | `--shared-agent --game-start`에서 로컬 서버의 시험 경로를 켜고 일반 v7 Agent로 GET과 시작 POST가 모두 `409 unsupported_action`인지 확인했다. 같은 연결에서 네 제품 조회와 모의 실행이 각각 한 번씩 성공했다. 추가 POST로 10초당 12건 제한에 걸린 마지막 실행 재전송은 서버가 안내한 시간 뒤 같은 키로 다시 보내 원래 명령 ID를 받았다. |

**모바일 인계본** · `target/qa-025/GameDay-mobile-20261222-9e825b87.zip` SHA-256 `38864F7B…ED3D`에 API 안내와 두 시험의 화면 및 JSON을 묶었다. `download`는 `target/game-trial/screens/9e825b87-7255-4fed-8065-0e538a870c77/`의 화면 14장과 응답 132건, `phone`은 `target/game-install-trial/screens/0e0fffb4-319f-4f5c-9deb-70c1af4d6f75/`의 화면 8장과 응답 18건이다. 인증 헤더·OTP 없이 28개 파일을 확인했다. 외부 전달과 실제 앱 연동은 하지 않았다.

**검수본과 회귀** · Link `6767b35` 기반 수정본에서 Rust Debug 서버(`target/debug/link-server.exe` SHA-256 `C141E376…85DB`)와 설치 시험용 `target/game-install-trial/bin/VerifyWpf/debug/VerifyWpf.dll`(`372659D7…C243`)을 빌드했다. 인접 런처 `sj.jung/3.0-2`의 `4b9c7a0`에는 Link가 없어 [직전 격리 런처와 서명 파일](025-wpf-game-update.md#장시간-작업-중-agent-재연결)의 해시·파이프 계약을 확인해 재사용했다. 메모리 시험은 `target/pilot-68c83d05/Build/Debug/UneekorLauncher.dll`(`4033FFA6…B3FC`), 웹은 `d792ce23a`를 사용했다. 미지원 Agent는 `target/game-trial-regression/bin/UneekorLinkAgent/debug/UneekorLinkAgent.dll`(`3E487B66…98D6`)이다.

서명 시험 6개 세션의 화면 60장과 응답 163건을 확인했다. Agent 재연결은 91.016초 후 시작 1회, 두 버전 연속 적용은 버전별 1회, 중단 시험 3종은 각각 0·1·1회였다. 기본 통신·공유 PC v7·단말 교체 모의 시험과 다운로드 80건, Node 109건, C# 30건, 미리보기 1,605개 시점 대조가 통과했다.

## VIEW 설치 위치 창 확인

**2026-12-21 · PC에서 직접 시작한 정식판 2026.7.30** · `pilot-563ed27e`의 WebView 알림에서 13:10:26 KST에 VIEW 설치를 요청했고, 13:11:16에 1.29 GB·100%와 `Installing`, 13:11:33에 `Failed`를 확인했다. 13:10:37의 취소는 GameDay였다. 사용자가 본 설치 위치 창은 VIEW 신규 설치기에 있다. 검사 시점에 현재 사용자의 등록 경로와 기본 폴더가 없었다. [일반 EXE 처리](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs)는 설치기 종료 코드를 기록하지 않아 실패 원인은 확정하지 못했다.

- 공식 배포처의 `VIEW_Setup_2026.7.30.0.exe`와 `VIEW_Update_2026.7.30.0.exe`에서 각각 첫 1 MiB만 받아 NSIS 3.11 헤더를 확인했다. 둘 다 Windows 관리자 권한이 필요하며 기본 경로는 `C:\Uneekor\VIEW`다. 신규 설치에는 경로 선택 페이지가 있고 업데이트에는 없다. [실행 분기](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)는 GameDay 정식판에만 무인 옵션을 지정한다.
- [NSIS 옵션](https://nsis.sourceforge.io/Docs/Chapter3.html#installerusage) 중 `/S`로 마법사를 생략하고 마지막 인자 `/D=`로 절대 경로를 지정하는 동작을 일반 권한 모의 설치기에서 확인했다. 실제 VIEW 패키지를 실행하거나 설치 동작을 바꾸지 않았다.
- 두 패키지 모두 주 설치 절차에서 VIEW, SubVIEW, SwingMx를 강제 종료하고 대상 폴더를 [재귀 삭제](https://nsis.sourceforge.io/Docs/Chapter4.html#rmdir)한 뒤 파일을 쓴다. 설치의 65번, 업데이트의 52번 명령에서 확인했다. 무인 설치 검토 시 사용 중인 프로세스와 대상 경로, 기존 데이터 보존을 먼저 확인한다. 신규 설치와 기존 폴더를 교체하는 업데이트는 따로 검증한다.
- 검사 당시 웹 작업본은 `jm/3.1` `5d5ba573a`였다. `jm/link-test`의 `d792ce23a`에 설치 단계와 결과 재조회가 있다. 네이티브의 실행 인자와 웹 표시를 별도로 점검한다.

## 로컬 서비스 등록 테스트

**2026-12-21 · Windows x64, 별도 Debug 전용** · [빌드 스크립트](../../scripts/wpf-pilot/Build.ps1)의 `-RegistrationTrial` 옵션은 격리 복사본에만 [시작 확인](../../scripts/wpf-pilot/registration/RegistrationWindow.cs)을 추가한다. 런처 원본, 웹, 기존 설치본과 배포 스크립트는 이 시험을 위해 수정하지 않는다. [1B 시험 서비스](025-game-install-service.md#1b-격리-windows-준비)와 이름과 기능이 다르다.

1. [일반 Debug](../../README.md#일반-debug와-실제-앱)와 같은 준비에 .NET Framework 4.8 참조 어셈블리와 인접 `uneekor_launcher_new`의 Inno Setup 6 컴파일러를 사용한다. 저장소 루트에서 `.\scripts\wpf-pilot\Build.ps1 -Configuration Debug -RegistrationTrial`을 실행한다. 빌드 과정에서는 서비스를 등록하지 않는다.
2. 기존 런처의 메인 메뉴에서 **런처 종료**를 선택한다. 로컬 웹 개발 서버를 켜고 출력된 폴더의 `UneekorLauncher.exe`를 인수 없이 연다. Windows 네트워크 권한은 등록 테스트에 필요하지 않다.
3. **로컬 서비스 등록 테스트**에서 **아니요**를 선택하면 해당 실행 중에는 다시 묻지 않는다. **예**를 선택하면 같은 빌드의 `RegistrationTestSetup.exe` 지문을 확인한 뒤 관리자 승인을 요청한다. 이 파일은 로컬 테스트용으로 제작한 미서명 설치기다. Windows 승인을 취소해도 자동으로 다시 실행하지 않는다.
4. 등록 후 같은 런처를 종료하고 다시 열었을 때 등록 안내가 없는지 확인한다. [테스트 서비스](../../scripts/wpf-pilot/registration/RegistrationTest.cs) `UneekorLauncherRegistrationTest`는 LocalService 계정, 수동 시작이고 중지 상태가 정상이다. 게임 설치, 외부 명령 실행, 자동 시작 기능이 없다. 게임 설치는 기존 Windows 승인 절차를 그대로 따른다.
5. Windows 설정 → 앱 → 설치된 앱에서 **Uneekor Launcher Registration Test**를 제거한다. 동명 서비스의 경로가 다르면 제거를 중단한다. 이후 테스트 런처를 다시 열면 등록을 제안해야 한다.

**검증** · `target/pilot-563ed27e/Build/Debug`의 런처 DLL은 SHA-256 `018BFDE6…90280`, 등록 설치기는 `5DDCA3E7…B3027`이다. [모의 등록 검사](../../scripts/wpf-pilot/registration/Verify.cs) 34건, 실제 미등록 조회, Release·Frontend·GameUpdateTrial과의 혼합 빌드 차단, 설치기와 서비스 파일 지문 포함을 확인했다. 실서비스나 게임 설치를 검증하는 빌드에는 사용하지 않는다.

**로컬 확인** · 2026-12-21 13:06:40 KST에 런처가 `Installed`를 기록했다. Windows에서 서비스 경로, LocalService 계정, 수동 시작과 설치 파일 SHA-256 `D8FCECD4…84A14`를 대조했다. 같은 Debug를 메뉴로 종료하고 13:08:52에 다시 열어 `AlreadyRegistered`를 확인했다. 다시 등록하지 않았으며 중지 상태를 유지했다. 서비스 제거와 게임 설치는 수행하지 않았다.

## GameDay 설치 마법사 생략

**2026-12-21 · 로컬 개발용** · `target/pilot-cbece4c4/Build/Debug/UneekorLauncher.exe`와 같은 폴더의 DLL(SHA-256 `E54780F94320D84390F877DE5F3244C729A55829F617C499915548419C66F41A`)을 함께 쓴다. [일반 Debug와 실제 앱](../../README.md#일반-debug와-실제-앱)의 웹 개발 서버가 필요하다. 기존 설치본과 서버, Windows 서비스는 변경하지 않았다.

- **적용 범위** · PC 홈과 설정에서 시작한 GameDay 정식판 EXE와 같은 이름의 `.nsisbin`에만 [NSIS 무인 옵션](https://nsis.sourceforge.io/Docs/Chapter4.html#silent) `/S`를 전달한다. [WPF 실행부](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)는 Windows 승인 절차를 유지한다. 설치기가 종료할 수 있는 프로세스가 실행 중이거나 필수 파일이 없으면 시작하지 않는다. 실제 패키지의 사용자 정의 창과 부가 설치기 동작은 별도 검수가 필요하다.
- **표시와 결과** · [기존 다운로드 게이지](#pc-런처-다운로드-진행률)의 100%는 다운로드 완료다. 설치 중에는 별도 퍼센트를 만들지 않는다. [브리지](../../../uneekor-launcher-web/src/bridge/messages/software.ts)의 선택 필드 `installPhase`로 승인 대기, 설치 중, 결과 확인 중을 구분한다. 승인 취소와 실패는 대기열에서 제거한다. 종료 코드 0, 두 게임 실행 파일의 제품과 목표 버전, 런처의 설치 정보 재조회까지 일치해야 성공으로 표시한다.
- **검증** · Windows 298건, 웹 492건, 린트·타입 검사, 브라우저 5개 상황을 통과했다. 모의 신규 설치와 업데이트는 각각 요청 1회, 0·1·48·99·100%, 세 단계 문구와 회전 표시를 확인했다. 로컬 파일로 누적 용량과 취소, 누락 파일의 재시도 방지를 확인했다. 일반 권한 테스트용 NSIS가 `IfSilent` 분기로 창 없이 종료됐다. 이 PC의 기존 게임 실행 파일 두 개는 모두 `2026.11.9`로, 목표 버전 일치와 불일치 판정을 확인했다. 실제 게임 설치기 실행과 UAC 조작은 하지 않았다.
- **실행** · 이전 Debug를 메뉴에서 종료하고 새 빌드를 열었다. 새 WebView2에서 개발 서버 3004번 포트 연결과 페이지 로드, 소프트웨어 설정 조회를 확인했다. GameDay 정식 업데이트 배포 버전은 기존 두 파일과 같은 `2026.11.9`였다.

**후속 수동 설치 기록** · 2026-12-21 13:27:01 KST에 `pilot-563ed27e`의 GameDay 정식판 신규 설치가 다운로드 100%에서 관리자 승인 대기로 바뀌었다. 13:27:06에 설치가 시작됐고 13:27:46에 결과 확인과 완료를 기록했다. WPF가 직접 설치기를 실행했고 두 게임 실행 파일의 버전은 `2026.11.9`였다. Link를 통한 무인 업데이트는 미검증이다.

## PC 런처 다운로드 진행률

**2026-12-21 · 설치 마법사 변경 전 기록** · 런처 3.0 `f5c35d2` 및 런처 웹 `jm/link-test` `0cdab8cd5` 기반 수정본이다. 이때의 실행 파일은 `target/pilot-ddd6306a/Build/Debug/UneekorLauncher.exe`이며 같은 폴더의 DLL은 SHA-256 `AE5318DD…EF9AF`다. 런처 설치본과 서울 서버는 변경하지 않았다.

- **홈 → 코스 플레이** 또는 **설정 → 소프트웨어**에서 **지금 설치** 또는 **지금 업데이트**를 누른다. [공통 표시](../../../uneekor-launcher-web/src/features/software/components/software-task-control.tsx)는 수신량과 전체 크기, 정수 퍼센트와 진행 막대를 표시한다. [WPF 다운로드](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs)는 NSIS 데이터 파일을 받기 전 EXE의 크기를 HEAD로 조회한다. 두 파일은 누적 바이트로 계산하며 전체 크기를 모르는 동안에는 수신량과 대시를 표시한다.
- **100%는 다운로드 완료**다. 기존 PC 설치기 실행과 Windows 승인 절차를 유지한다. 웹 검수본 `d792ce23a`의 `src/features/software/actions/check-installation.ts`는 요청한 목표 버전과 런처가 인식한 버전을 비교한다. 조회 실패 시 **결과 다시 조회**로 확인하고 재설치하지 않는다. 설치기 종료 코드와 파일별 무결성은 별도 검수 대상이다.
- **검증** · 웹 30개 파일 487건, 변경 파일 린트와 타입 검사 통과. 로컬 모의 브리지에서 신규 설치·업데이트 각각 클릭 1회와 요청 1회, 0·1·48·99·100% 및 설치와 버전 확인을 검증했다. 일반 Debug가 `localhost:3004`를 선택했고 홈과 설정이 HTTP 200이었다. 실제 다운로드 모듈에 로컬 비실행 파일 두 개(96 KiB와 32 KiB)를 전달해 75% 이후 78·99·100%와 최종 131,072 B를 확인했다. 단일 파일·HEAD 거부·전체 크기 미상·취소도 확인했다.
- **격리 시험** · 브라우저 5개 상황(`scripts/game-install/verify-launcher.mjs`)과 WPF 검증(`scripts/game-install/link-trial.mjs`) 통과. `target/pilot-fd4d431d/Build/Debug/UneekorLauncher.dll`은 `DEC64BAD…4158`, 기존 로컬 시험용 서버·Agent·VerifyWpf는 각각 `D0EAF80A…5293`, `2273F26F…54E9`, `EFCB3485…66D9`다. `target/game-trial/screens/7d3f8f6a-dde9-4074-b320-887be33f8e01/`에 장면 11개와 요청 기록을 남겼다. 정지·이어받기는 시험 전용이며 실제 게임을 설치하지 않았다.

## Link와 WPF 연동 검증

**Windows · 2026-12-20 · Link `8ccb14a` 기반 수정본 · 런처 `f5c35d2` 기반 3.0 수정본 · 런처 웹 `0cdab8cd5` · 로컬 한정**. 자동 시연(`scripts/game-install/run-link-trial.ps1`)의 Owner 도구(`scripts/game-install/link-trial.mjs`)가 HTTPS로 [Rust 서버](../../crates/server/src/shared_pc/game_trial.rs)에 요청하고 조회한다. Agent는 기존 WSS와 사용자별 `.window`를 사용한다. [WPF 호스트](../../windows/VerifyWpf/GameTrial.cs)가 기존 [GameUpdateTrial](../../windows/GameUpdateTrial/Trial.cs)을 실행하고 [WebView2](../../windows/VerifyWpf/GamePage.cs)로 알린다. 응답은 같은 경로를 거꾸로 돌아온다. 화면 확인용 파이프는 홈 열기·새로고침·DOM 검사·캡처에만 사용하며 작업을 제어하지 않는다.

- **실제 화면** · 격리 복사본의 `MainWindow`에 [런처 홈 페이지](<../../../uneekor-launcher-web/src/app/(signed-in)/home/page.tsx>)와 `HomeTileList`, `HomeTile`, `DownloadEvents`를 불러왔다. [개발용 연결부](../../scripts/game-install/launcher/wpf.jsx)는 계정·장비 준비·설치 목록을 시험값으로 채우고 [카드 상태](../../scripts/game-install/launcher/wpf-action.jsx)를 추가한다. 기존 진행 알림과 진행 저장소를 거쳐 표시한다. 일반 런처 기동·로그인·실제 장비·실제 배포 조회는 제외했다.
- **검수본** · `target/pilot-887d2654/Build/Debug/UneekorLauncher.dll` SHA-256 `0BF07756…DA15`, `target/game-trial/publish/UneekorLinkAgent.dll` `2273F26F…54E9`, `target/game-trial/bin/VerifyWpf/debug/VerifyWpf.dll` `EFCB3485…66D9`, 당시 `target/debug/link-server.exe` `12A92570…913E`. 로컬 증거는 `target/game-trial/screens/fc11c9ce-9fd7-4641-95a0-9ec20e263ab3/`의 `index.html`, PNG 11장과 `http.json`이다. 새 빌드와 시험은 경로·지문이 달라진다.
- **격리** · Rust Debug, 루프백 계정 서버·임시 CA, `LINK_TEST_GAME_UPDATE=1`, 별도 Debug Agent와 VerifyWpf 빌드에서만 연결한다. 사용자가 선택한 실제 계정·설치 설정은 읽지 않는다. 테스트 창은 수동 업데이트·게임 시작 메시지를 실행하지 않는다. 일반 Agent·런처 배포와 서울 설정 변경은 없다.

| 확인한 상황 | 결과 |
| --- | --- |
| 권한과 입력 | 단말 자격 누락·승인 Member 403, WPF 계정 불일치 409, 임의 URL 추가 422, 시험 경로를 끄고 서버 재기동 후 404였다. |
| 전송과 복구 | 20 / 76 B에서 정지 후 WebView2 새로고침과 서버 재시작을 거쳐 동일 ID와 순번 7을 유지했다. 순번 8에서 같은 위치로 재개하고 순번 9에서 24 B를 확인했다. 재개 전의 늦은 정지 요청을 거절했다. |
| 취소·실패 | 검증 중 취소는 `stopped/canceled`와 모의 시작 0회였다. 새 ID의 설치 실패는 `failed/installer_failed`, 시작 1회와 기존 버전 유지였다. 이전 ID 취소와 잘못된 키 재사용은 409였다. |
| 완료·결과 복구 | `unknown`에서 재시도 차단 후 `lookup` 한 번으로 같은 ID의 `completed`, 버전 `1.1.0`, 시작 1회를 확인했다. 카드의 **지금 시작** 표시를 확인했고 홈의 외부 요청과 수동 작업 호출은 0건이었다. 직접 조작 모드도 64 B 정지·재개 후 정상 완료했다. |
| 회귀 | Rust 85건과 Release 구성 검사, 기본 통신·공유 PC v7 모의 검사, C# 30건, 기존 미리보기 1,605개 시점 대조, 다운로드 80건, Node 109건, 런처 브라우저 5개 상황, 공개 문서 23건과 정적 파일 18개 검사가 통과했다. |
| 기존 Agent·WPF | `target/game-trial-regression`에 025 기능을 뺀 Agent와 VerifyWpf를 별도 빌드했다. `--shared-agent --game-start`와 `--shared-wpf --auto-setup --game-start`가 통과했다. 기존 QR·제품 조회·실행 모의·업데이트 중 종료 차단·트레이 복원·재시작을 확인했다. |

**검증 도구 변경** · WPF 창을 만들기 전에 시험 창의 테두리 설정을 적용하고 홈으로 로그인 전환 후 `normal` 표본을 받은 뒤 요청한다. 파이프 대조에서 023 Agent에만 있는 `SettingsReady` 준비 확인 함수와 전용 선언의 차이를 확인했다. [비교 검사](../../scripts/wpf-pilot/check_shared.py)는 이 코드가 정확히 일치할 때만 비교에서 제외하며 메시지·동작 번호·상대 프로세스 확인은 계속 대조한다.

WPF와 시험용 Agent는 실제 프로세스다. 모의 설치 허가, 두 파일을 대신한 76 B와 결과 저널은 WPF 메모리에만 남는다. WPF 재시작 복구·운영 허가·무인 설치·단말 푸시를 검증하지 않았다. [제품 설계](025-wpf-game-update.md#호출-경로)의 파일 적용과 서비스 이관은 계속 보류한다.

## 보류한 실기

- **GameDay 1B** · [이 PC의 서비스 재시작·제거·원복](025-game-install-service.md#이-pc의-서비스-검증)은 통과해 반복하지 않는다. 최초 설정 취소·다른 계정 차단 실기는 별도 승인이 필요하다. [게스트 검수표](025-game-install-service.md#1b-게스트-검수표)와 [ISO](025-game-install-service.md#1b-시험-iso)는 12월 22일 14:01 기준이며 이후 추가된 실행 직전 검사가 빠져 있다. [일반 권한 직접 실행](#windows-권한-검사)은 R2 미통과다.
- **1C** · [보관본](#다운로드와-해시-대조)의 두 지문, 무인 방식·강제 종료·방화벽·종료 코드·복구 절차를 배포 담당과 대조한다. 패키지 변경 시 [배포 응답](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs#L3125)부터 재검사한다. 복구 계획 승인과 실제 R1~R3 통과 전에는 적용하지 않는다. [019 현장 PC](019-qa-prep.md)는 별도 승인 대상이다.

## 기존 브라우저 검증

**2026-12-24 재검증** · [공용 진입점](../../scripts/smoke-account.mjs) 옵션 11조합, 다운로드 80건, Node 109건, [앱 모의 전송](../../scripts/game-install/check-install-client.mjs)의 VIEW 설치·Refine+ 업데이트 통과. 아래 브라우저와 인접 웹 결과는 12월 20일 기록이다.

**2026-12-20 · Windows · Node.js 24.22.1 · Link `8ccb14a` · 웹 `jm/link-test`의 `0cdab8cd5`** · [모의 PC](../../scripts/game-install/simulation.mjs)가 텍스트 두 개를 4 B씩 복사한다. [작업 기록](../../scripts/game-install/jobs.mjs)과 [모의 서비스](../../scripts/game-install/service.mjs)에서 허가·시작·결과를 비교한다. Chromium 외부 요청 0건. 실제 WPF·앱·서비스·설치기·게임을 실행하지 않았다.

### 로컬 런처 카드

`node scripts/game-install/launcher.mjs`로 `/launcher/`를 열어 **시험 상황 → 코스 플레이 → 지금 업데이트**를 누른다. **모바일 화면 열기**는 같은 작업을 공유한다. [실행기](../../scripts/game-install/launcher.mjs)는 인접 웹의 Vite·Tailwind로 [홈 카드](../../../uneekor-launcher-web/src/features/home/components/home-tile.tsx)를 메모리에서 빌드한다.

[모의 WebView](../../scripts/game-install/launcher/pc.js)는 GameDay 정식판의 [updateSoftware](../../../uneekor-launcher-web/src/features/software/hooks/use-start-download.ts)와 `cancelDownload`만 받는다. [알림](../../../uneekor-launcher-web/src/features/software/components/download-events.tsx)과 [진행 상태](../../../uneekor-launcher-web/src/features/software/store/download-progress-store.ts)를 표시한다. [정지·확인·복구](../../scripts/game-install/launcher/action.jsx)는 시험용이다. 완료 버전 `1.1.0`에서 **지금 시작**은 안내만 표시한다.

### 로컬 모바일 미리보기

`node scripts/game-install/preview.mjs`로 루프백 주소에서 **시험 상황 → 업데이트**를 누른다. **앱 연결 끊기**는 조회만 멈춘다. `Ctrl+C`로 메모리 DB를 지운다. 모바일 단독 실행은 카드를 불러오지 않는다. 화면은 모바일 작업본의 `src/assets/images/dashboard/gameday.webp`와 `src/assets/svg/uneekor-logo-white.svg`를 사용한다.

| 런처·모바일 320·375·430px | 확인 결과 |
| --- | --- |
| 정지·취소 | 카드 12 / 76 B, 15%. 모바일 연결 복구 시 60 B. 정지·새로고침 시 ID와 수신량 유지. 파일 확인 중까지 취소 가능, 시작 0회. |
| 중단·재개 | 40 B부터 재개해 다음 44 B. 준비 단계부터 취소 불가. 설치 중 새로고침·탭 재진입 후에도 같은 ID, 시작 1회. |
| 손상·실패 | 보조 파일 1 B 변조 시 시작 0회. 실패 시 기존 버전 유지, 재시도는 새 ID. |
| 결과 지연·응답 유실 | 초기화·재시도 차단, 같은 ID 조회로 1회 완료. 시작 응답 유실 시 조회만 수행. 잘못된 상태나 실제 WebView에서 카드 차단. |
| 동시 요청 | 두 화면 동시 시작, 모바일 정지와 런처 재개 시 ID 1개, 시작 1회. |

런처(`scripts/game-install/verify-launcher.mjs`)와 [모바일](../../scripts/game-install/verify-preview.mjs)의 모의 시계 시험 후 만료 시각의 소수 밀리초를 정수로 바꿔 첫 요청 실패를 수정했다. 기본 시계에서도 두 화면의 완료와 모바일 60 / 76 B, 동일 ID·시작 1회를 확인했다. 다운로드 80건, [1A](025-game-install-service.md#1a-검증-결과) 92건, [모의 PC](../../scripts/game-install/simulation.test.mjs) 12건, 카드(`scripts/game-install/launcher.test.mjs`) 5건 등 총 189건과 인접 웹 6개 파일 90건 통과.

```powershell
.\scripts\verify-game-download.ps1
node --test scripts/game-install/verify.test.mjs scripts/game-install/simulation.test.mjs scripts/game-install/launcher.test.mjs
# 로컬 Chromium과 호환되는 playwright-core 폴더의 절대 경로를 LINK_ADMIN_BROWSER에 지정한 경우
node scripts/game-install/verify-launcher.mjs
node scripts/game-install/verify-preview.mjs
```

런처 웹 테스트는 `uneekor-launcher-web` 저장소 루트에서 실행한다.

```powershell
node node_modules/vitest/vitest.mjs run --no-cache --configLoader runner --reporter=default home-tiles.test.ts use-software-task.test.ts use-software-state.test.ts use-software-intent.test.ts use-download-notification.test.ts download-progress-store.test.ts
```

### 모의 화면의 상태 API

[미리보기 서버](../../scripts/game-install/preview.mjs)는 `127.0.0.1`의 임의 포트에만 열린다. 같은 프로세스의 `/`와 `/launcher/`가 [상태](../../scripts/game-install/simulation.mjs)를 공유한다. [런처 카드](../../scripts/game-install/launcher/state.mjs)는 상태와 버전을 검사하고 실제 WebView나 잘못된 응답에서는 제어를 막는다. 아래 경로는 서울 `/shared`와 공개 OpenAPI에 없다.

- `GET /state`는 `{token,stage,scenario,job,starts}`를 반환한다. `job`은 작업 전에는 `null`이다. 시작 후 `job_id`와 `seq`로 같은 작업의 변경을 추적한다. `starts`는 모의 호출 횟수다.
- `POST /state`는 같은 출처의 `application/json`만 받는다. 예를 들어 `{"action":"start","token":"<현재 token>","scenario":"normal"}`을 보낸다. 시험 상황은 `normal`, `interrupted`, `corrupt`, `failed`, `delayed`다. 단계가 바뀌면 토큰도 바뀐다. 늦은 입력은 현재 상태를 반환한다. 같은 `job_id`의 `cancel`은 파일 확인 중까지 허용한다.
- `pause`와 `resume`은 수신 진행을 제어한다. `retry`는 중단·실패 후 새 작업을 만들고 `lookup`은 미확인 결과만 조회한다. `reset`은 완료·중단·실패 후에만 가능하다. 응답을 잃으면 먼저 상태를 읽는다.
- 잘못된 JSON·동작 필드 누락은 400, Host·출처·요청 형식 거절은 403, 512바이트 초과는 413이다. 프로세스 종료 시 기록이 사라진다.

## 확인한 동작과 설계 결정

| 현재 런처 3.0과 Link v7 | 025에서 적용할 기준 |
| --- | --- |
| [런처 웹](../../../uneekor-launcher-web/src/features/software/hooks/use-start-download.ts#L38)이 제품명과 채널을 보내면 [WPF](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L4861)가 [배포 API](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs#L3125)에서 버전과 주소를 조회한다. | 배포 조회와 다운로드는 WPF가 맡는다. 휴대폰은 지원 제품만 선택한다. 임의 URL·경로·실행 인자는 받지 않는다. |
| VIEW는 EXE, GameDay·Refine·Refine+·AIMY는 EXE와 같은 이름의 `.nsisbin`을 요청한다. [PC 다운로드](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs)는 GameDay 정식판에서 보조 파일 수신 실패 시 중단한다. | 제품·배포 버전별 필수 파일과 무인 설치 지원을 확인한다. 필요한 파일이 없거나 배포 출처·무결성을 확인하지 못하면 실행하지 않는다. Refine에서 Refine+로 바뀌는 설치는 제외한다. |
| [GameDay 정식판](#gameday-설치-마법사-생략)은 PC에서 직접 실행하면 설치 마법사를 생략하고 관리자 권한을 요청한다. [완료 처리](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L3133)에서 두 EXE의 버전을 확인한다. | 새 PC·원격 업데이트는 WPF 엔진을 공유한다. 필수 파일·목표 버전, 로그인 사용자 등록과 런처 인식을 대조한 뒤 확정한다. |
| [설치 요청 응답](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L296)은 다운로드 시작을 알린다. [현재 명령](../../crates/protocol/src/lib.rs#L32)에는 게임 업데이트가 없고 [서버 결과 대기](../api/websocket.md)는 90초다. | 시작 접수와 설치 결과를 분리한다. 재접속하면 같은 작업을 조회하고, 긴 다운로드 때문에 설치를 다시 실행하지 않는다. |

## 단계와 변경 범위

GameDay 모의 연동은 [로컬 서버와 WPF](#link와-wpf-연동-검증)에서 시작했다. [3.0.4 사내 검수](#런처-304-첫-실행과-서비스-등록)의 VIEW·Refine+는 별도 Windows 서비스를 쓴다.

- [1B·1C](#보류한-실기)는 서비스 등록과 제품 변경 승인을 구분한다. [WPF 엔진](025-wpf-game-update.md#서명-시험과-최종-허가)은 R4·R6과 수동 `DownloadModel.Start` 경로·진행 알림을 유지한다.
- [파일 수신](../api/game-download.md#요청)과 [모바일 설치 시험](../api/game-download.md#격리-설치-시험)은 실물 단말·승인 제품에서 R4~R6을 확인한다. 신규 설치(`windows/LauncherUpdate/SetupTransaction.cs`)는 별도 목록과 빈 경로에서 R1~R6을 다시 확인한다.

### 휴대폰에 표시할 결과

[모바일 설치 계약](../api/game-download.md#격리-설치-시험)을 따른다. 최초 PC 준비 조건이 부족한 경우와 무인 적용을 지원하지 않는 패키지를 구분한다. 응답을 읽지 못하면 상태를 다시 조회하고 자동으로 재설치하지 않는다.

## 요구사항과 검증

[12월 23일 WPF 격리 시험](025-wpf-game-update.md#서명-시험과-최종-허가)은 서비스 등록 없이 두 유형의 Owner 허가·설치·강제 종료 복구를 검증했다. 아래는 GameDay 기준으로, 실제 정식판 설치와 물리 단말 검수는 남았다.

| ID | 통과 기준 | 검증 근거 |
| --- | --- | --- |
| R1 | 누락·손상·출처 미확인·제품/버전 불일치·이미 최신이면 실행 0회 | 모의 39건(차단 22, 다운로드 12, 해시 5). [보조 파일](#다운로드-중단과-휴대폰-교체)과 [HTTP 인계](025-wpf-game-update.md#로컬-http-이어받기) 변조 차단. 실물은 배포처 기준값이 없어 `hash_unverified`. |
| R2 | 최초 설정 후 승인·창 조작 0회 | 모의 16건. [직접 실행](#windows-권한-검사)은 `pc_approval_required`. [시험 서비스](025-game-install-service.md#이-pc의-서비스-검증) 두 버전, [임시 작업](#기존-설치기-관리자-승인-검증) 승격 1회·설치 2/2, [Owner 요청](#owner-업데이트와-기존-런처-화면) 2회와 원복 통과. |
| R3 | 정상 종료와 두 실행 파일의 목표 버전 일치 | 모의 25건. [부분 갱신](#설치-절차와-실행-파일-대조) 구분. 실제 종료 코드 미확인. |
| R4 | 허가·실행 직전 게임·Live Range·점유 미확인·잠금·중복 차단 | 1A, [예약 경합 3종](025-wpf-game-update.md#수동-작업과-원격-설치-예약), [추가 4종](025-wpf-game-update.md#점유와-잠금-재검사) 중복·차단 대상 시작 0회. 물리 타석·실제 잠금 미검수. |
| R5 | 90초 초과·재접속·재전송에도 동일 ID에서 최대 한 번 실행 | 1A 120초·중단 3종, [WPF 재시작](025-wpf-game-update.md#wpf-프로세스-재시작), [Agent 91초](025-wpf-game-update.md#장시간-작업-중-agent-재연결), [단말 교체](#설치-허가-전후의-휴대폰-교체), [서명 파일 재개](#격리-wpf-서명-파일-다운로드), [실물 정지·서버 재시작](#실제-파일-수신과-화면), [Android 절전·재실행](#모바일-설치-검수) 통과. |
| R6 | 옵션 해제 시 수동 업데이트·조회·게임 실행 유지, 미확정 결과 자동 재실행 금지 | 1A 차단, 옵션 해제 404, [구버전 v7의 네 제품](#다운로드-중단과-휴대폰-교체), [WPF 수동 예약](025-wpf-game-update.md#수동-작업과-원격-설치-예약), [WebView2 재생 4종](#실제-파일-수신과-화면) 통과. 실제 수동 설치·실행 미검수. |

## 복구와 검증 기록

문제가 생기면 새 무인 요청을 중지한다. 실행 중인 설치기는 강제 종료하지 않고 종료 결과와 설치 버전부터 확인한다. 격리 시험은 사전 스냅샷으로 복원한다. 제품별 복구 절차가 확인되기 전에는 실제 PC에서 자동 복구를 시도하지 않는다.

### 1B 시험 패키지와 보관본 재검사

**2026-12-20** · [일반 권한 Windows 프로세스 시험](025-game-install-service.md#1b-일반-권한-검증)에서 두 시험 버전이 각각 1회 실행됐고 변조와 중단 후 중복은 0회였다. 실제 Windows 서비스와 UAC는 미검증이다. 기존 1A 92건과 다운로드 80건도 재통과했다.

[보관본 재검사](#다운로드와-해시-대조)에서 GameDay 정식판 두 파일의 전체 SHA-256은 기존 관측값과 일치했다. EXE는 서명 유효, `requireAdministrator`였다. 두 파일 모두 배포처 기준값이 없어 `hash_unverified`이고 설치된 두 실행 파일은 여전히 `2026.7.21`이다. 무인 적용은 `pc_approval_required`로 유지한다. 실제 게임 설치·실행, 런처·휴대폰 연동과 배포는 진행하지 않았다.

### 1A 설치 전용 서비스 모의 검증

**2026-12-20** · [1A 실행 방법과 결과](025-game-install-service.md#1a-검증-결과) 92건과 [기존 다운로드 검사](../../scripts/verify-game-download.ps1) 80건을 각각 통과했다. 정상 시작 1회, 최종 허가 전 취소·권한 회수·다른 사용자·변조·만료 시 시작 0회, 중단과 재전송 후 중복 0회였다. Windows 서비스 등록과 게임 설치는 하지 않았다. [R1~R3](#요구사항과-검증)의 기존 모의 건수와 1A는 별도 집계다.

### 2026-12-20 모의 검증

런처 `3.0` 작업본(`f5c35d2` 기반)의 [제품별 설정](../../../uneekor-launcher/UneekorLauncher/Software/Define.cs#L561)과 [다운로드 목록 생성](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs#L313)을 대조했다. GameDay는 같은 이름의 `.nsisbin`과 `.exe` 순서로, VIEW는 `.exe`만 검사했다.

저장소 루트에서 Windows PowerShell 5.1로 [검증 도구](../../scripts/verify-game-download.ps1)를 실행했다.

```powershell
.\scripts\verify-game-download.ps1
```

**40건 통과** · 임시 폴더에 쓴 텍스트 파일을 고정 SHA-256과 비교했다. 모의 설치 시도와 시작 횟수를 따로 검사했다. `1.0.0 → 1.1.0`, 정상 종료 `0`, 재부팅 필요 `3010`은 시험값이다. 메모리에서만 검사 조건과 시작 횟수를 바꿔 오류 6건을 모두 검출했다. 보조 파일 누락을 허용하거나, 파일 손상·사용자 조작·실패 종료·이전 버전 유지를 완료로 처리하거나, 두 번 시작한 경우였다. 성공·실패 후 임시 폴더가 남지 않았다. 네트워크 요청, 실제 설치기 실행, 런처 수정과 배포는 없었다.

**실기 준비** · 로컬 `C:\Uneekor\Download`에는 런처 업데이트만 있었고 `Installer`와 사용자 다운로드 폴더에서도 두 게임의 업데이트 패키지를 확인하지 못했다. 복원 가능한 격리 Windows와 사전 스냅샷도 미확인이다. 현재 [배포 조회](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs#L3125)가 반환하는 값에는 파일별 해시가 없다.

**버전 확인** · 설치된 게임 실행 파일에서 제품명과 버전을 읽었다. `G3_Main.exe`는 Uneekor GameDay `2026.7.21`, `VIEW.exe`는 Uneekor VIEW `2026.6.12`였다. [CurrentVersion](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs#L669)은 파일 버전을 읽지 못하면 레지스트리에 저장한 값도 사용한다. 실기에서는 [실행 파일 직접 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs#L15)와 대조하고, 이전에 저장한 값만으로 완료를 판정하지 않는다.

### GameDay 정식판 검사

**2026-12-20 · 실행 전 확인** · 12월 18일 WPF 로그에서 GameDay `update`의 정식판은 `2026.11.9`, 알파판은 `2026.12.2`였다. 정식판 주소만 확인했다. 검수 PC의 알파판 요청에 이 정식판을 적용하지 않는다.

| 정식판 파일 | 공식 배포 서버 응답 | 확인 범위 |
| --- | --- | --- |
| `GameDay_Update_2026.11.9.0.exe` | 200 · 69,864바이트 | Authenticode 유효, 서명자 `Uneekor, Inc`, 설명 `Uneekor GameDay Update`, 제품 버전 `2026.11.9.0`, 파일 버전 `2026.11.9` |
| `GameDay_Update_2026.11.9.0.nsisbin` | 200 · 7,681,818,592바이트 | HTTP 206으로 첫 1MiB 이후 이어받기 완료. 배포처 SHA-256 미확인 |
| `VIEW_Update_2026.7.30.0.exe` | 200 · 1,380,712,472바이트 | 단일 파일 비교용으로 헤더만 조회 |

**권한** · NSIS 설치기 매니페스트의 `requestedExecutionLevel` 요소에서 `level="requireAdministrator"`를 확인했다. [런처 시작 경로](../../../uneekor-launcher/UneekorLauncher/App.xaml.cs#L732)는 관리자 재시작을 꺼 두었고 [설치 호출](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)은 `runas`를 지정한다. 일반 사용자 세션에서는 **PC에서 확인 필요**로 분류한다. `/S`와 실제 권한 승인·종료 결과는 별도로 확인한다.

**배포 정보** · 로컬 API 소스 `535b31d`의 [배포 조회](../../../uneekor-api/src/dist/dist-software/dist-software.service.ts#L82)는 제품·채널·설치 유형과 공개 상태로 최신 버전을 선택한다. `current_version`과의 비교는 [WPF](../../../uneekor-launcher/UneekorLauncher/Models/SoftwareAppModel.cs#L203)가 수행한다. [응답](../../../uneekor-api/src/dist/dist-software/dist-software.controller.ts#L86)에 `file_size` 한 개만 있어 파일별 무결성을 확인할 수 없다. EXE의 서명과 HTTP ETag로 보조 파일의 SHA-256을 대신하지 않는다.

**초기 검증** · Windows PowerShell 5.1에서 파일 잘림과 기준 해시 누락 6건을 추가해 모의 46건을 통과했다. 실제 EXE 복사본과 설치된 `G3_Main.exe`로 보조 파일 누락과 짧은 파일, EXE 1바이트 변경을 구분했다. 메모리에서만 보조 파일 크기 조건을 9바이트로 바꾼 시험에서는 기준 해시 누락·불일치·일치 순으로 `hash_unverified`, `file_corrupt`, `pc_approval_required`를 확인했다.

### 다운로드와 해시 대조

**2026-12-22 13:39 KST 재확인** · 보관 파일 두 개가 아래 관측값과 각각 일치했다. 서명 유효, 관리자 권한 필요, 방화벽 요청 4건과 강제 종료 대상이 유지된다. 배포처의 독립된 해시가 없어 `hash_unverified`, 설치 상태는 `installation_unknown`이다. 실제 설치기는 실행하지 않았다.

**2026-12-22 · 읽기 전용 재검사** · `-CheckGameDayCache`에서 정식판 `2026.11.9` EXE 69,864 B와 보조 파일 7,681,818,592 B의 SHA-256이 아래 12월 20일 관측값과 각각 일치했다. EXE 서명은 유효하고 `requireAdministrator`였다. 두 파일 모두 독립적인 배포처 기준값이 없어 `hash_unverified`다. 로컬 배포 API `535b31d`의 응답에도 파일별 SHA-256이 없다. 이번 PC 확인에서는 기본 폴더와 로그인 사용자의 `HKCU\Software\Uneekor\Software\GameDay` 등록을 찾지 못해 `installation_unknown`으로 남겼다. 이전 검수 당시 버전으로 설치 상태를 추정하거나 신규 설치로 전환하지 않았다. 패키지를 내려받거나 실행하지 않았다.

저장소 루트에서 Windows PowerShell 5.1로 실행한다. [검증 도구](../../scripts/verify-game-download.ps1)는 인자가 없으면 모의 검사를 한다. 어떤 모드에서도 설치기를 실행하지 않는다.

**보관본 재검사** · Git에서 제외된 `target/qa-025/`의 두 파일은 [12월 25일 정리](#테스트-다운로드-정리)했다. 아래 명령은 파일이 없어도 배포 서버에 요청하거나 새로 받지 않는다. 설치 위치가 기본값과 다르면 `-InstalledDirectory`로 GameDay 폴더를 지정한다.

```powershell
.\scripts\verify-game-download.ps1 -CheckGameDayCache
```

**중단과 이어받기 검증** · [모의 응답](../../scripts/verify-game-download.ps1#L372)으로 HTTP 206, ETag, 시작·끝 위치, 전체 크기와 응답 길이를 검사한다. 실제 서버를 사용하는 다운로드 모드는 실행하지 않는다.

**배포처 기준값 대조** · 첫 번째는 보관본, 두 번째는 원래 파일명으로 보관한 폴더를 읽는다. `$publisherExeHash`와 `$publisherNsisbinHash`에는 배포처가 별도로 제공한 SHA-256을 사용한다.

```powershell
.\scripts\verify-game-download.ps1 -CheckGameDayCache -InstallerSha256 $publisherExeHash -NsisbinSha256 $publisherNsisbinHash
.\scripts\verify-game-download.ps1 -GameDayReleaseDirectory $packageDir -InstalledDirectory $installedDir -InstallerSha256 $publisherExeHash -NsisbinSha256 $publisherNsisbinHash
```

**판정** · `ObservedInstallerSha256`과 `ObservedNsisbinSha256`은 로컬에서 계산한 값이다. 두 파일 모두 기존 검사본과 대조하고 EXE는 서명과 제품 정보도 확인한다. 관측값이 기존 검사본이나 배포처 기준값과 다르면 `file_corrupt`다. 기존 검사본과 일치해도 배포처 기준값이 없으면 `hash_unverified`다. 이 정식판은 해시 확인과 별개로 `Unattended`에 `pc_approval_required`가 표시된다.

| 2026-12-20 검사본 | 로컬에서 계산한 SHA-256 · 배포처 확인 대기 |
| --- | --- |
| `GameDay_Update_2026.11.9.0.exe.bin` | `9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39` |
| `GameDay_Update_2026.11.9.0.nsisbin.bin` | `04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7` |

**실제 수신 확인** · EXE를 새로 받아 기존 검사본과 대조했다. 보조 파일은 첫 1MiB를 저장한 뒤 `1048576–7681818591` 구간을 이어받았다. 별도로 받은 마지막 64KiB가 일치했다. 전체 파일을 50MiB씩 나눈 147개 구간의 MD5를 이어 붙여 다시 MD5를 계산한 값에 `-147`을 붙이면 응답 ETag와 일치했다. 이 비교는 전송 상태 확인에만 사용했다. 캐시 재검사에서 두 파일을 다시 받지 않고 같은 SHA-256을 얻었다.

**남은 조건** · 공식 배포 응답 헤더에서 파일별 SHA-256을 확인하지 못했고 두 파일의 `.sha256` 주소는 HTTP 403을 반환했다. 일반 사용자용 설치 경로, 종료 코드표와 복원 가능한 격리 Windows도 미확인이다. 설치된 GameDay는 `2026.7.21`이다. 설치기 실행, 알파판 업데이트, 런처 수정과 배포는 없었다.

**2026-12-20 검증** · 기존 46건에 신규 수신, 중단·이어받기, 완전한 임시 파일 복구, 잘못된 응답·크기·구간·배포 변경과 4GiB 초과 위치 등 12건을 추가해 모의 58건이 통과했다. 실제 EXE 복사본과 9바이트 모의 보조 파일로 기준 해시 한쪽만 입력, 각 파일 불일치, 양쪽 일치, 설치 경로 오류 등 10건도 별도 확인했다.

### 설치 절차와 실행 파일 대조

**2026-12-20 · 정식판 무인 적용 보류** · 보관한 EXE의 압축된 NSIS 헤더를 메모리에서 읽었다. [명령 형식](https://github.com/kichik/nsis/blob/master/Source/exehead/fileform.h)과 [프로세스 실행 처리](https://github.com/kichik/nsis/blob/master/Source/exehead/exec.c)를 참고해 이 빌드의 `MainSection`에서 실행 명령과 문자열 참조를 대조했다. 아래 번호는 0부터 센 명령 위치다.

| 위치 | 설치기의 요청 | 검증에 미치는 영향 |
| --- | --- | --- |
| 49~54 | `GameDay.exe`, `GameDay_BG.exe`, `G3_Main.exe`, `G3_Main-Win64-Shipping.exe`, `G3_Main-Win64-DebugGame.exe`, `CrashReportClient.exe` 강제 종료 | 이름으로 대상을 고르므로 다른 프로그램의 충돌 보고 프로세스도 영향을 받을 수 있다. 사용 중이면 변경 없이 중단할 수 있는 경로를 확인한다. |
| 57, 125 | 시작 파일과 실제 게임 실행 파일을 서로 다른 시점에 기록 | 시작 파일만 갱신된 경우를 구분한다. |
| 144~147 | 위 두 실행 파일에 모든 프로필의 인바운드·아웃바운드 허용 규칙 추가 | 격리 시험에서 방화벽 변경 내역도 확인한다. |
| 151~152, 154~159 | 현재 사용자 레지스트리(HKCU)에 GameDay 경로·버전과 제거 정보를 기록 | 서비스와 로그인 사용자의 계정이 다를 수 있다. [사용자별 설치 확인](025-game-install-service.md#설치-전용-서비스가-필요한-이유)을 별도로 검증한다. |

[검증 도구](../../scripts/verify-game-download.ps1#L157)는 검토한 EXE의 SHA-256, 서명, 제품과 버전이 일치할 때만 위 기록을 `ForcedExitTargets`와 `FirewallRuleRequests`로 보여준다. 설치기를 실행하거나 프로세스·방화벽을 변경하지 않는다. 다른 빌드는 별도로 검토한다.

**실행 파일 확인** · 보조 파일에서 아래 두 압축 블록만 임시 `.bin`으로 풀었다. 두 파일 모두 `Uneekor, Inc`의 Authenticode 서명이 유효했고 제품명은 `Uneekor GameDay`, 제품·파일 버전은 `2026.11.9`였다. 12월 20일 조사 당시 기존 PC의 두 파일은 `2026.7.21`이었다.

| 파일 | 보조 파일 내 블록 시작 위치(바이트) | 압축 해제한 파일의 SHA-256 |
| --- | ---: | --- |
| `G3_Main.exe` | 7,018 | `C4875CB1084D6774084A17350E0CB4B5199D106FE9B0AB734B0578AFEFD9BB38` |
| `Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe` | 61,956,319 | `84287F8D47F8BD20BBA2B0BD16E7D87329A5239D8FD778E68F4C624333F28890` |

**설치 상태** · [두 파일 판정](../../scripts/verify-game-download.ps1#L145)은 `Installation`에 표시한다. 파일이 없거나 제품·버전을 확인하지 못하면 `installation_unknown`, 버전이 다르면 `installation_inconsistent`다. 두 파일 모두 목표 버전일 때 위 해시를 대조해 `installed_file_mismatch`와 `target_files_match`를 구분한다. 두 파일이 일치해도 전체 콘텐츠, 무인 실행과 정상 종료까지 확인한 것은 아니다.

**검증 결과** · Windows PowerShell 5.1에서 기존 58건에 해시 비교 5건, 권한·설치 절차 판정 8건, 실행 파일 조합 9건을 추가해 모의 80건을 통과했다. 별도로 실제 실행 파일 조합 8건과 빈 캐시·보조 파일 누락·손상·잘못된 입력 등 8건을 확인했다. 임시 파일은 모두 정리했다.

**배포처 확인 대기** · 공식 배포 서버에 체크섬을 요청한 두 HEAD 응답 모두 HTTP 200과 기존 크기·ETag를 반환했고 SHA-256은 없었다. 런처의 [JSON 방식](../../../uneekor-launcher/UneekorLauncher/Models/DownloadModel.cs#L336)은 파일별 해시를 다루지만 [GameDay 설정](../../../uneekor-launcher/UneekorLauncher/Software/Define.cs#L569)은 EXE와 보조 파일을 직접 받는다. 배포처 해시, 무인 옵션·종료 코드와 복원 가능한 격리 환경은 아직 확인하지 못했다.

### Windows 권한 검사

**2026-12-20 · 정식판 업데이트 `2026.11.9`** · 서명과 기존 SHA-256이 일치하는 EXE의 내장 매니페스트를 Windows [QueryActCtxW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-queryactctxw)로 조회했다. Windows가 해석한 [요청 권한](https://learn.microsoft.com/en-us/windows/win32/sbscs/application-manifests)은 `requireAdministrator`였다. [NSIS의 `/S`](https://nsis.sourceforge.io/Docs/Chapter3.html)로 설치 화면을 숨겨도 Windows의 시작 전 권한 검사는 그대로 적용된다.

**비교 시험** · Windows 빌드 26300, UAC 활성화, 관리자 권한이 없는 프로세스에서 시험했다. 인자 유무에 따라 즉시 종료하는 x86 테스트 프로그램 두 개를 만들었다. 하나에는 설치기의 매니페스트를 그대로 넣고 다른 하나는 요청 권한만 `asInvoker`로 바꿨다. 두 프로그램을 `UseShellExecute = false`로 직접 시작했다.

| 테스트 프로그램 | 인자 없음 | `/S` |
| --- | --- | --- |
| 일반 권한 비교용 | 시작 후 시험값 41 반환 | 시작 후 시험값 42 반환 |
| 설치기와 동일한 권한 | 시작 전 Windows 오류 740 | 시작 전 Windows 오류 740 |

[740](https://learn.microsoft.com/en-us/windows/win32/debug/system-error-codes--500-999-)은 Windows의 권한 상승 필요 오류다. 실제 GameDay 설치기의 종료 코드는 미확인이다. 시험 파일은 정리했고 실제 설치기 실행, 권한 승인, 게임·방화벽 변경은 없었다.

**검증 당시 실행 경로** · Agent `0.19.2`는 `asInvoker`이며 [런처를 직접 시작한다](../../windows/Agent/LauncherTarget.cs#L150). WPF `3.0.4.0`의 [시작 처리](../../../uneekor-launcher/UneekorLauncher/App.xaml.cs#L732)는 관리자 재시작이 꺼져 있고 [설치 호출](../../../uneekor-launcher/UneekorLauncher/Models/GameDayInstaller.cs)은 [`runas`](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shellexecutew)로 권한 승인을 요청한다. 이 PC에서 Uneekor 또는 GameDay 이름·실행 경로에 해당하는 서비스와 예약 작업은 각각 0건이었다. 이미 권한을 가진 별도 설치 경로나 최초 설치·알파판에는 이번 판정을 적용하지 않는다.
