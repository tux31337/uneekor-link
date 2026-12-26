# 019 런처 종료와 제품별 실행

**[서울 DEV 배포 · 2026-12-26](026-permissions.md#서울-dev-배포와-복구)** · 권한 정책은 최초 이관 후 DB에서 관리한다. 앱·Agent·런처는 기존 검수본을 유지했다. 아래 기록은 각 검수 시점의 환경을 기준으로 한다.

휴대폰 **Agent → PC**에서 런처를 종료하거나 현재 실행할 수 있는 제품을 확인하고 게임을 시작·종료한다. 이전 검수 기록의 PC 탭은 [현재 Agent 탭](README.md#모바일-소스-위치)에 해당한다.

- **현재 검수** · [다음 실기](#다음-실기) · [공유 승인](#승인과-처리-순서) · [사용 상태와 게임 종료](#사용-상태와-게임-종료-검수) · [제품 요구사항](../remote-control.md#런처-종료와-게임-실행) · [인계](../handoff.md)
- **기기 확인** · [실행 결과와 장비 상태](#pc-탭-실행-결과와-장비-상태) · [런치모니터 수정본](#런치모니터-수정본-검증과-전달) · [Pixel 제품 판정](#pixel-제품-판정)
- **12월 18일 v7 이력** · [런처와 Link 연동 분리](019-launcher-refactor.md) · [서울 v7 재기동과 등록 초기화](#서울-v7-재기동과-등록-초기화) · [Agent 0.19.2 전달본](#v7-전달-파일) · [018 검증 결과](018-unlink.md#검증과-배포-순서)

**12월 20일 기준** · 서울 v7 배포 및 AIMY 실행 성공을 PC·서버에서 확인했다. 요청한 휴대폰의 결과 표시와 웹 전환·종료 후 갱신, 나머지 제품과 장비 실기는 [12월 21일 검수본](019-qa-prep.md#검수본과-확인-결과)에서 이어간다. 아래 ZIP은 기능별 이전 전달 기록이다.

## 공유 게임 제어 검수

**2026-12-26 · 로컬 v8** · [025 원격 관리](025-game-download.md#게임-공유와-관리-권한)의 기존 PC 등록과 승인 저장소를 재사용한다. 기존 관리 동의는 다른 계정의 게임을 제어할 근거로 쓰지 않는다. 서버·Agent·WPF·런처 웹·앱 모두 현재 작업본에서 확인했다. 격리 검증 당시 서울 DEV는 v7이었다. 이후 서버만 v8로 갱신했다.

### 승인과 처리 순서

1. Owner A가 PC를 등록하고 Member B를 승인한다. PC에서 C로 로그인한 뒤 **Settings → Uneekor Link → 게임 제어 공유**에서 대상과 공개 범위를 확인하고 승인한다. 같은 PC·Owner·런처 계정 조합에서는 재승인 없이 이용하고 같은 화면에서 회수한다. Owner와 로그인 계정이 일치하면 본인은 기존 방식으로 실행한다.
2. [026의 서버 역할 정책](026-permissions.md)은 최고 관리자가 웹에서 설정하고 A가 앱에서 B별로 조정한다. 초기 `LINK_MEMBER_PERMISSIONS`의 기본 `games`는 실행과 게임 종료에 해당하며 이후에는 각각 변경한다. 다운로드·설치 및 업데이트·런처 종료에는 PC의 기능별 Member 동의와 025 관리 조건도 필요하다. PC의 구성원 관리·등록 해제는 항상 Owner만 할 수 있다.
3. 앱은 [허용 동작과 개별 조회](../integration/mobile.md#사용-상태와-게임-종료-v8)를 확인한다. 서버가 접수와 시작 허가 직전에 단말과 구성원, 게임 동의, 로그인·인스턴스, 최신 판정을 대조한다. 공유 실행과 모든 게임 종료는 사용자가 확인한 판정 버전이 필요하다. 게임 명령을 새로 접수하면 같은 PC의 이전 제품 조회를 소비한다.
4. [게임 제어 협상](../api/websocket.md#사용-상태와-게임-종료-v8-프레임) 후 WPF가 전용 허가의 PC·동작·로그인·인스턴스를 확인한다. 현재 런처 계정으로 사용권·설치·업데이트·장비·점유 조건을 확인하고 일반 실행 경로를 따른다. 계정 전환 시 이전 검사를 취소한다. 실제 실행 게임과 공개 가능한 선택 이름은 요청 단말에서 최대 30초간만 확인한다. 상세 결과는 서버 DB와 구독, Agent 저널, 앱 대화 이력에서 제외한다.
5. 종료 시 WPF가 프로세스·시작 시각·창과 웹의 단독 실행 화면을 대조한다. 웹의 종료 확인 ID를 해당 제품의 종료 알림 및 홈 복귀와 연결한다. 저장 대기와 불일치는 성공으로 표시하지 않는다. 관련 단말은 변경된 판정 버전을 받고 각자 다시 조회한다.

### 격리 시험 결과

| 범위 | 확인 결과 |
| --- | --- |
| Rust와 SDK | 작업공간 137건 통과, 측정용 1건 제외. SDK 타입 검사 통과. 중복·미지원 협상, 구성원 재승인, 점유 확인 불가와 사용권 없음, 기존 명령 계약을 확인했다. 기본 모의 시험과 `--shared-pc --game-start`, `--controllers --auto-setup`, `--shared-agent --game-start`에서 v4~v7 호환 및 v8 네 제품의 실행·종료 각 1회를 확인했다. |
| 두 PC와 두 단말 | `node scripts/game-install/verify-management.mjs --game-control --windows-agent`로 임시 계정·DB·로컬 TLS에서 확인했다. 동일 계정, PC별 별도 승인, A 실행·B 종료와 반대 방향, 동시 요청, 재실행 뒤 이전 종료 거절, 양쪽 구독 갱신, 미승인·회수·재가입, 로그인 변경과 구버전 응답을 대조했다. |
| PC 제어 | 실제 Agent와 모의 런처에서 등록 QR, 게임 공유 승인·회수, 조회·실행·종료·재조회와 WPF의 잘못된 허가 거절을 확인했다. WPF 격리 빌드는 오류 0건과 경고 8,169건. 사용권 미보유·만료 응답과 장비 미연결 등 WPF 검사 301건 통과. |
| 025 | Member 기본 차단, 명시적 허용, 다른 단말의 조회 후 최초 요청의 설치 허가 1회, 회수 후 재승인으로 갱신 불가, 게임 승인과 관리 승인 분리를 확인했다. `--windows-agent --cold-launch`에서 모의 런처 완전 종료, 상주 Agent 재기동 요청, 지연 로그인과 기존 관리 승인 복원을 확인했다. 다운로드 시험 120건, 무인 업데이트 모의 시험 32건 및 다섯 시나리오 1,605개 비교 통과. |
| 모바일과 런처 웹 | 앱 168건, 웹 627건, 양쪽 타입 검사 및 변경 파일 린트 통과. 앱 기존 Axios 경고 1건. Android 번들·arm64 디버그 APK와 개발용 웹 정적 빌드 통과. Windows 긴 경로 문제는 격리용 CMake 3.31.6 설정으로 검증했다. |
| API | 계약 검사 24건과 정적 파일 18개 로컬 검사 통과. |

격리 출력은 `target/025-service-c0035735/launcher`에 있다. 아래는 이번 검수본의 SHA-256이다. 기존 v8 검수본과 구분한다.

| 파일 | SHA-256 |
| --- | --- |
| `UneekorLauncher.dll` | `151A64B1D57E036D87C4ADA96A7FA61E469F54818C33BCFEC7CD7AC859436585` |
| `LinkAgent/UneekorLinkAgent.dll` | `4BFF6AB140546688F3D1129D6C967B31B5360537009A61205F0676377D9F1416` |
| `static/_next/static/chunks/1-cj0nkh1-q-o.js` | `C93DF8E182B48D3763E29C794C9BA316285624EFD64689F185120932DE1B1B96` |

### Android 두 대와 Windows 격리 검수

**2026-12-26 · 로컬 v8** · 실제 휴대폰은 USB 디버깅 목록에 없었다. AppTeam PC의 기존 런처 `CD375B87`와 상주 Agent `77303A2C`는 위 v8 검수본과 다르다. 설치본과 등록·승인, 서울 DEV는 유지했다. 검수에 사용한 계정은 임시 계정이며 회사 로그인과 실제 장비 사용권은 검수하지 않았다.

1. [Windows 검수 호스트](../../windows/VerifyWpf/SettingsPage.cs)는 현재 런처의 WPF와 WebView2 설정 화면을 사용한다. QR 생성과 **게임 제어 공유**를 각각 버튼 문구와 항목 제목으로 구별한다. 같은 **공유 승인** 문구를 사용하는 Member 원격 관리는 변경하지 않는다.
2. [두 앱 검수](../../scripts/game-install/verify-shared-android.mjs)는 임시 Android 31 x86_64 에뮬레이터 두 대에 검수용 앱을 설치한다. 로그인과 QR은 각 앱에서 처리한다. [검수 순서](../../scripts/game-install/shared-android-flow.mjs)는 승인·계정 변경 전후에 별도 새로고침 없이 양쪽 앱이 표시한 내용을 확인한다. 타석 점유 변경은 시험 신호다.
3. 장비가 없는 상태에서 실제 WPF의 실행 차단을 먼저 확인한다. 이후 같은 임시 등록을 [모의 런처](../../windows/Verify/Program.cs)에서 이어받아 A·B의 VIEW 명령을 확인한다. 앱 창과 서버의 접수 기록, 모의 런처가 처리한 횟수를 구별한다. 실제 게임 창과 홈 복귀 확인은 [다음 실기](#다음-실기)에 남긴다.

**10:50~10:54 KST · 격리 검수 통과**

| 구간 | 관찰 결과 |
| --- | --- |
| QR와 승인 | 두 앱이 서로 다른 단말 ID로 로그인하고 각자 카메라로 QR을 읽었다. C의 설정에서 A의 Owner 등록을 확인했다. B가 신청만 한 상태에서 B의 PC 목록은 비어 있었다. A가 앱에서 승인한 뒤 같은 PC에 B의 Member 역할이 표시됐다. |
| 게임 공유와 상태 | 025 원격 관리만 승인하면 양쪽에서 게임 공유가 필요하다고 안내했다. C가 게임 공유를 승인한 뒤 장비 미선택으로 실행 버튼이 없었다. 사용 중과 빈 타석 신호가 바뀔 때 양쪽이 자동 재조회했다. |
| 계정 변경과 회수 | 다른 런처 계정으로 바꾸거나 C가 게임 공유를 회수하면 두 화면에서 이전 상세가 사라졌다. C로 복귀하면 기존 승인이 복원됐다. 회수와 재승인 뒤에도 새로 조회했다. 이 구간에서 게임 명령은 0건이었다. |
| VIEW 모의 동작 | A 시작 → B 종료, B 시작 → A 종료 후 양쪽의 선택된 플레이어·타석 상태·시작 또는 종료 버튼이 일치했다. 이후 동시 시작과 동시 종료는 각각 B의 명령 한 건만 접수됐다. 전체 서버 성공 6건이 모의 런처의 시작 3회·종료 3회와 일치했다. |
| Member 회수 | B가 VIEW 시작 확인창을 열어 둔 동안 A가 앱에서 B의 권한을 회수했다. B의 확인창과 PC가 사라지고 A의 제어는 유지됐다. 추가 시작은 0건이었다. |

WebView2에서는 별도의 모의 이벤트로 네 제품의 실행 화면과 홈 이동 요청을 확인했다. [권한 회수와 대기 명령](../../scripts/game-install/check-game-control.mjs)은 별도 로컬 시험으로 재검증했다. Android 화면을 읽는 데 걸리는 시간이 포함되므로 동기화 지연을 실측한 결과로 쓰지 않는다. 검수 종료 후 에뮬레이터와 임시 프로필을 정리하고 기존 Agent가 같은 프로세스로 유지된 것을 확인했다.

로컬 기록은 `target/shared-019-android/shared-pc-20261226.html`의 17쌍과 `screens/5f321965-5d1c-4546-8369-4211b4e1d8f5`에 있다. SHA-256 앞 8자 기준으로 `target/debug/link-server.exe`는 `6D10278F`, `target/pilot-f75869fe/Build/Debug/UneekorLauncher.dll`은 `DD5BFE39`, 검수용 Release Agent DLL은 `069B5F02`, 임시 Android APK는 `37296C08`이다. 모의 게임 단계에서는 Debug Agent DLL `30CD8456`과 VerifyShared 런처 DLL `CEF408FB`을 사용했다.

재검증에는 [로컬 TLS·공유 PC 준비](../legacy.md#pc-공유-로컬-검증)와 [격리 WPF 빌드](../legacy.md#pc-공유-wpf와-webview2-검증)의 `LINK_WPF_DIR`, `LINK_TEST_ARTIFACTS`를 사용한다. 같은 출력 경로에 Debug Agent, VerifyShared, VerifyWpf와 `VERIFY_WPF`용 Release Agent를 준비한다. Android SDK의 API 31 Google APIs x86_64 이미지, CMake 3.31.6과 인접 앱의 오프라인 Gradle 캐시가 필요하다. 에뮬레이터 포트 5580·5582와 Metro 포트 18081을 비우고 `node scripts/game-install/verify-shared-android.mjs`를 실행한다. 화면 기록은 검수 출력의 `screens` 아래 실행별로 분리한다.

### 다음 실기

- 장비와 유효한 사용권을 갖춘 격리 타석에서 VIEW부터 확인한다. A·B 단말로 025 승인만 있을 때 교차 게임 제어가 차단되는지 보고, C가 게임 공유를 승인한 뒤 양방향으로 실행·종료한다. GameDay·Refine+·AIMY에도 [동일한 실기 순서](#실기-순서)를 적용한다.
- PC와 휴대폰에서 동시에 종료해 창 닫기 1회, 프로세스 소멸, 웹의 실행 해제와 홈 복귀, 두 단말의 빈 타석 갱신을 확인한다. 저장 대기·화면 불일치·같은 제품 재실행 시 이전 요청으로 강제 종료하거나 성공 처리하면 실패다.
- PC 로그인 변경과 승인 회수, B의 권한 회수 시 상세·확인창·대기 명령을 폐기하고 재승인 후 새로 조회한다. 실제 인증 정보나 다른 계정의 이메일, UID 및 사용권 원문이 표시되면 실패다. 사용 중인 PC 교체와 배포에는 별도 승인이 필요하다.

## 사용 상태와 게임 종료 검수

**2026-12-26 · 동일 계정 기준의 초기 로컬 v8 구현과 격리 검사 완료 · 실제 게임과 타석 검수 대기**. 서울 DEV는 기존 v7이다. 서버 게시, 검수 PC 교체와 휴대폰 설치는 진행하지 않았다. [앱 계약](../integration/mobile.md#사용-상태와-게임-종료-v8)과 [런처 웹 동기화](../integration/launcher.md#게임-종료와-홈-복귀)를 함께 적용한다.

- **사용 상태**는 런처의 현재 게임 창과 타석 사용 신호를 대조한다. 등록된 요청 단말이 런처와 같은 계정일 때만 제품 조회 상세에서 최대 30초간 확인한다. 단독 실행을 식별한 경우에만 런처에서 선택한 플레이어의 표시 이름을 제공한다. 실제 타격자는 식별하지 않는다. 이름은 구독, 서버 명령 이력, Agent 저널과 앱 대화 이력에 저장하지 않는다.
- **게임 종료**는 등록된 Owner가 단독 실행 중인 제품을 확인한 뒤 요청한다. 서버는 조회한 단말과 판정 버전, 권한, 실행 인스턴스를 확인한다. WPF는 동일한 프로세스와 웹 실행 화면을 재확인한 후 주 창에 정상 닫기를 한 번 요청한다. 기존 종료 감시가 처리하는 동안 웹에서 중복 종료를 막는다. 게임 종료와 웹의 홈 복귀가 모두 확인돼야 성공이다. 저장 확인이나 웹 응답이 남으면 강제 종료와 자동 재요청을 하지 않는다.
- **PC에서 먼저 종료**하면 조회 판정이 바뀐다. 런처 웹에서 직접 닫을 때는 기존 종료 보고 후 해당 프로세스와 게임 창이 사라졌는지 확인하고 점유를 해제한다. 휴대폰은 새 판정으로 제품을 조회한다.

### 로컬 확인 결과

| 대상 | 결과 |
| --- | --- |
| Link 서버·SDK | Rust 검사 134건 통과, 기존 측정용 1건 제외. SDK 타입 검사, 기본 모의 시험과 `--shared-pc --game-start` 통과. 다른 단말·Member의 권한, 조회 만료, 중복, 허가 직전 대상 변경, 미확인과 v7 격리를 확인했다. |
| Windows | `--shared-agent --game-start`에서 실제 Agent와 모의 WPF를 연결해 네 제품의 실행·종료 각 1회와 저널 비저장을 확인했다. WPF 판정 및 동시 작업 차단 검사 301건 통과. 격리 빌드 오류 0건, WPF 경고 8,169건. |
| 런처 웹 | 소프트웨어·실행 화면·플레이어 테스트 618건, 린트와 개발용 정적 빌드 통과. 종료 알림과 홈 이동의 순서를 바꾸고 PC·휴대폰 중복 요청과 해제를 확인했다. |
| 모바일 | Agent·Link·PC 테스트 166건과 전체 타입 검사 통과. 취소, 만료, 이전 판정 폐기, 이력에서 이름 제외를 확인했다. 변경 파일 린트 오류 0건, 기존 Axios 경고 1건. |
| API 문서 | 계약 테스트 24건과 정적 파일 18개 로컬 검사 통과. |

검수용 폴더는 `target/025-service-34ec56cd/launcher`다. `scripts/game-install/build-launcher-service.ps1 -StageOnly`로 만들었다. 아래 값은 해당 폴더의 SHA-256이다.

| 상대 경로 | SHA-256 |
| --- | --- |
| `UneekorLauncher.dll` | `F4431A9AACDE616A95D1959816CBE5EFED7A03E58C42AFA07CBDF10446D279BB` |
| `LinkAgent/UneekorLinkAgent.dll` | `0F76AED47EC99589E018659EC00695385D64AF2529AF09D6BFB37F42DA9453C8` |
| `static/_next/static/chunks/0k97kk3h85ue7.js` | `9FE83174655A9AAF31C7AD6682562DC4C8FE358833B1E9FEB6F1986E0DA9B4ED` |

### 실기 순서

1. 장비와 사용권이 있는 빈 격리 타석에서 로컬 v8 서버, 등록된 Owner 휴대폰과 같은 계정의 검수용 런처를 연결한다. VIEW부터 시작해 GameDay, Refine+, AIMY에서 반복한다. 기존 검수 PC 교체와 서울 배포는 별도 승인이 필요하다.
2. 비어 있음, 사용 중, 미확인을 구분한다. 선택한 표시 이름이 한 명·여러 명일 때의 앱과 런처를 대조한다. 선택 없음, 동반 실행과 타석 점유만 감지한 경우에 이름을 추정하지 않는지 확인한다.
3. 앱에서 PC·제품을 확인하고 취소하면 닫기 0회다. 승인 시 닫기와 종료 보고 각 1회, 게임 프로세스 종료, 웹 실행 표시 해제와 홈 복귀, 앱 성공 및 최신 조회를 대조한다. 런처와 Agent는 살아 있어야 한다.
4. PC의 게임 창과 웹에서 먼저 닫기, 양쪽 동시 요청, 같은 제품 재실행, 다른 제품 전환을 각각 확인한다. 이전 조회로 새 게임을 닫거나 종료를 중복 보고하면 실패다.
5. 계정 변경, Windows 잠금, 승인 없는 단말, 동반 실행, 웹 제품 불일치와 구버전 웹에서는 원격 닫기 0회다. 저장창 취소나 종료 후 웹 응답 유실은 성공으로 기록하지 않는다. 다음 조회로 실제 상태를 확인한다.

## PC 탭 실행 결과와 장비 상태

**2026-12-18 · 구현과 격리 검증 완료 · 실기 대기**. 첫 검수는 기존 v7 앱에서 EYE MINI CORE와 AIMY의 라이선스 조회와 게임 실행이다. 게임 종료 후 자동 조회는 별도로 수정한 모바일 작업본에서 확인한다.

### Link 실행 후 런처 화면 전환

**2026-12-18 · Windows 검수본 생성, 실기 대기** · PC에서 직접 실행하면 웹이 시작 요청의 응답을 받아 이동한다. Link는 WPF가 직접 시작하므로 웹에 대기 중인 요청이 없었다. [창 확인](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)에서 Link가 새로 시작한 제품의 주 창을 확인한 경우에만 [기존 웹 알림](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)으로 `commercialNotification`의 `turnOn`, `ok`, 제품명을 보낸다. 추가 실행 명령은 없다. 기존 실행·차단·미확인에서는 알리지 않는다. 창 확인 결과는 웹 알림 실패와 분리했다.

- [종료 감시](../../../uneekor-launcher/UneekorLauncher/JobScheduler/CheckRunningAppScheduler.cs)는 첫 예약 검사 전에 닫힌 게임도 감지할 수 있도록 창 확인 시점에 모델을 기록한다. AIMY 개발용 창 제목도 제품 검사와 같은 기준으로 읽는다. 기존 `softwareStatusNotification`의 `exit`로 홈에 복귀한다.
- [WebView2 시험](../../windows/VerifyWpf/SettingsPage.cs)은 게임 창 확인과 종료를 모의 입력하고 [실제 런처 웹 이벤트 처리기](../../scripts/account-qr/shared-web.mjs)를 거쳐 라우터 호출과 실행 상태를 검사한다. GameDay·VIEW·Refine+·AIMY 각각 새 실행 1회에만 `/running?software=…`을 요청했다. 이미 실행된 경우 현재 화면을 유지했고, 종료 후 실행 상태가 지워지고 `/home`을 요청했다. 트레이 유지와 전체 격리 WPF 시나리오를 통과했다. 실제 게임 실행, 화면 렌더링, 종료 감시 주기 및 센서 동작은 별도 검수한다.
- 일반·전달용 WPF Debug 빌드에 기존 경고가 남았다. 판정·시작 검사 243건, 문서 검사 23건을 통과했다. 이번 변경 범위는 WPF, 격리 시험과 문서다. 런처 웹, 모바일 앱, Agent와 서울 서버에는 이번 화면 전환을 위한 수정이 없다.
- **이전 화면 전환 검수 파일** · `target/release-019-v7-running/Uneekor-Link-Windows-019-v7-running.zip` 안의 188개 파일을 원본과 비교했다. ZIP SHA-256은 `76AE3C3E581B22FF96782A672B0DC0347A6F0910F77FF785DEF5D8DB1ECE68B0`, WPF DLL은 `D34AD96109BDC53480BA7617480066289D8E80E95B74D353C049EAC15EEB7E0F`다. Agent는 0.19.2다. 직전 갱신 전용 검수본은 보존했다.

**기존 버전의 실기 기록 · 14:38 KST** · Agent 0.19.2의 설정 경로는 `uneekor-launcher/Build/Debug`였다. 14:35 재시작 후에도 DLL은 `6B0CE593…7412`였다. 같은 명령 ID로 PC 기록과 서울 서버를 대조했다. 14:38:07 장비 연결 확인, 14:38:26 AIMY 실행 접수, 14:38:39 `succeeded`와 `aimy_running`, 14:38:40 후속 제품 조회 완료였다. WPF 로그에 14:38:41 AIMY 감지와 14:44:08 종료 알림이 있고 시작용 `commercialNotification`은 없다. 14:44 Pixel QA의 PC 탭은 QR 등록 안내 상태였다. 요청 단말에서 실행 성공을 표시했는지, 종료 알림을 런처 웹이 처리했는지는 미확인이다. 14:46에는 Agent만 실행 중이었다.

**일반 Debug 재확인 · 16:41~16:42 KST** · 16:41:20에 시작한 런처의 DLL은 `CDAB06A6…AEDE`다. 이 DLL의 복사본으로 판정·시작 검사 243건을 통과했다. Agent 기록에서 16:41:30 창 표시, 16:41:59 제품 조회, 16:42:21 `aimy_running`, 16:42:22 후속 조회를 확인했다. WPF 기록에는 16:42:21 웹으로 보낸 `commercialNotification`의 `turnOn`, `Link Aimy`, `ok`가 있다. 실제 런처 화면과 휴대폰 표시는 확인하지 못했다.

### 기존 앱 호환과 게임 종료 후 갱신

- **기존 v7 앱** · 모바일 `jongmin/new-app-test`의 수정 전 커밋 `7d993b76`에서 HTTP 클라이언트와 실행 버튼 판정 코드를 따로 읽었다. 로컬 HTTPS 서버와 모의 Agent에서 v6 → v7 협상, 등록 단말 확인, 제품별 라이선스·실행 조건 조회와 GameDay·VIEW·Refine+·AIMY 실행 요청 및 결과를 검증했다. Owner 외 요청과 같은 판정 재사용은 거부됐다. 기존 앱에서도 이 기능은 유지된다. v6 고정 앱은 제품 조회까지만 가능하다. `hj/new-app-test`의 `1a8dd335` 커밋과 당시의 v7 지원 미커밋 작업본을 구분한다.
- **Windows** · [제품 상태 감시](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Software.cs)에서 30초가 지나도 제품 창과 마지막 창이 사라진 뒤 런처가 점유를 해제하는 시점을 계속 비교한다. 기존 Agent가 `launcher_status`를 보내고 서버는 구독 목록의 `software_revision`을 바꾼다. 제품별 결과와 사용권은 단건 조회에만 남는다. 별도 게임 종료 명령이나 강제 종료는 없다.
- **수정 앱** · [PC 탭](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)과 [제품 조회 훅](../../../uneekor-mobileapp/src/features/agent/use-pc-software.ts)은 연결된 화면에서 선택한 PC만 다시 조회한다. 조회 중 여러 신호가 오면 마지막 조건으로 한 번 조회한다. 화면 이탈·연결 단절 후에는 늦은 응답을 버리고 복귀할 때 최신 목록으로 다시 확인한다. 기존 앱은 수동 갱신할 수 있다. `pc.command-started`는 작업본에 이미 과거형이었다. 기존 제품명과 관찰 시각 표시도 유지했다.
- **장비** · [센서 표본](../../../uneekor-launcher/UneekorLauncher/Link/MonitorSource.cs)은 연결·해제 모두 같은 모델과 일련번호로 3초까지 인정한다. 오래된 동일 장비 표본은 읽기 전용 확인으로 넘긴다. [선택 타석](../../../uneekor-launcher/UneekorLauncher/Software/Availability/SelectedMonitor.cs)은 만료나 손실 후 새 센서 식별과 기존 어댑터·물리 주소가 함께 일치해야 복구한다. EYE MINI는 같은 일련번호 방송을 대조하고 YT·EYE XO Pro Max는 인증된 연결을 읽는다. 기존 활성 스캔과 오너 등록·보정·사용권 확인은 유지한다. IP 응답만으로 실행을 허용하지 않는다. 센서 시작이나 PC 전체 스캔은 요청하지 않는다.
- **검증** · WPF 일반·전달용 x64 Debug 빌드 성공, 기존 경고 남음. [판정 검사](../../../uneekor-launcher/tests/GameAvailability/Program.cs) 243건, [모바일 자동 조회](../../../uneekor-mobileapp/tests/pc-software.cjs) 포함 45건, 모바일 TypeScript·ESLint·Prettier 통과. 로컬 [v7 모의 PC](../../scripts/account-qr/shared-pc.mjs)에서 실행 이력 유지와 이전 상세 무효화, [격리 WPF와 WebView2](../../scripts/account-qr/shared-wpf.mjs)에서 제품 조회 캐시 없이 점유와 해제 신호가 구독에 도착하는 것을 확인했다. 기본 모의 실행과 개발 문서 검사 23건도 통과했다. 서울 서버, 설치된 Agent와 실행 중인 런처, 모바일 설치본은 바꾸지 않았다.

**Windows 검수 파일** · `target/release-019-v7-refresh/Uneekor-Link-Windows-019-v7-refresh.zip` 188개 파일을 다시 읽고 원본과 비교했다. SHA-256은 `358D7720C6C4635FDB0E3CAD3023F827FD4610615D4C1C7E5FDA09A5317F4915`, 내부 런처 DLL은 `72FDFD56635E212448D28172B22C018300479819341929165185B6C7F5A62AC7`이다. Agent는 0.19.2 그대로다. 같은 폴더의 모바일 ZIP은 연동 문서다. 이전 [런치모니터 수정본](#런치모니터-수정본-검증과-전달)은 별도 보존했다.

### 1. AIMY 실행 결과 문구

- **관찰** · 서울 v7에서 13:18:19 KST에 AIMY 창이 확인돼 `aimy.start`가 `succeeded / aimy_running`으로 끝났다. 이후 검수 PC에서는 AIMY 프로세스와 일치하는 Unreal 창이 각각 0개였다. 019 모바일 검수 기준인 `hj/new-app-test`에서는 이 성공 결과를 **“It’s running on the PC.”**로 표시한다.
- **수정안** · 네 제품에 공통으로 쓰는 `pc.command-started`를 **“Started on the PC.”**처럼 과거형으로 표시한다. 최신 대상 브랜치에 **“The game started on the PC.”**가 이미 들어 있다면 문구를 유지하고 실제 QA 앱 반영 여부를 확인한다. [명령 결과](../../../uneekor-mobileapp/src/features/agent/model/command-message.ts)에 제품 이름과 기존 `observed_at_ms`가 함께 표시되는지 확인하고, 앱을 다시 열었을 때도 같은 결과와 시각을 보여준다. 이미 실행 중인 창을 확인해 끝난 명령에는 기존 과거형 문구를 쓴다.
- **현재 상태** · 소프트웨어 목록의 **Running**은 성공 이력과 독립적으로 [최근 `software.status`의 제품 상태](../../../uneekor-mobileapp/src/features/agent/use-pc-software.ts)에서 가져온다. AIMY를 PC에서 닫은 뒤 이전 성공 이력은 남고, 새로 조회한 항목에서는 **Running**이 사라져야 한다. 이력 복구로 제품을 다시 실행하지 않는다.

### 2. 런치모니터 새로고침

**14:31 KST 재확인** · 검수 PC에서 실행 중이던 일반 Debug DLL은 `6B0CE593…7412`다. 기존 `ObserveReachability`가 있고 선택 타석 재시도와 새 게임 시작 알림은 없었다. 같은 DLL을 참조한 기존 판정 시험에서 무응답 한 번 뒤 같은 장비가 23번 응답해도 `device_disconnected`가 유지됐다. PC 웹의 활성화된 장비 표시와 휴대폰의 제품별 연결 사유는 이때 다를 수 있다. 당시 휴대폰은 연결되지 않았고 로컬 로그에 제품별 반환 사유가 없어 해당 시점의 원인은 단정할 수 없다. 새 WPF 검수 시 PC 웹과 휴대폰 두 화면의 시각과 결과를 먼저 기록한다. 스캔이 만료됐거나 단절이 확정된 뒤 네트워크 응답만 돌아오면 동일 장비 확인이 필요하다.

**확인한 경로** · PC 탭의 장비 카드 새로고침은 [`device.status`](../../../uneekor-mobileapp/src/features/agent/components/pc-linked.tsx)로 관찰을 요청하고, 카드의 문구는 구독으로 들어온 `devices[].monitor`에서 결정한다. **Check software**는 [`software.status`](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Software.cs)로 제품별 차단 사유를 받는다. 서울 기록의 13:12:14 KST 장비 조회는 `device_reachable`이었고, 인접한 제품 조회에는 완료 코드만 남았다. 제보 당시 두 화면의 실제 사유는 실기에서 대조해야 한다.

**오표시 후보** · [기존 장비 감시](../../../uneekor-launcher/UneekorLauncher/Link/MonitorSource.cs)는 연결됨 표본의 신선도를 검사하지만 해제 표본에는 같은 검사를 적용하지 않는다. 같은 장비의 오래된 해제 표본이 남아 있으면 수동 조회도 이를 그대로 사용해 새 확인 단계로 가지 않을 수 있다. 별도로 [제품 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/MonitorScan.cs)은 센서 상태나 연결 손실 횟수가 달라지면 이전 활성 스캔을 사용할 수 없다. 기존 수정본이 해결한 일시적인 고정 IP 무응답과, 센서가 실제로 복구됐지만 활성 스캔이 갱신되지 않는 경우를 따로 재현한다.

**`refreshLaunchMonitor` 재사용 범위** · [WPF의 PC 전체 새로고침](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L2456)은 센서 일시 중지·재개, 장비 정보 갱신, 일부 모델의 인터페이스 재연결과 초기화를 포함한다. 하위 [장비 탐색](../../../uneekor-launcher/UneekorLauncher/Device/LaunchMonitor/Util.cs#L1186)도 일부 고정 IP 모델의 SDK를 열고 닫는다. 전체 명령은 PC의 명시적 장비 새로고침에 사용한다. 휴대폰 조회에서는 이 경로의 모델·타석·일련번호 매칭과 활성 스캔 생성 기준을 재사용하고, 부작용 없이 관찰할 수 있는 부분만 공통화한다.

1. **현재 연결 먼저 확인** · 수동 요청은 최신 센서 표본 또는 인증된 mDNS 연결을 다시 읽고 선택된 장비와 대조한다. 정상 연결과 명시적 해제 모두 신선도를 검사한다. 오래된 해제 표본이나 일시 무응답 뒤에는 기존 [선택 타석 재시도](#런치모니터-수정본-검증과-전달)를 사용한다. 같은 장비의 새 정상 표본으로 복구됐는지 확인한다.
2. **복구에 필요한 증거 확인** · 유효한 스캔에는 오너·장비·타석과 어댑터·물리 주소 대조를 유지한다. 스캔 만료나 연결 손실 뒤에는 같은 장비의 최신 센서 식별 정보, EYE MINI의 일련번호 방송 또는 해당 모델이 제공하는 인증된 연결을 이용해 재확인할 수 있는지 검증한다. 고정 IP 응답만 있거나 오너·등록·보정 근거를 복원할 수 없으면 **확인 필요**를 표시하고 PC에서 장비 새로고침을 안내한다. 이전 30초 제품 결과에 의한 실행은 차단한다.
3. **표시와 실행 검증 통일** · 신선한 센서·인증 연결은 **연결됨**, 네트워크 응답만 있으면 **네트워크에서 확인됨**, 신선한 해제 증거가 있으면 **연결 끊김**, 시간 초과·교체·신원 확인 실패는 해당 기존 상태와 안내를 사용한다. 장비 카드, 제품 조회와 PC·휴대폰 공통 `StartSoftware`는 같은 장비 근거를 읽는다. 제품 조회와 실행은 사용권·보정·점유도 계속 확인한다. 수동·백그라운드 요청이 겹치면 선택이 유지된 최신 관찰만 적용한다. `device.status`, `software.status`와 현재 v7 호환 경로를 우선 사용한다.

### 다음 컨텍스트 시작점

[연동 분리 5단계](019-launcher-refactor.md#5단계-본체-수정-축소)와 [최대화 포커스 수정](019-launcher-refactor.md#원격-최대화-포커스)을 검증했다. **12월 21일 출근 후** [월요일 검수본과 현장 기록](019-qa-prep.md#검수본과-확인-결과)을 사용한다. Agent의 설정 경로, 실제 실행 중인 런처의 DLL과 검수 대상 빌드를 대조한다. 격리 빌드는 설치본에 반영하지 않았다.

1. 일반 Debug DLL(`CDAB06A6…AEDE`), 이전 전달본(`D34AD961…7E0F`)과 월요일 검수본(`6420FA83…5DCE`)을 구분한다. 휴대폰의 설치본, 기존 등록과 v7 협상을 확인하고 타석이 비었을 때 Windows 수정본을 검수한다.
2. PC 전체 새로고침 전에 Pixel의 장비 카드, **Check software**, 실제 장비 상태를 대조한다. 기존 앱으로 라이선스 조회와 AIMY 단일 실행을 먼저 확인한다. 수정 앱에서는 30초 이상 실행 후 PC에서 정상 종료하고, 수동 갱신 없이 최신 조회에서 **Running**이 사라지고 이전 실행 시각은 유지되는지 확인한다. 화면 이탈 중 종료와 복귀도 대조한다.
3. EYE MINI CORE에서 정상 연결, 일시 무응답 뒤 복구, 실제 분리, 동일 주소의 장비 교체, 스캔 만료를 차례로 검증한다. 복구는 PC를 따로 조작하지 않고 같은 장비가 새로 확인됐을 때 표시돼야 한다. 분리·교체 뒤에는 이전 결과로 실행할 수 없어야 한다. EYE MINI와 YT·EYE XO Pro Max는 각각 일련번호 방송과 인증된 연결 경로를 회귀 확인한다.
4. 조회를 반복하는 동안 Live Range의 연결·샷 수신과 진행 중인 게임이 유지되는지 확인한다. 유지가 확인되면 Windows 검수본과 모바일 QA 빌드를 대조한다. 기획 단계의 두 항목은 제품 수정본과 실기 검증이 끝날 때 완료로 바꾼다.

## 소프트웨어 새로고침과 런치모니터

**12월 18일 · Windows v7 수정본 빌드 및 전달 ZIP 검증 완료** · 휴대폰 PC 탭에서 **Check software**를 누르면 간헐적으로 `Launch monitor not connected`가 나오는데 PC에서 직접 시작하면 게임이 열린다는 제보다. [수정본 검증과 전달](#런치모니터-수정본-검증과-전달) 뒤 EYE MINI CORE와 AIMY로 실기를 비교한다.

### 수정 전 같은 게임을 다르게 판단한 지점

| 경로 | 실제 확인 내용 |
| --- | --- |
| 휴대폰 [소프트웨어 새로고침](../../../uneekor-mobileapp/src/features/agent/use-pc-software.ts) | `software.status` → [CheckSoftwareForLink](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Software.cs) → [AvailabilityQuery](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs). 사용권과 등록 목록을 다시 읽지만 장비 연결은 기존 [스캔과 센서 관찰](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs)로 판단한다. [앱 문구](../../../uneekor-mobileapp/src/features/agent/model/pc-manage.ts)는 `device_disconnected`에 해당한다. |
| 휴대폰 장비 상태 | 별도 `device.status`와 주기적 [장비 감시](../../../uneekor-launcher/UneekorLauncher/Link/MonitorSource.cs)는 양쪽 타석 중 하나라도 응답하면 `reachable`을 표시할 수 있다. 이 값은 선택한 장비의 등록이나 실제 연결을 보장하지 않는다. |
| PC 직접 시작 | [런처 홈](../../../uneekor-launcher-web/src/features/device/lib/launch-monitor-check.ts)에서 등록·활성화·보정을 확인한 뒤 [시작 요청](../../../uneekor-launcher-web/src/features/software/actions/start-software.ts)을 보낸다. [StartSoftware](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)는 [CheckLauchMonitor](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Devices.cs)로 지금 응답하는지 다시 검사한다. 고정 IP 장비는 현재 오른쪽 타석을 [기본 200ms, 최대 10회](../../../uneekor-launcher/UneekorLauncher/Network/Util.cs) 확인한다. |
| 휴대폰 게임 시작 | [StartProductForLink](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)도 최종적으로 같은 `StartSoftware`를 부른다. 그 전에 제품 판정이 막히면 버튼이 없고, 시작 직전 별도 장비 검사에서도 거절될 수 있다. |

PC의 [`startSoftware` 요청](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs#L5106)과 Link 요청은 WPF의 [`StartSoftwareCore`](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs#L1139)로 합류한다. Link가 전달하는 실행 대상은 지원 제품 중 하나이고, 실행 파일과 인자는 WPF가 설치 상태와 런처 설정에서 결정한다. 원격 요청은 등록된 Owner 단말인지 확인하고, 실제 프로세스를 만들기 직전까지 허가와 기한을 검사한다.

**재현한 차이** · 고정 IP 장비의 [ProbeMonitorAsync](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Monitor.cs)는 타석별로 200ms 한 번만 확인한다. 선택 타석이 한 번 무응답이면 [MonitorScan.ObserveReachability](../../../uneekor-launcher/UneekorLauncher/Software/Availability/MonitorScan.cs)가 활성 스캔을 `NotFound`로 바꾼다. 이후에는 활성 스캔만 갱신하므로 같은 장비가 다시 응답해도 소프트웨어 새로고침은 계속 `device_disconnected`를 읽을 수 있다. 등록 누락, 스캔 만료, 필수 업데이트와는 각각 다른 판정이다.

### 관찰과 재현

- **실기 기록 · KST** · 11:43:51 EYE MINI CORE 오른쪽 타석 응답 시간 초과 후 11:45:22, 11:47:47에 제품 조회가 완료됐다. 11:48:12 PC 장비 새로고침 요청, 11:48:15 PC 시작 요청, 11:48:22 AIMY 실행 기록이 있었다. 11:50:33 Pixel에서 다시 조회했을 때는 네 제품 모두 타석 사용 중이었다. 완료 기록에 제품별 사유가 남지 않아 앞선 두 조회의 실제 반환 사유는 확정하지 못했다.
- **격리 재현** · [WPF 판정 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs)의 복사본에 EYE MINI CORE와 AIMY의 모의 입력을 추가했다. 정상 스캔 → 10초 뒤 무응답 한 번 → 동일 장비 응답 23회를 넣었다. 계속 `device_disconnected`였고, 오너와 일치하는 새 활성 스캔 후 `ready`로 돌아왔다. 같은 입력에서 필수 업데이트나 타석 사용 중이면 그 사유가 먼저 표시됐다.
- **수정안 모의 시험** · 같은 검사 안에서 첫 무응답 뒤 동일 장비가 응답하면 최종 결과만 스캔에 반영했다. 같은 장비는 실행 가능, 연속 무응답·장비 교체·어댑터 변경은 차단, 스캔 만료·교체는 확인 불가였다. 기존 189건과 추가 19건을 통과했다. 재시도는 모의 입력으로 시험했으며 설치된 WPF와 서울 v7은 변경하지 않았다.

### 수정 순서와 통과 기준

1. **WPF에서 선택 장비 확인을 공유한다.** PC 직접 시작, Link 감시, 소프트웨어 새로고침과 실행 직전 검사에서 고정 IP 장비의 타석 선택과 응답 확인 규칙을 한 곳에 둔다. 선택된 쪽만 PC 시작과 같은 한도로 재확인하고 최종 결과를 한 번 반영한다. 이미 응답한 경우 즉시 끝낸다. 다른 타석 응답으로 대체하지 않는다. 취소·기한 초과와 실제 무응답을 구분한다. 재시도 대상은 장비 확인에 한정한다.
2. **실제 분리·교체를 보호한다.** 유효한 활성 스캔과 같은 오너·모델·일련번호, 타석·어댑터·물리 주소의 연속성이 확인될 때만 유지한다. 확정된 단절, 새 스캔, 만료, 장비 교체 후에는 과거 조회를 폐기한다. 새로고침 중 신원을 다시 확인할 근거가 없으면 실행을 막고 PC에서 장비를 다시 확인하도록 안내한다. 단순 네트워크 응답으로 연결을 복구하지 않는다. EYE MINI 방송과 YT·EYE XO Pro Max 인증 기준을 유지한다.
3. **조회와 실행을 분리한다.** 조회에서는 센서 일시 중지·재개가 있는 [PC 전체 장비 스캔](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)을 자동 호출하지 않는다. 사용자 실행 요청 시에만 기존 권한·점유·사용권·설치·보정·기한 검사와 공통 시작 경로를 거친다.
4. **실기 비교** · PC 장비 새로고침을 누르기 전부터 휴대폰의 제품별 사유와 PC 직접 시작 가능 여부를 대조한다. 일시 무응답 뒤 같은 장비는 별도 PC 조작 없이 회복하고, 실제 분리·교체 때에는 이전 30초 결과로도 실행되지 않아야 한다. 진행 중인 게임과 샷 수신을 유지한다. 진단 기록은 시각·검사 단계·응답 횟수·동일 장비 여부·사유만 남긴다.

### 런치모니터 수정본 검증과 전달

- [WPF 선택 장비 검사](../../../uneekor-launcher/UneekorLauncher/Software/Availability/SelectedMonitor.cs)를 Link 감시, 제품 조회 및 PC와 휴대폰의 공통 `StartSoftware`에서 사용한다. 고정 IP 장비는 활성 스캔에 기록된 타석에서 최대 200ms씩 10회 검사한다. 동일한 어댑터와 물리 주소까지 확인하면 최종 결과를 한 번 반영한다. 새 스캔이나 기한 만료 뒤 도착한 응답은 버린다. 취소나 검사 오류는 장비 응답 실패와 구분한다.
- WPF x64 Debug 일반 빌드와 서울 전달용 빌드, Agent 및 기존 WPF 검사 도구를 빌드했다. [제품 판정과 실행 회귀 검사](../../../uneekor-launcher/tests/GameAvailability/Program.cs) 207건에서 일시 무응답 뒤 회복, 연속 무응답, 장비·어댑터 교체, 스캔 만료, 요청 취소와 기한 경과를 확인했다. 로컬 공유 PC v7 모의 연동, 문서·게시 검사 23건과 배포용 WPF의 격리 연동을 통과했다. 격리 WPF에서는 QR 승인, 계정 불일치 시 네 제품의 실행 거절, 제품 조회 후 창 상태 유지, 종료와 재실행을 확인했다.
- `target/release-019-v7-monitor/Uneekor-Link-Windows-019-v7-monitor.zip`의 188개 파일을 다시 읽어 개별 해시를 대조했다. ZIP SHA-256은 `3F7BFADB52CC04057C4AC81704D5E762A9F0CC508A058BA0DEC8DCF848EBF386`, 내부 런처 DLL은 `44C44ACEFF702FD3E6E7B485FF46DC19BB65B394257AB4C561F2D408885CAAA8`이다. 기존 Agent 0.19.2가 연결하는 서울 v7의 HTTPS 상태는 204였다. 이 수정은 Windows 런처에서 적용된다.
- 검수 PC 적용과 EYE MINI CORE·AIMY 실기는 대기 중이다. 이전 검수본으로 복구해야 하면 런처를 정상 종료하고 [설치 설정](../integration/launcher.md#재설치-및-폴더-변경)에서 보관한 이전 WPF 폴더를 선택한다.

## 작업 순서

**2026-12-17 변경** · 네 게임의 실행 계약을 먼저 정의하고, 개발 문서 → 018과 019 1·2차 서울 반영 → 지원 상태 확정 게시 → Windows 전달본 순으로 진행했다. [배포와 검증](#서울-019-배포)을 마쳤다. 이후 3차를 별도 환경에서 구현·검증했다. 제품별 실기 대조가 남았다.

| 순서 | 모바일 PC 화면 | 단계 완료 기준 |
| --- | --- | --- |
| 1차 · 런처 종료 | POWER의 **Turn off Launcher**에서 PC 이름과 다시 열 수 있는지 확인하고 종료 | 런처 프로세스가 종료되고 Agent는 같은 PC ID로 온라인 유지. 원격 열기 설정에 따라 재실행 또는 구체적 안내 |
| 2차 · 실행 가능 제품 판정 | SOFTWARE ON THIS PC에서 GameDay, VIEW, Refine+, AIMY의 상태와 실행할 수 없는 이유 확인 | 같은 계정·장비에서 PC 런처의 제품별 판정과 일치. 조회만으로 PC 상태가 바뀌지 않음 |
| 019 배포 | 지원하는 PC와 앱에서 검증된 기능만 표시 | 기존 등록과 권한 보존, 복제 DB 이전·복구, 신·구 명령과 배포본 확인 |
| 3차 · 게임 실행 | 실행 가능한 제품에서 **Start** 선택 → 실행 중 표시 → 실제 결과 확인 | 네 제품을 함께 구현하고 각각 검증. 선택한 제품만 한 번 실행되고, 실행 직전에 조건이 바뀌면 차단 |

**[네 제품 실기 검수](#검수와-배포)** · [장비 오판](#소프트웨어-새로고침과-런치모니터)을 먼저 해결하고 GameDay, VIEW, Refine+, AIMY의 제품 판정과 실행 직전 재검사, 실제 실행 확인 신호를 대조한다. PC 전원 끄기, Restart, 강제 종료, 게임 종료, 원격 설치·업데이트, 로그인 대행은 범위에서 제외한다.

## 서울 v7 재기동과 등록 초기화

**2026-12-18 12:57:28 KST** · 현재 작업본을 Linux x86_64 musl Release로 다시 빌드했다. `target/deploy-019-refresh/linux/x86_64-unknown-linux-musl/release/link-server`와 서울 설치 파일·실행 프로세스의 SHA-256은 모두 `f699b0034ff3100cdb405b5887474c8c13dcbeefab6a1e25a69b4927b100beed`였다. 같은 파일을 유지하고 기존 설정으로 `link-shared`만 재기동했다. [런치모니터 수정안](#수정-순서와-통과-기준)은 모의 검증 단계다. 020은 모바일 작업본이며 앱 배포와 게임 업데이트는 하지 않았다.

| 서울 Link 등록 | 작업 전 | 작업 후 |
| --- | ---: | ---: |
| 등록 PC | 2 | 0 |
| 제어 계정 | 3 | 0 |
| 제어 단말 | 3 | 0 |
| 승인된 Member | 1 | 0 |
| 대기 신청·인증 요청 | 0 | 0 |

- **대상과 백업** · 전용 AWS CLI 세션은 만료 상태였다. 기존 SSH 호스트 키, 주소, 서비스 설정과 지문, 실행 프로세스의 DB 경로·v7 설정을 대조했다. 서버 안에서 외부망을 차단한 DB 복제본으로 초기화와 v7 기동을 연습했다. 진행 중이거나 직전 2분에 변경된 명령은 없었다. 서버 관리자 전용 `/root/link-shared-before-registration-reset-9zd06ipw/`에 기동 중과 중지 후 백업을 보관했다. 이전 권한이 되살아나므로 이 백업으로 현행 DB를 덮어쓰지 않는다.
- **적용** · [018 등록 해제](018-unlink.md#2차-owner의-pc-등록-해제)와 같은 방식으로 설치 자격 3개를 유지하고 등록된 두 설치에서 PC 연결과 Owner 표시를 지웠다. 두 설치에 `was_unlinked=1`을 적용했다. [단말 등록](../../crates/server/src/store/controllers.rs)과 제어 계정, 공유 관계를 같은 트랜잭션에서 제거했다. 취소·중복 방지를 위해 과거 PC 참조 2건과 명령·요청 키 각 113건은 유지했다. 기존 등록으로 조회 가능한 명령은 0건이다. 실계정, 제품 사용권과 다른 서비스의 DB는 변경하지 않았다.
- **검증** · Rust 45건과 문서 23건 통과. HTTPS 상태 204, 미인증 API·Agent 거절, 앱 WSS v4~v7 인증 실패 시 목록 미노출, 기존 Agent 점검 0을 확인했다. 서울 격리 환경에서 모의 계정·Agent와 현재 모바일 요청 코드로 QR 승인, 단말·Member 권한, 제품 4종 실행과 중복 차단, 등록 해제를 확인했다. [전달 파일](#v7-전달-파일) 지문과 게시 문서 18개의 내용이 로컬 배포본과 일치해 교체하지 않았다.
- **12:59 재확인** · 서비스 4개 정상, 자동 재시작 0건, 무결성·외래 키 검사 통과. 기존 단말의 자동 재접속 후에도 등록은 0건이었고 Pixel Link QA에 **Scan QR code**가 표시됐다. 다음 실기에서는 [새 QR로 등록](../integration/launcher.md#등록-해제-후-재등록)한다. 기존 단말 권한과 명령 이력은 새 PC로 승계되지 않는다.

## 서울 v7 배포 결과

**2026-12-18 07:37:40 KST** · 기존 서울 개발 서버의 `link-shared`를 [검증한 후보](#서울-v7-배포-준비)로 교체했다. 사용자 PC의 설치나 등록은 변경하지 않았다. 등록된 Owner의 v7 단말, Agent 0.19.2와 실행 지원 WPF가 모두 준비돼야 네 제품의 원격 실행을 요청할 수 있다. 기존 Agent는 이전 버전으로 재접속한다. 이메일 OTP, 프록시, 방화벽과 문서 접근 규칙은 유지했다.

1. **대상 확인** · 전용 AWS 프로필, 서울 인스턴스와 기존 관리망, SSH 호스트 키·주소, 서비스 4개, 기존 019 실행 파일과 설정 지문을 대조했다. 실서버에서는 진행 중이거나 직전 2분에 접수된 명령이 없을 때 전환했다.
2. **연습** · [전환 도구](../../deploy/shared/upgrade-019-v7.sh)의 `check`와 `activate`를 분리했다. [복제본 검사](../../deploy/shared/check-019-v7.py)에서 외부망을 차단하고 기존 019, v7 활성, 같은 바이너리에서 게임 실행 중단 순서로 기동했다. 매번 상태 204, DB 무결성·외래 키와 기존 행 일치를 확인했다. 백업은 서버 관리자 전용 `/root/link-shared-before-019-v7-v1ZQBDLR`(연습)과 `/root/link-shared-before-019-v7-8TkBsRkD`(전환)에 남겼다. DB와 인증 자료는 서버 밖으로 내보내지 않았다.
3. **전환** · 직전 백업과 중지 시점의 `stopped.sqlite3`을 확보했다. 기존 두 설정을 유지하고 `019-games.conf`로 `LINK_GAME_START=1`을 추가했다. 실행 중인 프로세스와 설치 파일은 모두 SHA-256 `f699b0034ff3100cdb405b5887474c8c13dcbeefab6a1e25a69b4927b100beed`였다. 대조 시 설치 2건, 등록 PC·등록 기록 각 1건, 제어 계정·단말 각 2건, Member 1건과 명령·요청 키 각 58건, 소유권과 기존 자격 해시가 보존됐다.
4. **공개 경로** · HTTPS 상태 204, 설치 대기 조회 200과 Agent 0.19.2의 기존 프로필 읽기 점검 0을 확인했다. 미인증 목록·단말 관리·명령 11종은 401, 내부 발급과 비공개 경로는 404였다. 앱 WSS v4~v7은 101 뒤 잘못된 인증을 목록 노출 없이 종료했고 잘못된 Agent 인증은 401이었다. 등록된 PC 한 대의 전환 후 하트비트, 서비스 4개 정상, 자동 재시작과 경고 각 0건을 확인했다. 공개 PC에 제어 명령을 전달하거나 권한을 바꾸지 않았다.
5. **서울 격리 시험** · 전환 전후 동일 바이너리를 일회용 별도 서비스로 실행했다. 메모리 DB, 루프백 TLS, 모의 로그인과 모의 Agent로 QR 등록·승인, 신청 취소·나가기·등록 해제, OTP 비활성, 기존 7종과 네 제품 실행을 확인했다. 전환 후에는 `hj/new-app-test`의 요청 코드와 시험용 HTTP 어댑터로 v6 → v7 조회, 실행 버튼 조건과 네 제품의 명령·결과를 대조했다. Member 거절, 같은 키 재전송, 한 조회당 한 번만 허가, v4~v6 명령 5·6·7종과 v7 이력 제외 및 단건 조회 404를 확인했다. 격리 서비스와 런타임 폴더를 정리했다.
6. **문서** · 기존 [개발 문서](https://d22om9ns9k2910.cloudfront.net/)에 OpenAPI 1.9.0과 연동 가이드를 게시했다. 정적 파일 18개 목록 지문은 `lyc7Mwkv307t/jm9ht4+80H8r+yD3NovYKQ3wbPfcmU=`이다. S3 체크섬, 허용망 20개 URL의 200·본문·보안 헤더, 외부 20개의 403, HTTP·원본 직접 접근 403과 미공개 경로 404를 확인했다. 브라우저 연결을 사용할 수 없어 실제 화면 배치는 확인하지 못했다.

**중단과 복구** · 019에서 출발하는 전환 스크립트를 재실행하지 않는다. 문제가 생기면 진행 중인 명령을 확인한 뒤 최신 DB·설정을 먼저 백업한다. `/etc/systemd/system/link-shared.service.d/019-games.conf`만 서비스 설정 밖에 보관하고 systemd 설정을 다시 읽어 `link-shared`만 재시작한다. 기존 v7 호환 바이너리와 최신 DB를 유지한다. v7 실행 기록이 있는 DB를 이전 바이너리로 열거나 과거 백업으로 덮어쓰지 않는다. 기존 연결 복귀, v4~v6 동작, 목록 응답의 v7 헤더와 실행 버튼 비노출을 확인하고 게시 문서도 맞춘다.

**12월 18일 소스 기준** · 서울 검증은 Link `c0660fc`, WPF `f5c35d2`, 런처 웹 `0cdab8cd5`, 모바일 `hj/new-app-test`의 `1a8dd335` 기반 작업본으로 진행했다. 이후 로컬 커밋은 서버·프로토콜 `ba17aaa`, SDK `e17c731`, Windows Agent `b997668`, WPF `37434eb`, 모바일 `7683483f`였다. 커밋할 때 서울 서비스와 설치본은 변경하지 않았다.

**앱 복구 검수** · `uneekor-mobileapp`의 `jongmin/new-app-test`에서 명령 이력과 복구 테스트는 `e3b9c1c9`, 게임 상태 갱신은 `7683483f`다. 당시 `jongmin/fix`의 22개 파일은 스태시 `bb53ac66`에 남겼다. 초기화 전에는 기본 Agent 0.19.2와 일반 Debug, Pixel Link QA, `target/check-021/launcher-web`의 분리한 웹 소스를 사용했다. [이전 LinkSharedTrial 프로필](../archive/015-real-launcher.md#1-일반-debug-연결-이력과-재시작-방법)과 구분한다.

## v7 전달 파일

`target/release-019-v7/`의 두 ZIP을 다시 열어 파일별 지문과 원본을 대조했다. [이전 v6 전달본](#전달-파일)과 v7 후보 ZIP은 그대로 뒀다. Windows ZIP은 키 없는 연동용 WPF Debug와 설치 안내, 오프라인 문서를 포함한다. [별도 웹 개발 환경](../../README.md#일반-debug와-실제-앱)이 필요하다. 모바일 ZIP에는 연동 문서와 기능 목록을 담았다.

| 파일 | SHA-256 |
| --- | --- |
| `dist/UneekorLinkAgent.exe` · Windows x64 Release 0.19.2 | `618BD7288FBA46836866DAE2C8291A21AD89727CF403E24EF3FDB340B3164B79` |
| `Uneekor-Link-Windows-019-v7.zip` · 188개 파일 | `D127BAC5D1642C63BEE475F521F1F5283B60E2B2B48D310C26508EC1A41F3F4B` |
| ZIP의 `launcher/UneekorLauncher.dll` · 장비 판정 수정 포함 | `7212E12E5D9EA2B6B72E0B980E81305BB7793153E88D13AEB0D4226736583587` |
| `Uneekor-Link-Mobile-019-v7.zip` · 19개 파일 | `292A64776F6DF9C803588FB168D772C9F036B6602929857F87914E6A4DFBB7DB` |

**로컬 검증** · Rust 45건, 모바일 [요청](../../../uneekor-mobileapp/tests/link-requests.cjs)·소켓·상태·[PC 제어](../../../uneekor-mobileapp/tests/pc-manage.cjs)·표시 48건, 문서·게시 검사 23건, 실계정 검증 도구의 모의 테스트 8건, 전달용 WPF 판정 189건, 설치 탐색·임시 프로필 신규 설치·재설치·키 보존·경로 복구를 통과했다. 관리 PC는 첫 Owner 승인 전이고 USB Pixel에는 일반 앱만 설치돼 있었다. 실제 로그인을 이용한 장비·라이선스와 제품 창, 동시 시작 및 단절은 [R3·R5·R6](#검수와-배포)에서 별도 검수한다.

## 서울 v7 배포 준비

2026-12-17 KST · 등록된 Owner만 종료와 게임 시작을 요청할 수 있다. 승인된 Member는 기존 창 제어와 상태 조회, 런처 로그인 계정이 같을 때 제품 조회를 할 수 있다. 사용자 요청에 따라 이번 배포 범위는 네 제품의 원격 실행까지다. OTP 변경과 게임 종료는 포함하지 않는다.

- **모바일** · 기존 작업을 보존하고 `hj/new-app-test`의 `1a8dd335`를 기준으로 검증했다. [PC 탭](../../../uneekor-mobileapp/src/features/agent/components/pc-software.tsx)과 [앱 요청](../../../uneekor-mobileapp/src/data/client/link.ts)은 첫 목록에서 v7 지원을 확인하고, 해당 제품을 실행할 수 있는 Owner에게 PC와 제품을 다시 확인한다. 승인된 Member와 v6에는 실행 버튼이 없다. 타입 검사와 관련 48건이 통과했다. 린트는 오류 없이 기존 Axios import 경고 1건이 있다.
- **검증** · Rust 45건과 기본 모의 연동, 문서 23건, v7 자동 등록으로 공유 PC·Agent·WPF 검증을 통과했다. 이와 별도로 앱의 실제 TypeScript 요청 코드에 시험용 로그인과 HTTP 어댑터를 연결하고, 루프백 HTTPS의 Rust 서버와 모의 Agent로 종료와 네 제품 시작, 단말·Owner 검증, 같은 키 재전송과 새 조회 없는 재실행 거절을 확인했다. Windows 전달용 WPF 189건과 설치·재설치·키 보존 검사도 통과했다.
- **실기 범위** · 별도 Android 앱에 USB용 검증 빌드를 설치하고 개발 번들을 불러왔다. 시험용 Windows 런처와 Agent, 별도 DB로 시작했다. 실기 DB 점검 때 등록 PC와 명령은 각각 0건이었다. 실계정 사용권·장비·제품별 실행 창은 미검증이다.
- **서울** · AWS 재로그인과 대상 주소 일치, HTTPS 204를 확인했다. SSH는 기존 관리망에서만 허용한다. [전환 스크립트](../../deploy/shared/upgrade-019-v7.sh)는 기존 019에서 출발해 [등록·명령 대조](../../deploy/shared/check-019-v7.py)와 DB 복제본 점검을 수행한다. `migration-019.py`의 백업과 복제본 기동 함수를 사용한다. 전환 전 후보와 설치된 서버를 구분한다. v7 명령을 받은 뒤에는 새 바이너리와 최신 DB를 유지하고 `019-games.conf`만 제거해 기능을 끈다.

| `target/launch-019/`의 후보 | SHA-256 |
| --- | --- |
| `linux/x86_64-unknown-linux-musl/release/link-server` | `F699B0034FF3100CDB405B5887474C8C13DCBEEFAB6A1E25A69B4927B100BEED` |
| `dist/UneekorLinkAgent.exe` 0.19.2 | `618BD7288FBA46836866DAE2C8291A21AD89727CF403E24EF3FDB340B3164B79` |
| `Uneekor-Link-Windows-019-v7-rc.zip` 188개 파일 | `0BEC1FBA0E4C6F562DCDAE1E319CC01A2820832467411344ECA98E901C29EFF0` |
| `Uneekor-Link-Mobile-019-v7-rc.zip` 연동 문서 19개 파일 | `52EB595F24843AB4DF2E81876FF91F70117CA1AA65782AA27F6CFA59A63D9C74` |

## 장비 상태 판정 수정

**2026-12-17 · WPF 작업본 수정 및 격리 검증 완료 · 12월 18일 [v7 전달본](#v7-전달-파일)에 포함**. 이전 모바일 Dev 화면의 `Licensed`는 사용권이 유효하다는 뜻이다. [WPF 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs)은 장비 등록·연결·보정 또는 버전 정보가 불명확하면 사용권을 유지하면서 `state=unknown`, `reason=check_failed`를 반환한다. 제보 PC에서 어떤 항목이 빠졌는지는 실기 대조가 필요하다.

**재현 근거** · 019 Windows 전달본의 WPF Debug와 3차 Debug·Release에서 EYE MINI를 모의했다. GameDay 사용권 유효, 설치·버전 정상, 듀얼 디스플레이, 타석 미사용 조건에서 등록과 연결 중 하나만 미확인이어도 `check_failed`, 둘 다 확인되면 `ready`였다. 실제 장비 연결이나 게임 실행은 하지 않았다.

**수정 전후 대조** · [런처 웹](../../../uneekor-launcher-web/src/features/device/hooks/use-launch-monitor.ts)은 오너의 등록 목록과 활성 장비 스캔을 함께 본다. 기존 WPF는 새 장비 객체에 채워지지 않은 등록 필드와 대기 중에 멈춰 있는 센서 루프에 의존했다. [회귀 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs)에서 오너 목록에 있는 EYE MINI와 `activated` 응답을 넣었다. 다른 조건을 모두 충족해도 수정 전에는 GameDay 단품·Ultimate 모두 `valid / unknown / check_failed`였고, 수정 후에는 모두 `valid / ready`였다.

1. [웹뷰 처리](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)에서 단일·목록 스캔의 최종 응답 중 오너와 선택 모델·일련번호가 일치하는 한 대만 [장비 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/MonitorScan.cs)에 사용한다. 새 스캔, 계정·장비 변경, 로그아웃과 연결 해제 후에는 이전 결과를 폐기한다. 실패·취소나 이전 요청의 늦은 응답으로 복구하지 않는다.
2. [제품 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs)와 [실행 준비](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)에서 각각 오너 장비 목록과 사용권을 다시 읽는다. 등록은 일련번호가 정확히 일치해야 한다. 조회 실패와 미등록을 구분한다. 조회는 센서 시작·로그인 갱신·실행 인자 저장을 하지 않는다. 시작 직전에도 [로컬 상태](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs)를 다시 검사한다.
3. 일반 대기 상태에서는 [런처 웹](../../../uneekor-launcher-web/src/queries/device/native/scan.ts)의 기준을 따라 60초 동안 활성 스캔을 사용한다. [기존 감시](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Monitor.cs)에서 EYE MINI는 같은 일련번호의 방송, 고정 IP 장비는 해당 타석의 응답과 [동일 어댑터·물리 주소](../../../uneekor-launcher/UneekorLauncher/Software/Availability/MonitorEndpoint.cs)를 계속 확인할 때만 연장한다. 핑만으로 갱신하거나 만료된 판정을 되살리지 않는다. YT와 EYE XO Pro Max는 현재 인증된 연결과 스캔의 보정 완료가 필요하다. 장비 식별 정보는 PC 내부에서만 대조한다.

**검증 결과** · WPF `f5c35d2` 및 런처 웹 `0cdab8cd5` 기반 작업본, Windows x64, .NET SDK 9.0.314. [격리 절차](../legacy.md#pc-공유-wpf와-webview2-검증)로 Debug·Release를 빌드했다. 두 빌드 모두 경고가 남았고 오류는 없었다.

- **런처** · Debug·Release 각 189건과 웹의 장비 스캔·설치·실행 조건·사용권 583건 통과. 미등록, 잘못된 오너·장비, 중복 연결, 연결 해제·재연결, 보정 필요, 조회 실패, 시간 만료와 고정 IP 장비 교체를 모의했다. 두 DLL에 메모리 HTTP 응답을 연결해 계정·장비 조회, EYE MINI·CORE 대기 중 판정과 센서 미시작을 대조했다.
- **통합** · 로컬 모의 계정과 임시 DB로 Debug v7 자동 등록 및 Release v6 사전 등록을 시험했다. 계정별 제품 조회, 등록·해제, 종료·재시작과 v7의 다른 계정 네 제품 실행 거절을 확인했다. 서울 서버, 실제 설치와 019 전달 ZIP은 변경하지 않았다.
- **실기 준비** · 관리 PC에서 네 제품의 실행 파일과 버전 형식, 디스플레이 2대, EYE MINI CORE 선택과 보정 파일의 완료 값을 확인했다. 점검 시 일반 런처는 꺼져 있었고 연결된 Android 단말은 없었다. 실계정에서 오너 등록 목록·장비 연결·사용권과 대기 60초 전후 판정을 대조한다. 당시 서울 v6에서는 조회까지 지원했다. [서울 v7 전환](#서울-v7-배포-결과) 이후에는 등록된 시험 PC에서 실제 네 게임 실행과 중복·단절을 검수한다.

| 격리 WPF DLL | SHA-256 |
| --- | --- |
| `target/pilot-6e74c691/Build/Debug/UneekorLauncher.dll` | `DF476C7568771FBC82C95F6997E96FE9A9965F8FE85CD37E553C24458E0E5DAA` |
| `target/pilot-1f2b78fc/Build/Release/UneekorLauncher.dll` | `C96C09AE1E3C1F1795B828C092A7C7CABC4BDF8FBDDC5C4E2F241210AA2364FA` |

## 1차 런처 정상 종료

1. PC 연결 상태와 런처 상태를 따로 표시한다. Agent가 접속해 있으면 런처가 꺼져도 **PC Online**이다. 트레이·최소화는 실행 중으로 취급한다. 종료 중에는 열기·종료·게임 실행의 중복 요청을 막는다.
2. **Turn off Launcher**를 누르면 “선택한 PC의 런처를 종료할까요?”와 PC 이름을 보여 준다. [설치 시 원격 열기 허용](../integration/launcher.md)이 꺼져 있으면 “종료 후에는 PC에서 직접 런처를 열어야 합니다”를 함께 표시한다. 취소하면 명령을 보내지 않는다.
3. Agent가 현재 Windows 세션과 연결된 런처 인스턴스를 식별한다. WPF가 종료 직전 잠금·게임·Live Range·업데이트·점유 상태를 다시 확인한다. 사용 중이거나 판단할 수 없으면 사유를 반환하고 현재 작업과 샷 수신을 유지한다.
4. WPF의 [트레이 Exit와 같은 정상 종료 경로](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainViewModel.cs)를 사용한다. `ExitApp()`은 통신부터 정리할 수 있으므로 요청 수락을 먼저 전달하고 Agent가 대상 프로세스의 종료를 관찰한다. 창 숨김, 파이프 단절만으로 성공 처리하지 않는다. 이미 꺼져 있으면 재실행 없이 ‘이미 종료됨’, 확인할 수 없으면 ‘결과 미확인’으로 표시한다.
5. 종료하면 이전 장비 정보를 지운다. **Show**는 실행 중이면 창을 복원하고, 종료 상태에서는 허용된 PC에서만 런처를 시작한다. `launch_disabled`이면 Agent 설치 화면의 **런처가 종료된 경우 원격 열기로 실행 허용**을 안내한다. `launcher_not_installed`이면 설치 경로, `occupancy_unknown`이면 타석과 런처 연결 상태를 확인한다.

## 1차 구현과 격리 검증

**2026-12-17 · Windows x64 · Link `c0660fc` 기반 018 작업본과 형제 저장소의 작업본**. 이 절의 결과는 서울 반영 전 개별 검증 기록이다. 기존 Windows 런처, Agent, 등록 키와 프로필을 교체하지 않았다. 019 1차에 추가 DB 이전은 없다.

| 구간 | 구현과 관찰 기준 |
| --- | --- |
| 이전 모바일 개발 화면 · `src/data/uneekor-link.ts` | **설정 → Uneekor Link (Dev)**의 PC 카드에 Owner 확인창과 재실행 안내를 넣었다. 취소하면 전송하지 않는다. 확인할 때 PC·권한·설정과 명령 가능 여부를 다시 확인한다. 6개 언어를 반영했다. 정식 PC 탭은 후속 화면 작업이다. |
| [TypeScript 0.3.0](../../packages/mobile-client/src/index.ts) · [서버](../../crates/server/src/main.rs) · [시작 허가](../../crates/server/src/sockets.rs) | `exitLauncher(deviceId, requestKey, controllerToken)`은 빈 인자만 보낸다. 서버는 명령 접수와 시작 허가 시 현재 제어 단말과 Owner 권한을 확인한다. 같은 PC에서 실행 중인 명령과 겹치지 않게 하고, 같은 키의 요청은 기존 ID로 돌려준다. |
| [WPF](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkCommandHandler.cs) · [게임·업데이트 상태](../../../uneekor-launcher/UneekorLauncher/Link/LauncherActivity.cs) | 현재 런처의 일회성 식별자를 대조한다. 잠금, 게임과 실행 준비, 타석 연결, 업데이트와 점유 확인 실패를 수락 전과 Exit 직전에 검사한다. 수락 응답을 먼저 보낸 뒤 트레이의 `ExitApp()`을 사용한다. 원격 종료에서는 외부 프로그램을 강제 종료하는 정리 단계를 건너뛴다. |
| [Agent](../../windows/Agent/LauncherTarget.cs) · [파이프](../../../uneekor-launcher/UneekorLauncher/Link/AgentPipe.cs) | 같은 사용자·세션·경로의 상대 프로세스를 요청 전에 확보한다. 수락 후 해당 프로세스의 종료 코드 0을 확인하면 `launcher_exited`, 이미 없으면 `launcher_already_stopped`다. 단절·기한 초과 등으로 수락 후 종료를 확인하지 못하면 `unknown / launcher_exit_unconfirmed`로 둔다. 종료 상태에서도 Agent가 설정과 파일 유무를 전달한다. |

### 빌드와 시험 기록

- **Rust·Node** · 워크스페이스 빌드와 테스트 41건, 포맷과 Clippy 경고 검사, 기본 모의 실행, SDK 타입 검사와 Node 회귀 50건을 통과했다. 모바일 Link 테스트 11건, 앱 타입 검사와 변경 파일 린트·포맷 검사, API 문서 검사 21건을 통과했다.
- **[격리 시험](../legacy.md#pc-공유-로컬-검증)** · 모의 계정, 로컬 TLS, 임시 DB·자격으로 `--shared-pc`, `--shared-agent`, `--shared-wpf` 각각 사전 등록과 `--auto-setup`을 통과했다. Owner·Member, 구버전, 중복 전송, 허가 전 대상 변경, 허가 후 단절과 동일 ID 복구를 확인했다. 018 해제·재등록과 `--controllers --auto-setup`의 모의 OTP, 설치 시험의 기존 키 재사용·유실 경로 복구도 통과했다.
- **[WPF·WebView2](../legacy.md#pc-공유-wpf와-webview2-검증)** · 기존 Debug와 구분한 임시 호스트가 격리 빌드의 메인 창과 Exit를 실행했다. 표시·최소화·트레이에서 실제 프로세스 종료, 지연 종료 중 Show 차단, 동일 PC 온라인 유지와 Show 재기동을 확인했다. 점유한 로컬 소켓은 종료 거절 후에도 메시지를 주고받았다. 잠금은 모의 응답, 게임·업데이트는 시험 상태로 확인했다. 실제 잠금, 설치된 게임·업데이터, Live Range 포커스·샷, 일반 런처 로그인과 휴대폰 실기는 남아 있다.
- **[비정상 종료](../../scripts/account-qr/shared-agent.mjs)** · 모의 런처가 수락 후 종료 코드 7로 끝났다. Agent는 명령을 `unknown / launcher_exit_unconfirmed`로 보고했다. 현재 상태는 `stopped`, 장비 정보는 `null`, PC는 온라인이었다. 트레이 응답과 파이프 단절도 성공으로 기록하지 않았다.

| 로컬 산출물 | SHA-256 |
| --- | --- |
| `target/debug/link-server.exe` | `A984B6F811BDCBEB45EFC372D80A21FA471537226111946F1340EB5DAD289793` |
| `target/exit-019-1/dist/UneekorLinkAgent.exe` 0.19.0 · .NET SDK 9.0.314, 서울용 설정 빌드만 수행 | `683261CB0FEF6CBEFAA9F7ED94F62F7CB5C64D6D73F748AEF56489AFA3C93ABD` |
| `target/pilot-e7508ded/Build/Debug/UneekorLauncher.dll` · 격리 Debug | `CB5FCF82BDA3749FEEFA3DB06493D0FFFE9FC284D8ADA4428EB438E18B4EC714` |
| `target/exit-019-1/uneekor-link-client-0.3.0.tgz` · 앱의 vendor 사본과 동일 | `DAC4B3DB46D1EA804D69E6D535675787C07C10F8764259B34B58118B2AFA5674` |
| `target/exit-019-1/Uneekor-Link-Mobile-019-1.zip` · 개발 명세 1.7.0-dev와 안내 18개 파일 대조 | `5D508B2D2862F110EBA617BED4F2DB5EA125C09CF04DE5204382575D78621F30` |

## 2차 제품별 라이선스와 실행 가능 여부

**판정 기준은 선택한 PC의 런처다.** WPF가 현재 로그인 세션, PC와 선택 장비에 적용되는 제품별 사용권을 확인한다. Link의 PC 등록 대수, 모바일 구독 화면, 네트워크 응답만으로 실행 권한을 부여하지 않는다.

[런처의 제품 검증 코드](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)에서 조회와 실제 실행이 같은 규칙을 쓰도록 분리한다. `PrepareStartupArguments`는 실행 인자를 저장하므로 목록 조회에 직접 사용하지 않는다. 한 번 조회한 라이선스 응답으로 제품별로 판정하고 실행 시점에 갱신한다. 조회 중 로그인 전환, 장비 연결 시도, 실행 인자 저장, 프로그램 시작은 하지 않는다.

| 제품 | 기존 런처 코드에서 확인한 검증 후보 | 추가로 대조할 항목 |
| --- | --- | --- |
| GameDay | 단품, Ultimate | 유효·만료, 장비 미선택, 게임 창 준비 |
| VIEW | 단품, Player·Pro·Champion·Ultimate | 단독 실행과 다른 게임의 동반 실행 구분 |
| Refine+ | 단품, Champion·Ultimate | Refine 통합 설치에서 실제 사용권과 실행 모드 구분 |
| AIMY | 단품, Champion·Ultimate, AI Trainer | 단독 실행 지원과 준비 신호, 리포트·개인 데이터 비노출 |

위 조합은 현재 `ValidateLicenseAndGetArgument`의 시험 입력이다. 최종 허용 여부는 런처의 실제 인증 결과로 결정한다. 구독 이름과 제품 매핑을 모바일이나 Link 서버에 복제하지 않는다.

| 판정 | 모바일 표시와 다음 행동 |
| --- | --- |
| 런처 종료·로그아웃 | ‘런처 열기’ 또는 ‘PC에서 로그인 필요’. 다른 계정의 이전 판정을 지운다. |
| 사용권 없음·만료 확인 | 해당 제품에 ‘라이선스 필요’를 표시한다. 만료를 구별할 근거가 있으면 ‘만료됨’을 표시한다. |
| 인증 서버 오류·응답 지연·증거 부족 | ‘확인할 수 없음’과 새로고침을 제공한다. 사용권 없음으로 기록하지 않는다. |
| 사용권 유효, 실행 조건 미충족 | 설치 필요, 필수 업데이트, 장비 선택·연결 필요, Windows 잠금, 타석 사용 중, 점유 미확인을 구분한다. |
| 이미 실행 중 또는 실행 준비 중 | 제품 상태를 표시하고 중복 시작을 막는다. 다른 제품 실행도 동시 사용 가능 여부를 검사한다. |
| 현재 권한과 실행 조건 충족 | 2차는 ‘실행 가능’으로 표시한다. 3차에서 검증한 제품에만 **Start**를 제공한다. |

PC 탭 진입·복귀, 대상 PC 변경, 수동 새로고침 때 조회한다. PC·요청자·런처 세션별로 구분하고 마지막 확인 시각을 표시한다. 계정·장비·설치·점유·권한 변경, 런처 종료, 연결 단절 또는 유효시간 경과 시 이전 실행 가능 표시를 즉시 무효화한다. 늦게 도착한 이전 조회가 새 상태를 덮어쓰지 않게 한다.

## 2차 구현과 격리 검증

**2026-12-17 · Windows x64 · 019 1차 작업본 기반**. 이전 Dev 화면(`src/components/settings/uneekor-link/index.tsx`)에서 PC 한 대는 화면 진입·복귀 시 조회한다. 여러 대면 사용자가 선택한 PC만 조회한다. 네 제품의 사용권과 실행 조건, 최근 확인 시각과 새로고침을 6개 언어로 제공한다. ‘실행 가능’ 표시는 조회 시점의 관찰값이다. 이 단계에서는 실행 버튼을 제공하지 않는다.

| 구간 | 구현과 관찰 기준 |
| --- | --- |
| [WPF 요청](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Software.cs) · [사용권 조회](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityQuery.cs) | 요청별 계정 대조값과 로컬 런처 오너가 일치할 때만 인증한다. 로그인 전환·토큰 갱신·장비 연결·설치·실행 인자 저장 없이 인증 응답 한 건으로 판정한다. [전용 HTTP 처리](../../../uneekor-launcher/UneekorLauncher/Network/WebApiNew.cs)는 인증·배포 버전 조회만 허용하며 요청 본문 기록과 연결 검사 중단을 피한다. 제한 시간은 8초다. |
| [공통 규칙](../../../uneekor-launcher/UneekorLauncher/Software/Availability/AvailabilityRules.cs) · [로컬 검사](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs) · [제품별 결과](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkSoftware.cs) | 기존 실행 경로의 공통·제품별 사용권 후보와 인증 함수를 공유한다. 설치 파일·버전·업데이트, 장비 연결·등록·보정, 화면·점유·실행 상태를 확인한다. 실행 판단에 필요한 정보가 없으면 ‘확인할 수 없음’으로 표시한다. |
| [Agent](../../windows/Agent/LauncherTarget.cs) · [서버](../../crates/server/src/software.rs) | 실행 중인 같은 WPF 인스턴스에만 전달한다. 명령 접수와 시작 허가 때 단말·PC 권한을 재검사한다. 제품 결과는 서버 연결의 메모리에 접수 후 최대 30초만 보관한다. 명령 단건 조회에서도 요청 계정과 단말·현재 승인 이력·런처 상태를 대조한다. DB 스키마 변경은 없다. |
| [SDK 0.4.0](../../packages/mobile-client/src/index.ts) · 이전 앱 `src/data/uneekor-link.ts` | `softwareStatus(deviceId, requestKey, controllerToken)`으로 요청하고 `command(id, controllerToken)`으로만 상세를 읽는다. 화면 이탈·PC 전환·권한 회수·오프라인·조건 변경·만료 시 결과를 지운다. 먼저 도착한 완료 이벤트를 처리하고 이전 조회의 늦은 응답은 폐기한다. |

**실기 대조 시 주의할 점**

- 통합 설치에서 Refine 권한만 확인되면 `refine_only`로 안내한다. AIMY 단품은 제품 검사에는 포함되지만 공통 실행 검사의 대상에서 빠져 있다. 공통 검사를 통과할 근거가 없으면 AIMY의 실행 가능 표시를 보류한다. 두 경우 모두 실제 런처와 담당자 대조가 필요하다.
- 유효한 사용권이 확인되지 않은 경우 만료와 미보유를 추정해 나누지 않는다. 인증 실패·시간 초과는 확인 불가로 처리한다. YT·EYEXOPROMAX의 보정은 기존 019 전달본에서 미확인이며 [수정한 작업본](#장비-상태-판정-수정)에서 스캔과 대조한다.
- 출시 전 실계정과 등록 장비에서 네 제품의 단품·구독·미보유·만료, 지역·채널별 버전 응답, 타석 사용 중 샷과 포커스 보존을 대조한다. 시험용 WPF에는 실사용 라이선스와 연결된 장비가 없었다.

### 2차 빌드와 시험 기록

- **코드 검사** · Rust 테스트 43건, 포맷·Clippy, 기본 모의 실행, SDK 타입 검사와 API 문서를 포함한 Node 테스트 117건을 통과했다. 런처 [판정 규칙 시험](../../../uneekor-launcher/tests/GameAvailability/Program.cs)은 모의 입력 97건, 이전 앱의 `tests/uneekor-link.cjs`는 15건을 통과했다. 앱 타입 검사와 변경 파일의 린트·포맷 검사도 통과했다. 격리 WPF Debug·Release 빌드는 경고가 남았으며 오류는 없었다.
- **[공유 PC 시험](../legacy.md#pc-공유-로컬-검증)** · 로컬 TLS와 모의 계정, 임시 DB에서 `--shared-pc`, `--shared-agent`, `--shared-wpf`를 사전 등록과 자동 등록으로 확인했다. 동일 키 재전송, PC 두 대와 재승인, v5의 조회 정보 미노출, SQLite와 Agent 실행 기록에서 제품 상세 제외, v4 재접속과 종료·재실행 회귀를 확인했다. [휴대폰 교체](../../scripts/account-qr/controllers.mjs)는 모의 OTP와 `--controllers --auto-setup`으로 검증했다. 교체 직후 폐기한 단말은 403, 새 단말은 기존 명령의 완료만 확인했다.
- **[WPF·WebView2](../legacy.md#pc-공유-wpf와-webview2-검증)** · 다른 계정의 Owner가 트레이 상태에서 조회하면 `account_mismatch`, 런처 계정과 일치하는 승인 Member는 최소화 상태에서 `device_not_configured`였다. 창 상태는 유지됐다. 로그아웃 후에는 이전 결과가 사라지고 `login_required`가 반환됐다.

| 로컬 산출물 | SHA-256 |
| --- | --- |
| `target/debug/link-server.exe` | `2D64BA2EF140221EB72C52D2485E4B7CF1953C2C06F0436AC8B9727380B8BE0C` |
| `target/software-019-2/dist/UneekorLinkAgent.exe` 0.19.1 · 서울 설정 빌드, 미설치 | `9B93956F6290C071FBDF3BAE0A60B82EF0D87112D436C068613F2AF50188DF7D` |
| `target/pilot-a4e2395d/Build/Debug/UneekorLauncher.dll` · 격리 Debug | `ACFF0F3D2BE3877822E0FB9DBFD91C1250B91D593C7B267BEEB5FA616F51C016` |
| `target/pilot-cef92093/Build/Release/UneekorLauncher.dll` · 격리 Release 빌드 | `EC6326E6A206D0B036708C31DD09D02B7311A3A265D62661EC029E08DDAA6EB1` |
| `target/software-019-2/uneekor-link-client-0.4.0.tgz` · 앱 vendor 사본과 동일 | `309108646BB5555B1B3E2D73D39BBC1C511276D1B4AE672B403574AD7939B5E4` |
| `target/software-019-2/Uneekor-Link-Mobile-019-2.zip` · 개발 명세 1.8.0-dev와 안내 18개 파일 대조 | `0DD091228464F755ECBA0F5F2B1B9E6725EED640D4A573B45DECD4CD58956734` |

## 3차 게임 실행

**[서울 v7 반영](#서울-v7-배포-결과)** · [앱의 요청·응답과 오류별 처리](../integration/mobile.md#게임-실행-v7-api), [시작 허가·결과 복구](../api/websocket.md#게임-실행-v7-프레임)를 네 제품에 적용했다. 등록된 Owner 단말로 제한한다. v4~v6에서는 실행할 수 없다.

1. 사용자가 선택한 PC와 제품을 표시한다. 런처가 꺼져 있으면 먼저 **Show**로 열고 준비된 뒤 목록을 갱신한다. 런처 열기·로그인·네트워크 복귀만으로 게임을 자동 시작하지 않는다.
2. 서버가 명령 접수와 시작 허가 직전에 제어 권한을 확인한다. Agent와 WPF는 종료·게임 시작과 PC에서 직접 시작하는 동작이 겹치지 않도록 처리한다. 대상이 이미 실행 중이면 기존 창을 확인하고 새 프로세스를 만들지 않는다.
3. WPF는 2차 판정을 다시 수행하고 실제 실행 직전에 대상·기한·계정·장비·점유 변경을 검사한다. 변경이 있으면 중단하고 목록을 갱신한다. 확인된 제품만 기존 `StartSoftware` 경로로 실행한다. 별도 동반 프로그램을 임의로 띄우지 않는다.
4. **접수 → 시작 중 → 실행 확인**을 구분한다. [기존 GameDay 관찰 방식](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Legacy.cs)을 참고해 제품별로 확인한다. 같은 세션의 대상 제품 창 또는 제품별 준비 신호를 확인해야 성공이다. 프로세스 생성만 확인되거나 응답이 끊겼으면 결과를 재조회하고 새 요청으로 자동 실행하지 않는다.

### 3차 구현과 격리 검증

2026-12-17 · Windows x64 · 아래 결과는 세 저장소의 현재 작업본에서 확인했다. 서울 019, 설치된 런처와 Agent, 기존 등록과 전달 ZIP은 유지했다.

- 이전 모바일 Dev 화면과 [SDK 0.5.0](../../packages/mobile-client/src/index.ts)은 v7 지원 PC에서 등록된 Owner에게만 실행 버튼을 표시한다. 선택한 PC와 제품을 재확인한다. 응답이 유실되면 기존 요청 키를 사용하고, ID가 있으면 해당 결과를 다시 읽는다.
- [서버](../../crates/server/src/software.rs)는 같은 단말·세션과 현재 런처의 유효한 조회 결과를 한 번만 사용한다. 접수 후 30초 이내에 유효한 사용권과 준비 상태를 확인한 제품만 허용한다. [시작 허가](../../crates/server/src/sockets.rs)는 조회 만료 시각을 넘기지 않는다.
- [Agent 0.19.2](../../windows/Agent/LauncherTarget.cs)는 조회한 WPF 인스턴스에 한 번만 요청한다. [WPF](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Game.cs)는 PC에서 직접 실행하거나 종료·업데이트하는 동작과 경합을 막고 계정·사용권·설치·장비와 점유 상태를 재검사한다. [관찰 코드](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkGameWindow.cs)가 Windows 세션, 설치 경로, 프로세스와 제품 창을 대조한다. 이미 시작한 제품은 관찰만 한다.

| 검증 | 확인 결과 |
| --- | --- |
| 코드·빌드 | Rust 45건, 포맷·Clippy·기본 모의 실행, Node 118건과 SDK 타입 검사, 모바일 Link 21건과 앱 타입·변경 파일 린트·포맷, WPF 판정 128건 통과. Agent Release와 WPF 격리 Debug·Release 빌드 성공. WPF 빌드 경고가 남았다. |
| 모바일 화면 모의 검사 | 6개 언어에서 제품별 버튼, 확인창의 PC·제품명, 취소 시 미전송, 확인 시 선택 제품 전달과 결과 문구를 대조했다. Member·v6·미등록 단말·조회 만료 시 실행 버튼이 숨겨졌다. |
| [모의 PC](../../scripts/account-qr/shared-pc.mjs) | 권한·계정·키 충돌, 오래된 조회와 허가 직전 조건 변경, 허가 뒤 단절·서버 재시작과 같은 ID의 결과 복구, v4~v6의 실행 기능 비노출 확인 |
| [Windows Agent](../../scripts/account-qr/shared-agent.mjs) | 격리 파이프로 모의 런처에 네 제품을 각각 한 번 전달했다. 재전송과 구버전 재연결을 확인했다. |
| [WPF와 WebView2](../../scripts/account-qr/shared-wpf.mjs) | 다른 계정의 네 제품 요청을 모두 거부하고 트레이 상태를 유지했다. 실제 게임을 실행하거나 실제 장비와 휴대폰으로 시험하지 않았다. |

[시험 절차](../../README.md#네-제품-원격-실행-검증)의 모의 계정 시험은 별도 서버에서 진행한다. 서울에서 실행 기능을 끌 때는 [v7 복구 절차](#서울-v7-배포-결과)를 따른다. 중단하려면 `LINK_GAME_START`를 제거하고 현재 호환 서버를 재시작한다. 기존 DB와 실행 기록을 보존하고 새 게임 명령이 노출되지 않는지 확인한다. 허가가 나간 명령은 새 키로 재요청하지 않는다.

| 로컬 산출물 | SHA-256 |
| --- | --- |
| `target/start-019-3/dist/UneekorLinkAgent.exe` 0.19.2 · Release | `618BD7288FBA46836866DAE2C8291A21AD89727CF403E24EF3FDB340B3164B79` |
| `target/start-019-3/uneekor-link-client-0.5.0.tgz` · 앱 vendor 사본과 동일 | `C6B1D041514D0B4C55A88B1A26C1747C7324461369426EAF4F26E3F05B158748` |

## 권한과 담당

[기존 PC 공유 정책](012-shared-pc.md)의 창 제어와 장비 조회는 유지한다. 1차 종료 권한은 Owner로 확정했다. 2차에서는 계정 귀속이 확인되는 경우에만 제품 정보를 제공한다.

| 동작 | Link Owner | 승인된 Member | 대기·회수·해제된 사용자 또는 단말 |
| --- | --- | --- | --- |
| 런처 종료 | 확인 후 허용 | 차단 | 차단 |
| 제품별 판정 | 런처 오너와 요청 계정 일치 시 허용 | 동일한 기준 적용 | 차단 |
| 게임 실행 | 격리 v7에서 본인 단말·사용권 재확인 후 허용 | 차단 | 차단 |

- **제품·라이선스 담당**은 제품별 계정·장비 귀속 기준을 확정한다. 계정 귀속 제품은 요청자와 런처 로그인 계정의 일치 여부를 신뢰할 수 있는 경로로 확인한다. 다른 계정의 사용권을 사용하거나 노출하지 않는다. 공용 사용이 명시적으로 허용된 제품만 해당 정책을 적용한다. 근거가 없으면 실행을 보류한다.
- **Link 담당**은 서버·클라이언트 계약, Agent·WPF 연동과 격리 시험을 맡는다. **모바일 담당**은 PC 탭, 확인 문구, 사유별 안내, 재접속과 실제 휴대폰 검수를 맡는다. 네 제품의 단독 실행·관찰 방식은 런처 담당과 대조한다.

## 통신과 호환성

**1차 구현** · [공유 서버](../../crates/server/src/sockets.rs)가 종료를 허용하면 Agent 업그레이드 응답에 `Link-Protocol: 5`를 보낸다. 이 헤더가 없으면 Agent는 [v4 명령 5개](../../crates/protocol/src/lib.rs)로 접속한다. [기본 서비스](../../deploy/shared/link-shared.service)는 창 제어로 제한하고 [서울 019 설정](../../deploy/shared/019-controls.conf)이 실계정 검증을 유지하면서 v5·v6도 허용한다.

- [HTTP](../api/openapi.yaml)는 `Link-Protocol: 5`, [앱 구독](../api/websocket.md)은 `?version=5`로 요청한다. 현재 런처를 식별할 수 있는 PC의 등록된 Owner 단말에만 `launcher.exit`를 노출한다. 구버전 앱에서는 종료 이력·제어 정보를 제외하고 새 상태·오류를 기존 결과로 변환한다.
- `launcher.control`은 `allow_launch`와 `installed`를 제공한다. `instance`는 Agent와 서버에서만 사용한다. WPF가 종료됐거나 상태를 알 수 없거나 대상이 바뀌면 이전 장비 표시를 지운다. [앱 요청·오류 처리](../integration/mobile.md#런처-종료와-다시-열기)를 따른다.
- 종료 기능을 중단할 때는 현재 호환 서버에 `LINK_WINDOW_CONTROLS_ONLY=1`을 설정하고 재시작한다. 격리 시험에서 두 등록 방식 모두 같은 Agent가 같은 PC ID로 v4에 재접속했다. 명령 5종 노출, 종료 거부, Show와 비허용 오류 변환을 확인했다. 신규 결과가 있는 DB와 실행 기록, 018의 최신 자격은 보존한다.

**2차 구현** · [v6 계약](../api/websocket.md#제품-조회와-개인정보)에 따라 Agent 0.19.1과 지원 서버가 `Link-Protocol: 6`을 주고받는다. v5 응답 또는 헤더가 없는 서버는 각각 v5·v4로 연결한다. 앱은 HTTP에 같은 버전 헤더를 보내고 `?version=6`으로 구독한다. 지원 PC의 `software.status`와 `launcher.control.software_revision`이 모두 있을 때만 [조회](../integration/mobile.md#이-pc의-소프트웨어)한다. 구독·명령 접수 응답에는 제품 상세를 포함하지 않는다.

**3차 구현** · `shared-pc` 서버에서 `LINK_GAME_START=1`을 설정하면 v7을 허용한다. `LINK_WINDOW_CONTROLS_ONLY=1`은 v4만 허용한다. [v2·v3 GameDay 시험](../archive/010-launcher-controls.md)은 기존 동작을 유지한다.

- [기존 명령 제출](../integration/mobile.md#명령-제출과-결과-확인)과 동일하게 `POST /shared/v1/commands`에 Bearer, `Client-Id`, `Link-Controller-Token`을 사용한다. 실행 명령은 `gameday.start`, `view.start`, `refine_plus.start`, `aimy.start`다. 제품별 고정 명령과 빈 `args`를 사용해 임의 경로·실행 인자를 받지 않는다.
- `Link-Protocol: 7`을 사용하는 [요청·접수 예시](../integration/mobile.md#요청과-접수-예시)와 [상태별 응답 예시](../integration/mobile.md#진행-상태와-결과-복구)를 사용한다. 같은 키로 다른 제품을 요청하면 거절한다.
- 조회 결과는 제품별로 `{"product":"gameday","license":"valid","state":"blocked","reason":"update_required"}`처럼 사용권과 실행 가능 상태를 분리한다. 본인 명령 단건 조회에서 유효한 단말과 현재 PC 권한을 재검사한 뒤에만 상세 결과를 제공한다. 일반 PC 목록과 구독에는 개인별 판정을 싣지 않는다. 라이선스 원문, 계정 ID, 장비 일련번호, 활성화 코드와 실행 인자를 Link 응답·로그에 남기지 않는다.
- [명령과 복구](../remote-control.md#명령과-복구)의 시작 기한 30초, 관찰 기한 90초, 요청 키와 실행 기록을 유지한다. 권한 회수 전후와 시작 허가 여부를 구분한다. 이미 허가한 명령의 결과가 불분명하면 `unknown`으로 두고 같은 ID의 결과만 복구한다.
- Agent는 `Link-Protocol: 6`과 `Link-Game-Start: 7`을 함께 보낸다. 앱은 첫 PC 목록 응답에 `Link-Protocol: 7`이 있을 때만 목록을 v7으로 다시 읽고 `?version=7`로 구독한다. [HTTP](../api/openapi.yaml)·[소켓](../api/websocket.md) 명세와 [연동 안내](../integration/README.md)를 참고한다.

## Pixel 제품 판정

**2026-12-18 · 서울 v7 · KST** · 기존 Owner로 등록된 Pixel 9 Pro의 Link QA 1.0.12(82)와 [020 모바일 작업본](020-pc-readiness.md#앱-재시작-후-명령-복구), Agent 0.19.2, 일반 WPF Debug 3.0.4.0을 사용했다. 런처 웹은 기존 작업 브랜치를 유지하고 `jm/link-test`의 `0cdab8cd5`를 별도 폴더에서 실행했다. 이 복사본에서만 Tailwind 탐색 범위를 웹 소스로 제한했다.

11:35:49 Pixel에서 **Show**를 한 번 눌러 닫혀 있던 런처를 열었다. 11:35:58 창 표시가 확인됐고 11:35:59 첫 자동 조회에서는 네 제품 모두 `License unknown`과 PC 로그인 안내가 나왔다. 추가 로그인 없이 PC 홈이 열렸다. PC에서 장비를 새로고침한 뒤 11:38:56과 63초 뒤인 11:39:59에 **Check software**를 눌렀다. 두 번 모두 네 제품의 사용권은 `Licensed`였고 [앱 재시작 후](020-pc-readiness.md#pixel-결과-복구)에도 같았다.

| 제품 | Pixel PC 탭 | PC 런처 홈 |
| --- | --- | --- |
| GameDay 2026.7.21 | Update required · 실행 버튼 없음 | Alpha · 지금 업데이트 · 시작 불가 |
| VIEW 2026.6.12 | Update required · 실행 버튼 없음 | Alpha · 지금 업데이트 · 시작 불가 |
| Refine+ | Update required · 실행 버튼 없음 | Alpha · 지금 업데이트 · 시작 불가 |
| AIMY | Ready · Start AIMY | 시작 가능 |

첫 수동 조회의 30초 유효 시간이 지나면 제품 판정과 AIMY 실행 버튼이 사라지고 마지막 **Show** 결과는 남았다. PC 장비 관리에는 EYE MINI CORE가 연결됨으로, Pixel에는 `Found on the network`로 표시됐다. 휴대폰의 네트워크 응답만으로 센서의 실제 연결·보정이나 타석 사용 가능 여부를 확정하지 않는다. 단품과 Ultimate 각각의 판정, 장비 분리, 제품 업데이트와 실제 게임 실행은 시험하지 않았다.

## 검수와 배포

| ID | 시험과 통과 기준 | 결과 |
| --- | --- | --- |
| R1 | 표시·최소화·트레이·이미 종료, 종료 취소와 중복 탭을 시험한다. 실제 종료된 경우에만 런처 상태가 바뀌며 같은 PC가 온라인이다. | 격리 통과. 취소·확인은 앱 로직 검사, 휴대폰 터치 검수 대기 |
| R2 | 종료 후 원격 열기 허용·비허용과 설치 파일 유실을 구분한다. 잠금·업데이트·게임·Live Range·점유 미확인 시 종료와 새 실행을 거부하고 포커스와 샷 수신을 보존한다. | 설정·파일·점유와 차단 분기 통과. 실제 잠금·게임·업데이트·샷 검수 대기 |
| R3 | 네 제품 각각 단품·구독·미보유·만료·통신 실패를 런처와 대조한다. 라이선스가 있어도 미설치·필수 업데이트·장비 미준비면 실행할 수 없다. | [장비 판정 모의 시험](#장비-상태-판정-수정) 통과. [Pixel 실계정](#pixel-제품-판정)에서 3종 업데이트 차단과 AIMY 실행 가능 확인. 사용권별 비교와 장비 분리 대기 |
| R4 | PC 두 대와 Owner·Member·다른 런처 계정으로 교차 확인한다. 조회만으로 PC에 변화가 없고 계정 전환·권한 회수·단말 교체 후 이전 결과와 권한을 쓸 수 없다. | 모의 PC·단말, 격리 WPF 계정 변경과 창 유지 통과. 실제 PC·휴대폰 검수 대기 |
| R5 | 실제 라이선스와 장비로 제품별 단독 실행을 확인한다. 실행 직전 만료·장비 변경, 이미 실행 중, 휴대폰 두 대와 PC의 동시 시작, 종료와 시작 경합에서 중복 실행이 없다. | 네 제품 모의 전달과 WPF 거절 검증 통과. GameDay 필수 업데이트로 실행 전. 네 제품 창 확인과 동시 시작 검수 대기 |
| R6 | 허가 전후 단절, 응답 유실, Agent·서버 재시작, 앱 복귀를 시험한다. 이전 요청이 재실행되지 않고 결과 미확인과 실패가 구분된다. | 격리 단절·재시작·중복 요청 통과. [Pixel에서 완료된 Show 복원](020-pc-readiness.md#pixel-결과-복구) 확인. 게임 실행 중 단절 대기 |
| R7 | 신·구 앱, Agent, WPF 조합에서 기존 명령 5종과 018 해제·교체를 회귀 검증한다. 복제 DB 이전과 신규 기능 중단 후에도 폐기한 자격이 복구되지 않는다. | 버전별 격리 회귀와 실제 배포 DB 복제본 이전·복구 통과. 실제 앱·PC 조합은 대기 |

1. **격리 검증** · [검증 가이드](../../.agents/skills/link-conventions/references/testing.md)와 [공유 PC 시험](../legacy.md#pc-공유-로컬-검증)에 따라 Rust·TypeScript·문서 검사, 모의 계정·Agent·WPF 시험을 차수별로 돌린다. 실제 휴대폰·Windows·런치모니터로 제품별 결과와 빌드 버전을 기록한다. 미검증 제품을 성공으로 집계하지 않는다.
2. **배포 후** · 실제 계정·시험 PC에서 종료와 다시 열기, 제품 판정을 대조한다. [018 이메일 OTP](018-unlink.md#인증-이메일과-발송-협의)는 실발송·알림과 복구 검증 전까지 사용하지 않는다. 3차는 게임별로 실제 창 또는 준비 신호가 확인돼야 한다.

## 서울 019 배포

2026-12-17 KST · Link `c0660fc`, WPF `f5c35d2`, 모바일 `3965824c` 기반의 미커밋 작업본이다. 기존 CloudFront·비공개 S3·서울 Lightsail을 사용했다. AWS 리소스 추가나 접근 IP·방화벽·인증 정책 변경은 없다.

1. **문서 선게시** · 서울 017 운영 중에는 OpenAPI `1.8.0-rc.1`로 배포 대기를 표시했다. 최종 게시 때까지 신규 기능을 운영 중으로 안내하지 않았다. [사이트 게시 절차](../api/README.md#기존-사이트-갱신)로 파일 18개만 교체했다.
2. **서버 준비** · `cargo zigbuild --locked --offline --release -p link-server --target x86_64-unknown-linux-musl --target-dir target/release-019/linux`로 생성했다. [전환 스크립트](../../deploy/shared/upgrade-019.sh)는 017 바이너리와 설정 지문, 기존 서비스, 주소와 계정 설정을 확인한다. 서울의 `/etc/link-shared/019`에서 사전 연습과 실제 적용을 분리했다. 전환 완료 후 재실행하지 않는다.
3. **백업과 이전** · 관리자 전용 `/root/link-shared-before-019-D1GHjc9b`는 연습, `/root/link-shared-before-019-nUGF2aJW`는 실제 전환 직전의 바이너리·서비스·프록시 설정과 인증 파일, `online.sqlite3` 및 중지 시점 `stopped.sqlite3`이다. 인증 자료와 DB는 서버 밖으로 반출하지 않았다. [복제 검사](../../deploy/shared/migration-019.py)에서 외부 통신을 차단하고 강제 실패와 트랜잭션 복구, 017 재개방, 정상 이전과 무결성·외래 키, 이전 후 017 거부, 최신 백업에서 019 v4·v6 재개방 및 새 ID 보존을 확인했다.
4. **전환** · 16:29:29에 `link-shared`가 019로 시작했다. `015-account.conf`를 유지하고 `019-controls.conf`로 창 제어 전용 제한과 모의 발송 환경 변수를 제거했다. [프록시](../../deploy/shared/routes.caddy)는 기존 공개 범위와 이전 경로 제한을 유지하면서 등록 해제·휴대폰 관련 메서드와 경로만 추가했다. `link-proxy` 재시작 후 기존 두 서비스도 정상이다. 실행 파일과 프로세스 지문이 일치하고 자동 재시작은 0회였다.
5. **기존 데이터** · 중지 시점과 대조해 설치 2건, 등록 PC 및 등록 이력 각 1건, 제어 단말 2건, 승인 Member 1명과 명령·요청 키 각 41건의 값, 소유권과 기존 자격 해시 보존을 확인했다. 기존 휴대폰은 본인 자격으로 `GET /shared/v1/controllers`를 호출한 뒤 등록 ID와 PC 목록을 다시 확인한다. 이전 단말의 `client_hash`는 최초 정상 인증 때 연결된다.
6. **문서 확정** · 서버 확인 후 [개발 문서](https://d22om9ns9k2910.cloudfront.net/)와 [Swagger](https://d22om9ns9k2910.cloudfront.net/http.html?op=sendCommand)를 1.8.0으로 게시했다. 최종 파일 목록 지문은 `1oGrayJ0JPWepm2CIuborCkChGAotnBKNyk2bNd4v14=`이다. S3 체크섬과 허용망 20개 URL의 200·보안 헤더·캐시 방지·본문을 대조했다. 외부망 20개와 HTTP·S3 원본 직접 접근은 403이었다. Chrome에서 1.8.0, 서울 019 지원 안내, 명령 경로·격리 전용 OTP·예정 API 구분과 Swagger 응답 표를 확인했다.

| 대상 | 검증 결과 |
| --- | --- |
| 서울 공개 HTTPS·WSS | `/shared/healthz` 204, 기존 PC Bearer·신규 대기 LinkSetup 조회 200, 잘못된 인증 및 비인증 명령·신규 요청 401, 내부 발급·비공개 경로 404. 앱 v4·v5·v6 연결 101 후 잘못된 인증은 데이터 없이 종료, 무자격 Agent는 401. 배포 후 등록 PC의 기존 Agent 하트비트 확인 |
| 서울 동일 바이너리의 격리 인스턴스 | 별도 DB, 모의 계정과 Agent로 인증·QR·구독, 신청 취소·승인·나가기·해제, v4·v5·v6 각 5·6·7종과 명령 왕복, 중복 처리, Member 종료 거절 및 제품 상세 보호 확인. 실행 4종은 409 또는 422로 거부했고 실행 프레임은 없었다. 실제 사용자 PC를 제어하지 않았다. |
| 휴대폰 | `otp_available=false`, 인증된 발급·확정도 `503 otp_unavailable`. 서울에 모의 발송기를 연결하지 않았다. OTP 교체·해제는 로컬 시험에 한정한다. |
| 로컬 | Rust 43건, 문서·AWS 게시 검사 23건, 실계정 검증 도구 테스트 8건과 모바일 Link·장비 테스트 20건 통과. `--auto-setup`으로 공유 PC·Agent·WPF와 로컬 모의 발송 회귀 시험 통과 |
| 남은 실기 | 실제 휴대폰과 서울 앱 세션으로 신규·기존 PC 조합, 실제 장비·라이선스·게임·잠금·업데이트·Live Range와 샷 보호 대조 |

**복구 기준** · 017 바이너리 SHA-256은 `fff98bbb49ddfc579743617ed8e21e8757ab1197aa6452379d297536e7b4008b`, 019는 `e13f7f23e34f81afe7fef501d031f7b4e51c1c38bb3b38559c57cf0909c8d862`이다. 문제가 생기면 최신 DB를 백업하고 호환 019 바이너리를 유지한다. `019-controls.conf`를 서비스 설정 밖에 보관하고 systemd 설정 재로드·재시작으로 기본 `LINK_WINDOW_CONTROLS_ONLY=1`을 적용해 5종을 재검증한다. 필요하면 이전 프록시 설정으로 신규 해제·휴대폰 경로를 닫는다. 기존 권한 경로를 같이 쓰는 `withdraw`·`leave`는 별도 대응이 필요하다. 앱 메뉴와 문서도 동기화한다. 이전 DB로 덮어쓰거나 017 서버를 연결해 해제한 권한을 살리지 않는다.

## 전달 파일

서울 검증 후 [Agent 빌드 절차](../../README.md#agent-빌드와-점검)로 .NET SDK 9.0.314, Windows x64, 자체 포함 단일 Release를 새로 만들었다. 최종 파일은 `C:\work\uneekor-link\target\release-019` 아래에 있다. ZIP 두 개를 다시 열어 내부 파일과 해시를 대조했다.

| 파일 | 내용 | SHA-256 |
| --- | --- | --- |
| `dist/UneekorLinkAgent.exe` | 0.19.1.0 · 71,695,333바이트 · 서울 설정 | `9B93956F6290C071FBDF3BAE0A60B82EF0D87112D436C068613F2AF50188DF7D` |
| `Uneekor-Link-Windows-019.zip` | Agent, WPF Debug, 설치 안내, 기능 목록, 오프라인 문서, 내부 해시 | `00A2A48ECCDFD3729366D1693A21231124DA258A7C093E5CFE52A5193267783C` |
| `Uneekor-Link-Mobile-019.zip` | 오프라인 문서 18개와 `FEATURES.txt` | `CB263296B528A7723B96561D180C9DDF06DB9CB55815F759D43097CE1C86A570` |
| Windows ZIP의 `launcher/UneekorLauncher.dll` | 키 제외 WPF Debug · `target/pilot-44593faa/Build/Debug` | `E4789B88ACADDDD1714E82785776C50F2EB15BDA6B9E68B0BAF42EB48ED670EB` |

- **Agent 0.19.1**은 제품 조회와 종료를 지원한다. `VerifySetup`의 런처 탐색, 신규 설치, 재설치, 경로 복구·키 유지와 서버 변경을 임시 프로필에서 확인했다. 서울 기본 프로필의 `--check`는 0이었다. 별도 LinkSharedTrial의 과거 개발용 실행 파일은 `--check` 분기가 없어 같은 프로필에서 1을 반환했다. 서울 설치용 017에서도 이 별도 실행 파일 경로는 점검 대상이 아니어서 2였다. 해당 자격은 기존 방식으로 HTTP 200을 확인했다. 기본 설치로 옮기거나 기존 키를 변경하지 않았다.
- **WPF 호환성** · Agent가 런처의 인스턴스와 `software_revision`을 받아야 제품 조회가 가능하다. 검증 당시 관리 PC에서 실행 중이던 `uneekor-launcher/Build/Debug` 3.0.4 DLL에는 `CheckSoftwareForLink`·`SoftwareRevisionAsync`·`CheckExitForLink`가 없었다. 전달 DLL에는 모두 있다. 기존 Link 지원 WPF에서 Agent만 교체하면 등록 유지·해제 후 재등록과 기존 5종을 사용할 수 있다. 이번 소스로 빌드한 WPF가 이미 있으면 EXE만 교체해도 새 두 명령을 지원한다.
- **WPF 검증** · `Build.ps1 -Configuration Debug -SharedPc` 산출물로 제품 판정 97건과 격리 WebView2의 QR 신청·승인·재등록, 창·트레이 정상 종료와 Show, 제품 조회를 확인했다. 일반 런처·기존 Agent 실행 파일은 교체하지 않았다. ZIP은 [별도 런처 웹 개발 환경](../../README.md#일반-debug와-실제-앱), .NET 8 Desktop x64·런타임 x86과 WebView2가 필요하다. 키·웹 정적 빌드와 선택 장비용 `Valkyrie_LM.dll`은 포함하지 않는다. 자세한 준비 사항은 `START.txt`를 따른다.
