# 017 개발자 관리 도구와 최초 설정 자동화

**2026-12-17 · 서울 017 서버 배포 완료 · 새 PC와 실제 휴대폰 검수 대기**

[016 결과](016-developer-release.md) · [제품 요구사항](../remote-control.md#기기-등록과-제어-권한) · [현재 인계](../handoff.md)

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

서울에서 실제 휴대폰으로 로그인하거나 첫 Owner를 등록하지 않았다. 새 PC에서 일반 런처의 초기 검사와 로그인, 휴대폰 등록 및 제어, 재설치 후 동일 ID 유지와 [실기 검수](015-real-launcher.md#이후-휴대폰-검수)가 남아 있다.

## Link 연결 해제 우선순위 제안

**2026-12-17** · [018 연결 해제와 재등록](018-unlink.md)을 먼저 진행한다. 본인 신청 취소와 나가기, Owner의 PC 등록 해제, 휴대폰 해제·교체 순이다. 구현 단위와 통과 기준은 018에서 관리한다.

**확인 결과** · [권한 처리](../../crates/server/src/store/shared.rs)와 [공유 PC 통합 시험](../../scripts/account-qr/shared-pc.mjs), 모바일 개발 앱의 권한 판단 테스트를 대조했다. 격리 환경에서 Owner가 회수한 뒤 Member 목록에서 해당 PC와 이력이 사라지고, 같은 요청 키의 재전송이 거절되며, 재승인해도 이전 허가 대기 명령이 시작되지 않았다. 공개 서버 등록은 변경하지 않았다.

## 런처 연동 구조 제안

**2026-12-17 · 기획 단계** · 당분간 Link 담당자가 Windows Agent, WPF 연동과 런처 웹의 Link 설정까지 맡는다. 모바일 앱은 모바일 담당자가 개발한다. 첫 목표는 Link 기능이 바뀌어도 런처의 공통 코드에 새 분기가 늘어나지 않게 하는 것이다.

### 한곳에서 관리할 기능

Windows용 Link 공통 코드의 원본은 `uneekor-link`에서 관리한다. 기존 Agent와 사용자별 Named Pipe를 유지한다. 런처에서는 기존 `RemoteLink`를 통해 Link 전용 폴더에 진입한다. 아래 폴더와 패키지 구성은 제안이다.

| 위치 | 책임 | 변경 예시 |
| --- | --- | --- |
| `uneekor-link/crates` | 서버의 PC 등록, Owner·Member 권한, 명령과 결과 저장, 모바일 API | 승인 정책, 명령 조회 조건 |
| `uneekor-link/windows/Agent` | PC 키, QR 발급·승인 요청, HTTPS·WSS, 재접속, 명령 중복 방지, 종료된 런처 시작 | 서버 주소, 재시도 간격, 명령 복구 |
| `uneekor-link/windows/Shared` 신설 | Agent와 WPF가 함께 쓰는 로컬 메시지, Named Pipe 통신과 상대 프로세스 확인 | 로컬 요청·결과 형식과 호환성 |
| `uneekor-launcher/UneekorLauncher/Link` | 기존 `LinkSession`을 진입점으로 사용한다. 설정 요청 검증, 화면 이탈 처리, 실제 창 조작과 장비 관찰을 기능별 파일에 둔다. | 새 창 동작, 장비별 관찰 방식 |
| `uneekor-launcher-web/src/features/uneekor-link` | **설정 → Uneekor Link** 한 화면에서 PC 이름과 연결 상태, Owner, QR 생성·취소와 신청자 승인을 처리한다. | 등록 안내 문구, 만료 표시, 오류 후 다시 시도 |

서버 주소나 Agent 재시도 정책을 바꿀 때 WPF와 런처 웹은 그대로 둔다. QR 안내 문구를 바꿀 때는 웹 기능 폴더에서 끝낸다. 새 장비를 지원할 때는 런처의 기존 관찰값을 먼저 쓰고, 필요한 값이 없을 때만 장비 모듈에 읽기 기능을 추가한다.

### 런처 본체와 연결할 세 가지 역할

1. **실행과 계정 변경** · 창 생성·종료, 계정 변경·로그아웃, 화면 이탈 이벤트를 Link에 전달한다. 계정이 바뀌면 미완료 QR을 폐기하고 이전 응답을 무시한다. 확정된 PC 등록과 Agent 연결은 유지한다.
2. **설정 화면** · 메뉴·경로 등록과 기존 `advanced / linkSettings` 전달을 유지한다. [WebView 처리](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)의 상세 로직을 Link 폴더로 옮긴다. 요청 출처, 현재 페이지, 계정과 화면 ID 확인을 유지하고 QR과 자격은 공통 로그에 남기지 않는다.
3. **창과 장비** · [실제 창 처리](../../../uneekor-launcher/UneekorLauncher/Views/MainWindow.Link.cs)에서 WPF UI 스레드, 창 노출과 포커스, 잠금·점유·실행 기한을 확인한다. 센서는 런처가 수집한 연결 정보를 사용한다. 상태 조회는 창을 올리거나 센서를 다시 열지 않는다.

메인 창과 WebView의 기존 `partial` 클래스를 활용해 Link 전용 구현을 같은 폴더로 모은다. 기존 로그인·종료 순서와 장비 상태를 얻는 지점에는 짧은 호출을 남긴다. Agent가 없거나 응답하지 않아도 일반 로그인·설정·창 조작·샷 수신은 계속 동작해야 한다.

### 빌드와 기존 설치 호환성

- [Agent 프로젝트](../../windows/Agent/UneekorLinkAgent.csproj)는 현재 런처 저장소의 C# 소스 8개를 직접 컴파일한다. [모의 런처 검사](../../windows/Verify/VerifyShared.csproj)도 같은 폴더 전체를 가져온다. v4 통신과 실행 기록은 Agent에서 관리하고 이전 직접 연결 시험 코드는 분리한다. 공통 코드는 Agent에서 프로젝트로 참조하고 WPF에는 버전을 고정한 .NET 패키지로 전달하는 방안을 제안한다. 각 저장소가 다른 저장소의 로컬 경로 없이 빌드돼야 한다.
- [017 설치 프로그램](../../windows/Agent/LauncherDiscovery.cs)은 런처 DLL 안의 `UneekorLauncher.Link.AgentPipe` 타입으로 지원 여부를 확인한다. 공통 구현을 옮겨도 이 타입을 얇은 호출부로 유지한다. 구·신 Agent와 런처를 교차해 자동 탐색, 설정 조회와 명령을 확인한다. [WPF 검사](../../windows/VerifyWpf/Program.cs)가 참조하는 타입과 메서드도 함께 점검한다.
- 기존 PC 키, PC ID, 명령 기록, 사용자별 파이프와 [모바일 계약](../integration/mobile.md)은 유지한다. 호환성 검증에 실패하면 직전 빌드 조합으로 복귀한다. 등록을 초기화하지 않는다.

## 개발자 지원 우선순위 제안

[018의 세 차수](018-unlink.md#개발-순서)를 마친 뒤 아래 순서로 진행한다. [모바일 첫 조회와 구독](../integration/mobile.md)은 바로 진행할 수 있다.

### 작업 순서와 완료 기준

| 순서 | Link에서 제공할 것 | 개발자가 직접 확인할 결과 |
| --- | --- | --- |
| 1. 런처 연동 정리 | 기존 동작을 기준으로 설정 처리와 창·장비 코드를 Link 폴더에 모은다. 이후 Agent의 런처 소스 직접 참조를 제거한다. | Link를 끈 상태에서 일반 런처가 동작한다. 켠 상태에서 QR 승인·취소, 계정 전환, 명령 5종과 재설치 후 동일 PC ID를 확인한다. |
| 2. 개발자 전달본 | Link 설정이 포함된 런처와 정적 웹, 호환 Agent를 함께 검증하고 [017 설치 안내](../integration/launcher.md)를 기존 문서 사이트에 반영한다. | 새 PC에서 런처 웹 소스나 별도 개발 서버 없이 설정 화면을 열고 PC 키 수동 발급 없이 등록한다. |
| 3. 가상 PC와 시험 초기화 | 별도 시험 주소에서 가상 PC 한 대를 만든다. 브라우저에서 QR 발급·취소, 신청자 확인과 수동 승인, 온라인 전환을 지원한다. | 개발 앱에서 등록 후 열기·최소화·최대화·창 조회·장비 조회를 보낸다. HTTP와 구독에서 명령 ID와 결과가 일치한다. 내 시험을 초기화하고 다시 등록해도 다른 개발자와 서울의 등록은 유지된다. |
| 4. 진단과 시험용 앱 | 같은 개발자 화면에서 오프라인·재접속, 잠금·점유, 장비 응답·연결·해제, 응답 지연을 재현한다. 명령 ID별로 접수, 시작 허가, 결과와 시각을 보여 준다. 두 번째 시험 계정으로 Member 신청과 회수를 지원한다. | 모바일 담당자는 두 번째 휴대폰 없이 회수 후 차단을 확인한다. Link 담당자는 모바일 빌드 없이 런처에 명령을 보내고 같은 요청 키로 재전송해도 한 번만 실행되는지 확인한다. |
| 5. 공용 환경 관리 | [비공개 관리 기능](#남은-관리-도구)은 상태 조회부터 제공한다. 등록 변경은 대상·영향 범위 확인과 변경 이력을 갖춘 뒤 별도로 다룬다. | PC와 명령 ID로 원인을 찾고 같은 이름의 PC를 구분한다. 일반 개발자의 재시험에는 공용 DB 수정 권한이 필요 없다. |

**런처 구조 정리의 첫 변경은 설정 화면 연결부로 한정한다.** 기존 `linkSettings` 요청과 응답을 유지하면서 상세 처리를 Link 폴더로 옮긴다. QR 발급·취소·승인과 계정 전환 직후의 늦은 응답 폐기를 격리 환경에서 확인한다. 이 단계에서는 Agent 패키징과 실제 창 동작을 바꾸지 않는다.

### 가상 PC 시험 범위

[기존 모의 실행기](../../crates/windows-agent/src/lib.rs)는 [v1 열기](../../crates/protocol/src/lib.rs)만 지원한다. [공유 PC 시험](../../scripts/account-qr/shared-pc.mjs)의 017 등록과 v4 명령 왕복을 재사용한다. 먼저 **가상 PC 한 대 → QR 신청과 승인 → 열기 한 건의 결과 대조 → 내 시험 초기화와 재등록**을 검증한다.

현재 [계정당 제어 단말 한 대](../../crates/server/src/store/shared.rs)만 허용한다. 시험용 서버 주소와 DB, 앱의 제어 자격 저장 위치를 서울 실기 환경과 분리한다. 초기화는 본인 시험의 임시 데이터와 연결만 폐기한다. 다른 개발자의 등록은 유지되고 이전 시험의 QR·자격으로는 다시 연결되지 않아야 한다.

가상 PC는 시험 서버 쪽에서 [v4 Agent](../api/websocket.md#agent-접속)로 접속한다. 브라우저는 해당 개발자의 시험 화면만 제공하고 PC 키는 받지 않는다. 개발 앱은 빌드에 지정한 시험 주소로 [기존 앱 요청](../integration/mobile.md#로그인과-첫-요청)을 보낸다. QR에서 접속 주소를 읽지 않는다.

모의 결과는 화면과 검수 기록에 표시한다. 실제 서비스의 [런처 설정 전용 QR](../remote-control.md#첫-pc-등록)과 신청자 확인 절차는 유지한다. 시험 도구는 서울 공개 PC에 연결하지 않는다. QR과 자격 원문은 진단 기록에서 제외한다.

### 담당별 인계 제안

| 담당 | 맡을 범위 |
| --- | --- |
| Link 담당자 | 서버, Agent, API, 개발자 도구와 운영을 맡는다. 당분간 WPF와 런처 웹의 Link 기능, 로컬 통신, 설정 화면과 개발자 전달본까지 함께 관리한다. |
| 모바일 팀 | 앱 로그인과 제어 자격 보관, QR 스캔, 결과·재시도 화면, 앱 복귀와 망 전환 검수. |

추후 런처 팀에 넘길 자료는 Link 폴더의 진입점, 런처 본체에 남긴 호출 목록, 호환 버전, 모의 시험과 실기 검수표다. 실제 휴대폰 두 대와 새 PC의 [공동 검수](../integration/README.md#공동-검수표)는 별도로 진행한다.

### 2026-12-17 재점검

- 서울의 공개 상태 확인은 204였다. IP 인증서는 12월 21일 03:40:18 KST까지 유효하다. [자동 갱신](001-aws-guardrails.md#인증서-갱신) 성공은 아직 확인하지 못했다. 게시된 Windows 안내에는 수동 키 발급 절차가 남아 있다. 전달용 Agent와 017 문서 ZIP은 각각 로컬 빌드 파일과 해시가 일치했다.
- Rust 형식·빌드와 테스트 26건, 모바일 클라이언트 타입 검사, 문서·계정·QR·앱 관련 Node 테스트 55건이 통과했다. 기본 모의 실행과 격리한 공유 PC의 자동 등록·회수·재접속도 통과했다. Windows Agent 시험은 격리 계정에서 QR 대기 시간이 초과됐고 Windows 사용자 세션에서 다시 실행해 모의 명령 5종과 승인 응답 유실 후 복구를 확인했다.

## 남은 관리 도구

개발자가 등록 상태를 확인하고 반복 시험을 준비할 수 있도록 한다. 현재 공개 서버의 첫 휴대폰 등록은 [모바일 실기](015-real-launcher.md#이후-휴대폰-검수)에서 진행한다. 017 계획을 근거로 기존 등록을 삭제하지 않는다.

| 과제 | 설계할 내용 | 검증 기준 제안 |
| --- | --- | --- |
| 개발자용 DB 관리 API | 관리 권한, 대상 환경 식별, 설치·PC·계정·단말·권한·명령의 조회 범위 | 일반 사용자 접근을 차단하고 원문 자격이나 QR 없이 관계와 상태를 확인한다. |
| PC 및 휴대폰 등록 초기화 | PC 소유권과 Member 권한, 계정별 단말 연결, 기존 자격, 미완료 명령의 처리 범위와 복구 방식 | 영향받는 목록을 먼저 확인한다. 격리 DB에서 다른 계정과 PC의 상태를 보존하고 이전 자격으로 접근이 복구되지 않는지 검증한다. |
| 관리자 웹 화면 | 조회, 영향 범위 검토, 변경 결과와 이력 확인 | 동일 이름의 PC를 ID로 구분하고 조회·변경 권한에 따라 동작을 제한한다. |
| 가상 PC 테스트 환경 | 실제 런처와 분리된 v4 Agent, 창과 장비 관찰, 중복·단절·재접속 재현 | 독립된 설치와 계정으로 명령 5종과 R5 회수 후 차단을 반복 검증한다. 모의 관찰은 실기와 구분한다. |

공용 환경의 관리 API를 구현하기 전에 접근 주체와 초기화 범위를 정한다. 관리자 인증 방식, 삭제할 데이터와 보존 기간, 설치 자격 복구 정책은 미정이다. 개발자 개인의 임시 시험은 [가상 PC와 시험 초기화](#작업-순서와-완료-기준)에서 다룬다.
