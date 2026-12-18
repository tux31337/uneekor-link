# 014 서울 외부망 PC 공유 시험

**2026-12-17 · 서울 배포와 개발자 배포 자료 준비 완료 · 실제 통신사망 검수 대기**

[모바일·Windows 전달 안내](../integration/shared-trial.md) · [기존 PC 공유 구현](012-shared-pc.md) · [접근 제어](../../deploy/shared/Access.ps1) · [인계](../handoff.md)

## 목표와 결정

- 모바일 앱이 PC와 같은 네트워크에 있지 않아도 서울 HTTPS·WSS 서버로 접속해 PC 등록과 창 제어를 한다. 모바일에서 실계정 로그인을 개인 AWS로 전달하지 않는다. USB와 로컬 Link 서버는 사용하지 않는다.
- 개인 AWS 서울의 기존 인스턴스에서 `/shared`만 전체 IPv4에 제공한다. 기존 루트 서비스, `/pilot`, CloudFront 문서 사이트는 관리망에서 사용한다. 별도 유료 인스턴스나 고정 IP는 추가하지 않았다.
- 시험용 사용자는 임의 생성한 토큰과 클라이언트 ID로 구분한다. 계정명은 시험용이며 역할은 PC별 등록·승인 결과로 정해진다. PC 자격은 관리자가 서버에서만 발급한다. 권한 회수와 PC 설치 자격 폐기는 별개다.

## 적용 상태

| 항목 | 확인한 값 |
| --- | --- |
| 서버 | `uneekor-link-test`, `ap-northeast-2`, 전용 개인 프로필, 계정 끝자리 4606 |
| Linux x86_64 musl | `target/first-pc-server/x86_64-unknown-linux-musl/release/link-server`의 SHA-256은 `ed254bf7372e47cb8cca62eeacc6dbb37afdb7efa5771569836fcedd0e820ad6` |
| 공유 서비스 | `link-shared`, `LINK_MODE=shared-pc`, 로컬 수신 8789, 전용 사용자와 `/var/lib/link-shared/shared-pc.sqlite3` |
| 인증 | 서버 내부 9445의 시험 인증만 허용. 키와 자격은 `/etc/link-shared`에 root 전용으로 보관. 서버와 DB의 외부 직접 접속 및 공개 PC 자격 발급 차단 |
| 외부 경로 | [허용 경로](../../deploy/shared/routes.caddy)만 새 서비스로 전달. 기존 경로는 원래 443 규칙의 단일 주소와 TCP 상대 주소를 비교. SSH는 기존 단일 주소, 80은 인증서 발급·갱신용으로 유지 |
| 개발자 자료 | `target/shared-014/Uneekor-Link-Shared.zip`, `Link-Trial.apk`. 서버 주소는 ZIP의 `origin.txt`에 고정. IP가 바뀌면 새 인증서와 클라이언트를 검수한 뒤 재발급 |

[설치 스크립트](../../deploy/shared/install.sh)는 기존 프록시와 서비스 파일 해시, 포트와 데이터 경로를 확인한 뒤 최초 한 번만 적용했다. 원본은 서버의 `/root/link-pre-shared-9vwFCy5t`에 백업했다. 관리망에서 기존 경로가 정상이고 비허용 출발지에서 차단되는 것을 확인한 뒤 443을 열었다. 프록시의 연결 상대 주소 검사를 제거하거나 예전 배포 스크립트로 덮어쓰지 않는다.

## 이 PC에서 실측하기

1. `state/shared-014`는 현재 사용자 전용이다. `phone-login.html`은 이 PC 앞에서 직접 시험할 휴대폰의 로그인 QR이며 `phone-pc.json`은 이 PC 자격이다. QR은 비밀번호처럼 관리한다. 개발자에게는 ZIP과 별도로 해당 역할의 시험 자격만 전달한다. `pc.json`은 별도 개발자 PC용이다. `owner.json`·`member.json` 또는 해당 로그인 QR은 다른 휴대폰에서 최초 사용한다. `one`·`two`·`three`·`check-pc`는 검증 전용이다.
2. 휴대폰에 APK를 설치하고 Wi-Fi를 끈다. 앱의 첫 스캔으로 이 PC에 표시한 `phone-login.html`을 읽고 창을 닫는다. 기존 런처와 Agent가 닫힌 상태에서 [휴대폰 시험 실행](../../scripts/shared-trial/Start-Phone.cmd)을 실행한다. 설정 화면의 PC QR을 앱에서 읽고 신청자를 확인해 PC에서 승인한다. 이 화면은 격리한 Debug 런처와 시험 로그인으로 동작한다. 30분 이내에 종료되며 종료 뒤 다시 열어도 서버의 등록은 유지된다.
3. 완전 종료 후 다시 열기는 일반 Debug로 확인한다. 격리 시험을 종료하고 런처 웹을 먼저 준비한다. 이 PC는 일반 Debug용 시험 프로필을 만들어 뒀으므로 아래 명령에서 새 자격을 지정하지 않는다. 같은 PC 자격을 두 런처에서 동시에 사용하지 않는다.

```powershell
.\target\shared-014\Uneekor-Link-Shared\Start-Shared.ps1 -LauncherPath 'C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe' -OpenLauncher -AllowLaunch
```

