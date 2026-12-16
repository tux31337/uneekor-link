# Uneekor Link 인계 현황

## AWS 개발 문서 · 지정 공인 IP에서 열람 가능

**2026-12-16** · [문서 주소](https://d22om9ns9k2910.cloudfront.net/) · [013 배포 검증](work/013-aws-docs.md#aws-배포-기록) · [AWS 배포와 복구](../deploy/docs/README.md) · [로컬 미리보기](api/README.md)

1. **[개발 문서](https://d22om9ns9k2910.cloudfront.net/)와 [Swagger UI](https://d22om9ns9k2910.cloudfront.net/http.html)**는 사용자가 지정한 공인 IPv4 한 개에서 별도 로그인 없이 열린다. 네트워크 종류와 무관하게 같은 주소를 공유하면 열람할 수 있다. 주소가 바뀌면 [접근 제어 절차](../deploy/docs/README.md#장애-대응과-복구)에 따라 기존 허용 주소를 회수하고 교체한다.
2. 개인 AWS `us-east-1`의 `uneekor-link-docs`는 CloudFront Free를 사용한다. 등록 IP에서 HTTPS 20개 경로의 200, 보안 헤더와 파일 일치를 검증했다. HTTP와 S3 원본 직접 요청은 403, 문서 외 두 경로는 404였다. WAF 기본 차단과 허용 주소 한 개를 재확인했다. 개방 후 다른 공인 IP에서의 실접속은 미검증이다.
3. [공유 기록](work/009-team-pilot.md#개발자-문서-공유)에 주소와 버전을 남겼다. 팀 전달과 GitHub 자동 게시는 진행하지 않았다. 로컬 검토용 [문서 ZIP](work/013-aws-docs.md#빌드와-검증)은 `target/uneekor-link-api-docs-aws-preview.zip`이다. 서울 Lightsail과 시험 API 인증은 변경하지 않았다.
4. [문서 월 실제 비용](../deploy/docs/README.md#월-비용과-자동-차단)이 0.50 USD를 넘으면 이메일, 1 USD를 넘으면 이메일과 WAF 자동 차단이 설정돼 있다. 반영 시차가 있으며 재개는 수동이다. 계정 전체 7·10 USD 초과 시에는 이메일만 보낸다.

## PC 공유 개발 현황

**2026-12-16 · PC별 Owner·Member 승인과 별도 Windows Agent 구현 · 격리 검증 완료 · 서울 미배포**

[새 제품 기준](remote-control.md#기기-등록과-제어-권한) · [012 설계·구현·검증](work/012-shared-pc.md) · [담당별 연동](integration/README.md)

1. [PC 공유 로컬 검증](../README.md#pc-공유-로컬-검증)은 통과했다. 다음은 [별도 시험 PC 구성](../README.md#별도-시험-pc-구성)이다. `shared-pc` 서버·전용 DB, Agent, 이번 변경이 들어간 WPF 및 런처 웹을 사용한다. 기존 `first-pc` 자격과 DB를 혼용하지 않는다.
2. 실제 Windows 로그인 자동 시작, 실제 WebView의 최초 신청 확인과 등록 QR 옆 Owner 표시를 검수한다. A가 등록하고 B를 승인한 뒤 C가 런처에 로그인한 상태, 로그아웃·종료 상태에서 A·B만 제어되는지 확인한다. 잠금·Live Range·실제 장비, 종료 후 실행은 실기 전이다.
3. [모바일 v2 QR과 승인 연동](integration/mobile.md#pc-공유-개발-기준)은 RN 담당자가 진행한다. 계정당 첫 제어 단말 한 대로 검증했다. 이전·복구, 추가 단말, 설치 자격 발급 운영 정책은 별도 결정이 필요하다.

관리 PC에는 새 시작 프로그램이나 설정을 적용하지 않았다. 현재 서울 시험 서버와 기존 ZIP은 아래 v4 동작을 유지한다. 세 저장소 모두 작업본 기준이다.

PC 공유 구현 당시의 문서 ZIP은 [012 검증 기록](work/012-shared-pc.md#기록)에 보존했다. 구조도와 승인·명령 흐름은 위의 최신 문서 ZIP에서 `index.html`을 열어 확인한다.

## 기존 서울 시험 인계

**2026-12-16 · 일반 Debug F5용 서울 시험 설정과 프론트 개발자용 ZIP 검증 완료 · 다른 PC에서 실제 오너 로그인과 등록 확정은 검수 전**

[Windows 실행 안내](integration/pilot.md) · [배포와 검증 기록](work/011-internal-handoff.md#서울-시험-서버와-런처-v4) · [작업 기록 색인](work/README.md) · [HTTP](api/openapi.yaml) · [WebSocket](api/websocket.md)

### 기존 v4 시험을 계속할 경우

1. 관리 PC는 [F5 설정](integration/pilot.md#일반-debug-f5)을 완료했다. 같은 PC의 `uneekor-launcher-web`에서 `pnpm dev`를 켠 뒤 일반 Debug x64 F5로 오너 로그인한다. 미등록이면 Settings → Uneekor Link에서 QR이 발급되고, 등록 후에는 자동으로 재접속한다. 기존 **다시 시도**의 원인과 수정 위치는 [011 기록](work/011-internal-handoff.md#다시-시도-표시-원인)을 참조한다.
2. 다른 프론트 개발자에게는 아래 새 ZIP과 [실행 안내](../scripts/wpf-pilot/frontend.md)를 제공한다. 웹 소스는 사용자가 별도로 공유한다. 기존 런처가 실행 중이지 않은 시험 PC에서 압축을 새 경로에 풀고 개발 서버를 먼저 켠다. 웹 프로젝트의 두 번째 PowerShell에서 ZIP의 `launcher\Start-Pilot.ps1`에 `-SessionPath`로 별도 PC 시험 세션을 지정한다.

**`target/uneekor-link-launcher-frontend-win-x64-v4.zip`** · 159,193,293바이트 · SHA-256 `fca2c5af570316c9ed388fd1f905ec79399ac014a360b29aff8b16bf9c8e5d98`. [검증 기록](work/011-internal-handoff.md#일반-debug와-프론트-zip-검증-기록)

### v4 인계 범위

Link 담당 범위는 서버와 런처다. 모바일 앱의 화면·스캔·로그인 연동은 모바일 담당자가 진행한다. 세 저장소 모두 작업본 기준이므로 기존 변경을 보존한다.

- 배포 서버는 기존 허용망에서 `/pilot/healthz` 204, 미인증 기기 목록 401을 확인했다. 기존 계정 서비스와 DB를 분리해 유지했다. AWS CLI 로그인이 만료되어 방화벽을 변경하지 않았다. 다른 네트워크와 LTE·5G는 검수 전이다.
- ZIP에는 정적 웹·프론트 소스와 시험 자격을 넣지 않았다. 키가 포함된 EYE MINI LITE 선택 드라이버도 제외했다. 웹 변경 소스가 들어간 구형 v4 ZIP과 초기 v1은 배포하지 않는다.
- 관리 PC에서 일반 Debug의 기본 설정 인식과 Release 비활성화를 확인했다. ZIP의 실제 DLL을 새 폴더에서 격리 WPF·WebView2와 함께 열었다. 로컬 QR 발급·취소, 서울 검증 계정의 재접속과 명령 5종, 실시간 상태, 종료 후 초기화, GameDay 실행 거절 409가 통과했다. 오너 로그인 응답은 모의 처리했다.
- 사용자 전용 `state/pilot-011`의 `pilot-pc.json`과 `pilot-app.json`이 인계용 한 쌍이다. 관리 PC에는 첫 오너 연결 파일이 있다. 서버의 등록 PC는 확인 당시 0대였다. **계정당 PC 한 대·휴대폰 한 대**이므로 동시에 검수하는 다른 개발자에게는 별도 시험 계정이 필요하다. PC와 앱 세션은 각각 별도 보안 경로로 전달한다. `check-*`는 검증용이다. 파일이나 개인 계정 정보를 채팅·Git·로그에 올리지 않는다. 실계정 토큰·회사 키를 개인 AWS에 보내지 않는다.

### 서울 시험 후속 확인

1. 별도 시험 PC에서 실제 오너 로그인과 설정 QR을 확인한다. 사용 중인 기존 Debug 런처는 종료하거나 덮어쓰지 않았다. 일반 런처 시작 시 캐시 정리와 관련 프로세스 종료가 있으므로 [빌드 주의사항](work/006-wpf-integration.md#새-대화에서-시작할-곳)을 따른다.
2. 서울 시험 API를 허용망 밖에서 검수하려면 AWS 로그인 상태, 대상 망과 443 규칙을 확인한다. 현재 IP 인증서의 마지막 확인 만료 시각은 2026-12-21 03:40:18 KST다. [기존 운영 기록](work/001-aws-guardrails.md)에 따라 갱신과 관리망 접근을 확인한다. 외부 API 전체 공개는 미완료다.
3. [장비 실기](work/010-launcher-controls.md#모바일-연동-전-확인-항목)는 EYE MINI CORE부터 진행한다. `reachable`은 타석 주소의 응답이다. 실제 연결·해제·재연결 및 장비 교체는 센서와 함께 검증한다.

### 이후 WPF 실기

- [기존 WPF 기록](work/006-wpf-integration.md)과 [실계정 로컬 등록](work/009-team-pilot.md#실계정-첫-등록과-창-표시)에 트레이·최소화·오너 전환 검증이 있다. [이전 LTE 시험](work/007-lte-direct.md#최소화-후-가림)의 임시 경로와 예외는 회수했다.
- Windows 잠금 중 거절과 Live Range 샷 수신·포커스 유지는 보류 중이다. [RN 개별 로그아웃](work/008-device-registration.md#rn-로그아웃-후속-과제) 수정과 [양쪽 로그아웃 검수](../README.md#개발용-앱과-런처-개별-로그아웃)는 별도 진행한다.
- 현재 시험 계정당 PC 한 대·휴대폰 한 대다. [추가·교체·OTP](remote-control.md#제어-기기-교체와-해제)는 제품 계획이다. 배포한 v4는 GameDay 실행을 지원하지 않는다.
