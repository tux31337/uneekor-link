# ② 앱 연습 기록으로 Power-U 리포트 만들기

2026-12-23 · 데이터 전용 구현과 로컬 검증 · API 담당자 추가 확인 및 실기 전

## 구현 결과

[전체 필드 대조와 누락값](report-mapping.md) · [모바일 호출 순서](../integration/mobile.md#power-u-리포트-중계) · [로컬 OpenAPI](../api/report-relay.yaml) · [모의 시험](../../scripts/smoke-report.mjs)

- SDK의 `createLinkClient`와 RN 앱의 HTTP 클라이언트는 같은 요청 형식을 쓴다. SDK에서는 `createReportJob(input)`으로 접수하고, 응답이 유실되면 `reportJobByKey(requestKey)`로 조회한다. 작업 ID로 `reportJob(jobId)`, `stopReportJob(jobId)`, `resumeReportJob(jobId)`를 호출한다.
- Link `254e6de` 기반 작업본의 [중계 작업자](../../crates/server/src/store/reports.rs)와 [변환기](../../crates/server/src/store/reports/mapping.rs), [SDK](../../packages/mobile-client/src/index.ts)를 변경했다. 입력은 JSON 2 MiB, 원본 100세션, 총 2,000샷, 외부 배치당 100샷으로 임시 제한한다. 이미지·영상과 임의 대상 필드는 거절한다. 기존 API의 4 KiB 제한과 Agent 프로토콜은 그대로다.
- SQLite의 report_jobs에 계정별 키와 입력 지문, 그룹, 진행 위치, 외부 ID 대응을 보관한다. 진행·중지·재인증 대기를 합쳐 계정당 한 건이다. 완료와 확정 실패 시 샷 본문을 제거한다. 전송 중 재시작과 응답 유실은 unknown으로 보류한다. 호출 사이 재시작은 auth_required로 전환한다. 자동 재시도와 리다이렉트는 껐다. 링크와 키를 포함한 DB와 백업은 접근을 제한해야 한다. 미확정 건 수동 대조, 보관 기간, 암호화·폐기 정책은 운영 전 결정한다.
- 모바일 `hj/new-app-test`의 `fc1c111d` 기반 작업본에서 기존 src/data/client/link.ts, src/features/agent의 카드·작업 스토어와 대화 기록을 연결했다. 한 세션도 전송 전에 확인한다. 모든 선택 세션에 적용할 볼 하나를 명시하고 샷을 읽는다. 한국어·영어 문구를 추가했다. 폰에는 작업 키, 선택 조건과 본문 지문, 접수 후 작업 ID를 저장한다. 앱 계정 전환 시 폰의 전송·조회와 이전 결과 표시를 중단한다. 이미 접수된 서버 작업은 시작한 계정 자격으로 계속된다.
- `LINK_REPORT_KEY_FILE` 미설정 시 기능은 꺼지고 API는 404다. 로컬 시험은 임시 인증서와 HTTPS 127.0.0.1 계정 서버의 동일 출처만 사용한다. 실서버는 고정 API 출처와 별도 `LINK_REPORT_LIVE` 설정을 모두 요구한다. 실서버 호출·배포는 승인 전이며 프록시 경로와 본문 한도도 검수 전이다. 비활성화할 때는 작업을 중지한 뒤 키 설정을 제거하고 DB는 보존한다.

### 로컬 검증 기록

- 2026-12-24 · Windows에서 `main`의 `3d20c9b`와 `2231e7d`를 병합해 Rust 114건, SDK 타입 검사, API 문서 23건과 정적 파일 18개 검사를 통과했다. 루프백에서 리포트 중계, [PC 선택](selected-device.md), [명령 이력](command-history.md), 공유 PC 게임 실행과 가상 PC를 확인했다. 외부 API 호출이나 배포는 하지 않았다.
- Windows에서 Rust 형식 검사, 잠금 버전 빌드와 워크스페이스 93건, SDK strict 타입 검사, 기존 smoke.mjs, smoke-report.mjs를 통과했다. 모의 계정과 Power-U HTTPS에서 혼합 3샷 5회 호출, 101샷 100+1 배치, 실제 0과 null 구분, 중복 요청·충돌·다른 계정, 중지·재개, 401, 프로필 없음, 응답 단절, 중복 응답 ID와 재시작을 확인했다.
- 모바일 전체 타입 검사와 `node --test tests/agent-*.cjs tests/club-shot-recording.cjs tests/link-requests.cjs tests/power-u-report-route.cjs` 65건 통과. 수정 파일 ESLint 오류 0건, 기존 axios.create 경고 1건이다. 누락된 @react-native-menu/menu 2.4.0은 잠금 파일 무결성을 대조해 node_modules에만 복원했다. 뷰어 이동과 시스템 공유는 모의 호출로 확인했다.
- 다음은 익명 실측 샘플과 담당자 답변으로 [미확정 항목](report-mapping.md#근거와-확인-요청)을 맞추는 일이다. 이후 승인된 시험 계정에서만 실제 생성과 목록, 뷰어, 공유 페이지를 검수한다. 앱 설치·실서버 호출·배포는 하지 않았다.

## 사용 흐름

앱에서 기간·클럽·세션을 고르고 한 번 승인하면 기존 Power-U 리포트 한 건을 만든다. 선택한 PC나 Windows Agent가 없어도 된다. 사용자는 채팅에서 전송 상황을 보고 완료 후 앱 뷰어로 열거나 시스템 공유 창으로 링크를 보낸다. 요청 해석과 채팅 전체의 서버 저장은 별도 작업이다.

근거는 모바일 앱 작업본의 `src/features/agent`, `src/data/local-db.ts`, `src/features/stats`, 제공된 「Power-U 리포트 API 이관 안내」와 담당자 보충 답변이다. 아래는 최초 기획이며 첨부 단계는 후속 범위다.

| 앱의 연동 전 동작 | 목표 동작 |
| --- | --- |
| `model/report-plan.ts`가 로컬 세션과 클럽을 선택 | 승인 시 실제 전송할 샷 ID와 순서, 파일 목록을 계정별로 확정한다. 클럽 필터의 집계 조건과 전송 조건을 일치시킨다. 빈 선택은 생성 전에 막는다. |
| `report-job-store.ts`가 타이머로 진행 | SDK 호출 한 번으로 시작하고 서버가 확인한 수량을 반영한다. 작업 ID를 로컬에 보존한다. |
| `job-reply.tsx`, `past-reply.tsx`가 통계 홈으로 이동 | 새 완료 카드에 작업 ID를 남긴다. 현재·과거 카드 모두 본인 작업 결과로 `/power-u-report`에 `id=report_id`, `key=url_key`, `name`을 전달한다. 기존 모의 카드에는 링크를 만들지 않는다. |
| 공유 버튼은 안내만 표시 | 사용자가 누르면 생성 응답의 `url` 그대로 OS 공유 창을 연다. 공개 이미지 생성용 `POST /report/shared-image`는 별도 기능이다. |

## 전송 단위와 역할

**1차는 리포트 정보와 세션·샷을 JSON 한 번에 접수한다.** 앱은 원본 측정값을 제공하고 Link가 Power-U 형식으로 변환한다. 이미지·영상은 별도 multipart 요청으로 보낸다. 파일을 Base64로 묶으면 메모리 사용량이 커지고 한 장이 실패해도 전체를 재전송하게 된다.

1. 앱은 선택 결과를 고정하고 `request_key`를 만든다. SDK는 `POST /v1/report-jobs`에 키, 리포트 정보, 세션별 샷 배열, 선택 첨부 목록을 보낸다. 로컬 파일 경로는 폰에 둔다. 앱에서 외부 회원 ID, 외부 리포트 ID, 업로드 대상 URL을 지정할 수 없다.
2. Link는 계정과 요청 크기, 모든 필수값, 중복 ID, 클럽 매핑, 파일 참조를 먼저 검사한다. 오류는 해당 세션·샷·필드와 함께 돌려주고 외부 생성은 하지 않는다. 유효하면 작업과 입력을 저장하고 `202 { "job_id": "…", "state": "queued" }`를 반환한다.
3. Link 작업자가 접수 시 검증한 자격으로 아래 순서를 진행한다. SDK는 `GET /v1/report-jobs/{job_id}`로 진행 중에만 조회한다. 첫 버전은 새 소켓 없이 시작한다. 접수 응답 유실 시 같은 키와 내용으로 기존 작업을 찾는다.
4. 첨부가 있으면 샷 등록 후 SDK가 `PUT /v1/report-jobs/{job_id}/files/{file_id}`로 예약한 파일을 하나씩 전송한다. Link는 본인 작업의 샷과 필드로만 전달한다. 파일은 크기 제한을 두고 중계하며 장기 저장하지 않는다. 첨부가 없으면 이 단계를 건너뛴다.
5. 작업 결과에 `report_id`, `url_key`, `url`, 생성 당시 `report_cnt`를 포함한다. 앱은 완료 후 기존 목록을 갱신한다. 최신 개수는 필요할 때 `GET /report?limit=1`의 `total`로 확인한다. 개수만으로 한도나 생성 성공을 판단하지 않는다.

일주일·한 달치 실측 JSON 크기와 최대 샷 수, 프록시·Link 본문 제한, Power-U 배치 제한을 비교한다. 한도를 넘는 경우 외부 생성 전 거절한다. 빈도가 높으면 같은 SDK 안에서 세션 분할 접수 후 전체 검증·시작하는 방식으로 확장한다.

## Power-U 호출 순서

기본 경로는 환경별 고정 호스트의 `/v2/oldmyuneekor`다. Link 수신은 기존 계정 모드의 Bearer와 `client-id`를 쓴다. 발신은 담당자 최신 예시대로 서버 보관 LC/SW 허용 `api-key`, 로그인한 사용자의 `access-token`, 토큰 발급 시의 `client-id`를 우선한다. HTML의 Bearer 안내와 달라 테스트 환경에서 **앱 발급 토큰과 허용 키 조합**을 먼저 확인한다. 계정 조회용 키의 리포트 권한은 미확인이다.

| 순서 | 외부 요청 | 처리 기준 |
| --- | --- | --- |
| 1 | `POST /report` | 이름, 실제 장비 정보에 따라 webcam·swingoptix 등을 전달한다. 201의 ID와 링크를 즉시 보관한다. 이때는 아직 내용이 비어 있다. |
| 2 | `POST /report/session` | 원본 세션 안에서 클럽별로 분리한다. 날짜, 이름, 표시 여부, 색, 클럽 종류·코드·이름, 볼 종류·이름과 report_id를 보낸다. 그룹마다 고유한 client_session_id를 부여하고 응답 session_id를 기록한다. |
| 3 | `POST /report/session/shots` | 그룹별 session_id와 순서가 고정된 shots 배열을 보낸다. 각 샷에 그룹의 client_session_id와 client_shot_id를 넣는다. 응답 shot_ids 개수·중복을 검사한 뒤 입력 순서대로 연결한다. |
| 4 | `POST /shot/{shot_id}/images`, `/images/mini`, `/videos` | 파일당 최대 5000KB. 이미지와 mp4를 구분한다. HTTP 200이어도 uploaded와 failed를 필드별로 대조해 실패분만 다시 보낸다. |

예를 들어 한 연습에 드라이버 12개와 7번 아이언 8개가 있으면 한도 내에서 리포트 1회, 세션 2회, 샷 배치 2회로 총 5회 호출한다. 앱에는 원본 연습 1회, 샷 20개로 표시한다. 그룹 내 샷 순서는 유지한다.

### 첫 검증에서 맞출 데이터

| 앱 | 외부 필드 | 확인 사항 |
| --- | --- | --- |
| clubId, clubName | 세션 club_type, club, club_name | 공식 코드표, 클럽 미지정 처리, 볼 정보와 색·날짜 기준 확인 |
| ballFlightType | 샷 type | 보충 답변의 구질 기준을 적용한다. straight, hookslice, pushpull 등의 대응표를 확인한다. 서버가 소문자화하고 공백을 제거한다. |
| isPutt | shot_type | putting 또는 normal. 퍼팅의 Swing Optix 레이아웃 검수 |
| descentAngle, clubLieAngle, impactPositionX/Y | decent_angle, club_lie, impact_x/y | 기존 철자 유지. 각도·위치 단위와 부호 확인 |
| carry, total, sideCarry, sideTotal 등 | carry_distance, total_distance, side_distance 등 | 표시 단위 변환 전 값을 사용한다. 기기 원본과 앱 계산값 중 사용할 값, 좌우 편차 기준과 속도 단위를 VIEW 샘플과 대조한다. |
| impactPaths, clubPaths | ballimpact, topview 또는 mini의 sideview 등 | 카메라 방향·프레임 순서 확인 전 자동 연결하지 않는다. |

로컬 DB의 여러 수치는 null이 가능하고 API 문서는 숫자를 필수로 둔다. 미측정을 0으로 채우거나 샷을 조용히 제외하지 않는다. 구형 기기·퍼팅·클럽 데이터 미지원 사례로 허용값을 합의한다. Balance Optix는 관리자용이라 보류한다. 필요 시 balance-optix의 left/right를 사용한다. AI Trainer는 제외한다.

## 진행과 복구

- 준비 중 → 리포트 생성 → 샷 등록 12/20 (60%) → 첨부 2/3 → 완료. 퍼센트는 해당 단계의 확인 수량 기준이다. 배치 응답 전에는 처리 중으로 표시한다. 첨부 일부 실패는 별도로 표시하고 재전송 또는 첨부 없이 마무리를 선택하게 한다. 완료 전에는 Link에서 공유를 열지 않는다. 외부 목록의 부분 노출 여부는 별도 확인한다.
- 계정과 요청 키로 작업을 하나만 만든다. 같은 키에 내용이 다르면 409다. 외부 호출 전 시도와 성공 후 ID를 저장한다. 응답 유실이나 저장 전 재시작으로 성공 여부가 불명확하면 확인 대기로 멈춘다. 외부 중복 방지 키나 조회로 대조할 수 있을 때만 재개한다. 임의 재생성·자동 삭제는 하지 않는다.
- 중지는 다음 호출부터 적용한다. 이미 처리 중인 요청 결과는 기록한다. 재개는 같은 계정으로 `POST /v1/report-jobs/{job_id}/resume`을 호출한다. 중지와 외부 리포트 삭제는 분리한다. 프로필 없음은 안내하고 본문 오류는 수정 후 다시 접수한다.
- 토큰은 작업자 메모리에만 둔다. 만료·서버 재기동 시 재인증 후 이어간다. 앱이 닫혀도 접수한 JSON은 유효한 인증이 있는 동안 처리할 수 있다. 폰의 미전송 파일은 앱 복귀 후 이어간다. 계정 전환 시 이전 작업 표시와 전송을 중단한다.
- 진행 조회와 결과는 소유자에게만 허용한다. 토큰·공유 URL·키·샷 원문은 로그에서 제외한다. 링크는 접근 권한이 있는 비밀값으로 보호한다. 완료 시 임시 샷 본문을 정리하고 미완료 작업 보관 기한과 결과 조회 기간은 출시 전 정한다. 계정별 동시 작업과 파일 전송량을 제한한다.

## 구현 순서와 통과 기준

1. 앱의 실제 익명화 샘플로 일반 샷, 복수 클럽, 미측정, 퍼팅을 대조한다. 인증·필수값·단위·배치 한도·응답 유실 시 대조 방법을 API 담당자와 확정한다.
2. 모의 API로 데이터만 전송한다. 더블 탭, 잘못된 필드, 응답 유실, 만료, 재시작, 다른 계정 조회에서 중복 생성과 정보 노출이 없는지 검사한다.
3. 시험 계정에서 리포트 한 건을 만들고 기존 앱 뷰어와 공유 페이지의 클럽·샷 수·측정값을 원본과 대조한다. 과거 카드 재열기와 목록 갱신까지 확인한다.
4. 이미지부터 추가해 부분 실패, 용량 초과, 중지·재개, 샷 연결을 확인한다. 영상은 실제 앱 소스가 있는 경우에 추가한다. 문제 시 신규 접수를 끄고 기존 작업과 외부 데이터를 보존한다.
