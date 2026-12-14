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

제품은 [런처 직접 연결](#런처-직접-연결-시험)을 우선한다. 현재 AWS 배포본은 모의 기기만 지원한다. 기본 개발 모드는 [별도 EXE](crates/windows-agent/src/main.rs)를 `--simulate`로 시작하는 모의 PC다. [C# DLL 예제](#pc-연결-방식-전환-시험)도 모의 전용이다. 개발 모드는 루프백 PC 한 대, 계정 모드는 계정별로 등록한 PC를 지원한다.

모바일 앱 없이 AWS에서 등록한 PC까지 확인하려면 [PC 지정 테스트](#모바일-앱-없이-특정-pc로-명령-보내기)를 사용한다. 런처 담당자는 [직접 연결 명세와 메시지 예시](docs/work/004-launcher-direct.md)를 참고한다.

## 런처 직접 연결 시험

[.NET 8 콘솔 예제](examples/launcher/Program.cs)는 Rust DLL 없이 `/v1/agent`에 연결한다. [로컬 TLS 검사 준비](#tls와-배포-후-검증) 후 아래 명령을 실행하면 임시 서버와 계정, 인증서, 기기 자격을 만들어 검증하고 정리한다. Windows에서 .NET 8 대상 빌드와 실행이 가능한 SDK를 사용한다.

```powershell
cargo build --workspace --locked
dotnet build examples/launcher/Launcher.csproj --artifacts-path target/dotnet
node scripts/smoke-account.mjs --launcher
```

`--launcher`는 로컬 전용이다. 같은 이름의 모의 기기 지정 검사에 이어 기기 모드 구분, C# WSS 명령 수신, 미확인 결과 재전송, 서버 재시작 후 재접속, 하트비트와 등록 해제를 검사한다. 콘솔에는 점유 정보가 없으므로 **`failed / occupancy_unknown`이 정상**이다. 실제 UI 서비스 연결 후에만 `window_visible`을 보고한다.

수동 루프백 시험은 [개발용 프로세스](#개발용-프로세스-실행) 예시에서 서버 시작 전에 `$env:LINK_DEV_MODE = 'launcher'`, `$env:LINK_SERVER_DB = 'state/launcher-server.sqlite3'`를 설정한다. 두 모드는 DB를 분리한다. `$linkAgent` 시작 줄을 아래로 교체하고 나머지 명령은 동일하게 실행한다. 시험 전용 PowerShell에서 진행하고 종료 후 해당 창을 닫는다.

```powershell
$linkAgent = Start-Process -FilePath 'dotnet' -ArgumentList 'target/dotnet/bin/Launcher/debug/Launcher.dll' -PassThru -WindowStyle Hidden
```

계정 서버에서는 [등록 절차](docs/work/004-launcher-direct.md#기기-등록과-인증)로 `mode: "launcher"` 기기를 새로 등록한다. 예제는 `LINK_ORIGIN`(HTTPS), `LINK_DEVICE_ID`, `LINK_AGENT_TOKEN`을 받아 실행한다. 실행 기록은 `LINK_JOURNAL_DIR` 또는 기본값 `state/launcher` 아래 기기 ID별로 보관한다. 계정 서버에 직접 연결하는 시험은 새 서버 배포 후 진행한다.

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

## TLS와 배포 후 검증

로컬에서는 Node 24 최신 패치, OpenSSL 3, Caddy 2.11.9를 사용한다. PATH에 없으면 `OPENSSL`과 `CADDY`에 실행 파일 절대 경로를 지정한다. 임시 CA와 HTTPS 모의 계정 API를 만들고 로컬 Caddy를 통과한다. 시스템 인증서 저장소는 변경하지 않는다.

```powershell
cargo build --workspace --locked
node scripts/smoke-account.mjs
```

로컬 검사는 같은 IP의 모의 PC 4대가 교환 한도를 넘긴 뒤 `Retry-After`에 맞춰 기존 비밀로 등록을 마치고 모두 해제되는지 확인한다. 기기 목록·명령 조회의 합산 한도, HTTP 인증이 몰릴 때의 앱 연결, 소켓 반환과 재접속도 확인한다. 원격 검사에서는 이 부하를 발생시키지 않는다.

서버 실행 파일 교체까지 시험하려면 `cargo build --release --locked -p link-server` 후 `node scripts/smoke-account.mjs --replace`를 실행한다. 같은 임시 DB에서 디버그 서버를 릴리스 서버로 바꿔 자동 재접속과 저장 결과를 확인한다. 모의 계정의 토큰 폐기 후 앱 소켓이 종료될 때까지 약 30초가 걸린다.

실제 배포 후에는 전용 테스트 계정의 유효한 `LINK_ACCESS_TOKEN`, 같은 앱의 `LINK_CLIENT_ID`, 마지막 슬래시 없는 `LINK_ORIGIN`을 테스트 프로세스 환경으로 제공한다. 서버의 키 파일과 앱 자격은 분리한다.

```powershell
node scripts/smoke-account.mjs --remote
```

원격 검사는 새 모의 기기를 등록해 WSS 접속, 명령 왕복, 앱 재구독과 동일 키 조회, 기기 해제 및 폐기 자격 거부를 확인한다. 해제한 테스트 기기의 명령 이력은 남는다. 배포 서버를 재시작하지 않는다. 실제 망 분리와 재배포 검증은 별도 PC에서 스크립트를 실행하고 다른 망의 앱에서 명령을 보낸 뒤, 재배포 전후 같은 기기 ID·명령 ID·관찰 시각과 온라인 복귀를 대조한다.

로컬 검사는 같은 이름으로 등록한 모의 PC 두 대의 기기 ID별 전달도 확인한다. 원격에서 같은 검사를 하려면 `node scripts/smoke-account.mjs --remote --two-pcs`를 실행한다. 한 컴퓨터에서 두 실행기를 띄워 각각의 명령 ID·관찰 시각과 서버 결과를 대조하고, 대상 변경 시 키 충돌과 오프라인 재시도를 확인한 뒤 두 등록을 해제한다. 원격 검사 한 번에 계정의 5분당 승인 한도 5회 중 2회를 사용한다.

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
