# Power-U 데이터 대조 · 2026-12-23

모바일 hj/new-app-test의 src/data/local-db.ts (LiveRangeShotRow), live-range/recording/recorder.ts, sensor-api/launch-monitor/shot-ingest.ts, features/stats/model/report-club-catalog.ts와 shot-view.ts, 제공 HTML의 업로드 표를 대조했다. 아래는 데이터 전용 모의 검증 계약이다. 실제 사용자 DB 덤프는 제공되지 않았다.

## 일괄 입력과 생성

- 계정과 UUID request_key는 Link에서만 사용한다. POST /report 선택값 name은 승인한 이름이다. webcam, swingoptix, uid는 촬영 정보와 장비 UID를 확인할 수 없어 생략한다. deviceModelId는 UID로 쓰지 않는다.
- 승인한 원본 세션별 getSessionShots를 createdAt, id 오름차순으로 고정한다. 전체 선택은 퍼팅 포함 해당 세션 전부, 클럽 필터는 listBagShots와 같이 range, 지정 클럽, PUTTER 제외, carry > 0이다. 제안 수와 달라지면 다시 선택한다.
- POST /report/session 필수 11개와 샷 배치의 session_id는 아래와 같다.

| 외부 | 출처와 규칙 |
| --- | --- |
| report_id / session_id | 직전 단계 201에서 받은 문자열. 샷은 session_id와 shots 배열로 배치 |
| client_created_date | startedAt을 승인 시 폰 현지 날짜 YYYY-MM-DD로 고정. 여행 시 원래 시간대 복원 불가 |
| client_session_id | [12월 26일 로컬 변경](report-relay.md#현재-앱과의-차이) 이후 새 작업은 session.id 뒤에 아래 두 자리 클럽 코드를 붙인 숫자 문자열. 같은 클럽이라도 원본이 다르면 분리 |
| name / show / color | 날짜와 클럽명, 1, 앱 세션 팔레트의 # 없는 RGB 6자리 |
| club_type / club / club_name | clubId 기준 종류·전역 순번 문자열·카탈로그명. 표시용 clubName은 전송하지 않음 |
| ball_type / ball_name | DB에 없음. 앱 샘플에 있는 0 PREMIUM 또는 3 MEDIUM을 사용자가 선택한 경우에만 사용. 다른 볼 및 혼합 세션 정책 확인 필요 |

클럽은 DRIVER 0/0, WOOD2–9 1/1–8, HYBRID1–9 2/9–17, IRON1–9 3/18–26, WEDGE_G/P/S/L → GAP/PITCHING/SAND/LOB 4/27–30, WEDGE_46–60 짝수 4/31–38, PUTTER 5/40. 62도는 편집 표에만 있다. WOOD11, WEDGE_A, UNKNOWN, 미지정은 거절한다. 공식 생성 코드표와 웨지 별칭 확인 필요.

## 샷 23개 필수 항목

| 앱 원본 | shots[] | 단위 또는 변환 |
| --- | --- | --- |
| id, 위 그룹 ID, 표시 | client_shot_id, client_session_id, show | 로컬 DB id 문자열, 그룹과 동일, 1 |
| ballSpeed, clubSpeed | ball_speed, club_speed | m/s |
| clubFaceAngle, sideAngle, launchAngle | club_face_angle, side_angle, launch_angle | ° |
| sideSpin, backSpin | side_spin, back_spin | rpm |
| dynamicLoft, attackAngle | dynamic_loft, attack_angle | ° |
| impactPositionX, impactPositionY | impact_x, impact_y | mm, 왼손 화면 반전 전 |
| clubPath, clubLieAngle | club_path, club_lie | ° |
| carry, total, apex | carry_distance, total_distance, apex | m, 최종 저장값. 아래 기기값 적용 순서 참조 |
| sideCarry | side_distance | m, 기기 FLIGHT_DATA. sideTotal, landingX, stopX로 대체하지 않음 |
| descentAngle, flightTime | decent_angle, flight_time | °, 초 |
| ballFlightType | type | 담당자 구질 기준. STRAIGHT, DRAW, FADE, HOOK, SLICE, PULL, PUSH 및 PULL/PUSH × HOOK/DRAW/FADE/SLICE를 소문자로 붙임 |

선택 shot_type은 isPutt로 putting/normal. optix_x/y, lie_angle(문자열), sensor_name은 출처 미확정으로 생략한다. totalSpin, spinAxis, smashFactor, run, faceToPath, apexDistance, 좌표, greenStimp, hand, groundResult, 프레임은 직접 대응 필드가 없다.

## 근거와 확인 요청

- 일반 샷은 physics/simulate.ts의 계산값으로 시작한다. range/shotPoints.ts의 withDeviceDistances는 기기 carry와 apex가 오면 해당 값을 사용한다. total은 기기값 우선이고 없으면 적용된 carry에 음수가 아닌 기존 구름 거리를 더한다. 따라서 세 값 모두 기기 원본만 요구한다면 v12의 deviceCarry/Total/Apex가 없는 행은 별도 정책이 필요하다. 늦게 들어온 기기 패치 전후로 값이 바뀔 수 있다.
- **현재 앱 퍼팅은 접수 불가**다. physics/putt.ts의 buildPuttShotPath는 볼 속도·방향·구른 거리가 주 지표다. carry, apex, launchAngle, backSpin, sideSpin은 상수 0이며 flightTime은 구름 종료 시간이다. ballFlightType과 descentAngle을 만들지 않으며 클럽 지표와 sideCarry도 보장되지 않는다. 완전한 합성 샷으로 PUTTER와 putting 변환만 검증했다. 빈 구질을 straight로 꾸미거나 구름 시간을 체공 시간으로 간주할지 담당자 결정 없이 보정하지 않는다.

- 앱 tests/club-shot-recording.cjs는 기기 carry/apex/total/side 170/26/185/−3, 별도 편차 0, 임팩트 7.7/5.3과 왼손 표시 −7.7을 검사한다. src/data/sample-data.json은 **이미 생성된** DRIVER(0/0), IRON7(3/24) 예시다. 첫 샷 속도 79.17, 캐리 291.58, 편차 −37.43이다. 동일 타구의 양쪽 기록은 없어 단위·부호의 일치까지 입증하지 못했다.
- 뷰어는 hookslice를 pullHook, pushpull과 slicehook을 pushSlice로 읽는다. 역변환은 유일하지 않다. 특히 pull/push + draw/fade 등 뷰어 미지원 조합의 공식 표기와 좌타 기준을 요청한다.
- v10 전 impact/sideCarry, 미지원 클럽 지표, 퍼팅의 스핀·비행·구질 등 null 허용 규칙이 필요하다. 0은 실제 숫자일 때만 허용한다. 일반·혼합·구형·퍼팅의 익명 실측 원본과 같은 타구 VIEW 요청, 일주일·한 달 최대 용량을 요청한다.
- 앱 토큰과 LC/SW 키 조합, 배치 상한, 외부 중복 방지·유실 대조, 부분 노출과 보관 기한은 [중계 계획](report-relay.md)에서 추적한다.
