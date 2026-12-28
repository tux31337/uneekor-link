# 028 서울 통합 DEV

**2026-12-28 KST** · [인계 현황](../handoff.md) · [구조도](../architecture.html#system) · [게임 다운로드 이력](025-game-download.md) · [동기화 이력](027-chat-report-sync.md) · [관리자 웹](023-admin-web.md)

## 채팅 명령과 샷 조회 배포

**2026-12-28 23:18:24~27 KST** · 서울 통합 DEV의 `link-shared` 실행 파일만 교체했다. [해석 계약 0.6.0](../api/assistant.yaml)의 두 헤더를 함께 쓸 수 있다. 이전 앱의 헤더 생략, 샷 집계 v1, 목록·비율 v2와 PC 명령 형식을 유지했다. 규칙 기반으로 동작하며 외부 AI를 연결하지 않았다. Windows Agent·WPF·런처 웹·모바일 설치본, 프록시와 서비스 설정은 변경하지 않았다.

### 배포본과 복구 기준

| 항목 | 검증한 내용 |
| --- | --- |
| 직전 배포 | 로컬 `target/dev-repair1228/server-source.zip` SHA-256 `a0eac832df4002b76a737896844a2818e802bc1dd47e63c452589f670c6006a1` 110개 파일. 기존 실행본 `c91329916ba4c98a013e6b435a643191b419f07a3d3f734be45ebfc2855d75d5`와 서울 배포 기록을 대조했다. |
| 이번 소스 | `target/024-chat-v2/server-source.zip` 111개 파일, SHA-256 `f71e8aa6652b70b78f3291726727656158d0d0947508907c2f9dbe1d44c93485`. 줄바꿈을 정규화해 직전본 대비 해석기·계약·시험 7개 변경과 `software.rs` 추가를 확인했다. |
| Git과의 차이 | `feature/shot-query`의 `8c6e6e3`·`f28be0a`, 샷 v2 분리 `cf58d0a`, 문장 보완 `4d05801`을 포함한다. **기존 배포에 있던 휴대폰 승인·권한·다운로드·관리자 작업 일부는 여전히 미커밋이다.** 재현할 때 위 소스 압축본을 사용한다. 브랜치만 빌드해 덮어쓰면 기존 기능이 빠질 수 있다. |
| 서울 실행본 | `/usr/local/lib/link-shared/link-server-dev` SHA-256 `d2056e408f02fca27ad6921d1dff248f43241abec7410a695f5e6bcb588c2709`. 프록시 `775932162a0eb47d753b6fc9345e6acd917235e247fa5900fa9cbb262185e2ee`, `dev.conf` `ce573f108e652853f162054549dc27275a5ecb9ca41f3ad963a20e46a7cd960e` 유지. |
| 백업 | 서울 `/root/link-dev-_z_iwq5l`의 `before`와 `files.json`으로 원본 52개를 식별한다. SQLite 4개를 온라인과 정지 시점에 각각 보관하고 복원본의 무결성·외래 키를 확인했다. |
| 배포 전 | 외부 통신을 차단한 복제 DB에서 후보를 두 번 기동했다. 39개 테이블의 내용이 같았다. 임시 인증·합성 데이터로 예문 40개, 두 헤더 병행 14개와 오류 2개를 대조했다. |
| 전환 전후 | HTTPS 각 35건으로 상태, 보호 API의 인증 거절과 관리자 정적 화면 등을 확인했다. 전환 뒤 실행 중인 바이너리를 다시 복사해 격리망의 56건도 통과했다. 실서버에 테스트 계정·샷·PC 명령을 쓰지 않았다. |
| 보존과 재접속 | 초기화·스키마 변경 없이 등록 PC 3대, 컨트롤러 2개, 승인 4건과 완료 리포트 4건 및 관리자·권한 정보를 유지했다. v8 Agent 3개와 앱 1개 연결, 제품 상태 조회 성공, 자동 재시작 0회를 확인했다. 다운로드 5건의 ID와 상태는 중지 3·다운로드 완료 1·완료 1로 같았다. 중지 1건의 `context_lost`가 재접속으로 0에서 1로 바뀌었다. |

23:43 KST 재확인에서도 두 서비스는 활성 상태이고 자동 재시작은 각각 0회였다. HTTPS 상태 204, 실행 중인 파일과 디스크의 해시 일치, 백업 목록 보존을 확인했다.

복구 시 먼저 현재 DB와 등록·승인·작업 상태를 보존한다. 스키마가 같으면 백업의 직전 실행 파일만 원자 교체하고 서비스 상태·HTTPS·v8 재접속과 기존 기록을 다시 대조한다. 이전 DB로 새 등록이나 작업을 덮지 않는다. 실계정의 신규 승인·다운로드·관리자 변경과 실장비 검수는 별도다.

## Power-U 선수 정보 배포

**2026-12-28 16:21:22~24 KST** · 서울 DEV `link-shared`에 [Power-U 중계 0.6.0](../api/report-relay.yaml)을 적용했다. [선수 정보](report-relay.md#power-u-선수-정보)를 보낸 경우에만 생성 응답의 ID로 주손·성별·이름을 저장한다. 기존 앱·PC 프로그램과 프록시, 계정별 승인 설정은 유지했다. 회사 API 변경, 실제 리포트 생성과 파일 업로드는 하지 않았다.

- **범위** · [직전 배포](#power-u-공통-입력-배포)에 해당하는 `8648aa5`에 `9dbb817`의 변경만 적용했다. `target/power-u-player/server-source-player.zip`의 SHA-256은 `b8113abd6a76689ac15a09b4e7943ad6ecdb13f30955e9c2b97267bcd1d58eaa`이다. 소스·설정 102개 중 중계, 입력 검사와 테스트 4개 파일만 변경했다. 샷 조건 조회와 관리자·휴대폰 변경은 제외했다.
- **실행본** · Linux x86_64 musl `/usr/local/lib/link-shared/link-server-dev` 12,600,120바이트. 전송 전후와 가동 프로세스의 SHA-256이 `3b3db790c59270ec68b1418591a4964f73217d6d878acd27a24a26e97560a5ba`로 일치했다.
- **로컬** · 형식 검사, 잠금 버전 오프라인 빌드, Rust 160건 통과와 기존 측정 1건 제외, SDK 타입 검사와 [모의 중계](../../scripts/smoke-report.mjs), 앱·해석·중계 29건, 문서 27건 통과. 선수 정보 전송 중 인증 만료·서버 재기동·응답 유실과 기기 간 완료 카드의 제목을 확인했다.
- **격리** · 서울 호스트에서 루프백만 허용해 복제 DB로 기동·재기동과 이전 버전 기동을 확인했다. 36개 테이블 건수가 같고 빈 DB와 승인 불일치 시에는 생성·재개·첨부·완료가 모두 404였다. 격리 모의 서버의 인증서와 응답 길이를 수정한 뒤 합성 예시의 잘못된 입력 3건은 422, 정상 접수는 202와 완료, 같은 키 재요청까지 생성·선수 정보·세션·샷 전송 각 1회, 주손을 바꾼 같은 키는 409였다.
- **전환과 보존** · 교체 전후 [HTTPS 32건](../../deploy/shared/check-dev.py)씩 통과, 자동 재시작 0회, 등록 PC 한 대의 재접속을 확인했다. 백업 파일 51개 중 실행본만 바뀌었다. 무결성·외래 키 검사와 15개 테이블의 행 대조를 통과했다. 완료 리포트 3건(12/12, 16/16, 16/16), 기존 명령 38건과 등록 자격을 보존했다. 휴대폰 화면과 실계정의 선수 정보 표시는 미검수다.
- **복구** · 전환 전 `/root/link-dev-dmrnt2r7`의 `before`, `online`, `stopped`와 전환 후 `/root/link-dev-srqelpqn`의 `before`, `online`을 사용한다. 세 시점의 DB 4개씩 복원 검사를 통과했다. 선수 정보를 포함한 작업을 마친 뒤 [복구 절차](#복구)에 따라 실행본만 `0190bb1d…`로 돌린다. 이전 버전은 새 필드를 처리하지 못한다. 최신 DB·승인과 프록시는 유지한다.

**사내 가이드** · 16:23에 [선수 정보와 예시](https://d22om9ns9k2910.cloudfront.net/mobile.html#power-u-생성-요청-예시)를 게시하고 16:26에 기존 앱의 설치·연동 안내를 추가했다. 두 번 모두 `site/mobile.html` 한 파일만 바꿨다. 최종 143,900바이트, SHA-256 `bb0ef319f3bfcc06222ebf07b9a624056d1a9202856502c0429fa81094770064`, 전체 지문 `3AQFl0mKzyZ7U7Lfbua6JCava1gLM1t9GPM/B3ZnpYE=`이다. 게시 전후 S3 18개 파일과 사무실망 20개 주소의 내용·헤더를 대조했다. 접근 설정과 기본 OpenAPI 1.13.0을 유지했다. `state/docs-aws/backups/`의 최종 보관본은 `site-20261228-power-u-guide`, 최초 게시본은 `site-20261228-power-u-player`, [직전 계약](#공통-입력-문서-게시)은 `site-20261228-power-u`다. 외부망 20개 주소와 S3 직접 접근은 403이었다. [생성 예시](../integration/mobile.md#power-u-생성-요청-예시)와 중계 명세, 가이드 18개 파일은 로컬 `target/power-u-player/Power-U-API-0.6.0.zip`에도 보관했다.

## Power-U 공통 입력 배포

**2026-12-28 12:09:48~50 KST** · 서울 DEV `link-shared`에 [Power-U 중계 0.5.0](../api/report-relay.yaml)을 적용했다. [생성 요청 예시](../integration/mobile.md#power-u-생성-요청-예시)와 [SDK](../../packages/mobile-client/src/index.ts)는 Power-U 세션·샷 이름과 자료형을 사용한다. [기존 앱 호환](report-relay.md#power-u-공통-입력)과 작업 조회·재개를 유지했다. 앱 설치, 회사 API 변경, 실계정 리포트 생성·파일 전송은 하지 않았다.

| 검증 대상 | 결과 |
| --- | --- |
| 실행본 | `/usr/local/lib/link-shared/link-server-dev` · Linux x86_64 musl, 12,522,040바이트, SHA-256 `0190bb1d018951cba42f89e37b1cbd04e9ed7af07400686350849b009fa4f5fb` |
| 소스 | `target/power-u-1228/server-source-power-u.zip` · 102개, SHA-256 `0a4e21dbfb3a540e3c9a14b4e871a0b34cf3e159cea32e1e1034cc6cf88c5c4c`. [09:13 보관본](#power-u-샷-첨부-배포)과 `e9ae0e0`의 줄바꿈 이외 차이 0개. 보관본에서 중계·첨부·입력·시험·기기 간 요청 5개 파일만 변경했다. 별도 샷 조건 조회는 제외했다. |
| 로컬 | Rust 1.100.1 형식 검사, 잠금 버전 오프라인 빌드, 시험 159건 통과와 기존 측정 1건 제외. SDK 타입 검사, [SDK부터 모의 Power-U까지](../../scripts/smoke-report.mjs), 앱·해석·중계 29건, 문서 27건 통과. [기기 간 요청](../../scripts/assistant-power-u.test.mjs)은 수신 기기와 세션 종료일, 클럽, 퍼팅 거절 및 결과 카드를 확인했다. |
| 격리 | 서울 호스트의 외부 통신과 DB 경로를 격리했다. 복사본에서 새 실행본 기동·재기동과 이전 실행본 기동, 상태 204와 무자격 생성·재개·첨부 401을 확인했다. 빈 DB의 승인 행은 0건이며 승인 지문이 다른 복사본과 함께 세 경로 모두 404였다. |
| 전환과 보존 | 실행본만 원자 교체했다. 전후 HTTPS 32건씩 통과, 등록 PC 한 대 재접속, 두 서비스 자동 재시작 0회. 기존 36개 테이블의 무결성·외래 키 검사와 15개 테이블의 행 대조를 통과했다. 완료 리포트 1건 12/12샷, 명령 성공 27건, 다운로드 완료 1건, 제어 단말 2개와 생성 승인을 유지했다. |
| 적용 후 모의 검증 | 실행 중인 Linux 바이너리와 같은 파일을 격리망에서 임시 인증·DB로 실행했다. [문서 예시](../integration/mobile.md#power-u-생성-요청-예시)에서 `club_speed`를 null로 바꾸면 422와 필드 위치가 왔고 생성 호출은 0건이었다. 정상 본문은 202 후 완료됐고 같은 키 재요청까지 외부 모의 POST 합계가 리포트·세션·샷 각 1회였다. |
| 다른 작업과의 대조 | `feature/shot-query`의 `21c0303`과 파일 6개가 겹쳤다. 인계 문서의 삽입 위치를 조정한 뒤 임시 폴더에서 세 방향 병합을 검사해 충돌 0건을 확인했다. 합친 SDK와 생성 예시의 타입 검사도 통과했다. 두 작업을 병합하거나 함께 배포하지 않았다. |

전환 전 `/root/link-dev-g6iinlgu`의 `before`, `online`, `stopped`와 적용 후 `/root/link-dev-6llf1eqc`의 `before`, `online`에서 각각 DB 4개의 복원을 확인했다. 전후 파일 51개 중 서버 실행본만 달라졌다. [복구](#복구) 시 신규 접수와 중단 작업을 먼저 확인한다. 0.5.0에서 새로 접수한 작업의 전송을 마친 뒤 이전 실행본 `20c310e6…`만 복원한다. 이전 실행본은 새 본문을 접수할 수 없다. DB와 프록시, 승인 설정은 유지한다.

### 공통 입력 문서 게시

**2026-12-28 12:51:31 KST** · [Power-U 중계 0.5.0 생성 요청 예시](https://d22om9ns9k2910.cloudfront.net/mobile.html#power-u-생성-요청-예시)와 세션·샷·첨부 필드를 사내 사이트에 게시했다. [09:37 게시본](#사내-모바일-문서-게시)의 20개 주소를 먼저 대조하고 변경된 `site/mobile.html` 한 파일만 교체했다. 141,445바이트, SHA-256 `6e68ca449bd80b23164127f8ca0b62976b3f26929f2b944bfc1628dbcebb0567`이며 목록 지문은 `deo4avvh7ImQ/EDsySUeEAOLp0P0Pvo5XQdBJCGMlSM=`이다. 기본 OpenAPI 1.13.0, 접근 설정과 서울 DEV 실행본은 유지했다.

- **검증과 복구** · 문서 시험 27건을 통과했다. 게시 전후 S3 파일 18개의 이름·크기·ETag를 대조하고 업로드 응답의 SHA-256을 확인했다. 처음 추가한 조건부 쓰기는 거절돼 게시 전 기존 18개를 다시 대조하고 [기존 게시 함수](../../scripts/api-docs/publish.mjs)로 반영했다. 보관본은 `state/docs-aws/backups/site-20261228-power-u/`다. [복구](../../deploy/docs/README.md#장애-대응과-복구) 시 직전 `site-20261228-media/`와 그 시점의 목록 지문을 확인한다.
- **접근 확인** · CloudFront FREE·ACTIVE, HTTPS 전용, WAF 기본 차단·사무실 IPv4 한 곳과 S3 공개 차단을 확인했다. [20개 주소](../../scripts/api-docs/access.mjs)는 사무실망에서 모두 200이고 보안 헤더와 파일 지문이 일치했다. 서울 DEV 외부 회선은 모두 403이었다. HTTP와 S3 첫 화면·YAML 직접 접근은 403, 문서 외 경로 두 곳은 404였다.
- **게시 화면** · Chromium 390·1,440px에서 생성 예시 JSON과 오프라인 샘플의 일치, 공통 입력 스키마, 검색과 이동 6종, 필드 12개 펼치기, 등록 흐름, WebSocket, Swagger 예시와 완료 결과 링크를 확인했다. 다운로드한 YAML·JSON도 빌드와 일치했다.

- [회사 DTO](../../../uneekor-api/src/oldmyuneekor/report/dto/upload-report.dto.ts)와 중계 명세·SDK의 리포트 4개, 세션 10개, 샷 28개 필드 이름·자료형·필수 여부를 대조했다. 로컬 Chromium 390·1,440px에서 가이드 예시와 입력 스키마, 검색 6종, 요청·응답 필드 12개, 등록·소켓과 Swagger 예시를 확인했다.
- 오프라인 검토용 `target/power-u-1228/Power-U-API-0.5.0.zip`에 `report-relay.yaml`, `example.json`과 `guide/` 정적 파일 18개를 보관했다. 별도 중계 YAML과 예시 JSON은 오프라인 묶음에만 포함했다.

**13:24 KST 배포 재확인** · 실행 중인 `link-shared`와 디스크의 실행 파일 모두 [검증본](#power-u-공통-입력-배포)과 SHA-256이 일치했다. [서울 DEV HTTPS 검사](../../deploy/shared/check-dev.py) 32건과 사무실망 문서 20개 주소의 내용·헤더 대조를 통과했다. [TypeScript SDK](../../packages/mobile-client/package.json)는 저장소의 소스를 직접 사용하는 비공개 패키지다. 서버와 문서 외에 별도 배포할 패키지나 변경된 앱·Agent 실행본은 없다.

## Windows 관리형 Agent 배포

12월 28일 [DEV 0.23.3 게시와 일반 자동 업데이트](023-agent-release.md#서울-dev-6-게임-다운로드)를 적용했다. [모바일 개발자용 Debug 런처](025-game-download.md#모바일-개발자용-런처-변경분)는 설치한 Agent를 사용한다. 기존 검수 PC의 동봉 Agent·게임 서비스, 서울 서버·프록시 실행본과 모바일 앱은 유지했다. 아래의 배포 지문은 각 시점의 기록이다.

## Power-U 샷 첨부 배포

**2026-12-28 09:13:15~19 KST** · 서울 DEV의 `link-shared`와 `link-proxy`에 [샷 이미지·영상 중계](../integration/mobile.md#파일-전송과-재시도)를 반영했다. [07:57의 생성 승인](#power-u-추가-생성)과 지정 계정 2개를 유지했다. **기존 Pixel·에뮬레이터의 Link DEV는 측정값만 보낸다.** 파일 선택은 [첨부 지원 앱 작업본](report-relay.md#샷-첨부-검증)에 있다. 기기 설치, 등록 변경, 실제 Power-U 생성·파일 전송은 하지 않았다.

| 대상 | SHA-256 |
| --- | --- |
| 실행 중인 `/usr/local/lib/link-shared/link-server-dev` · Linux x86_64 musl, 12,507,912바이트 | `20c310e6790380310059c9322d335d8abff3295b7f317fa1e0ec94d220ecebbd` |
| 호스트 `/etc/link-personal/Caddyfile` | `1e100afe2ee452110a1c4ee0390ab6af67b8a02e845acee6fa46556648ea027a` |
| [090-dev.conf](../../deploy/shared/dev.conf) · 기존 설정 유지 | `ce573f108e652853f162054549dc27275a5ecb9ca41f3ad963a20e46a7cd960e` |
| `target/dev-20261228-media/server-source-media.zip` · 소스와 설정 102개 | `be24b4602d017f344b7e8f9b53f793bef4617ca8fcd9d46732656750078dd29d` |

### 적용 범위와 확인 결과

- **앱 계약** · [수신함](../api/chat-sync.yaml)에서 `trial_creation=available`과 `report_media=true`를 받고 사용자가 파일 포함을 선택한 경우에만 첨부 목록을 예약한다. 샷 등록 후 `PUT /shared/v1/report-jobs/{id}/files/{file_id}`로 한 파일씩 보낸다. 파일당 최대 5,120,000바이트다. 실패한 파일만 재시도하거나 `POST /shared/v1/report-jobs/{id}/finish`로 남은 파일 없이 완료한다. [중계 0.4.0](../api/report-relay.yaml)과 [프록시](../../deploy/shared/routes.caddy)를 대조했다.
- **빌드와 시험** · `274e45f` 기반 작업본에서 직전 소스 보관본 대비 10개 파일 변경, [첨부 처리](../../crates/server/src/store/reports/media.rs) 1개 추가를 확인했다. Rust 1.100.1과 Zig 0.14.1로 잠금 버전을 오프라인 빌드했다. Rust 형식 검사와 테스트 159건(기존 제외 1건), 모의 연동 28건, SDK 타입·중계 시험을 통과했다. 서버 전송 전후 지문도 일치했다.
- **격리 검증** · 서울 호스트에서 외부 통신을 차단하고 DB 복사본으로 새 실행본의 기동·재기동과 직전 실행본 기동을 확인했다. 새 DB와 승인 지문이 다른 복사본에서 생성·재개·첨부·완료는 404였다. 새 DB의 승인 행은 0건이었다. 승인된 복사본에서는 같은 무자격 요청이 401이었다.
- **전환** · 시작 전 명령 27건은 모두 성공, 다운로드 1건은 수신 완료, 리포트 1건은 완료 상태였다. 정지 시점에 네 DB를 다시 백업하고 실행본을 원자 교체했다. 직접 검사에는 프록시 전달 헤더를 포함했다. 기존 관리망과 다른 경로를 유지하고 `/shared` 블록만 바꿨다. 기존·후보·적용 설정 모두 서비스 환경으로 Caddy 검증을 통과했다.
- **배포 후** · [외부 HTTPS 검사](../../deploy/shared/check-dev.py)는 교체 전 29건, 교체 후 32건을 통과했다. TLS 1.3, 상태 204, 무자격 첨부·완료 401, 잘못된 번호·메서드와 구 027 경로 404, 관리자 로그인 화면과 DEV Agent 다운로드 안내·최신 파일 HEAD 200을 확인했다. 두 서비스의 자동 재시작은 0회다. 등록 PC의 재접속과 Owner 단말의 통신을 확인했다. Member 재접속과 두 기기 화면, [관리자 본인 재로그인](023-admin-web.md#다음-작업)은 별도 검수다.
- **데이터** · 기존 35개 테이블의 건수는 정지본과 같고 `report_files` 0건과 `report_pending` 인덱스만 추가됐다. 파일 본문은 저장하지 않는다. 기존 12/12샷 완료 결과와 승인, 등록·권한·명령·다운로드·대화·Agent 배포 기록 등 15개 테이블은 행 단위로 일치했다. 단말 2개의 등록 자격, 관리자 계정·인증·허용망도 유지됐다. 무결성 검사 통과, 외래 키 위반 0건이다.
- **09:22:45 KST 재점검** · 실행 중인 서버와 프록시 설정 지문이 배포본과 일치했다. HTTPS 32건을 다시 통과했고 v8 연결과 등록 PC의 최근 60초 내 통신을 확인했다. 두 서비스 자동 재시작, 신규 리포트와 외래 키 위반은 모두 0건이었다.

### 연동 문서 검증

[모바일 가이드](../integration/mobile.md#power-u-생성과-첨부)와 [결과 조회](../integration/mobile.md#power-u-결과-조회)를 나누고 기존 결과 조회 주소를 유지했다. [문서 테스트](../../scripts/api-docs/docs.test.mjs) 27건과 정적 파일 18개 검사를 통과했다. 로컬 Chromium 390·1,440px에서 검색·본문 이동, 대화와 중계 필드 12개 펼치기, 등록·소켓 안내와 Swagger 예시 2개를 확인했다. [구조도](../architecture.html#scope)와 [기능 안내](../features.html)는 360~1,600px에서 링크와 본문 배치를 확인했다.

검증한 `target/link-api-docs/` 빌드를 [사내 개발 문서 사이트에 게시](#사내-모바일-문서-게시)했다. 서버 배포와 문서 게시 시각은 다르다.

### 첨부 배포 복구

전환 전 `/root/link-dev-eiq_1f83`의 `before`와 `online`, 정지 직후 `stopped`, 적용 후 `/root/link-dev-qpcptzcr`의 `before`와 `online`을 구분한다. 두 백업의 파일 50개 중 실행본과 Caddyfile만 달라졌다. 세 시점 모두 DB 4개를 복원해 검사했다.

복구 전 새 접수와 진행 중인 첨부 작업을 확인한다. 직전 서버는 확장된 DB로 기동하지만 파일 단계의 작업은 처리할 수 없다. 해당 작업은 새 버전에서 완료하거나 상태를 보존하고 복구 계획을 정한다. [복구 절차](#복구)에 따라 전환 전의 실행본과 프록시를 함께 복원한다. DB·승인 행·기존 작업은 최신 상태로 유지한다. 직전 버전은 상태 204, 무자격 생성·중지·재개 401, 첨부·완료 404가 기준이다.

## Power-U 추가 생성

**2026-12-28 07:57:10 KST** · 서울 통합 DEV에 반영했다. 기존 지정 계정 2개는 Link DEV에서 대화 동기화를 켜고 수신함이 갱신되면 원본 기기에서 세션·볼·샷을 확인한 후 **리포트 만들기**를 누를 수 있다. 완료한 뒤 새 키로 다음 작업을 접수한다. [전송과 복구](../integration/assistant.md#power-u-리포트-중계)는 본인 작업에 한한다. 새 앱 설치, 추가 계정, 등록 변경, DB 초기화는 없었다.

| 변경 대상 | SHA-256 |
| --- | --- |
| 서울 `link-server-dev` | `c73448eda842ee199a000277e53638ffa9a434e00d2c9ea78a71337a8186600b` |
| [090-dev.conf](../../deploy/shared/dev.conf) | `ce573f108e652853f162054549dc27275a5ecb9ca41f3ad963a20e46a7cd960e` |
| 호스트 Caddyfile | `ef4027c8a19f6b690e03a6c042700d6625accc7b428090f39f8c7ffd642b7759` |

- **재현** · `274e45f` 기반 작업본의 서버 소스·배포 설정 101개를 `target/dev-unified/server-source-power-u-20261228.zip`에 보관했다. SHA-256은 `479491e4837e2d4c5be5af97f6710ca36e43e9b50de742bc0e63296ebfe4bfb8`이다. 직전 보관본과 대조해 Rust 3개, 서비스·경로·외부 검사 3개만 바뀐 것을 확인했다.
- **허용 조건** · [서버](../../crates/server/src/main.rs)는 지정 계정 목록, 회사 인증, `LINK_REPORT_LIVE=1`과 기존 systemd 자격 파일을 확인한다. [DB의 생성 승인](../../crates/server/src/store/reports.rs)은 `dev_report_relay`의 단일 행에 승인 당시 계정 목록 파일 전체의 SHA-256을 32바이트로 저장한다. 이번 배포에서 백업 후 서비스 정지 중에만 행을 넣었다. 서버는 기동 시 승인 행을 자동 생성하지 않는다. DB 초기화·목록 변경으로 일치하는 승인이 없으면 `trial_creation=disabled`이며 생성과 재개는 차단된다. 기존 결과 조회는 계속 본인만 할 수 있다.
- **검증** · Rust 156건 통과, 기존 1건 제외. [모의 계정과 중계](../../scripts/assistant-trial.test.mjs) 등 27건 및 SDK 중계 시험 통과. 기존 작업 유지, 연속 생성과 재기동, 같은 키 재사용, 타 계정 차단과 승인 불일치를 확인했다. 서울 격리망에서 신규·미승인 DB는 전송 차단, 복제 DB는 승인 후 기동·재기동과 기존 테이블 34개 건수 일치를 확인했다.
- **반영 결과** · 첫 적용의 내부 점검에서 프록시 전달 헤더를 빠뜨려 400이 반환됐다. 즉시 원복하고 프록시 신뢰 설정까지 맞춘 격리 검증 후 다시 반영했다. [외부 검사](../../deploy/shared/check-dev.py) 29건 통과. TLS 1.3, 상태 204, 무자격 생성·중지·재개 401, 미지원 동작 404. 두 서비스의 자동 재시작과 DB 외래 키 위반은 0건이다. 기존 완료 작업 한 건은 원본과 동일하다. 실제 계정의 신규 생성·기기 화면은 이번에 시험하지 않았다.
- **복구** · `/root/link-dev-6knn_ks4`의 `before`와 `online`, 첫 정지 시점 `stopped`, 재적용 직전 `stopped-retry`를 구분한다. 적용 후 `/root/link-dev-vkj91_3k`에 실행본·설정 50개와 DB 4개를 백업하고 복원을 검증했다. 긴급 차단 시 진행 중인 작업을 확인하고 두 전송 설정을 함께 해제한 뒤 재기동한다. 승인 철회 시 정지 상태에서 승인 행만 제거한다. 이전 버전으로 복구할 때는 [복구 절차](#복구)에 따라 실행본·서비스 설정·프록시를 함께 돌리고 이후 접수한 작업과 결과를 보존한다. 무자격 POST가 404인지 확인한다.
- **07:57 당시 문서** · [모바일 가이드](../integration/mobile.md#power-u-생성과-첨부)와 당시 중계 명세 0.3.0에 생성·중지·재개를 추가했다. 문서 시험 27건과 정적 파일 18개 검사를 통과했다. 구조도와 기능 안내의 내부 이동 및 360~1,600px 본문 배치를 확인했다. 사내 문서 사이트는 당시 12월 27일 게시본을 유지했다.

## 현재 환경

| 접점 | 실제 적용 범위 |
| --- | --- |
| 서울 DEV | `https://54.180.163.150/shared`. `link-proxy`가 TLS를 종료하고 `link-shared` 한 프로세스로 전달한다. 앱과 Agent는 같은 HTTPS·WSS 기준 주소를 쓴다. |
| 서비스 | `link-server` 0.1.0, Rust `shared-pc` v4~v8. `127.0.0.1:8789`에서 등록·권한·제어·다운로드·문장 해석·대화와 리포트 요청·생성·첨부·결과 조회를 처리한다. 관리자 웹 `/admin/`은 관리망에서만 같은 프로세스의 관리 포트에 연결한다. |
| Windows | AppTeam PC에서 Agent 0.19.2, WPF 3.0.4.0, 웹 26.12.3과 설치 서비스를 사용한다. 로컬 등록·자동 시작·캐시의 `025`는 기존 경로와 서명 검증용 이름이다. 기능별 서버 주소로 사용하지 않는다. |
| 모바일 | `Link DEV` 1.0.12(82), `com.uneekor.app.linkdev`. 개발 서명의 Android Release로 arm64와 x86_64 번들을 포함한다. Metro, 모의 로그인, 합성 세션 주입 및 운영 Firebase 연결 없이 실행한다. |
| 데이터 | `/var/lib/link-shared/account-pc.sqlite3`에 앱·PC·정책·Agent 배포 데이터를 둔다. 같은 경로의 `.admin-access`, `.admin-web`, `.seoul-diagnostics`는 관리자 인증·감사·진단용이다. 네 DB를 함께 백업한다. 세션 원본은 각 휴대폰에 남긴다. |

12월 27일 20:36:39에 통합 서버로 전환했다. 통합 검수 중에만 두 경로를 유지했다. 21:09:07에 전용 경로를 제거하고 `link-027`을 중지해 자동 시작을 해제했다. 8791 리스너가 없고 기존 `/shared/027` API는 404다. 이전 DB와 실행본은 복구용으로 남겼다. 019~027의 검수 기록과 일반 배포 채널은 변경하지 않는다.

## 배포 지문

아래는 **12월 27일 통합 당시**의 기록이다. 현재 실행본과 프록시·설정의 지문은 [채팅 명령과 샷 조회 배포](#채팅-명령과-샷-조회-배포)를 참조한다.

Link `274e45f`, 모바일 `fc1c111d`, 런처 `4b9c7a0`, 런처 웹 `4acc1ed48`과 각 작업본을 대조했다. 미커밋 변경이 있으므로 재현과 복구에는 SHA-256을 사용한다.

| 구성 요소 | SHA-256 |
| --- | --- |
| 서울 `/usr/local/lib/link-shared/link-server-dev` | `45cc9869e503405db3a6cfca6414286f0ee509e7c5f38cc9b1376190f0b7119f` |
| 서버 `090-dev.conf` | `155389133763f5985a85574b2cd4dd87e278d609aa151d8af168acc106d708ce` |
| 최종 호스트 Caddyfile | `0ae704d24e90545f4f65bd2813dc96b3896eb42a93f221bd776f5f8f77334495` |
| Pixel 9 Pro 및 전용 API 31 에뮬레이터 APK | `c01890c204e9d6cb95d836248bf93e44273f6e3f6bc40eb0254412ab32b8b143` |
| 등록된 WPF DLL | `e06092abfd042c672de2c34a213f66d7ed3df1ac0f39cc1815266c90a28590a8` |
| Agent DLL | `2bf26110fdc21e35e2f53f98cb288033870b3cccc45f1081793470a8f58ef9a1` |
| 설치 서비스 EXE | `483236eaf139239a92ae0f64c26143a61620d37f616f2852fbd8c2be698f4fff` |
| 새 PC용 Windows ZIP | `f7b56c36845a806e86fc5cc260c3cc22edf1eed1e30296f43c62538329adf91e` |

검수 패키지는 `target/dev-delivery-lhuvy9uh/`에 있다. 서버 빌드 소스와 배포 설정 101개는 `target/dev-unified/server-source.zip`에 보존했다. 압축본 SHA-256은 `f50d8bc5cc4a16ecd2b43361840d650434432994f8aefb2cca4192ab8b52502b`다. 기존 PC의 696개 파일은 등록 시점 원본과 대조했다. 새 빌드 `target/dev-service-6586bc06`의 WPF DLL은 `6f04d65e…`다. 등록본과 메서드 서명 13,376개, 메서드 본문 12,980개 및 리소스가 일치했다. 웹 `target/dev-web-999c408b`는 기존 정적 페이지의 원본 빌드와 소스·공개 자산·설정 1,837개가 같다. Agent와 설치 서비스는 파일 지문도 같다. 기존 PC는 등록된 최신 구성으로 재시작하고 설치 서비스 등록 지문 `b47a7ec1…`과 자동 시작을 유지했다. ZIP을 등록된 폴더에 덮어쓰지 않는다.

## 데이터와 보호 범위

- 서울 DEV에서만 등록·작업 관련 테이블 16개의 내용을 초기화했다. 이전 기기 5건, 등록 1건, 제어 단말 2건, 명령·요청 키 각 866건, 다운로드 49건이 대상이었다. 진행 중인 명령이 없고 서버의 과거 일시정지 1건은 PC에서 이미 취소된 것을 대조했다. 설치 자격 3건은 보존하고 기존 PC 연결을 풀었다. 이후 새 QR로 PC 1대와 두 역할의 단말을 등록했다.
- 회사 인증 키, 관리자 계정·인증 요소·허용망, `ApprovedOwner` 정책 8개 규칙과 이력, Agent 패키지 2개·변경 4건과 빌드·성공 이력을 보존했다. 관리자 웹 세션은 재로그인이 필요하다.
- 027의 대화 이벤트 22건, 리포트 요청 1건, 기기 2건과 완료 결과 1건을 계정별로 대조해 이관했다. 기존 기기의 수신 동의를 해제했다. 종료 직전과 직후 원본 4개 테이블이 전환 시점과 같은지 확인했다.
- 대화·폰 간 요청·결과는 회사 인증과 별도 허용 목록을 모두 확인한다. `/etc/link-shared/chat-accounts.sha256`에는 지정 계정별 32바이트 지문만 둔다. root 전용 파일을 systemd 자격으로 전달한다. PC 공유가 대화 열람을 허용하지 않는다.
- 12월 27일 통합 당시에는 기존 완료 작업 1건과 결과만 조회했다. 전송 12/12, 작업 본문 없음, 새 외부 생성 0건이었다. 수신함은 `trial_creation=disabled`였으며 중계 설정과 프록시의 생성·중지·재개 경로를 차단했다. [12월 28일에 변경](#power-u-추가-생성)했다.

## 공통 빌드와 배포

1. Link와 인접 세 저장소의 커밋과 작업본, 현재 서버·PC·APK 지문과 활성 작업을 대조한다. [검증 가이드](../../.agents/skills/link-conventions/references/testing.md)의 변경 범위별 시험을 먼저 실행한다. 실기 계정은 Git 제외 파일에만 둔다.
2. 호스트 키와 서울 개발 인스턴스를 대조한 뒤 [백업 스크립트](../../deploy/shared/backup-dev.py)를 해당 호스트에서 `sudo -n python3 -B backup-dev.py`로 실행한다. root 전용 새 경로와 `files.json`, `online/meta.json`을 기록한다. SQLite 백업을 별도 DB로 복원해 무결성·외래 키·테이블 건수를 비교한다. 스키마 변경 시 서비스 정지 직전까지 다시 확인하고 정지본을 별도로 만든다.
3. Linux x86_64 musl용으로 `cargo zigbuild --locked --offline -p link-server --release --target x86_64-unknown-linux-musl`을 실행한다. 새 파일과 [공통 설정](../../deploy/shared/dev.conf)을 스테이징한 뒤 복제 DB에서 기동·재기동을 검증한다. 전송 전후 SHA-256을 대조한다.
4. 승인된 DEV에서만 `link-shared`를 정지하고 실행본과 `/etc/systemd/system/link-shared.service.d/090-dev.conf`를 같은 파일 시스템의 임시 파일에서 원자 교체한다. 기존 회사 인증·관리자·서명된 DEV 채널 설정은 유지한다. `systemctl daemon-reload` 후 `systemctl start link-shared`로 시작해 로컬 `/healthz` 204와 실행 중인 파일 지문을 확인한다. 일반 배포에는 DB 초기화나 전환용 이관을 반복하지 않는다.
5. 경로가 바뀐 경우에만 [공통 경로](../../deploy/shared/routes.caddy)의 `handle_path /shared/*` 블록을 호스트 설정에 반영한다. [관리망 제한](../../deploy/shared/admin-web.caddy)과 다른 기존 경로를 보존한다. 서비스가 사용하는 환경과 자격 파일로 `link-caddy validate`를 통과한 뒤 `link-proxy`를 반영한다. 관리망에서 `python deploy/shared/check-dev.py`를 실행한다. `LINK_TRUST_PROXY=1`인 서버에 직접 보호 API를 점검할 때는 격리 복제본과 같은 프록시 전달 헤더를 포함한다.
6. Android SDK 36.0.0, CMake 3.31.6, Gradle 오프라인 캐시, Node 24, Python 3.11 이상, .NET과 인접 저장소의 개발 환경이 필요하다. 아래 명령은 Link 루트에서 실행한다. 마지막 두 줄의 경로는 이번 출력 예시이며 매번 새 빌드의 경로를 쓴다.

```powershell
node scripts/game-install/android/build-dev.mjs
$stage = New-Item -ItemType Directory -Path ("target\dev-web-" + [guid]::NewGuid().ToString("N").Substring(0,8))
node scripts/game-install/build-demo-web.mjs $stage.FullName --static-only
.\scripts\game-install\build-launcher-service.ps1 -StageOnly -WebRoot "$stage\web\build"
dotnet run --project windows/GameService/Tests -c Release -p:EnableSourceControlManagerQueries=false -p:NuGetAudit=false "-p:GameServiceBuild=$PWD\target\dev-service-6586bc06" -- target\dev-service-6586bc06\launcher
python scripts/game-install/package-dev.py target/dev-apk-z91AAZ target/dev-service-6586bc06
```

7. `SHA256SUMS.txt`와 대상 기기를 확인하고 `adb -s <대상> install -r <APK>`로 Link DEV만 설치한다. 기존 앱을 삭제하거나 저장소를 비우지 않는다. Windows는 [첫 사용 안내](../../scripts/game-install/Link-DEV.txt)를 따른다. 등록본 교체가 필요하면 전송·게임 종료와 백업을 확인하고 [기존 설치 서비스 검수 기록](025-game-download.md#서울-일반-dev와-기기-배포)에 따라 시작 지문과 서비스 등록을 함께 갱신한다.

## 검증 순서

| 확인 항목 | 12월 27일 결과 |
| --- | --- |
| HTTPS와 관리 경계 | TLS 1.3, 외부 검사 26/26. 상태 204, 인증 없는 보호 API 401, 닫힌 생성·구 경로 404. 관리자 로그인 화면과 정적 파일 200. 관리자 기능·배포·감사 화면은 격리 계정으로 Chromium 390·1,440px에서 확인했다. |
| 등록·재접속 | Pixel 실계정 로그인, Owner QR 신청과 PC 승인, Member 로그인·계정 전환 성공. 동일 APK의 보조 에뮬레이터 카메라로 실제 PC QR을 읽어 Member 신청 후 Pixel에서 승인했다. 프록시 재시작 뒤 PC와 양쪽 앱이 재접속했다. |
| 권한과 제어 | Owner가 창 제어를 회수하면 Member 버튼이 비활성화되고 복원하면 최소화·최대화가 성공했다. 다운로드는 Owner 부여와 PC 공유 승인을 함께 적용할 때만 조회됐다. 둘 다 회수했다. 기본 5개 권한을 유지하고 설치·업데이트와 완전 종료는 허용하지 않았다. |
| 다운로드 | 재등록 후 기존 런처가 이전 ID를 유지해 첫 조회가 거절됐다. 전송이 없을 때 정상 종료 후 다시 열어 새 등록으로 조회했다. 5개 제품 상태 확인, AIMY 0.1.22 파일 3,529,745,647바이트 완료, 설치 허가·실행 0회. 기존 세 폴더는 보호 백업과 일치했다. |
| 문장과 기록 | Pixel에서 “최근 30일 7번 아이언 평균 캐리 알려줘”를 11월 28일~12월 27일로 해석했다. 독립 앱의 유효 샷은 0개였다. “런처 최소화해줘”는 확인 후 실행하고 다시 최대화했다. |
| 동기화와 요청 | 같은 Owner의 두 기기에서 이전 대화와 Power-U 결과 12샷·평균 154 yd를 열었다. 새 요청은 Pixel에서 기록 없음으로 응답하고 송신 기기에서 확인했다. Member로 바꿔 동기화한 뒤 Owner 대화는 0건이었다. |

21:23 KST에 명령 17건이 모두 성공했고 설치 허가는 0건이었다. `link-shared`의 자동 재시작과 DB 외래 키 위반은 각각 0건이었다. 전환 전·후 백업의 파일 지문을 다시 대조했다. DEV Agent 다운로드 안내 GET과 최신 실행 파일 HEAD는 모두 200이었다. 이전 027 상태 조회와 해석 경로는 404였다.

검증에서 Rust 156건(시간 측정 1건 제외), 모바일 199건, 해석·동기화·리포트 27건, 문서 26건을 통과했다. 빈 DB의 외부 생성·재개 차단, 중계 설정 혼용과 빈 허용 목록 기동 거부, 이전 결과의 다른 계정 조회 거부를 포함한다. SDK 모의 중계, 설치 서비스의 모의 시험과 다섯 제품별 검증을 통과했다. 구조도는 360~1,600px에서 내부 이동과 연결선·한글 배치를 확인했다. 보조 기기는 Member 동기화를 끄고 로그아웃한 뒤 종료했다.

[025 실장비 플레이](025-game-download.md#다음-작업), AIMY 무인 설치 원본 검증, 새 PC에서의 회사 서명·배포 검수, [관리자 본인의 재로그인](023-admin-web.md#다음-작업)과 실측 샷 대조는 별도다. 장비 미연결 조건을 우회하는 런처는 사용하지 않는다.

### 12월 28일 로컬 회귀 검증

Rust 기본 시험 159건과 별도 측정 1건, SDK 타입 검사, 대화·리포트 모의 연동 8건, 게임 설치 스크립트 123건, C# 업데이트 모의 시험 32건, API 문서 시험 27건을 통과했다. 정적 파일 18개의 목록 지문은 [12월 28일 게시본](#사내-모바일-문서-게시)과 일치했다. 서버 배포와 기기 설치는 진행하지 않았다.

인접 런처 웹의 `jm/3.1` 작업본에는 Link 다운로드 소스가 없어 [통합 당시 보관한 웹 소스](#배포-지문) `target/dev-web-999c408b/web`을 사용했다. [제품별 정책](../../scripts/game-install/check-product-policy.mjs) 180개 표시 항목과 [대기열](025-game-download.md#대기열-검수-결과)의 v7·v8 재접속을 확인했다. Windows Agent와 격리 런처에서 Member의 설치 권한을 회수하자 파일 2건은 완료되고 설치 2건은 중단됐다. 권한을 다시 부여해도 이전 요청의 설치 허가와 실행은 각각 0건이었다.

## 사내 모바일 문서 게시

**2026-12-28 09:37:58 KST** · [사내 개발 문서](https://d22om9ns9k2910.cloudfront.net/)의 정적 파일 18개를 모두 12월 28일 빌드로 갱신했다. 사무실 허용망에서 로그인 없이 [Power-U 생성과 첨부](https://d22om9ns9k2910.cloudfront.net/mobile.html#power-u-생성과-첨부), [파일 재시도](https://d22om9ns9k2910.cloudfront.net/mobile.html#파일-전송과-재시도), [기존 결과 조회](https://d22om9ns9k2910.cloudfront.net/mobile.html#power-u-결과-조회)를 열 수 있다.

- **내용** · `274e45f` 기반 작업본의 [모바일 가이드](../integration/mobile.md#power-u-생성과-첨부)에 [대화·수신함](../api/chat-sync.yaml) 5개와 [Power-U 중계 0.4.0](../api/report-relay.yaml) 7개의 요청·응답 필드를 실었다. 새 메뉴와 검색어를 HTML 6개에 반영했다. 기본 [OpenAPI 1.13.0](../api/openapi.yaml)의 HTTP 25개와 소켓 2개는 유지했다.
- **게시와 복구** · [문서 시험](../../scripts/api-docs/docs.test.mjs) 27건과 정적 파일 검사를 통과했다. 교체 전후 각각 S3 파일 18개의 이름·크기·ETag를 해당 보관본과 비교했다. 업로드 SHA-256도 모두 일치했다. `mobile.html`은 133,677바이트이며 전체 목록 지문은 `3FRias7lL5T0aCvCj8LjT6+GHJxXlkz/50GvXWECkaU=`이다. 이번 보관본은 `state/docs-aws/backups/site-20261228-media/`, 직전 보관본은 `state/docs-aws/backups/site-20261227-unified/`다. 복구 시 [직전 지문](#12월-27일-게시본)을 대조해 [18개 전체를 복원](../../deploy/docs/README.md#장애-대응과-복구)한다.
- **접근 검증** · CloudFront 구독 FREE·ACTIVE, HTTPS 전용, WAF 기본 차단과 사무실 IPv4 한 곳, S3 공개 차단을 확인했다. 사무실망에서 [20개 주소](../../scripts/api-docs/access.mjs) 모두 200, 보안 헤더와 빌드 지문 일치, 외부망에서 모두 403이었다. HTTP 첫 화면과 S3의 첫 화면·YAML 직접 열람은 403, 허용망에서 문서 외 두 경로는 404였다. 문서 파일만 교체했고 접근 설정과 서울 서버는 유지했다.
- **실제 사이트** · Chromium 390·1,440px에서 검색과 이동 6종, 필드 12개 펼치기, 등록 흐름, WebSocket, Swagger의 명령·해석 예시와 기존 결과 조회 링크를 확인했다. YAML·JSON 다운로드가 로컬 빌드와 일치했다.

### 12월 27일 게시본

**2026-12-27 21:48:48 KST** · [사내 개발 문서](https://d22om9ns9k2910.cloudfront.net/)의 [모바일 연동](https://d22om9ns9k2910.cloudfront.net/mobile.html)에 서울 통합 DEV를 반영했다. 기존 모바일 앱의 로그인·연습 기록을 사용한다. Link DEV는 동작 비교용이다. 문서 사이트의 로그인이나 별도 설치 없이 사무실 허용망에서 열 수 있도록 설정했다.

- [모바일 원본](../integration/mobile.md)에 제품별 파일 수신과 설치, 대기열 제어·재접속, 문장 해석, 동기화 동의와 삭제, 같은 계정의 두 휴대폰 요청·회신, 기존 Power-U 결과 조회와 [검수 순서](../integration/mobile.md#모바일-연동-검수)를 정리했다. 이 게시본은 외부 생성 절차를 포함하지 않았다.
- 기본 [OpenAPI 1.13.0](../api/openapi.yaml)의 HTTP 25개와 소켓 2개는 유지한다. 대화와 수신함 5개, 완료 작업 조회 2개의 필드는 [빌드 도구](../../scripts/api-docs/build.mjs)가 별도 계약에서 선택해 모바일 본문에 넣는다. 12월 27일에는 생성·중지·재개 요청을 게시하지 않았다. 사내 사이트의 허용 파일 범위는 동일하다.
- 게시 직전 이전 파일 전체를 S3의 이름·크기·ETag와 대조했다. 전용 스택의 실제 FREE·ACTIVE 구독, CloudFront와 WAF 연결, HTTPS 전용, 기본 차단·요청 제한·사무실 IPv4 한 곳, S3 공개 차단을 확인했다. 스택과 접근 설정은 유지했다.
- [문서 검사](../../scripts/api-docs/docs.test.mjs) 27건 통과. 로컬 브라우저 390px·1440px에서 시작 화면, 검색과 본문 이동, 필드 펼치기 7건, 등록 흐름, WebSocket, Swagger의 명령과 해석 예시를 확인했다.
- `274e45f` 이후 미커밋 작업본으로 `site/` 정적 파일 18개를 다시 게시했다. 업로드 SHA-256, 게시 뒤 전체 파일의 이름·크기·ETag와 로컬 빌드가 일치했다. `mobile.html`은 113,720바이트다. SHA-256 목록 지문은 `EgqodZcfsV1W+pYK4jP3Wdi9KPp+q+TEHBdAWdjZlVM=`이다.
- 12월 27일 외부 회선은 CloudFront HTTPS 20개 URL 모두 403이었다. HTTP 첫 화면과 S3의 첫 화면·명세 직접 요청도 403이었다. 12월 28일 교체 전 [허용망 열람 검사](../api/README.md#기존-사이트-갱신)에서 20개 응답의 200·보안 헤더·본문 지문이 12월 27일 보관본과 일치했다.
- [12월 26일 게시본](024-assistant.md#개발-문서-1130-게시)은 `a49fdf0`에서 빌드했다. Git 제외 경로 `state/docs-aws/backups/site-20261226-231345/`와 `state/docs-aws/backups/site-20261227-unified/`에 각각 검증한 전체 사본을 보관했다.

## 복구

[선수 정보 배포](#power-u-선수-정보-배포), [공통 입력 배포](#power-u-공통-입력-배포), [샷 첨부 배포 복구](#첨부-배포-복구)와 [추가 생성 배포 복구](#power-u-추가-생성)를 먼저 확인한다. 아래 전환 전 백업은 12월 27일 통합 작업에 사용한 기록이다.

- 서울 전환 전 `/root/link-dev-qdcmjnql`에 실행본·설정 54개와 `online` 6개 DB, `stopped` 전환 직전 5개 DB가 있다. `pre-retire` 5개와 `final-027` 1개는 전용 경로 종료 전후의 보존본이다. `stage`의 일회성 이관 스크립트는 재실행하지 않는다. 통합 후 `/root/link-dev-jaxqlvxp`에서 실행본·설정 50개와 활성 DB 4개의 복원을 검증했다.
- 먼저 장애 시점 파일과 DB를 별도 보존한다. 실행본만 되돌릴 때는 동일 스키마 지원을 확인하고 `before`와 `files.json`을 대조해 대상 파일만 복원한다. DB 복구가 필요한 경우 서비스를 멈추고 해당 시점의 DB와 WAL·SHM을 함께 격리한다. `meta.json`의 해시·소유자·모드에 맞춰 검증한 SQLite 백업을 복원하고 이전 WAL을 섞지 않는다. 관리자 보안·감사 이력의 최신 변경을 확인한다.
- 기본 복구 대상은 통합본이다. 전환 전 등록으로 돌아가야 하면 당시 PC 자격·등록·DB의 대응을 확인한다. 과거 027 경로·중계 키는 자동 복원하지 않는다. 서비스와 프록시 설정을 검증한 뒤 기동하고 기존 작업 조회와 재접속을 확인한다. 생성·첨부 경로는 복구 버전과 해당 DB의 승인 상태를 기준으로 대조한다.
- 통합 이후의 PC 자격은 `target/dev-unified/after`에 있는 같은 Windows 사용자용 프로필·서비스·다운로드 기록과 서버 실행본으로 대조한다. 개인 키와 프로필은 해당 PC에서만 관리한다.
- 로컬 `target/dev-unified/before`는 사용자 전용 보호본이다. 네 작업본, Windows 프로필·등록·서비스·작업 기록, Pixel 이전 검수 APK 3개를 보관했다. 기존 대용량 파일은 `target/025-field/before/Downloads`와 대조한다. 현재 로그인과 등록이 바뀌었다면 이전 자격으로 덮어쓰지 않는다. Pixel은 같은 앱 ID와 서명의 호환 APK로 갱신하고 앱 데이터는 삭제하지 않는다.
