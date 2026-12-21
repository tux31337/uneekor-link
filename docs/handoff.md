# Uneekor Link 인계 현황

**[Agent P0](work/023-agent-release.md)** · 2026-12-21 · 서명한 설치 패키지 등록, 고정 다운로드 링크, 개인 로그인 기반 DEV·QA 배포와 복귀를 로컬에서 검증했다. 서울은 08:37 등록 초기화 적용본을 유지한다. 다음 단계는 사내 키와 검수 PC 확정, 서울 격리 검수와 승인 후 적용이다.

**2026-12-21 08:37 KST · [P0 개발자 테스트 등록 관리](work/023-developer-reset.md) · 서울 직접 초기화 적용 완료** · 일반·최고 관리자는 UID 배정 없이 계정이나 등록 PC에서 **등록 관리**를 연다. 기존 등록 보존과 모의 재등록을 확인했다. 다음은 유휴 PC와 휴대폰에서 해제 후 새 QR 등록을 검수한다.

## 2026-12-18 우선 작업

**실행본 확인** · [Link 실행 후 런처 화면 전환](work/019-launcher-software.md#link-실행-후-런처-화면-전환) 검수 PC에서 16:41 KST에 시작한 일반 Debug DLL(`CDAB06A6…AEDE`)에는 선택 장비 재시도와 게임 시작 알림이 들어 있다. 16:42:21에 Agent가 AIMY 창을 확인했고 WPF가 런처 웹에 시작 알림을 보냈다. 실제 웹 화면 전환, 요청 단말의 결과 표시와 종료 후 자동 갱신은 실기에서 확인한다.

**첫 작업** · [기존 앱 호환과 게임 종료 후 갱신](work/019-launcher-software.md#기존-앱-호환과-게임-종료-후-갱신) 검증 결과를 확인한다. 모바일 `jongmin/new-app-test` 수정 전 `7d993b76`의 요청 코드로 네 제품 모두 모의 검증했다. v6 고정 앱은 조회까지 가능하다. 14:38 KST에 기존 WPF로 AIMY를 시작한 건은 PC와 서울 서버에서 성공을 확인했다. 14:44 KST에 확인한 Pixel QA 앱에는 QR 등록 안내가 표시됐다. 실제 요청 단말의 결과 표시와 새 WPF의 런처 화면 전환을 따로 검수한다.

**서울 등록** · [12:57 KST 서울 v7 재기동과 초기화](work/019-launcher-software.md#서울-v7-재기동과-등록-초기화) 직후 등록은 0건이었다. 이후 재등록된 PC 1대가 확인됐다. 13:18:19 KST AIMY 성공과 13:12:14 KST 장비 네트워크 응답 기록이 있다. 다음 검수는 현재 등록과 선택 PC를 먼저 대조한다.

**Windows와 모바일 수정본** · 오래된 연결 해제 표본과 동일 장비 복구를 확인하고 게임 창과 점유 해제 변화를 기존 `software_revision`으로 보낸다. 모바일 작업본은 열린 PC 탭에서 자동 재조회하며 기존 앱은 직접 갱신한다. WPF 검사 243건, 모바일 45건과 격리 WPF 구독 검증을 통과했다. 수정 앱은 기존 앱 검수와 별도로 게임을 30초 이상 실행한 뒤 정상 종료하고 과거 성공 이력과 현재 표시를 대조한다. 서울 서버와 설치본은 변경하지 않았다.

**첫 실기** · EYE MINI CORE와 AIMY를 기준으로 일시 무응답, 실제 분리, 동일 주소의 장비 교체를 구분한다. PC 장비 새로고침이 증상을 가릴 수 있으므로 휴대폰에서 제품별 사유를 먼저 기록한다. 진행 중인 게임을 건드리지 않는다.

**그다음** · 장비 판정 검수 후 019·020 게임 실행과 021 관찰을 재개한다. GameDay(Alpha)는 필수 업데이트가 필요해 보류했다. 업데이트는 별도 승인 후 진행한다. 타석이 비어 있을 때 [읽기 전용 관찰](work/021-game-switching.md#읽기-전용-실기-검수)을 시작하고 등록된 Pixel에서 GameDay를 한 번만 요청한다. [GSPro with VIEW](work/021-game-switching.md#gspro-with-view)는 별도 검수한다.

**원격 종료 보류** · [019 전달본과 일반 Debug 격리 시험](work/021-game-switching.md#종료-응답-대조)에서 같은 요청 ID면 WPF가 거부·메서드 불일치에도 참을 반환했다. 기존 종료 경로는 재시도와 강제 종료가 있어 사용하지 않는다. GameDay의 저장 보호·거부·완료 신호를 제품 담당과 확인한다. 게임 종료와 조합 실행 명령, 서울 v7 변경은 없다.

**020 실기** · [Pixel에서 앱을 완전히 종료하고 Wi-Fi를 재연결](work/020-pc-readiness.md#pixel-결과-복구)한 뒤 같은 명령 ID의 **Show** 성공 결과가 복원됐다. 자동 제품 조회만 추가됐고 런처는 한 번만 열렸다. 두 SIM 모두 서비스 불가로 모바일망 전환은 미검증이다. GameDay 실행 중 앱 복귀와 망 전환 후 동일한 ID·결과·실제 창을 대조한다.

**019 실기** · [Pixel과 PC의 제품 판정](work/019-launcher-software.md#pixel-제품-판정)을 대조했다. 장비 새로고침 후 63초 간격의 두 조회에서 네 제품 모두 사용권이 유효했다. GameDay·VIEW·Refine+는 업데이트가 필요했고 AIMY만 시작할 수 있었다. 게임은 실행하지 않았다. PC 장비 관리에는 EYE MINI CORE가 연결됨으로 표시됐고 휴대폰은 네트워크 응답만 표시했다. 보정·타석 점유는 미확인이다.

1. 위 증상 기록을 마친 뒤 PC 장비 새로고침 전후의 결과를 비교한다. GameDay 단품·Ultimate 각각에서 대기 직후와 60초 후의 판정을 런처 홈과 대조한다. 연결 해제 후 이전 결과로 실행할 수 없어야 한다.
2. GameDay, VIEW, Refine+, AIMY를 한 번에 하나씩 검수한다. PC와 제품 이름을 확인하고 실제 창 제목·클래스와 앱 결과를 대조한다. Refine 전용과 Refine+, 독립 VIEW와 동반 실행을 구분한다. 중복 시작·수동 실행과의 경합, 연결 단절 후 같은 명령 ID의 결과 복구도 확인한다.
3. **모바일 기준** · `uneekor-mobileapp`의 `jongmin/new-app-test`에서 [명령 이력](../../uneekor-mobileapp/src/data/link/link-command-history.ts)과 [복구 테스트](../../uneekor-mobileapp/tests/link-recovery.cjs)는 `e3b9c1c9`, 게임 상태 자동 갱신은 `7683483f`에 커밋했다. 019 배포 검증은 `hj/new-app-test`(`1a8dd335` 기반 작업본)였다. 앱은 자체 HTTP 클라이언트를 사용한다. 이전 `jongmin/fix` 작업 22개 파일은 스태시 `bb53ac66`에 유지했다.
4. **초기화 전 검수 환경** · 관리 PC의 기본 LinkAgent와 [LinkSharedTrial](work/015-real-launcher.md#1-일반-debug-연결-이력과-재시작-방법)은 별도 프로필이다. 기본 Agent 0.19.2와 일반 WPF Debug, Pixel 9 Pro의 Link QA 앱을 사용했다. 런처 웹은 기존 작업 브랜치를 유지하고 `target/check-021/launcher-web`에 분리한 019 소스를 사용했다.

## 현재 배포와 검수

[개발 문서](https://d22om9ns9k2910.cloudfront.net/) · [Swagger](https://d22om9ns9k2910.cloudfront.net/http.html?op=sendCommand) · [배포 근거와 복구](work/019-launcher-software.md#서울-v7-배포-결과) · [전달 파일과 SHA-256](work/019-launcher-software.md#v7-전달-파일)

- **서울** · 07:37:40 KST 기존 `link-shared`를 v7으로 전환했다. 12:57:28에 현재 소스의 재빌드 결과가 배포본과 일치함을 확인하고 등록을 초기화한 뒤 같은 버전으로 기동했다. 과거 명령·요청 키 각 113건은 중복 방지를 위해 보존했다. `https://54.180.163.150/shared`는 유동 IP다. HTTPS 상태 204, 최초 배포 시 확인한 인증서 만료는 2026-12-24 12:41:03 KST였다.
- **배포 당시 검증** · 공개 경로에서는 HTTPS·WSS와 인증 거부, 설치 상태 조회를 확인했다. 같은 Linux 바이너리의 서울 격리 서비스에서 모의 계정과 Agent, 실제 앱 요청 코드를 연결해 기존 제어와 게임 4종, 권한·재전송·이전 버전 호환을 확인했다. 배포 당시 공개 PC에는 제어·해제 명령을 전달하지 않았다. 이후 [Pixel 실기](work/019-launcher-software.md#pixel-제품-판정)에서 런처 열기와 제품 조회를 확인했다.
- **문서** · 기존 IP 제한을 유지하고 OpenAPI 1.9.0을 게시했다. 허용망 20개 URL은 200과 파일 일치, 외부 20개는 403이었다. 브라우저 연결 문제로 화면 배치는 미확인이다.
- **복구** · 신규 게임 실행을 중단할 때 최신 DB와 v7 호환 바이너리를 유지한다. [복구 절차](work/019-launcher-software.md#서울-v7-배포-결과)에 따라 `019-games.conf`만 분리하고 v4~v6을 확인한다. 전환 스크립트를 다시 실행하거나 과거 DB로 덮어쓰지 않는다.
- **배포 당시 소스** · Link `c0660fc`, WPF `f5c35d2`, 런처 웹 `0cdab8cd5`, 모바일 `1a8dd335`를 기준으로 검증한 작업본이다.
- **12월 18일 로컬 커밋** · 서버·프로토콜 `ba17aaa`, SDK `e17c731`, Windows Agent `b997668`, WPF `37434eb`, 모바일 `7683483f`. 커밋 과정에서 서울 서비스와 설치본은 바꾸지 않았다.

## 서울 019 확인 · 모바일 담당자

1. [최초 목록과 구독](integration/mobile.md#로그인과-첫-요청)에서 `GET /shared/v1/devices`에 `Link-Protocol: 6`을 보낸다. 응답 헤더가 7일 때만 목록을 7로 다시 읽고 `?version=7`로 구독한다. 초기화된 계정에서는 새 QR 미리보기가 발급한 단말 자격을 저장한다. [018 해제와 재등록](work/018-unlink.md#서울-019-반영-결과)은 유지한다. 이메일 OTP는 비활성이다.
2. 등록된 Owner에게만 [종료](integration/mobile.md#런처-종료와-다시-열기)와 [게임 시작](integration/mobile.md#게임-실행-v7-api)을 제공한다. [제품 조회](integration/mobile.md#이-pc의-소프트웨어)는 런처와 같은 계정의 Owner·승인 Member가 사용할 수 있다. 실행은 PC별 지원 목록과 같은 단말의 최근 30초 이내 유효한 판정을 확인한다. 한 번 실행한 뒤에는 새로 조회한다.

## Windows 전달

장비와 게임 상태 갱신 검수에는 [새 Windows ZIP과 SHA-256](work/019-launcher-software.md#link-실행-후-런처-화면-전환)을 사용한다.

`target/release-019-v7-running/`의 `Uneekor-Link-Windows-019-v7-running.zip`에는 기존 Agent 0.19.2와 키 없는 WPF Debug가 들어 있다. [일반 Debug와 실제 앱](../README.md#일반-debug와-실제-앱)에 따라 런처 웹 개발 서버를 별도로 준비한다. 이전 `target/release-019/`의 Agent 0.19.1과 WPF는 v6까지 지원한다. 모바일 ZIP은 연동 문서 묶음이다.

## 이후 WPF 실기

실제 휴대폰의 종료 처리 도중 재요청, Windows 잠금·게임·업데이트와 타석 사용 중 거절, Live Range 포커스·샷 수신, 센서 실제 연결·해제는 별도 확인이 필요하다. `device_reachable`은 네트워크 응답이다. 새 PC에서는 설치 후 런처 QR 승인과 재설치 시 같은 PC ID 유지까지 확인한다.

## 019 이후 개발

[기획 순서](remote-control.md#019-이후-개발-순서) · 019 PC 탭 실행 이력 문구와 런치모니터 판정 → 019·020 실행과 복구 → [021 게임 정상 종료·전환과 GSPro with VIEW](work/021-game-switching.md) → 022 휴대폰 관리 → 023 배포·개발 환경 → 024 개인화·자동화. 아래 017의 구조 정리와 개발자 지원 제안은 023에서 이어간다.

[런처 연동 구조 제안](work/017-developer-tools.md#런처-연동-구조-제안) · 당분간 Link 담당자가 WPF와 런처 웹의 Link 기능까지 맡는다. 먼저 기존 `advanced / linkSettings` 처리를 런처의 Link 폴더에 모으고 QR 승인·취소와 계정 전환을 확인한다. 이후 Agent와 런처의 빌드를 분리하면서 017 설치 탐색과 기존 등록을 유지한다. 구조 변경은 기획 단계다.

[개발자 지원 순서](work/017-developer-tools.md#작업-순서와-완료-기준) · 웹 개발 서버 없이 실행되는 런처 전달본과 안내를 준비한 뒤 가상 PC, 개인별 시험 초기화, 명령 진단과 시험용 앱을 제공한다. 모바일 담당자는 [첫 조회와 구독](integration/mobile.md#로그인과-첫-요청)을 바로 진행할 수 있다. [공용 관리 도구](work/017-developer-tools.md#남은-관리-도구)는 후속 과제다. [이전 환경 기록](legacy.md)은 재현할 때만 참조한다.
