# 연습 리포트와 PC 문장 해석, Power-U 중계

[서울 통합 DEV](../work/028-unified-dev.md)는 `/shared`에서 날짜별 리포트 조건과 PC 동작을 해석한다. 지정 계정은 기기별 동의 후 대화 동기화와 폰 간 요청을 사용한다. [지정 계정의 새 Power-U 생성](../work/028-unified-dev.md#power-u-추가-생성)은 원본 기기에서 확인한 뒤에만 시작한다.

## 자연어로 평균 조회

[서울 DEV와 로컬](../work/028-unified-dev.md#채팅-명령과-샷-조회-배포)의 [해석 계약 0.6.0](../api/assistant.yaml)은 샷 조회와 소프트웨어 해석 헤더를 생략하면 [서울 DEV 1.13.0](../api/openapi.yaml)과 요청과 응답 형식이 같다. 서울에서는 `POST /shared/v1/assistant`를 호출한다. 로그인 Bearer와 Client-Id를 사용한다. 기기·제어 토큰이나 PC 버전 협상은 필요 없다.

~~~http
POST /v1/assistant HTTP/1.1
Host: 127.0.0.1:8787
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json

{"message":"최근 일주일 드라이버 평균 캐리 알려줘","time_zone":"Asia/Seoul"}
~~~

~~~json
{"status":"ready","intent":"get_report","args":{"period_days":7,"aggregation":"average","club":"DRIVER","metric":"carry"}}
~~~

서버는 문장만 해석한다. 휴대폰이 [조회 조건과 재질문](../work/024-assistant.md#해석-요청과-응답-제안)을 검증하고 계정별 SQLite에서 샷 시각으로 계산한다. 기간 누락이나 정정은 사용자가 기간을 고르거나 변경을 확인한 뒤에 조회한다. 지표별로 유효한 샷 1개부터 평균과 개수를 표시한다. 30일 미만의 기간 조회에서 기록이 없거나 표시할 지표에 유효한 값이 없으면 **최근 30일로 보기**를 제공한다. 누르면 현재 클럽과 지표로 날짜를 다시 계산해 기기에서 한 번 조회한다. 해석 API는 다시 부르지 않는다.

## 샷 조건 조회 v1

**서울 DEV와 로컬** · [지원 지표와 통계 기준](../work/024-shot-query.md#허용-지표) · [클라이언트 모듈](../../packages/mobile-client/src/shot-query.ts) · [실행 가능한 예제](../../scripts/shot-query.test.mjs)

[모바일 연동용 질문과 응답 40가지](shot-query-examples.html)를 브라우저로 열면 요청 본문, 서버 응답, 합성 샷으로 계산한 SDK 결과와 화면 예시를 볼 수 있다. 파일 하나로 공유할 수 있고 **예제 JSON 저장**을 누르면 테스트 데이터도 받을 수 있다. [v2](#샷-조건-조회-v2)는 집계에 목록과 비율을 추가한다.

같은 로그인과 본문으로 `POST /v1/assistant`에 `Link-Shot-Query: 1`을 추가한다. Link SDK는 `interpretWithShots(message, timeZone, signal)`로 보낸다. 일반 평균, PC 동작, Power-U 제안은 기존 처리로 유지한다. 지원 헤더를 생략하면 새 응답이 오지 않는다. 모바일 Agent 채팅의 [로컬 커밋](../work/024-shot-query.md#모바일-채팅-연동)은 아래 v2를 사용한다.

~~~http
POST /v1/assistant HTTP/1.1
Authorization: Bearer <access_token>
Client-Id: <client_id>
Content-Type: application/json
Link-Shot-Query: 1

{"message":"최근 30일 드라이버 볼스피드 65m/s 이상인 샷 평균 캐리 알려줘","time_zone":"Asia/Seoul"}
~~~

~~~json
{"status":"ready","intent":"query_shots","args":{"period_days":30,"filters":[{"field":"club","operator":"eq","value":"DRIVER"},{"field":"ball_speed","operator":"gte","value":65}],"aggregations":[{"field":"carry","function":"avg"},{"field":"carry","function":"count"}]}}
~~~

1. 해석 전 `createShotReader(context, signal)`로 로그인 세대와 계정을 고정한다. 현재 계정 DB를 여는 인자 없는 `getDb`, 계정 범위, 로그인 세대, 현지 시각과 표시 단위는 호스트에서 제공한다. 입력 교체·취소·화면 이탈·계정 변경 시 같은 signal을 중단한다.
2. `isShotInterpretation(reply, 1)`로 응답 전체를 검사하고 `ready`일 때만 읽기 함수에 `reply.args`를 넣는다. 직접 선택한 조건도 같은 함수를 쓴다. 모르는 의도·추가 키·잘못된 조합은 조회하지 않는다. 서버에 샷 행이나 계산 결과를 회신하지 않는다.
3. `clarify`의 `shot_period`는 검증한 조건을 유지하고 기간을 고른 뒤 조회한다. `distance_metric`은 캐리 또는 총거리를 명시해 다시 묻는다. `unit: "display"`의 설정이 없으면 `ShotUnitRequired`가 가리키는 필드의 단위를 먼저 확인한다.
4. `args`, `from`, `to`와 `groups[].values[]`로 적용 조건, 현지 범위, 지표별 원본 집계값·개수와 표시 단위를 보여 준다. 누락값은 0으로 채우지 않는다. 취소된 요청의 반환값은 `undefined`다.

본문에 계정·SQL·샷 데이터를 넣거나 잘못된 버전을 보내면 400이다. 401은 로그인 갱신 후 현재 요청에 한해 한 번 재시도하고, 429는 Retry-After를 따른다. 503이나 `unsupported`를 받았을 때 조건을 빼고 자동 재조회하지 않는다.

## 샷 조건 조회 v2

**서울 DEV와 로컬** · 같은 로그인과 요청 본문에 `Link-Shot-Query: 2`를 사용한다. SDK의 네 번째 인자를 생략하면 v1이다. 버전 2를 모르는 서버에서 400을 받으면 사용자 조건을 바꿔 재전송하지 않는다. 기존 평균·PC·Power-U 응답은 해당 의도의 검증기를 그대로 거친다.

~~~ts
import { createShotReader, isShotInterpretation } from '@uneekor/link-client/shot-query';

const read = createShotReader(context, signal);
const reply = await client.interpretWithShots(message, timeZone, signal, 2);
if (isShotInterpretation(reply, 2) && reply.status === 'ready') {
    const result = await read(reply.args);
    if (result) {
        if ('shots' in result) showShots(result.shots);
        else if ('ratios' in result) showRatios(result.ratios);
        else showAggregates(result.groups);
    }
}
~~~

`query_shots`의 `args`와 `shot_period`의 조건에는 `aggregations`, `list`, `ratio` 중 한 키만 있다. `ready`에는 최근 1~90일, 날짜, 이번 달·지난달, 어제 중 하나가 필수다. `relative_day: "yesterday"`는 기기 현지의 어제 자정부터 오늘 자정 직전까지다. 모든 결과에 `args`, `from`, `to`가 있다. 서버는 SDK 결과를 받거나 반환하지 않는다.

### Agent 채팅의 후속 질문

[모바일 자체 클라이언트](../../../uneekor-mobileapp/src/data/link/link-actions.ts)는 직접 입력한 질문에 `Link-Shot-Query: 2`와 `Link-Software-Intent: 1`을 함께 보낸다. SDK와 동일하게 허용 필드·조합·범위를 검사한 뒤 폰에서 SQL에 값을 바인딩한다. [예문 40개](shot-query-examples.html) 중 18번은 호환성 검사로 샷 헤더를 생략한다. “최근 30일 드라이버 평균 캐리 알려줘”는 기존 평균 경로다.

- “볼스피드 65m/s 이상인 샷의 평균 캐리 알려줘”와 “클럽별 평균 백스핀 비교해줘”는 `shot_period`를 받는다. 원래 필터에 오늘 또는 최근 7·30·90일을 고르거나 기간을 입력한다. 결과 직후 “어제”, “최근 7일”, “이번 달”, “지난달” 등 기간만 물어도 같은 조건을 다시 검증한다.
- “최근 7일 가장 멀리 간 샷 5개 보여줘”의 `distance_metric`에는 계획이 없다. 캐리·총거리 중 선택한 기준을 넣은 전체 문장을 보내 다시 해석한다. 기간도 없으면 이어서 기간을 묻는다. `display` 단위가 설정되지 않은 비교는 사용자가 단위를 고른 뒤에만 계산한다.
- 이전 질문은 같은 화면과 로그인에서 5분 동안만 유효하다. 다른 질문·취소·화면 이탈·계정 변경으로 이전 선택을 실행할 수 없다. 조회 도중 입력을 바꾸거나 로그인 세대가 바뀌면 늦은 결과를 폐기한다.
- 화면의 샷 결과와 식별자는 동기화하지 않는다. 새 클라이언트는 기존 평균 답변의 수치도 전송 대기열에서 뺀다. 동기화에 동의한 대화의 사용자 문장과 사용자가 별도로 확인한 Power-U 생성은 각각 기존 경로를 사용한다.

### 샷 목록과 상세 화면

“최근 30일 드라이버 캐리가 가장 긴 샷 5개 보여줘”에 대한 응답이다.

~~~json
{"status":"ready","intent":"query_shots","args":{"period_days":30,"filters":[{"field":"club","operator":"eq","value":"DRIVER"}],"list":{"order_by":"carry","direction":"desc","limit":5}}}
~~~

- 정렬을 생략하면 `created_at` 내림차순, 수량을 생략하면 10개다. [수치 지표 24종](../work/024-shot-query.md#허용-지표)의 오름차순 `asc`와 내림차순 `desc`를 지원한다. 미측정 정렬값은 제외하고 반올림 전 값으로 정렬한다. 같은 값이면 최신 시각, 같은 시각이면 큰 샷 ID를 우선한다. 동점도 1~50개 제한 안에서 자른다. 51개 이상은 `unsupported`다. 목록에 그룹을 지정할 수 없다.
- SDK의 `shots[]`에는 `shot_id`, `session_id`, `created_at`(epoch ms), `club`, `ball_flight_type`(미측정은 null), `values[]`가 있다. `values[]`의 `field`로 캐리·총거리·볼스피드·스매시팩터와 추가 정렬·비교 지표를 찾는다. `value`는 저장 단위이고 `display.value`와 `display.unit`은 표시용이다. 빈 배열은 조건에 맞는 샷이 없는 경우다.
- 행을 누르면 계정·로그인 세대와 요청 상태를 다시 확인하고 같은 계정 DB에서 세션 ID와 샷 ID가 모두 맞는 기록만 연다. 계정 전환·삭제 뒤에 같은 번호의 다른 기록을 열지 않는다. 경로·기기 식별자·이미지는 목록에 없다. 모바일 앱은 리포트 상세 경로에 임시 키만 넘기고, 생성 시각과 클럽까지 대조해 로컬 샷을 연다. 이 경로에서는 클라우드 리포트 조회·공유를 시작하지 않는다.
- “가장 멀리 친 샷 10개”는 `distance_metric`을 먼저 묻는다. 캐리나 총거리와 기간을 넣어 다시 해석한다. “스매시팩터 1.45 이상인 샷만 보여줘”는 `shot_period`로 조건과 정렬을 유지한다. 사용자가 고른 기간을 추가하고 `isShotQuery`로 확인한다.

### 조건 충족 비율

“최근 30일 드라이버 슬라이스 비율 알려줘”에 대한 응답이다.

~~~json
{"status":"ready","intent":"query_shots","args":{"period_days":30,"filters":[{"field":"club","operator":"eq","value":"DRIVER"}],"ratio":{"numerator_filters":[{"field":"ball_flight_type","operator":"eq","value":"SLICE"}]}}}
~~~

1. 기간과 `filters`로 유효 샷을 고른다. “A 중 B”는 A가 대상이고 B가 분자 조건이다. 구분이 없으면 클럽으로 대상을 정하고 나머지 조건을 분자에 넣는다. “전체 샷 중” 또는 “전체의 몇 퍼센트”라고 명시하면 클럽도 분자 조건이 될 수 있다. `group_by: "club"`은 클럽마다 따로 계산한다.
2. `ratio.numerator_filters`의 지표가 모두 유효한 샷이 분모 `total_count`다. 하나라도 누락된 샷은 분모에서 빼고 `unmeasured_count`에 한 번만 센다. 두 수의 합이 대상 샷 수다. 구질은 알려진 15종만 측정으로 인정한다. `SLICE`는 정확히 일치하는 경우다. 푸시·풀 슬라이스를 함께 원하면 세 구질을 명시해 `in`으로 묶는다.
3. 분모 중 분자 조건을 모두 충족한 수가 `matched_count`다. 기존 수치·범주 비교와 단위를 그대로 적용한다. 분자는 1개 이상이고 대상과 합쳐 서로 다른 필드 최대 6개다. 예를 들어 “캐리 150m 이상인 샷 중 볼스피드 65m/s 이상이고 스매시팩터 1.45 이상인 샷 비율”은 캐리로 대상을 정한 뒤 두 지표를 함께 검사한다.
4. SDK의 `ratios[]` 각 행에는 `club`(전체는 null), 위 세 개수, `ratio`(0~1), `percentage`(0~100)가 있다. 반올림은 화면에서만 한다. 3샷 중 1샷은 33.3%, 3샷 중 0샷은 0%다. 분모가 0이면 두 비율은 모두 null이다. 그룹 조회에서 대상 샷 자체가 없으면 빈 배열이고, 대상은 있지만 전부 미측정인 클럽은 계산 불가 행으로 남긴다.

## Agent에서 리포트 종류 선택

직접 입력한 리포트 문장 한 건을 같은 `POST /v1/assistant`로 보낸다. 본문에는 `message`와 `time_zone`만 들어간다. 샷·측정값·PC 동작은 보내지 않는다. 이미 고른 세션, 날짜나 추천 조건은 그대로 확인 카드에 전달한다.

| 입력 | 해석 응답 | 앱에서 이어지는 동작 |
| --- | --- | --- |
| 파워유리포트 생성해줘 | `{"status":"ready","intent":"create_report","args":{}}` | 세션을 직접 고르게 한다. 미리 선택한 세션은 없다. |
| 최근 30일 7번 아이언 Power-U 만들어줘 | `{"status":"ready","intent":"create_report","args":{"period_days":30,"club":"IRON7"}}` | 본인 기기에서 최근 30일의 세션과 7번 아이언 샷을 찾는다. |
| 리포트 만들어줘 | `{"status":"clarify","missing":["report_kind"]}` | 클럽별 평균을 고르면 기간을 묻고, Power-U를 고르면 세션을 고르게 한다. |
| 리포트를 만들어줘 30일치 평균으로 | `ready` · `get_report` | 휴대폰에서 30일 평균을 조회한다. |

`create_report`에는 문장에 있는 `period_days`(1~90 정수) 또는 `date` 중 하나와 `club`(풀스윙 클럽 ID 또는 `all`)을 선택적으로 전달한다. 생성이 허용된 환경에서 세션과 볼을 고르고 샷 목록을 확인한 후 **리포트 만들기**를 눌러야 [접수](#power-u-리포트-중계)한다. 문장 해석만으로는 접수하지 않는다. 통계 화면은 생성 카드를 열지 않는다.

이전 앱은 새 응답을 이해하지 못하면 직접 선택을 유지한다. `unsupported`, 알 수 없는 필드나 조합, 취소, 계정 전환 뒤의 응답으로는 조회·생성·PC 제어를 시작하지 않는다. 400은 입력 확인, 401은 로그인 갱신 후 한 번 재시도, 429는 Retry-After 동안 대기한다. 이전 서버의 404와 통신 실패 시 직접 선택을 제공한다. 앱이 거절된 문장을 다시 해석해 생성하는 경로는 없다.

## 날짜와 PC 문장

[서울 DEV와 로컬 서버](../api/openapi.yaml)의 응답 예시다. 앱이 보내는 본문과 인증은 위와 같다. Link는 문장만 해석한다. 평균 조건이 확정되면 앱이 휴대폰 기록을 읽어 계산한다. Power-U 전송과 PC 조작은 사용자 확인을 거친다.

| 입력 | 해석 응답 | 앱에서 이어지는 동작 |
| --- | --- | --- |
| 12월 20일 리포트 | `{"status":"clarify","missing":["report_kind"],"args":{"date":{"month":12,"day":20}}}` | 날짜를 표시한다. 평균을 고르면 해당 날짜에 친 샷을 집계하고 Power-U를 고르면 해당 날짜의 세션을 보여 준다. |
| 2026-12-20 7번 아이언 파워유 만들어줘 | `{"status":"ready","intent":"create_report","args":{"date":{"year":2026,"month":12,"day":20},"club":"IRON7"}}` | 휴대폰에 저장된 세션의 종료 시각을 기준으로 찾는다. 종료 전이면 시작 시각을 쓴다. |
| 12월 20일 드라이버 캐리 | `{"status":"ready","intent":"get_report","args":{"date":{"month":12,"day":20},"aggregation":"average","club":"DRIVER","metric":"carry"}}` | 기기의 해당 날짜 자정부터 다음 자정 직전까지 조회한다. 오늘이면 현재 시각까지만 조회한다. |
| 게임데이 켜줘 | `{"status":"ready","intent":"pc_command","args":{"action":"gameday.start"}}` | 대상과 단말, 권한, 실행 조건을 확인하고 기존 확인 카드를 연다. |
| 지금 시뮬레이터 비어 있어? | `{"status":"ready","intent":"get_occupancy","args":{}}` | 앱에서 현재 PC의 사용 상태를 확인한다. 해석 응답에는 사용자 이름이나 상태가 없다. |

날짜는 `M월 D일`, `YYYY년 M월 D일`, `YYYY-MM-DD`를 받는다. 연도를 생략하면 오늘을 포함해 가장 최근에 해당하는 현지 날짜로 정한다. 명시한 미래 날짜와 유효하지 않은 날짜, 날짜·기간 중복은 조회하지 않는다. 날짜를 지정한 평균에는 최근 30일 연장을 표시하지 않는다.

PC 동작은 [정해진 단일 표현](../../crates/server/src/assistant/pc.rs)만 받는다. [모바일 앱](../../../uneekor-mobileapp/src/features/agent/model/assistant-request.ts)은 리포트와 PC 해석을 구분하고, 거절된 문장을 다른 요청으로 바꾸지 않는다. PC 응답의 추가 필드, 입력·계정·대상·권한이 바뀐 뒤의 결과는 폐기한다.

## 채팅에서 제품 제어

**[서울 DEV 서버 반영](../work/028-unified-dev.md#채팅-명령과-샷-조회-배포) · 모바일 설치본 유지** · [SDK](../../packages/mobile-client/src/index.ts)의 `interpretWithSoftware(message, timeZone, signal?)`과 [앱의 Agent 채팅](../../../uneekor-mobileapp/src/data/link/link-actions.ts)은 `POST /v1/assistant`에 `Link-Software-Intent: 1`을 보낸다. 로그인과 `{"message":"VIEW 설치해줘","time_zone":"Asia/Seoul"}` 외에 대화 이력, PC·배포 ID, 제어 자격은 해석기로 보내지 않는다. 기존 `interpret`와 샷 조회는 바뀌지 않는다. 두 선택 헤더는 함께 쓸 수 있다. 중복 또는 미지원 버전은 400, 인증 실패는 401, 요청 제한은 429다. 해석 재시도로 명령을 접수하지 않는다.

| 문장 | 응답 예시 |
| --- | --- |
| VIEW 설치해줘 | `{"status":"ready","intent":"manage_software","args":{"product":"view","action":"install"}}` |
| Refine+ 업데이트해줘 | `{"status":"ready","intent":"manage_software","args":{"product":"refine_plus","action":"update"}}` |
| AIMY 파일만 받아줘 | `{"status":"ready","intent":"manage_software","args":{"product":"aimy","action":"download"}}` |
| 게임데이 꺼줘 | `{"status":"ready","intent":"pc_command","args":{"action":"gameday.stop"}}` |
| 켜줘 | `{"status":"clarify","missing":["software_product"],"args":{"action":"start"}}` |
| 리파인 플러스 최신 걸로 맞춰줘 | `{"status":"clarify","missing":["software_action"],"args":{"product":"refine_plus","actions":["install","update"]}}` |
| 설치하지 마 · 설치하고 바로 켜줘 | 각각 `{"status":"unsupported"}` |

1. [앱의 해석 결과 검사와 맥락](../../../uneekor-mobileapp/src/features/agent/model/software-chat.ts)은 [지원 조합](../remote-control.md#제품별-지원-범위)을 검사한다. 명시한 제품이 우선이다. 제품만 또는 동작만 말해 재질문에 답하거나 버튼을 누를 수 있다. 생략한 대상은 같은 대화·계정·PC에서 마지막으로 확인한 제품 한 개로만 보충한다. 확인 시점부터 5분 미만에만 유효하다. 실패, 취소, 계정·권한·PC 변경이나 화면 이탈 뒤에는 다시 고른다. 기록은 답변만 표시한다.
2. [설치 확인 카드](../../../uneekor-mobileapp/src/features/agent/components/chat/install-turn.tsx)는 PC·제품·버전과 동작을 표시한다. 확인 후 같은 권한과 최신 목록에서 배포 ID·버전·설치 제안·대기열 지원이 일치하면 [025 API](../api/game-download.md#여러-제품-대기열)로 한 건 보낸다. 설치에는 `setup`, 업데이트에는 `update`, 파일만 받기에는 `start`를 쓴다. 응답이 유실되면 같은 키와 본문으로 한 번 재전송한다. 파일만 받은 뒤 설치나 게임 실행을 예약하지 않는다.
3. 재질문의 `start`·`stop`은 게임 실행·종료다. [게임 확인 카드](../../../uneekor-mobileapp/src/features/agent/components/chat/command-turn.tsx)에서 **소프트웨어 확인**을 눌러야 `software.status`를 보낸다. 유효한 조회 결과, 권한, 사용권과 점유 상태를 확인한 뒤 **실행** 또는 **종료**를 따로 승인한다. 기존 v7·v8 제어 계약을 유지한다.

구버전 서버는 새 헤더를 무시하고 모르는 문장은 거절한다. 확장 기능을 끄려면 헤더를 생략한다. [선택적 해석기와 로컬 검증](../work/024-assistant.md#024-채팅-명령-로컬-검증)에 실제 모델 호출은 없다.

## 모바일에서 확인할 데이터

“파워유리포트 생성해줘”를 입력한 경우다. [문장 해석](../api/assistant.yaml)과 [생성 작업](../api/report-relay.yaml)은 별도 요청이다. 등록된 PC가 없어도 된다.

| 단계 | 모바일이 받거나 읽는 데이터 | 화면과 다음 요청 |
| --- | --- | --- |
| 1. 해석 | Link가 `ready` · `create_report` · `args: {}`를 반환한다. | 기간과 클럽이 비어 있으므로 세션을 하나도 선택하지 않은 상태로 시작한다. |
| 2. 선택 | 현재 계정의 [휴대폰 기록](../../../uneekor-mobileapp/src/features/agent/model/report-plan.ts)에서 날짜·연습 종류·클럽·샷 수를 읽는다. | 세션을 고르면 날짜에 맞는 기본 이름과 선택 합계를 표시한다. 이름을 바꿀 수 있다. 모든 세션에 적용할 볼 한 종류(`PREMIUM` 또는 `MEDIUM`)를 고른다. 기록이 없으면 기기에 맞는 샷이 없다고 안내한다. |
| 3. 샷 확인 | [원본 샷](../../../uneekor-mobileapp/src/features/agent/model/report-transfer.ts)을 세션별로 읽어 선택 수량과 [필수 23개 필드](../work/report-mapping.md#샷-23개-필수-항목)를 확인한다. | [검토 화면](../../../uneekor-mobileapp/src/features/agent/components/chat/review-card.tsx)에 샷별 날짜·클럽·캐리·총거리를 5개씩 표시한다. 누락값이나 수량 변경이 있으면 전송을 막는다. |
| 4. 승인 | **리포트 만들기**를 누르면 승인한 이름과 세션별 `id`·`date`·`ball`·`shots`를 고정한다. | 요청 키와 함께 한 번 접수한다. 최대 100세션·총 2,000샷이다. Link가 원본 세션별로 클럽을 나누어 외부 형식으로 변환한다. 사진·영상은 보내지 않는다. |
| 5. 진행과 완료 | Link에서 작업 ID·상태·단계·확인한 샷 수와 전체 수를 받는다. 완료 시 `result`에 `report_id`, `url_key`, `url`, `report_cnt`가 온다. | 진행 카드에는 서버가 확인한 수량을 표시한다. 완료 카드의 클럽별 평균 캐리(최대 5종)는 앱에서 계산한다. [열기·공유](../../../uneekor-mobileapp/src/features/agent/model/report-result.ts) 시 같은 계정의 완료 결과를 다시 읽는다. |

[모바일 클라이언트](../../../uneekor-mobileapp/src/data/client/link.ts)는 로컬 주소 쌍과 서울 DEV·회사 REST의 고정 조합에서만 `localReportsEnabled`를 켠다. 서울 DEV는 동기화를 켜고 수신함에서 `trial_creation=available`을 받으면 생성 버튼을 활성화한다. 오프라인·필드 누락·`disabled`·`used`이면 전송하지 않는다. [Android 모의 검증](../work/report-relay.md#앱과-로컬-중계-검증)에서 생성·중지·재개·공유를 검사한다.

## 기기 간 대화와 리포트 요청

[대화 API 0.2.0](../api/chat-sync.yaml)와 [앱 동기화](../../../uneekor-mobileapp/src/features/agent/model/chat-sync.ts)를 참조한다. 루프백에 바인딩한 `shared-pc`에서 `LINK_CHAT_SYNC=1`로 켜고 폰 간 요청에는 `LINK_REPORT_REQUESTS=1`을 추가한다. 로컬은 HTTPS 127.0.0.1 계정과 모의 중계 키를 쓴다. [서울 공통 설정](../../deploy/shared/dev.conf)은 `LINK_CHAT_ACCOUNTS_FILE`의 계정별 32바이트 SHA-256 지문과 고정 회사 인증 주소를 요구한다. PC 권한은 대화 열람 권한을 부여하지 않는다.

1. **Agent → 기록 → 대화**에서 기기별로 동기화를 켠다. 새 대화가 대상이고, 기존 대화는 열어서 선택한다. `POST /v1/chats/sync`에 첫 조회는 `{"cursor":0,"changes":[]}`를 보낸다. 비어 있으면 `{"cursor":0,"changes":[],"more":false,"deleted":[],"reset":false}`가 온다. 계정 Bearer와 해당 로그인에 발급된 Client-Id를 함께 보낸다. 앱 설치 ID를 PC 제어 자격과 공유하지 않는다.
2. 변경 ID와 대화·발화 ID는 UUID다. `add`는 시각과 문장, `answer`는 표시할 결과, `delete`는 대화 ID를 담는다. 한 번에 32개까지 접수하고 다음 순번을 계정별 미전송 목록과 함께 저장한다. 응답 유실 시 같은 ID와 본문을 재전송한다. 삭제 시 서버는 발화와 답변을 지우고 삭제 표시를 유지한다. 폰의 50개 캐시 제한으로 밀려난 대화는 서버에서 삭제하지 않는다. 동기화를 끄면 송수신을 중지하고 서버에 이미 저장한 기록은 유지한다.
3. 원본 폰에서 수신을 켜면 `POST /v1/report-devices`가 설치별 ID를 반환한다. 화면이 활성화된 동안 `GET /v1/report-requests`로 상대 기기와 대기·진행·결과를 확인한다. 다른 폰에서 날짜를 정해 Power-U를 요청하고 표시된 기기 번호를 선택한다. `POST /v1/report-requests`는 대상, 요청·대화·발화 ID, 날짜와 선택한 클럽만 받는다. 대기 시간은 24시간이다. 보낸 폰은 취소, 받은 폰은 거절 또는 기록 없음으로 종료할 수 있다.
4. 원본 폰에서 요청을 열어 세션과 볼, 샷을 검토한 뒤 승인한다. [생성 요청](../api/report-relay.yaml)에 `report_request_id`와 세션별 종료일 `ended_date`를 추가한다. 자정을 넘기면 종료일로 선택하고 외부 세션에는 시작일 `client_created_date`를 쓴다. Link는 요청 조건과 수신 기기를 다시 확인하고 작업과 요청 연결을 함께 커밋한다. 완료 시 서버가 작업 ID만 담은 결과 카드를 기록한다. 열기·공유 시 로그인 계정으로 결과를 다시 조회한다.
5. 400은 입력 오류, 401은 재인증, 404는 미지원 또는 접근 불가, 409는 ID 충돌이나 요청 상태 변경이다. 응답 지연이나 단절 시 로컬 기록은 계속 열 수 있다. 기존 서버는 새 경로를 제공하지 않는다. 로컬 시험용 데이터의 보관·폐기 범위와 실제 계정 적용 조건은 [검수 문서](../work/027-chat-report-sync.md#4-배포-순서와-실제-power-u-검수)에서 확인한다.

## Power-U 리포트 중계

[중계 API](../api/report-relay.yaml)는 PC, 제어 토큰, 버전 협상 없이 앱 로그인 Bearer와 Client-Id로 요청한다. 서울 DEV 지정 계정은 승인한 샷으로 생성하고 본인 작업을 조회·중지·재개한다. 이전 결과가 있어도 새 키로 다음 작업을 시작할 수 있다. [앱과 로컬 중계 검증](../work/report-relay.md#앱과-로컬-중계-검증)에서는 임시 인증서와 합성 계정을 쓴다.

**기존 연동은 그대로 유지한다.** [선수 정보](mobile.md#power-u-생성-요청-예시)를 사용하는 앱만 생성 본문에 `user_name`, `user_hand`, `user_gender`를 선택해 추가한다. HTTP로 직접 연동하면 별도 패키지 설치가 필요 없다. [저장소의 TypeScript SDK](../../packages/mobile-client/src/index.ts)를 쓰는 경우 새 필드의 타입 검사가 필요하면 `ReportInput` 정의를 갱신한다. 리포트 제목은 계속 `name`에 넣는다.

1. 사용자가 승인한 [샷 데이터](../work/report-mapping.md)를 확정한다. `POST /v1/report-jobs`에 [Power-U 필드 예시](mobile.md#power-u-생성-요청-예시)처럼 `request_key`(UUID), 리포트 정보와 `sessions[].shots[]`를 보낸다. [실행 예시](../../scripts/smoke-report.mjs)를 참조한다. 정상 접수는 HTTP 202와 `{"job_id":"…","state":"queued","phase":"report","sent":0,"total":3}`이다. 같은 요청이 이미 있으면 그 작업의 최신 상태가 온다.
2. 응답을 잃으면 `GET /v1/report-jobs/by-key/{key}`로 찾는다. 재전송은 같은 키와 내용으로만 한다. 409는 내용 충돌 또는 별도 진행 작업, 413은 본문 초과다. 422의 `field`는 첫 오류 위치다. 예를 들어 `sessions[0].shots[2].club_speed`는 첫 세션 세 번째 샷의 클럽 속도다. 404는 비활성 또는 본인 작업 없음이다.
3. `queued`, `sending`, `stopping` 동안만 `GET /v1/report-jobs/{id}`로 조회한다. 진행률은 `sent / total`이다. `POST /v1/report-jobs/{id}/stop`은 이미 보낸 요청 결과를 기록한 뒤 멈춘다. `paused`, `auth_required`에서는 유효한 로그인으로 `POST /v1/report-jobs/{id}/resume`을 호출한다. `profile_missing`은 프로필 생성이 필요하다. `failed`와 `unknown`에서는 외부 기록을 확인한다. 재개로 중복 전송하지 않는다.
4. [첨부 지원 앱](mobile.md#파일-전송과-재시도)은 [서울 DEV](../work/028-unified-dev.md#power-u-샷-첨부-배포) 수신함에서 `trial_creation=available`과 `report_media=true`를 모두 확인한다. 사용자가 파일 포함을 선택하면 샷 등록 뒤 `state=files`에서 원본 폰이 파일을 하나씩 보낸다. `partial`이면 기존 작업의 실패분만 재전송하거나 성공한 첨부까지로 완료할 수 있다. 기존 Link DEV 앱은 측정값만 보낸다.
5. `done`에서만 result가 열린다. 완료 카드에는 job_id를 남기고 목록과 개수를 갱신한다. 열 때 본인 작업을 다시 읽어 뷰어에 report_id, url_key, name을 전달한다. 공유 창에는 result.url을 그대로 넘긴다. URL과 키를 로그나 채팅에 남기지 않는다.
