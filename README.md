# Uneekor Link

휴대폰에서 등록한 PC의 런처를 열고 결과를 확인하는 제품의 개발 골격이다. [제품 기획과 단계별 통과 기준](docs/remote-control.md)에 Windows 창 표시, Live Range 공존, 기기 등록, GameDay와 텍스트·음성 확장 계획을 기록했다.

작업을 이어갈 때는 [인계 현황](docs/handoff.md)에서 현재 단계와 다음 작업을 확인한다. [개발과 인계](docs/workflow.md)에 단계별 기준과 작업 문서 양식이 있다. 코드를 변경하거나 리뷰할 때는 [프로젝트 작업 규약과 스킬](AGENTS.md)을 따른다.

| 구성 | 현재 동작 |
| --- | --- |
| [공유 프로토콜](crates/protocol/src/lib.rs) | 버전 1 메시지, `launcher.open`, 명령 상태, 시작 기한, 허용된 결과 |
| [중앙 서버](crates/server/src/main.rs) | Axum HTTP·WebSocket, SQLite 기기·요청·결과 저장, 한 PC의 진행 중 명령 합치기, 만료와 단절 복구 |
| [런처 직접 연결 예제](examples/launcher/LinkClient.cs) | .NET 8 ClientWebSocket, 기기 인증, 하트비트·재접속, 실행 기록과 결과 재전송. WPF 창 처리는 런처에서 연결한다. |
| [PC 공통 모듈](crates/windows-agent/src/lib.rs) | 서버로 연결, 하트비트·재연결, 실행 전 기록, 관찰 결과 저장·재보고, 같은 저널의 중복 사용 차단 |
| [RN 클라이언트](packages/mobile-client/src/index.ts) | 의존성 없는 TypeScript 기기·명령 조회, 런처 열기 요청, 초기 스냅샷·실시간 갱신·재연결 |
| [HTML 테스트 페이지](scripts/console/index.html) | Node 24에서 RN 클라이언트를 사용해 PC 등록 승인, 기기별 런처 열기, 실시간 로그와 결과 확인 |

