# 023 Windows Link Agent 최초 설치와 관리자 배포

**2026-12-21 · P0 · 로컬 격리 검증**

서울 실서버는 [08:37 등록 관리 적용본](023-developer-reset.md)을 유지한다. 실행 중인 Linux 서버의 SHA-256은 `5353ab79eafe580456ad561dde64a504eff452966ca6a4d8104a7574dc9c990e`다. HTTPS 상태 204, 관리자 첫 화면 200, 배포 API와 다운로드 페이지 404를 확인했다. 아래 주소는 새 서버와 프록시를 적용한 뒤 사용한다.

## 사용자 설치

| 용도 | 안내 페이지 | 최신 파일 |
| --- | --- | --- |
| 일반 사용자 | `/shared/download/` | `/shared/download/latest.exe` |
| 개발 전용 | `/shared/download/dev/` | `/shared/download/dev/latest.exe` |
| 내부 QA | 관리자가 서명된 버전에서 배포할 파일을 선택 | 관리 세션으로만 다운로드 |

1. Windows x64 PC에서 Link 지원 런처를 준비한다. 게임과 런처를 닫고 EXE를 실행해 런처 폴더와 원격 열기 허용 여부를 선택한다. 회사 서명이 없는 시험본은 관리자가 지문을 대조한 내부 검수에만 사용한다.
2. 새 PC는 런처를 다시 열고 설정 → Uneekor Link에서 QR을 만들어 등록한다. 0.19.2 등 기존 설치는 동일한 Windows 사용자와 서울 주소로 **다시 설치**한다. 설치 전 채널과 공개키가 이미 설정됐다면 같은 값을 사용한다. 기존 PC 자격, 권한, 명령 저널은 유지한다. 진행 중인 교체는 먼저 복구한다.
3. 설치본은 사용자별 `%LOCALAPPDATA%\Uneekor\LinkAgent`의 Agent와 별도 경로에 업데이트 도구를 준비한다. 현재 사용자 시작프로그램에 `Uneekor Link Updater.lnk`를 만들고 즉시 감시를 시작한다. 등록 완료 후 주기적으로 PC 자격으로 정책을 조회한다. 정상 주기는 15분, 보류·오류 재시도는 1분이다. 업데이트 도구 자체는 자동 교체하지 않는다.
4. 사용 중에는 런처가 트레이에 있어도 교체를 보류한다. 런처와 게임을 종료하고 등록 작업이나 명령이 끝나면 다시 확인한다. 연결 실패는 재접속을 기다린다. 기동 실패 시 직전 정상본을 복원하고 실패한 버전은 재시도하지 않는다. 파일이나 기록이 불명확하면 수동 복구가 필요하다.

**런처 연동 검토** · 인접 런처 웹의 `src/features/uneekor-link/components/link-settings-page.tsx`에서 Owner이며 제품 실행 중이 아닐 때 `linkSettingsEnabled`가 거짓이면 `Unavailable`을 렌더링한다. WPF의 `WebViewModule/Protocol.cs`는 Agent 설정 또는 기존 First PC 설정을 확인한다. 이 분기에서 설치 안내를 기본 브라우저로 열고 설치 후 기존 다시 시도를 사용하면 된다. 고정된 일반 안내 URL만 허용하고 QR이나 토큰을 URL에 싣지 않는다. 인접 저장소의 메뉴와 브리지는 변경하지 않았다.

## 패키지 만들기

Windows x64 .NET 8 SDK와 Node 24, 발급된 P-256 PEM 개인키, UTF-8 변경사항 파일을 준비한다. [게시 스크립트](../../scripts/publish-agent.ps1)는 같은 버전 이름을 덮어쓰지 않도록 새 출력 폴더를 사용한다. 예시 만료일은 운영 기간에 맞게 조정한다.

~~~powershell
$release = @{
    PrivateKey = 'D:\signing\link-release.pem'
    Notes = '.\release-notes.txt'
    Expires = '2027-06-30T00:00:00Z'
}
.\scripts\publish-agent.ps1 @release -Version 0.23.0 -Audience dev -Output target/release-dev
.\scripts\publish-agent.ps1 @release -Version 0.23.1 -Audience qa -Output target/release-qa
.\scripts\publish-agent.ps1 @release -Version 0.23.2 -Audience user -CompanyThumbprint $thumbprint -TimestampServer $timestamp -Output target/release-user
~~~

- 각 결과에는 설치 EXE, 관리자 등록용 `.link`, 서버 초기 설정용 공개키 `catalog.json`이 있다. 운영 개인키와 인증서는 서명 환경에서만 보관한다. 일반 사용자용은 현재 사용자 인증서 저장소의 회사 인증서로 Authenticode 서명과 타임스탬프를 확인한 뒤 패키지에 서명한다. 서버는 신뢰하는 발급자의 P-256 서명, 대상 구분, 안내 문구, 파일 길이와 SHA-256을 검증한다. Authenticode 신뢰 체인은 Windows 발급 과정에서 확인한다.
- 한 환경은 동일한 P-256 키를 유지한다. `.link`는 메타데이터 JSON 한 줄과 원본 EXE로 구성한다. 버전 ID는 배포 대상 접미사를 포함해 최대 48자다. 파일당 최대 256 MiB, 목록은 64개까지다. 같은 ID 또는 동일 파일을 다른 릴리스에 재사용할 수 없다. 기존 설치를 식별하고 복귀하려면 이전 버전과 파일을 보관한다. 만료 전 새 버전을 준비한다.
- `dev` 신규 설치는 DEV, `qa`와 `user` 신규 설치는 QA 채널을 사용한다. 자동 교체로 채널이 바뀌지 않는다. Stable은 이번 범위에 없다.

## 서버 설정과 복구

