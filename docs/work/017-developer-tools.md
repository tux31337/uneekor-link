# 017 개발자 관리 도구와 최초 설정 자동화

**2026-12-17 · 서울 017 서버 배포 완료 · 새 PC와 실제 휴대폰 검수 대기**

[016 결과](#016-개발자-배포와-문서) · [제품 요구사항](../remote-control.md#기기-등록과-제어-권한) · [현재 인계](../handoff.md)

## 설치와 첫 등록

신규 PC는 [설치 화면](../../windows/Agent/SeoulSetup.cs)에서 런처를 선택한다. [후보 탐색](../../windows/Agent/LauncherDiscovery.cs)은 설정·프로세스·레지스트리·고정 드라이브의 알려진 위치와 인접 개발 빌드를 확인한다. 같은 경로는 한 번 표시하고 런처 DLL의 메타데이터를 읽어 Link 통신 지원을 확인한다. 런처 코드를 실행하지 않는다. 직접 폴더를 선택할 수도 있다.

- [설치 처리](../../windows/Agent/AgentInstall.cs)가 사용자 폴더에 실행 파일을 복사하고 경로를 저장한다. 같은 설정의 0.17 Agent만 종료를 요청해 다시 시작한다. 서버가 같으면 키와 명령 기록을 유지한다. 설정 원본과 인증 파일이 다른 서버에 묶였다면 사용자 확인 후 함께 백업한다. 인증 손실이나 서버 오류를 새 설치로 처리하지 않는다.
- [PC 키](../../windows/Agent/PcCredential.cs)는 32바이트 난수를 만들고 사용자·서버별 DPAPI로 저장한다. 등록을 기다리는 동안에만 네 가지 PC HTTP 요청에 `Authorization: LinkSetup <pc_key>`를 사용한다. [서버](../../crates/server/src/shared_pc.rs)는 새 PC의 키 해시를 QR의 5분 수명 동안 메모리에서만 다룬다. 전체 256건 중 신규 설치에는 최대 128건을 허용한다. 내부 발급 경로는 계속 비공개다.
- QR 발급·취소와 신청자 확인은 런처에서만 진행한다. 앱의 로그인과 신청자를 재확인하고 [설치·Owner·제어 단말을 함께 저장](../../crates/server/src/store/shared.rs)한다. 승인 응답을 잃어도 같은 키로 상태를 다시 읽으면 복구된다. 등록된 ID를 확인한 뒤 동일한 키로 Bearer와 명령 소켓을 사용한다. 미등록 Bearer는 401이고 이미 등록된 PC의 LinkSetup QR 재발급은 409다. 기존 DB 스키마와 모바일 계약은 유지된다.

### 검증과 전환

| 로컬 산출물 | SHA-256 |
| --- | --- |
| `target/agent-017/dist/UneekorLinkAgent.exe` | `5a988361712d5f78a6aaed589f7ec600603abd7a97d6f73ee22e893ec797d669` |
| `target/agent-017/linux/x86_64-unknown-linux-musl/release/link-server` | `fff98bbb49ddfc579743617ed8e21e8757ab1197aa6452379d297536e7b4008b` |

서버는 `cargo zigbuild --locked --release -p link-server --target x86_64-unknown-linux-musl --target-dir target/agent-017/linux`로 교차 빌드했다. Linux 실행 파일은 형식과 해시를 확인했다. 통합 검증에서는 같은 소스의 Windows 서버를 사용했다.

1. [빌드 안내](../../README.md#agent-빌드와-점검)에 따라 Windows x64 단일 파일 0.17.0을 생성했다. Rust 형식 검사와 워크스페이스 테스트 26건, 기본 모의 통합, API 문서·AWS 구성 검사 19건이 통과했다.
2. 아래 [격리 설치 검사](../../windows/VerifySetup/Program.cs)로 임시 사용자 폴더에서 중복·누락·네트워크 경로 제외, 최초 설치와 실행 중 재설치, 동일 키 유지, 런처 경로 복구, 비활성 설정 복원, 키 누락 거부와 다른 서버 설정 백업을 확인했다. 재시작은 명령을 받지 않는 시험 프로세스다. 실제 Windows 설치 창에서는 3.0.4와 2.3.4의 표시, 지원 버전 우선 선택과 취소를 확인했다.

```powershell
dotnet publish windows/VerifySetup/VerifySetup.csproj -c Release -p:SeoulRelease=true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true --artifacts-path target/agent-017/verification -o target/agent-017/verify
.\target\agent-017\verify\VerifySetup.exe
.\target\agent-017\verify\VerifySetup.exe --ui
```

3. [로컬 환경 준비](../legacy.md#pc-공유-로컬-검증) 후 `node scripts/smoke-account.mjs --shared-pc`와 `node scripts/smoke-account.mjs --shared-agent`를 각각 기본값과 `--auto-setup` 추가로 확인했다. 모의 로그인에서 첫 승인 전 접근 거절, QR 취소, 승인 경합, 응답 유실 후 재접속, 기존 발급 방식, Member 권한 회수와 모의 명령 5종이 통과했다.

### 서울 배포와 복구

2026-12-17 11:35:33 KST에 서울 Lightsail의 `link-shared`만 017로 전환했다. 전용 AWS 계정과 인스턴스, SSH 호스트 키, 관리망과 기존 방화벽, TLS 인증서, 서비스 설정과 실행 중인 015 해시를 대조했다. 기존 Windows PC의 인증 조회가 200이었고 활성 QR과 신청은 없었다.

1. 서울 호스트의 분리된 네트워크와 임시 SQLite에서 위 Linux 실행 파일을 검증했다. 모의 계정으로 기존 PC 인증, QR 신청, 승인 전 거절, 첫 Owner 승인 및 중복 승인 거절, 서버 재시작 후 동일 PC ID 복구를 확인했다. 실제 계정과 운영 DB를 사용하지 않았다.
2. [전환 스크립트](../../deploy/shared/upgrade-017.sh)가 기존 바이너리, 서비스 설정과 SQLite 온라인 백업을 root 전용 `/root/link-shared-before-017-fWxcB7Vv`에 보관했다. `/usr/local/lib/link-shared/link-server-account`를 교체한 뒤 실제 프로세스의 SHA-256과 017 지문이 일치했다. 서비스는 자동 시작 및 실행 상태이며 실패 재시작은 0회였다. 프록시, 루트 서비스와 파일럿은 재시작하지 않았다.
3. 공개 HTTPS에서 신규 임시 키로 상태 조회와 QR 발급·취소를 확인했다. 취소된 QR의 재취소는 404, 미승인 키의 Bearer 접근은 401이었다. 기존 PC 인증은 200, 공유 상태 확인은 204, 인증 없는 기기 목록은 401, 내부 발급 경로는 404였다. 관리망 밖에서 루트와 파일럿은 403을 유지했다. 공개 DB 7개 테이블이 백업과 같고 두 DB 무결성 검사를 통과했다. 설치 1건, PC·단말·권한·명령·요청 키·등록은 0건이었다.
4. 0.17.0 단일 EXE의 읽기 전용 진단을 임시 Windows 프로필에서 실행했다. 서울 서버가 첫 등록 대기 키를 받아들였고 같은 키를 승인 전에 일반 Bearer로 보내면 거절했다. 임시 프로필과 서버의 업로드 폴더를 정리했다.
5. [실계정 검증 도구](../../scripts/real-015/seoul.mjs)로 017 실행 파일과 기존 계정 설정을 대조했다. 실계정 검증 도구와 문서·AWS 구성 검사 27건이 통과했다. 공개 PC의 Owner 신청, 실제 휴대폰과 새 PC 실기, Windows 프로필 교체와 CloudFront 문서 게시는 진행하지 않았다.

장애 시 서울 호스트에서 `sudo -n bash /etc/link-shared/017/upgrade-017.sh 015`로 기존 실계정 실행 파일만 복귀시킨다. 실행 중인 QR은 재발급이 필요하다. 승인 완료 PC는 Bearer를 유지하며 미승인 PC는 017 복구 후 재개한다. DB와 인증 파일을 초기화하지 않는다. 이 스크립트의 017 전환은 최초 배포 당시 DB 건수를 확인하므로 실등록 후 재배포 시에는 상태를 먼저 점검한다. 실서버 롤백은 수행하지 않았다.

### 모바일 개발 인계 점검

2026-12-17 11:41~11:52 KST. 모바일 담당자는 [회사 로그인으로 HTTP와 WebSocket을 직접 연동](../integration/mobile.md)한다. PC 등록 전에도 두 연결을 검증할 수 있다. [런처 웹은 Git에서 받아 개발 서버로 실행](../../README.md#일반-debug와-실제-앱)한다.

- **전달 파일** · 작업 폴더의 `UneekorLinkAgent.exe`는 위 0.17.0 해시와 일치했다. `uneekor-launcher.zip`의 `Build/Debug/UneekorLauncher.dll`은 로컬 일반 Debug와 동일했다. SHA-256은 `f970f84664468090428c2931be3636576e5d506e1e01814c89dee814fc666be2`다. ZIP 안의 기존 정적 웹에는 Link 경로가 없다. 런처 웹 작업본의 `localhost:3004/settings/link/`는 200이고, 화면과 브리지 코드가 로드됐다.
- **소스 공유 범위** · 점검 시 런처 웹 `jm/3.1`의 Link 변경분은 미커밋 상태였다. 기존 파일과 함께 `src/app/(signed-in)/settings/link/`, `src/features/uneekor-link/`와 `src/queries/settings/native/link-settings*.ts`도 포함해야 한다. 이 PC의 모바일 개발 메뉴와 클라이언트 0.2.0은 별도 로컬 작업본이다. 직접 연동은 이 앱 코드 없이 가능하다.
- **서울** · 인증서 검증, 상태 확인 204, 미인증 목록 401, 앱 WSS 업그레이드 101을 확인했다. 구독하지 않으면 데이터 없이 5초 후 종료됐다. 전달 EXE의 기본 프로필 `--check`는 0이었다. 실행 중인 일반 Debug의 창 파이프는 기존 `LinkSharedTrial` 프로필에 있고, 기본 `LinkAgent`는 첫 등록 대기 상태였다. 둘 다 변경하지 않았다.
- **격리 검증** · 모의 계정과 임시 DB에서 [공유 PC](../../scripts/account-qr/shared-pc.mjs)와 [Windows Agent](../../scripts/account-qr/shared-agent.mjs)의 자동 등록 시험이 통과했다. [WPF 검사](../../scripts/account-qr/shared-wpf.mjs)의 임시 사본에서 ZIP의 DLL, [실제 웹 설정 컴포넌트](../../scripts/account-qr/shared-web.mjs), 017 로컬 Debug Agent와 [승인 대기 키 생성](../../windows/Verify/Program.cs)을 조합했다. 첫 HTTP 200과 WSS의 빈 배열 3개, QR 발급·취소·재발급, Owner 승인, Member 거절·승인·회수, 서버 재시작과 명령 5종의 HTTP·WSS 결과 일치를 확인했다. 장비 조회는 `device_not_configured`였다. 기존 런처를 유지해 종료 후 원격 시작은 이번 검사에서 제외했다.
- **개발 문서** · 모바일 앱 Link 테스트 10건, 런처 웹 관련 테스트 62건과 앱·클라이언트 타입 검사를 통과했다. CloudFront의 모바일 가이드와 명세에서 앱 요청 6개와 WSS 경로를 확인했다. 017 설치 절차를 담은 로컬 문서 ZIP은 `START.txt`와 [문서 빌드](../../scripts/api-docs/build.mjs) 파일 18개로 구성했다. 사이트 변경이나 외부 전송은 하지 않았다.

서울에서 실제 휴대폰으로 로그인하거나 첫 Owner를 등록하지 않았다. 새 PC에서 일반 런처의 초기 검사와 로그인, 휴대폰 등록 및 제어, 재설치 후 동일 ID 유지와 [실기 검수](../archive/015-real-launcher.md#이후-휴대폰-검수)가 남아 있다.

## Link 연결 해제 우선순위 제안

**2026-12-17** · [018 연결 해제와 재등록](018-unlink.md)을 먼저 진행한다. 본인 신청 취소와 나가기, Owner의 PC 등록 해제, 휴대폰 해제·교체 순이다. 구현 단위와 통과 기준은 018에서 관리한다.

**확인 결과** · [권한 처리](../../crates/server/src/store/shared.rs)와 [공유 PC 통합 시험](../../scripts/account-qr/shared-pc.mjs), 모바일 개발 앱의 권한 판단 테스트를 대조했다. 격리 환경에서 Owner가 회수한 뒤 Member 목록에서 해당 PC와 이력이 사라지고, 같은 요청 키의 재전송이 거절되며, 재승인해도 이전 허가 대기 명령이 시작되지 않았다. 공개 서버 등록은 변경하지 않았다.

## 런처 연동 구조 제안

**2026-12-18 순서 변경** · [019 런처 연동 분리](019-launcher-refactor.md)를 마치고 [023 Agent 독립 빌드](#빌드와-기존-설치-호환성)를 먼저 진행했다. [월요일 검수본](019-qa-prep.md)은 변경 전 Agent 0.19.2를 사용한다.

**2026-12-19 · 담당 범위 정정** · 12월 17일의 통합 관리 제안은 [Link Agent 단독 배포](023-auto-update.md)로 변경했다. 아래 내용은 프로젝트 간 연동 지점이다. 각 프로젝트가 자신의 구현과 배포를 맡는다.

### 한곳에서 관리할 기능

Windows용 Link 공통 코드의 원본은 `uneekor-link`에서 관리한다. 기존 Agent와 사용자별 Named Pipe를 유지한다. 런처에서는 기존 `RemoteLink`를 통해 Link 전용 폴더에 진입한다. 아래 폴더와 패키지 구성은 제안이다.

| 위치 | 책임 | 변경 예시 |
| --- | --- | --- |
| `uneekor-link/crates` | 서버의 PC 등록, Owner·Member 권한, 명령과 결과 저장, 모바일 API | 승인 정책, 명령 조회 조건 |
| `uneekor-link/windows/Agent` | PC 키, QR 발급·승인 요청, HTTPS·WSS, 재접속, 명령 중복 방지, 종료된 런처 시작 | 서버 주소, 재시도 간격, 명령 복구 |
| [`uneekor-link/windows/Shared`](../../windows/Shared) | Agent와 WPF가 함께 쓰는 로컬 메시지, Named Pipe 통신과 상대 프로세스 확인 | 로컬 요청·결과 형식과 호환성 |
| `uneekor-launcher/UneekorLauncher/Link` | 기존 `LinkSession`을 진입점으로 사용한다. 설정 요청 검증, 화면 이탈 처리, 실제 창 조작과 장비 관찰을 기능별 파일에 둔다. | 새 창 동작, 장비별 관찰 방식 |
| `uneekor-launcher-web/src/features/uneekor-link` | **설정 → Uneekor Link** 한 화면에서 PC 이름과 연결 상태, Owner, QR 생성·취소와 신청자 승인을 처리한다. | 등록 안내 문구, 만료 표시, 오류 후 다시 시도 |

서버 주소나 Agent 재시도 정책을 바꿀 때 WPF와 런처 웹은 그대로 둔다. QR 안내 문구를 바꿀 때는 웹 기능 폴더에서 끝낸다. 새 장비를 지원할 때는 런처의 기존 관찰값을 먼저 쓰고, 필요한 값이 없을 때만 장비 모듈에 읽기 기능을 추가한다.

### 런처 본체와 연결할 세 가지 역할

1. **실행과 계정 변경** · 창 생성·종료, 계정 변경·로그아웃, 화면 이탈 이벤트를 Link에 전달한다. 계정이 바뀌면 미완료 QR을 폐기하고 이전 응답을 무시한다. 확정된 PC 등록과 Agent 연결은 유지한다.
2. **설정 화면** · 메뉴·경로 등록과 기존 `advanced / linkSettings` 전달을 유지한다. [WebView 처리](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)의 상세 로직을 Link 폴더로 옮긴다. 요청 출처, 현재 페이지, 계정과 화면 ID 확인을 유지하고 QR과 자격은 공통 로그에 남기지 않는다.
3. **창과 장비** · [실제 창 처리](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/MainWindow.Controls.cs)에서 WPF UI 스레드, 창 노출과 포커스, 잠금·점유·실행 기한을 확인한다. 센서는 런처가 수집한 연결 정보를 사용한다. 상태 조회는 창을 올리거나 센서를 다시 열지 않는다.

메인 창과 WebView의 기존 `partial` 클래스를 활용해 Link 전용 구현을 같은 폴더로 모은다. 기존 로그인·종료 순서와 장비 상태를 얻는 지점에는 짧은 호출을 남긴다. Agent가 없거나 응답하지 않아도 일반 로그인·설정·창 조작·샷 수신은 계속 동작해야 한다.

### 빌드와 기존 설치 호환성

**023 1차 · 2026-12-18 · 독립 빌드 성공, 미배포**

- [Agent 프로젝트](../../windows/Agent/UneekorLinkAgent.csproj)에서 형제 런처 소스 8개에 대한 의존을 제거했다. [서버 연결](../../windows/Agent/LinkClient.cs)과 [명령 기록](../../windows/Agent/Journal.cs)은 Agent가 맡는다. 매 연결마다 v4~v7을 협상하고 장비 식별과 실제 시작은 WPF에 맡긴다. 런처 계정으로 서버에 직접 접속하는 이전 시험 코드는 Agent에 포함하지 않는다.
- [파이프](../../windows/Shared/AgentPipe.cs), [요청·결과](../../windows/Shared/Messages.cs)와 [세션·점유 확인](../../windows/Shared/WindowsSession.cs)의 원본은 Link에서 관리한다. WPF는 현재의 소스 사본을 고정해 [017 설치 탐색](../../windows/Agent/LauncherDiscovery.cs)이 찾는 `UneekorLauncher.Link.AgentPipe` 타입을 런처 DLL에 그대로 둔다. 패키지 전환은 별도 과제다. 파이프의 명령 번호가 바뀌면 기존 설치가 잘못된 동작을 실행할 수 있으므로 순서를 유지한다.
- **교차 검사** · 두 저장소가 있을 때 `python scripts/wpf-pilot/check_shared.py`로 공통 코드와 명령·메시지 형식을 대조한다. 차이가 있으면 두 구현과 구버전 호환성을 확인한 뒤 대응한다. [모의 런처](../../windows/Verify/VerifyShared.csproj)는 기존 WPF 소스를 사용하고 [창 시험](../../windows/VerifyWpf/Program.cs)은 격리한 런처 DLL을 읽는다. 두 검사는 Agent 단독 빌드와 분리했다.
- **검증** · `windows/Agent`, `windows/Shared`와 `windows/VerifySetup`의 소스와 프로젝트만 복사한 폴더에서 Debug와 시험용 Release, 서울용 단일 파일을 빌드했다. [임시 설치 검사](../../windows/VerifySetup/Program.cs)는 v4~v7 협상, 이전 기록의 재전송·중복 차단, 중단된 게임의 재시작 방지, 권한 정보 제외와 재설치 후 키 유지·경로 복구를 통과했다. `VerifySetup.exe --launcher <격리 출력 폴더>`에서 5단계와 월요일 WPF 모두 지원 대상으로 한 번씩 탐색됐다.
- **교차 결과** · 새 시험 Agent는 5단계 WPF 일반 등록과 월요일 WPF 자동 등록에서 QR 승인·취소, 계정 전환, WebView2 화면 전환, 재접속과 동일 명령 복구를 통과했다. 기존 시험 Agent도 월요일 WPF와 두 등록 방식을 통과했다. [모의 런처 시험](../../scripts/account-qr/shared-agent.mjs)에서는 네 제품 각 1회 실행, 승인 응답 유실 복구와 같은 등록의 v4 재접속을 확인했다. `target/qa-023/dist`의 서울용 단일 파일(`F4493EAC…81DC`)은 빌드만 하고 설치하거나 배포하지 않았다.
- **복구** · [월요일 검수본](019-qa-prep.md)의 기존 Agent 조합을 유지한다. 시험 결과가 다르면 해당 조합으로 재현한다. 기존 PC 키, PC ID, 명령 기록, 사용자별 파이프와 [모바일 계약](../integration/mobile.md)은 유지한다. 당시 새 PC 실설치와 같은 PC ID 유지, 패키지 전달과 자동 업데이트는 미검증이었다. 이후 [Windows 격리 교체](023-agent-deployments.md)를 확인했다.

## 개발자 지원 우선순위 제안

**2026-12-18 우선순위 변경** · [023 관리자 페이지 1차](023-link-admin.md#1차-검증표)는 개발자 전달본에 앞서 로컬 검증을 마쳤다. 격리 시험에는 [018](018-unlink.md#서울-019-반영-결과)의 기존 권한·등록 동작을 사용한다. 모바일 담당자는 [첫 조회와 구독](../integration/mobile.md)을 바로 진행할 수 있다.

### 작업 순서와 완료 기준

| 순서 | Link에서 제공할 것 | 개발자가 직접 확인할 결과 |
| --- | --- | --- |
| 1. 빌드 분리 | [Agent 독립 빌드 완료](#빌드와-기존-설치-호환성), 실제 설치 검수 대기 | Link 저장소만으로 Agent를 빌드하고 기존 연동 대상으로 설치 탐색, QR 승인·취소, 계정 전환, v4~v7 명령과 재설치 후 동일 PC ID를 확인한다. |
| 2. 관리자 페이지 1차 | [명령 추적과 등록 관계 조회](023-link-admin.md#1차-화면-동작)와 [서울 개발용 관리자 웹 배포](023-admin-web.md#서울-개발용-로그인-정책-배포) 완료 | 접수 전 거절부터 단절 후 복구까지 검색하고 같은 이름의 PC와 요청한 단말을 구분한다. |
| 3. 관리자 페이지 2차 | [선택적 등록 초기화](023-link-admin.md#2차-등록-초기화)의 영향 범위와 변경 결과를 확인한다. | 내 시험을 초기화하고 다시 등록해도 다른 개발자와 서울의 등록은 유지된다. |
| 4. 관리자 페이지 3차 | 운영 상태를 확인하고 [가상 PC](#가상-pc-시험-범위)와 시험용 앱에서 QR 승인·취소, 오프라인·재접속, 잠금·점유, 장비 해제와 응답 지연을 재현한다. | 창·장비 명령 5종의 HTTP와 구독 결과를 대조한다. 두 번째 시험 계정으로 Member 회수 후 차단과 같은 요청 키 재전송 시 단일 실행을 확인한다. |
| 5. [Link Agent 자동 업데이트·롤백](023-auto-update.md) | 임시 Windows 프로필에서 [DEV 게시·QA 지정과 복구](023-agent-deployments.md#계약과-검증-근거), [서버 재시작 후 B 확정 전 명령 차단](023-auto-update.md#서버-재시작-후-b-확정-전-명령-접수)까지 검증했다. | 사내 서명과 관리망을 준비하고 [실제 PC에서 중단·재개](023-auto-update.md#다음-작업)를 검수한다. |
| 후속 · Link 개발자 전달본 | [설치와 적용 조건](023-auto-update.md#검토할-결정)을 검토하고 Link 설치 프로그램을 준비한다. | 한 번 설치한 뒤 Agent만 자동으로 갱신·복구하고 PC 등록과 명령 기록을 유지한다. |

### 가상 PC 시험 범위

[기존 모의 실행기](../../crates/windows-agent/src/lib.rs)는 [v1 열기](../../crates/protocol/src/lib.rs)만 지원한다. [공유 PC 시험](../../scripts/account-qr/shared-pc.mjs)의 017 등록과 v4 명령 왕복을 재사용한다. **2026-12-19 · [가상 PC 한 대의 등록과 열기](023-link-admin.md#3차-가상-pc-등록과-열기)**에서 모의 앱의 QR 신청·취소와 PC 승인, 열기 한 건의 결과 대조와 동일 키 재전송, 내 시험 초기화와 재등록을 Windows에서 검증했다.

[가상 PC 오프라인과 재접속](023-link-admin.md#가상-pc-오프라인과-재접속)에서 새 키의 거절과 기존 키의 결과 복구, 재접속 후 단일 실행을 확인했다. [v4 창 제어와 상태 조회](023-link-admin.md#가상-pc-v4-창-제어와-상태-조회)에서는 [가상 Agent](../../scripts/account-qr/virtual-pc.mjs)가 명령 ID별로 실행을 기록한다. Windows에서 열기·최소화·최대화·창 상태·장비 상태 5종의 HTTP와 구독 결과를 대조했다.

[잠금과 점유](023-link-admin.md#가상-pc-잠금과-점유) 중에는 창 제어가 실패하고 현재 창이 유지됐다. 해제 후 같은 키로 원래 실패를 조회하고 새 키로 제어했다. [모의 장비 해제와 재연결](023-link-admin.md#가상-pc-장비-해제와-재연결) 중에는 PC가 온라인을 유지했다. 재연결 후 같은 키로 해제 당시의 결과와 관찰 시각을 확인하고 새 키로 연결 상태를 조회했다.

[모의 Agent 응답 지연](023-link-admin.md#가상-pc-응답-지연)은 실행 후 10초 동안 결과 보고를 미룬다. 같은 키로 두 번 재전송해도 실행은 한 번이며 HTTP와 구독의 최종 결과와 최초 관찰 시각이 일치했다.

[두 번째 시험 계정의 Member 승인과 회수](023-link-admin.md#가상-pc-member-승인과-회수)를 Windows에서 확인했다. 승인 전 차단과 거절 후 재신청, 승인 후 열기 한 번과 동일 키 재전송, 회수 후 기존 구독에서 PC와 명령 제거 및 HTTP 404를 확인했다. Owner의 최소화는 성공했다. 두 계정의 모의 휴대폰 자격을 교체해도 세 번째 계정의 PC와 휴대폰은 유지됐다.

첫 시험은 계정당 제어 단말 한 대로 시작한다. [휴대폰 추가·교체](018-unlink.md#3차-휴대폰-해제와-교체)는 별도 시험한다. 시험용 서버 주소와 DB, 앱의 제어 자격 저장 위치를 서울 실기 환경과 분리한다. 초기화는 본인 시험의 임시 데이터와 연결만 폐기한다. 다른 개발자의 등록은 유지되고 이전 시험의 QR·자격으로는 다시 연결되지 않아야 한다.

가상 PC는 시험 서버 쪽에서 [v4 Agent](../api/websocket.md#agent-접속)로 접속한다. 브라우저는 해당 개발자의 시험 화면만 제공하고 PC 키는 받지 않는다. 개발 앱은 빌드에 지정한 시험 주소로 [기존 앱 요청](../integration/mobile.md#로그인과-첫-요청)을 보낸다. QR에서 접속 주소를 읽지 않는다.

모의 결과는 화면과 검수 기록에 표시한다. 실제 서비스의 [런처 설정 전용 QR](../remote-control.md#첫-pc-등록)과 신청자 확인 절차는 유지한다. 시험 도구는 서울 공개 PC에 연결하지 않는다. QR과 자격 원문은 진단 기록에서 제외한다.

### 담당별 인계 제안

| 담당 | 맡을 범위 |
| --- | --- |
| Link 담당자 | Link 서버·API, Windows Agent와 업데이트 도구, 로컬 통신 계약, 관리자 페이지와 배포 운영을 맡는다. |
| 런처·웹 담당자 | WPF 런처와 런처 웹은 각 프로젝트에서 관리하고 배포한다. |
| 모바일 팀 | 앱 로그인과 제어 자격 보관, QR 스캔, 결과·재시도 화면, 앱 복귀와 망 전환 검수. |

프로젝트 간에는 로컬 통신 규격과 호환 버전, 모의 시험 결과를 공유한다. 실제 휴대폰 두 대와 새 PC의 [공동 검수](../integration/README.md#공동-검수표)는 별도로 진행한다.

### 2026-12-17 재점검

- 서울의 공개 상태 확인은 204였다. 당시 IP 인증서의 만료는 12월 21일 03:40:18 KST였다. 이후 확인값은 [서울 검수 기록](023-admin-web.md#검수와-복구)을 따른다. [자동 갱신](001-aws-guardrails.md#인증서-갱신) 성공은 아직 확인하지 못했다. 게시된 Windows 안내에는 수동 키 발급 절차가 남아 있다. 전달용 Agent와 017 문서 ZIP은 각각 로컬 빌드 파일과 해시가 일치했다.
- Rust 형식·빌드와 테스트 26건, 모바일 클라이언트 타입 검사, 문서·계정·QR·앱 관련 Node 테스트 55건이 통과했다. 기본 모의 실행과 격리한 공유 PC의 자동 등록·회수·재접속도 통과했다. Windows Agent 시험은 격리 계정에서 QR 대기 시간이 초과됐고 Windows 사용자 세션에서 다시 실행해 모의 명령 5종과 승인 응답 유실 후 복구를 확인했다.

## 남은 관리 도구

관리 화면, 조회 API, 등록 초기화와 시험 도구의 요구사항은 [023 Link 관리자 페이지](023-link-admin.md)에서 관리한다. 공용 연결 전에는 관리자 인증·권한, 설치 자격 복구, 데이터 보관 기간과 초기화 범위를 확정한다. 개발자 개인의 반복 시험에는 공용 DB 수정 권한이 필요 없어야 한다.


## 016 개발자 배포와 문서

**2026-12-17 당시 기록** · [015 실계정 서버](../archive/015-real-launcher.md#완료-범위)에 연결하는 Windows 배포본과 AWS 문서 재게시 기록이다. 설치 자격 수동 입력은 [구버전 절차](../legacy.md#이전-앱과-016-설치-자격)다.

### 전달 대상

| 산출물 | 위치와 버전 |
| --- | --- |
| Windows x64 | `target/agent-016/dist/UneekorLinkAgent.exe` · 0.16.0 · 71,675,917바이트 |
| 개발 문서 | [기존 CloudFront](https://d22om9ns9k2910.cloudfront.net/) · [모바일 HTTP 직접 연동](https://d22om9ns9k2910.cloudfront.net/mobile.html) · OpenAPI 1.2.0-dev · Agent 프로토콜 v4 |

EXE SHA-256은 `f28036e9840143f201a195adda826ffcfb25866044da68593cf7b08889c49f71`이다. 문서 18개를 파일명과 SHA-256으로 대조한 [게시 도구](../../scripts/api-docs/publish.mjs)의 최신 목록 지문은 `MX4LDPEthsbrN/T87bXEdWcsuBOdWH5wFrz5TFl1d5E=`이다. 개인 자격은 두 산출물에 포함하지 않는다. EXE는 문서 버킷에 올리지 않았다.

### 2026-12-17 · 모바일 직접 연동 가이드 재배포

- 모바일 개발자가 회사 로그인 세션 관리, HTTP 요청, WebSocket 구독·재접속, 명령 결과 처리를 구현한다. 서울 서버가 인증과 권한을 검사하고 Agent가 동작을 실행하고 결과를 관찰한다. PC를 등록하기 전에도 첫 목록과 구독은 검증할 수 있다.
- 시작하기와 모바일 연동, 시스템 구조, Swagger와 WebSocket에서 패키지 의존성을 없앴다. 기존 앱의 패키징과 관리자용 PC 발급 절차는 [이전 앱과 016 설치 자격](../legacy.md#이전-앱과-016-설치-자격)에 보존했다. 서버 계약과 기존 앱의 의존성, Agent 파일은 변경하지 않았다.
- 최초 게시본의 지문은 `oJQABCnbJhcp0bpDBAgKzA6i2C1RJUiF9wLIB7FghdY=`이다. 게시 전 기존 CloudFront와 일치하는 파일 18개를 보관했다. 10:40:54 KST에 새 파일 18개의 S3 체크섬과 허용 IP의 응답 20건을 대조했다. 10:41:21 KST까지 동일한 WAF와 외부망 20건 403, S3 원본 차단을 확인했다.
- 모바일 HTTP 6종의 이름·본문·헤더·ID와 구독 예시, 내부 절차 제외를 포함해 문서 검사 19건과 전체 관련 테스트 67건이 통과했다. Chrome에서 모바일 첫 요청과 결과 조회, 시스템 구조, WebSocket 재접속, 시작하기에서 연결한 Swagger 명령 상세를 확인했다. 당시 실제 휴대폰 검수는 대기 중이었다. 현재 절차는 [모바일 연동](../integration/mobile.md#로그인과-첫-요청)를 따른다.

### Windows 구현과 검증

- `c0660fc` 기반 미커밋 R5 작업본과 형제 런처의 Link 소스를 사용했다. [빌드 설정](../../windows/Agent/UneekorLinkAgent.csproj)은 `SeoulRelease=true`일 때 win-x64 자체 포함 단일 파일로 게시한다. .NET SDK 9.0.314에서 .NET 8.0.27과 Windows Desktop 8.0.27을 포함했다. 재현은 [Agent 빌드](../../README.md#agent-빌드와-점검)를 따른다.
- [최초 설정](../../windows/Agent/SeoulSetup.cs)에서 런처 파일, PC별로 발급된 설치 자격, 종료 후 원격 열기 허용 여부를 수동으로 지정한다. 서버는 서울 HTTPS `/shared/`로 고정한다. 미등록 조회 성공 후 자격은 Windows 사용자별 DPAPI로 저장하고 `agent.json`은 마지막에 생성한다. 이미 사용 중이거나 비활성화한 기존 설정을 덮어쓰지 않는다.
- [Agent](../../windows/Agent/Program.cs)의 설치 후 `--check`는 등록 상태만 조회하고 종료한다. 새 명령 세션이나 설치를 만들지 않는다. 공개 서버 자격 발급과 자동 시작은 추가하지 않았다. 이전 로컬 검증을 위한 별도 빌드의 동작은 유지한다.
- **배포 EXE** · 빈 출력 폴더에서 파일 한 개를 확인했다. PATH에서 .NET을 제외하고 별도 런타임 추출 폴더를 지정해 최초 설정 창 표시·취소와 설정 미생성, 잘못된 서버·자격 누락·공개 자동 발급 요청 거절을 검증했다. 이 PC의 기존 암호화 자격으로 격리 프로필에서 서울 인증 조회가 성공했다. 별도 미발급 값으로 프로세스 유지와 두 번째 실행 차단을 확인했다. 네이티브 파일은 임시 폴더에만 풀렸고 EXE 옆에는 추가 파일이 생기지 않았다.
- **로컬 통합** · 동일 작업본의 일반 Agent와 모의 런처를 빌드한 뒤 `node scripts/smoke-account.mjs --shared-agent`를 실행했다. QR 판독, Owner 표시, Member 승인, 런처 종료 중 Agent 온라인, 재시작 후 자격 복원, 모의 명령 5종, 장비 관찰 중 최소화가 통과했다. 서울 실계정 R5 왕복은 [015의 격리 검증](../archive/015-real-launcher.md#r5-두-실계정-검증-결과)이다.
- **설정 저장** · 단일 파일에 포함한 Release 어셈블리의 설정 저장 코드를 격리한 임시 폴더에서 실행했다. 임의의 모의 자격으로 설정 경로 재조회, DPAPI 암호화·복호화, 다른 서버 범위에서 복호화 거부, 기존 파일 덮어쓰기 차단과 설정 충돌 시 새 자격 파일 정리를 확인했다.
- **경계** · 기존 Agent와 Debug 런처는 교체하지 않았다. 별도 새 PC에서 신규 설치 자격 입력부터 저장·등록까지의 실기, 실제 휴대폰과 센서 검수는 수행하지 않았다. 신규 PC도 Link 지원 런처와 웹 UI, 별도 설치 자격이 필요하다. [Windows 연동](../integration/launcher.md)을 따른다.

### 최초 문서 배포와 검증

1. 시작하기, 시스템 구조, 모바일 연동, Windows 연동, 기기 등록, 권한 관리, 원격 제어, Swagger, WebSocket, 문제 해결을 기존 6개 HTML과 섹션 링크로 구성했다. [이전 시험 환경](../legacy.md)은 웹 빌드에서 제외했다. 공개 HTTP 11개와 WSS 2개, 명령 5종은 [서울 프록시](../../deploy/shared/routes.caddy)와 구현을 대조했다.
2. [문서와 AWS 구성 검사](../api/README.md#로컬-미리보기) 17건, SDK strict 타입 검사, 모바일 예제 5개의 실제 앱 모듈·타입 검사가 통과했다. 기존 1.1.0-dev 사이트의 파일 18개를 로컬에 보관한 후 문서 전용 스택의 주소, Free 플랜 출력, 접근 모드와 실제 WAF를 대조했다.
3. 2026-12-17 10:11:51 KST에 [문서 배포](../../deploy/docs/README.md) 후 검증을 마쳤다. S3의 `site/` 아래 허용된 18개 파일만 교체하고 객체별 SHA-256 일치를 확인했다. 등록 IP에서 루트, 파일 18개, [명령 직접 링크](https://d22om9ns9k2910.cloudfront.net/http.html?op=sendCommand)의 응답 20개가 모두 로그인 없이 200이었다. 로컬 파일과 바이트가 일치했고 `no-store`와 CSP도 통과했다.
4. Chrome에서 시작 화면과 메뉴 10개, [Swagger UI](https://d22om9ns9k2910.cloudfront.net/http.html)의 명령 제출 상세·인증 헤더·요청과 응답, [WebSocket](https://d22om9ns9k2910.cloudfront.net/websocket.html)의 두 경로와 재접속·결과 안내를 확인했다.
5. 실제 CloudFront의 HTTPS 전용 설정, WAF 기본 차단, 기존 공인 IPv4 `/32` 한 개와 요청 제한이 배포 전후 동일했다. 허용망 밖의 서울 호스트에서 같은 20개 URL은 모두 403이었다. HTTP 루트와 S3 원본 두 건은 403, `/console.html`, `/pilot/healthz`, EXE 경로는 404였다. 서울의 015 실행 파일과 설정 해시도 대조했다. 서울 서버·DB·방화벽과 문서 인프라는 변경하지 않았다.

최종 회귀 검사에서 문서와 AWS 구성 17건을 포함한 Node 테스트 65건이 모두 통과했다. 문서를 다시 빌드해 게시 시점과 목록 지문이 같은지 확인하고 EXE 파일명·크기·SHA-256을 위 기록과 대조했다.

오류가 발생하면 [이전 검증본 복구](../../deploy/docs/README.md#장애-대응과-복구)로 문서 파일 전체를 복구하고 허용망과 외부망을 다시 검사한다. Windows에서는 문제의 새 Agent만 종료하고 기존 런처 경로와 사용자 프로필을 보존한다. 설치 자격을 재발급하거나 등록 상태를 지우는 방법으로 복구하지 않는다.
