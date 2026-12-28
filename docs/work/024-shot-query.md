# 024 샷 조건 조회

**2026-12-28 · Link 로컬 개발** · [기존 024](024-assistant.md) · [해석 API](../integration/assistant.md) · [검증 기준](#검증-기준)

## 설계와 범위

“최근 30일 동안 드라이버 볼스피드가 65m/s 이상인 샷들의 평균 캐리 알려줘”를 다음 세 단계로 나눈다.

1. Link가 문장을 해석한다. [기존 해석기](../../crates/server/src/assistant.rs)의 문장 길이, 거절 표현, 기간·날짜·클럽·요청어 판독을 재사용한다. 지표 사전, 비교식, 집계식을 조합하고 문장 전체가 맞을 때만 조건을 반환한다. 해석기가 SQL이나 계정·기기 정보를 알 필요가 없다.
2. [공유 프로토콜](../../crates/protocol/src/assistant.rs)이 허용하는 조회 조건만 경계를 통과한다. 향후 모델도 같은 타입의 검증을 거친다. 해석 API 입력으로 조회 객체나 원본 기록을 받지 않는다.
3. Link 저장소의 클라이언트 전용 TypeScript 코드로 검증·바인딩·계산을 시험한다. 앱 연동 전에는 [모의 DB](../../scripts/assistant-app.mjs)에서만 실행한다. 서버에는 SQL 생성기, 샷 조회 API, 사용자 DB 연결을 두지 않는다. 인접 앱 코드·계정 데이터, 서울 DEV, 외부 AI는 변경·호출 범위에서 제외한다.

기존 앱은 [문장 분기](../../../uneekor-mobileapp/src/features/agent/model/agent-request.ts)에서 일부 키워드만 전송하고 [평균 처리](../../../uneekor-mobileapp/src/features/stats/model/average-request.ts)에서 응답 키를 엄격히 검사한다. 새 응답을 무조건 보내면 기존 앱이 처리하지 못한다. 같은 `POST /v1/assistant`에서 `Link-Shot-Query: 1`을 보낸 경우에만 확장한다. 기존 본문, 로그인, 속도 제한, PC 제안과 Power-U 승인 경계는 유지한다. 헤더를 빼면 원복된다. 구버전 서버는 헤더를 무시할 수 있으므로 응답 의도를 먼저 확인한다.

```json
{
  "status": "ready",
  "intent": "query_shots",
  "args": {
    "period_days": 30,
    "filters": [
      {"field": "club", "operator": "eq", "value": "DRIVER"},
      {"field": "ball_speed", "operator": "gte", "value": 65}
    ],
    "aggregations": [
      {"field": "carry", "function": "avg"},
      {"field": "carry", "function": "count"}
    ]
  }
}
```

## 실제 저장 범위

Link `e9ae0e0`과 모바일 `fc1c111d` 위 **수정·미추적 파일을 포함한 작업본**을 조사했다. [local-db.ts](../../../uneekor-mobileapp/src/data/local-db.ts)의 신규 DB와 마이그레이션, [기록기](../../../uneekor-mobileapp/src/data/live-range/recording/recorder.ts), [샷 타입](../../../uneekor-mobileapp/src/data/live-range/range/types.ts), [단위](../../../uneekor-mobileapp/src/utils/units.ts), [실제 평균](../../../uneekor-mobileapp/src/features/stats/model/practice-average.ts), [평균 테스트](../../../uneekor-mobileapp/tests/practice-average.cjs)를 대조했다. 앱의 스키마 v14를 메모리에 생성해 확인한 열 개수는 60·6·2다.

- `live_range_sessions`에서 `started_at DESC, id DESC` 기준 최근 [100세션](../../../uneekor-mobileapp/src/data/live-range-sessions.ts)을 먼저 고른다. 그 뒤 `mode = range`를 적용한다. 종료 전 세션도 포함한다. `ended_at`, `range_theme`, `range_appearance`는 사용하지 않는다.
- `live_range_shots.session_id`로 연결한다. `is_putt = 0`, 알려진 풀스윙 클럽, 유한한 양수 캐리, 기간 안의 샷만 남긴다. 퍼팅은 별도 모집단이다. 세션별 평균을 재평균하지 않는다. 현재 인덱스는 샷의 세션과 클럽에 있다.
- `app_settings`의 `key`·`value`와 계정 파일명은 조회 계약에 없다. 앱이 [계정 범위](../../../uneekor-mobileapp/src/data/account-scope.ts)와 인증 세대, 현재 요청 및 취소 상태를 해석 전·후, DB 조회 전·후에 확인한다. 로그아웃, 같은 계정으로 재로그인, 화면 이탈·취소 뒤에는 이전 요청의 결과와 버튼을 폐기한다.

### 허용 지표

별도 표기가 없으면 JSON 이름과 DB 컬럼이 같다. 수치는 모두 nullable REAL이다. SQLite의 비수치, 무한대, NULL은 해당 지표의 비교·분모에서 제외한다. 유효값이 없으면 개수 0, 나머지 결과는 null이다. [샷 목록](../../../uneekor-mobileapp/src/legacy/live-range/shot-metrics.ts)의 부호 보존 및 유한값 기준과 기존 024의 캐리·총거리 양수 기준을 구분한다. 새 지표에 대한 범위 제한은 아래 v1 선택이며 실측 장비의 보증 범위가 아니다.

| JSON 이름과 의미 | DB 타입과 단위 | 유효값과 용도 |
| --- | --- | --- |
| `club` 클럽 | `club_id` TEXT | [기존 41종](../../../uneekor-mobileapp/src/theme/clubs.ts). 레거시 포함, PUTTER·미상·빈 값 제외. 필터와 그룹 전용 |
| 샷 날짜 | `created_at` INTEGER NOT NULL, epoch ms | 기간 조건 전용. 세션 시각과 분리 |
| `carry` 캐리 | REAL m | 양수. 모든 조회에서 필수 |
| `total` 총거리 | REAL m | 양수. 누락돼도 다른 지표에 영향 없음 |
| `ball_speed`, `club_speed` 볼·클럽 스피드 | REAL m/s | 양수 |
| `launch_angle`, `side_angle` 발사각·출발 방향 | REAL ° | 부호와 0 유지 |
| `back_spin`, `side_spin` 백·사이드스핀 | REAL rpm | 부호와 0 유지 |
| `total_spin` 총스핀 | REAL rpm | 0 이상 |
| `smash_factor` 스매시팩터 | REAL 배율 | 양수. 저장값 사용 |
| `attack_angle`, `dynamic_loft` 어택앵글·다이내믹 로프트 | REAL ° | 부호와 0 유지 |
| `club_path`, `club_face_angle`, `face_to_path` 패스·페이스각·페이스투패스 | REAL ° | 부호와 0 유지 |
| `spin_axis`, `descent_angle` 스핀축·낙하각 | REAL ° | 부호와 0 유지 |
| `club_lie_angle` 라이각 | REAL ° | 부호와 0 유지, Optix 미측정값 99999 제외 |
| `apex`, `apex_distance` 최고 높이·정점까지 거리 | REAL m | 0 이상 |
| `flight_time` 비행시간 | REAL s | 양수 |
| `side_total`, `side_carry` 정지·착지 좌우 편차 | REAL m | 음수 L, 양수 R, 0 유지 |
| `run` 런 | REAL m | 부호와 0 유지. 저장된 값 사용. 화면에서 반올림한 총거리와 캐리의 차와 다를 수 있음 |
| `ball_flight_type` 구질 | TEXT | [저장된 15종](../../../uneekor-mobileapp/src/data/live-range/physics/ball-flight-type.ts)만 허용. 필터 전용. SLICE와 PUSH_SLICE·PULL_SLICE를 구분 |

### 직접 조회하지 않는 샷 열

| 분류 | 컬럼과 이유 |
| --- | --- |
| 내부 키와 표시 | `id`, `session_id`, `is_putt`, `club_name`, `hand`, `color`. 조인·모집단 조건 외에 노출하지 않는다. 손잡이와 패스 부호 관계가 확인되기 전까지 인투아웃을 양수로 단정하지 않는다. |
| 이미지·장비 | `image_flip`, `impact_paths`, `club_paths`, `device_shot_id`, `image_unavailable`, `device_key`, `image_src_path`, `device_model_id` |
| 궤적·복원 | `landing_x`, `landing_z`, `stop_x`, `stop_z`(m), `green_stimp`(퍼팅 ft), `device_carry`, `device_total`, `device_apex`(기기 원본 m). 평균과 같은 거리 열만 사용한다. |
| 추가 판정 필요 | `impact_position_x`, `impact_position_y`(mm, [왼손 반전과 미측정값](../../../uneekor-mobileapp/src/legacy/clubs/optix/measurements.ts)), `closure_rate`(°/s), `club_speed_at_impact`(m/s), `spin_loft`(°), `shank_position`, `strike_type`, `ground_result`. [확장 측정값](../../../uneekor-mobileapp/src/data/sensor-api/launch-monitor/club-measurements.ts)은 지원 여부·누락·배열의 의미가 다르다. `club_measurements_supported`, `club_value_metadata`, `club_image_metadata`도 노출하지 않는다. |

## 해석과 실행 규칙

- 오늘을 포함하는 `period_days` 1~90, 하루 `date`, `calendar_month`의 current 또는 previous 중 하나만 쓴다. 앱 현지 달력에서 시작일 자정부터 마지막 날 다음 자정 직전까지, 최대 조회 시각까지다. 연도 생략 시 오늘까지 가장 가까운 유효한 날짜를 찾는다. 일광 절약 시간에 하루를 24시간으로 고정하지 않는다.
- 조건은 AND 최대 6개, 필드당 1개다. 숫자는 eq·neq·gt·gte·lt·lte·between(양끝 포함)·in을 받는다. 범주에는 eq·neq·in만 허용한다. in은 서로 다른 1~8개다. 숫자는 유한하고 절댓값 100만 이하로 제한한다.
- 비교값은 기본적으로 저장 단위다. 거리·속도 단위를 생략한 경우 `unit: "display"`로 보존한다. 앱이 [표시 설정](../../../uneekor-mobileapp/src/features/stats/use-display-units.ts)을 적용하며 설정이 없으면 되묻는다. yd·mph·km/h·yd/s는 비교 직전에 환산하고 결과 표시 때만 반올림한다. 각도·rpm·초·배율은 고정 단위다.
- 수치 집계 avg·min·max·sum·count는 중복 없이 1~8개다. 해석기는 유효 개수를 함께 요청한다. 전체 유효 샷 수는 캐리 count다. `group_by: "club"`은 최대 41행, 생략하면 전체 1행이다. 임의 그룹·정렬·limit·수식·SQL·계정·경로·추가 키는 거부한다. SQL은 검증된 클라이언트 고정 매핑과 값 바인딩으로만 만든다.
- 기간이 빠지면 되묻고, “비거리”의 집계는 기존처럼 캐리와 총거리를 구분한다. “150m 넘긴 샷”처럼 비교 기준이 불분명하면 어느 거리를 뜻하는지 묻는다. 모르는 말이 남거나 취소·부정·복수 요청이면 부분 실행하지 않는다.
- 후속 단계에서 샷 목록은 별도 결과 형태와 고정 투영·안정적 정렬·건수 상한을 갖춘다. 비율은 분자·분모와 구질 누락 기준, 비교·추세는 달력 구간과 최소 표본 수부터 정한다. 지원 전에는 평균이나 전체 개수로 대체하지 않는다.

## 검증 기준

1. 기존 024 회귀와 PC·Power-U 승인 경계를 유지하고, 지원 표시가 없는 앱에 새 의도를 보내지 않는다. 로컬 HTTP로 인증·본문·응답과 해석기 출력을 대조한다.
2. 잘못된 필드·타입·단위·연산자·함수·기간·수량과 SQL·경로 삽입은 DB 접근 전에 차단한다. 날짜 경계·100세션·퍼팅·미상 클럽·NULL·부호·0과 지표별 개수를 합성 데이터로 검증한다. 캐리 200·220·0은 평균 210m, 2샷이어야 한다.
3. 같은 JSON은 해석기를 거치지 않아도 같은 결과를 내야 한다. 계정 변경·취소 직전과 조회 중의 늦은 결과를 버린다. 원본 행을 서버로 보내지 않는다.
4. 앱 작업이 승인되면 문장 분기·검증·현재 계정 DB 연결·조건 및 단위 표시를 연동한다. 기존 평균과 직접 선택 결과를 비교하고 로그인 변경·재질문·취소를 실제 화면에서 확인한 후 지원 헤더를 켠다.

## 로컬 검증 결과

2026-12-28 Windows, Rust 1.100.1, Node 24.22.1. 1단계 조사·설계와 2~3단계의 Link 측 구현을 검증했다. [조건 타입과 검증](../../crates/protocol/src/assistant/shots.rs), [한국어 규칙](../../crates/server/src/assistant/shots.rs), [독립 실행 모듈](../../packages/mobile-client/src/shot-query.ts)로 나눴다. 해석 API는 샷을 읽지 않는다. SQLite 검증에는 인접 앱의 스키마 생성 코드를 읽어 메모리에서 실행했다.

| 입력 또는 검사 | 확인한 결과 |
| --- | --- |
| 최근 30일 드라이버 평균 캐리 | 기존 `get_report` 유지. 새 헤더 없이 볼스피드 조건을 요청하면 `unsupported` |
| 최근 30일 드라이버 볼스피드 65m/s 이상인 샷 평균 캐리 | 헤더가 있으면 두 필터, 캐리 avg·count. 동일한 JSON 직접 조회와 결과 일치 |
| 이번 달 최고 비거리, 최근 일주일 평균 볼스피드 | 현지 이번 달의 캐리·총거리 각각 max·count, 최근 7일 볼스피드 avg·count |
| 드라이버 볼스피드 65 이상인 샷 평균 캐리, 클럽별 평균 백스핀 | `shot_period`로 재질문. 표시 단위 조건과 클럽 그룹 유지. 기간 선택 전 조회 0회 |
| 7번 아이언으로 150m 넘긴 샷 몇 개야 | `distance_metric`으로 재질문. “최근 7일 7번 아이언 캐리 150m 넘긴 샷 몇 개야”는 캐리 gt와 count |
| 복합 필터 | 볼스피드·캐리의 AND, 스매시팩터 소수, 패스 음수 구간, 같은 범주의 “또는” 목록을 검증했다. 임의 OR와 다른 동작이 섞인 문장은 거절한다. |
| [공통 입력](../../crates/server/tests/shot-query-cases.json)과 [Rust 검사](../../crates/server/tests/shot_query.rs) | 유효 9건과 잘못된 조건 66건의 판정이 두 언어에서 일치했다. 중복 JSON 키도 Rust에서 거부했다. |
| [합성 SQLite와 HTTP](../../scripts/shot-query.test.mjs) | 수치 24개를 서로 다른 값으로 저장해 문장부터 컬럼까지 대조했다. 41개 클럽, 구질, 비교 8종, 함수 5종, 100세션, 계정·취소, 단위, 23·24·25시간 날짜를 확인했다. 캐리 200·220·0m는 단순 평균 140m, 앱과 새 모듈 모두 유효 2샷 평균 210m다. |
| 기존 기능 | 워크스페이스 165건과 별도 측정 1건, SDK 타입 검사, 기존 325문장 로컬 HTTP 대조, PC 모의 실행·재접속, 모의 Power-U 승인·동기화·첨부 회귀를 통과했다. |

재현에는 [개발 안내](../../README.md)의 로컬 해석 API 의존성을 쓴다.

```powershell
cargo build --locked --workspace
cargo test --locked --workspace
cargo run --locked -q -p link-server --example assistant -- --shots "최근 30일 드라이버 볼스피드 65m/s 이상인 샷 평균 캐리 알려줘"
node --test scripts/shot-query.test.mjs scripts/assistant-api.test.mjs
node --test scripts/assistant-chat.test.mjs scripts/assistant-report.test.mjs ../uneekor-mobileapp/tests/practice-average.cjs
$env:LINK_ASSISTANT_LOCAL='1'
node --test scripts/assistant-mobile.test.mjs
```

## 다음 작업

Link만 대상으로 계속할 때는 “가장 멀리 친 샷 10개”, “볼스피드 65 이상이고 캐리 200m 미만인 샷”, “스매시팩터 1.45 이상인 샷”을 [거부 회귀](../../crates/server/tests/shot_query.rs)에서 출발해 목록 계약으로 분리한다. 허용 표시 열, 캐리·총거리 선택, 동점 처리, 상한과 알 수 없는 키 거부를 먼저 시험한다. 목록·슬라이스 비율·기간 비교·추세와 손잡이에 따른 인투아웃 해석은 현재 `unsupported`다.

사용자가 모바일 변경을 요청하면 [앱 연동 기준](#검증-기준)에 따라 진행한다. 실제 앱과 서울 DEV에는 새 계약이 적용되지 않았다. 실제 기기 검증, 배포, 외부 AI 호출은 하지 않았다.
