# 개발자 웹 문서 실행과 사내 공유

모바일과 런처 개발자가 같은 주소에서 담당별 가이드, Swagger UI, 소켓 메시지와 검수표를 읽는다. 정적 문서이므로 서버, PC 런처, 시험 계정 없이 볼 수 있다.

**개발 모드 구분** · `SharedPC`는 Windows Agent와 PC별 소유·공유 API다. 서울 v4는 `FirstPC`를 사용한다. 서버 주소와 QR 버전을 확인한 뒤 해당 그룹의 계약을 따른다.

## 로컬 미리보기

Node 24에서 Link 저장소 루트 기준으로 실행한다. 첫 줄은 처음 준비할 때와 의존성이 바뀐 경우에 실행한다.

```powershell
npm ci --prefix scripts/api-docs --ignore-scripts
node scripts/api-docs/serve.mjs
```

[시작 화면](http://127.0.0.1:8808/docs/) · [전체 구조와 통신 흐름](http://127.0.0.1:8808/docs/flows.html) · [모바일 앱](http://127.0.0.1:8808/docs/mobile.html) · [launcher-web과 launcher-native](http://127.0.0.1:8808/docs/launcher.html) · [Swagger UI](http://127.0.0.1:8808/docs/http.html) · [WebSocket](http://127.0.0.1:8808/docs/websocket.html)

미리보기 주소는 실행한 PC에서만 열린다. 다른 포트가 필요하면 실행 파일 뒤에 포트 번호를 지정한다. Ctrl+C로 종료한다. 명세를 변경하면 다시 빌드하고 브라우저를 새로고침한다.

## 사내 웹으로 공유

Node 24와 Python 3.11 이상을 준비한다. [현재 배포 상태](../work/013-aws-docs.md)에서 공인 IP 허용 여부를 확인한다. 전체 차단 중에는 로컬 미리보기로 검토한다.

```powershell
npm test --prefix scripts/api-docs
node scripts/api-docs/publish.mjs
```

1. [시험 환경과 지원 빌드](../integration/README.md#시험-환경과-지원-빌드)를 최신 상태로 맞춘 뒤 위 검사와 빌드를 실행한다. 위 명령은 AWS에 접속하지 않는다. `target/link-api-docs/`에 생성한 `index.html`과 정적 파일만 [AWS 배포 절차](../../deploy/docs/README.md)에 따라 전용 주소의 루트에 게시한다. Swagger UI와 스타일을 포함해 외부 CDN이 필요 없다. 프로젝트 루트나 제어용 HTML 콘솔은 제외한다.
2. 허용된 IP에서는 별도 로그인 없이 시작 페이지, `http.html?op=sendCommand`, `websocket.html`과 `openapi.yaml` 다운로드를 확인한다. 실제 API 시험 환경과 인증은 별도로 준비한다.
3. [접근 검수](../work/011-internal-handoff.md#3-전달-전-검수표)에서는 지정한 공인 IPv4 하나만 허용한다. 게스트 Wi-Fi와 VPN도 같은 공인 IP를 쓰면 같은 규칙이 적용된다. 다른 IP에서는 Swagger UI, 명세 원본, `spec.js`와 정적 자산을 포함해 모두 403이어야 한다. 외부용 Link 시험 API 호스트에는 문서를 게시하지 않는다.
4. [공유 기록](../work/009-team-pilot.md#개발자-문서-공유)에 게시 주소와 대상 버전, 검증 결과를 남기고 담당자에게 사내 URL을 안내한다.

Swagger UI는 읽기 전용이다. 명세의 `link.example.invalid`는 형식 예시이며 로그인·명령 실행 기능은 없다. [등록 시험](../../README.md#첫-pc와-휴대폰-등록-시험)으로 실제 호출을 검증한다.

## 변경할 원본

| 내용 | 원본과 검증 |
| --- | --- |
| HTTP 경로·인증·본문·응답·오류 | [OpenAPI YAML](openapi.yaml)을 [서버 라우트](../../crates/server/src/main.rs), [첫 등록 경로](../../crates/server/src/first_pc.rs), [PC 공유 경로](../../crates/server/src/shared_pc.rs)에 맞춘다. JSON과 Swagger UI는 같은 YAML에서 생성한다. |
| 앱 구독과 런처 프레임 | [WebSocket 명세](websocket.md)를 [공유 타입](../../crates/protocol/src/lib.rs) 및 [소켓 처리](../../crates/server/src/sockets.rs)와 함께 수정한다. |
| 구조도와 통신 흐름 | [흐름 페이지](../../scripts/api-docs/flows.mjs)의 첫 등록, Member 승인·회수, 명령 완료 조건을 [연동 안내](../integration/README.md)와 대조한다. 새 정적 파일은 [빌드](../../scripts/api-docs/build.mjs)와 [CloudFront 허용 목록](../../deploy/docs/site.yaml)에 함께 반영한다. |
| 담당별 연결 순서와 검수 | [모바일](../integration/mobile.md), [런처](../integration/launcher.md), [지원 빌드와 공동 검수표](../integration/README.md#시험-환경과-지원-빌드)를 수정한다. 시작 화면과 웹 구성은 [문서 빌드](../../scripts/api-docs/build.mjs)에서 관리한다. |

[문서 검사](../../scripts/api-docs/docs.test.mjs)는 서버 경로, TypeScript 상태·결과 값, 예시 JSON, 페이지 링크와 읽기 전용 동작을 확인한다. [배포 검사](../../scripts/api-docs/aws.test.mjs)는 IP와 파일 허용 목록, 토큰 예시, 응답 보안 헤더, 모의 업로드와 [비용 차단 함수](../../scripts/api-docs/test_close.py)를 검증한다. 실제 단말과 장비 통과 여부는 [파일럿 기록](../work/009-team-pilot.md)과 [장비별 시험](../work/010-launcher-controls.md#버전-3-장비-상태)에 따로 남긴다.