제품은 [런처 직접 연결](#런처-직접-연결-시험)을 우선한다. 개인 AWS 테스트 서버는 모의 계정에서 [WPF 런처 시험](#wpf-런처-시험), 모의 기기와 C# 콘솔 예제를 지원한다. 기본 개발 모드는 [별도 EXE](crates/windows-agent/src/main.rs)를 `--simulate`로 시작하는 모의 PC다. [C# DLL 예제](#pc-연결-방식-전환-시험)도 모의 전용이다. 개발 모드는 루프백 PC 한 대, 계정 모드는 계정별로 등록한 PC를 지원한다.

모바일 앱 없이 AWS에서 등록한 PC까지 확인하려면 [HTML 테스트 페이지](#html-테스트-페이지) 또는 [PC 지정 CLI](#모바일-앱-없이-특정-pc로-명령-보내기)를 사용한다. 런처 담당자는 [직접 연결 명세와 메시지 예시](docs/work/004-launcher-direct.md)를 참고한다.

## HTML 테스트 페이지

기존 개인 AWS 테스트 서버에 접속하는 관리 PC에서 Node 24 이상으로 실행한다. [개인 서버 검증 절차](#배포-준비와-검증)의 AWS CLI 프로필과 전용 SSH 설정, 등록된 호스트 키, 허용망이 필요하다. `--personal`은 계정·인스턴스·SSH 대상과 HTTPS 상태를 대조한 뒤 모의 계정 자격만 읽는다. 배포나 서버 재시작은 필요 없다.

```powershell
node scripts/console/server.mjs --personal
```

1. [로컬 페이지](http://127.0.0.1:8790/)를 연다. **서버 연결됨**은 AWS 구독의 최신 목록을 받았다는 뜻이다. PC마다 온라인 상태를 별도로 표시한다.
2. [모의 PC](#계정-모드에서-모의-pc-연결) 또는 아래 임시 예제에서 발급한 이름과 코드 12자리를 5분 안에 입력하고 **등록 승인**을 누른다. PC가 자격을 교환하면 목록에 나타난다. 같은 이름은 기기 ID로 구별한다.
3. 대상 PC를 선택하고 온라인일 때 **런처 열기**를 누른다. 계정의 최근 명령 20건 중 선택한 PC의 마지막 결과, 명령 ID, PC 관찰 시각과 서버 기록 시각을 확인한다. 시각은 브라우저 현지 시각이다. 응답이 끊기면 같은 탭에서 **같은 요청 재시도**를 누른다. 새로고침해도 응답 대기 중인 기기별 `request_key`를 유지한다.
4. 브라우저 탭을 숨기면 구독을 해제하고 다시 열면 최신 목록을 받는다. 로컬 서버는 같은 PC의 다른 프로세스에서도 사용할 수 있으므로 신뢰하는 관리 PC에서만 실행하고 종료할 때 터미널에서 Ctrl+C를 누른다.

### 임시 PC로 AWS 통신 확인

이미 빌드한 경우 첫 두 줄을 생략한다. 페이지를 실행한 터미널은 두고 다른 PowerShell에서 아래 두 예제 중 하나를 실행한다. 동시에 시험할 때는 각 예제를 별도 터미널에서 실행한다.

```powershell
cargo build --locked -p link-windows-agent
dotnet build examples/launcher/Launcher.csproj --artifacts-path target/dotnet

node scripts/console/test-pc.mjs simulator --personal --once
node scripts/console/test-pc.mjs launcher --personal --once
```

[임시 PC 도구](scripts/console/test-pc.mjs)는 등록 요청과 교환을 맡고, 발급받은 기기 자격으로 예제를 실행한다. `--once`는 첫 명령 저장 확인 45초 후 등록을 해제한다. 여러 번 시험할 때는 생략한다. Ctrl+C 또는 등록 후 10분 경과 시에도 해당 기기만 해제한다. 강제 종료 시 해제가 누락될 수 있으므로 터미널의 해제 확인 메시지와 PC 목록을 확인한다.

2026-12-15 [AWS 브라우저 검증](docs/work/005-html-console.md)에서 모의 PC는 `succeeded / simulated_window_visible`과 관찰 시각을, C# 예제는 `failed / occupancy_unknown`과 빈 관찰 시각을 반환했다. [격리 WPF 검증](docs/work/006-wpf-integration.md#검증-기록)에서는 실제 메인 창의 `window_visible`과 관찰 시각을 확인했다.

### WPF 런처 시험

수정된 `uneekor-launcher` 소스로 빌드한 시험 PC에서만 사용한다. 배포본에는 반영하지 않았다. 빌드 전 [출력 폴더 삭제와 프로세스 종료 주의사항](docs/work/006-wpf-integration.md#새-대화에서-시작할-곳)을 확인한다. 현재 모의 계정은 런처에 로그인한 사용자와 요청자가 같은 사람인지 확인하지 않는다.

1. 관리 PC에서 위 HTML 페이지를 실행한다. 시험 런처를 시작할 PowerShell에만 `$env:UNEEKOR_LINK_TEST_ORIGIN = 'https://<기존 테스트 서버 주소>'`를 지정한다. 경로·쿼리·계정 정보는 넣지 않는다. 모의 계정 자격은 관리 PC에서만 사용한다.
2. 같은 셸에서 시험 런처를 실행하고 로그인한다. 최초 등록 창에 표시된 `WPF-` 이름과 코드 12자리를 5분 안에 HTML에서 승인한다. 승인 후 기기 ID와 온라인 여부를 확인한다. 코드가 만료되면 다시 로그인한다.
3. 트레이 또는 최소화 상태에서 **런처 열기**를 누른다. 이미 보이면 상태만 확인한다. 복원할 때 로컬 앱 연결이나 실행 중인 시뮬레이터가 있으면 `simulator_busy`, 점유를 확인할 수 없으면 `occupancy_unknown`을 반환한다. Windows 잠금 중에는 `session_locked`를 반환한다.
4. 로그아웃하거나 완전히 종료하면 오프라인이 된다. 시험을 끄려면 해당 셸을 닫거나 `Remove-Item Env:UNEEKOR_LINK_TEST_ORIGIN` 후 런처를 다시 시작한다. 등록은 별도로 관리 PC에서 [소유자 API](docs/work/004-launcher-direct.md#기기-등록과-인증)로 해당 시험 기기만 해제한다. 런처가 401을 받으면 저장 자격을 지우고 재접속을 중지한다.

기기 자격은 Windows 사용자 DPAPI로 보호하고 `%LOCALAPPDATA%\Uneekor\LinkTest` 아래 서버와 로그인 계정별로 나눠 보관한다. 실행 기록은 기기 ID별로 남긴다. 시험용 주소를 설정하지 않으면 Link 연결을 시작하지 않는다.

다른 테스트 계정 서버에서는 두 도구 모두 `--personal`을 생략하고 Node 프로세스에만 `LINK_ORIGIN`(HTTPS), `LINK_ACCESS_TOKEN`, `LINK_CLIENT_ID`를 제공한다. 브라우저에 계정이나 기기 토큰을 입력하지 않는다. 로컬 서버 검사는 `node --test scripts/console/server.test.mjs scripts/ip.test.mjs`로 실행한다.

### 휴대폰 한 대로 런처 열기

[WPF 런처 시험](#wpf-런처-시험)에서 승인한 `launcher` 기기 ID를 사용한다. 신뢰하는 시험 PC에서만 실행한다. **8790 관리 콘솔과 8792 승인 화면은 공유하지 않는다.** AWS 계정 자격은 관리 PC에 둔다.

#### USB 없는 LTE 시험

Android에서 USB를 빼고 Wi-Fi·테더링·VPN을 끈다. 휴대폰에 앱 설치나 USB 디버깅은 필요 없다. 관리 PC에는 개인 프로필과 전용 SSH 설정, `scripts/.env` 키와 Node 24가 필요하다. [시험 도구](scripts/phone/wireless.mjs)는 임시 443 허용과 AWS 시험 화면 배포, 적용 및 복구 시 프록시 재시작을 포함한다. 이때 기존 연결이 잠시 끊길 수 있으므로 [007 시험 범위](docs/work/007-lte-direct.md#usb-없이-시작하는-절차)를 승인받은 회차에만 실행한다.

```powershell
npm ci --prefix scripts/phone --ignore-scripts
$env:LINK_LAUNCHER_ID = '<등록된 온라인 런처 기기 ID>'
node scripts/phone/wireless.mjs --personal
```

1. QR 의존성이 설치돼 있다면 첫 줄은 생략한다. 온라인 런처가 한 대뿐이면 기기 ID 설정도 생략할 수 있다. **PC**에서 [승인 화면](http://127.0.0.1:8792/)을 열고 대상 ID를 확인한다. 휴대폰 카메라를 준비한 후 **첫 QR 표시**를 누른다.
2. **휴대폰**에서 15초 안에 첫 QR을 스캔하고 주소를 연다. 일회성 HTTP 페이지에 보이는 6자리 번호를 PC에 입력한다. 이 화면에서는 로그인 정보나 다른 값을 입력하지 않는다. 번호가 틀리면 허용하지 않는다.
3. 잠시 후 PC에 나타나는 **두 번째 QR**을 스캔한다. 주소는 개인 AWS의 HTTPS `/phone/`이며 일회용 초대가 필요하다. 인증서 경고가 나오면 중지한다. 양쪽에 새로 표시된 번호가 같을 때만 2분 안에 PC에서 승인한다.
4. 휴대폰에서 **런처 열기**를 누른다. PC 창과 양쪽 명령 ID, 휴대폰의 `succeeded` 및 `window_visible`을 확인한다. 런처를 최소화하고 다른 창을 최대화한 상태에서 다시 눌러 실제로 런처가 드러나고 기존 포커스가 유지되는지 확인한다. 휴대폰은 AWS로 직접 요청하고 PC의 브라우저는 승인만 담당한다.
5. PC에서 **시험 종료 및 원복**을 누르고 터미널에서 임시 경로와 방화벽 원복 결과를 확인한다. 창만 닫으면 즉시 종료되지 않는다. 휴대폰 세션은 발급 시점부터 최대 8분이다. 중단 시 [회수 기록](#android-lte-직접-접속-시험)과 [프록시 복구 절차](docs/work/007-lte-direct.md#usb-없이-시작하는-절차)를 확인한다.

#### USB 또는 사설망 중계 시험

[휴대폰 중계](scripts/phone/server.mjs)는 127.0.0.1의 8791(휴대폰 화면)과 8792(PC 승인)에만 바인딩한다.

**Android USB 시험**에는 Node 24 이상, USB 디버깅을 허용한 본인 Android 한 대와 Chrome이 필요하다. 휴대폰에서 PC까지는 USB, PC에서 AWS까지는 기존 허용망 HTTPS를 쓴다.

```powershell
adb devices -l
adb reverse --list
adb reverse --no-rebind tcp:8791 tcp:8791
$env:LINK_LAUNCHER_ID = '<등록된 런처 기기 ID>'
node scripts/phone/server.mjs --personal --usb
```

1. 기기 한 대만 `device`인지 확인하고 기존 8791 매핑이 있으면 덮어쓰지 않는다. [PC 승인 화면](http://127.0.0.1:8792/)에서 대상 ID를 확인하고 **연결 시작**을 누른다.
2. 휴대폰 Chrome에서 `http://localhost:8791/`을 열고 **USB 연결 요청**을 누른다. PC와 휴대폰의 6자리 번호가 일치할 때만 2분 안에 PC에서 승인한다. USB 모드는 localhost 전용이며 기기의 다른 앱도 연결을 시도할 수 있다. 승인한 브라우저에서만 15분간 명령을 보낼 수 있다.
3. 휴대폰에서 **런처 열기**를 누르고 창과 결과를 확인한다. 응답이 불확실하면 **같은 요청 재시도**를 누른다. PC에서 **서버 전송 차단**을 누르면 이 중계만 AWS 요청을 중지한다. 복구 후 자동 실행되지 않는지 확인한다.
4. PC에서 **연결 폐기** 후 Ctrl+C로 중계를 종료한다. 이번에 추가한 매핑만 `adb reverse --remove tcp:8791`로 해제하고 `adb reverse --list`로 확인한다. 시험용 WPF 등록도 위 절차로 해제한다.

**사설망 HTTPS 시험**은 [접속 및 정책 확인](docs/work/006-wpf-integration.md#준비와-구현-순서) 후에만 진행한다. 승인된 프록시가 허용한 폰 한 대만 8791로 전달하고 원래 Host를 보존하며 `X-Forwarded-Proto: https`와 단일 `X-Forwarded-For`를 실제 연결 정보로 덮어써야 한다. 중계 자체는 프록시나 VPN을 구성하지 않는다.

```powershell
npm ci --prefix scripts/phone --ignore-scripts
$env:LINK_PHONE_ORIGIN = 'https://<전용 HTTPS 호스트와 포트>'
$env:LINK_PHONE_IP = '<허용한 휴대폰의 사설망 IPv4>'
$env:LINK_LAUNCHER_ID = '<등록된 런처 기기 ID>'
node scripts/phone/server.mjs --personal
```

PC에서 **연결 시작**을 누르고 휴대폰으로 일회용 QR을 스캔한다. 이후 번호 대조와 종료 절차는 USB와 같다. 종료 시 전용 공유와 임시 접근 권한도 해제한다. 로컬 검사는 QR 의존성 설치 후 `node --test scripts/phone/server.test.mjs`로 실행한다.

## 런처 직접 연결 시험

[.NET 8 콘솔 예제](examples/launcher/Program.cs)는 Rust DLL 없이 `/v1/agent`에 연결한다. [로컬 TLS 검사 준비](#tls와-배포-후-검증) 후 아래 명령을 실행하면 임시 서버와 계정, 인증서, 기기 자격을 만들어 검증하고 정리한다. Windows에서 .NET 8 대상 빌드와 실행이 가능한 SDK를 사용한다.

```powershell
cargo build --workspace --locked
dotnet build examples/launcher/Launcher.csproj --artifacts-path target/dotnet
node scripts/smoke-account.mjs --launcher
```

로컬에서 `--launcher`를 사용하면 같은 이름의 모의 기기 지정 검사에 이어 기기 모드 구분, C# WSS 명령 수신, 미확인 결과 재전송, 서버 재시작 후 재접속, 하트비트와 등록 해제를 검사한다. 콘솔에는 점유 정보가 없으므로 **`failed / occupancy_unknown`이 정상**이다. 실제 UI 서비스 연결 후에만 `window_visible`을 보고한다.

수동 루프백 시험은 [개발용 프로세스](#개발용-프로세스-실행) 예시에서 서버 시작 전에 `$env:LINK_DEV_MODE = 'launcher'`, `$env:LINK_SERVER_DB = 'state/launcher-server.sqlite3'`를 설정한다. 두 모드는 DB를 분리한다. `$linkAgent` 시작 줄을 아래로 교체하고 나머지 명령은 동일하게 실행한다. 시험 전용 PowerShell에서 진행하고 종료 후 해당 창을 닫는다.

```powershell
$linkAgent = Start-Process -FilePath 'dotnet' -ArgumentList 'target/dotnet/bin/Launcher/debug/Launcher.dll' -PassThru -WindowStyle Hidden
```

계정 서버에서는 [등록 절차](docs/work/004-launcher-direct.md#기기-등록과-인증)로 `mode: "launcher"` 기기를 새로 등록한다. 예제는 `LINK_ORIGIN`(HTTPS), `LINK_DEVICE_ID`, `LINK_AGENT_TOKEN`을 받아 실행한다. 실행 기록은 `LINK_JOURNAL_DIR` 또는 기본값 `state/launcher` 아래 기기 ID별로 보관한다. 임시 등록부터 해제까지 자동으로 확인하려면 [원격 검사](#tls와-배포-후-검증)를 사용한다.

## 개인 AWS 테스트 서버

AWS의 리전은 서버를 둘 지역이고, 인스턴스는 그 지역에서 빌리는 가상 컴퓨터 한 대다. 서울(`ap-northeast-2`) Lightsail 인스턴스에 Linux 실행 파일과 Caddy를 올리고 두 서비스를 systemd로 관리한다. 메모리 512MB에서도 빌드 부하를 피하도록 Windows에서 미리 컴파일한다. 아래 절차는 개인 모의 테스트 전용이다. 기존 Docker Compose 배포와 로컬 개발 절차는 별도로 유지한다.

### 비용과 주소

2026-12-14 서울 가격표 기준 USD, 세금·전송 초과·추가 디스크·스냅샷 제외. 무료 크레딧이 확인되기 전에는 정상 요금으로 계산한다. [Lightsail 요금](https://aws.amazon.com/lightsail/pricing/) · [무료 이용 조건](https://aws.amazon.com/free/compute/lightsail/) · [EC2](https://aws.amazon.com/ec2/pricing/on-demand/) · [EBS](https://aws.amazon.com/ebs/pricing/) · [공인 IPv4](https://aws.amazon.com/vpc/pricing/)

| 선택지 | 월 예상액 | 기준 |
| --- | ---: | --- |
| Lightsail IPv6 전용 | $3.50 | IPv4 전용 네트워크에서 직접 연결 불가 |
| Lightsail `nano_3_0` | $5 | 공인 IPv4, 2 vCPU, 512MB RAM, SSD 20GB, 전송량 1TB |
| Lightsail `micro_3_0` | $7 | 공인 IPv4, RAM 1GB, SSD 40GB, 전송량 2TB |
| EC2 Linux t4g.nano | 약 $8.18 | ARM용 별도 빌드 필요. 730시간 × ($0.0052 + IPv4 $0.005) + gp3 8GB × $0.0912 |

도메인을 구매하지 않고 [Let’s Encrypt의 약 6일짜리 IP 인증서](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)를 사용한다. [개인용 Caddy 설정](deploy/personal/Caddyfile)이 발급·갱신을 담당한다. 휴대폰과 PC 모두 같은 `https://공인IPv4`로 접속한다. 별도 DNS, 로드 밸런서, RDS, 고정 IP를 생성하지 않는다. [기본 IPv4는 중지 후 기동 시 변경된다](https://docs.aws.amazon.com/lightsail/latest/userguide/understanding-public-ip-and-private-ip-addresses-in-amazon-lightsail.html). 변경 시 기존 주소로 자격을 보내지 말고 새 IP로 설치 스크립트를 다시 실행한 뒤 클라이언트 주소와 SSH 호스트 키를 확인한다.

### 배포 준비와 검증

1. 개인 프로필로 계정을 확인하고 **비용 승인 후에만** 전용 Lightsail Ubuntu 24.04 x86_64 인스턴스 한 대를 만든다. 예시 이름은 `uneekor-link-test`다. 전용 SSH 키를 사용하고 TCP 22(SSH)와 443(HTTPS/WSS)은 관리망의 공인 IPv4 한 개(`/32`)로 제한한다. TCP 80은 HTTP-01 인증서 발급·갱신을 위해 모든 IPv4에 허용한다. UDP 443과 IPv6에는 공개 규칙을 추가하지 않는다. 8787과 9443은 외부에 열지 않는다.
2. Rust Linux musl 타깃과 cargo-zigbuild, Zig를 준비한다. Linux 호스트의 SSH 키 지문을 Lightsail에서 제공하는 호스트 키와 대조하고 전용 설정의 호스트 키 목록에 등록한다. 아래 Windows 예시에서는 전용 설정 파일을 `-F`로 지정한다. `link-personal`은 이 호스트의 ubuntu 사용자와 전용 키를 가리킨다.

```powershell
$awsArgs = @('--profile','uneekor-link-personal','--region','ap-northeast-2','--no-cli-pager')
$account = aws sts get-caller-identity @awsArgs --query Account --output text
if ($LASTEXITCODE -ne 0 -or $account -notmatch '^\d{8}4606$') { throw 'Check personal AWS account' }
$name = 'uneekor-link-test'
$ip = aws lightsail get-instance @awsArgs --instance-name $name --query instance.publicIpAddress --output text
if ($LASTEXITCODE -ne 0 -or $ip -notmatch '^\d+(\.\d+){3}$') { throw 'Check instance IP' }
$sshConfig = "$env:USERPROFILE\.ssh\uneekor-link-test\config"
$sshArgs = @('-F', $sshConfig, '-o', 'StrictHostKeyChecking=yes')
$target = ssh @sshArgs -G link-personal
if ($LASTEXITCODE -ne 0 -or $target -notcontains "hostname $ip" -or $target -notcontains 'user ubuntu' -or $target -notcontains 'port 22') { throw 'Check SSH target' }
cargo build --locked -p link-windows-agent
if ($LASTEXITCODE -ne 0) { throw 'Agent build failed' }
cargo zigbuild --locked --release -p link-server --target x86_64-unknown-linux-musl
if ($LASTEXITCODE -ne 0) { throw 'Linux build failed' }
ssh @sshArgs link-personal 'mkdir -p -m 700 ~/link-stage'
if ($LASTEXITCODE -ne 0) { throw 'Check staging directory' }
scp @sshArgs target/x86_64-unknown-linux-musl/release/link-server deploy/personal/Caddyfile deploy/personal/install.sh link-personal:link-stage/
if ($LASTEXITCODE -ne 0) { throw 'Upload failed' }
ssh @sshArgs link-personal "cd link-stage && sudo bash install.sh $ip"
if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
curl.exe -i "https://$ip/healthz"
```

3. [설치 스크립트](deploy/personal/install.sh)는 위 세 파일만 필요하다. 서버에서 Caddy 2.11.9를 다운로드해 SHA-512를 검증하고 최초 실행 시 테스트 전용 키·토큰·클라이언트 ID를 생성한다. 소스 트리, 기존 DB, 운영 키, 로컬 `.env`를 복사하지 않는다. `link-server`는 계정 모드로 루프백에서 실행하며 `https://localhost:9443/accounts/info`의 모의 계정 한 개만 사용한다. 내부 인증서는 이 서버 프로세스만 신뢰한다. 일반 사용자 계정이나 운영 자격을 입력하지 않는다.
4. HTTPS가 204를 반환하고 인증서 검증이 성공한 후 같은 PowerShell에서 아래 검사를 실행한다. 테스트 자격은 SSH로 받아 해당 프로세스에만 제공한다. 키 파일이나 토큰을 로그에 출력하지 않는다. `Restart the test link-server now`가 표시되면 180초 안에 다른 PowerShell에서 `ssh -F "$env:USERPROFILE\.ssh\uneekor-link-test\config" -o StrictHostKeyChecking=yes link-personal 'sudo systemctl restart link-server'`를 실행한다. 명령 ID와 관찰 시각을 포함한 이전 결과, 동일 키 재전송, 자동 재접속, 새 명령, 기기 해제를 확인한다. 같은 PC에서 두 클라이언트를 실행하면 인터넷 경유를 확인할 수 있다. LTE 휴대폰과 가정용 PC의 망 분리 검증은 별도다.

```powershell
& {
    $prior = $env:LINK_ACCESS_TOKEN, $env:LINK_CLIENT_ID, $env:LINK_ORIGIN
    try {
        $env:LINK_ORIGIN = "https://$ip"
        $env:LINK_ACCESS_TOKEN = ssh @sshArgs link-personal 'sudo sed -n s/^TEST_ACCESS_TOKEN=//p /etc/link-personal/test.env'
        $env:LINK_CLIENT_ID = ssh @sshArgs link-personal 'sudo sed -n s/^TEST_CLIENT_ID=//p /etc/link-personal/test.env'
        if ($env:LINK_ACCESS_TOKEN -notmatch '^[a-f0-9]{64}$' -or $env:LINK_CLIENT_ID -notmatch '^[a-f0-9]{32}$') { throw 'Check test credentials' }
        node scripts/smoke-account.mjs --remote --wait-restart
    } finally {
        $env:LINK_ACCESS_TOKEN, $env:LINK_CLIENT_ID, $env:LINK_ORIGIN = $prior
    }
}
```

### 다른 네트워크에서 테스트하기

집에서 테스트할 때는 **집 네트워크에 연결된 PC**에서 아래 명령을 실행한다. 같은 공인 IPv4를 쓰는 휴대폰도 함께 허용된다. VPN이나 LTE·5G에서는 출구 IP가 달라질 수 있다.

```powershell
node scripts/ip.mjs status
node scripts/ip.mjs add
```

- **준비** · Node 24 최신 패치와 AWS CLI 2.32 이상을 사용한다. 새 PC에는 본인이 보관한 `scripts/.env`를 안전하게 옮기고 본인만 읽을 수 있게 한다. [예시 파일](scripts/.env.example)은 형식만 보여 준다. 루트 폴더의 배포용 `.env`와 구분한다. 개인 AWS 로그인은 [AWS CLI 안내](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sign-in.html)에 따라 `aws login --profile uneekor-link-personal`로 진행한다.
- **키와 접근 권한** · [로컬 도구](scripts/ip.mjs)는 파일의 `LINK_IP_KEY`를 SHA-256으로 대조한 뒤 개인 AWS 프로필을 사용한다. 키는 이 도구의 실행을 제한한다. AWS 권한이 있는 사용자는 콘솔이나 별도 코드로 직접 변경할 수 있다. AWS 자격을 파일에 넣거나 다른 사람에게 공유하지 않는다.
- **동작** · 인자 생략 또는 `status`는 조회만 한다. `add`는 [AWS에서 확인한 공인 IPv4](https://checkip.amazonaws.com/) 한 개를 지정된 서울 인스턴스의 TCP 443에 [추가](https://docs.aws.amazon.com/cli/latest/reference/lightsail/open-instance-public-ports.html)하고 기존 규칙을 다시 확인한다. 이미 허용된 IP면 쓰기를 생략한다. 22와 80은 변경하지 않는다. SSH는 필요할 때 별도로 허용한다.
- **정리** · 등록은 자동 만료되지 않는다. IP가 바뀌거나 테스트가 끝나면 Lightsail의 네트워킹 → IPv4 방화벽에서 기존 관리망을 유지하고 불필요한 443 주소만 제거한다. [접근 제한 검증 절차](docs/work/001-aws-guardrails.md)에 따라 새 연결로 확인한다.

도구를 변경하면 `node --test scripts/ip.test.mjs`로 AWS에 연결하지 않고 검사한다. 키를 교체할 때는 암호학적으로 안전한 임의의 32바이트를 소문자 16진수로 저장하고 해당 64자 문자열의 SHA-256으로 `keyHash`를 갱신한다. 인스턴스를 새로 만들면 대상을 다시 확인한 뒤 ARN의 SHA-256으로 `instanceHash`를 갱신한다. 키 원문, 계정 번호와 실제 IP는 저장소에 남기지 않는다.

### Android LTE 직접 접속 시험

기존 관리망 Windows PC에서 USB 디버깅이 허용된 Android 한 대와 Node 24, JDK 17, Android SDK Build Tools 35.0.1을 사용한다. 로컬 수신 테스트에는 Python 3.12를 사용한다. 위의 개인 AWS 프로필·키 및 전용 SSH 설정이 필요하다. 전용 SSH 폴더는 현재 사용자와 시스템·관리자만 접근할 수 있게 유지한다. 동시 방화벽 편집을 피한다.

```powershell
node --test scripts/ip.test.mjs scripts/phone/lease.test.mjs scripts/phone/lte.test.mjs
New-Item -ItemType Directory -Force target/lte007 | Out-Null
javac --release 8 -d target/lte007 scripts/phone/LteProbe.java
java -cp "$env:LOCALAPPDATA\Android\Sdk\build-tools\35.0.1\lib\d8.jar" com.android.tools.r8.D8 --min-api 28 --output target/lte007/probe.jar target/lte007/LteProbe.class
```

[검사 도구](scripts/phone/lte.mjs)는 휴대폰에 [임시 검사 파일](scripts/phone/LteProbe.java)을 복사하고 Wi-Fi를 잠시 끈다. USB는 기기 제어와 결과 수집에만 쓴다. 종료 시 Wi-Fi를 복구하고 검사 파일을 지운다. 위 빌드 후 [007 기록](docs/work/007-lte-direct.md#다음-확인)에 따라 승인된 검사 하나만 실행한다.

- **출구 주소 대조** · `node scripts/phone/lte.mjs --compare`는 기존 TCP 80 규칙에서 [일회성 수신기](scripts/phone/observe.py)를 SSH로 실행한다. 인증서 만료까지 48시간 이하이거나 최근 10분간 갱신 관련 로그가 있거나 포트가 사용 중이면 중단한다. 휴대폰이 보낸 임의의 확인값을 한 번 받거나 15초가 지나면 종료하며 서버에서 18초 제한을 별도로 적용한다. 전후 LTE 조회 주소가 같아야 대상에서 본 주소와의 일치 여부를 표시한다. 방화벽을 변경하지 않는다. 이 결과만으로 TCP 443의 출구 주소나 HTTPS 성공을 판정할 수 없다.
- **관찰 주소로 443 임시 허용** · `node scripts/phone/lte.mjs --observed`는 LTE의 새 TCP 443 연결 시간 초과를 확인한 뒤 같은 회차에 위 80번 대조를 수행한다. 서버가 해당 연결로 보낸 일회성 응답을 Android에서 읽고 USB와 SSH 양쪽에서 대조한다. 수신이 끝나고 관리망과 LTE 상태가 유지되며 대조 시작 후 60초 이내일 때만 대상 서버가 관찰한 공인 IPv4 한 개를 TCP 443에 추가한다. HTTPS 204·401을 검사하고 즉시 회수한 뒤 관리망과 LTE에서 새 연결을 확인한다. [기존 조회 주소 기반 시험](docs/work/007-lte-direct.md#출구-주소-대조)은 중단했다. 인자가 없거나 잘못되면 실행하지 않는다.

[회수 도구](scripts/phone/lease.mjs)는 원본 규칙과 회수 대상을 전용 SSH 폴더의 `phone-443.dpapi`에 보관한다. 정상 종료 시 즉시, 제어 프로세스가 사라지거나 준비 후 10분이 지나면 별도 로컬 프로세스가 회수를 시도한다. AWS 자체 만료 기능은 없다. PC 종료·네트워크 장애·AWS 로그인 만료 시 같은 사용자로 접속을 복구하고 미완료 파일이 있으면 `node scripts/phone/lease.mjs recover`를 실행한다. 원복을 확인하면 파일 이름이 `phone-closed-<id>.dpapi`로 바뀐다. 강제 중단 시 휴대폰의 Wi-Fi와 `/data/local/tmp/link-lte007.jar` 잔여 여부도 확인한다.

### 운영과 비용 종료

- SSH에서 `sudo systemctl status link-server link-proxy`, `sudo journalctl -u link-server -u link-proxy -n 50`으로 상태와 인증서 갱신 오류를 확인한다. 재배포 전 `sudo systemctl stop link-server`로 쓰기를 멈추고 `/var/lib/link-server` 전체를 안전하게 백업한다. 동일한 세 파일을 다시 올려 설치하면 DB와 테스트 자격을 유지한다.
- **중지 중에도 Lightsail 요금이 발생한다.** 위 개인 계정과 인스턴스 이름을 다시 확인한 뒤 일시 중지는 `aws lightsail stop-instance @awsArgs --instance-name $name`, 기동은 `aws lightsail start-instance @awsArgs --instance-name $name`으로 한다. [Lightsail 과금 기준](https://aws.amazon.com/lightsail/faq/)
- 테스트 종료 시 삭제 승인을 받고 `aws lightsail delete-instance @awsArgs --instance-name $name`을 실행한다. 기본 디스크와 SQLite 기록이 함께 삭제된다. `aws lightsail get-instances @awsArgs --query 'instances[].name'`으로 삭제를 확인하고 별도로 만든 고정 IP, 스냅샷, 추가 디스크가 있는지도 확인한다. 청구 내역 반영에는 시간이 걸릴 수 있다.

## 중앙 서버 배포

공인 DNS가 연결된 단일 Linux 호스트와 Docker Compose를 기준으로 한다. [Compose 설정](compose.yaml)은 [Caddy](deploy/Caddyfile)만 외부에 공개한다. TCP 80·443을 열고 서버에서 계정 API로 HTTPS 요청을 허용한다. PC와 휴대폰은 모두 같은 HTTPS 주소를 사용한다. PC에 수신 포트를 열 필요는 없다.

1. 승인된 서버에 프로젝트 소스를 복사한다. [예제](deploy/env.example)를 루트 `.env`로 복사하고 아래 세 값을 설정한다. 기존 데이터와 인증서 볼륨이 있는 호스트에서는 같은 Compose 프로젝트 이름 `uneekor-link`를 유지한다.
2. 계정 API 담당자가 허용한 키를 소스 트리 밖에 한 줄로 저장한다. Linux의 파일 기반 Compose secret은 원본 파일 권한을 사용하므로 컨테이너 UID 10001이 읽을 수 있어야 한다. 예를 들어 소유자를 `10001:10001`, 권한을 `0400`으로 설정한다.
3. 아래 명령으로 설정 검사, 빌드, 기동, HTTPS 응답을 확인한다. DNS 전파와 인증서 최초 발급이 끝나면 `/healthz`가 204를 반환한다. 계정 인증과 WSS는 별도 스모크로 확인한다.

| .env 변수 | 값 |
| --- | --- |
| `LINK_DOMAIN` | 스킴과 경로 없는 전용 호스트명 |
| `LINK_ACCOUNT_URL` | RN의 REST API 기본 경로에 `/accounts/info`를 붙인 신뢰할 수 있는 전체 HTTPS URL |
| `LINK_API_KEY_FILE` | 해당 API의 `Api-Key` 파일 절대 경로 |

```sh
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 server proxy
curl -i https://link.example.com/healthz
```

[빌드](Dockerfile)는 고정한 이미지와 Cargo.lock으로 `link-server`만 릴리스 빌드한다. 서버는 `LINK_MODE=account`로 실행하며 내부 HTTP 8787만 사용한다. `LINK_BIND=0.0.0.0`은 계정 모드에서만 허용한다. 8787을 호스트에 매핑하지 않는다. Caddy가 인증서를 관리하고 HTTPS와 두 WSS 경로를 프록시한다. 서버에 개발 토큰이 있으면 계정 모드 기동이 실패한다.

### 재배포와 복구

- 재배포 전 `docker compose stop server`로 쓰기를 멈추고 `docker compose cp server:/data/. ./backup-YYYYMMDD`로 새 백업 경로에 SQLite 디렉터리 전체를 보관한다. 백업은 호스트 밖의 접근 제한된 저장소로 복제한다. 복구할 때도 서버를 멈추고 비어 있는 데이터 볼륨에 같은 세트로 복원해 UID 10001의 쓰기 권한을 확인한다. 이전 백업을 복원하면 그 뒤 폐기한 자격도 복원될 수 있어 외부 접속을 열기 전에 재점검한다.
- 소스를 교체하고 `docker compose up -d --build --force-recreate`를 실행한다. 단일 서버가 `link_data`의 SQLite DB와 WAL을 사용하며 기기·자격 해시·요청 키·명령·결과를 다시 읽는다. `caddy_data`와 `caddy_config`도 유지한다. 볼륨을 삭제하는 `down -v`는 사용하지 않는다. 호스트를 바꾸면 별도 데이터 이전이 필요하다.
- 서버와 프록시는 종료 시 자동 재시작한다. 앱과 실행기는 연결을 다시 맺는다. 시작 허가 전 단절은 실패 또는 만료, 허가 뒤 단절은 결과 불명으로 기록한다. 같은 PC의 미확인 결과가 재보고되면 갱신한다. 승인 중인 등록 세션은 메모리에만 있어 재시작 후 다시 생성한다.
- 배포 전 서버·PC 시계를 동기화한다. 운영 공개 전에는 해당 환경의 계정 비활성화·라이선스 정책, 프록시 요청량 제한, 백업 복구와 외부망 실기 검증을 확인한다.

## 계정 모드에서 모의 PC 연결

Windows에서 빌드 후 아래 스크립트를 실행한다. 예시 주소를 실제 배포 주소로 바꾼다.

```powershell
cargo build --locked -p link-windows-agent
.\scripts\simulate.ps1 -Origin https://link.example.com -Name HomePC
```

1. [Windows 스크립트](scripts/simulate.ps1)가 `POST /v1/pairings`로 이름을 전송하고 PC 이름과 12자리 코드를 표시한다. PC만 가진 교환 비밀은 공유하지 않는다.
2. 로그인한 앱에서 본인 PC의 이름·코드를 확인하고 5분 안에 아래와 같이 승인한다. 등록 승인은 계정당 5분에 5회, 대기 세션은 서버 전체 256건으로 제한된다. 현재 RN 화면 연결 전이므로 TypeScript 클라이언트로 호출한다.
3. PC가 `POST /v1/pairings/exchange`로 승인 대기(202) 후 한 번만 기기 자격(201)을 받는다. 스크립트는 Windows 사용자 DPAPI로 토큰을 보호해 `%LOCALAPPDATA%\UneekorLink\Simulator\registration.xml`에 저장하고 기기별 저널과 함께 재사용한다. 수동 실행 시 `LINK_ORIGIN`에 HTTPS 주소, `LINK_AGENT_TOKEN`에 발급 자격, `LINK_AGENT_DB`에 등록별 저널 경로를 지정한다.

```ts
const client = createLinkClient('https://link.example.com', async () => ({
    access_token: await getValidAccessToken(),
    client_id: await getClientId(),
}));
await client.approvePairing('HomePC', code);
const unsubscribe = client.subscribe(renderSnapshot, renderConnection);
// 스냅샷에서 등록한 PC의 online이 true일 때 실행한다.
const command = await client.openLauncher(deviceId, requestKey);
// 화면 이탈 시 unsubscribe(), 등록 해제 시 await client.revokeDevice(deviceId)
```

`getValidAccessToken` 등은 앱이 제공하는 함수다. 서버는 HTTP Bearer와 `Client-Id`, 앱 소켓 첫 프레임의 `access_token`과 `client_id`를 받아 `POST /accounts/info`에 `Api-Key`, `Access-Token`, `Client-Id` 헤더로 전달한다. 응답이 `result=ok`이고 `data.client_id`가 일치할 때 `data.account_uid`를 소유자로 사용한다. 앱 소켓은 30초마다 재검증하며 실패하면 종료한다. 앱은 재연결 시 현재 자격을 다시 제공한다. 서버는 PC 토큰의 SHA-256 해시만 보관한다.

`DELETE /v1/devices/{id}`는 소유자만 호출할 수 있다. 현재 소켓이 닫히고 새 명령과 재접속이 차단된다. 이미 전달한 시작 허가는 회수할 수 없다. 결과 이력과 기존 요청 키는 소유자가 계속 조회할 수 있다. 실행기는 재접속에서 401을 받으면 종료한다. 해제 후 재등록하려면 해당 PC의 `registration.xml`을 지우고 스크립트를 다시 실행한다.

### 모바일 앱 없이 특정 PC로 명령 보내기

1. 대상 Windows PC에서 위의 `simulate.ps1`을 실행한다. 개발 도구가 없는 PC라면 아래 [모의 실행기 ZIP](#별도-windows-pc용-모의-실행기-zip)을 사용한다. 테스트 클라이언트와 대상 PC 모두 서버의 TCP 443에 접속할 수 있어야 한다. 개인 서버의 허용망은 [네트워크 안내](#다른-네트워크에서-테스트하기)를 참고한다.
2. 관리 PC에서 Node 24로 [테스트 도구](scripts/launcher-test.mjs)를 실행한다. HTTPS 서버 주소 `LINK_ORIGIN`과 테스트 계정의 `LINK_ACCESS_TOKEN`, `LINK_CLIENT_ID`를 사용한다. 개인 AWS에서는 [배포 준비와 검증](#배포-준비와-검증) 2번의 SSH 대상 대조까지만 실행한 뒤 4번의 자격 설정 블록 안에서 `node scripts/smoke-account.mjs --remote --wait-restart` 한 줄을 아래 코드로 바꾼다. 설치나 재시작은 필요 없다.

```powershell
# 처음 등록할 때만 PC에 표시된 이름과 코드를 확인해 승인한다.
$code = Read-Host 'HomePC pairing code (Enter if already registered)'
if ($code) {
    node scripts/launcher-test.mjs approve HomePC $code
    if ($LASTEXITCODE -ne 0) { throw 'Pairing approval failed' }
    Read-Host 'Press Enter when HomePC displays its device ID'
}
node scripts/launcher-test.mjs list
if ($LASTEXITCODE -ne 0) { throw 'Device lookup failed' }
$deviceId = Read-Host 'Online test device ID'
node scripts/launcher-test.mjs open $deviceId
```

3. 이름이 같은 PC가 있을 수 있으므로 목록에서 대상 PC의 `Simulator device` ID와 온라인 상태를 대조한다. `open`은 전송 전에 `request_key`를 출력하고 최대 15회 결과를 조회한다. `succeeded`와 `simulated_window_visible`은 모의 성공이다. 대상 PC의 `Simulator recorded`에 표시된 `command_id`와 `result.observed_at_ms`가 관리 PC의 `id`, `observed_at_ms`와 같고 해당 ID의 `Server acknowledged`가 왔는지 확인한다. 조회가 끝나도 서버에서 실행 중일 수 있다.
4. 같은 자격 설정 블록 안에서 명령 ID가 있으면 `node scripts/launcher-test.mjs result <명령-ID>`로 다시 조회한다. 접수 응답을 받지 못했다면 `node scripts/launcher-test.mjs open <기기-ID> <기존-request_key>`로 같은 요청을 재전송한다. 키를 생략하면 새 요청이 된다. 이 도구는 PC 등록을 유지한다. 임시 기기를 자동으로 만들고 해제하려면 [원격 검사](#tls와-배포-후-검증)를 사용한다.

### 별도 Windows PC용 모의 실행기 ZIP

Windows x64 개발 PC에서 [패키지 스크립트](scripts/package-simulator.ps1)를 실행한다. 생성된 `target\link-simulator.zip`에는 릴리스 EXE와 등록 스크립트만 들어 있다. 서버 주소와 계정 자격, 기존 기기 등록 파일은 포함하지 않는다.

```powershell
.\scripts\package-simulator.ps1
```

대상 PC로 ZIP만 옮긴 뒤 아래 해시가 빌드 시 출력된 SHA-256과 일치하는지 확인한다. 빈 폴더에 압축을 풀고 예시 주소와 이름을 바꿔 실행한다.

```powershell
Get-FileHash .\link-simulator.zip -Algorithm SHA256
Expand-Archive .\link-simulator.zip -DestinationPath .\link-simulator
Set-Location .\link-simulator
.\simulate.ps1 -Origin https://link.example.com -Name HomePC -Agent .\link-windows-agent.exe
```

관리 PC에서 [이름과 코드로 승인](#모바일-앱-없이-특정-pc로-명령-보내기)한다. 실행을 중단한 뒤 같은 Windows 사용자로 마지막 줄을 다시 실행하면 기존 기기 ID와 실행 기록을 재사용한다.

## 요청 제한과 재시도

서버는 각 IP와 요청 그룹의 첫 요청부터 10초 동안 아래 횟수까지 허용한다. 인증 실패도 집계한다. 같은 공유기 뒤의 PC와 앱은 출구 IP가 같으면 한도를 공유한다. `/healthz`는 제외한다.

| 요청 그룹 | 10초당 허용 횟수 |
| --- | --- |
| PC 등록 생성 / 교환 | 각각 4 / 32 |
| 등록 승인 / 기기 해제 | 각각 10 |
| 기기 목록과 명령 조회 | 합산 40 |
| 명령 제출 | 12 |
| 앱 / 실행기 WebSocket 업그레이드 | 각각 16 |

- 기본값은 TCP 상대 주소다. [개인 설치 스크립트](deploy/personal/install.sh)는 루프백 서버에 `LINK_TRUST_PROXY=1`을 설정한다. 이 경우 Caddy가 보낸 `X-Forwarded-For`에 IP가 정확히 하나 있어야 한다. 누락·중복·잘못된 값은 `400 invalid_forwarded_for`로 거부한다. `LINK_BIND=0.0.0.0`에서 이 옵션을 켜면 기동하지 않는다. 현재 Docker Compose 구성에서는 프록시 하나의 한도를 모든 사용자가 공유한다.
- 횟수를 넘으면 `429 {"error":"rate_limited"}`와 남은 초를 올림한 `Retry-After`를 받는다. 기존 등록 한도는 `429 pairing_limit`을 유지하며 계정별 승인 횟수 초과에도 대기 시간을 제공한다. 앱에서는 `LinkHttpError.status`, `code`, 선택 필드 `retryAfterSeconds`로 확인한다. 같은 명령을 재시도할 때는 기존 요청 키를 유지한다.
- HTTP 계정 인증은 동시 6건, 앱 소켓은 첫 프레임 대기부터 종료까지 서버 전체 8개다. 한도에 도달하면 새 요청을 `503 {"error":"server_busy"}`로 거절한다. 기존 앱 소켓은 각각 독립적으로 재인증한다. 앱과 실행기는 업그레이드 거절 후 기존 재접속 간격을 적용한다. 실행기는 자격 거부(401) 시 종료한다.
- Windows 등록 도구는 교환 중 429·503을 받으면 기본 3초와 `Retry-After` 중 긴 시간만큼 기다린 뒤 같은 비밀로 재시도한다. 5분 기한을 넘겨 새 요청을 보내지 않는다.

## 계정 API 호환성 확인

Node 24에서 [QR 시험](scripts/account-qr/index.mjs)으로 별도 세션의 갱신과 종료를 확인하거나, [기존 세션 검사](scripts/check-account.mjs)로 앱과 런처의 계정을 비교한다. 두 검사 모두 Link 서버를 배포하거나 기기를 등록하지 않는다. [시험 준비와 판정 기준](docs/work/008-device-registration.md#다음-작업--공유-api-계정과-세션-확인)을 먼저 확인한다.

### QR로 시험 세션 확인

공유 API 사용이 허용된 시험 계정으로 Uneekor App에 로그인한다. Link 루트의 `.env`에는 `LINK_ACCOUNT_URL=https://api-v2.golfsvc.com/v2/accounts/info`만 필요하다. 같은 상위 폴더의 `uneekor-launcher-web/.env`에서 런처 키와 REST·QR 서버 설정을 읽는다. 공유 API와 `wss://ws.golfsvc.com`만 사용한다. `LINK_TEST_*`에 토큰을 입력할 필요가 없다.

```powershell
npm ci --prefix scripts/account-qr --ignore-scripts
node scripts/account-qr/index.mjs --launcher-web
```

1. 설치 후에는 두 번째 줄만 실행한다. 터미널에 표시된 `127.0.0.1` 주소를 같은 PC에서 열고 3분 이내에 휴대폰으로 QR을 스캔한다. QR이나 주소를 공유하지 않는다.
2. Uneekor App에서 시험 계정을 확인하고 QR 로그인을 승인한다. 도구가 별도 클라이언트로 로그인하고 QR 화면을 닫은 뒤, 계정 조회·잘못된 클라이언트 ID 거절·갱신 전후 계정 일치를 확인한다.
3. 터미널에서 `PASS account-qr`까지 기다린다. 도구가 시험 세션만 로그아웃하고 최초·갱신 토큰 모두 로그아웃 사유로 401을 받았는지 확인한다. 계정과 토큰은 파일에 쓰지 않는다. 앱·런처 자체의 로그인 상태 비교는 아래 검사로 진행한다.

승인 전에는 Ctrl+C로 대기를 중단할 수 있다. 화면이 닫혀도 서버에서 미사용 QR이 즉시 폐기되지는 않는다. 이전 QR은 승인하지 않는다. 승인 후 강제 종료, 응답 유실 또는 통신 장애로 종료를 확인하지 못하면 시험 세션이 남을 수 있다. 시험 계정의 로그인 상태를 확인하고 필요한 경우 계정 담당자에게 회수를 요청한다. 다시 실행하면 새 ID를 사용하므로 이전 세션을 정리할 수 없다.

외부 계정 없이 검사하려면 설치 후 `node --test scripts/check-account.test.mjs scripts/account-qr/qr.test.mjs`를 실행한다.

### 공유 API와 런처 키로 로컬 시험

기존 세션 검사는 `POST /accounts/info`만 호출한다. Link 루트의 Git 제외 파일 `.env`에서 `LINK_ACCOUNT_URL=https://api-v2.golfsvc.com/v2/accounts/info`를 사용한다. 각 기기의 계정 조회 요청 헤더에서 `Client-Id`와 `Access-Token` 값만 채운다. 시험 계정 A는 앱과 런처에서 각각 로그인하고, B는 별도 기기나 세션에서 로그인한다.

| 세션 | Client-Id | Access-Token |
| --- | --- | --- |
| A 앱 | `LINK_TEST_APP_CLIENT_ID` | `LINK_TEST_APP_ACCESS_TOKEN` |
| A 런처 오너 | `LINK_TEST_LAUNCHER_CLIENT_ID` | `LINK_TEST_LAUNCHER_ACCESS_TOKEN` |
| B 앱 또는 런처 | `LINK_TEST_OTHER_CLIENT_ID` | `LINK_TEST_OTHER_ACCESS_TOKEN` |

준비된 세션에 따라 검사를 선택한다.

| 필요한 세션 | 명령 | 확인 대상 |
| --- | --- | --- |
| A 런처 | `node scripts/check-account.mjs launcher --launcher-web` | Link JSON과 런처 폼의 계정 일치, 각 응답의 클라이언트 ID |
| A 앱·런처 | `node scripts/check-account.mjs same-account --launcher-web` | 서로 다른 두 세션의 계정 일치 |
| A 앱·런처와 B | `node scripts/check-account.mjs identity --launcher-web` | 위 두 검사와 다른 계정 구분, 잘못된 클라이언트 ID 거절 |

아래 로그아웃·만료 검사에도 끝에 `--launcher-web`을 붙인다. 이 옵션에서만 같은 상위 폴더의 `uneekor-launcher-web/.env`에서 런처 키를 읽고 두 프로젝트의 주소가 지정된 공유 API와 일치하는지 검사한다. 런처 키를 복사하지 않는다. 시험 후 입력한 값을 비운다.

### 별도 키와 세션 파일로 시험

1. 시험 프로세스의 `LINK_ACCOUNT_URL`에 승인된 전체 HTTPS 주소를, `LINK_API_KEY_FILE`에 Link용 키 파일 경로를 지정한다. 런처 웹의 환경 파일을 자동으로 읽지 않는다.
2. `LINK_ACCOUNT_SESSIONS_FILE`에는 소스 트리 밖에서 시험자만 읽을 수 있는 임시 UTF-8 JSON 파일의 경로를 지정한다. 아래 각 값은 해당 세션에서 받은 값으로 채운다. `app`과 `launcher`는 같은 시험 계정으로 따로 로그인한 세션이고 `other`는 다른 시험 계정의 세션이다. 비밀번호와 갱신 토큰은 사용하지 않는다.

```json
{
  "app":      { "client_id": "<앱>", "access_token": "<앱 토큰>" },
  "launcher": { "client_id": "<런처>", "access_token": "<런처 오너 토큰>" },
  "other":    { "client_id": "<다른 계정의 기기>", "access_token": "<다른 계정 토큰>" }
}
```

3. `node scripts/check-account.mjs identity`로 시작한다. 시험 후 임시 세션 파일을 삭제한다.

### 검사 순서

`identity`는 같은 계정과 다른 계정, 런처 폼과 Link JSON의 응답, 잘못된 클라이언트 ID 거절을 확인한다. 검사 결과에는 HTTP 상태와 일치 여부만 남긴다. 아래 검사는 한 번에 하나씩 실행한다. 매번 유효한 세션을 준비한다. 안내가 나오면 해당 동작을 시험 기기에서 마친 뒤 Enter를 누른다. 스크립트는 처음 읽은 토큰으로 다시 조회한다.

| 명령 | 동작과 기대 결과 |
| --- | --- |
| `node scripts/check-account.mjs logout-app` | 앱에서 로그아웃하면 앱만 401, 런처는 같은 계정으로 성공 |
| `node scripts/check-account.mjs logout-launcher` | 런처의 이 기기 로그아웃 후 런처만 401, 앱은 같은 계정으로 성공 |
| `node scripts/check-account.mjs logout-all` | 전체 로그아웃이 허용된 전용 시험 계정에서 런처로 모든 기기를 로그아웃하면 둘 다 401 |
| `node scripts/check-account.mjs expire-app` | 앱 토큰만 준비하고 로그아웃 없이 원래 토큰이 만료될 때까지 기다리면 401 |

401일 때는 [계정 서비스](../uneekor-api/src/accounts/auth/auth.service.ts)의 사유 코드까지 대조한다. 로그아웃 전 토큰이 자연 만료되거나 응답 형식이 다르면 통과로 처리하지 않는다. 로컬 단위 검사는 `node --test scripts/check-account.test.mjs`로 실행한다.

## TLS와 배포 후 검증

로컬에서는 Node 24 최신 패치, OpenSSL 3, Caddy 2.11.9를 사용한다. PATH에 없으면 `OPENSSL`과 `CADDY`에 실행 파일 절대 경로를 지정한다. 임시 CA와 HTTPS 모의 계정 API를 만들고 로컬 Caddy를 통과한다. 시스템 인증서 저장소는 변경하지 않는다.

```powershell
cargo build --workspace --locked
node scripts/smoke-account.mjs
```

로컬 검사는 모의 계정 API에서 계정 일치와 구분, 클라이언트 ID 불일치, 만료와 로그아웃 응답에 따른 Link의 접근 허용·거절을 확인한다. 같은 IP의 모의 PC 4대가 교환 한도를 넘긴 뒤 `Retry-After`에 맞춰 기존 비밀로 등록을 마치고 모두 해제되는지도 확인한다. 기기 목록·명령 조회의 합산 한도, HTTP 인증이 몰릴 때의 앱 연결, 소켓 반환과 재접속도 확인한다. 원격 검사에서는 이 부하를 발생시키지 않는다.

서버 실행 파일 교체까지 시험하려면 `cargo build --release --locked -p link-server` 후 `node scripts/smoke-account.mjs --replace`를 실행한다. 같은 임시 DB에서 디버그 서버를 릴리스 서버로 바꿔 자동 재접속과 저장 결과를 확인한다. 모의 계정의 토큰 폐기 후 앱 소켓이 종료될 때까지 약 30초가 걸린다.

실제 배포 후에는 전용 테스트 계정의 유효한 `LINK_ACCESS_TOKEN`, 같은 앱의 `LINK_CLIENT_ID`, 마지막 슬래시 없는 `LINK_ORIGIN`을 테스트 프로세스 환경으로 제공한다. 서버의 키 파일과 앱 자격은 분리한다.

```powershell
node scripts/smoke-account.mjs --remote
```

원격 검사는 새 모의 기기를 등록해 WSS 접속, 명령 왕복, 앱 재구독과 동일 키 조회, 기기 해제 및 폐기 자격 거부를 확인한다. 해제한 테스트 기기의 명령 이력은 남는다. 배포 서버를 재시작하지 않는다. 실제 망 분리와 재배포 검증은 별도 PC에서 스크립트를 실행하고 다른 망의 앱에서 명령을 보낸 뒤, 재배포 전후 같은 기기 ID·명령 ID·관찰 시각과 온라인 복귀를 대조한다.

로컬 검사는 같은 이름으로 등록한 모의 PC 두 대의 기기 ID별 전달도 확인한다. 원격에서 같은 검사를 하려면 `node scripts/smoke-account.mjs --remote --two-pcs`를 실행한다. 한 컴퓨터에서 두 실행기를 띄워 각각의 명령 ID·관찰 시각과 서버 결과를 대조하고, 대상 변경 시 키 충돌과 오프라인 재시도를 확인한 뒤 두 등록을 해제한다. 원격 검사 한 번에 계정의 5분당 승인 한도 5회 중 2회를 사용한다.

직접 연결을 지원하는 테스트 서버에서는 [C# 예제 빌드](#런처-직접-연결-시험) 후 `node scripts/smoke-account.mjs --remote --launcher`로 모의 기기 한 대와 콘솔 런처 한 대를 검사한다. 공개 HTTPS 인증서를 검증하며 로컬 임시 CA를 전달하지 않는다. `--two-pcs`까지 지정하면 총 3건의 등록 승인을 사용한다. 서버 재시작 후 양쪽의 자동 복구를 확인할 때만 [개인 서버 검증 절차](#배포-준비와-검증)에 따라 `--wait-restart`를 함께 지정하고 안내가 나올 때 서버를 재시작한다.

## 로컬에서 전체 흐름 실행

Windows에서는 Rust stable MSVC와 Visual Studio C++ 빌드 도구를 사용한다. 아래 시나리오는 Node 24 이상에서 별도 npm 설치 없이 실행할 수 있다.

```powershell
cargo build --workspace --locked
cargo test --workspace --locked
node scripts/smoke.mjs
```

마지막 명령은 임시 DB, 임의의 로컬 포트, 서로 다른 두 자격으로 서버와 실행기를 띄운다. 실제 RN용 클라이언트가 명령을 보내고 WebSocket으로 모의 창 표시 결과를 받는다. 미허용 동작·인자, 오프라인 거부, 재전송, 실행기 종료, 서버 재시작 후 앱 재구독도 검사한다. 끝나면 이 시나리오가 시작한 프로세스와 임시 데이터를 정리한다.

Windows에서 `.\target\debug\link-windows-agent.exe --inspect-install`을 실행하면 현재 사용자의 런처 등록 경로와 `UneekorLauncher.exe` 파일 존재 여부를 읽기 전용으로 확인한다. 결과는 로컬 터미널에 표시된다. 이 진단은 서버와 독립적으로 실행되며, 창 표시와 UAC는 실기 검증 항목이다.

### PC 연결 방식 전환 시험

Windows x64에서 위 워크스페이스 빌드 후 .NET 8 SDK 또는 .NET 8 대상 빌드와 실행이 가능한 최신 SDK로 시험한다.

```powershell
cargo build --locked -p link-windows-agent --example link_embedded_sim
dotnet build examples/embedded/Embedded.csproj --artifacts-path target/dotnet
node scripts/smoke.mjs --embedded
```

[전환 시험](scripts/smoke.mjs)은 같은 임시 기기 자격과 실행 기록을 사용해 별도 EXE → [C# 콘솔 예제](examples/embedded/Program.cs) → 별도 EXE 순서로 연결한다. C# 예제는 [Rust DLL](crates/windows-agent/examples/link_embedded_sim.rs)을 프로세스 안에 로드하고 새 명령을 받으면 모의 창 표시 함수를 호출한다. 별도 EXE 없이 동작하며 예제를 닫으면 오프라인이 된다. 자동 전환은 없다.

내장 DLL 예제는 로컬 개발 서버 전용이다. 기존 Uneekor Launcher와 연결하거나 실제 창을 열지 않는다. 제품 방향은 [PC 연결 방식](docs/remote-control.md#pc-연결-방식)에 정리했다.

## 개발용 프로세스 실행

아래 예시는 같은 PowerShell에서 두 프로세스를 실행해 자격을 공유한다. 서버는 `127.0.0.1`에 바인딩한다. 기본 포트는 8787이고 `LINK_PORT`로 바꿀 수 있다. DB 기본 경로는 `state/server.sqlite3`, `state/agent.sqlite3`이며 각각 `LINK_SERVER_DB`, `LINK_AGENT_DB`로 지정한다.

```powershell
$env:LINK_APP_TOKEN = [guid]::NewGuid().ToString('N')
$env:LINK_AGENT_TOKEN = [guid]::NewGuid().ToString('N')
$linkServer = Start-Process -FilePath '.\target\debug\link-server.exe' -WindowStyle Hidden -PassThru
$linkAgent = Start-Process -FilePath '.\target\debug\link-windows-agent.exe' -ArgumentList '--simulate' -WindowStyle Hidden -PassThru
```

앱 자격으로 기기 목록을 읽고 선택한 PC에 요청한다. 같은 의도를 재전송할 때는 처음 만든 요청 키를 유지한다.

```powershell
$linkHeaders = @{ Authorization = 'Bearer ' + $env:LINK_APP_TOKEN }
$linkSnapshot = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/v1/devices' -Headers $linkHeaders
$linkBody = @{
    device_id = $linkSnapshot.devices[0].id
    action = 'launcher.open'
    args = @{}
    request_key = [guid]::NewGuid().ToString()
} | ConvertTo-Json
$linkCommand = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8787/v1/commands' -Headers $linkHeaders -ContentType 'application/json' -Body $linkBody
Invoke-RestMethod -Uri ('http://127.0.0.1:8787/v1/commands/' + $linkCommand.id) -Headers $linkHeaders
```

수동 실행을 끝낼 때는 각 프로세스 핸들로 종료한다.

```powershell
$linkAgent.Kill()
$linkServer.Kill()
```

## 앱 연결 계약

- `createLinkClient(origin, getAccessToken)`의 토큰 공급자는 요청·재연결 시점의 자격을 제공한다. 개발 서버에는 `LINK_APP_TOKEN` 문자열, 계정 서버에는 위의 앱 자격 객체를 사용한다.
- 선택한 PC에 `openLauncher(deviceId, requestKey)`를 호출한다. 응답의 `id`로 `command(id)`를 조회할 수 있다. 잘못된 동작이나 비어 있지 않은 인자는 422, 오프라인과 요청 키 충돌은 409다.
- 화면이 활성화될 때 `subscribe(onSnapshot, onState)`를 호출하고 화면 이탈·백그라운드·로그아웃 시 반환된 함수를 호출한다. 앱 소켓은 연결 직후 첫 프레임에서 인증한다. 구독이 성립하면 기기와 최근 명령 최대 20건을 함께 받고, 재접속 시에도 최신 스냅샷부터 다시 시작한다. 마지막으로 받은 상태와 앱의 현재 연결 상태는 따로 표시한다.
- 실행기 소켓은 업그레이드 요청의 Bearer 자격으로 인증한다. 개발 서버는 사용자와 PC를 하나씩 사전 연결한다. 모바일 앱 배포물에 개발용 자격을 넣거나 이 서버를 외부에 공개하지 않는다.

- `mode`는 `launcher` 또는 `simulator`다. 실제 창 표시 성공은 `window_visible`, 모의 성공은 `simulated_window_visible`이다. [전체 결과 코드](docs/work/004-launcher-direct.md#결과와-앱-표시)를 확인한다. `observed_at_ms`는 PC의 관찰 시각, `updated_at_ms`는 서버의 기록 시각이다.
