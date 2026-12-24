# 개발 문서 빌드와 배포

[시작하기](https://d22om9ns9k2910.cloudfront.net/) · [Swagger](https://d22om9ns9k2910.cloudfront.net/http.html) · [WebSocket](https://d22om9ns9k2910.cloudfront.net/websocket.html) · [019 v7 게시 기록](../work/019-launcher-software.md#서울-v7-배포-결과)

2026-12-18에 서울 019 v7과 일치하는 OpenAPI `1.9.0`을 기존 사이트에 게시했다. [018](../work/018-unlink.md) 신청 취소·나가기·PC 등록 해제·휴대폰 조회, [런처 종료](../integration/mobile.md#런처-종료와-다시-열기), [제품별 판정](../integration/mobile.md#이-pc의-소프트웨어)과 [게임 실행 4종](../integration/mobile.md#게임-실행-v7-api)을 지원한다. 이메일 OTP 관련 4개 작업은 격리 시험 전용이다. Swagger는 지정된 공인 IPv4 한 곳에서만 읽을 수 있다.

버전 생략·v4는 명령 5종, v5는 6종, v6는 7종, v7은 최대 11종이다. 첫 PC 목록의 응답 헤더, [v7 프레임](websocket.md#게임-실행-v7-프레임)과 각 PC의 지원 목록을 확인한다. `sendCommand`의 `x-game-start`에 등록된 Owner 단말의 실행 조건과 제품별 결과를 적었다. [개인별 결과와 구독 분리](websocket.md#제품-조회와-개인정보)를 따른다.

## 공개 명세와 내부 경로

OpenAPI 1.9.0과 소켓 문서는 `/shared`의 앱·Agent 계약을 다룬다. 아래 경로는 별도 접근 조건과 수명 주기를 가지며 공개 Swagger의 명령이나 `supported_actions`에 추가하지 않는다.

| 환경 | 계약과 검증 위치 |
| --- | --- |
| 서울 관리자 웹 `/admin/` | [진단 조회](../work/023-seoul-admin.md#조회-api)와 [관리자 인증·권한 변경](../work/023-admin-web.md#관리-api). `/shared` 요청과 관리 쿠키를 분리한다. |
| 로컬 관리 리스너 | [가상 PC와 시험 초기화](../work/023-link-admin.md#다음-작업-시작점). 격리 모의 계정과 전용 키로 검증한다. |
| Agent 배포 시험 | [배포와 교체 예약](../work/023-agent-deployments.md#격리-배포-api). 서울 공개 프록시에서 제공하지 않는다. |
| 제품별 원격 다운로드 | [네 제품 목록과 제어](game-download.md#제품별-다운로드). 서울 DEV의 [VIEW 설치](game-download.md#view-신규-설치-요청)와 [Refine+ 업데이트](game-download.md#refine-업데이트-요청)는 최초 설정이 끝난 PC에서만 요청할 수 있다. |
| GameDay 신규 설치와 업데이트 | [서명된 소형 패키지와 최종 Owner 확인](game-download.md#격리-설치-시험). `/v1/devices/{device_id}/gameday-install`은 로컬 Debug 연동 시험에서만 사용한다. |

## 로컬 미리보기

Node 24, Python 3.11 이상을 준비한다. 저장소 루트에서 실행한다. 첫 줄은 최초 설치나 의존성 변경 시 필요하다.

```powershell
npm ci --prefix scripts/api-docs --ignore-scripts
npm test --prefix scripts/api-docs
node scripts/api-docs/publish.mjs
node scripts/api-docs/serve.mjs
```

[시작하기](http://127.0.0.1:8808/docs/) · [시스템 구조](http://127.0.0.1:8808/docs/flows.html) · [모바일 연동](http://127.0.0.1:8808/docs/mobile.html) · [Windows 연동](http://127.0.0.1:8808/docs/launcher.html) · [명령 상세](http://127.0.0.1:8808/docs/http.html?op=sendCommand) · [WebSocket](http://127.0.0.1:8808/docs/websocket.html)

인자가 없는 게시 도구는 `target/link-api-docs/`를 빌드하고 파일 18개의 목록 지문을 표시한다. 로컬 서버는 루프백에만 바인딩된다. 원본을 고친 뒤 다시 빌드하고 새로고침한다. 서버 종료는 Ctrl+C다.

## 변경할 원본

| 메뉴 | 원본과 검증 |
| --- | --- |
| 시작하기 · 문제 해결 | [개발 환경과 오류 대응](../integration/README.md)을 수정한다. [첫 화면과 메뉴](../../scripts/api-docs/build.mjs)는 명령 단건 조회의 OpenAPI 응답 예시를 표시한다. |
| 시스템 구조 · 기기 등록 · 권한 관리 · 원격 제어 | [흐름 페이지](../../scripts/api-docs/flows.mjs)에서 `#owner`, `#member`, `#command`를 각각 연결한다. |
| 모바일 연동 · Windows 연동 | [모바일](../integration/mobile.md)은 로그인·HTTP·구독·명령을 구현할 수 있도록 요청과 응답을 [OpenAPI](openapi.yaml) 및 [소켓](websocket.md)과 대조한다. [Windows](../integration/launcher.md)는 [단일 Agent](../../windows/Agent/SeoulSetup.cs)와 대조한다. 패키징과 관리자용 발급 요청은 [내부 안내](../../README.md#내부-개발과-운영)에만 둔다. |
| Swagger | [OpenAPI YAML](openapi.yaml)이 JSON과 UI의 공통 원본이다. [공개 프록시 경로](../../deploy/shared/routes.caddy), [공통 라우트](../../crates/server/src/main.rs), [PC와 권한 라우트](../../crates/server/src/shared_pc.rs), [휴대폰 라우트](../../crates/server/src/controllers.rs)를 함께 확인한다. `servers`에 `/shared`를 포함하며 서버 내부 설치 발급은 외부 API에서 제외한다. |
| WebSocket | [메시지 명세](websocket.md)를 [공유 타입](../../crates/protocol/src/lib.rs), [소켓 처리](../../crates/server/src/sockets.rs), SDK의 재접속과 대조한다. |

[문서 검사](../../scripts/api-docs/docs.test.mjs)는 메뉴 10개, 링크와 앵커, 서버 주소, 공개 HTTP 18개와 소켓 2개, v4~v7 명령 5·6·7·11종, 예시와 Swagger 설정을 확인한다. 모바일 HTTP 요청 13종의 헤더·본문·ID와 구독 메시지를 대조하고 게임별 실행·결과, 권한 결정 5종과 PC 해제 요청 2종, 휴대폰 목록·인증·상태 조회·취소 및 목적별 필드 제한을 확인한다. 내부 절차가 배포본에 섞이면 실패한다. [배포 검사](../../scripts/api-docs/aws.test.mjs)는 파일 범위, 비밀값 차단, 접근 제어, 응답 헤더, 비용 차단 함수와 모의 게시를 검증한다. 이전 방식은 [과거 기록](../legacy.md)에서만 다룬다.

## 기존 사이트 갱신

1. 전용 AWS 프로필로 계정, 배포 주소와 실제 WAF 기본 차단·허용 주소를 확인한다. [기존 사이트 게시 절차](../../deploy/docs/README.md#스택-생성과-접근-제어)의 `office` 상태 갱신을 따른다. 콘텐츠 교체 시에는 스택과 허용 목록을 바꾸지 않는다.
2. `node scripts/api-docs/publish.mjs --publish $profileName`으로 문서 파일만 교체한다. `node scripts/api-docs/access.mjs verify $domain`으로 등록 IP에서 20개 URL의 상태·보안 헤더와 로컬 SHA-256 일치를 확인한다. 다른 공인 IP에서는 `blocked`로 403을 확인한다.
3. 브라우저에서 시작 화면, 명령 상세와 WebSocket을 열고 HTTP와 S3 원본 거절도 재확인한다. [019 기록](../work/019-launcher-software.md#서울-v7-배포-결과)과 [인계 현황](../handoff.md)에 결과를 남긴다. 복구할 때는 [장애 대응과 복구](../../deploy/docs/README.md#장애-대응과-복구)를 따른다.
