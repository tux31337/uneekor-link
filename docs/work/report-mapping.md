# Power-U 데이터 대조 · 2026-12-23

모바일 hj/new-app-test의 src/data/local-db.ts (LiveRangeShotRow), live-range/recording/recorder.ts, sensor-api/launch-monitor/shot-ingest.ts, features/stats/model/report-club-catalog.ts와 shot-view.ts, 제공 HTML의 업로드 표를 대조했다. 측정값은 12월 23일 대조본이며 아래에 12월 28일 첨부 계약을 추가했다. 실제 사용자 DB 덤프는 제공되지 않았다.

## 공통 필드와 기존 앱

[0.6.0 선수 정보](report-relay.md#power-u-선수-정보)는 리포트 단위로 선택한다. 앱의 [프로필 값](../../../uneekor-mobileapp/src/features/profile/model/profile-fields.ts)과 같은 주손 `user_hand`(L/R), 성별 `user_gender`(M/F/N), 표시할 선수 이름 `user_name`을 사용한다. 샷별 `hand`를 임의로 대표값으로 선택하지 않는다.

[0.5.0 공통 입력](report-relay.md#power-u-공통-입력)은 아래 표의 Power-U 필드로 [세션과 샷](../integration/mobile.md#power-u-생성-요청-예시)을 받는다. 원본 ID 부여와 단위 변환, 세션 구분은 클라이언트에서 한다. [파일 정보](../integration/mobile.md#파일-전송과-재시도)에는 회사의 경로 종류와 필드명을 사용한다. 아래의 모바일 DB 변환과 모델 번호별 매핑은 이전 앱의 호환 기준이다.

## 일괄 입력과 생성

- 계정과 UUID request_key는 Link에서만 사용한다. POST /report 선택값 name은 승인한 리포트 제목이다. 측정값만 보낼 때는 webcam, swingoptix, uid를 생략한다. deviceModelId는 UID로 쓰지 않는다.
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

측정값 전용 입력에서 선택 shot_type은 isPutt로 putting/normal. optix_x/y, lie_angle(문자열), sensor_name은 출처 미확정으로 생략한다. totalSpin, spinAxis, smashFactor, run, faceToPath, apexDistance, 좌표, greenStimp, hand, groundResult, 프레임은 직접 대응 필드가 없다.

## 샷 첨부 매핑

**2026-12-28 로컬 작업본** · [앱의 파일 선택](../../../uneekor-mobileapp/src/features/agent/model/report-media.ts)과 [Link 변환](../../crates/server/src/store/reports/media.rs)은 [회사 API의 허용 필드](../../../uneekor-api/src/oldmyuneekor/report/shot-media.ts)를 따른다. 측정값 입력의 원본 샷 ID로 `shot_ids` 응답에서 보관한 회사 샷 ID를 찾는다. 클럽별 재정렬 후에도 이 연결을 사용한다.

| 장비와 원본 | 앱에서 예약하는 종류 | 회사 샷별 POST와 multipart 필드 |
| --- | --- | --- |
| EYE MINI, Lite, Core · 5010, 4221, 4222, 4211, 4212, 4251 | `impact`, `club00`~`club34` | `images/mini`에 `ballimpact`, `sideview00`~`sideview34` |
| QED, EYE XO, XO2, XR, XO Pro Max · 15, 3, 4110, 4410, 4520 | `impact`, `club00`~`club34` | `images`에 `ballimpact`, `topview00`~`topview34` |
| 샷 폴더의 `left.mp4`, `right.mp4` | `left`, `right` | `videos`에 같은 이름으로 각각 전송 |

- [직결 MINI](../../../uneekor-mobileapp/src/data/live-range/data-bridge/device-image-bridge.tsx)는 `ballimpact.jpg` 한 장과 `image1_0000.jpg`~`image1_0023.jpg` 24장을 받는다. [WS 경로](../../../uneekor-mobileapp/src/data/sensor-api/launch-monitor/shot-frame-files.ts)는 `impact.images`의 가운데 한 장(0부터 `floor(n/2)`)과 `club.images`의 카메라 인덱스를 쓴다. [저장](../../../uneekor-mobileapp/src/data/live-range/recording/recorder.ts) 후 `impactPaths`의 `impact_00.jpg` 한 장과 `clubPaths`의 `club_NN.jpg`를 번호순으로 읽는다. 새 저장과 번호가 확인되는 tar 복구에서 빠진 번호는 건너뛴다. 기존 파일에 이미 사라진 번호는 복원할 수 없다.
- [뷰어 방향](../../../uneekor-mobileapp/src/features/stats/model/report-camera.ts)과 카메라 필드는 따로 정한다. `deviceModelId`가 없고 직결 MINI의 `image_src_path`와 `image_flip`이 함께 있으면 5010을 사용한다. 모델을 모르면 이미지를 제외한다. 왼손·오른손과 화면 반전에 따라 필드를 바꾸거나 원본을 회전하지 않는다. 확인된 모델 번호는 문자열 `sensor_name`으로 보내 뷰어가 MINI, 기존 천장형, XO Pro Max의 표시 방향을 결정한다.
- 앱의 현재 녹화기는 샷별 MP4 원본을 만들지 않는다. 표의 좌우 파일명은 이번에 정한 입력 규칙이다. 촬영 원본이 있을 때만 전송한다. 재생 캐시나 이미지 시퀀스를 영상으로 사용하지 않는다. 새 리포트에 동영상이 예약됐을 때만 `swingoptix=O`를 보낸다.
- 현재 계정의 세션과 샷 전용 경로에서 파일당 5,120,000바이트까지 선택한다. Link는 승인된 지문과 파일 형식을 대조하고 파일 하나를 한 필드로 중계한다. [회사 서비스](../../../uneekor-api/src/oldmyuneekor/report/oldmyuneekor-report.service.ts)는 같은 샷·필드의 기존 항목을 교체한다. `ballimpact`는 한 방향으로만 보낸다. 회사 API 변경은 없었다.
- 기존 MINI Core·XO2 리포트 화면과 코드에서 각각 측면·상단 시점을 대조했다. 실제 타구의 저장 이미지와 회사 뷰어를 짝지은 검수는 [샷 첨부 검증](report-relay.md#샷-첨부-검증)에 남겼다.

## 근거와 확인 요청

- 일반 샷은 physics/simulate.ts의 계산값으로 시작한다. range/shotPoints.ts의 withDeviceDistances는 기기 carry와 apex가 오면 해당 값을 사용한다. total은 기기값 우선이고 없으면 적용된 carry에 음수가 아닌 기존 구름 거리를 더한다. 따라서 세 값 모두 기기 원본만 요구한다면 v12의 deviceCarry/Total/Apex가 없는 행은 별도 정책이 필요하다. 늦게 들어온 기기 패치 전후로 값이 바뀔 수 있다.
- **현재 앱 퍼팅은 접수 불가**다. physics/putt.ts의 buildPuttShotPath는 볼 속도·방향·구른 거리가 주 지표다. carry, apex, launchAngle, backSpin, sideSpin은 상수 0이며 flightTime은 구름 종료 시간이다. ballFlightType과 descentAngle을 만들지 않으며 클럽 지표와 sideCarry도 보장되지 않는다. 완전한 합성 샷으로 PUTTER와 putting 변환만 검증했다. 빈 구질을 straight로 꾸미거나 구름 시간을 체공 시간으로 간주할지 담당자 결정 없이 보정하지 않는다.

- 앱 tests/club-shot-recording.cjs는 기기 carry/apex/total/side 170/26/185/−3, 별도 편차 0, 임팩트 7.7/5.3과 왼손 표시 −7.7을 검사한다. src/data/sample-data.json은 **이미 생성된** DRIVER(0/0), IRON7(3/24) 예시다. 첫 샷 속도 79.17, 캐리 291.58, 편차 −37.43이다. 동일 타구의 양쪽 기록은 없어 단위·부호의 일치까지 입증하지 못했다.
- 뷰어는 hookslice를 pullHook, pushpull과 slicehook을 pushSlice로 읽는다. 역변환은 유일하지 않다. 특히 pull/push + draw/fade 등 뷰어 미지원 조합의 공식 표기와 좌타 기준을 요청한다.
- v10 전 impact/sideCarry, 미지원 클럽 지표, 퍼팅의 스핀·비행·구질 등 null 허용 규칙이 필요하다. 0은 실제 숫자일 때만 허용한다. 일반·혼합·구형·퍼팅의 익명 실측 원본과 같은 타구 VIEW 요청, 일주일·한 달 최대 용량을 요청한다.
- 앱 토큰과 LC/SW 키 조합, 배치 상한, 외부 중복 방지·유실 대조, 부분 노출과 보관 기한은 [중계 계획](report-relay.md)에서 추적한다.
