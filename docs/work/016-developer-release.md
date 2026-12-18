# 016 개발자 배포 및 문서 최신화

**2026-12-17 · Windows 배포본 준비와 AWS 문서 재배포 완료**

[015 완료 범위](015-real-launcher.md#완료-범위) · [개발 문서](https://d22om9ns9k2910.cloudfront.net/) · [인계](../handoff.md) · [017 계획](017-developer-tools.md)

## 전달 대상

| 산출물 | 위치와 버전 |
| --- | --- |
| Windows x64 | `target/agent-016/dist/UneekorLinkAgent.exe` · 0.16.0 · 71,675,917바이트 |
| 개발 문서 | [기존 CloudFront](https://d22om9ns9k2910.cloudfront.net/) · [모바일 HTTP 직접 연동](https://d22om9ns9k2910.cloudfront.net/mobile.html) · OpenAPI 1.2.0-dev · Agent 프로토콜 v4 |

EXE SHA-256은 `f28036e9840143f201a195adda826ffcfb25866044da68593cf7b08889c49f71`이다. 문서 18개를 파일명과 SHA-256으로 대조한 [게시 도구](../../scripts/api-docs/publish.mjs)의 최신 목록 지문은 `MX4LDPEthsbrN/T87bXEdWcsuBOdWH5wFrz5TFl1d5E=`이다. 개인 자격은 두 산출물에 포함하지 않는다. EXE는 문서 버킷에 올리지 않았다.

## 2026-12-17 · 모바일 직접 연동 가이드 재배포

- 모바일 개발자가 회사 로그인 세션 관리, HTTP 요청, WebSocket 구독·재접속, 명령 결과 처리를 구현한다. 서울 서버가 인증과 권한을 검사하고 Agent가 동작을 실행하고 결과를 관찰한다. PC를 등록하기 전에도 첫 목록과 구독은 검증할 수 있다.
- 시작하기와 모바일 연동, 시스템 구조, Swagger와 WebSocket에서 패키지 의존성을 없앴다. 기존 앱의 패키징과 관리자용 PC 발급 절차는 [내부 개발과 운영](../../README.md#내부-개발과-운영)에 보존했다. 서버 계약과 기존 앱의 의존성, Agent 파일은 변경하지 않았다.
- 최초 게시본의 지문은 `oJQABCnbJhcp0bpDBAgKzA6i2C1RJUiF9wLIB7FghdY=`이다. 게시 전 기존 CloudFront와 일치하는 파일 18개를 보관했다. 10:40:54 KST에 새 파일 18개의 S3 체크섬과 허용 IP의 응답 20건을 대조했다. 10:41:21 KST까지 동일한 WAF와 외부망 20건 403, S3 원본 차단을 확인했다.
- 모바일 HTTP 6종의 이름·본문·헤더·ID와 구독 예시, 내부 절차 제외를 포함해 문서 검사 19건과 전체 관련 테스트 67건이 통과했다. Chrome에서 모바일 첫 요청과 결과 조회, 시스템 구조, WebSocket 재접속, 시작하기에서 연결한 Swagger 명령 상세를 확인했다. 실제 휴대폰 검수는 [모바일 담당자 인계](../handoff.md#다음-행동--모바일-담당자)에 남아 있다.

## Windows 구현과 검증

- `c0660fc` 기반 미커밋 R5 작업본과 형제 런처의 Link 소스를 사용했다. [빌드 설정](../../windows/Agent/UneekorLinkAgent.csproj)은 `SeoulRelease=true`일 때 win-x64 자체 포함 단일 파일로 게시한다. .NET SDK 9.0.314에서 .NET 8.0.27과 Windows Desktop 8.0.27을 포함했다. 재현은 [Agent 빌드](../../README.md#agent-빌드와-점검)를 따른다.
- [최초 설정](../../windows/Agent/SeoulSetup.cs)에서 런처 파일, PC별로 발급된 설치 자격, 종료 후 원격 열기 허용 여부를 수동으로 지정한다. 서버는 서울 HTTPS `/shared/`로 고정한다. 미등록 조회 성공 후 자격은 Windows 사용자별 DPAPI로 저장하고 `agent.json`은 마지막에 생성한다. 이미 사용 중이거나 비활성화한 기존 설정을 덮어쓰지 않는다.
- [Agent](../../windows/Agent/Program.cs)의 설치 후 `--check`는 등록 상태만 조회하고 종료한다. 새 명령 세션이나 설치를 만들지 않는다. 공개 서버 자격 발급과 자동 시작은 추가하지 않았다. 이전 로컬 검증을 위한 별도 빌드의 동작은 유지한다.
- **배포 EXE** · 빈 출력 폴더에서 파일 한 개를 확인했다. PATH에서 .NET을 제외하고 별도 런타임 추출 폴더를 지정해 최초 설정 창 표시·취소와 설정 미생성, 잘못된 서버·자격 누락·공개 자동 발급 요청 거절을 검증했다. 이 PC의 기존 암호화 자격으로 격리 프로필에서 서울 인증 조회가 성공했다. 별도 미발급 값으로 프로세스 유지와 두 번째 실행 차단을 확인했다. 네이티브 파일은 임시 폴더에만 풀렸고 EXE 옆에는 추가 파일이 생기지 않았다.
- **로컬 통합** · 동일 작업본의 일반 Agent와 모의 런처를 빌드한 뒤 `node scripts/smoke-account.mjs --shared-agent`를 실행했다. QR 판독, Owner 표시, Member 승인, 런처 종료 중 Agent 온라인, 재시작 후 자격 복원, 모의 명령 5종, 장비 관찰 중 최소화가 통과했다. 서울 실계정 R5 왕복은 [015의 격리 검증](015-real-launcher.md#r5-두-실계정-검증-결과)이다.
- **설정 저장** · 단일 파일에 포함한 Release 어셈블리의 설정 저장 코드를 격리한 임시 폴더에서 실행했다. 임의의 모의 자격으로 설정 경로 재조회, DPAPI 암호화·복호화, 다른 서버 범위에서 복호화 거부, 기존 파일 덮어쓰기 차단과 설정 충돌 시 새 자격 파일 정리를 확인했다.
- **경계** · 기존 Agent와 Debug 런처는 교체하지 않았다. 별도 새 PC에서 신규 설치 자격 입력부터 저장·등록까지의 실기, 실제 휴대폰과 센서 검수는 수행하지 않았다. 신규 PC도 Link 지원 런처와 웹 UI, 별도 설치 자격이 필요하다. [Windows 연동](../integration/launcher.md)을 따른다.

## 최초 문서 배포와 검증

1. 시작하기, 시스템 구조, 모바일 연동, Windows 연동, 기기 등록, 권한 관리, 원격 제어, Swagger, WebSocket, 문제 해결을 기존 6개 HTML과 섹션 링크로 구성했다. [이전 시험 환경](../legacy.md)은 웹 빌드에서 제외했다. 공개 HTTP 11개와 WSS 2개, 명령 5종은 [서울 프록시](../../deploy/shared/routes.caddy)와 구현을 대조했다.
2. [문서와 AWS 구성 검사](../api/README.md#로컬-미리보기) 17건, SDK strict 타입 검사, 모바일 예제 5개의 실제 앱 모듈·타입 검사가 통과했다. 기존 1.1.0-dev 사이트의 파일 18개를 로컬에 보관한 후 문서 전용 스택의 주소, Free 플랜 출력, 접근 모드와 실제 WAF를 대조했다.
3. 2026-12-17 10:11:51 KST에 [문서 배포](../../deploy/docs/README.md) 후 검증을 마쳤다. S3의 `site/` 아래 허용된 18개 파일만 교체하고 객체별 SHA-256 일치를 확인했다. 등록 IP에서 루트, 파일 18개, [명령 직접 링크](https://d22om9ns9k2910.cloudfront.net/http.html?op=sendCommand)의 응답 20개가 모두 로그인 없이 200이었다. 로컬 파일과 바이트가 일치했고 `no-store`와 CSP도 통과했다.
4. Chrome에서 시작 화면과 메뉴 10개, [Swagger UI](https://d22om9ns9k2910.cloudfront.net/http.html)의 명령 제출 상세·인증 헤더·요청과 응답, [WebSocket](https://d22om9ns9k2910.cloudfront.net/websocket.html)의 두 경로와 재접속·결과 안내를 확인했다.
5. 실제 CloudFront의 HTTPS 전용 설정, WAF 기본 차단, 기존 공인 IPv4 `/32` 한 개와 요청 제한이 배포 전후 동일했다. 허용망 밖의 서울 호스트에서 같은 20개 URL은 모두 403이었다. HTTP 루트와 S3 원본 두 건은 403, `/console.html`, `/pilot/healthz`, EXE 경로는 404였다. 서울의 015 실행 파일과 설정 해시도 대조했다. 서울 서버·DB·방화벽과 문서 인프라는 변경하지 않았다.

최종 회귀 검사에서 문서와 AWS 구성 17건을 포함한 Node 테스트 65건이 모두 통과했다. 문서를 다시 빌드해 게시 시점과 목록 지문이 같은지 확인하고 EXE 파일명·크기·SHA-256을 위 기록과 대조했다.

오류가 발생하면 [이전 검증본 복구](../../deploy/docs/README.md#장애-대응과-복구)로 문서 파일 전체를 복구하고 허용망과 외부망을 다시 검사한다. Windows에서는 문제의 새 Agent만 종료하고 기존 런처 경로와 사용자 프로필을 보존한다. 설치 자격을 재발급하거나 등록 상태를 지우는 방법으로 복구하지 않는다.