일반 Debug 런처는 개발 웹 UI가 필요하다. 개발 웹 UI는 Link 서버와 독립적이다. 자동 시작과 기존 로컬 프로필은 바꾸지 않았다. 시험 앱은 실제 서비스 앱과 별도 패키지다. 실제 서비스 앱에서 서버 주소만 바꿔 연결하지 않는다.

## 검증

- 관리망에서 기존 루트와 `/pilot` 상태 확인은 204, 각 미인증 목록 조회는 401이었다. 서울 서버에서 공인 주소로 다시 접속했을 때 두 기존 경로와 별도 문서 사이트는 403이었다. 새 경로는 204, 미인증 401, PC 발급·인증 모의 경로 404를 확인했다. 전달자 헤더를 넣어도 기존 제한은 유지됐다. 공인 주소를 통한 WSS 101과 인증된 전체 스냅샷을 확인했다.
- [격리 검수](../../scripts/shared-trial/verify.mjs)에서 수정된 Windows Agent와 WebView2 설정의 등록 QR을 SDK로 읽었다. QR 취소와 사용, 신청자 마스킹, PC 승인, Member 대기·승인·거절·회수, 이전 QR 폐기, 중복 접수 방지, 서버 재시작과 Agent 재접속, 런처 완전 종료 후 실행을 통과했다. 신규 서비스만 재시작했다. 이 검수는 새 QA 계정과 PC로 최초 인계 전에만 실행한다.
- SQLite 기록 12건 중 9건이 성공했다. 실행하면 안 되는 3건은 `occupancy_unknown` 2건, `simulator_busy` 1건으로 거부됐다. 이전 USB 24건과 별개다.
- 일반 Debug 경로로 전달용 Agent를 기동한 뒤 종료했다. SDK와 예제의 엄격한 타입 검사, ZIP에서 Owner·Member 조회 및 구독, ZIP·APK 내 발급 자격 부재, Android 서명과 파일 정렬을 확인했다. 개발자용 두 시험 계정의 기기 목록은 비어 있었다.
- Android 12 가상 기기의 WebView 91에서 초기 문서가 열리지 않던 문제를 수정했다. 최종 APK는 가상 카메라로 QA **계정 QR**을 읽고 서울 WSS에 연결해 이전에 등록한 PC와 명령 결과를 표시했다. 앱 재시작 후 로그인 복원, PC 온라인과 실제 창 상태를 확인했다. 종료 직후에는 서버에서 오프라인을 확인했고 앱을 다시 열어 오프라인 표시를 확인했다. 가상 기기에서 신규 PC 등록이나 명령 전송은 하지 않았다. API 문서 검사 16건이 통과했다.
- ZIP SHA-256은 `7ab868f33feee4a726f40f141635c893ce941224615140148b9a801cc5f4b821`이다. 최종 APK SHA-256은 `3dff71b6915e7e2d4dd3b2bf3c62581fc77d30bb7f71bd28ab9a9bb3fc3e2291`이다.
- 실제 Android LTE·5G 및 집 Wi-Fi, 일반 Debug의 종료 중 다시 열기와 장비 조회 중 최소화, 두 휴대폰 대면 검수는 남아 있다. 현재 주소는 공인 IPv4이며 IPv6 전용망과 기업망별 정책에 따른 접근 가능성은 미검증이다. 인증서 자동 갱신과 자격 재발급·회수 운영은 별도 확인한다.

## 빌드와 복구

- `target/shared-014/origin.txt`에 전용 SSH 설정과 AWS 인스턴스 조회가 일치하는 HTTPS 원점을 적는다. 끝에 슬래시나 경로를 붙이지 않는다. Windows Agent의 Release 출력은 `target/shared-014/agent`에 둔다. `python scripts/shared-trial/package.py`는 허용 목록의 파일만 묶는다. 압축본과 APK에 자격 파일·세션 내용이 없는지 다시 검사한다.
- Android 35 SDK와 개발 서명, Node 24에서 `npm ci --prefix scripts/shared-trial/android --ignore-scripts` 후 `scripts/shared-trial/android/Build.ps1`에 `-Origin`으로 같은 HTTPS 원점을 전달한다. 화면과 SDK를 APK에 내장하고 카메라로 스캔한다. 사용자 세션과 제어 자격은 Android Keystore의 키로 암호화한다.
- 외부 접속을 닫을 때는 원래 관리망에서 `deploy/shared/Access.ps1 -Action Restrict`를 먼저 실행한다. 기존 22·80 유지와 443의 단일 주소 제한을 새로 조회하고 확인한다. CloudFront 설정은 변경하지 않는다.
- 제한이 복구된 뒤에만 필요시 `link-shared`를 중지하고 자동 시작을 해제한다. 기존 프록시로 복구할 경우 백업한 Caddyfile을 복원하고 신규 shared.conf만 백업 경로로 옮긴 뒤 systemd를 다시 읽고 프록시를 재시작한다. 기존 서비스와 `/pilot`의 204·401, 신규 경로 차단을 확인한다. DB와 자격은 삭제하지 않는다.
- 재개할 때는 새 프록시, 관리 주소, 해시, 비허용망 403, 외부 발급 404와 기존 경로 상태를 다시 확인한 뒤 `deploy/shared/Access.ps1 -Action Open`을 적용한다. 인스턴스 IP·관리망·설정이 바뀐 상태에서는 먼저 재검수한다.
