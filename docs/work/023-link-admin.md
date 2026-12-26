# 023 Link 관리자 페이지

**2026-12-20 21:01 KST · 서울 개발 서버 관리자 웹 배포 완료 · 가상 PC Member 승인·회수는 로컬 검증 완료 · Link 담당**

[원격 제어 기획](../remote-control.md#link-관리자-페이지) · [인계 현황](../handoff.md) · [개발 환경 계획](017-developer-tools.md#작업-순서와-완료-기준)

내부 개발자와 검수자가 **어느 휴대폰에서 어떤 PC에 무엇을 요청했고, 어디까지 진행됐으며, 왜 멈췄는지** 한 화면에서 찾는다. [AIMY 실기](019-launcher-software.md#link-실행-후-런처-화면-전환)에서는 PC와 서버에서 실행 성공을 확인했지만 요청한 휴대폰의 결과 표시까지 확인할 수 없었다. 진단 화면에서는 확인한 사실과 추가로 확인할 지점을 함께 보여 준다.

## 다음 작업 시작점

| 환경 | 사용 가능한 기능 | 다음 확인 |
| --- | --- | --- |
| [서울 개발 서버 관리자 웹](023-admin-web.md#서울-개발용-로그인-정책-배포) | 허용망의 HTTPS `/admin/`에서 실제 `link-shared`의 요청·연결·등록 관계를 조회한다. 일반·조회 관리자는 비밀번호(8~128자), 최고 관리자는 비밀번호와 인증 앱 OTP로 로그인한다. 최초 인증부터 최대 12시간이며 새로고침으로 연장되지 않는다. 최고 관리자가 직원 계정·허용망·감사 이력을 관리한다. | [실계정·접속망·인증서](023-admin-web.md#다음-작업)와 [실제 앱·PC의 R5](023-seoul-admin.md#다음-작업)를 확인한다. 최초 이관과 계정 발급은 반복하지 않는다. |
| [서울 격리 시험](#시험-계정-초기화-서울-격리-배포) | 별도 Linux 묶음·임시 DB·모의 계정에서 계정별 초기화까지 지원한다. 필요할 때만 실행해 [전용 SSH 터널](001-aws-guardrails.md#2026-12-19-서울-배포용-ssh-주소-추가)로 접속한다. | 실제 등록·공개 프록시와 분리한다. |
| [로컬 시험](#로컬-시험-실행) | 선택·전체 초기화와 가상 PC의 v4 명령, 장애 재현, [Member 승인·회수](#가상-pc-member-승인과-회수)를 검증했다. | 시험 키와 별도 DB를 사용한다. 아래 초기화 설계와 `/attempts?after=` 예시는 이 환경에 해당한다. |
| [Windows Agent 배포 시험](023-agent-deployments.md) | 별도 카탈로그와 담당자 키로 DEV 게시·QA 승격·중지·복귀·자동 롤백을 격리 검증했다. | [서울 DEV 실기](023-agent-release.md#서울-dev-복귀-검수)는 기존 PC 한 대가 대상이다. [019 현장 검수본](019-qa-prep.md)은 유지한다. |

서울 개발 서버의 요청 진단에서는 실제 PC를 강제로 단절하거나 접속을 차단할 수 없다. 12월 21일부터 일반·최고 관리자는 [개발자 등록 관리](023-developer-reset.md)와 [DEV Agent 배포](023-agent-release.md#관리자-운용)를 사용할 수 있다. 12월 26일에는 최고 관리자용 [회사 권한 정책](026-permissions.md#서울-dev-배포와-복구)을 배포했다. [조회 API](023-seoul-admin.md#조회-api)와 [관리자 인증·변경 API](023-admin-web.md#관리-api)를 구분한다.

### Member 해제 설계

**2026-12-19 결정** · [기존 앱의 신청 처리](../../crates/server/src/store/shared.rs)처럼 승인된 공유 권한 회수와 대기 신청 취소를 구분한다. [미리보기](#member-한-명의-해제-영향-미리보기)에서 선택한 PC 등록 ID·신청 ID·승인 상태를 준비할 때부터 대조한다. 같은 ID가 승인돼도 대기 취소를 권한 회수로 바꾸지 않는다. 철회·거절·회수 후 재신청하면 새 ID로 다시 선택한다.

- **권한과 확인** · 공유 PC 모의 시험의 임시 DB에서만 별도 Member 변경 키를 사용한다. 사유와 최신 영향을 확인하고 신청 ID의 마지막 8자리를 입력한다. PC와 신청별로 가장 최근의 확인 한 건만 해당 변경자가 60초 안에 한 번 쓸 수 있다.
- **재검사** · PC 등록과 설치 자격, Owner, 대상과 나머지 구성원의 신청 ID·계정·승인 상태, 대상 계정의 휴대폰 ID와 다른 PC 관계를 대조한다. 명령과 요청 키는 해당 계정이 이 PC 등록에서 사용한 건만 센다. 신청별로 구분할 수 없어 대기 신청도 이전 권한의 기록을 포함한다. 진행 중이거나 허가 후 결과가 미확인인 명령이 있으면 준비와 실행을 막는다. 확인 후 건수가 달라지면 결과가 복구돼도 다시 확인한다.
- **보존과 복구** · 신청 한 행과 성공 이력을 같은 트랜잭션에서 처리한다. 실패하면 관계와 구독 상태를 유지한다. 커밋 후에만 Owner와 대상 계정에 변경을 알린다. PC 등록·QR·Agent 세션·다른 구성원·휴대폰·명령과 요청 키는 유지한다. 응답 유실 시 작업 ID와 현재 관계를 대조한다. 다시 공유하려면 새 QR 신청과 Owner 승인을 거친다.

### 휴대폰 자격 해제 설계

**2026-12-19 결정** · [미리보기](#휴대폰-한-대의-영향-미리보기)에서 다른 등록 휴대폰이 한 대 이상 남아야 한다. 모의 발송 설정만으로 해당 계정이 이메일을 받을 수 있는지 확인할 수 없으므로 관리자에게 마지막 단말 해제를 허용하지 않는다. 마지막 단말의 변경과 해제한 휴대폰의 재등록은 앱에서 인증 이메일 OTP를 확인하는 [기존 절차](018-unlink.md#3차-구현과-검증)를 따른다.

- **권한과 확인** · 모의 OTP를 켠 임시 DB에서만 휴대폰 전용 변경 키를 발급한다. 조회 키나 PC 등록 변경 키로는 해제할 수 없다. 사유와 최신 영향을 확인한 뒤 휴대폰 별칭을 입력한다. 단말마다 가장 최근의 확인만 60초 동안 한 번 유효하다.
- **재검사** · 같은 이름의 휴대폰도 등록마다 새 ID를 받는다. 대상·계정·남는 등록 ID와 PC별 권한·신청 ID, 계정별 명령과 요청 키 건수를 대조한다. 단말별 명령 귀속을 보장할 수 없으므로 계정에 진행 중이거나 허가 후 결과가 미확인인 명령이 있으면 준비와 실행을 막는다.
- **보존과 복구** · 단말 하나와 성공 이력을 같은 트랜잭션에서 처리한 뒤 해당 자격에 연결된 QR 신청과 PC 해제 확인을 폐기한다. PC 등록과 권한, 다른 휴대폰, 계정, 명령·요청 키는 보존한다. 저장 실패 시 기존 자격을 유지한다. 응답이 끊기면 작업 ID와 현재 등록을 대조한다.

### PC 등록 초기화 설계

**2026-12-19 결정** · [018의 등록 해제](../../crates/server/src/store/shared.rs)와 같은 단위로 격리 PC 한 대를 처리한다. 기본은 조회 전용이다. 별도 변경 키로 사유를 선택하고 최신 영향을 확인한 뒤 60초 안에 한 번만 실행한다. PC별로 마지막 확인만 유효하다. 일반 미리보기는 실행 권한이나 확인 ID를 발급하지 않는다.

- **재검사** · 등록 ID, 설치 자격, Owner, 신청별 ID·계정·승인 여부, QR과 Agent 세션, 보존 건수를 대조한다. 새 연결이나 QR이 생겼다가 사라진 경우도 다시 확인한다. 진행 중이거나 허가 후 결과가 불명확한 명령이 있으면 준비와 실행을 차단한다.
- **저장과 복구** · 변경자 별칭, 대상, 시각, 사유와 성공 기록을 등록 해제와 같은 트랜잭션에 저장한다. 저장 실패 시 QR·세션·권한을 유지한다. 결과를 받지 못하면 작업 이력과 현재 등록을 확인한다. 성공한 변경은 새 QR로 다시 등록한다. 기존 백업을 덮어쓰지 않는다.
- **범위** · 초기화는 임시 DB와 시험 계정으로만 검증한다. [서울 격리 시험](#시험-계정-초기화-서울-격리-배포)과 [실제 개발 서버 관리자 웹](023-admin-web.md#다음-작업)은 별도 환경이다.

### 1차 구현과 실행 범위

- [공유 PC 모의 시험](../../scripts/account-qr/shared-pc.mjs)의 `--admin`과 `--admin-preview`는 별도 관리 리스너를 켠다. 전자는 검증 후 종료하고 후자는 같은 이름의 PC 두 대와 세 계정이 있는 시점에 멈춘다. [모의 OTP 시험](../../scripts/account-qr/controllers.mjs)에서 `--controllers --admin-preview`는 같은 계정에 휴대폰 두 대를 등록한 뒤 멈춘다. Enter로 종료하면 임시 폴더를 정리한다.
- [이벤트 수집](../../crates/server/src/admin.rs)은 로컬 시험에서 `LINK_ADMIN_PORT`가 지정되고 서버와 계정 API가 루프백인 `shared-pc`에서 켜진다. 서울 웹은 [별도 모드](023-admin-web.md#현재-설정과-진단-경로)를 쓴다. 시험 도구가 임시 `LINK_SERVER_DB`, 무작위 포트와 별도의 32바이트 난수 키 파일 `LINK_ADMIN_TOKEN_FILE`을 준비한다. 재기동할 때 같은 파일을 사용한다. 계정, 단말 등록 ID, PC 이름은 시험 키로 만든 서로 다른 별칭으로 표시한다. 요청 이력에는 검증한 단말만 연결한다.
- [조회 API](../../crates/server/src/admin/read.rs)와 [화면](../../crates/server/src/admin/index.html)은 별도 `127.0.0.1` 리스너에서 제공한다. 데이터 요청은 `Authorization: LinkAdmin <임시 키>`로 인증한다. 공개 프록시와 앱·Agent API는 그대로다. 키를 URL이나 브라우저 영구 저장소에 넣지 않는다.
- 임시 DB 옆의 `.diagnostics` SQLite에는 최대 1,024건을 대기시키는 별도 기록 스레드가 쓴다. 쓰기 실패와 포화는 누락으로 표시한다. 비정상 종료 시 아직 쓰지 못한 기록은 유실될 수 있다. 현재 권한으로 과거 요청자를 채우지 않는다. 수집 시작 이전 명령은 최근 100건까지 요약만 표시한다.

설치본·서울 서비스·실제 등록과 [월요일 검수본](019-qa-prep.md#검수본과-확인-결과)은 유지한다. 공개 API와 v4~v7 프레임도 유지한다. 기본 관리자 화면은 읽기 전용이다. [PC 등록 초기화](#pc-한-대의-등록-초기화), [휴대폰 해제](#시험-휴대폰-한-대의-자격-해제), [Member 해제](#시험-pc의-member-한-명-해제), [계정 초기화](#시험-계정-한-개의-link-등록-초기화)는 각각 별도 옵션과 키로 연다.

## 로컬 시험 실행

[기본 준비와 조회](../../README.md#로컬-관리자-페이지) 후 임시 DB에서만 실행한다. 서울의 [개발자 등록 관리](023-developer-reset.md)와 [SSH 격리 묶음](../../scripts/account-qr/admin-trial.md)은 각각 대상과 키가 다르다.

**가상 PC**는 `node scripts/smoke-account.mjs --virtual-pc --admin-preview`로 시작한다. 시험 키로 로그인해 [QR 발급·신청·승인](#3차-가상-pc-등록과-열기) → [창 제어](#가상-pc-v4-창-제어와-상태-조회) → [잠금·점유](#가상-pc-잠금과-점유) → [장비 해제](#가상-pc-장비-해제와-재연결) → [응답 지연](#가상-pc-응답-지연) → [Member 승인·회수](#가상-pc-member-승인과-회수) 순으로 확인한다. 같은 요청 키로 재전송하면 기존 ID와 결과가 유지돼야 한다.

**초기화**는 `node scripts/smoke-account.mjs` 뒤에 한 행의 인자를 붙인다. 기본 조회 키로는 영향만 볼 수 있다. 화면 없이 검증할 때는 `--admin-preview`를 `--admin`으로 바꾼다.

| 대상 | 시험 인자 | 최종 확인에 입력할 값 |
| --- | --- | --- |
| [PC](#pc-한-대의-등록-초기화) | `--shared-pc --admin-preview --allow-reset --game-start` | 등록 ID 끝 8자리 |
| [Member](#시험-pc의-member-한-명-해제) | `--shared-pc --admin-preview --allow-member-reset --game-start` | 신청 ID 끝 8자리 |
| [휴대폰](#시험-휴대폰-한-대의-자격-해제) | `--controllers --admin-preview --allow-phone-reset` | 휴대폰 별칭 전체 |
| [계정](#시험-계정-한-개의-link-등록-초기화) | `--controllers --admin-preview --allow-account-reset` | 계정 별칭 전체 |
| [전체](#전체-격리-시험-초기화) | `--controllers --admin-preview --allow-trial-reset` | 시험 별칭 전체 |

대상별 변경 키로 로그인해 영향과 사유를 확인하고 60초 안에 확정한다. 진행 중이거나 시작 허가 후 결과가 불명확한 명령이 있으면 먼저 확인한다. 응답이 끊기면 **초기화 이력**에서 작업 ID를 대조하고 자동 재실행하지 않는다.

**2026-12-24 · 독립 실행 확인** · [관리자 시험 묶음](../../scripts/account-qr/package-admin.py)의 입력 33개만 복사하면 [공용 진입점](../../scripts/smoke-account.mjs)이 빠진 025 모듈을 불러와 시작에 실패했다. `--shared-wpf --game-download-engine`에서만 해당 모듈을 읽도록 수정했다. 같은 33개와 12월 23일의 로컬 Debug 서버, Node 24.22.1에서 `--virtual-pc --admin`으로 v4, 재접속·재전송, Member 승인·회수와 초기화 검사를 통과했다. 기존 Windows·Linux 배포 묶음을 교체하지 않았다.

## 화면과 개발 순서

| 차수 | 화면 | 사용자가 할 수 있는 일 |
| --- | --- | --- |
| 1차 | Commands · Logs | 최근 요청을 실시간으로 확인하고 거절·실패·만료·미확인을 구분한다. 요청별 단계와 소요 시간, 원인 코드, 다음 점검 항목을 보고 진단 요약을 복사하거나 내려받는다. |
| 1차 | Devices · Accounts | PC 상세에서 Owner·승인된 Member·대기 신청과 계정별 등록 휴대폰을 확인한다. 단말 상세에서는 해당 계정이 접근 가능한 PC와 실제 요청 이력을 찾는다. |
| 2차 | Database | PC·단말·Member·계정별 Link 등록 초기화의 영향 범위를 검토하고 변경 결과와 관리자 작업 이력을 확인한다. 전체 초기화는 격리된 시험 환경에서만 제공한다. |
| 3차 | [Dashboard · System](#3차-서버-상태와-오류-추이) | 환경별 접속 PC 수, 오류 추이, 서버 상태·버전과 인증서 만료를 확인한다. Agent와 앱의 빌드 버전은 보고된 값만 표시한다. |
| 3차 | 시험 도구 | 격리된 대상에 허용된 명령을 보내고 [가상 PC](017-developer-tools.md#가상-pc-시험-범위)에서 잠금·점유·지연·망 단절을 재현한다. 모의 결과가 실기 기록과 섞이지 않아야 한다. |

### 1차 화면 동작

- **첫 화면** · 상단에 환경, 읽기 전용 여부, 마지막 갱신 시각과 수집 상태를 고정한다. 최근 요청부터 보여 주고 시각 범위, PC, 계정·단말 별칭, 동작, 상태, 오류 코드, 요청·명령 ID로 찾는다. 상태 조회를 숨기는 필터와 자동 갱신 일시 정지를 제공한다. 초기 로딩, 결과 없음, 접근 거부, 수집 중단을 구분한다.
- **목록과 상세** · 한 행은 HTTP 요청 한 번이다. 같은 명령에 연결된 재전송과 연속 탭은 상세에서 함께 보여 준다. 행을 선택하면 필터와 위치를 유지한 채 단계별 시각, 이전 단계와의 간격, 마지막 확인 지점, 최종 결과와 다음 행동을 표시한다. 서버 시각은 KST로 표시하고 UTC 원시 시각을 대조할 수 있게 한다. PC 관찰 시각과 서버 시각을 빼서 지연을 계산하지 않는다.
- **PC와 계정** · 같은 이름의 PC는 등록 ID로 구분한다. 현재 연결, 마지막 통신, Agent 협상 버전, 유효한 런처·장비 상태를 표시한다. 등록 관계와 특정 명령을 보낸 단말은 구분한다. 현재 권한으로 과거 요청자를 추정하지 않는다. 오래된 표본과 수집하지 않는 항목은 미확인으로 둔다.
- **공유** · 복사와 다운로드는 같은 허용 필드로 만든다. 환경, 시각, 명령 별칭, 단계와 결과 코드만 포함한다. 계정·단말 정보와 원문 로그는 제외한다.

**명령 상세 화면 예시**

| 요청 | 관찰된 흐름 | 화면에 표시할 원인과 다음 행동 |
| --- | --- | --- |
| A · `aimy.start` | 접수 → Agent 수신 → 시작 허가 → 결과 저장 `succeeded / aimy_running` | PC에서 AIMY 실행 확인. 휴대폰 표시와 런처 웹 전환은 미확인. 같은 명령 ID로 단말 결과를 대조한다. |
| B · `launcher.open` | HTTP 409 `device_offline` · 명령 생성 전 거절 | PC 연결이 없어 전달되지 않음. Agent 연결과 대상 PC를 확인한다. |
| C · `aimy.start` | HTTP 409 `conditions_changed` | 유효한 실행 조건을 확인할 수 없음. 제품을 다시 조회한다. 추가 근거 없이 장비 분리나 사용권 만료로 단정하지 않는다. |
| D · `launcher.open` | 허가 후 단절 → `unknown / interrupted` → 재접속 후 결과 저장 | 단절 당시 실행 여부 미확인. 같은 명령의 복구 결과를 이어 붙이고 재실행을 유도하지 않는다. |

## 1차 설계

### 서버 기록 지점

현재 [명령 저장소](../../crates/server/src/store.rs)는 `commands.data`의 상태를 갱신하고 `granted_ms`와 `request_keys`를 유지한다. 이 구조만으로 접수 전 거절이나 지나간 모든 단계를 복원할 수 없다. 기존 명령은 확인 가능한 요약만 보여 주고 새 이벤트 수집 시작 시점을 표시한다.

| 위치 | 기록할 사실 | 구분할 사항 |
| --- | --- | --- |
| [HTTP 진입점](../../crates/server/src/main.rs)과 [요청 제한](../../crates/server/src/limits.rs) | `POST /v1/commands` 진입 시 서버가 시도별 `attempt_id`를 발급한다. HTTP 상태, 허용된 오류 코드와 거절 지점을 남긴다. | 요청 제한, JSON 추출, 인증보다 바깥에서 시작한다. 인증 전에는 신원·PC·요청 본문을 기록하지 않는다. 서버 기록이 없으면 도달 여부 미확인이다. |
| [권한 확인](../../crates/server/src/first_pc.rs), `Hub::submit`, `Store::accept` | 인증된 요청의 동작과 대상, 버전, 접수 결과와 `command_id`를 연결한다. | 신규 접수, 같은 키의 기존 결과 반환, 다른 키로 진행 중 명령에 합류, 충돌·거절을 구분한다. 요청 키 원문은 진단 기록에 복제하지 않는다. |
| [Agent 소켓](../../crates/server/src/sockets.rs)과 `verify_start` | Offer 전송 결과, Received 수신, 재인가 결과, 허가 저장, Start 전송 결과, Started·Finished 수신, 결과 저장과 ResultAck 전송 결과를 각각 남긴다. | 큐 등록, 소켓 전송, 상대 수신을 구분한다. `delivered`는 허가 저장이다. 허가 저장 후 전송에 실패해도 PC에서 실행되지 않았다고 단정할 수 없다. |
| `Store::record`, `recover_commands`, `finish` | 상태 변경이 확정된 뒤 만료·단절·관찰 기한 초과, 늦게 도착한 결과와 중복 보고를 구분한다. | 같은 명령 ID에서 `unknown` 이후 확인된 결과까지 유지한다. 저장 실패나 롤백은 완료로 표시하지 않는다. |
| [공유 PC](../../crates/server/src/store/shared.rs), [단말](../../crates/server/src/store/controllers.rs), 현재 세션 | 등록·권한과 접속 상태를 읽기 전용으로 조합한다. | 조회로 단말 최종 사용 시각이나 연결 상태가 갱신되지 않게 한다. [제품별 판정](../../crates/server/src/software.rs)은 기존 단건 조회 범위에 둔다. |

**관찰 한계** · 서버에서 보낸 구독 메시지만으로 모바일 수신이나 화면 표시를 확인할 수 없다. Agent의 결과만으로 런처 웹 화면 전환도 확인할 수 없다. 1차에서는 해당 단계를 미확인으로 표시한다.

**후속 연동** · 모바일 담당은 앱의 전송 시도·결과 수신·화면 표시를, Link 담당은 WPF의 웹 알림 전송과 런처 웹의 화면 전환을 각각 확인한다. 접수 전에는 앱과 서버가 대조할 시도 ID, 접수 후에는 명령 ID로 연결하는 방식을 협의한다. 앱에서 망이 끊긴 경우와 서버에서 거절한 경우, 결과를 수신하고도 표시하지 못한 경우를 구분하는 것이 목표다.

### 저장과 접근

- **기록 단위** · 진단 이벤트에 증가하는 순번, 서버 기록 시각, 단계, 확인된 경우에만 시도 ID·명령 ID·PC 등록 ID·계정 및 단말 별칭·동작·프로토콜·HTTP 상태·결과 코드를 둔다. 명령 생성 전에는 명령 ID를 비워 둔다. 재시작 후 결과는 명령 ID로 연결한다.
- **격리** · 로컬 시험에서는 임시 진단용 SQLite 파일과 크기가 제한된 큐를 사용한다. 진단 기록을 기다리며 Hub 잠금을 유지하지 않는다. 기록 실패·누락은 화면에서 알리고 명령 접수, 허가 저장, 실행 기한과 복구 판정을 바꾸지 않는다. 시험 종료 시 임시 기록을 폐기한다. 서울 개발 서버는 [진단 보관 기준](023-seoul-admin.md#진단과-접근-기록-보관)에 따라 진단 기록을 7일·256 MiB 기준으로 정리하고 관리자 접근 기록은 30일간 보관한다.
- **비공개 조회** · 기본 비활성으로 두고 명시적으로 켠 별도 루프백 리스너에서만 관리 화면을 제공한다. 로컬 시험용 관리자 자격을 따로 확인한다. 일반 앱·Agent 자격으로는 조회할 수 없다. [서울 공개 경로](../../deploy/shared/routes.caddy)와 공개 문서에는 추가하지 않는다.
- **조회 계약** · [화면](../../crates/server/src/admin/admin.js)은 `GET /attempts?after=0`에서 `attempts`, 이전 명령 `previous`, 마지막 이벤트 순번 `cursor`를 받는다. 2초마다 `after`에 마지막 순번을 보내며 재연결 시에도 이어 받는다. 서버 재기동이나 누락 후 `reset`이면 목록을 교체한다. `dropped`는 이번 프로세스의 누락 건수, `gaps`는 기록된 누락 구간 수다. `GET /attempts/{id}`와 `GET /commands/{id}/events`는 같은 명령의 `events`를 순서대로 돌려준다. `GET /devices`, `GET /accounts`는 현재 등록을 반환한다. 인증 실패는 401, 수집 DB 조회 불가는 503이며 응답은 캐시하지 않는다.
- **정보 보호** · 허용 필드만 기록한다. 로그인·PC·단말 자격과 해시, QR·OTP, 요청 헤더·본문, 원문 계정·연락처, 설치 경로·일련번호, 제품별 사용권과 사유 목록을 수집하지 않는다. 공용 관리자 인증, 조회·변경 권한 분리와 접근 이력 정책은 공용 연결 전에 확정한다.

## 1차 검증표

| ID | 시험 상황 | 통과 기준 | 결과 |
| --- | --- | --- | --- |
| R1 | 정상 실행과 재전송 | 요청·명령·실행 횟수, 연속 탭과 키 충돌 | 통과. [모의 시험](../../scripts/account-qr/admin.mjs)에서 `launcher.open` 신규 202, 같은 키 202, 오프라인 새 키 409로 요청 3건·명령 1건·시작 1회. 마지막 요청의 명령 ID는 null. `joined`와 `request_key_conflict`도 확인했다. |
| R2 | 접수 전 거절 | 형식·인증·권한·오프라인·제품 조건·요청 한도 | 통과. 400·422·401·403·409·429에 새 명령 ID가 없었다. 인증 전 기록에는 PC·신원·동작이 없었다. |
| R3 | 단절과 복구 | 허가 전 실패·만료, 허가 후 미확인과 재보고 | 통과. 재인가 거절 시 허가 없음. v7 GameDay 허가 후 재기동에서 같은 ID로 `unknown` → `recovered` → `duplicate`를 확인했다. [저장소 시험](../../crates/server/src/admin/tests.rs)에서 시작 기한과 관찰 기한을 구분했다. |
| R4 | 화면과 등록 관계 | 같은 이름의 PC, Owner·Member·대기자, 회수·재등록 | 통과. PC 2대·계정 3개와 단말을 대조했다. 조회 전후 통신·최종 사용 시각이 같았다. 해제 롤백에는 단절 기록이 없고 재등록에는 새 PC ID가 부여됐다. |
| R5 | 진단 화면 사용 | 필터, 상세, 갱신, 연결 복구, 빈 결과, 누락 | 통과. [Chromium 시험](../../scripts/account-qr/admin-browser.mjs)에서 동작·ID·코드 검색, 정지·재개, 브라우저 오프라인 복구와 누락 응답 표시를 확인했다. 요약 복사와 다운로드가 일치했다. |
| R6 | 접근·정보 보호 | 별도 인증과 허용 필드 | 통과. 기본 비활성, 앱·Agent 자격 401, 로컬 공개 경로 404, 관리 POST 405. 시험용 자격·요청 키·QR·원문 계정·제품 목록을 DB와 응답, 화면·내보내기에서 검사했다. |
| R7 | 회귀와 원복 | 진단 저장 실패·포화 시에도 명령 보존 | 통과. 임시 진단 DB에 쓰기 실패를 일으켜 누락과 목록 재조회를 확인했다. 같은 키로 결과를 복원했고 관리자 비활성 재기동 후에도 유지됐다. 큐 포화·종료는 Rust 단위 시험에서 확인했다. |

[검증 가이드](../../.agents/skills/link-conventions/references/testing.md)와 [공유 PC 로컬 준비](../legacy.md#pc-공유-로컬-검증)를 따른다. 브라우저 시험을 포함하려면 설치된 Chromium과 버전이 맞는 `playwright-core` 패키지 디렉터리의 절대 경로를 `LINK_ADMIN_BROWSER`로 지정한다. 생략하면 관리자 API와 모의 시험만 진행한다.

```powershell
cargo fmt --all -- --check
cargo test --workspace --locked
cargo build --workspace --locked
node scripts/smoke.mjs
node scripts/smoke-account.mjs --shared-pc
node scripts/smoke-account.mjs --shared-pc --game-start
node scripts/smoke-account.mjs --shared-pc --admin
node scripts/smoke-account.mjs --shared-pc --admin --game-start
node scripts/smoke-account.mjs --shared-pc --admin --allow-reset
node scripts/smoke-account.mjs --shared-pc --admin --allow-reset --game-start
node scripts/smoke-account.mjs --shared-pc --admin --allow-member-reset
node scripts/smoke-account.mjs --shared-pc --admin --allow-member-reset --game-start
node scripts/smoke-account.mjs --controllers
node scripts/smoke-account.mjs --controllers --auto-setup
node scripts/smoke-account.mjs --controllers --admin
node scripts/smoke-account.mjs --controllers --admin --allow-phone-reset
node scripts/smoke-account.mjs --controllers --admin --allow-account-reset
node scripts/smoke-account.mjs --controllers --admin --allow-trial-reset
node scripts/smoke-account.mjs --virtual-pc --admin
npm test --prefix scripts/api-docs
```

## 2차 등록 초기화

[018 해제와 재등록](018-unlink.md#2차-owner의-pc-등록-해제)과 [서울 등록 초기화 기록](019-launcher-software.md#서울-v7-재기동과-등록-초기화)을 기준으로 한다. 화면은 대상 선택 → 영향 미리보기 → 변경 권한과 최신 상태 재검사 → 확인 → 결과와 작업 이력 순서로 진행한다.

| 대상 | 미리 보여 줄 영향과 보존 범위 |
| --- | --- |
| PC 한 대 | 해당 등록의 Owner 연결·Member·대기 신청·QR과 세션에 미칠 영향. 설치 자격과 다른 PC의 등록은 유지한다. |
| 휴대폰 한 대 | 폐기할 단말 자격과 제어할 수 없게 되는 PC. 계정의 소유권과 다른 단말은 유지한다. 마지막 단말은 재등록 경로를 확인한다. |
| Member 한 명 | 선택한 PC의 해당 신청 또는 공유 권한만 해제한다. |
| 계정 한 개 | 해당 계정의 Link 단말, 소유 PC와 관련 구성원, 다른 PC의 참여 관계를 각각 나열한다. 회사 계정과 제품 사용권은 유지한다. |
| 전체 시험 환경 | 지정된 격리 시험의 임시 등록과 연결만 초기화한다. 공용 환경에는 전체 초기화를 제공하지 않는다. |

진행 중이거나 허가 후 결과가 불명확한 명령이 있으면 영향을 먼저 확인한다. 대상이나 영향 범위가 바뀌면 기존 확인을 무효화한다. 변경자·시각·사유·대상 별칭·결과를 남기고 명령과 요청 키를 보존한다. 격리 DB에서 트랜잭션 실패 시 원상 유지, 성공 후 기존 자격 차단, 타 계정 보존과 재등록을 확인한다. 과거 백업으로 현재 권한을 덮어쓰지 않는다.

### PC 한 대의 영향 미리보기

[PC 상세](../../crates/server/src/admin/admin.js)의 **등록 초기화 영향 보기**는 전체 등록 ID에 고정된다. 조회 시각은 KST로 표시한다. 창이 열려 있으면 목록과 함께 갱신하며, 갱신 정지 중에도 **다시 조회**할 수 있다. 등록이 사라지거나 조회가 실패하면 이전 결과를 지운다. 응답의 등록 ID가 다르거나 창을 닫은 뒤 도착한 결과는 표시하지 않는다.

- **조회** · [관리 리스너](../../crates/server/src/admin/read.rs)에서만 `GET /devices/{id}/reset-preview`에 `Authorization: LinkAdmin <임시 키>`를 보낸다. [공유 QR](../../crates/server/src/shared_pc.rs)과 Agent 세션을 확인할 때 읽기 전용 SQLite의 첫 조회로 같은 시점의 등록을 고정한다. 설치 자격이 일치하는 현재 등록만 허용한다. 이후 Hub 잠금을 풀고 같은 트랜잭션에서 구성원과 [보존 기록](../../crates/server/src/store/shared.rs)을 읽는다. 진단 수집이 시작되기 전의 명령도 집계한다.
- **영향** · Owner 연결, 승인된 Member 권한과 대기 신청이 해제된다. 유효한 공유 QR은 무효화되고 해당 Agent 세션은 종료된다. 실제 조회는 QR, 세션, 휴대폰 최종 사용 시각과 앱의 기존 해제 확인을 변경하지 않는다.
- **보존** · 현재 등록 ID에 연결된 명령과 요청 키를 각각 센다. 키 원문은 반환하지 않는다. 설치 자격, 계정·휴대폰과 다른 PC 등록은 유지된다. 해제 뒤에는 이전 명령이 서버에 남아도 앱에서 조회할 수 없고 재등록하면 새 ID를 받는다.
- **확인이 필요한 명령** · `review_commands`에 진행 중인 `accepted`·`delivered`·`running`과 허가 시각이 있는 `unknown`을 명령 ID, 동작, 상태, 결과 코드로 표시한다. 허가 전 해제 시 실패 또는 만료된다. 허가 후 해제 시 PC 실행을 취소할 수 없고 진행 중인 명령의 결과는 미확인으로 바뀐다. 같은 ID의 결과가 복구되면 다음 조회에서 경고가 사라진다.

예를 들어 `GET /devices/11111111-1111-4111-8111-111111111111/reset-preview`의 200 응답은 다음과 같다. 모두 예시 값이다.

```json
{
  "device_id": "11111111-1111-4111-8111-111111111111",
  "name": "PC-0123456789",
  "at_ms": 1797606000000,
  "owner": "A-0123456789",
  "members": [
    { "application_id": "22222222-2222-4222-8222-222222222222", "account": "A-1111111111", "role": "member" },
    { "application_id": "33333333-3333-4333-8333-333333333333", "account": "A-2222222222", "role": "pending" }
  ],
  "qr_active": true,
  "agent_session": true,
  "preserved": { "commands": 16, "request_keys": 18 },
  "review_commands": []
}
```

잘못된 UUID는 400, 인증 실패는 401, 미등록·해제된 ID는 404, 변경 요청은 405, DB 조회 실패는 503이다. 503이면 같은 ID로 재조회한다. 404이면 현재 PC 목록에서 등록을 다시 확인한다. 캐시와 공개 프록시 경로는 사용하지 않는다. 앱·Agent의 v4~v7 계약은 유지한다.

### 2차 미리보기 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| [등록 관계와 보존 건수](../../scripts/account-qr/admin.mjs) | 같은 이름의 두 PC 중 한 대에 Owner·승인 Member·대기자 각 1명, 유효한 QR과 세션이 있었다. 게임 실행 포함 시 명령 16건·키 18건, 미포함 시 7건·8건으로 임시 DB와 일치했다. 다른 PC는 각각 0건이었다. |
| [허가와 복구](../../scripts/account-qr/shared-pc.mjs) | 접수와 허가 저장을 구분했다. v7 재기동 후 미확인 GameDay 명령이 같은 ID로 복구되자 경고가 사라졌다. Rust에서 진행 중 명령과 이전 미확인 명령이 공존하는 경우, 만료된 QR도 확인했다. |
| [기존 앱의 해제와 재등록](../../scripts/account-qr/shared-pc.mjs) | 관리자 조회 후에도 앱의 확인 ID가 유효했다. 커밋 실패 후 QR·세션·관계가 유지됐다. 같은 확인으로 해제한 뒤 이전 ID는 404, 이전 명령과 요청 키 건수는 그대로였고 새 등록의 이력은 0건이었다. |
| [화면과 보호](../../scripts/account-qr/admin-browser.mjs) | Chromium 1440px·390px에서 표시와 재조회를 확인했다. 응답을 바꿔 ID 불일치·미확인 경고·404·503 후 자동 복구를 확인했다. 실제 관리 경로에서 앱·Agent 자격은 401, POST·DELETE는 405, 공개 프록시는 404였다. |

### PC 한 대의 등록 초기화

[실행 방법](#로컬-시험-실행) · [관리자 인증](../../crates/server/src/admin.rs) · [준비와 실행](../../crates/server/src/admin/reset.rs) · [등록과 이력 저장](../../crates/server/src/store/shared.rs)

**권한** · `--admin` 또는 `--admin-preview` 바로 뒤의 `--allow-reset` 옵션이 있을 때만 [모의 시험](../../scripts/smoke-account.mjs)이 조회 키와 다른 32바이트 난수 키를 `LINK_ADMIN_RESET_TOKEN_FILE`로 지정한다. 서버는 루프백과 모의 계정 조건 외에 시스템 임시 폴더의 `uneekor-link-smoke-*/link.sqlite3` 경로를 확인한다. 관리 포트에서 두 키 중 하나를 `Authorization: LinkAdmin <키>`로 보낸다. 조회 키는 이력을 포함한 조회만 허용한다. 변경 키는 조회와 아래 두 POST를 허용한다. `GET /devices`의 `can_reset`은 로그인한 키의 권한이다. 앱·Agent 자격은 사용할 수 없다.

**확인** · 관리 화면에서 사유를 고르면 서버가 최신 영향을 다시 읽는다. 이 시점부터 대화상자는 해당 내용을 고정하고 ID 마지막 8자리를 입력받는다. 서버는 PC마다 최신 확인 한 건만 메모리에 유지한다. 변경자, 등록 ID, 사유에 묶인 확인은 발급 후 60초가 지나거나 서버가 재시작하면 만료된다. 일반 미리보기나 앱의 Owner 해제 확인과 서로 대체할 수 없다.

| 관리 경로 | JSON 요청 예시 | 성공 응답 예시와 처리 |
| --- | --- | --- |
| `POST /devices/{id}/reset/prepare` | `{"reason":"reregister"}` | 200 · `{"confirmation_id":"22222222-2222-4222-8222-222222222222","expires_in":60,"actor":"Admin-1234567890","reason":"reregister","preview":{…}}`. `preview`는 [영향 미리보기](#pc-한-대의-영향-미리보기)와 같은 형식이다. 사유는 재등록 시험 `reregister`, 소유자 변경 시험 `owner_change`, 시험 종료 후 정리 `test_cleanup` 중 하나다. |
| `POST /devices/{id}/reset` | `{"confirmation_id":"22222222-2222-4222-8222-222222222222"}` | 200 · `{"operation_id":"22222222-2222-4222-8222-222222222222","device_id":"11111111-1111-4111-8111-111111111111","result":"removed"}`. 일치한 확인은 실패해도 다시 사용하지 않는다. |
| `GET /resets` | 본문 없음 | 200 · `{"resets":[]}`. PC·휴대폰·Member 작업을 합쳐 최신 100건을 반환한다. 공통 필드는 `operation_id`, `at_ms`, 변경 키 별칭 `actor`, `reason`, `result`다. PC 작업은 `device_id`와 PC 별칭 `name`, 휴대폰 작업은 단말·계정 별칭 `phone`과 `account`를 포함한다. Member 작업은 PC 필드에 `application_id`, `account`, 확인 당시의 `role`을 추가한다. |

**실행** · Hub 잠금과 SQLite 쓰기 트랜잭션 안에서 [재검사 기준](#pc-등록-초기화-설계)을 적용한다. 진행 중이거나 허가 이후 결과가 불명확한 명령은 관리자 화면에서 강제로 해제할 수 없다. 등록을 해제하고 같은 임시 DB의 `admin_resets`에 성공(`removed`)을 저장한 뒤에만 기존 QR과 세션, 앱의 확인을 폐기하고 Owner·Member·대기자에게 변경을 알린다. 기기 설치 자격과 명령·요청 키는 유지한다. 이력에는 자유 입력, 키 원문, QR, 원문 계정을 저장하지 않는다. 비동기 진단 큐와 분리하며 시험 종료 시 임시 DB와 함께 폐기한다.

**거부와 복구** · 잘못된 UUID·사유·본문은 400, 인증 실패는 401, 조회 키로 변경 시 403, 비활성 변경 경로나 준비할 등록이 없으면 404다. 준비 시 `409 review_commands`이면 같은 명령 ID의 결과를 확인한다. 실행 시 `409 registration_changed`이면 새로 조회한다. 유효한 확인이 있었지만 재검사에 실패하면 `changed`를 남긴다. 잘못된 ID와 재전송은 새 이력을 만들지 않는다. `503 reset_failed`이면 등록 변경을 롤백하며 DB에 쓸 수 있는 경우 `failed`를 별도로 남긴다. 응답을 잃으면 확인 ID와 같은 작업 ID로 **초기화 이력**을 조회하고 PC 목록을 대조한다. 성공한 해제는 새 QR로 다시 등록한다.

### 2차 실행 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| 권한·재검사 | [관리자 API](../../scripts/account-qr/admin.mjs)에서 기본 변경 경로 404, 조회 키 403, 앱·Agent 자격 401을 확인했다. 다른 등록 ID, 새 QR·세션과 교체된 확인을 거부했다. [서버 테스트](../../crates/server/src/admin/reset.rs)에서 확인 만료, 변경자 불일치, 같은 계정의 신청 교체·승인, 실행 중·허가 후 미확인, 새 명령의 결과가 이미 복구된 경우를 대조했다. |
| 원자성·보존 | [저장소 시험](../../crates/server/src/store/shared.rs)에서 성공 이력 쓰기를 실패시켰다. [공유 PC 시험](../../scripts/account-qr/shared-pc.mjs)에서 커밋 실패 시 QR·세션·신청·등록을 유지했다. 성공 시 구독 3개 갱신, 소켓 종료, 구 ID 차단, 같은 이름의 다른 PC와 기존 명령·키 유지, 새 ID 재등록과 서버 재시작 후 이력을 확인했다. |
| 화면·응답 유실 | [Chromium](../../scripts/account-qr/admin-browser.mjs)에서 조회 키에 변경 버튼이 없었다. 390px 화면에서 변경 키로 사유 선택, 잘못된 입력 차단과 재조회를 확인했다. 실제 시험 DB의 성공 응답만 끊고 추가 실행 없이 같은 작업 ID의 성공을 찾았다. |

### 휴대폰 한 대의 영향 미리보기

[계정과 휴대폰 → 해제 영향 보기](#로컬-시험-실행)에서 휴대폰 한 대의 Link 제어 자격을 해제할 때의 영향을 확인한다. 미리보기는 **조회 전용**이다. PC 변경 키로는 휴대폰 자격을 폐기하거나 확인 ID를 받을 수 없다.

- **제어와 조회** · 선택한 휴대폰에서는 Owner 또는 승인된 Member로 제어하던 PC에 명령을 보낼 수 없게 된다. 같은 계정으로 로그인하면 PC 목록은 볼 수 있다. 계정의 소유권, 승인된 공유 권한, 대기 신청과 다른 등록 휴대폰은 유지된다. 대기 신청은 현재 제어 가능한 PC 수에서 제외한다.
- **재등록** · [단말 저장소](../../crates/server/src/store/controllers.rs)는 마지막 휴대폰이 사라져도 `controller_accounts`를 유지한다. QR만으로 첫 단말 등록을 반복할 수 없다. [기존 앱 절차](018-unlink.md#3차-구현과-검증)에서 같은 계정으로 로그인하고 인증 이메일로 OTP를 받아 `register`를 완료해야 한다. `remaining_phones`가 비어 있으면 재등록 전까지 해당 계정으로 PC를 제어할 수 없다. `otp_configured`는 모의 발송 설정 여부다. 관리자 조회는 메일을 보내거나 계정 API를 호출하지 않는다. 실제 계정별 `otp_available`은 앱의 [단말 조회](../../crates/server/src/controllers.rs)에서 확인한다.
- **명령 귀속** · [저장소](../../crates/server/src/store/shared.rs)의 요청 키에는 계정이 기록된다. `account_history`는 해제된 PC의 기록까지 포함해 계정 전체의 서로 다른 명령 수와 요청 키 수를 각각 센다. 확인할 명령은 PC 미리보기와 같은 상태 기준을 쓰고 PC 등록 ID를 추가한다. 이 휴대폰에서 시작한 명령인지는 요청 이력의 단말 별칭으로 별도 확인한다. 시작 허가 전에는 최초 요청 단말의 자격을 다시 검사하며, 이미 허가한 실행은 자격 해제로 취소되지 않는다.

[관리 리스너](../../crates/server/src/admin/read.rs)에서 `GET /accounts`의 단말 별칭으로 `GET /phones/P-0123456789/reset-preview`를 호출한다. 인증은 `Authorization: LinkAdmin <임시 키>`다. 한 번의 읽기 전용 트랜잭션으로 현재 단말, 같은 계정의 다른 단말과 PC 관계, 보존 기록을 읽는다. 다음은 200 응답 예시다.

```json
{
  "phone": "P-0123456789",
  "account": "A-0123456789",
  "at_ms": 1797606000000,
  "devices": [
    { "device_id": "11111111-1111-4111-8111-111111111111", "name": "PC-0123456789", "role": "owner" }
  ],
  "pending": [],
  "remaining_phones": [],
  "otp_configured": false,
  "account_history": { "commands": 3, "request_keys": 4, "review_commands": [] }
}
```

별칭 형식 오류는 400, 인증 실패는 401, 미등록·교체·해제 또는 같은 별칭이 여러 건이면 404, POST·DELETE는 405, 저장소 조회 실패는 503이다. 캐시하지 않는다. 404이면 계정 목록을 다시 확인하고 503이면 같은 단말로 재조회한다. [화면](../../crates/server/src/admin/admin.js)은 계정과 단말을 함께 대조하고 불일치나 조회 실패 시 이전 내용을 지운다. 자동 갱신을 멈춘 동안에도 직접 조회할 수 있다. 공개 API와 앱·Agent의 v4~v7 계약은 유지한다.

### 휴대폰 미리보기 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| [대상과 보존 범위](../../scripts/account-qr/admin.mjs) | 같은 이름의 PC 두 대에 각각 Owner와 승인 Member인 계정, 대기 신청 한 건만 있는 계정을 구분했다. 조회 전후 휴대폰 최종 사용 시각과 PC 상태가 같았다. 앱·Agent 자격은 401, 공개 경로와 휴대폰 변경 경로는 404였다. |
| [계정별 명령](../../crates/server/src/store/shared.rs) | 같은 PC를 쓰는 두 계정의 명령을 구분했다. 합류한 요청 키 두 개는 명령 한 건으로 집계됐다. 시작 허가 후 미확인 명령은 같은 ID의 결과가 복구되자 경고에서 빠졌다. |
| [마지막 단말과 추가 등록](../../scripts/account-qr/controllers.mjs) | 서버에 모의 OTP를 설정해도 이메일 인증 전에는 앱에서 사용할 수 없었다. 기존 앱 경로에서 교체·해제한 별칭은 404였고 마지막 단말 해제 후 QR 재등록은 거부됐다. OTP 재등록과 같은 이름의 두 번째 휴대폰 추가 후 양쪽 미리보기에서 나머지 한 대씩만 표시됐다. 두 자격과 다른 계정의 단말은 유지됐다. |
| [화면](../../scripts/account-qr/admin-browser.mjs) | Chromium 1440px·390px에서 마지막 단말, 승인 대기와 변경 키의 읽기 전용 표시를 확인했다. 응답을 바꿔 복수 단말, 계정·단말 불일치, 404·503 후 재조회를 확인했다. |

### 시험 휴대폰 한 대의 자격 해제

[실행 방법](#로컬-시험-실행) · [권한과 복구 결정](#휴대폰-자격-해제-설계) · [관리자 API](../../crates/server/src/admin/reset.rs) · [단말과 이력 저장](../../crates/server/src/store/phone_reset.rs)

`--controllers --admin` 또는 `--controllers --admin-preview` 뒤에 `--allow-phone-reset`을 붙이면 [시험 도구](../../scripts/smoke-account.mjs)가 휴대폰 해제 전용 32바이트 난수 키 파일을 `LINK_ADMIN_PHONE_RESET_TOKEN_FILE`로 지정한다. [관리 리스너](../../crates/server/src/admin.rs)는 루프백 모의 계정·임시 DB 조건에 더해 모의 OTP 설정과 조회·PC 변경 키와의 중복 여부를 검사한다. 관리 포트에 `Authorization: LinkAdmin <휴대폰 해제 키>`로 요청한다. `GET /accounts`의 `can_reset_phone`은 해당 키의 권한이다. 마지막 휴대폰과 계정에 확인할 명령이 있는 경우는 권한이 있어도 해제할 수 없다.

| 관리 경로 | JSON 요청 예시 | 성공 응답 예시와 처리 |
| --- | --- | --- |
| `POST /phones/{phone}/reset/prepare` | `{"reason":"reregister"}` | 200 · `{"confirmation_id":"22222222-2222-4222-8222-222222222222","expires_in":60,"actor":"Admin-1234567890","reason":"reregister","preview":{…}}`. `preview`는 [미리보기](#휴대폰-한-대의-영향-미리보기)와 같다. 사유는 재등록 시험 `reregister`와 시험 종료 후 정리 `test_cleanup`만 허용한다. |
| `POST /phones/{phone}/reset` | `{"confirmation_id":"22222222-2222-4222-8222-222222222222"}` | 200 · `{"operation_id":"22222222-2222-4222-8222-222222222222","phone":"P-0123456789","result":"removed"}`. 같은 확인으로 다시 실행하지 않는다. |

**재검사와 이력** · 화면은 준비 응답의 계정·단말 별칭을 확인하고 최신 영향을 고정한다. 서버는 변경자와 단말에 묶인 확인을 한 번 소비한다. 재시작하면 만료된다. 쓰기 트랜잭션에서 별칭을 다시 찾아 등록 ID와 [재검사 항목](#휴대폰-자격-해제-설계)을 대조한다. 성공 시 `controllers` 한 행을 삭제하고 `admin_phone_resets`에 별칭과 작업 결과를 저장한다. 커밋 후 해당 단말의 진행 중인 QR 등록과 PC 해제 확인을 취소하고 계정 구독을 갱신한다. 이미 저장된 공유 신청과 PC 등록·Agent 세션은 유지한다.

**거부와 복구** · 별칭·사유·본문 오류는 400, 인증 실패는 401, 조회 또는 PC 변경 키는 403, 비활성 경로나 준비할 등록이 없으면 404다. 준비 시 `409 last_phone`이면 앱의 이메일 OTP 절차를 사용한다. `409 review_commands`이면 계정의 명령 결과를 먼저 확인한다. 실행 시 `409 registration_changed`이면 등록과 권한을 다시 조회한다. 재검사 불일치는 `changed`로 남기고 틀린 확인 ID나 재전송은 기록을 추가하지 않는다. 저장 오류는 `503 reset_failed`이며 등록을 유지한다. 실행 실패 이력 `failed`는 DB에 쓸 수 있을 때 남긴다. 응답이 끊기면 확인 ID와 같은 작업 ID로 `GET /resets`와 `GET /accounts`를 대조한다. 성공한 해제는 모의 OTP로 새 자격을 등록한다. 앱과 Agent의 v4~v7 계약 및 공개 프록시는 유지한다.

### 휴대폰 해제 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| 권한 분리 | OTP 설정 누락, 키 중복, 시험용 DB 이름 불일치 시 기동을 거부했다. 두 변경 경로를 함께 켜도 다른 대상의 키와 조회 키는 403이었다. 일반 공유 PC 시험의 휴대폰 변경 경로와 공개 프록시는 404였다. |
| [확인과 재검사](../../crates/server/src/admin/reset.rs) | 확인 만료와 변경자 불일치, 두 대의 동시 해제 시도, 대기 신청 재접수·승인, 계정 명령 접수·실행 중·허가 후 미확인과 결과 복구 후 이전 확인의 거부를 검증했다. 소유권과 승인 권한, 대기 신청 ID는 유지됐다. |
| [해제와 재등록](../../scripts/account-qr/admin-phone.mjs) | 모의 OTP로 등록한 두 대 중 한 대를 같은 이름으로 교체하자 양쪽의 이전 확인이 무효화됐다. 성공 이력 저장 실패 후 기존 자격과 QR 신청이 유지됐다. 성공 후 QR 신청이 사라지고 구독이 갱신됐다. 이전 자격으로 같은 키를 재전송하면 403, 남은 단말에서는 같은 명령 결과가 반환됐다. 다른 계정의 Member 권한과 단말은 유지됐다. 재시작 후 이력, OTP 재등록과 관리자 비활성 상태의 구 자격 차단도 확인했다. |
| [화면](../../scripts/account-qr/admin-browser.mjs) | Chromium 1440px·390px에서 PC 변경 차단, 응답 대상 불일치, 잘못된 별칭 입력 차단, 해제 완료와 작업 ID로 이력 조회, 마지막 휴대폰 해제 차단을 확인했다. |

### Member 한 명의 해제 영향 미리보기

[PC → 현재 등록 관계](#로컬-시험-실행)에서 승인된 Member 또는 승인 대기 중인 계정 옆의 **해제 영향 보기**를 누른다. Owner에게는 이 버튼이 없다. 신청 ID로 PC 목록을 검색할 수 있다. PC 등록 변경 키와 휴대폰 해제 키로도 이 화면은 **읽기 전용**이다.

- **승인된 Member** · 해당 계정의 모든 휴대폰에서 선택한 PC의 제어 권한과 기존 명령 조회 권한을 잃는다. 시작 허가 전에 권한을 회수하면 해당 권한으로 보낸 명령은 시작할 수 없다. 이미 허가한 실행은 취소되지 않는다.
- **승인 대기** · 신청 한 건만 취소된다. 아직 제어 권한은 없다. 같은 신청이 승인되면 [화면](../../crates/server/src/admin/admin.js)은 상태 변경을 알리고 승인 후의 영향을 표시한다. 철회·회수 후 새로 신청하면 이전 ID로 조회할 수 없다.
- **보존 범위** · PC 등록과 Owner, 나머지 구성원·신청은 유지된다. 해당 계정의 등록 휴대폰 별칭, 다른 PC의 Owner·Member 권한과 대기 신청을 구분한다. [명령과 요청 키](../../crates/server/src/store/shared.rs)는 선택한 PC 등록과 신청 계정 양쪽에 해당하는 기록을 센다. 요청 키에 신청 ID는 저장되지 않아 이전 권한으로 보낸 명령도 포함될 수 있다. 진행 중이거나 허가 후 결과가 미확인인 명령은 `review_commands`에 한 번씩 표시한다.

[관리 리스너](../../crates/server/src/admin/read.rs)의 `GET /devices` 응답에서 `device_id`와 `members[].application_id`를 선택한다. 신청 ID는 앱의 `access[].id`와 같다. `Authorization: LinkAdmin <임시 키>`로 `GET /devices/{id}/members/{application_id}/reset-preview`를 호출한다. 한 번의 읽기 전용 트랜잭션에서 두 ID에 맞는 현재 신청과 보존 범위를 확인한다. 다음은 위 [PC 예시](#pc-한-대의-영향-미리보기)의 승인된 Member를 선택한 200 응답 예시다.

```json
{
  "at_ms": 1797606000000,
  "device_id": "11111111-1111-4111-8111-111111111111",
  "name": "PC-0123456789",
  "owner": "A-0123456789",
  "application_id": "22222222-2222-4222-8222-222222222222",
  "account": "A-1111111111",
  "role": "member",
  "remaining_members": [
    { "application_id": "33333333-3333-4333-8333-333333333333", "account": "A-2222222222", "role": "pending" }
  ],
  "phones": ["P-0123456789"],
  "devices": [
    { "device_id": "44444444-4444-4444-8444-444444444444", "name": "PC-0123456789", "role": "owner" }
  ],
  "pending": [],
  "preserved": { "commands": 6, "request_keys": 7 },
  "review_commands": []
}
```

잘못된 UUID는 400, 인증 실패는 401, 다른 PC의 신청이나 사라진 신청·등록은 404, 미리보기 변경 요청은 405, DB 조회 실패는 503이다. 404이면 PC 목록을 갱신하고, 503이면 같은 두 ID로 다시 조회한다. 조회 실패 또는 PC·Owner·신청·계정 불일치 시 이전 결과를 지운다. 미리보기는 확인 ID를 발급하지 않는다. 캐시, 공개 프록시, 앱과 Agent의 v4~v7 계약은 그대로다.

### Member 미리보기 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| [신청과 유지 범위](../../scripts/account-qr/admin.mjs) | 같은 이름의 PC 두 대 중 한 대의 Owner이자 다른 한 대의 승인 Member인 계정과 대기 신청만 있는 계정을 대조했다. 두 신청 ID와 승인 상태가 앱 구독과 일치했다. 조회 전후 PC 상태와 휴대폰 최종 사용 시각, 변경 이력이 같았다. |
| [기존 앱 동작과 대조](../../scripts/account-qr/shared-pc.mjs) | 앱에서 대기 신청을 철회하거나 공유 PC에서 나간 뒤 Owner·남은 신청, 해당 계정의 다른 PC 권한과 휴대폰을 미리보기와 대조했다. 승인 시 ID는 유지됐다. 거절·회수·철회 후 재신청, 잘못된 PC와 등록 해제 후에 이전 대상은 404였다. |
| [명령과 보존 건수](../../crates/server/src/store/shared.rs) | 명령 한 건에 합류한 키 두 건을 구분했다. 다른 계정과 다른 PC의 명령은 제외했고 허가 후 미확인 명령은 같은 ID의 결과가 복구되면 경고에서 빠졌다. |
| [접근과 화면](../../scripts/account-qr/admin-browser.mjs) | 앱·Agent 자격은 401, POST·DELETE는 405, 공개 경로와 비활성 Member 변경 경로는 404였다. Chromium 1440px·390px에서 신청 ID 검색, 두 상태의 영향과 읽기 전용 표시를 확인했다. 응답을 바꿔 승인 상태 갱신, 복수 휴대폰과 다른 PC의 대기 신청, 대상 불일치, 404·503 후 재조회를 확인했다. |

### 시험 PC의 Member 한 명 해제

[실행 방법](#로컬-시험-실행) · [실행 조건](#member-해제-설계) · [확인과 실행](../../crates/server/src/admin/reset/member.rs) · [신청과 이력 저장](../../crates/server/src/store/member_reset.rs)

`--shared-pc --admin` 또는 `--shared-pc --admin-preview` 뒤에 `--allow-member-reset`을 붙이면 [모의 시험](../../scripts/smoke-account.mjs)이 Member 해제 전용 32바이트 난수 키 파일을 `LINK_ADMIN_MEMBER_RESET_TOKEN_FILE`로 지정한다. [관리 리스너](../../crates/server/src/admin.rs)는 루프백 모의 계정, 임시 DB 경로와 키 중복 여부를 검사한다. `Authorization: LinkAdmin <시험 Member 해제 키>`로 요청하면 `GET /devices`의 `can_reset_member`가 참이다. PC 등록 변경과 휴대폰 해제 권한은 각각 별도다.

| 관리 경로 | JSON 요청 예시 | 성공 응답 예시와 처리 |
| --- | --- | --- |
| `POST /devices/{id}/members/{application_id}/reset/prepare` | `{"role":"pending","reason":"reapply"}` | 200 · `{"confirmation_id":"33333333-3333-4333-8333-333333333333","expires_in":60,"actor":"Admin-1234567890","reason":"reapply","preview":{…}}`. `preview`는 [미리보기](#member-한-명의-해제-영향-미리보기)와 같은 형식이다. 선택한 상태는 `pending` 또는 `member`, 사유는 공유 재신청 시험 `reapply` 또는 시험 종료 후 정리 `test_cleanup`이다. |
| `POST /devices/{id}/members/{application_id}/reset` | `{"confirmation_id":"33333333-3333-4333-8333-333333333333"}` | 200 · `{"operation_id":"33333333-3333-4333-8333-333333333333","device_id":"11111111-1111-4111-8111-111111111111","application_id":"22222222-2222-4222-8222-222222222222","role":"pending","result":"removed"}`. 이 예시는 대기 신청 한 건을 취소했다. |

**확인과 저장** · [화면](../../crates/server/src/admin/admin.js)에서 선택한 상태와 응답이 다르면 실행 버튼을 숨긴다. 최종 확인에서는 최신 영향을 고정한다. 서버 재시작 시 모든 확인이 만료된다. 서버는 일치하는 확인을 한 번 소비한 뒤 Hub 잠금과 SQLite 쓰기 트랜잭션 안에서 [실행 조건](#member-해제-설계)을 다시 확인한다. `members` 한 행 삭제와 `admin_member_resets`의 성공 기록이 모두 확정되면 해당 PC의 기존 등록 해제 확인을 무효화하고 양쪽 계정의 구독을 갱신한다. QR·Agent 세션은 유지한다.

**거부와 복구** · UUID·상태 값·사유·본문 오류는 400, 인증 실패는 401, 다른 관리자 키는 403, 비활성 경로나 준비 대상이 없으면 404다. 준비 시 `409 review_commands`이면 명령 결과를 먼저 확인한다. 승인 상태 불일치·만료·재전송·실행 시 영향 변경은 `409 registration_changed`다. 목록을 갱신하고 다시 선택한다. 유효한 확인의 재검사 불일치는 `changed`로 남기며 잘못된 확인과 재전송에는 이력을 추가하지 않는다. 저장 오류는 `503 reset_failed`로 돌려주고 DB에 쓸 수 있으면 `failed`를 남긴다. 응답을 잃으면 같은 작업 ID로 `GET /resets`와 `GET /devices`를 대조한다. 앱·Agent의 v4~v7 계약과 공개 프록시는 유지한다.

### Member 해제 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| 권한 분리 | 조회·PC·휴대폰 키와 중복된 Member 키, 시험 DB 이름 불일치 시 기동을 거부했다. 세 변경 경로를 함께 켠 상태에서 조회 키와 다른 대상의 키는 403, 개별 시험에서 앱·Agent 자격은 401, 공개 경로는 404였다. |
| [신청과 명령 재검사](../../crates/server/src/admin/reset/member.rs) | 확인 만료·변경자 불일치, 동일 ID 승인, 재신청, 다른 구성원·타 PC 신청·휴대폰 변경 시 실행을 거부했다. 대기자도 이전 권한의 허가 후 미확인 명령이 복구되기 전에는 해제할 수 없었다. 다른 계정이나 다른 PC의 진행 중 명령은 차단 사유에서 제외했다. |
| [저장과 구독](../../scripts/account-qr/admin-member.mjs) | 성공 이력 쓰기와 커밋을 각각 실패시켰을 때 권한과 신청이 유지됐다. 성공 시 Owner와 대상 계정에 변경이 반영됐다. 남은 PC·휴대폰·구성원과 QR·세션·명령·요청 키는 유지됐다. 회수 직후 명령 조회·재전송은 404였고 서버 재시작 후 새 신청을 승인하면 같은 키로 기존 명령 ID를 받았다. |
| [화면과 응답 유실](../../scripts/account-qr/admin-browser.mjs) | Chromium 1440px에서 대기 신청 취소, 390px에서 공유 권한 회수를 확인했다. 상태·신청 ID가 다른 응답과 잘못된 입력을 차단했다. 권한 회수 성공 응답만 끊고 추가 실행 없이 작업 ID와 원래 상태를 이력에서 확인했다. |

### 계정 한 개의 Link 등록 초기화 영향 미리보기

[계정과 휴대폰 → Link 등록 초기화 영향 보기](#로컬-시험-실행)에서 계정 별칭을 기준으로 조회한다. 모든 키에서 **읽기 전용**이다. 회사 계정, 제품 사용권, PC 설치 자격과 다른 계정의 휴대폰은 유지한다. 확인 ID를 발급하거나 등록을 변경하지 않는다.

- **등록 관계** · `phones`는 현재 휴대폰 별칭 목록이다. 마지막 단말을 해제한 계정도 조회할 수 있다. `owned`는 소유 PC별 등록 ID, 해제될 공유 권한과 대기 신청, 공유 QR과 Agent 세션 유무를 표시한다. 다른 소유자의 PC는 해당 계정의 승인된 공유 권한(`shared`)과 대기 신청(`pending`)만 표시한다. 같은 이름의 PC는 등록 ID로, 재신청은 신청 ID로 구분한다.
- **보존 기록** · [저장소](../../crates/server/src/store/shared.rs)는 요청 키의 계정과 현재 유효한 소유 PC 등록 ID로 범위를 정한다. `account_history`는 이전 등록·공유 권한에서 보낸 요청까지 포함한다. `other_history`는 현재 소유 PC에서 다른 계정이 요청한 기록이다. PC 등록이 사라지면 해당 PC의 다른 계정 기록은 집계에서 빠진다. `preserved`는 두 범위의 합계다. 명령 ID별로 묶어 명령은 한 번씩, 합류한 요청 키는 각각 센다. 같은 키를 재전송해도 건수는 늘지 않는다.
- **확인할 명령** · 두 범위의 `review_commands`에는 진행 중이거나 시작 허가 후 결과가 미확인인 명령의 PC 등록 ID, 명령 ID, 동작, 상태, 결과 코드를 담는다. 현재 멤버십으로 과거 요청자를 추정하지 않는다. 결과가 복구되면 경고에서 빠지고 보존 건수는 유지된다.

[관리 리스너](../../crates/server/src/admin/read.rs)에서 `GET /accounts`의 계정 별칭으로 `GET /accounts/A-0123456789/reset-preview`를 호출한다. 인증은 `Authorization: LinkAdmin <임시 키>`다. Hub 잠금 안에서 읽기 전용 SQLite 트랜잭션의 첫 조회와 QR·세션 상태를 맞춘다. 잠금을 푼 뒤 같은 시점의 별칭과 관계, 명령을 읽는다. 다음은 200 응답 예시다.

```json
{
  "at_ms": 1797606000000,
  "account": "A-0123456789",
  "phones": ["P-0123456789"],
  "owned": [{
    "device_id": "11111111-1111-4111-8111-111111111111",
    "name": "PC-0123456789",
    "members": [
      { "application_id": "22222222-2222-4222-8222-222222222222", "account": "A-1111111111", "role": "member" },
      { "application_id": "33333333-3333-4333-8333-333333333333", "account": "A-2222222222", "role": "pending" }
    ],
    "qr_active": true,
    "agent_session": true
  }],
  "shared": [{
    "device_id": "44444444-4444-4444-8444-444444444444",
    "name": "PC-0123456789",
    "owner": "A-1111111111",
    "application_id": "55555555-5555-4555-8555-555555555555"
  }],
  "pending": [],
  "account_history": { "commands": 1, "request_keys": 1, "review_commands": [] },
  "other_history": { "commands": 6, "request_keys": 7, "review_commands": [] },
  "preserved": { "commands": 7, "request_keys": 8 }
}
```

별칭 형식 오류는 400, 인증 실패는 401, 누락·중복 별칭은 404, POST·DELETE는 405, DB 조회 실패는 503이다. [화면](../../crates/server/src/admin/admin.js)은 응답 계정이 다르거나 조회가 실패하면 이전 결과를 지운다. 404이면 목록에서 다시 선택한다. 503이면 자동 갱신을 기다리거나 **다시 조회**한다. 응답을 캐시하지 않는다. 공개 프록시와 앱·Agent의 v4~v7 계약은 그대로다.

### 계정 미리보기 검증표

| 확인 항목 | 격리 시험 결과 |
| --- | --- |
| [등록과 신청](../../scripts/account-qr/admin.mjs) | 같은 이름의 PC 두 대와 세 계정의 소유·공유·대기를 구분했다. PC별 조회와 신청 ID, 공유 QR·세션이 일치했다. 조회 전후 휴대폰 최종 사용 시각, PC 상태와 작업 이력이 유지됐다. |
| [보존 건수](../../crates/server/src/store/shared.rs) | 본인과 다른 계정이 보낸 명령에 각각 여러 키가 합류해도 중복 집계하지 않았다. 소유 PC의 명령과 요청 키는 기본 시험 7건·8건, 게임 실행 포함 시험 16건·18건으로 임시 DB와 일치했다. |
| [권한 변경과 결과 복구](../../scripts/account-qr/shared-pc.mjs) | Member가 보낸 명령은 본인의 요청과 Owner의 다른 계정 요청에 각각 한 번 표시됐다. 신청이 교체돼도 이전 명령이 유지됐다. 미확인 GameDay 명령은 복구 후 경고에서 빠졌다. PC 재등록 후 새 소유자와 이전 소유자의 기록을 구분했다. |
| [등록 단말](../../scripts/account-qr/controllers.mjs) | 앱에서 마지막 단말을 해제한 뒤 PC와 이력을 조회했다. 모의 OTP로 같은 이름의 두 대를 등록한 뒤 새 별칭 두 개를 확인했다. 단말 ID와 자격, 요청 키 원문은 표시하지 않았다. |
| [접근과 화면](../../scripts/account-qr/admin-browser.mjs) | 앱·Agent 자격은 401, 공개 경로와 계정 변경 경로는 404였다. Chromium 1440px·390px에서 본인·다른 계정의 영향, 응답 불일치, 미확인 경고와 404·503 후 재조회를 확인했다. |

### 시험 계정 한 개의 Link 등록 초기화

**2026-12-19 결정** · [기존 휴대폰 등록](018-unlink.md#3차-휴대폰-해제와-교체)과 마찬가지로 마지막 단말 해제 뒤에도 계정 이력을 남긴다. 모의 OTP 발송기를 사용하며 등록 또는 교체를 실제로 완료한 확인 기록이 남아 있는 시험 계정만 허용한다. 이 조건은 공용 계정의 이메일 수신을 보장하지 않는다.

- **권한** · [시험 도구](../../scripts/smoke-account.mjs)의 `--controllers --admin-preview --allow-account-reset`으로 만든 일회용 DB에서 `LINK_ADMIN_ACCOUNT_RESET_TOKEN_FILE`의 전용 키를 사용한다. 계정 키에만 `GET /accounts`의 `can_reset_account`가 참이다. 계정 키로 조회한 미리보기의 `blocked`는 실행 가능하면 null, 차단 시 `empty_account`, `otp_pending`, `otp_required`, `review_commands` 중 하나다. 발송 중인 OTP도 포함한다.
- **확인** · [관리 리스너](../../crates/server/src/admin/reset/account.rs)의 `POST /accounts/{alias}/reset/prepare`에 `{"reason":"reregister"}` 또는 `{"reason":"test_cleanup"}`를 보낸다. 200 응답의 `preview`, `actor`, `reason`을 대조하고 별칭 전체를 입력한다. 60초 안에 같은 키로 `POST /accounts/{alias}/reset`에 `{"confirmation_id":"<발급받은 UUID>"}`를 보낸다. 계정마다 최근 한 건만 유효하며 저장 실패 후에도 재사용할 수 없다.
- **재검사** · [저장소](../../crates/server/src/store/account_reset.rs)에서 계정 별칭을 다시 해석한다. 휴대폰 ID, 소유 PC와 설치 자격·구성원, 타 PC 신청 ID와 승인 상태, 두 범위의 명령·요청 키 건수와 미해결 명령을 원자적으로 대조한다. 새 Agent 연결 또는 공유 QR 발급 시 기존 확인을 무효화한다. 사라진 QR·세션도 검사한다.
- **저장과 복구** · 휴대폰 전부, 소유 PC 등록과 구성원, 타 PC에서 본인 관계만 성공 이력과 함께 저장한다. 커밋 후 소유 PC 세션과 QR, 대상자가 신청한 QR 등록과 PC 해제 확인을 폐기하고 관련 계정의 구독을 갱신한다. 다른 계정의 단말과 나머지 PC, 설치 자격·계정 이력·OTP 제한과 영수증·명령·요청 키는 유지한다. 재등록은 모의 이메일 OTP → 휴대폰 자격 → 새 QR → PC 승인 순이다.
- **응답** · 성공은 200과 `operation_id`·`account`·`result=removed`다. 잘못된 입력은 400, 인증 실패는 401, 읽기 키로 변경하면 403, 미설정 경로·없는 대상은 404다. 실행 제한·확인 만료·상태 변경은 409, 저장 실패는 503이다. 응답 유실 시 자동 재실행 없이 `GET /resets`의 작업 ID, 계정 별칭, 단말·PC·참여 관계 수와 현재 등록을 대조한다.

[모의 통합 시험](../../scripts/account-qr/admin-account.mjs)에서 진행 중인 인증과 QR 변경, 중복 확인을 막았다. 이력 쓰기와 지연 외래 키 검사 실패를 각각 유도해 단말·PC·공유 관계와 진행 중인 QR 신청이 유지됐다. 성공 시 Owner와 Member의 구독이 갱신됐다. 재기동 뒤 기존 단말과 QR만으로는 등록하지 못했고 OTP 인증과 새 QR로 같은 설치에 새 등록 ID가 발급됐다. [Chromium](../../scripts/account-qr/admin-browser.mjs)에서 1440px·390px, 잘못된 별칭, 성공 응답 유실과 작업 이력 조회를 확인했다.

### 전체 격리 시험 초기화

**2026-12-19 결정** · 같은 서버에서 재등록 전후의 요청과 결과를 비교하는 기능이다. 시험 도구를 종료하면 임시 DB·키까지 사라지므로 이력을 대조하려면 실행 중에 **초기화 이력 → 전체 시험 초기화 영향 보기**를 사용한다. [실행 안내](../../scripts/account-qr/admin-trial.md#전체-격리-시험-초기화)를 따른다.

| 단계 | 동작 |
| --- | --- |
| 기동 | `--controllers --admin-preview --allow-trial-reset`으로 일회용 DB, 루프백 모의 계정·메일과 전용 키(`LINK_ADMIN_TRIAL_RESET_TOKEN_FILE`)를 준비한다. 키를 설정한 시험의 관리 리스너에만 세 경로가 생긴다. 앱의 공개 경로와 v4~v7 계약은 그대로다. |
| 미리보기 | `GET /accounts`의 `trial`은 시험별 별칭이며 전용 키로만 `can_reset_trial`이 참이다. 조회 키도 `GET /trial/reset-preview`로 계정·단말, PC별 Owner·공유 권한·신청, QR·PC 승인 대기·해제 확인·Agent 연결 수와 보존할 명령·요청 키, 미해결 명령을 읽을 수 있다. |
| 차단 | 해제할 등록·QR이 없는 경우 `empty_trial`, 모의 OTP 등록·교체 완료 기록이 없는 대상 계정이 있으면 `otp_required`다. 발송 중을 포함한 인증 대기는 `otp_pending`, 진행 중이거나 시작 허가 후 결과가 미확인인 명령은 `review_commands`다. |
| 최종 확인 | [관리 리스너](../../crates/server/src/admin/reset/trial.rs)에 `POST /trial/reset/prepare`와 `{"trial":"<시험 별칭>","reason":"test_cleanup"}`을 보낸다. 재등록 시험은 `reregister`를 사용한다. 최신 영향과 변경자·사유를 확인하고 시험 별칭 전체를 입력한다. 60초 안에 같은 키로 `POST /trial/reset`과 `{"trial":"<시험 별칭>","confirmation_id":"<발급된 UUID>"}`를 보낸다. 가장 최근 한 건만 한 번 사용할 수 있다. |
| 저장 | [저장소](../../crates/server/src/store/trial_reset.rs)에서 단말 ID, PC 설치와 등록, 신청 ID와 승인 상태, 인증·명령·요청 키를 재검사한다. QR 발급과 신청자 교체, 연결 교체, 만료 등으로 영향이 바뀌면 중단한다. 모든 등록 해제와 성공 이력을 한 트랜잭션에 저장한 뒤에만 세션과 QR, 미등록 PC의 승인 대기와 해제 확인을 폐기하고 구독을 갱신한다. |
| 결과 | 성공 시 200과 `{"trial":"<시험 별칭>","operation_id":"<확인 UUID>","result":"removed"}`가 반환된다. 입력 오류 400, 인증 실패 401, 변경 권한 없음 403, 경로 미설정 404, 실행 제한·확인 만료·상태 변경 409, 저장 실패 503이다. 응답 유실 시 재실행하지 않고 `GET /resets`에서 작업 ID와 시험 별칭, 대상 건수와 결과를 대조한다. |

계정과 OTP 제한·영수증, 설치 자격, 명령·요청 키, 진단과 관리자 작업 이력은 보존한다. 이전 휴대폰 자격과 QR을 다시 쓸 수 없다. 모의 OTP로 휴대폰을 등록하고 새 QR을 승인하면 같은 설치에 새 PC 등록 ID가 발급된다.

**로컬 검증** · [모의 시험](../../scripts/account-qr/admin-trial.mjs)에서 계정 2개, PC 2대, 휴대폰 3대, 공유 권한과 대기 신청 각 1건을 확인했다. 이력 쓰기 실패와 지연 외래 키 검사 실패 때 등록과 연결이 유지됐다. 성공 시 양쪽 구독이 갱신되고 Agent가 끊겼다. 명령·요청 키 각 2건이 남았고 서버 재시작 없이 OTP와 새 QR로 재등록한 뒤 재기동해 이력을 확인했다. [Chromium](../../scripts/account-qr/admin-browser.mjs) 1440px·390px에서 읽기 권한, 별칭 오입력, 성공 응답 유실 시 이력 조회와 빈 상태를 검증했다.

## 3차 서버 상태와 오류 추이

**2026-12-19 결정** · [서버 상태 탭](../../crates/server/src/admin/system.js)은 현재 격리 시험 하나만 조회한다. [미리보기](../../scripts/account-qr/admin-trial.md#서버-상태와-오류-추이)로 열고, 최근 오류를 누르면 **요청 기록**에서 해당 시도 ID 또는 명령 ID로 검색한다. 해당 시점의 미확인과 지금 복구된 최종 상태를 대조할 수 있다.

| 항목 | 조회와 해석 |
| --- | --- |
| 서버와 접속 PC | [조회 API](../../crates/server/src/admin/read/system.rs)가 시작할 때 정해진 루프백 앱 리스너의 `/healthz`를 1초 안에 확인한다. 프록시와 리디렉션은 사용하지 않는다. 204는 해당 리스너가 응답했다는 뜻이다. 등록 DB의 읽기 시점을 Hub의 유효 세션과 맞추고, 잠금을 놓은 뒤 등록된 PC만 센다. |
| 버전과 시험 설정 | 서버 패키지 버전, 관리 리스너 가동 시간, 게임 시작과 모의 OTP 설정을 표시한다. Agent의 연결 프로토콜별 대수와 빌드 버전을 구분한다. 현재 Agent와 앱은 빌드를 보고하지 않는다. |
| 인증서 | [시험 실행 도구](../../scripts/local-tls.mjs)가 Caddy와 모의 계정 API에 사용하는 `test.pem`에서 만료 시각만 추출해 `LINK_ADMIN_TEST_CERT_EXPIRES_MS`로 전달한다. 시작 시점의 시험용 파일 기준이며 외부 서비스의 인증서나 갱신 여부를 검사하지 않는다. |
| 오류 추이 | 서버 기록 시각을 10초 또는 5분 경계로 나눈다. 현재 진행 중인 구간을 포함한 12개 구간이다. HTTP는 명령 제출 응답마다 4xx·5xx를 나눈다. 명령은 저장된 실패·만료·미확인 전환만 센다. 재전송·합류·중복 보고는 명령 오류를 늘리지 않는다. 뒤늦게 복구된 건수는 별도로 표시하며 복구 결과가 실패이면 그 시점에 실패로 센다. |
| 관찰 한계 | 수집 전은 `—`, 수집 시작 이후 기록된 오류가 없는 구간은 0이다. 누락 건수는 이번 프로세스, 누락 표시와 수집 시작 횟수는 표시 구간 기준이다. 수집기 재기동 사이의 공백이나 비정상 종료 직전의 미기록 이벤트까지 복원하지 못한다. |

**관리자 전용 계약** · 기존 관리 포트에서 `Authorization: LinkAdmin <임시 키>`로 `GET /system?bucket=10s`를 호출한다. 생략하면 `10s`, 긴 구간은 `5m`이다. 200 응답은 시험 별칭 `trial`, 서버 시각 `at_ms`, `version`, `uptime_s`, `health_http`, `game_start`, `mock_otp`, `test_certificate_expires_ms`, `pcs`, `trend`, `dropped`를 포함한다. 예를 들어 `"pcs":{"registered":2,"online":1,"protocols":{"4":1}}`은 등록된 두 대 중 한 대가 v4로 접속한 상태다. `trend.buckets`는 기록이 있는 구간만 `slot` 순으로 보내며 `recent`는 최근 오류·미확인 5건이다.

잘못된 간격·추가 인자는 400, 인증 실패는 401, POST는 405다. 앱 경로에는 노출하지 않는다. 응답이 없거나 읽을 수 없는 항목은 각각 `null`로 두며 빈 집계와 구분한다. 첫 목록 조회가 503이면 관리자 인증을 거쳐 서버 상태를 연다. 탭이 열려 있을 때만 2초마다 자동 갱신한다. 갱신 정지 중에는 간격 변경과 직접 조회가 가능하다. 공개 HTTP·WebSocket 계약은 그대로다.

## 3차 가상 PC 등록과 열기

**2026-12-19 · Windows 격리 시험** · [실행 안내](#로컬-시험-실행)대로 개발자마다 한 번씩 별도 기동한다. `--virtual-pc --admin-preview`는 가상 PC 한 대와 시험 계정 두 개에 각각 모의 휴대폰 한 대를 제공한다. `--virtual-pc --admin`은 회귀 검사를 위해 같은 DB에 비교용 세 번째 계정과 PC를 추가한다. 실계정·서울 주소·휴대폰 카메라는 사용하지 않는다.

### 시험 경계와 동작

1. [시험 실행 도구](../../scripts/smoke-account.mjs)가 루프백 모의 계정·메일, 일회용 DB와 조회·시험 전용 키를 만든다. [관리 리스너](../../crates/server/src/admin.rs)는 `LINK_ADMIN_VIRTUAL_PC_TOKEN_FILE`이 있고 모의 OTP와 임시 경로 검사를 통과한 경우에만 [가상 PC 경로](../../crates/server/src/admin/virtual_pc.rs)를 연다. 다른 초기화 키와 함께 사용할 수 없다. [화면](../../crates/server/src/admin/virtual-pc.js)은 이 시험에서만 **가상 PC** 탭을 표시하고 진단 요약의 환경을 `virtual-pc`로 표시한다.
2. [가상 PC와 모의 앱](../../scripts/account-qr/virtual-pc.mjs)은 실행 도구 안에서 [공유 PC 시험](../../scripts/account-qr/shared-pc.mjs)의 PC 요청과 소켓, [모바일 클라이언트](../../packages/mobile-client/src/index.ts)를 사용한다. LinkSetup으로 등록 QR을 발급하고 앱의 미리보기와 신청을 거쳐 PC에서 신청자를 확인한다. QR이 만료되거나 취소되면 다시 발급한다. 승인 후 설치 키와 등록 ID로 v4 Agent를 연결한다. PC 키, QR, 신청 ID, 로그인·휴대폰 자격과 요청 키는 브라우저와 진단 기록에 보내지 않는다.
3. **창 제어와 상태 조회**에서 [v4 명령 5종](#가상-pc-v4-창-제어와-상태-조회)을 한 번에 한 건씩 보낸다. HTTP 단건 조회와 구독의 같은 명령 전체, 실행 1회와 ResultAck를 확인한다. 브라우저가 응답을 잃으면 현재 상태만 다시 읽는다.
4. **내 시험 초기화**는 공유 권한과 대기 신청이 모두 없어야 한다. Owner가 해제 영향을 확인한 뒤 모의 OTP로 Owner와 등록한 두 번째 휴대폰의 자격을 차례로 교체한다. PC 해제 직전에도 공유 권한과 신청 건수를 확인한다. 각 교체와 PC 해제는 별도로 저장하므로 첫 교체 이후 실패하면 `reset_pending`을 표시하고 완료하지 못한 단계부터 이어 간다. 계정과 새 휴대폰 자격은 유지하고 새 PC 키로 QR을 발급한다. 기존 설치의 미등록 상태, 이전 명령과 중복 방지 기록은 임시 DB에 남는다. 관리자 초기화 이력에는 앱의 해제를 추가하지 않는다. Enter로 종료하면 임시 DB와 키를 정리한다.

### 가상 PC 관리 요청

관리 포트에서 `Authorization: LinkAdmin <임시 키>`로 인증한다. `GET /devices`의 `can_run_virtual_pc`가 없으면 시험을 제공하지 않는다. 조회 키는 값이 거짓이고 시험 키는 참이다. 두 키 모두 `GET /virtual-pc`에서 현재 단계를 확인할 수 있다. 변경은 시험 키로만 `POST /virtual-pc`에 JSON을 보낸다. 관리 서버는 모의 계정 서버의 고정 경로로만 전달한다. 공개 HTTP·WebSocket 계약과 v4~v7 호환성은 유지한다.

```json
{"step":"issue","revision":"11111111-1111-4111-8111-111111111111"}
```

위 예시의 `revision`을 최신 조회 값으로 바꾼다. 단계는 등록용 `issue`, `apply`, `cancel`, `approve`와 아래 표의 명령 5종, [잠금·점유 변경](#가상-pc-잠금과-점유) 4종, [장비 연결 변경](#가상-pc-장비-해제와-재연결) 2종, [응답 지연 변경](#가상-pc-응답-지연) 2종, [Member 시험](#가상-pc-member-승인과-회수) 6종, `retry`, `disconnect`, `offline_open`, `reconnect`, `reset`으로 한정한다. 다음은 발급 직후의 200 응답 예시다.

```json
{"revision":"22222222-2222-4222-8222-222222222222","phase":"issued","expires_at_ms":1800000300000,"device_id":null,"busy":false,"online":false,"launcher":null,"monitor":null,"conditions":null,"offline":null,"member":null,"submitted":false,"requester":null,"action":null,"starts":0,"acknowledged":false,"retried_while_running":false,"reset_pending":false,"http":null,"subscription":null}
```

인증 오류는 401, 조회 키로 변경하면 403, 비활성 경로는 404, 입력 오류는 400이다. 순서·버전이 맞지 않거나 다른 요청이 처리 중이면 409로 거절한다. 429는 요청 제한이며 모의 OTP 재발송 간격은 60초다. 503 또는 응답 유실 시 상태를 다시 읽고, 명령 확인이 필요하면 `retry`를 사용한다. 시험을 중단할 때는 터미널에서 Enter로 종료한다. 기존 관리자 모드로 기동하면 가상 PC 경로가 열리지 않는다.

### 가상 PC v4 창 제어와 상태 조회

**2026-12-19 · Windows 격리 시험** · [모의 앱](../../scripts/account-qr/virtual-pc.mjs)이 등록된 단말 자격으로 `sendCommand`를 호출한다. 관리 요청에는 단계와 버전만 받는다. 명령 버튼은 매번 새 키를 만들고 **같은 요청 키로 재전송**은 마지막 동작과 키를 사용한다. 앱의 명령 접수 한도는 재전송을 포함해 10초당 12건이다. 새 요청이 제한되면 마지막 명령을 보존한다.

| 화면 | 단계 | 앱 명령 | 모의 결과와 상태 |
| --- | --- | --- | --- |
| 런처 열기 | `open` | `launcher.open` | `window_visible`을 보고하고 일반 창으로 전환한다. |
| 최소화 | `minimize` | `launcher.minimize` | `window_minimized`를 보고한다. |
| 최대화 | `maximize` | `launcher.maximize` | `window_maximized`를 보고한다. |
| 창 상태 조회 | `launcher_status` | `launcher.status` | 처음에는 `window_tray`, 이후 `window_normal`, `window_minimized`, `window_maximized` 중 현재 상태를 반환한다. |
| 장비 상태 조회 | `device_status` | `device.status` | 조회 시점의 모의 장비 상태에 따라 `device_connected` 또는 `device_disconnected`와 관찰 시각을 반환한다. 창 상태는 유지한다. |

- **실행과 복구** · Agent는 현재 소켓의 Offer와 앱 접수 응답의 ID·동작이 일치할 때만 수신을 확인한다. Start의 두 기한을 확인하고 명령 ID별로 실행 횟수와 결과를 기록한다. ResultAck 뒤에도 ID를 유지한다. 재연결 시 미확인 결과만 다시 보고한다. 이 기록은 가상 PC 등록이 해제되거나 시험을 끝낼 때까지 메모리에 남는다.
- **현재 상태와 명령 결과** · 접속 직후와 모의 명령 실행 시, 이후 10초마다 [창·장비 관찰](../api/websocket.md#창과-장비-상태-전달)을 전송한다. 화면의 `launcher`와 `monitor`는 Owner 구독의 현재 상태이며 오프라인에서는 `null`이다. `action`, `http`, `subscription`, `starts`, `acknowledged`는 마지막 명령 기준이다. [관리 서버](../../crates/server/src/admin/virtual_pc.rs)는 v4에서 허용된 동작과 등록 ID를 검사하고, 조회와 구독에 서로 다른 명령 ID가 섞인 응답을 차단한다.

### 가상 PC 잠금과 점유

**2026-12-19 · [시험 화면](#로컬-시험-실행)** · [가상 Agent](../../scripts/account-qr/virtual-pc.mjs) 한 대의 창 제어만 시험한다. 등록 전에는 `conditions`가 `null`이고, 새로 승인하면 `{"locked":false,"occupied":false,"delay_ms":0}`로 시작한다. `busy`는 관리 요청 처리 여부다. 재접속해도 설정은 남으며 등록을 초기화하면 폐기한다.

| 화면 | 관리 단계 | 설정 중 열기·최소화·최대화 결과 |
| --- | --- | --- |
| Windows 잠금 | `lock` / `unlock` | `failed` · `session_locked` |
| 타석 점유 | `occupy` / `release` | `failed` · `simulator_busy` |

- [관리 경로](../../crates/server/src/admin/virtual_pc.rs)는 시험 키와 최신 버전을 확인한다. 온라인이고 처리 중인 명령이나 미완료 초기화가 없을 때 한 조건씩 바꾼다. 이미 설정한 항목을 다시 설정하거나 해제된 항목을 해제하면 409다. 변경 자체는 앱 명령을 만들거나 마지막 요청 키를 교체하지 않는다.
- Agent는 Start를 받은 뒤 창을 바꾸기 전에 잠금부터 확인한다. 둘 다 설정된 상태에서 잠금만 풀면 점유가 계속 제어를 막는다. 가상 시험에서는 창·장비 조회와 주기 관찰을 유지한다. 실제 Windows 잠금 상태의 관찰 가능 여부는 별도 실기 항목이다.
- 차단한 명령은 [기존 결과 규약](../api/websocket.md#결과-코드)에 따라 사유만 보고하고 서버의 ResultAck까지 확인한다. 앱의 `observed_at_ms`는 `null`이다. [화면](../../crates/server/src/admin/virtual-pc.js)은 현재 조건과 마지막 명령을 따로 표시한다. HTTP와 구독의 실패 결과가 같아도 **실패**로 표시하며 양쪽에 **관찰 없음**을 표시한다. 조건 해제 후 같은 키는 이 실패를 돌려주고 같은 동작의 새 명령은 정상 실행한다.

### 가상 PC 장비 해제와 재연결

**2026-12-19 · [시험 화면](#로컬-시험-실행)** · 새 가상 PC의 모의 장비는 연결된 상태로 시작한다. **모의 환경**은 Owner 구독의 현재 상태를, **HTTP 조회**와 **WebSocket 구독**은 마지막 명령의 관찰 결과를 보여 준다. 두 시점의 장비 상태가 다르면 새 조회 방법을 안내한다.

| 조작 | 관리 단계 | 모의 장비 표시 | 새 `device.status` 결과 |
| --- | --- | --- | --- |
| 장비 해제 | `disconnect_monitor` | 연결 해제됨 · `disconnected` | `succeeded` · `device_disconnected` |
| 장비 재연결 | `reconnect_monitor` | 연결됨 · `connected` | `succeeded` · `device_connected` |

- [관리 요청](#가상-pc-관리-요청)은 시험 키와 최신 `revision`으로 단계만 지정한다. 조회 키는 403, 추가 필드는 400이다. PC 오프라인, 등록 전, 처리 중, 초기화 미완료, 현재 상태와 같은 변경은 409다. 잠금·점유 중에도 장비를 변경하고 조회할 수 있다.
- [가상 Agent](../../scripts/account-qr/virtual-pc.mjs)는 기존 소켓에서 `monitor_status`만 즉시 전송한다. 서버가 같은 시각의 표본을 무시하므로 직전 표본보다 큰 시각을 사용한다. 앱 구독에서 해당 PC의 새 상태를 확인한 뒤 응답한다. 전환 자체는 명령을 만들지 않으며 창, 마지막 요청 키와 명령 기록을 그대로 둔다.
- **같은 요청 키로 재전송**하면 이전 ID·결과·관찰 시각이 유지된다. **장비 상태 조회**는 새 키로 현재 상태를 확인한다. **PC 연결 끊기** 중에는 `monitor`가 `null`이고 장비 전환 버튼이 없다. **PC 재접속**은 장비 설정을 유지하고 **내 시험 초기화** 후 새 등록은 연결됨으로 시작한다.

### 가상 PC 응답 지연

**2026-12-19 · [시험 화면](#로컬-시험-실행)** · **지연 설정**(`delay_results`)은 이후 명령의 `Finished` 전송을 10초 늦춘다. **지연 해제**(`immediate_results`)는 즉시 보고로 복원한다. [관리 경로](../../crates/server/src/admin/virtual_pc.rs)의 응답에서 `conditions.delay_ms`는 각각 `10000`, `0`이다. 설정은 재접속해도 유지되고 재등록하면 해제된다. 시험 키와 최신 버전이 필요하다. 시간 직접 지정은 400, 같은 설정을 반복하거나 명령 도중 변경하면 409다.

1. [가상 Agent](../../scripts/account-qr/virtual-pc.mjs)는 시작 허가와 두 기한을 확인한 직후 명령을 한 번 실행하고 결과를 저장한다. `Started`와 현재 창·장비 표본은 즉시 전송한다. 성공의 `observed_at_ms`는 최초 실행 시각이며 잠금·점유 실패에는 관찰 시각이 없다. 재전송이나 자동 재접속으로 보고 시간을 바꾸지 않는다.
2. [명령 시작 기한](../../crates/protocol/src/lib.rs)은 접수 후 30초, [관찰 기한](../../crates/server/src/store.rs)은 허가 후 90초다. [관리 화면](../../crates/server/src/admin/admin.js)과 [중계 요청](../../crates/server/src/auth.rs)의 제한은 각각 5초다. 모의 앱은 기존 3초 대기 안에 구독에서 `running`을 확인하고 HTTP로 같은 명령을 조회한 뒤 관리 요청을 마친다. 결과를 기다리는 동안에는 새 명령·환경 변경·단절·초기화를 막고 `retry`만 허용한다.
3. `retry`는 기존 키와 동작을 사용한다. 같은 명령 ID로 `running`을 다시 받으면 `retried_while_running`이 참이 되고 다음 새 명령에서 초기화된다. 서버가 결과를 저장하고 Agent가 `ResultAck`를 받으면 다음 관리 조회에서 모의 앱이 같은 명령 ID로 HTTP 결과를 다시 읽는다. [화면](../../crates/server/src/admin/virtual-pc.js)은 2초 주기 또는 **다시 조회**로 구독 결과와 대조한다. 관찰 기한을 넘겨 `unknown`이 되는 상황은 이 10초 시험의 범위 밖이다.

### 가상 PC 오프라인과 재접속

**2026-12-19 · [시험 순서](#로컬-시험-실행)** · 모의 앱의 구독은 유지하고 [가상 Agent](../../scripts/account-qr/virtual-pc.mjs)의 소켓만 끊는다. [관리 경로](../../crates/server/src/admin/virtual_pc.rs)는 단계와 버전만 받고, 응답에는 오프라인 시험 결과를 두 개의 참·거짓 값으로 추가한다. 기존 공개 API와 설치된 Agent에는 변경이 없다.

| 단계 | 동작과 확인 기준 |
| --- | --- |
| `disconnect` | 등록된 PC가 온라인이고 명령 처리 중이 아닐 때만 허용한다. 이전 소켓의 이벤트와 자동 재접속을 중단하고 Owner 구독에서 해당 PC가 오프라인이 될 때까지 기다린다. `offline`은 `{"rejected":false,"replayed":false}`로 시작한다. |
| `offline_open` | 수동 단절 중이며 구독에서 오프라인을 확인한 뒤에만 새 키로 열기를 요청한다. 앱의 HTTP 409와 `device_offline`을 모두 확인해야 관리 요청이 200으로 끝나고 `rejected`가 참이 된다. 첫 열기 전에도 시험할 수 있다. 기존 요청 키·결과를 덮어쓰지 않는다. |
| `retry` | 마지막 명령이 있으면 같은 동작과 요청 키로 다시 보낸다. 오프라인에서 받은 응답 전체가 기존 HTTP 조회 결과와 같을 때만 `replayed`가 참이 된다. 거절된 요청에는 명령 ID가 없으므로 **요청 이력**은 등록 ID로 검색한다. |
| `reconnect` | 같은 등록 ID와 설치 키로 새 소켓을 열고 Owner 구독의 온라인 상태를 확인한다. 이전 Offer는 폐기하고 명령 ID·결과·실행 횟수와 서버 저장 확인은 보존한다. 다시 연결하거나 초기화하면 `offline`은 `null`이 된다. 일시적인 통신 장애 때도 `offline`은 `null`이고 자동 재접속한다. |

### 가상 PC Member 승인과 회수

**2026-12-19 · [시험 화면](#로컬-시험-실행)** · [시험 계정 1과 2](../../scripts/account-qr/virtual-pc.mjs)는 별도 로그인과 휴대폰 자격, WebSocket 구독을 사용한다. [관리 경로](../../crates/server/src/admin/virtual_pc.rs)는 시험 키와 최신 버전으로 다음 단계만 받는다. 가상 PC가 온라인이고 처리 중인 명령이나 미완료 초기화가 없을 때 진행한다. 공개 API와 설치된 Agent에는 변경이 없다.

| 화면 | 단계 | 확인 기준 |
| --- | --- | --- |
| Member 신청 | `member_apply` | 등록된 PC가 Bearer로 공유 QR을 발급한다. 계정 2가 해당 PC와 Owner를 확인한 뒤 신청한다. 양쪽 구독에서 같은 대기 신청을 확인한다. |
| Member 신청 거절 | `member_reject` | Owner가 대기 신청을 거절한다. 양쪽에서 신청이 사라지고 재신청 시 새 ID를 받는다. |
| Member 승인 | `member_approve` | Owner가 같은 신청을 승인한다. 계정 2의 구독에 해당 PC가 `member`로 표시된다. |
| Member로 런처 열기 | `member_open` | 계정 2의 휴대폰으로 `launcher.open`을 요청한다. Member의 HTTP와 구독 결과를 비교한다. Owner는 이 명령을 직접 조회할 수 없다. |
| Member 권한 회수 | `member_revoke` | 양쪽 구독에서 해당 신청이 사라지고 계정 2의 구독에서 PC와 명령도 사라져야 한다. 마지막 명령이 Member 요청이면 화면과 재전송 대상에서 지운다. Owner 요청이면 그대로 둔다. |
| 접근 차단 확인 | `member_check` | 승인 전이나 거절·회수 후 계정 2의 목록과 구독에 해당 PC와 명령이 없는지 확인하고 새 키로 열기를 요청한다. 이번 공유 중 Member 명령이 있었다면 회수 후 기존 ID 조회와 같은 키 재전송도 검사한다. 각각 앱에서 HTTP 404와 `not_found`를 받아야 성공이다. |

[화면](../../crates/server/src/admin/virtual-pc.js)은 마지막 명령의 `requester`를 `owner` 또는 `member`로 표시한다. 명령이 없으면 `null`이다. 지연 중 조회와 오프라인 재전송도 요청 계정의 자격을 쓴다. 응답 유실 시 신청·결정은 재전송하지 않고 두 구독을 대조한다. 브라우저에는 신청 ID, QR, 자격과 요청 키를 전달하지 않는다.

공유 시험 전에는 `member`가 `null`이다. 이후 `phase`는 `pending`, `rejected`, `approved`, `revoked` 중 하나다. `subscribed`는 계정 2의 최신 구독에 PC나 명령이 보이는지 나타내며 구독이 끊기면 `null`이다. `blocked`는 검사 전 `null`, 새 명령만 거절되면 `new`, 기존 조회와 재전송까지 거절되면 `new_and_saved`다. 다음은 회수 후 차단 검사를 마친 200 응답의 일부다.

```json
{"member":{"phase":"revoked","subscribed":false,"blocked":"new_and_saved"}}
```

### 가상 PC 검증표

| 상황 | 확인 결과 |
| --- | --- |
| 접근과 동시 요청 | [통합 시험](../../scripts/account-qr/admin-virtual-pc.mjs)에서 공개 경로 404, 미인증 401, 조회 키 변경 403과 임의 PC·미지원 동작 거절을 확인했다. 같은 버전 발급 두 건은 200과 409였다. |
| QR 취소와 승인 | 신청 전용 QR 취소 후 스캔이 거절됐다. 승인 전에는 앱 목록이 비었고 승인 후 v4 접속을 확인했다. |
| 열기와 재전송 | HTTP와 구독의 ID·결과·관찰 시각이 일치했다. 두 요청에서 허가, 시작, 저장, 결과 확인이 각각 한 번이었다. 다른 계정의 명령 조회는 404였다. |
| v4 명령 5종 | 한 등록에서 새 명령 8건의 키와 ID가 모두 달랐다. HTTP와 구독 결과가 일치했고 각 ID의 Offer·Start·저장·ResultAck는 각 1회였다. 최대화 후 과거 최소화 키로 재전송해도 현재 창은 최대화 상태였다. 재등록 후 트레이 상태도 확인했다. |
| 잠금과 점유 | 기존 8건에 10건을 추가해 총 18건의 ID·키와 실행 이력을 대조했다. 두 사유로 각각 3건이 실패했고 창·장비 조회는 성공했다. 실패를 포함해 ID마다 시작·저장·결과 확인이 한 번이었다. 두 조건을 켠 채 초기화하고 재등록하니 모두 해제됐다. |
| 실패 후 복구 | 잠긴 일반 창에서 최소화가 실패했다. 단절 중 재전송, 재접속과 잠금 해제 후 재전송 모두 기존 실패를 유지했고 새 최소화는 성공했다. 점유 중 열기는 최소화 상태를 유지했다. 점유 해제 후 같은 키는 실패를 유지했고 새 열기는 일반 창을 복원했다. |
| 장비 조회와 재접속 | 최대화 후 장비 조회를 보냈다. 단절 중 현재 관찰은 사라졌고 새 키로 열기는 거절됐다. 단절 중과 재접속 후 재전송해도 장비 조회의 ID와 `device_connected`, 관찰 시각이 유지됐다. |
| 장비 해제와 재연결 | 잠금과 점유를 모두 설정하고 장비를 해제했다. PC는 온라인, 창은 일반 창이었고 10초 주기 관찰에서도 해제 상태가 유지됐다. 장비 재연결 뒤 같은 키는 해제 당시의 ID·`device_disconnected`·관찰 시각을, 새 키는 다른 ID·`device_connected`와 새 관찰 시각을 반환했다. 총 20건의 HTTP와 구독 결과가 일치했고 각 ID의 시작·저장·결과 확인은 1회였다. |
| 장비 해제 중 PC 재접속 | 장비를 다시 해제한 채 PC를 끊고 재접속하니 해제 상태가 복원됐다. 직전 연결됨 조회의 재전송은 기존 결과를 유지했다. 초기화 후 새 PC는 연결됨으로 시작했다. |
| 지연 중 재전송 | 최소화 직후와 5.2초 경과 후 같은 키를 보냈다. HTTP와 구독 모두 같은 ID의 `running`을 유지했다. 최초 실행 약 10초 뒤 `window_minimized`와 최초 관찰 시각이 양쪽에서 일치했다. 시작·보고·저장·확인은 각 1회였다. 지연 해제 후 재전송은 원래 결과를 유지했고 새 창 조회는 즉시 완료됐다. |
| 지연 중 실패와 복구 | 잠금·점유·지연을 설정하고 재접속했다. 열기를 한 번 요청하자 재전송 없이 `session_locked`와 **관찰 없음**이 양쪽에 표시되고 최소화 상태가 유지됐다. 초기화 후 새 등록은 즉시 보고로 시작했다. |
| 오프라인과 재접속 | 자동 재접속 간격 1초가 지난 뒤에도 오프라인이었다. 최초 열기, 동일 키 재전송, 새 키 거절, 오프라인과 재접속 후의 동일 키 재전송까지 요청 5건에서 명령 ID는 하나였다. Offer·Start·결과 저장·ResultAck가 각 1회였고 PC와 휴대폰 자격, 관찰 시각이 유지됐다. |
| 첫 명령 전 단절 | 새 키 거절 후 요청 키와 명령이 남지 않았다. 기존 키 재전송은 409였고, 같은 PC에 재접속한 뒤 트레이 상태 조회와 열기에 성공했다. |
| Member 승인과 회수 | 신청 거절 후 새 ID로 재신청했다. 승인 전 새 명령은 404였다. 승인 후 Member 열기를 온라인과 오프라인에서 한 번씩 재전송해도 실행은 한 번이었다. 회수 후 구독에서 PC와 명령이 빠졌고 새 키·기존 조회·재전송 모두 404였다. Owner가 같은 PC를 최소화했다. |
| 두 계정과 복구 | 대기·승인 중 초기화는 409였다. 두 휴대폰 자격 교체 후 PC 해제에 실패해도 재교체 없이 이어서 해제했다. 이전 두 자격은 거절되고 별도 계정의 PC와 휴대폰은 유지됐다. 재등록 후 신청·승인·회수 응답을 각각 유실시켜도 한 번씩만 요청했고, 회수 전에 보낸 Owner 명령의 재전송이 성공했다. |
| 복구와 재등록 | PC 해제 저장 실패 후 새 휴대폰 자격으로 해제를 마쳤다. 이전 QR과 휴대폰, 이전 PC 키로 새 등록에 접근할 수 없었다. 새 ID로 다시 열었고 비교 계정의 PC와 단말은 유지됐다. |
| [Chromium](../../scripts/account-qr/admin-browser.mjs) | 1440px와 390px에서 조회 전용 권한, 명령 5종, 잠금·점유, 장비 상태와 마지막 조회가 다를 때의 안내, 양쪽 관찰 시각, 열기 응답 유실 후 복구, PC 단절과 재접속, 초기화 취소·확인과 로그아웃을 검증했다. 구독의 실패 사유만 다르게 표시한 시험에서 불일치를 감지했고 다시 조회하면 일치했다. |

## 빌드·배포 기록

**관리자 시험 묶음 만들기** · [묶음 생성기](../../scripts/account-qr/package-admin.py)는 `target/release-023-member`의 Windows·Linux 서버만 읽는다. 아래 명령은 새 작업본에서 사용한다. 기존 검수본이 있으면 같은 경로에 덮어쓰지 않는다. [실행 방법](#로컬-시험-실행)과 [서울 격리 배포](#시험-계정-초기화-서울-격리-배포)는 별도다.

```powershell
cargo build --locked --release -p link-server --target-dir target/release-023-member/windows
cargo zigbuild --locked --release -p link-server --target x86_64-unknown-linux-musl --target-dir target/release-023-member/linux
python scripts/account-qr/package-admin.py
```

**2026-12-19 · `8ccb14a` 기반 로컬 검증** · 형식 검사·Clippy·기본 모의 시험과 개발 문서 23건 통과. 서버 상태 이후 Rust 1.100.1·Node 24.22.1에서 공유 PC 8종·단말 6종을 확인했다. Windows ZIP은 매번 새 폴더에서 Chromium과 미리보기 종료·정리를 확인했다. 가상 PC부터 [관리 API](../../scripts/account-qr/admin-virtual-pc.mjs)와 [화면](../../scripts/account-qr/admin-browser.mjs), 게임 시작을 켠 공유 PC와 전체 초기화도 재검증했다. Linux는 교차 빌드와 파일 대조까지 수행했다. 서울·실등록·현장 검수본은 유지했다.

이전 동작은 실행 중인 시험을 종료한 다음 해당 압축본을 새 폴더에 풀어 확인한다. 각 표의 SHA-256은 아래 파일의 당시 지문이다.

| 대상 | 압축본 | 서버 |
| --- | --- | --- |
| Linux | `Uneekor-Link-Admin-023-linux-x64.tar.gz` | `linux/x86_64-unknown-linux-musl/release/link-server` |
| Windows | `Uneekor-Link-Admin-023-windows-x64.zip` | `windows/release/link-server.exe` |

### Member 승인과 회수 로컬 빌드

`target/release-023-member/` · Rust 76건 · 압축본별 목록 35개 대조. 1440·390px에서 신청부터 회수 후 차단, 조회 키의 변경 버튼 비노출을 확인했다. 동시 신청·승인·열기·재전송·회수는 각각 200과 409였다. 지연 10초 중 회수는 409, 완료 후 조회 3건은 같은 ID·실행 1회였다. 재승인 후 명령 없이 회수하면 새 키만 검사했다. 오프라인 초기화 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `b58afab1626e8a1874f627bbf488c6b8491eba3933af023302fda89ac44e6903` | `9ac88eedf3a42a4cdf159f88ffbc6df6545f77c6b487c129937b6f4d47fa201c` |
| Windows | `9b793a5823068b5a4e0d857156d399f13ce971a38a05923e65d5d379bdc94a0b` | `d2840d5d13ab9a9b880891cb6e99bd597251afeda02f8f51457ee6cfca60c58d` |

### 응답 지연 로컬 빌드

`target/release-023-delay/` · Rust 75건 · 압축본별 목록 35개 대조. 1440·390px에서 성공·실패가 자동 갱신됐다. 동시 지연 설정과 동시 재전송은 각각 200과 409. 설정 직후 이력은 비었고 v4 명령 5건과 재전송 5건만 남았다. 실행 각 1회, 최초 관찰부터 저장까지 10,006~10,014ms. 동시 조회 3건과 구독 결과 일치, 지연 중 종료 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `33502af4420b2946dc55873ddb2fb7663f9165528de64dd6d37610037b25c8a2` | `b8ea7ab7a00fa812003193ab751826e58cb561b363cf49fd774e4beb7d2e8f34` |
| Windows | `b7702e670d37d0de559dfb4fdf3d80d79c2a5c5e578506447fc12413f4209e58` | `33b1b29e45b0908872b906087c891540ba80040f7e1cfaedfada33433c181b45` |

### 장비 해제와 재연결 로컬 빌드

`target/release-023-monitor/` · Rust 75건 · 압축본별 목록 35개 대조. [장비 전환](#가상-pc-검증표) 동시 해제는 200과 409였다. 첫 명령 전 이력은 비었고 해제·재연결 4회 후 최초 조회·재전송·새 조회 3건만 남았다. 장비 해제 중 런처 열기와 오프라인 초기화 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `44d5fe0db1d829883a5b3dd5c3ccf09f7c94702fa8df63c07d6e08332f668edb` | `7734e197fbaff76ac29fb72fb73076f20e9e3c239f20886900c39f47d2cd6693` |
| Windows | `e1039e36a1156bf4450c0200719208d4fb5bbb8aec1e5b8953000946c6a56fb1` | `668513c703d14cc4a4d316bfed3642ad68e22e8e8d129191183a73fedca80f4e` |

### 잠금과 점유 로컬 빌드

`target/release-023-conditions/` · Rust 74건 · 압축본별 36개 대조. 동시 변경은 1건만 반영됐다. 잠금만 풀면 점유가 제어를 차단했다. 트레이 명령 12건 실패 후 해제하고 새 요청이 429여도 마지막 실패를 재전송했다. 새 열기와 오프라인 초기화 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `31f5b3ea11b3050b8e445d488e742f4809b58e91fa1c3bfc5c34cb0eb4ef5e07` | `6767320f538bb8d016f62bd35722248e5f5b3e55712111c209f2ba3d976788f4` |
| Windows | `a424592e0756168e1c77d60efd1b3144f23fb22c2895f48e9c657a469b57eb8b` | `559363d68b4b173036a52b79015cee2cd4691e961fd49995b29b9b8fb6aa2c07` |

### v4 명령 5종 로컬 빌드

`target/release-023-v4/` · Rust 73건 · 압축본별 목록 포함 36개 대조. 최소화·최대화 동시 요청 중 1건만 접수됐다. 새 명령 12건 뒤 429에서도 마지막 조회 재전송 가능. 31초 뒤 창·장비 상태 유지, 단절 중 재전송·새 키 거절, 오프라인 초기화 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `cc7f6ee183738c98e8eea10037070553bba01fe452cacaafb4b8df4b826121d9` | `a92d1cb2cd0279e70ba5211661e0ed9eb25a9405f77dfc41674004d5e9cd210c` |
| Windows | `b3dd8a69f8253432bfe24dd326db0ac133e925a913d1c8feb6da1f5691897897` | `6677bff7b75413dc85d6b1cba8f9328bef9fa3fe1bca6f2db9e68d0f52ed9294` |

### 오프라인과 재접속 로컬 빌드

`target/release-023-offline/` · Rust 73건 · 압축본별 목록 포함 36개 대조. 단절 3회 후 동일 키를 먼저 전송했다. 조회 키 재접속 거절과 오프라인 초기화, 문서 링크 437개 확인.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `3517397ec70fb5005851b5b2d65b9cda4ff7599f33201e004762b27f7c328158` | `d71c5a3c832618bf434728f7fac366bccf8fbe2c9e6f47dee74d8f9e4bcf3024` |
| Windows | `5e878dec22171f0dcff59fa72a0e460488c8103c4c4e2454b860bd5707f2ab99` | `f3a4ba05c37bd9e0c4a87454c76b3bad4f528d4fae55eb484c87813328c66cf8` |

### 가상 PC 로컬 빌드

`target/release-023-virtual/` · Rust 73건 · 압축본별 목록 포함 36개 대조. [가상 PC 검증표](#가상-pc-검증표)와 미리보기 조회·시험 키 구분, 문서 링크 431개 확인.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `da347081b3d75980d5ebacf338bce046508ecc94fce8c5c82ceefd499efcb093` | `8cba8cafad257e1443643924014d877c21d6d22c094d05f9e42c350641cc4ac8` |
| Windows | `d3bdbed128cc5e4198abebbcd5063b2cca31adfd253fe6dce2c5730cbc7672c1` | `e415dd70c56f3e21fb6234538d2935df14ea9fa573fedc54bb581cac54d6e005` |

### 서버 상태 로컬 빌드

`target/release-023-system/` · Rust 71건 · 압축본별 33개 대조. [단위 시험](../../crates/server/src/admin/read/system.rs)에서 구간 경계, 재전송과 복구, 시각 범위 밖의 이벤트, 빈 기록과 조회 실패를 구분했다. [공유 PC 모의 시험](../../scripts/account-qr/admin.mjs)에서 재기동 전후 HTTP 집계와 실제 요청 목록, 시험용 인증서 만료 시각, 인증과 공개 경로 차단, 진단 기록 누락을 대조했다. [전체 초기화 시험](../../scripts/account-qr/admin-trial.mjs)에서 등록 2대·접속 1대가 초기화 후 모두 0대가 됐다. [Chromium 시험](../../scripts/account-qr/admin-browser.mjs)은 1440px·390px에서 최근 오류 이동, 간격 변경, 기한 만료와 수집 실패 표시, 재연결과 로그아웃을 확인했다. 문서 링크 353개 확인.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `388eed92406ac7368ba2be449bbba6a32900d3d10d9e8a496ef039b14cc3bdcc` | `2e2dab4bcaecd67cd9969b5c9a8351b16526cfba2baf8e0eab58f743864bb0ab` |
| Windows | `1eb2c601c167f5238f95094e08e95ba1d28170e401b790c4997be611c3bb6647` | `95efba23f961210daf703fc0c5f35c638fdef5c4434b07bb585ad39b02a88317` |

### 전체 시험 초기화 로컬 빌드

**2026-12-19 · 로컬 격리 시험** · 전체 초기화는 그때 실행한 시험의 임시 DB에만 적용했다. [서울 격리 시험](#시험-계정-초기화-서울-격리-배포)은 별도 묶음으로 계정 한 개의 초기화를 확인했다. 두 결과 모두 서울 개발 서버의 등록 DB 초기화 이력과 구분한다.

`target/release-023-trial/` · Rust 69건 · 압축본별 33개 대조. `node scripts/smoke-account.mjs --controllers --admin --allow-trial-reset`에서 전체 초기화 HTTP·Chromium과 PC·휴대폰·Member·계정별 변경, 미리보기 종료 후 키 정리 통과.

| 대상 | 압축본 SHA-256 | 서버 SHA-256 |
| --- | --- | --- |
| Linux | `c60a197caabbe701172733b1a459d8bf10551551aae6444ab6b239251b4b64b2` | `a86e84076a3e7beb5add829e9081e0c7af4c0450f7b679aa221839eb4766ad91` |
| Windows | `6bde7a123ddcc1f85493b7fe62b659e8169676721c065fe07271cd2a65f303a8` | `d0045286cab34648f6324a1f7918776d3caabd7f1e0bb7e626c9d781a80f4256` |

### 시험 계정 초기화 서울 격리 배포

2026-12-19 · 시험 계정 초기화 · `8ccb14a` 기반 작업본. Rust 형식 검사·Clippy·테스트 67건, 기본 모의 시험, 공유 PC 8종·단말 5종, 개발 문서 23건을 통과했다. 새 계정 시험은 HTTP 직접 실행과 Chromium을 각각 검증했다.

당시 Windows·Linux x64 Release는 `target/release-023`에 보관했다. 각 압축본의 `SHA256SUMS` 32개가 일치했고 DB·개인키·환경 파일은 없었다. Windows ZIP을 새 경로에 풀어 Chromium으로 초기화 후 재등록까지 확인했다.

| `target/release-023/` 파일 | SHA-256 |
| --- | --- |
| `Uneekor-Link-Admin-023-linux-x64.tar.gz` | `eb611488b0e8a502330f37fbe61f68f7ead431b3837cf56755b079e00b3762a0` |
| `Uneekor-Link-Admin-023-windows-x64.zip` | `95ae41e732c8ace2b4d5cdb79ec1e8c468a97c1ebcd8308169eaed61146686dc` |
| `linux/x86_64-unknown-linux-musl/release/link-server` | `8b3221b5c1ea84f613ba83da27ceb9137da8fdc6592f7323ac8cf2a7aa09415d` |
| `windows/release/link-server.exe` | `f3d9cae1a008c5218e473bfd5bccbd1a47e69449c7a9195eb8b9af261fa8a099` |

**서울 격리 배포 완료** · 2026-12-19 [SSH 10022 전환](001-aws-guardrails.md#2026-12-19-서울-배포용-ssh-주소-추가) 뒤 `~/link-admin-023-mFhufQ0d`에 Linux 묶음과 Node 24.22.1을 배치했다. 압축본과 내부 파일 32개, 공식 Node 배포본의 SHA-256을 대조했다. 기존 Caddy 2.11.9와 OpenSSL 3을 사용해 임시 DB에서 초기화·OTP 재등록 등 8건을 통과했다. SSH 터널에서 관리자 화면 200, 미인증 계정 조회 401, 조회 키로 모의 계정 두 개 200을 확인했다.

**재실행** · 전용 SSH로 접속해 아래 명령을 실행한다. 화면을 보려면 마지막 줄의 `--admin`을 `--admin-preview`로 바꾸고 [터널 연결 안내](../../scripts/account-qr/admin-trial.md#ssh로-접속할-때)를 따른다. 종료할 때 Enter를 누르고 터널을 닫는다. 임시 DB와 키는 매번 새로 만든다.

```sh
cd ~/link-admin-023-mFhufQ0d/Uneekor-Link-Admin-023-linux-x64
export CADDY=/usr/local/bin/link-caddy
sha256sum --quiet -c SHA256SUMS && ../node-v24.22.1-linux-x64/bin/node scripts/smoke-account.mjs --controllers --admin --allow-account-reset
```

**공개 서비스** · 관리자 포트는 서버와 관리 PC의 루프백에만 바인딩했다. 기존 `link-shared` 프로세스와 실행 파일 지문을 전후 대조했다. `/shared/healthz` 204, 미인증 기기 목록 401, 외부 PC 발급과 관리자 경로 404, 기존 루트·pilot 상태 조회 403을 확인했다. 상시 실행 서비스나 공개 경로를 추가하지 않았다. 시험을 철회할 때는 실행 종료 후 위 시험 전용 폴더만 정리한다.

2026-12-19 · 계정 한 개의 Link 등록 초기화 영향 미리보기 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `EFEE5C51446D76A7BE67104A0DF2CB57808E6933EE7D9B7451BBAF668A3B91A6`이다.

형식 검사·Clippy·Rust 테스트 64건, 기본 모의 시험, 공유 PC 시험 8종과 단말 시험 4종, 개발 문서 테스트 23건을 통과했다. 수정 문서의 상대 링크 315개를 확인했다. [계정 미리보기 검증표](#계정-미리보기-검증표)의 Chromium 시험에서 조회 키와 PC·휴대폰·Member 변경 키 모두 계정은 조회만 가능했다. 별도 `--admin-preview --game-start` 시험에서 소유자의 명령 10건·키 11건과 다른 계정의 명령 6건·키 7건을 확인했다. 조회 전후 등록 단말과 이력이 같았고 종료 후 임시 폴더가 사라졌다. 서울 서버·실제 등록·설치본과 월요일 검수본은 변경하지 않았다.

2026-12-19 · 시험 PC의 Member 한 명 해제 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `FE6ACA8165B3987100E11E35FF6240892B2759C55C4D3E096574244C7CF41F73`이다.

형식 검사·Clippy·Rust 테스트 63건, 기본 모의 시험, 공유 PC 시험 8종과 단말 시험 4종, 개발 문서 테스트 23건을 통과했다. 수정 문서의 상대 링크 302개를 확인했다. [Member 해제 검증표](#member-해제-검증표)에 모의 계정과 Chromium 결과를 정리했다. `--admin-preview --allow-member-reset --game-start`에서 조회·변경 키의 권한과 두 신청 상태를 확인하고 Enter로 종료한 뒤 임시 폴더가 사라졌다. 서울 서버·실제 등록·설치본과 월요일 검수본은 변경하지 않았다.

2026-12-19 · Member 한 명의 해제 영향 미리보기 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `9A0D00698612A3CB4AE6E797F7DF667722D79EA5C78977722430F87FB1EE0B65`이다.

형식 검사·Clippy·Rust 테스트 58건, 기본 모의 시험, 공유 PC 시험 6종과 단말 시험 4종을 통과했다. 개발 문서 테스트 23건과 수정 문서의 상대 링크 286개를 확인했다. 조회 키와 PC·휴대폰 변경 키로 Member 미리보기를 확인했다. 신청 철회와 나가기는 모의 계정의 기존 앱 API로만 진행했다. 서울 서버·실제 등록·설치본과 월요일 검수본은 변경하지 않았다.

2026-12-19 · 시험 휴대폰 한 대의 자격 해제 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `2892D19C7FAA7C3F11CD6F5489463ED2714834040EA158B74CCDAED8B934BABC`이다.

형식 검사·Clippy·Rust 테스트 57건과 기본 모의 시험을 통과했다. 공유 PC 시험 6종, 단말 시험 4종(기본·자동 설치·관리자 조회·휴대폰 해제), Chromium의 PC와 휴대폰 변경 화면을 확인했다. `--controllers --admin-preview --allow-phone-reset`에서 키별 권한을 대조하고 Enter로 종료한 뒤 임시 폴더가 삭제됐다. 개발 문서 테스트 23건과 수정 문서의 상대 링크 273개를 확인했다. 모의 계정과 발송기를 사용했다. 서울 서버·실제 등록·설치본은 변경하지 않았다.

2026-12-19 · 휴대폰 해제 영향 미리보기 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `F629496B0BD6EA0186C9583F3128661096A6A197BEDC1A7C06E4695CAD65A062`이다.

형식 검사·Clippy·Rust 테스트 54건, 개발 문서 테스트 23건과 수정 문서의 상대 링크 259개를 확인했다. 기본 모의 시험, 관리자 비활성·조회·PC 변경과 게임 실행 여부를 조합한 공유 PC 시험 6종, 단말 시험 3종(기본·자동 설치·관리자 조회)을 통과했다. PC 재등록 후에는 새 ID의 권한과 이전 계정의 보존 건수를 대조했다. Chromium 두 화면 폭에서 일시적인 조회 실패 후 자동 복구를 확인했다. 휴대폰 해제·재등록은 기존 앱 API와 모의 발송기로만 검증했다. 서울 서비스·실제 등록·설치본은 변경하지 않았다.

2026-12-19 · 등록 초기화 실행 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `CE84D1648479F10AE9A267DFA0979C71C552C93D3E82A2724F104509DD006FD4`이다.

형식 검사·Clippy·Rust 테스트 53건, 개발 문서 테스트 23건, 수정 문서의 상대 링크 245개를 확인했다. 기본 모의 시험과 관리자 비활성·조회·변경 각각에 게임 실행을 켜거나 끈 공유 PC 시험 6개 조합을 통과했다. `--admin-preview --allow-reset --game-start`로 연 1440px 화면에서도 성공 안내와 작업 이력, 다른 PC 한 대 유지와 로그아웃을 확인했다. Enter로 종료한 뒤 임시 DB와 두 키가 삭제됐다. 서울 서비스·실제 등록·설치본은 변경하지 않았다.

2026-12-19 · Windows x64, Rust 1.100.1, Node 24.22.1, `8ccb14a` 기반 작업본. Debug `link-server.exe` SHA-256은 `73C6571E1DD97919E4839982BAF75B404EF0CA1EC19AF21B8659887D17184EFA`이다.

형식 검사·Clippy·Rust 테스트 49건, 개발 문서 테스트 23건과 수정 문서의 상대 링크 231개를 확인했다. 기본 모의 시험과 관리자·게임 실행 설정 네 조합의 공유 PC 시험을 통과했다. `--admin-preview --game-start`로도 보존 건수를 대조했고 Enter로 종료한 뒤 임시 키 파일이 삭제됐다. 당시에는 미리보기까지만 제공했다. 서울 서비스와 실제 등록, 설치본은 유지했다.

2026-12-18 · Windows x64, Rust 1.100.1, Node 24.22.1에서 `8ccb14a` 기반 작업본을 빌드했다. Debug `link-server.exe`의 SHA-256은 `BBC8D5733D4F0D0EFCC19F030B9DCFEB9EA58CF6EA1A5E512AB464722B931CF8`이다.

Rust 형식 검사·Clippy·테스트 47건, 개발 문서 23건과 상대 링크 282개를 확인했다. 기본·공유 PC·게임 실행 시험과 관리자 활성 상태에서 게임 실행을 켠 경우와 끈 경우 모두 통과했다. Chromium에서 1440px 화면과 390px 폭을 확인했다. 별도 미리보기에서 모의 요청 49건을 읽고 Enter로 종료한 뒤 임시 키 파일이 사라진 것을 확인했다.

모의 Agent의 창 결과이며 실제 휴대폰 표시와 런처 웹 전환은 미확인이다. 서울 서비스, 설치본과 월요일 검수본은 변경하지 않았다.
