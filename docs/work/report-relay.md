# ② 앱 연습 기록으로 Power-U 리포트 만들기

**2026-12-28 · [서울 DEV 서버에 샷 첨부 배포](028-unified-dev.md#power-u-샷-첨부-배포)** · [지정 계정 추가 생성](028-unified-dev.md#power-u-추가-생성) · [추가할 기능](next-features.md#별도-준비가-필요한-기능) · [024 서울 해석 배포](024-assistant.md#서울-dev-배포와-검증)

[027 서울 실기](027-chat-report-sync.md#서울-dev와-pixel-검수)에서 에뮬레이터의 요청을 Pixel로 받아 합성 17샷 중 7번 아이언 12샷으로 실제 Power-U 1건을 생성했다. 두 기기에서 지난 대화와 통계 목록을 통해 평균 154 yd와 샷별 값을 확인했다. 공유 창의 주소가 회사 응답과 일치했고 외부로 보내지 않았다.

## Power-U 선수 정보

[중계 0.6.0](../api/report-relay.yaml)에서는 [생성 본문](../integration/mobile.md#power-u-생성-요청-예시)의 최상위에 `user_name`, `user_hand`, `user_gender`를 각각 선택해 보낸다. 공통 형식과 기존 앱 형식에 같은 검사를 적용한다. 선수 이름과 리포트 제목(`name`), 세션 이름(`sessions[].name`)을 구분한다. 앱이 생략한 값을 로그인 정보나 샷에서 추정하지 않는다.

- [회사 API](../../../uneekor-api/src/oldmyuneekor/report/dto/update-report-user-info.dto.ts)의 선수 정보는 생성과 별개다. [중계 작업자](../../crates/server/src/store/reports.rs)는 생성 응답에서 검증한 ID로 `PUT /v2/oldmyuneekor/report/{report_id}/user-info`에 선택한 값만 multipart로 보낸다. HTTP 200과 같은 `report_id`를 확인한 다음 세션을 등록한다. 모두 생략하면 PUT은 0회다.
- `phase=report`에서 인증 만료나 중지 후 재개할 때 생성이 확인된 리포트는 다시 만들지 않는다. 외부 응답이 유실되거나 다른 ID가 돌아오면 `unknown`으로 중단한다. 선수 정보는 저장 성공·실패·결과 불명 시 진행 기록에서 지운다. 작업 조회와 [다른 기기의 완료 카드](../../scripts/assistant-power-u.test.mjs)에 선수 정보를 추가하지 않는다.
- **앱 전환 검증** · [SDK 모의 검증](../../scripts/smoke-report.mjs)에서 세 값 전체·일부·생략, 잘못된 입력의 외부 호출 0회, 재로그인과 같은 키 재전송을 확인한다. 앱에서는 승인한 선수 정보와 리포트 상세의 이름·주손·성별, 제목과 세션명 유지를 확인한다. 실제 신규 생성은 원본 기기에서 별도로 승인한다.

## Power-U 공통 입력

[서울 DEV 12:09 배포](028-unified-dev.md#power-u-공통-입력-배포)부터 [생성 요청](../integration/mobile.md#power-u-생성-요청-예시)에 제공된 「Power-U 리포트 API 이관 안내」와 [회사 업로드 DTO](../../../uneekor-api/src/oldmyuneekor/report/dto/upload-report.dto.ts)의 필드를 사용한다. Link가 받아야 하는 값은 리포트 선택 필드 4개, 회사 발급 `report_id`를 뺀 세션 필드 10개와 샷 필수 23개·선택 5개다. `type`의 의미는 회사 DTO와 담당자 답변의 구질을 따른다. 입력 문자열을 그대로 보낸다.

- [접수](../../crates/server/src/store/reports/mapping.rs) 시 한 작업의 세션과 샷 ID는 각각 고유한 BIGINT 문자열로 검사한다. 각 샷은 상위 세션 ID와 일치해야 한다. 입력 순서와 표시 여부, 클럽·볼 정보, 선택 문자열을 유지한다. 외부 회원 ID나 리포트·세션·샷 ID, URL은 클라이언트에서 지정할 수 없다.
- [기존 앱의 변환](report-mapping.md#일괄-입력과-생성)은 첫 세션에 기존 `id`가 있는 요청에서만 사용한다. 한 요청에서 두 형식을 섞으면 접수를 거절한다. 재시도는 최초 본문과 요청 키를 유지한다. [다른 기기의 요청](../../crates/server/src/store/chats/requests.rs)은 두 형식 모두 실제 전송할 클럽과 샷을 확인한다.
- [파일 예약](../../crates/server/src/store/reports/media.rs)은 Power-U의 업로드 경로 종류와 multipart 필드, SHA-256을 사용한다. [SDK 모의 시험](../../scripts/smoke-report.mjs)은 가이드 예시, 큰 ID와 음수·0, 선택 필드, MINI 파일의 순서·해시, 외부 필드 주입 거절, 이전 앱 호환을 검사한다. 기존 실기 기록과 [샷 첨부 검증](#샷-첨부-검증)을 구분한다.

## 현재 앱과의 차이

**[서울 통합 DEV](028-unified-dev.md#power-u-추가-생성)** · 지정된 두 계정은 대화 동기화를 켜고 수신함에서 `trial_creation=available`을 받으면 사용자 확인 후 새 리포트를 만들 수 있다. 한 번 승인할 때 리포트 한 건을 접수한다. 이전 작업을 완료한 뒤에도 다시 만들 수 있다. 진행·중지·재인증 대기는 계정당 한 작업이며 같은 요청 키로는 중복 생성하지 않는다.

**서울 서버와 설치 앱의 차이** · [서울 DEV 중계](028-unified-dev.md#power-u-샷-첨부-배포)는 샷별 파일 전송과 실패분 재시도, 남은 파일 없이 완료를 지원한다. 12월 27일 설치한 Link DEV는 측정값만 보낸다. [첨부 지원 앱 작업본](../../../uneekor-mobileapp/src/features/agent/model/report-media.ts)은 수신함에서 생성 가능 여부와 `report_media=true`를 확인한다. 원본 기기에서 이미지·영상 수와 제외 수를 보고 파일 포함 또는 측정값만 전송을 선택한다. 첨부할 원본이 없는 샷도 측정값은 보낸다.

**12월 26일 로컬 중계 수정** · 인접 API 작업본 `535b31d`와 로컬의 `origin/main` 참조 `b45e871`에서 확인한 차이 두 건을 반영했다. [모의 전송](../../scripts/smoke-report.mjs)을 통과한 뒤 서울 검수에서 실제 HTTP 성공 응답과 앱 조회값을 확인했다. 회사 DB를 직접 열어보지는 않았다.

- [Link 매핑](../../crates/server/src/store/reports/mapping.rs)은 새 작업의 `client_session_id`에 원본 세션 번호와 두 자리 클럽 코드를 이어 붙인 숫자 문자열을 쓴다. [세션](../../../uneekor-api/src/oldmyuneekor/report/entities/oldmyuneekor-session.entity.ts)과 [샷](../../../uneekor-api/src/oldmyuneekor/report/entities/oldmyuneekor-shot.entity.ts)의 `bigint` 열에 같은 값을 보낸다. 세션 5의 드라이버는 `500`, 7번 아이언은 `524`다. 최대 입력 ID와 퍼터 조합도 부호 있는 64비트 범위에 든다. 재개는 접수 때 저장한 본문을 사용하므로 이전 작업의 `5-DRIVER` 등은 바뀌지 않는다.
- [중계 응답 처리](../../crates/server/src/store/reports.rs)는 404에서 [회사 API의 오류 키](../../../uneekor-api/src/utils/exception-filter.ts) `data.errors.key`를 먼저 읽고 없으면 기존 최상위 `key`를 확인한다. `error-oldmyuneekor-member-not-found`일 때만 `profile_missing`을 표시한다. 세션 없음은 `failed`다.
- **12월 26일 당시 샷 이미지** · 모바일 `fc1c111d`의 `images`는 1.4초 타이머였다. 당시 측정값만 중계했다. 이후 [샷 첨부 검증](#샷-첨부-검증)에서 실제 파일 전송을 확인했다.

**로컬 연동** · [024 생성 의도 해석](024-assistant.md#link에서-power-u-생성-의도-해석하기)부터 Agent에 직접 입력한 리포트 문장은 Link가 해석한다. 세션·샷 선택과 사용자 확인은 모바일이 맡는다. [모바일 단계별 입출력](../integration/assistant.md#모바일에서-확인할-데이터)과 [서울 DEV 배포 기준](024-assistant.md#서울-dev-배포와-검증)을 함께 본다. 문장 해석만으로는 생성 작업이 접수되지 않는다.

[모바일 Agent](../../../uneekor-mobileapp/src/features/agent/agent-chat-screen.tsx)와 [자체 HTTP 클라이언트](../../../uneekor-mobileapp/src/data/client/link.ts)는 Link `f9b3d40`과 모바일 `hj/new-app-test`의 `fc1c111d` 기반이다. 로컬 주소 쌍과 서울 공통 DEV 주소를 구분한다. 검수 앱은 인박스의 생성 상태를 확인한다. 아래의 12월 23~24일 검증 기록은 당시 작업본 기준이다.

| 구분 | 현재 확인한 범위 |
| --- | --- |
| 문장과 선택 | “최근 30일 드라이버 평균 알려줘”는 [휴대폰의 샷을 집계](024-assistant.md#로컬-api와-앱-검증)한다. “최근 30일 7번 아이언 Power-U 만들어줘”는 [세션과 볼 선택](../../../uneekor-mobileapp/src/features/agent/components/chat/report-turn.tsx)을 연다. 한 세션도 [날짜·클럽·캐리·총거리와 수량](../../../uneekor-mobileapp/src/features/agent/components/chat/review-card.tsx)을 확인한 뒤 생성 버튼을 눌러야 한다. |
| 접수와 진행 | [승인할 원본](../../../uneekor-mobileapp/src/features/agent/model/report-transfer.ts)은 최대 100세션·2,000샷이다. 누락값이나 수량 변동은 접수 전에 막는다. [앱 작업 상태](../../../uneekor-mobileapp/src/features/agent/report-job-store.ts)에 계정별 키·선택 조건·본문 지문을 먼저 저장하고 접수 후 ID를 추가한다. 1초 간격으로 상태를 읽고 [진행 카드](../../../uneekor-mobileapp/src/features/agent/components/chat/job-reply.tsx)는 서버가 확인한 `sent / total`만 표시한다. |
| 완료와 지난 대화 | 대화에는 작업 ID·이름·수량을 남긴다. [열기·공유](../../../uneekor-mobileapp/src/features/agent/model/report-result.ts)를 누르면 같은 계정으로 ID와 수량, 완료 상태와 링크를 재확인한다. 앱 상세 화면에는 `report_id`·`url_key`·이름을, OS 공유 창에는 응답의 `url`을 전달한다. 이전 모의 카드에는 버튼이 없다. |
| Link 서버와 SDK | [중계 작업자](../../crates/server/src/store/reports.rs)와 [SDK](../../packages/mobile-client/src/index.ts)는 접수·조회·중지·재개와 [첨부 전송·완료](../integration/mobile.md#파일-전송과-재시도)를 지원한다. 서울 통합 DEV에서는 지정 계정의 본인 작업만 허용한다. |

### 샷 첨부 검증

**[12월 28일 09:13 서울 DEV 반영](028-unified-dev.md#적용-범위와-확인-결과)** · 서버와 프록시에서 인증 요구와 경로 제한, 이전 결과 보존을 확인했다. 새 DB와 승인 불일치 시 외부 전송 차단도 격리 검증했다. 아래의 파일 전송·부분 실패·재시도 결과는 합성 데이터를 쓴 모의 API 기준이다.

**2026-12-28 로컬 통과** · [장비·필드 대응표](report-mapping.md#샷-첨부-매핑)의 입력을 합성했다. 회사 API의 기존 파일 처리 테스트 67건이 통과했다. 모바일에서 원본을 읽고 Link만 회사 API의 multipart 요청을 만든다.

- [모의 통합](../../scripts/assistant-media.test.mjs)에서 모바일 SQLite와 계정별 파일, 실제 앱의 생성·재개 코드, Rust 서버, 루프백 HTTPS API를 연결했다. 클럽별 재정렬 후 4샷의 이미지 6장과 좌우 MP4 2개의 샷 ID·필드·바이트를 대조했다. 중지, 응답 유실, 계정 전환, 재인증, 서버 재시작을 거쳤다. HTTP 200 안의 실패 한 건과 승인 후 바뀐 원본 한 건만 재시도했다. 생성 1회, 세션 2회, 샷 배치 2회를 유지했다. 별도 작업에서 최대 크기 5,120,000바이트 전송과 1바이트 초과 거절, 나머지 파일 없이 마무리, 임시 입력 정리도 확인했다.
- [두 기기 모의 검사](../../scripts/assistant-sync.test.mjs)에서 요청한 기기도 수신함에서 파일 수를 조회했다. 전송은 승인한 원본 기기가 담당한다. [Android 검사](../../scripts/assistant-android.mjs)의 `--media`는 임시 에뮬레이터와 합성 320샷을 쓴다. 100샷에서 중지해 처리 중이던 200샷까지 기록한 뒤 재개했다. 이미지 3장·영상 1개 중 3/4 성공과 1건 실패를 화면에서 확인하고 그 한 건만 재전송해 완료했다.
- **회귀 확인** · Rust 159건 통과, 기존 제외 1건. Agent·중계 통합 28건, 모바일 관련 255건, API 문서 27건 및 정적 파일 18개 검사, 앱·SDK 타입 검사, PC와 리포트 모의 시험을 통과했다. 모바일 린트는 기존 `axios.create` 경고 1건이 남았다. 모델 번호가 없는 직결 MINI와 파일이 있어도 측정값만 선택한 경우도 검사했다.
- **다음 실기** · 익명화한 직결 MINI와 천장형의 같은 샷별 SQLite 경로, 원본 JPEG, 장비 모델과 타석 방향을 확보한다. 로컬에서 임팩트 한 장, 첫·중간·끝 프레임, 누락 번호와 좌우·상하 반전을 기존 Optix 화면과 대조한다. XO Pro Max는 기존 천장형과 화면 반전 규칙이 다르다. 과거 뷰어 화면은 있으나 연결된 실기와 그 샷의 원본은 없었다. 실제 좌우 MP4 저장 경로와 촬영 수단도 미확정이다.
- **실기와 승인 대기** · 첨부 지원 앱 설치 후 수신함의 `trial_creation=available`과 `report_media=true`, 측정값만 보내는 선택지를 확인한다. 실제 회사 리포트 생성과 파일 전송은 별도 승인 후 진행한다. 기존 완료 1건은 그대로 두고 승인한 새 작업에서만 샷 수, 방향·재생, 본인 상세·공유를 대조한다.

### 앱과 로컬 중계 검증

**12월 26일 Link 해석 연결 후** · [해석과 중계 회귀](024-assistant.md#생성-의도-해석-검증-기준)에서 앱이 받은 30일·IRON7로 세션을 찾고 승인하기 전까지 모의 Power-U 호출 0건을 확인했다. 임시 Android의 생성 시나리오도 해석 1회, 접수 1건으로 아래 중지·재개와 결과 검사를 통과했다. 앱이 직접 생성 문장을 판정하던 이전 시나리오는 해석 0회였다.

Windows에서 [모바일 통합 검사](../../scripts/assistant-report.test.mjs)는 앱의 SQLite와 네트워크·작업 상태 모듈, Rust 서버, [합성 Power-U](../../scripts/assistant-report.mjs)를 사용한다. 중복 탭과 다른 계정의 과거 응답을 차단했다. 접수 응답을 잃으면 키로 복구하고 미접수 시에만 같은 키·지문으로 다시 보냈다. 샷 변동, 저장 실패, 통신 단절, 중지 후 계정 전환과 복구, 401·재개, 프로필 없음, 본문 오류, 외부 응답 유실 후 재전송 차단을 확인했다. 변조된 URL·미완료 상태·화면 이탈에서는 뷰어와 공유 창을 열지 않았다. [SDK 회귀 검사](../../scripts/smoke-report.mjs)도 통과했다.

Android API 31 임시 에뮬레이터에서 영어 UI에 한국어로 요청했다. 합성 세션의 드라이버 1개를 빼고 7번 아이언 320개와 MEDIUM 볼을 확인했다. 승인 전 접수 0건, 승인 후 1건, PC 명령 0건이었다. 100/320에서 중지하고 진행 중이던 묶음까지 200/320으로 기록했다. 같은 작업을 재개해 100·100·100·20개로 완료하고 원본 샷 ID 320개가 한 번씩 전달됐다.

**열기·공유** · [Android 시험](../../scripts/assistant-android.mjs)에서 완료된 모의 작업의 ID·키로 요약과 세션을 읽었다. 전송한 샷을 돌려준 [기존 뷰어](../../../uneekor-mobileapp/src/features/stats/report-screen.tsx)에 7번 아이언 320개, 평균 캐리 186 yd(170 m)가 표시됐다. OS 공유 창에 모의 `url`이 그대로 보였고 전송 대상 선택 없이 닫았다. 지난 대화의 완료 카드를 다시 열어도 생성은 총 1건이었다. 댓글 참여자 응답은 배열, 댓글 내역은 페이지 객체로 모의했다. 실제 링크 접속과 외부 공유는 실행하지 않았다.

**12월 26일 회귀 검사** · 로컬 해석·중계 통합 검사 16건, 모바일 Agent·Link·통계·계정·리포트 관련 261건, 앱과 SDK 타입 검사, 로컬 OpenAPI 2개를 통과했다. 앱 변경 파일의 서식과 린트는 오류 0건이고 기존 `axios.create` 경고 1건이 있다. 루프백 밖의 주소로 설정했을 때 해석·생성·결과 조회는 네트워크 호출 0건이었다.

**재현** · [024 로컬 준비](024-assistant.md#로컬-api와-앱-검증) 후 Link 루트에서 실행한다. Android는 임시 AVD와 로컬 인증서로만 시험한다. 캡처는 `target/024-android/{review,progress,paused,done,detail,share,history}.png`에 남는다.

~~~powershell
node --test scripts/assistant-report.test.mjs
node scripts/smoke-report.mjs
node scripts/assistant-android.mjs --result
~~~

**12월 23~24일 모의 검증 당시** · 회사 API 호출·실사용 기기 변경·배포는 하지 않았다. 이후 027의 지정 계정에서 1건을 별도 승인받아 시험했다. 일반 적용 전 [필드와 단위](report-mapping.md#근거와-확인-요청), 실패 시 외부 접수 대조 방법과 보관·폐기 정책을 확정한다.

## 구현 결과

**2026-12-23~24 당시 작업본** · 데이터 전용 구현과 로컬 검증 · API 담당자 추가 확인 및 실기 전

[전체 필드 대조와 누락값](report-mapping.md) · [모바일 호출 순서](../integration/assistant.md#power-u-리포트-중계) · [로컬 OpenAPI](../api/report-relay.yaml) · [모의 시험](../../scripts/smoke-report.mjs)

- SDK의 `createLinkClient`와 RN 앱의 HTTP 클라이언트는 같은 요청 형식을 쓴다. SDK에서는 `createReportJob(input)`으로 접수하고, 응답이 유실되면 `reportJobByKey(requestKey)`로 조회한다. 작업 ID로 `reportJob(jobId)`, `stopReportJob(jobId)`, `resumeReportJob(jobId)`를 호출한다.
- Link `254e6de` 기반 작업본의 [중계 작업자](../../crates/server/src/store/reports.rs)와 [변환기](../../crates/server/src/store/reports/mapping.rs), [SDK](../../packages/mobile-client/src/index.ts)를 변경했다. 입력은 JSON 2 MiB, 원본 100세션, 총 2,000샷, 외부 배치당 100샷으로 임시 제한한다. 이 버전에서는 이미지·영상과 임의 대상 필드를 거절했다. 기존 API의 4 KiB 제한과 Agent 프로토콜은 그대로다.
- SQLite의 report_jobs에 계정별 키와 입력 지문, 그룹, 진행 위치, 외부 ID 대응을 보관한다. 진행·중지·재인증 대기를 합쳐 계정당 한 건이다. 완료와 확정 실패 시 샷 본문을 제거한다. 전송 중 재시작과 응답 유실은 unknown으로 보류한다. 호출 사이 재시작은 auth_required로 전환한다. 자동 재시도와 리다이렉트는 껐다. 링크와 키를 포함한 DB와 백업은 접근을 제한해야 한다. 미확정 건 수동 대조, 보관 기간, 암호화·폐기 정책은 운영 전 결정한다.
- 모바일 `hj/new-app-test`의 `fc1c111d` 기반 작업본에서 기존 src/data/client/link.ts, src/features/agent의 카드·작업 스토어와 대화 기록을 연결했다. 한 세션도 전송 전에 확인한다. 모든 선택 세션에 적용할 볼 하나를 명시하고 샷을 읽는다. 한국어·영어 문구를 추가했다. 폰에는 작업 키, 선택 조건과 본문 지문, 접수 후 작업 ID를 저장한다. 앱 계정 전환 시 폰의 전송·조회와 이전 결과 표시를 중단한다. 이미 접수된 서버 작업은 시작한 계정 자격으로 계속된다.
- 외부 생성은 [통합 설정](../../deploy/shared/dev.conf)의 중계 키와 전송 옵션, [DB 승인](028-unified-dev.md#power-u-추가-생성)이 필요하다. 본인 결과 GET은 중계 없이 동작한다. 로컬 시험은 임시 인증서와 HTTPS 127.0.0.1의 모의 계정 서버를 사용한다. [027 단건 생성 당시 설정](027-chat-report-sync.md#서울-dev와-pixel-검수)은 이력으로만 보존한다.

### 로컬 검증 기록

- 2026-12-24 · Windows에서 `main`의 `3d20c9b`와 `2231e7d`를 병합해 Rust 114건, SDK 타입 검사, API 문서 23건과 정적 파일 18개 검사를 통과했다. 루프백에서 리포트 중계, [PC 선택](selected-device.md), [명령 이력](command-history.md), 공유 PC 게임 실행과 가상 PC를 확인했다. 외부 API 호출이나 배포는 하지 않았다.
- Windows에서 Rust 형식 검사, 잠금 버전 빌드와 워크스페이스 93건, SDK strict 타입 검사, 기존 smoke.mjs, smoke-report.mjs를 통과했다. 모의 계정과 Power-U HTTPS에서 혼합 3샷 5회 호출, 101샷 100+1 배치, 실제 0과 null 구분, 중복 요청·충돌·다른 계정, 중지·재개, 401, 프로필 없음, 응답 단절, 중복 응답 ID와 재시작을 확인했다.
- 모바일 전체 타입 검사와 `node --test tests/agent-*.cjs tests/club-shot-recording.cjs tests/link-requests.cjs tests/power-u-report-route.cjs` 65건 통과. 수정 파일 ESLint 오류 0건, 기존 axios.create 경고 1건이다. 누락된 @react-native-menu/menu 2.4.0은 잠금 파일 무결성을 대조해 node_modules에만 복원했다. 뷰어 이동과 시스템 공유는 모의 호출로 확인했다.
- 다음은 익명 실측 샘플과 담당자 답변으로 [미확정 항목](report-mapping.md#근거와-확인-요청)을 맞추는 일이다. 이후 승인된 시험 계정에서만 실제 생성과 목록, 뷰어, 공유 페이지를 검수한다. 앱 설치·실서버 호출·배포는 하지 않았다.

## 사용 흐름

앱에서 기간·클럽·세션을 고르고 한 번 승인하면 Power-U 리포트 한 건을 만든다. 선택한 PC나 Windows Agent가 없어도 된다. 사용자는 채팅에서 전송 상황을 보고 완료 후 앱 뷰어로 열거나 시스템 공유 창으로 링크를 보낸다. Link는 문장을 해석하면서 대화 내용을 저장하지 않는다.

근거는 모바일 앱 작업본의 `src/features/agent`, `src/data/local-db.ts`, `src/features/stats`, 제공된 「Power-U 리포트 API 이관 안내」와 담당자 보충 답변이다. 아래 표는 최초 기획이다.

| 앱의 연동 전 동작 | 목표 동작 |
| --- | --- |
| `model/report-plan.ts`가 로컬 세션과 클럽을 선택 | 승인 시 실제 전송할 샷 ID와 순서, 파일 목록을 계정별로 확정한다. 클럽 필터의 집계 조건과 전송 조건을 일치시킨다. 빈 선택은 생성 전에 막는다. |
| `report-job-store.ts`가 타이머로 진행 | SDK 호출 한 번으로 시작하고 서버가 확인한 수량을 반영한다. 작업 ID를 로컬에 보존한다. |
| `job-reply.tsx`, `past-reply.tsx`가 통계 홈으로 이동 | 새 완료 카드에 작업 ID를 남긴다. 현재·과거 카드 모두 본인 작업 결과로 `/power-u-report`에 `id=report_id`, `key=url_key`, `name`을 전달한다. 기존 모의 카드에는 링크를 만들지 않는다. |
| 공유 버튼은 안내만 표시 | 사용자가 누르면 생성 응답의 `url` 그대로 OS 공유 창을 연다. 공개 이미지 생성용 `POST /report/shared-image`는 별도 기능이다. |

## 전송 단위와 역할

**리포트 정보와 세션·샷, 승인한 파일 목록을 JSON으로 한 번에 접수한다.** [입력 명세](../api/report-relay.yaml)의 `media`에는 `files`의 `endpoint`, `field`, 원본 `sha256`만 넣는다. 파일 본문은 측정값 등록 후에 보낸다. 목록을 더해 2 MiB를 넘으면 앱에서 측정값만 선택할 수 있다.

1. 앱은 선택 결과를 고정하고 `request_key`를 만든다. 자체 클라이언트로 `POST /v1/report-jobs`에 키, 이름, 세션별 샷 배열을 보낸다. 앱에서 외부 회원 ID, 외부 리포트 ID, 업로드 대상 URL을 지정할 수 없다.
2. Link는 계정과 요청 크기, 모든 필수값, 중복 ID, 세션 연결과 요청 조건을 먼저 검사한다. 오류는 해당 세션·샷·필드와 함께 돌려주고 외부 생성은 하지 않는다. 유효하면 작업과 입력을 저장하고 [HTTP 202와 작업 상태](../integration/assistant.md#power-u-리포트-중계)를 반환한다.
3. Link 작업자가 접수 시 검증한 자격으로 아래 순서를 진행한다. 앱은 진행 중에 `GET /v1/report-jobs/{job_id}`로 상태를 조회하고, 완료 카드를 열거나 공유할 때 결과를 다시 확인한다. 접수 응답을 잃으면 같은 키로 기존 작업을 찾는다.
4. 샷 등록 후 `files.next` 순서로 [파일 전송](../integration/mobile.md#파일-전송과-재시도)을 진행한다. Link는 원본 샷과 회사 샷 ID를 연결한 뒤 승인한 파일의 형식·크기·지문을 검사한다. 본인 작업의 지정된 필드로만 중계하고 파일 본문은 저장하지 않는다.
5. 작업 결과에 `report_id`, `url_key`, `url`, 생성 당시 `report_cnt`를 포함한다. 앱은 완료 후 기존 목록을 갱신한다. 최신 개수는 필요할 때 `GET /report?limit=1`의 `total`로 확인한다. 개수만으로 한도나 생성 성공을 판단하지 않는다.

일주일·한 달치 실측 JSON 크기와 최대 샷 수, 프록시·Link 본문 제한, Power-U 배치 제한을 비교한다. 한도를 넘는 경우 외부 생성 전 거절한다. 빈도가 높으면 같은 SDK 안에서 세션 분할 접수 후 전체 검증·시작하는 방식으로 확장한다.

## Power-U 호출 순서

기본 경로는 환경별 고정 호스트의 `/v2/oldmyuneekor`다. Link 수신은 기존 계정 모드의 Bearer와 `client-id`를 쓴다. 발신은 담당자 최신 예시대로 서버 보관 LC/SW 허용 `api-key`, 로그인한 사용자의 `access-token`, 토큰 발급 시의 `client-id`를 우선한다. HTML의 Bearer 안내와 달라 테스트 환경에서 **앱 발급 토큰과 허용 키 조합**을 먼저 확인한다. 계정 조회용 키의 리포트 권한은 미확인이다.

| 순서 | 외부 요청 | 처리 기준 |
| --- | --- | --- |
| 1 | `POST /report` | 이름, 실제 장비 정보에 따라 webcam·swingoptix 등을 전달한다. 201의 ID와 링크를 즉시 보관한다. 이때는 아직 내용이 비어 있다. |
| 2 | `POST /report/session` | 클라이언트가 클럽·볼별로 세션을 구성한다. 날짜, 이름, 표시 여부, 색, 클럽 종류·코드·이름, 볼 종류·이름과 report_id를 보낸다. 그룹마다 고유한 client_session_id를 부여하고 응답 session_id를 기록한다. |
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
| impactPaths, clubPaths | ballimpact, topview 또는 mini의 sideview | [장비별 필드와 원본 번호](report-mapping.md#샷-첨부-매핑)를 따른다. |

로컬 DB의 여러 수치는 null이 가능하고 API 문서는 숫자를 필수로 둔다. 미측정을 0으로 채우거나 샷을 조용히 제외하지 않는다. 구형 기기·퍼팅·클럽 데이터 미지원 사례로 허용값을 합의한다. Balance Optix는 관리자용이라 보류한다. 필요 시 balance-optix의 left/right를 사용한다. AI Trainer는 제외한다.

## 진행과 복구

- 준비 중 → 리포트 생성 → 샷 등록 12/20 (60%) → 첨부 2/3 → 완료. 퍼센트는 해당 단계의 확인 수량 기준이다. 배치 응답 전에는 처리 중으로 표시한다. 첨부 일부 실패는 별도로 표시하고 재전송 또는 첨부 없이 마무리를 선택하게 한다. 완료 전에는 Link에서 공유를 열지 않는다. 외부 목록의 부분 노출 여부는 별도 확인한다.
- 계정과 요청 키로 작업을 하나만 만든다. 같은 키에 내용이 다르면 409다. 리포트·세션·샷은 외부 호출 전 시도와 성공 후 ID를 저장한다. 생성 응답 유실이나 저장 전 재시작으로 성공 여부가 불명확하면 확인 대기로 멈춘다. 외부 중복 방지 키나 조회로 대조할 수 있을 때만 재개한다. 임의 재생성·자동 삭제는 하지 않는다.
- 파일 전송은 재조회로 성공을 확인한 번호를 건너뛴다. Link가 회사의 응답을 기록하지 못했다면 같은 샷·필드에 다시 전송할 수 있다. 이전 성공 파일의 교체는 회사 API의 기존 동작을 따른다.
- 중지는 다음 호출부터 적용한다. 이미 처리 중인 요청 결과는 기록한다. 재개는 같은 계정으로 `POST /v1/report-jobs/{job_id}/resume`을 호출한다. 중지와 외부 리포트 삭제는 분리한다. 프로필 없음은 안내하고 본문 오류는 수정 후 다시 접수한다.
- 토큰은 작업자 메모리에만 둔다. 만료·서버 재기동 시 재인증 후 이어간다. 앱이 닫혀도 접수한 JSON은 유효한 인증이 있는 동안 처리할 수 있다. 폰의 미전송 파일은 앱 복귀 후 이어간다. 계정 전환 시 이전 작업 표시와 전송을 중단한다.
- 진행 조회와 결과는 소유자에게만 허용한다. 토큰·공유 URL·키·샷 원문은 로그에서 제외한다. 링크는 접근 권한이 있는 비밀값으로 보호한다. 완료 시 임시 샷 본문을 정리하고 미완료 작업 보관 기한과 결과 조회 기간은 출시 전 정한다. 계정별 동시 작업과 파일 전송량을 제한한다.

## 구현 순서와 통과 기준

1. 앱의 실제 익명화 샘플로 일반 샷, 복수 클럽, 미측정, 퍼팅을 대조한다. 인증·필수값·단위·배치 한도·응답 유실 시 대조 방법을 API 담당자와 확정한다.
2. 모의 API로 데이터만 전송한다. 더블 탭, 잘못된 필드, 응답 유실, 만료, 재시작, 다른 계정 조회에서 중복 생성과 정보 노출이 없는지 검사한다.
3. 시험 계정에서 리포트 한 건을 만들고 기존 앱 뷰어와 공유 페이지의 클럽·샷 수·측정값을 원본과 대조한다. 과거 카드 재열기와 목록 갱신까지 확인한다.
4. [샷 첨부 검증](#샷-첨부-검증)에 따라 원본과 재생 방향을 실기에서 확인한다. 문제 시 신규 접수를 끄고 기존 작업과 외부 데이터를 보존한다.
