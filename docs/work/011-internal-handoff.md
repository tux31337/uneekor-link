# 011 Link 서버 배포와 런처 인계

2026-12-16 · [서울 시험 서버와 런처 v4](#서울-시험-서버와-런처-v4) 배포·검증 완료 · [문서 열람](013-aws-docs.md) 지정 공인 IP에서 확인 · LTE·5G 검수 전

[009 사내 파일럿](009-team-pilot.md)에 이어 **Link 담당자가 서버, uneekor-launcher-web, launcher-native(Windows 저장소 `uneekor-launcher`)를 완성해 한 조합으로 인계한다.** 모바일 담당자는 제공받은 빌드와 TypeScript 클라이언트로 기존 앱에 스캔·등록·제어·결과 화면을 연결한다.

**인계 시점**은 모바일 앱 없이도 외부 PC에서 설정 QR 발급부터 실제 창 복원까지 재현하고, 사내 문서에서 같은 빌드와 시험 절차를 확인할 수 있을 때다. 실제 휴대폰 카메라와 앱 화면은 인계 후 공동 검수한다.

## 일반 Debug F5 연결과 프론트 개발자용 ZIP

2026-12-16 · 일반 Debug의 서울 시험 연결과 프론트 개발자용 ZIP을 구현했다. [실행 안내](../integration/pilot.md) · [ZIP 안내 원본](../../scripts/wpf-pilot/frontend.md). 서울 서버와 모바일 앱, 프론트 소스는 변경하지 않았다.

### 다시 시도 표시 원인

- 당시 실행 파일은 `C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe`였다. 개발 서버의 `/settings/link/`는 HTTP 200, AWS의 `/pilot/healthz`는 204였다. 일반 Debug DLL에 Link 설정 브리지와 창 상태 코드는 있지만 `LinkPilotOrigin`과 `UNEEKOR_LINK_PILOT_SESSION` 처리는 없었다.
- 웹의 `src/features/settings/components/settings-nav.tsx`는 개발 모드에서 메뉴를 표시한다. `src/features/uneekor-link/components/link-settings-page.tsx`는 런처가 `linkSettingsEnabled`를 제공하지 않거나 값이 거짓이면 미지원 안내와 **다시 시도**를 표시한다. 이 버튼은 런처 정보를 다시 조회한다. 등록 상태 조회 실패 때도 같은 버튼이 나오므로 안내 문구를 구분한다.
- [브리지](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Protocol.cs)는 `LinkSession.FirstPcEnabled`를 반환한다. 기존 일반 Debug는 로컬 HTTPS와 시험 CA만 지원했고 서울 연결 코드는 별도 빌드의 `LINK_PILOT`에 묶여 있었다. 당시 일반 빌드에는 세션 환경 변수만 추가해도 효과가 없었다. 메뉴 노출과 재조회 버튼은 그대로 유지했다.

### 구현과 재현 방법

- [LinkPilot.cs](../../../uneekor-launcher/UneekorLauncher/Link/LinkPilot.cs)는 Debug에서 명시한 PC 세션 또는 Windows 사용자별 DPAPI 설정을 한 번 읽는다. HTTPS 원점 전체의 SHA-256을 고정하고 역할과 자격 형식, 첫 오너를 확인한다. 서울 주소가 바뀌면 서버와 인증서를 먼저 확인한 뒤 이 지문과 [시작 스크립트](../../scripts/wpf-pilot/Start-Pilot.ps1)의 지문을 함께 바꿔 다시 빌드한다.
- [LinkSession.cs](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs)는 명시적인 로컬 시험을 저장된 기본값보다 우선한다. 서울 HTTPS는 시험 자격으로만 요청한다. [LinkClient.cs](../../../uneekor-launcher/UneekorLauncher/Link/LinkClient.cs)는 동일한 자격과 원점, 장비 상태 공급자를 확인한 뒤 WSS v4로 연결한다. 미등록이면 QR 발급을 기다리고, 등록됐으면 기존 PC 자격으로 접속한다. 연결을 끌 때는 [일반 Debug F5](../integration/pilot.md#일반-debug-f5)의 설정 해제 절차를 따른다.
- [프로젝트](../../../uneekor-launcher/UneekorLauncher/UneekorLauncher.csproj)와 [업데이트 화면](../../../uneekor-launcher/UneekorLauncher/Views/UpdateWindow.xaml.cs)은 시험 Debug에서 정적 웹 압축 해제와 다운로드를 건너뛴다. [WebView2 초기화](../../../uneekor-launcher/UneekorLauncher/ViewModels/MainWebViewModel.cs)는 정적 폴더가 있을 때만 매핑한다. 개발 서버는 같은 PC의 3004번 포트에 먼저 띄운다. 프론트 소스 공유와 배포는 사용자 담당이다.
- [격리 빌드](../../scripts/wpf-pilot/Build.ps1)는 기존 x64 Debug의 COM·센서 참조를 사용하고 원본 빌드 이벤트는 실행하지 않는다. [ZIP용 복사본](../../scripts/wpf-pilot/frontend.py)에서 계정·장비·외부 연동 키와 내장 인증서를 분리한다. 로컬 서비스는 프로세스 안에서 임시 인증서를 생성한다. 기존 런처 계정 API에는 웹 작업본의 공개 설정을 사용한다. 장비용 선택 드라이버 `Valkyrie_LM.dll`은 계정 API 키가 내장되어 제외했다.
- Windows PowerShell에서 아래 순서로 만든다. Python 3.11 이상과 .NET 8 대상 빌드 환경이 필요하다. 두 번째 줄의 경로는 첫 명령의 출력으로 교체한다. [패키지 생성기](../../scripts/wpf-pilot/package.py)는 허용한 파일과 의존성 목록, 원본 자격 문자열·경로, ZIP 무결성을 검사하며 기존 파일을 덮어쓰지 않는다.

```powershell
.\scripts\wpf-pilot\Build.ps1 -Frontend
python -B scripts/wpf-pilot/package.py 'target\pilot-XXXXXXXX\Build\Debug'
```

### 일반 Debug와 프론트 ZIP 검증 기록

2026-12-16 · Windows x64, .NET 8 WPF, WebView2, Node 24 · 기존 허용망과 서울 v4 서버를 사용했다.

| 산출물 | SHA-256 |
| --- | --- |
| `target/uneekor-link-launcher-frontend-win-x64-v4.zip` · 159,193,293바이트 | `fca2c5af570316c9ed388fd1f905ec79399ac014a360b29aff8b16bf9c8e5d98` |
| ZIP의 `launcher/UneekorLauncher.dll` | `92f77791951e7f69d75528f837a85d37f133cd48f8e367ef07bd4b626c89de4a` |
| 일반 Debug 격리 빌드의 DLL | `0827d4b05459bcb4409b299425d90c60ca0e1904e9e6b3f676d5c343c6c3e5c7` |

| 검증 기준 | 결과 |
| --- | --- |
| F5 설정과 모드 분리 | 일반 Debug와 Release 격리 빌드 오류 0건. 경고는 남아 있다. 일반 Debug DLL의 `getLauncherInfo`가 별도 환경 변수 없이 저장된 PC 설정을 읽었다. Release에서 같은 설정과 명시적 경로 모두 비활성이다. 누락·손상 파일, 앱 역할, 다른 원점, 명시적 로컬 설정과의 충돌 및 다른 오너를 거부했다. |
| 개발 서버와 등록 화면 | 기존 서버의 `/settings/link/` 200, 서울 `/pilot/healthz` 204. 새 폴더에 푼 실제 DLL을 격리 WPF 창과 WebView2에서 로드했다. 런처의 개발 서버 선택, 로그인 후 연결 시작과 설정 브리지를 사용했다. 로그인 응답은 모의 처리했다. 로컬 미등록 화면에서 PC 이름 입력, QR 생성·판독·타이머·취소를 확인했다. 서울은 기존 검증용 등록을 복원해 연결됨 표시와 QR 미표시를 확인했다. |
| 서울의 명령 5종 | 일반 Debug와 최종 ZIP 모두 통과했다. ZIP의 열기 `1146968c-83b1-49ac-887c-635366cbee1a`, 최소화 `78022f51-1dde-410c-8cd8-97b4e0ede21e`, 최대화 `e242276e-f0b4-41fc-a40d-a4b9363fd3b4`가 실제 창과 일치했다. 창 조회는 트레이·일반·최소화·최대화를 구분했다. 장비 조회 `921d28b6-79d9-4e22-8740-119422548643`는 `device_reachable`이었다. |
| 실시간·거절·종료 | HTTP와 WSS의 명령 ID·결과·관찰 시각 일치, 같은 키 재사용, 실시간 창·장비 갱신과 종료 후 두 값의 `null`을 확인했다. GameDay 실행 거절은 409 `unsupported_action`이었다. [WPF 자동 시험](../../README.md#wpf-첫-등록-자동-시험)과 시험 클라이언트·컨트롤러·문서 테스트 11건도 통과했다. |
| ZIP 구성과 실행 조건 | 168개 항목의 CRC, 허용 목록, 원본과 압축 해제본 바이트를 대조했다. 정적 웹·프론트 소스·세션 파일·로그·개인 경로 및 검사 대상 키가 없다. 실행 스크립트의 중복 실행·앱 세션 거부와 3004 확인, 자식 프로세스에 전달할 환경까지 확인했다. |

관리 PC에서 실행 중인 일반 Debug의 새 DLL도 저장된 기본값을 인식했다. 로컬 첫 오너 연결 파일이 생겼고, 인계용 계정의 서버 등록 PC는 확인 당시 0대였다. 검증 과정에서 사용 중인 런처를 조작하거나 인계용 등록을 확정하지 않았다. **다른 PC의 ZIP 실행 파일 전체 시작, 실제 오너 로그인부터 등록 확정까지의 조합, 휴대폰 카메라와 실제 장비 연결은 남아 있다.** 장비 응답은 네트워크 도달 여부만 의미한다.

## 서울 시험 서버와 런처 v4

**[실행 안내](../integration/pilot.md)** · Link 담당은 서버와 런처를 인계한다. 앱 구현은 모바일 담당자가 진행한다. 아래 접속 범위는 최종 검수 목표이며 현재 방화벽은 기존 관리망 정책을 유지했다. AWS CLI 로그인이 만료되어 방화벽 규칙을 다시 조회하지 못했다. 별도 인스턴스·DNS·공개 포트를 추가하지 않았다.

| 배포·인계 대상 | SHA-256 |
| --- | --- |
| `/usr/local/lib/link-pilot/link-server` | `35b972277f32a85435181fc77de4cf4141e30ae1b97d293864a2b28bb6ea4a0a` |
| `target/uneekor-link-launcher-win-x64-v4.zip` | `f8bc7da358435d72ade7585eb55b96e9ad7e15176a1eb39175401f9d7473b598` |
| 전용 x64 Debug `UneekorLauncher.dll` | `e3fe6c7e1d035a67661e3ac13ddfcc75fd8f680abd7311fe466a44a2ad1f8183` |

- 기존 호스트 키, 서비스·설정·바이너리 해시와 IP를 대조했다. [공존 설치](../../deploy/pilot/install.sh)로 기존 `link-server`와 DB를 유지하고 `/pilot`을 `127.0.0.1:8788`의 `link-pilot`에 연결했다. DB는 `/var/lib/link-pilot/first-pc.sqlite3`, 모의 계정 검증은 루프백 9444다. 전용 시험 자격만 사용한다. 기존 CA 대신 시스템 신뢰 저장소로 공인 인증서를 검증했다.
- 초기 v1에서 개발 서버의 설정 QR을 격리 WebView2로 발급·판독해 확정했다. 재사용은 404였다. 실제 WPF 메인 창을 복원하고 서비스와 시험 런처를 재시작해 등록 복원, 같은 키 재사용과 창 복원을 확인했다. [v4 업그레이드](../../deploy/pilot/upgrade-v4.sh)는 시험 서비스만 중지해 백업 후 교체했다. 기존·신규 경로에 각각 204와 미인증 조회 401, 시험 문서·콘솔·계정 경로 404를 확인했다. 세 서비스 모두 실행 중이며 `link-pilot`은 부팅 시 활성화된다.
- 모의 오너와 별도 검증 계정으로 v4에 재접속했다. Windows의 실제 창 상태와 HTTP·WSS 명령 ID, 결과, 관찰 시각을 대조했다. 트레이·일반·최소화·최대화에서 `launcher.status`가 각각 `window_tray`, `window_normal`, `window_minimized`, `window_maximized`를 반환했다. 열기 `785601ce-cc73-4333-baf8-a44f465e6190`, 최소화 `cf017b1d-201a-40db-b5f0-0353a7cc6dbb`, 최대화 `12a770a5-6a19-48ef-959e-27ff0b87fb14`가 성공했다.
- 장비 조회 `49556adb-3ee1-4522-9fcf-7d3a222383c6`는 `device_reachable`이었다. 창·장비 자동 상태도 일치했고 종료 후 두 값이 모두 `null`이었다. GameDay 실행은 서버에서 409 `unsupported_action`으로 거절했다. v2·v3는 로컬 호환 시험에 남기고 서울 서버는 `LINK_WINDOW_CONTROLS_ONLY=1`로 실행한다. 인계용 계정의 등록 PC는 0대다.
- 당시 전용 빌드는 PC 세션에서 읽은 원점을 컴파일했고 웹 변경 소스 34개를 포함했다. 프론트 개발자에게는 위의 새 ZIP을 사용한다. 기존 압축본을 재배포하지 않는다.
- v4 직전 백업은 서버의 `/root/link-before-v4-tR6DsNGe`다. v4 결과가 기록된 DB는 직전 버전과 호환되지 않을 수 있다. 복구 시 시험 서비스를 중지하고 현재 DB와 자격 회수 내역을 보존한 후 백업의 서비스 파일·바이너리·DB를 한 세트로 복원한다. 서비스 정의를 다시 읽고 재기동해 HTTPS를 검증한다. 공존 설치까지 철회할 때는 시험 서비스 자동 시작을 해제하고 `/root/link-pre-pilot-5URIbQIh`의 기존 Caddyfile로 복원한다. 프록시의 `pilot.conf`를 분리하고 정의를 다시 읽은 후 프록시를 재기동해 기존 204·401을 확인한다.

## 확정한 접속 범위

| 대상 | 허용 범위 | 첫 검수 조건 |
| --- | --- | --- |
| 개발 문서, Swagger UI와 명세 원본 | 지정한 공인 IPv4 한 개(`/32`)만 허용한다. | 다른 IP는 모두 차단한다. 같은 공인 IP를 쓰는 경우 망 종류에 관계없이 같은 규칙을 적용한다. |
| Link 시험 API와 실시간 연결 | PC와 휴대폰 모두 인터넷에서 HTTPS·WSS로 접속한다. VPN이나 접속 IP 사전 등록이 필요 없다. | 집 인터넷의 PC와 LTE·5G 휴대폰으로 첫 등록부터 트레이의 런처 창 복원까지 확인한다. |

문서와 시험 API는 별도 호스트에 둔다. 런처와 앱은 문서 호스트에 연결하지 않아도 로그인, QR 등록, 제어가 가능해야 한다.

## 인계할 버전과 남은 작업

2026-12-16 세 저장소에 모두 미커밋 변경이 있다. 아래 커밋은 **작업 기준점**이다. 이 커밋만 체크아웃하면 설정 QR까지 포함한 조합을 재현할 수 없다.

| 대상 | 현재 확인한 범위 | 인계할 산출물 |
| --- | --- | --- |
| Link 서버 · `12081c5` 기반 | [첫 등록 전용 Linux 패키지](../../README.md#첫-등록용-linux-패키지), 모의 세션으로 QR 확정, 등록 보존, 명령·결과 복구 | 고정 HTTPS 주소, `first-pc` 서버 버전, 인증 환경, 배포·복구 절차 |
| launcher-web · `e330b2f05` 기반 | [개발 서버와 설정 QR 검증](#개발-서버와-설정-qr-검증)에서 PC 이름, 발급·취소·재발급, 남은 시간, 등록·연결 상태를 확인 | Settings → Uneekor Link를 지원하는 소스 버전과 `pnpm dev` 실행 절차 |
| launcher-native · `f5c35d2` 기반 | 서울 v4와 로컬 Debug 설정을 구분한다. [실계정 창 표시 4건](009-team-pilot.md#실계정-첫-등록과-창-표시)은 트레이 등록 창과 PC의 시험 클라이언트로 확인했다. | 개발 서버에 연결하는 Windows 시험 빌드, 설치·로그 확인법, 지원 명령과 실기 결과 |
| 모바일 연동 자료 | [`@uneekor/link-client`](../../packages/mobile-client/package.json) 0.1.0 작업본, [호출 순서](../integration/mobile.md)와 [공동 검수표](../integration/README.md#공동-검수표) | 같은 서버로 시험한 패키지·배포 경로, 로그인 QR과 등록 QR 구분, 오류별 기대 결과 |

인계 시 [공유 기록](009-team-pilot.md#개발자-문서-공유)에 문서 URL과 시험 API 주소, 세 저장소의 최종 커밋·빌드 번호와 산출물 해시, 패키지 버전, 검증한 조합·한계, 운영 담당자를 함께 남긴다. 시험 계정과 키는 별도 전달 수단을 사용한다. 개인 AWS 로그인이나 SSH 키를 모바일 담당자에게 전달할 필요는 없다.

## 1. 사내 문서와 Swagger 게시

### AWS에서 개발 문서 공유

**2026-12-16 · 사용자 결정** · 사내에 배포용 서버가 없어 문서 전용 AWS 주소로 공유한다. 아래의 사내 호스트 설치안은 이 계획으로 대체한다. 서울 Lightsail의 `/pilot`과 방화벽은 문서 배포와 분리한다.

1. **공인 IP 기준** · 사용자가 지정한 주소를 Git에서 제외한 `state/docs-aws/office-ip.txt`에 `/32` 한 개로만 보관한다. 요청의 원본 IP만 비교한다. 유선·Wi-Fi·게스트망·VPN 구분이나 고정 IP 확인은 추가 조건으로 두지 않는다.
2. **접근 제어** · 개인 AWS의 `us-east-1`에서 비공개 S3를 지정한 CloudFront 배포만 OAC로 읽는다. WAF가 지정한 공인 IPv4 한 개만 통과시키고 요청 함수는 문서 파일에만 접근을 허용한다. 별도 문서 로그인은 없다. [접속 범위](#확정한-접속-범위)와 [열람·차단 검수표](#3-전달-전-검수표)를 따른다.
3. **문서와 자동화** · [기존 웹 문서](../api/README.md)에 전체 구조도와 등록·권한 승인·명령 흐름을 추가했다. GitHub Actions의 `main` 검사와 빌드, `target/link-api-docs/`의 선택적 게시 설정은 로컬 작업본에만 있다.

[013 후속 작업](013-aws-docs.md)에서 실제 배포 상태와 검증 결과를 관리한다. 이 PC의 공인 IPv4가 등록할 주소와 일치했다.

### 이전 사내 호스트 검토안

1. 회사가 운영하는 사내 웹 호스트와 인증 체계를 먼저 확인한다. 기존 호스트가 있으면 내부 HTTPS 경로 하나에 게시한다. 주소 예시는 `https://<사내 문서 호스트>/uneekor-link/docs/`다.
2. [문서 검사와 빌드](../api/README.md#사내-웹으로-공유)를 통과한 `target/link-api-docs/`의 정적 산출물만 게시한다. 안내, 읽기 전용 Swagger UI, OpenAPI, WebSocket 명세, 공동 검수표를 포함한다. 소스 트리, 시험 콘솔, 계정 정보, 실제 QR, 배포용 키는 포함하지 않는다. 문서는 사내 URL로 공유한다.
3. 사내 방화벽이나 프록시에서 유선망·업무용 Wi-Fi 두 구간의 HTTPS만 허용하고 나머지는 기본 차단한다. 게스트망이나 VPN과 [주소 변환 후의 IP](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html)가 같으면 회사 공인 IP만으로는 구분할 수 없다. 변환 전 VLAN·서브넷이나 접속 구역으로 판정하고 사내 인증을 함께 적용한다. 구분할 수 없으면 게시를 보류한다.
4. 모든 파일과 원본 서버에 같은 정책을 적용한다. 인증된 브라우저가 망을 바꾼 뒤에도 새 요청마다 검사하고 [캐시 저장을 막는다](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control#no-store). 공개 API에 문서 경로나 다운로드 우회 주소를 두지 않는다. 기존 호스트가 없으면 같은 접근 제어를 적용할 수 있는 사내 사설 서버를 검토한다.

문서 게시와 외부 API 준비는 병행할 수 있다. 웹 접근 제한만으로 이미 내려받은 명세의 반출까지 통제할 수는 없다.

## 2. 개인 AWS와 외부 시험 빌드

### Lightsail 구성과 비용

[기존 서버](001-aws-guardrails.md#r1r2-적용-내용)는 개인 AWS 서울 리전의 Linux Lightsail 한 대다. 마지막 기록상 TCP 443은 관리망 한 곳에만 열려 있다. [설치 설정](../../deploy/personal/install.sh)은 `account` 모드이고 [내부 모의 계정](../../deploy/personal/Caddyfile)은 클라이언트 ID 하나만 받는다. 첫 등록에는 서버 모드 변경과 서로 다른 클라이언트 ID 두 개가 필요하다.

| 검토안 | 월 기본료 합계 | 영향 |
| --- | --- | --- |
| 기존 512MB 한 대 전환 · 우선 검토 | 5 USD | 기존 모의 서비스·DB를 백업하고 중지한 뒤 전용 서비스와 새 DB로 전환한다. 모의 시험은 로컬에서 계속한다. |
| 별도 512MB 또는 1GB 한 대 추가 | 10 또는 12 USD | 기존 모의 환경과 방화벽을 유지할 수 있다. [기존 비용 목표](001-aws-guardrails.md#목표와-범위)에 여유가 없어 추가 예산을 검토한다. |

2026-12-16 [Lightsail 공인 IPv4 포함 Linux 요금](https://aws.amazon.com/lightsail/pricing/) 기준이다. 세금, 도메인, 백업과 초과 전송료는 별도다. [중지 중에도 과금](https://aws.amazon.com/lightsail/faq/)된다. 한 대 전환 시 서버 밖에서 빌드하고 재접속 부하, 메모리 여유와 디스크 증가량을 확인한 뒤 규모를 정한다. 현재는 기존 서버에 별도 서비스로 공존시켰다.

### 연결 경로

1. [launcher-web](../integration/launcher.md#설정-화면과-네이티브-연동)은 WebView2 브리지로 launcher-native에 QR 발급을 요청하고 이미지를 표시한다. 서버 주소와 로그인 자격은 QR에 넣지 않는다.
2. launcher-native와 [휴대폰 앱](../integration/mobile.md)은 각각 같은 고정 HTTPS 주소로 접속한다. 휴대폰에서 PC 이름을 확인하고 등록을 확정하면 PC가 `WSS /v1/agent`에 연결한다. 앱은 `WSS /v1/app/events`를 구독하고 HTTPS로 명령을 보낸다. PC에 수신 포트를 열거나 공유기를 설정할 필요가 없다.
3. Lightsail에 [고정 IPv4](https://docs.aws.amazon.com/lightsail/latest/userguide/lightsail-create-static-ip.html)를 연결하고 시험 전용 도메인을 지정하는 안을 권장한다. 기존 동적 IP가 바뀌면 SSH 대상과 인증서도 달라진다. 변경 전후에 관리 경로와 호스트 키를 대조한다. 시험 도메인과 기존 IP 주소로 같은 자격을 보내지 않는다.

### 서버 배포안

아래는 독립 설치 검토안이다. 실제 서울 배포는 [공존 구성](#서울-시험-서버와-런처-v4)을 사용한다.

- **인터넷 경계** · Caddy의 시험 도메인에서만 TCP 443으로 Link API와 두 WSS 경로를 제공한다. TCP 80은 [HTTP-01 인증서 발급·갱신](https://caddyserver.com/docs/automatic-https)에만 사용하고 TCP 22는 관리망으로 제한한다. [Lightsail 방화벽](https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-firewall-and-port-mappings-in-amazon-lightsail.html)의 IPv4·IPv6 규칙과 사설 경로를 따로 점검한다. 문서·Swagger, 관리·시험 콘솔, 기존 모의 계정과 8787·9443 포트는 공개하지 않는다.
- **서비스** · [설치 스크립트](../../deploy/first-pc/install.sh)는 기존 `account` 설치와 별도 경로에 [서버](../../deploy/first-pc/link-first-pc.service)와 [프록시](../../deploy/first-pc/link-first-pc-proxy.service)를 준비한다. 기존 서비스 중지, 새 서비스 기동·활성화, DNS·방화벽 변경은 수행하지 않는다. 두 조합이 같은 포트를 사용하므로 동시에 기동하지 않는다. 서버는 `LINK_MODE=first-pc`, `LINK_BIND=127.0.0.1`, `LINK_TRUST_PROXY=1`로 [프록시가 전달한 주소](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#defaults)에 [IP별 한도](../../crates/server/src/limits.rs)를 적용한다. [Compose](../../compose.yaml)와 [기존 개인 설치](../../deploy/personal/install.sh)는 그대로 유지했다.
- **데이터** · `/var/lib/link-first-pc/first-pc.sqlite3`에 [첫 등록 전용 SQLite](../../crates/server/src/store.rs)를 만든다. 기존 모의 DB를 재사용하지 않는다. 기기 자격 해시, 계정 식별자, PC 이름과 명령 이력이 남으므로 백업 접근자·보관 기한·시험 종료 시 처리 방법을 정한다.
- **운영** · 갱신 후 인증서 만료 시각, 접속 PC 수, 재접속, 인증 오류·요청 제한, 명령 실패·결과 불명과 비용을 확인한다. [계정 예산](001-aws-guardrails.md)은 이메일로 경고한다. 서울 서버는 자동 차단·삭제 대상에서 제외한다. 문서에만 [별도 비용 차단](../../deploy/docs/README.md#월-비용과-자동-차단)을 적용한다.

### 계정 정보와 외부 시험 조건

현재 [Link 인증](../../crates/server/src/auth.rs)은 PC와 앱의 액세스 토큰과 `Client-Id`를 받아 서버 키로 `POST /accounts/info`를 호출한다. [계정 API](../../../uneekor-api/src/accounts/auth/auth.service.ts)의 응답에는 Link가 읽는 `account_uid`·`client_id` 외에 이메일과 프로필도 포함된다. 이 구조로 배포하면 토큰을 DB에 기록하지 않아도 개인 AWS가 토큰과 계정 응답을 처리하게 된다. **현재 개인 AWS에 실계정 토큰이나 회사 API 키를 보내지 않는다.**

1. **모의 검증** · [전용 Caddyfile](../../deploy/first-pc/Caddyfile)은 루프백 9443에서만 PC·앱 두 세션을 같은 계정으로, 거절 시험용 세션을 다른 계정으로 확인한다. [최초 설치 때 생성한 자격](../../deploy/first-pc/make-mock.py)은 [systemd의 LoadCredential](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html#Credentials)로 전달한다. [배포 설정 시험](../../README.md#첫-등록-서버-배포-설정-검증)에서는 실제 오너로 로그인한 일반 런처를 사용하지 않는다.
2. **시험 계정 연동** · 계정 API 담당자와 개인 AWS에서 처리 가능한 토큰·응답 범위, 시험 전용 키 발급·회수, 보관 범위를 확인한다. 허용되면 전용 HTTPS `LINK_ACCOUNT_URL`과 서버 전용 `LINK_API_KEY_FILE`을 사용한다. 런처의 키나 환경 파일은 복사하지 않는다. 허용되지 않으면 개인 AWS는 모의 검증까지 사용하고, 회사 측에서 Link 전용 자격만 발급·검증하는 별도 연동을 검토한다. 이 대안은 미구현이다.
3. **외부 공개 전** · 시험 참여 계정만 허용하는 방안을 제안한다. 현재 허용 목록은 없다. 적용 시 서버가 검증한 계정을 기준으로 HTTP, 양쪽 WSS 연결과 재인증, 시작 허가를 모두 검사한다. 허용 목록은 로그인 토큰의 서버 유입을 막지 못하므로 2번의 판단이 먼저다. 토큰, QR, 계정 응답 원문은 로그·오류 수집·인계 자료에서 제외한다.

현재 계정별 첫 PC 한 대와 휴대폰 한 대만 등록할 수 있다. 테스터마다 별도 계정을 쓰고 각자 PC와 휴대폰에서 같은 계정, 서로 다른 클라이언트 ID를 사용한다. 사전 검증과 실제 앱 검수에는 각각 미등록 계정을 준비한다. 추가·교체·해제와 OTP는 후속 범위다.

### 런처 빌드와 모바일 연동 전 인계

1. **launcher-web** · 2026-12-16 결정에 따라 같은 시험 PC에서 [개발 서버](../../../uneekor-launcher-web/README.md#commands)를 `pnpm dev`로 실행한다. 3004번 포트가 준비된 뒤 Debug 런처를 열고 [브리지](../../../uneekor-launcher-web/src/queries/settings/native/link-settings.ts)로 설정 QR을 발급한다. 웹 정적 빌드와 WPF 동봉은 생략한다.
2. **launcher-native** · [LinkSession.cs](../../../uneekor-launcher/UneekorLauncher/Link/LinkSession.cs)의 `FirstOrigin`과 `RunAsync`에서 로컬 Debug 전용 CA와 외부 시험용 시스템 인증서 검증을 분리한다. 외부 빌드에는 지정한 HTTPS 원점만 허용한다. 임의 주소·인증서 교체나 코드 승인 서버로의 자동 전환을 허용하지 않는다. [LinkClient.cs](../../../uneekor-launcher/UneekorLauncher/Link/LinkClient.cs)의 확장 제어는 로컬 Debug 전용이다. 초기 v1 검증 후 서울 서버에 v4를 적용했다. v2·v3는 로컬 시험에만 사용한다.
3. **시험 클라이언트** · [로컬 도구](../../scripts/wpf-first-pc/controller.mjs)는 웹 설정 QR과 트레이 등록 창을 지원한다. 서울 시험에는 고정 HTTPS 원점과 별도 시험 자격을 사용한다. 앱 역할의 별도 세션으로 미리보기·명시적 확정·온라인 대기·창 복원·결과 조회를 확인한다.

## 3. 전달 전 검수표

| 단계 | 통과 기준 | 현재 상태 |
| --- | --- | --- |
| 문서 열람 | 등록한 공인 IP에서 안내·Swagger·WebSocket 명세와 정적 파일이 로그인 없이 열린다. | 실제 20개 경로 200과 빌드 바이트 일치 확인 |
| 문서 차단 | 등록되지 않은 공인 IP에서는 본문, `http.html`, `openapi.yaml`, `openapi.json`, `spec.js`와 정적 자산 모두 403이다. 원본 직접 접근은 항상 차단된다. | 전체 차단 당시 20개 경로 403. 개방 후 S3 원본 2개 403과 WAF 기본 차단·허용 1개 확인. 다른 공인 IP에서 실접속 미검증 |
| 외부 접속과 권한 | 집 PC와 이동통신망에서 IP 예외 없이 TLS 검증, `/healthz` 204, 미인증 기기 조회 401을 확인한다. 다른 계정의 QR 미리보기는 404, 제어 자격 없는 명령은 403이어야 한다. | 공인 TLS와 허용망 통과, 다른 망 검증 전 |
| 런처 등록 | 외부 PC의 지정 빌드에서 오너로 로그인해 설정 QR을 발급·취소한다. 만료·취소·재사용 QR을 거부한다. 확정과 온라인을 구분하며 런처 재시작 후 같은 PC로 돌아온다. | [개발 서버와 모의 오너](#개발-서버와-설정-qr-검증)로 취소·전환·등록·연결 확인, 일반 런처 설정과 외부 검증 전 |
| 인계 전 제어 | 외부 시험 클라이언트가 등록을 확정하고 온라인 PC에 `launcher.open`을 보낸다. 트레이의 창이 보이고 WSS 구독과 HTTP 조회의 명령 ID, `succeeded / window_visible`, 관찰 시각이 일치한다. | 서울 서버와 격리 WPF 실창에서 [v4 명령 5종 검증](#서울-시험-서버와-런처-v4) |
| 서버 복구 | 서버 재시작 뒤 미확정 QR은 무효이고 기존 등록·명령 결과는 유지된다. 재접속 후 동일 요청 키는 중복 실행 없이 같은 ID를 돌려준다. 새 명령은 정상 처리된다. | [모의 검증 통과](#첫-등록-서버-패키지-검증), 서울 서버 재시작 후 등록 및 창 복원 통과 |

**인계 후 [모바일 공동 검수](../integration/README.md#공동-검수표)** · LTE·5G 휴대폰 카메라로 집 PC의 설정 QR을 스캔해 등록을 확정한다. 앱에서 같은 창 복원과 결과 표시를 확인한다. 양쪽 개별 로그아웃 후 기존 권한으로 새 명령이 실행되지 않는지 확인하고 [RN 로그아웃 과제](008-device-registration.md#rn-로그아웃-후속-과제)와 함께 기록한다.

### 전환과 복구

- 기존 서버를 전환할 때는 관리망 제한 상태에서 방화벽 규칙, 실행 파일, 서비스·Caddy 설정을 보관한다. 쓰기를 멈추고 [WAL을 포함한 SQLite 디렉터리](https://www.sqlite.org/wal.html) 전체를 보호된 별도 위치에 백업한다. 새 서비스에서 도메인·TLS, 인증 거절, 명령 왕복, 복구를 확인한 뒤 443 공개를 진행한다.
- 인증·명령 권한에 문제가 생기면 외부 443을 관리망으로 제한하고 기존 소켓도 종료한다. SSH를 유지하고 직전 호환 서버·런처 조합을 복구한다. DB 복원이 필요하면 같은 모드의 백업과 자격 회수 내역을 대조한다. 모의 서버로 돌아갈 때는 시험 도메인의 요청을 차단하고 모의 설정·DB와 관리망 제한을 함께 복원한다.
- 문서 접근 제한이 실패하면 게시를 중지하고 모든 경로의 접근 정책을 다시 점검한다. 문서 내용 오류는 직전 정적 빌드로 되돌린다.

## 다음 작업

아래는 [일반 Debug F5 연결과 프론트 개발자용 ZIP](#일반-debug-f5-연결과-프론트-개발자용-zip) 이후의 후속 검수와 운영 과제다.

1. **Link·런처 담당** · 사용 중인 런처와 충돌하지 않는 환경에서 [일반 Debug 런처와 개발 서버](../../README.md#런처-설정에서-첫-pc-등록)로 실제 오너 로그인, 설정 QR 발급·취소와 오너 전환을 검증한다. [시험 클라이언트](../../README.md#wpf-실계정-첫-등록-시험)로 설정 QR을 확정하고 트레이에서 창을 복원한다. 실제 센서 연결·해제와 별도 PC를 검수한다.
2. **계정·인프라 담당과 확인** · 개인 AWS의 시험 계정 처리 범위와 전용 키를 확인한다. [문서 열람](#aws에서-개발-문서-공유)은 지정한 공인 IPv4와 다른 주소의 응답을 구분해 검수한다.
3. **개인 AWS 소유자와 결정** · 허용망 범위와 장기 도메인, 운영 기간, 갱신·백업·장애 대응 담당자를 정한다.

## 검증 기록

아래는 서울 배포 이전의 검증 이력이다. 최신 상태는 [서울 시험 서버와 런처 v4](#서울-시험-서버와-런처-v4)를 따른다.

2026-12-16 · Windows x64, Node 24.22.1 · 위 작업본과 기존 로컬 Debug 시험 바이너리로 재검증했다.

- [문서 검사](../../scripts/api-docs/docs.test.mjs) 6건과 정적 빌드가 통과했다. 시작 화면에 설정 QR 진입 경로, 지원 빌드와 공동 검수표를 반영했다. Swagger는 읽기 전용이다.
- [로컬 첫 등록 시험](../../README.md#첫-pc와-휴대폰-등록-시험)에서 QR 취소·단일 확정, 다른 계정 또는 발급한 클라이언트의 스캔 거절, 재시작 후 등록 복원과 명령 재시도를 확인했다. 시작 허가 전에 앱이나 런처의 세션을 폐기하면 명령이 실행되지 않았다. [WPF 자동 시험](../../README.md#wpf-첫-등록-자동-시험)에서 QR 발급·취소, 오너 전환, 자격 복원과 모의 명령 결과를 확인했다.
- 기존 시험은 루프백, 임시 인증서와 임시 DB를 사용했다. 실제 웹 설정의 일반 오너 로그인, 외부 PC·휴대폰, 사내 문서망과 Lightsail 배포는 이번 검증에 포함하지 않았다. AWS 리소스, DNS, 방화벽, 런처 빌드와 모바일 앱을 변경하지 않았다.

### 첫 등록 서버 패키지 검증

2026-12-16 · `12081c5` 기반 작업본 · [Linux 패키지 생성](../../scripts/package-first-pc.py)과 [배포 설정 검사](../../scripts/account-qr/deployment.mjs)를 추가했다.

| 산출물 | SHA-256 |
| --- | --- |
| `target/link-first-pc-linux-amd64.tar.gz` | `2100068017378385baaef4092bc7ac90a3298120e13d3303c72928a214b7bc37` |
| 패키지의 `link-server` · x86_64 Linux musl | `820ca73941774727ca25b3fe91be354c4f0f664e0019ec5c1ebdbb2b88c94ac3` |

- Windows x64에서 Rust 형식 검사와 워크스페이스 테스트 16건, Node 24.22.1의 계정·등록·컨트롤러·문서 테스트 46건, 기존 첫 등록 시험과 새 배포 설정 시험이 통과했다. 새 시험은 Caddy 2.11.9의 배포 설정을 변환하고 임시 포트와 내부 인증서로 같은 경로를 실행했다.
- 같은 계정의 PC와 앱이 각자 다른 클라이언트 ID로 등록했다. 다른 계정의 스캔 404, 발급한 클라이언트의 스캔 403, 토큰과 클라이언트 ID 불일치 401, 제어 자격 없는 명령 403을 확인했다. 전달 IP 헤더를 바꿔도 같은 IP에서 5번째 발급 요청은 429였다. 서버를 중지해도 문서·콘솔·계정 경로는 404였고 API의 502 오류 로그에는 시험 인증 헤더 값이 없었다.
- 외부 네트워크를 끈 [Ubuntu 24.04 최소 이미지](https://cloud-images.ubuntu.com/minimal/releases/noble/release/)에서 패키지 해시를 대조했다. 초기 압축본의 서비스 파일 권한 경고를 수정했다. 최종본은 systemd 255의 설정 검사와 두 서비스 기동을 통과했다. 설치만으로는 기동하지 않았고 실행 중 덮어쓰기를 거부했다. 중지 후 재설치해도 모의 자격을 유지했다. 서버 8787과 계정 9443은 루프백에서만 수신했다.
- Ubuntu에서 배포 설정 그대로 기동을 확인한 뒤, 격리 환경에서만 시험 도메인의 인증서 발급자를 내부 CA로 바꿨다. Windows와 Ubuntu 모두 서버 재시작 후 미확정 QR은 404였고 확정한 PC·앱 자격은 같은 기기 ID로 복원됐다. 모의 런처의 `launcher.open` 접수 202, WSS와 HTTP의 명령 ID·`succeeded / window_visible`·관찰 시각 일치를 확인했다. 재시작 후 오프라인·재접속 상태에서 같은 키는 원래 결과를 반환했고 새 키의 명령도 성공했다.
- 공인 인증서 발급·갱신, 실제 창 표시, 외부망 접속과 개인 AWS 전환은 미검증이다. 기존 AWS 서비스, DNS·방화벽, 실행 중인 런처와 모바일 앱은 변경하지 않았다.

### 개발 서버와 설정 QR 검증

2026-12-16 · Windows x64, Node 24.22.1, .NET 8 WPF · 위 세 저장소의 작업본으로 시험했다. 기존 `uneekor-launcher-web` 개발 서버의 `http://localhost:3004/settings/link/` 응답은 200이었다. 실행 중인 일반 Debug 런처와 개발 서버를 유지했고 일반 런처 DLL의 SHA-256은 전후 모두 `FC3BC073F61AC6F45E073170C93B020937BB122D8FAB2FE45E619E282071FAAB`였다.

- [WPF 자동 시험](../../README.md#wpf-첫-등록-자동-시험)을 통과했다. 추가로 격리 WebView2에서 개발 서버의 설정 화면을 열었다. 네이티브의 Link 소스와 설정 메시지 처리기를 사용하고, 계정 API·세션 복원과 장비 응답을 모의 처리했다. 이 별도 시험 호스트는 자동 시험 명령에 포함되지 않는다.
- 모의 오너 A → B → A로 전환했다. A가 화면에서 취소한 QR, 전환 전 A의 QR, B의 QR을 A의 앱 세션에서 미리보기 하면 모두 404였다. A로 복귀해 새로 발급한 QR은 PC 이름과 남은 시간이 보였고 확정 후 QR이 사라지고 등록·연결 상태가 표시됐다. 세션 종료 뒤 오프라인을 확인했다.
- [판독기](../../scripts/wpf-first-pc/ReadRegistration.ps1)에 개발 서버의 설정 경로와 등록 이미지 이름 확인을 추가했다. 트레이 창이 열려 있으면 기존처럼 그 창만 검사한다. 격리 시험에서는 프로세스 대상을 시험 호스트로 바꾼 사본으로 한국어 화면의 등록 이미지만 읽어 원본과 메모리에서 대조했다.
- [TypeScript 시험 클라이언트](../../scripts/wpf-first-pc/controller.mjs)가 판독한 QR로 미리보기, 등록 확정, 온라인 대기, v1 `launcher.open` 1회를 수행했다. 모의 창 응답의 WSS와 HTTP 결과는 모두 `8e66f5e1-45fa-4ca3-adbe-72334ffded17` · `succeeded / window_visible` · 관찰 `1797395514027` · 서버 기록 `1797395514029` ms였다. 확정한 QR 재사용은 404였다. 컨트롤러 3건과 API 문서 6건, 문서 빌드가 통과했다.
- 일반 Debug 런처에서 실제 오너로 설정 QR을 발급해 창을 복원하는 시험과 휴대폰 카메라 검수는 남아 있다. 외부 서버나 모바일 앱을 변경하지 않았다.