- 기존 `shared-pc`, `seoul-web`, 관리망과 로그인 설정을 유지하고 `LINK_AGENT_CATALOG`에 위 `catalog.json`의 절대 경로를 지정한다. 예를 들어 `/var/lib/link-shared/agent/catalog.json`을 사용한다. 관리자가 공개키와 빈 `builds` 배열을 확인하고 파일과 상위 폴더의 쓰기를 제한한다. 하위 `packages/`만 서비스 사용자가 쓸 수 있게 준비한다. 앱 DB와 패키지를 함께 보존한다. 공개키 파일에 개인키를 넣지 않는다.
- [공개 경로](../../deploy/shared/routes.caddy)의 `@agentGet`, `@agentPost` 블록을 기존 `handle_path /shared/*`에 반영한다. 설치 안내와 파일 GET·HEAD, PC 상태 보고와 교체 POST, 허가된 버전 GET만 추가한다. 기존 [관리망 프록시](../../deploy/shared/admin-web.caddy)와 나머지 경로는 유지한다. 관리자 이관이나 초기 계정 발급을 반복하지 않는다. 기존 읽기 전용 모드와 격리 시험용 키·교체 시험 설정은 함께 사용할 수 없다.
- 실서버 적용 전 격리본에서 등록·명령·계정 보존, 권한 회수, 이전 실행본 복귀, 비허용망 차단, 로그인 후 Agent 기동과 실제 PC의 2분 정상 확인을 검수한다. 대상·담당자와 적용 시각을 확정한 뒤 유휴 상태에서 실행본, 프록시, 서비스 설정과 DB를 백업한다. 적용 후 기존 세션은 다시 로그인한다.
- 서버 복구 시 게시와 신규 교체를 중지하고 진행 중인 확정을 확인한다. 이전 실행 경로와 프록시를 복원하고 새 카탈로그 설정을 해제한다. 최신 DB와 파일을 유지한다. 이미 적용된 PC는 서버 전환 전에 정상본 복귀를 별도 실행한다.

## 관리자 운용

1. 기존 개인 계정으로 **Agent 배포**를 연다. 일반·최고 관리자는 등록·게시·배포·중지·복귀를 할 수 있다. 조회 관리자는 목록과 다운로드만 사용할 수 있다. 브라우저는 같은 세션의 쿠키와 인증 헤더를 사용한다. 신뢰한 출처의 `POST /admin/deployments/packages`만 바이너리 전송을 허용한다.
2. `.link`를 등록하고 버전, 변경사항, 등록자와 지문을 대조한다. 등록만으로 다운로드나 자동 교체가 시작되지 않는다. 게시 전·회수 후·만료 시 고정 EXE는 404다. **게시**는 해당 고정 링크를 누구나 받을 수 있게 하므로 개발용은 공개가 허용된 경우에만 사용한다. 내부 QA용은 공개할 수 없다.
3. DEV PC에 배포할 버전을 선택해 대상 PC·오프라인 수와 사유를 확인한다. 첫 보고가 없는 PC와 확인 이후 새로 등록된 PC에는 적용하지 않는다. 대상이 바뀌면 재조회한다. 같은 요청 ID로 재확인해도 한 번만 반영한다. QA 지정과 일반 사용자용 게시는 DEV에서 정상 확인한 동일 파일만 허용한다. 일반 파일을 게시하거나 QA에 적용하면 이후 내부 QA 파일로 돌아갈 수 없으므로 먼저 일반 서명 복귀본을 준비한다.
4. 화면은 실제 실행 버전과 목표를 구분한다. 온라인, 최근 30분 내 보고, 목표 버전과 정책 순번 일치, 정상 확인을 모두 만족해야 성공이다. 실패·자동 복구·보류·대기와 마지막 보고를 PC별로 확인한다. 오프라인 및 미보고는 성공으로 집계하지 않는다.
5. **중지**는 새 교체를 막는다. 이미 교체 허가를 받은 PC는 작업을 마친다. **복귀**로 해당 채널에서 확인한 정상 버전을 다시 지정한다. 최초 설치 파일도 바꿔야 하면 **게시 중지** 또는 이전 버전 **게시**를 별도로 실행한다. 변경 이력에는 최근 50건의 작업자·사유·대상 수·버전을 표시한다. 최고 관리자는 감사 이력에서 거부된 요청도 확인한다.

## 검증

- Rust 형식, Clippy, 워크스페이스 테스트와 HTTP·소켓 회귀 검사를 실행한다. `node scripts/smoke-account.mjs --seoul-admin`은 HTTPS 관리자 인증과 등록 관리, 서명 검증, 링크 게시·회수와 역할 검사를 수행한다. `LINK_TEST_AGENT_EXE`로 로컬 EXE를 지정하면 파일 내용을 끝까지 비교한다.
- `.\scripts\verify-agent-update.ps1`은 임시 설치·로그인 바로가기·재설치와 장애 복구를 확인한다. `.\scripts\verify-deployments.ps1`은 기존 격리용 키 방식으로 Windows 임시 PC 두 대에서 DEV와 QA 교체를 확인한다. Chromium 검사에는 `LINK_ADMIN_BROWSER`로 설치한 playwright-core 폴더를 지정한다.
- 2026-12-21 선별 소스의 로컬 Linux musl 릴리스 SHA-256은 `84639DCBF37568966B89BEAA4E1E5E7A7B02102BF2E1EB0AF5DC84CDF052AE96`이다. 검수용 DEV 0.23.0은 `DE1D38ED…BD4F9`, 내부 QA 0.23.1은 `F3892FB4…EDD93`이다. 두 EXE 모두 로컬 시험 키로 패키지를 만들었으며 회사 코드 서명과 실서버 배포는 하지 않았다.
