# 021 게임 정상 종료와 전환

**2026-12-26 · [v8 서버 배포](026-permissions.md#서울-dev-배포와-복구), 앱·PC 격리 검증** · [단독 게임 종료와 공유 제어](019-launcher-software.md#공유-게임-제어-검수)는 실제 프로세스·창과 웹 실행 화면의 같은 세션을 확인한다. 정상 종료 후 웹 홈과 모바일 양쪽을 대조한다. 동반 실행, 강제 종료 및 다음 제품 자동 전환은 계속 보류한다. 아래는 v7 관찰 기록이다.

**2026-12-18 · 읽기 전용 관찰 도구 완료 · 실제 관찰 대기 · 원격 종료·전환 보류** · [원격 제어 기획](../remote-control.md#게임-정상-종료와-전환) · [019 실기 검수](019-launcher-software.md#검수와-배포) · [020 결과 복구](020-pc-readiness.md#앱-재시작-후-명령-복구) · [인계 현황](../handoff.md)

**선행 작업** · [런처와 Link 연동 분리](019-launcher-refactor.md) 후 [휴대폰 소프트웨어 새로고침과 PC 직접 시작의 장비 판정](019-launcher-software.md#소프트웨어-새로고침과-런치모니터)을 실기에서 대조한다. 그때까지 게임 전환 실기는 보류한다. GameDay 업데이트는 별도 승인 후 진행한다.

**원격 종료 보류** · [019 전달본과 일반 Debug의 격리 시험](#종료-응답-대조)에서 WPF가 수락과 거부에 같은 값을 반환했다. [읽기 전용 검수 도구](#읽기-전용-실기-검수)를 추가했다. v7과 PC 탭, 배포본은 그대로다.

휴대폰 **PC 탭**에서 지금 쓰는 게임을 확인하고, 라운드와 연습 기록을 잃지 않고 다른 게임으로 옮긴다. 게임만 종료해도 런처와 Agent는 켜 둔다. **GSPro with VIEW를 첫 복합 실행 사례로 포함**한다.

## 제품 판단

| 기능 | 021 제안 | 사용자가 보는 결과 |
| --- | --- | --- |
| 게임 정상 종료 | 해당 휴대폰에서 Link로 시작한 게임에 한해 저장 상태와 종료 가능 여부를 확인한다. GameDay부터 검증하고 VIEW·Refine+·AIMY는 각각 판정한다. | 안전하게 닫을 수 있을 때 **게임 종료**를 표시한다. 진행 중이면 저장 방법을, 지원하지 않으면 PC에서 종료하는 방법을 안내한다. |
| 다른 게임으로 전환 | 현재 게임을 닫기 전과 닫은 뒤에 다음 게임의 실행 조건을 점검한다. 첫 버전은 종료와 다음 실행을 각각 확인받는다. | **게임 바꾸기 → VIEW 선택 → GameDay 종료 → VIEW 실행**. VIEW에 필수 업데이트가 있으면 GameDay를 유지한다. |
| GSPro with VIEW | 한 항목으로 선택하고 GSPro 본체, VIEW, GSPro와 장비 사이의 연결을 따로 확인한다. 실행 지원과 종료 지원은 별도로 연다. | 조합 전체가 준비돼야 **실행 중**이다. 우선 종료는 GSPro에서 직접 진행하고 앱에서 남은 항목을 확인한다. |

현재 [서울 v7](../integration/mobile.md#게임-실행-v7-api)은 네 제품의 단독 실행을 지원한다. 이 문서의 새 버튼, 조합과 권한은 모두 제안이다. PC 전원, 런처 종료, 강제 종료, 자동 저장 선택, 원격 설치·업데이트와 임의 프로그램 실행은 021 범위에서 제외한다.

## PC 탭에서의 흐름

**게임 종료** · PC 이름, 현재 게임과 함께 닫힐 항목을 표시한다. 예를 들어 “연습실 PC에서 GameDay를 종료할까요? 런처는 계속 켜져 있어요.”라고 묻는다. 사용자가 취소하면 아무 요청도 보내지 않는다. 저장·나가기 안내가 PC에 뜨면 사용자가 직접 결정한다. 확인창을 대신 누르거나 대기 시간이 지났다고 강제로 닫지 않는다.

**게임 바꾸기** · 실행 중인 카드에서 다음 게임을 고른다. 같은 게임과 같은 실행 방식이면 **이미 실행 중**으로 끝낸다. 다른 조합을 고른 경우도 아래 순서를 따른다.

1. **선택한 게임 점검** · 사용권, 설치, 필수 업데이트, 장비·화면 요구사항, 실행 방식 지원 여부를 조회한다. 현재 게임의 장비 사용과 다른 사용자의 점유를 구분한다. 다음 게임을 실행할 수 없거나 판단할 수 없으면 “VIEW 업데이트가 필요해요. GameDay는 계속 실행 중이에요.”처럼 이유를 알린다. 이 조회로 실행 권한은 생기지 않는다.
2. **현재 게임 종료** · 지원하면 종료할 게임과 다음 게임을 함께 보여 주고 확인받는다. 미지원이면 PC에서 기록을 저장하고 직접 종료하도록 안내한다. 진행 중인 라운드, 미저장 연습, 저장 중, 다른 사용자의 타석 이용, 잠금, 업데이트, 상태 미확인 시 원격 종료를 차단한다.
3. **종료 확인** · 제품의 정상 종료 결과와 해당 실행 건의 실제 종료를 대조한다. 장비 점유 해제와 필요한 화면 복원도 확인한다. 종료 요청 수락, 창 숨김, 통신 단절, 비정상 종료만으로 성공을 표시하지 않는다. PC에서 직접 닫은 경우 새 조회로 현재 상태를 보여 주고 원격 명령의 성공으로 기록하지 않는다.
4. **다음 게임 실행** · 이전 판정을 버리고 같은 PC에서 권한, 사용권, 장비·보정, 점유와 설치 상태를 새로 확인한다. 통과하면 **VIEW 실행**처럼 게임 이름을 표시하고 사용자가 눌렀을 때만 한 번 시작한다. 실행 직전에 다시 검사하고 실제 창 또는 준비 신호를 확인한다.

종료 전 취소하면 현재 게임을 유지한다. 종료 요청을 보낸 뒤에는 **다음 실행 취소**만 가능하다. 종료 후 새 게임이 막히면 “GameDay 종료됨 · VIEW 실행 안 됨 · 장비 연결 필요”처럼 결과를 나눠 표시한다. 이전 게임을 자동으로 다시 열지 않는다. 연결이 끊기거나 앱을 다시 열면 기존 명령의 결과만 복구한다.

## GSPro with VIEW

**선택** · 게임 목록에는 GSPro를 한 번만 표시한다. 지원되는 PC에서는 **VIEW와 함께** 또는 **커넥터만**을 선택한다. PC에 저장된 기본값을 보여 주되 이번 선택으로 PC 설정을 바꾸지 않는다. 선택한 조합을 지원하지 않으면 이유를 표시한다. VIEW가 빠진 다른 방식으로 자동 실행하지 않는다. GSPro with AIMY와 Refine+ with VIEW는 제품별 검증 후 추가할 후보로 둔다.

**실행 조건** · 해당 방식의 Uneekor 사용권, GSPro 활성화 상태, PC의 자동 실행 설정과 설치 파일, 장비 연결을 확인한다. VIEW와 함께 열 때는 VIEW의 설치·버전·사용권도 검사한다. GSPro 활성화 상태를 확인할 수단은 실기에서 검증해야 한다. 자동 실행이 꺼졌거나 필수 조건을 검증할 수 없으면 기존 게임을 유지하고 **PC에서 실행**을 안내한다. 앱이 실행 파일 경로나 인자를 전달하지 않는다.

**종료 순서** · GSPro가 실행 중일 때 VIEW나 장비 연결부터 닫지 않는다. PC의 자동 종료 설정은 원격 종료 동의로 쓰지 않는다. GSPro를 먼저 저장·종료한 뒤 남은 VIEW와 연결을 다시 확인한다. 이미 닫힌 항목은 건너뛰고, 다른 사용자가 쓰는 연결은 유지한다.

| 상황 | 앱 동작 |
| --- | --- |
| GameDay → GSPro with VIEW | 조합의 사전 점검을 모두 통과해야 GameDay 종료를 제안한다. 종료 후 다시 검사하고 **GSPro with VIEW 실행**을 받는다. GSPro 본체와 VIEW가 실행되고 해당 GSPro에 장비 연결까지 확인되면 완료한다. |
| GSPro with VIEW → GameDay | 먼저 GameDay의 준비 조건을 확인한다. **PC에서 GSPro 라운드를 저장하고 게임 안에서 종료해 주세요**를 표시한다. VIEW 기록도 확인하고 남은 VIEW와 연결을 PC에서 정리하도록 안내한다. **다시 확인**으로 타석이 비었을 때만 GameDay의 새 실행 절차로 넘어간다. |
| GSPro만 닫히거나 VIEW만 닫힘 | **VIEW 실행 중 · GSPro 종료됨** 또는 **GSPro 실행 중 · VIEW 종료됨**처럼 확인된 상태를 표시한다. 남은 프로그램을 닫거나 누락된 쪽을 다시 실행하지 않는다. 연결만 끊겼다면 **연결 확인 필요**로 표시한다. |
| 단독 VIEW → GSPro with VIEW 또는 그 반대 | 기존 VIEW에 임의로 연결하거나 동반 VIEW를 단독 실행으로 간주하지 않는다. 현재 실행을 정리한 뒤 새 조합을 선택한다. PC에서 미리 켠 VIEW는 사용자가 직접 정리한다. |
| 시작 프로그램만 열림, VIEW만 준비됨, 연결 실패 | 확인 중에는 항목별 진행 상황을 표시한다. 일부만 확인되면 **일부 실행됨**과 남은 조치를, 관찰할 수 없으면 **결과 미확인**을 표시한다. 중복 시작과 자동 정리를 막는다. |

예를 들어 아래 상태에서는 GameDay를 바로 시작할 수 없다.

```text
연습실 PC                         GSPro with VIEW
GSPro                             실행 중
VIEW                              실행 중
GSPro 장비 연결                   연결됨

다음 게임                         GameDay
PC에서 GSPro 라운드를 저장하고 게임 안에서 종료해 주세요.
                                  [다시 확인]  [전환 취소]
```

## 판단 근거

2026-12-18에 Link, WPF `f5c35d2` 기반 작업본과 런처 웹 `0cdab8cd5` 기반 작업본을 대조했다. 아래는 코드와 공개 문서에서 확인한 범위다.

- [Link 프로토콜](../../crates/protocol/src/lib.rs)의 제품 조회는 네 항목으로 고정돼 있다. [WPF의 StartSoftware](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)는 Link 요청에 동반 제품을 허용하지 않는다. [현재 실행 판정](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs)은 VIEW와 SubVIEW를 함께 보며 [단독 VIEW 시작 확인](../../../uneekor-launcher/UneekorLauncher/Link/Wpf/LinkGameWindow.cs)은 SubVIEW를 제외한다. 기존 실행 중 표시만으로 조합과 종료 대상을 정할 수 없다.
- [런처의 닫기 처리](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)의 `CloseSoftwareProcesses`는 `Kill`을 호출한다. [Terminate](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs)는 `app_exit`을 요청하지만 기본값이면 이후 강제 종료한다. [SendRequest](../../../uneekor-launcher/UneekorLauncher/Interface/AppServer/WebSocket.cs)의 요청 객체를 받는 함수는 응답 ID가 맞으면 실패 응답에도 참을 반환한다. 제품별 저장 보장과 거부 응답을 판별하는 별도 경로가 필요하다.
- [Uneekor의 GSPro 안내](https://uneekor.com/en-us/help-center/software/how-do-i-connect-to-view-with-gspro-or-just-run-gspro-without-view)와 [타사 프로그램 설정](https://uneekor.com/en-us/help-center/compatibility/how-do-i-install-and-play-third-party-golf-software-on-my-simulator)은 VIEW 동반 실행, 자동 실행·종료, GSPro 시작 프로그램을 설명한다. [런처 웹](../../../uneekor-launcher-web/src/features/software/actions/start-software.ts)은 `additionalSoftware`를 전달한다. WPF의 `StartThirdPartySoftwareFlow`는 자동 실행을 꺼도 연결과 VIEW 준비를 진행할 수 있고 이미 열린 VIEW도 감지한다. 요청 성공만으로 GSPro 실행을 확정할 수 없다.
- [GSPro Open Connect v1](https://gsprogolf.com/GSProConnectV1.html)에서 라운드 저장 완료나 게임 정상 종료를 확인하는 계약을 찾지 못했다. [GSPro 커넥터](../../../uneekor-launcher/UneekorLauncher/Interface/ThirdPartyConnector/AppConnectors/AppConnectorGSPro.cs)의 `SendQuit`은 장비 연결 해제를 알린다. [장비 닫기](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Shot.cs)에서 [DisconnectThirdParty(true)](../../../uneekor-launcher/UneekorLauncher/Interface/ThirdPartyConnector/CreatorThirdPartyConnectorAsync.cs)를 거치면 자동 종료 설정에 따라 외부 게임을 강제 종료할 수 있다. 이 경로는 Link의 정리 작업에도 사용하지 않는다.

## 구현 순서와 통과 조건

| 순서 | 작업과 담당 | 다음 단계로 넘어갈 근거 |
| --- | --- | --- |
| 1. 실행 상태 확인 | Link·WPF 담당이 019 실기와 함께 GameDay, 단독 VIEW, GSPro 커넥터만, GSPro with VIEW의 실행·수동 종료를 관찰한다. | 실행 전부터 있던 창, 실제 게임 본체, 동반 창, 장비 연결과 다른 사용자 점유를 구별한다. 조회 중 시작·종료·설정 변경이 없어야 한다. |
| 2. 정상 종료 | 게임 담당과 GameDay의 대기·라운드·저장·거부·종료 신호를 합의하고 시험한다. 같은 기준으로 VIEW·Refine+·AIMY를 따로 검증한다. | 제품이 종료 직전에도 저장 상태를 검사하고 거절할 수 있어야 한다. 정상 종료 증거와 기록 보존을 확인한 제품·버전만 버튼을 연다. 나머지는 PC 안내를 유지한다. |
| 3. 전환 | Link·모바일 담당이 GameDay → VIEW를 첫 사례로 연결한다. 반대 방향은 VIEW 종료 지원에 따라 PC 안내 또는 원격 종료를 쓴다. | 사전 점검 실패 시 현재 게임 유지, 종료 후 조건 변경 시 새 게임 차단, 명시적 실행 한 번과 실제 창 한 개를 검증한다. |
| 4. GSPro 조합 실행 | WPF·런처 웹 담당이 자동 실행·종료 설정별로 연결과 VIEW의 수명을 분리하고 모바일에 조합별 상태를 제공한다. | 실행과 실패 정리 도중 기존 프로그램 강제 종료가 없고 양방향 전환을 실기에서 확인한 방식만 개방한다. GSPro 원격 종료는 별도 저장·종료 계약을 확보할 때까지 보류한다. |

**첫 검수** · 사용하지 않는 시험 PC에서 GameDay 대기 화면과 라운드 중 상태를 구별할 수 있는지 먼저 확인한다. 이어 GSPro 자동 실행·자동 종료 각각 켬/끔, VIEW 동반 여부를 바꿔 시작 전, 실행 후, 한쪽만 닫은 뒤, 모두 종료한 뒤의 상태를 기록한다. 제품 버전, 실행 출처, 창 역할, 장비 점유, 저장·거부·정상 종료 신호 유무만 남긴다. 확인할 수 없는 값은 미확인으로 둔다.

## 계약과 복구 원칙

- **권한과 대상** · 런처와 같은 계정으로 로그인한 등록 Owner 단말만 새 조작을 요청한다. 첫 버전은 해당 단말이 Link로 실제 시작한 건만 원격 종료한다. PC에서 수동으로 실행했거나 이미 떠 있던 프로그램, 출처가 불분명한 실행 건은 보호한다. WPF가 Windows 세션, 런처 인스턴스, 제품·동반 역할, 프로세스 생성 시점과 연결을 대조한다. 휴대폰에는 실행 건을 가리키는 임시 식별자와 상태만 전달한다.
- **종료 요청** · 자사 게임은 해당 인스턴스에 한 번만 전달하는 `app_exit`을 첫 검증 후보로 둔다. 게임이 종료 직전 상태를 다시 확인하고 수락·거부·PC 확인 필요를 구별해 응답해야 한다. 이 신호를 제공하지 못하면 PC 안내만 제공한다. 응답이 없으면 기존 요청의 결과를 확인하고 다른 종료 수단을 시도하지 않는다.
- **판정과 경합** · [현재 점유 검사](../../../uneekor-launcher/UneekorLauncher/Software/Availability/LocalChecks.cs)는 실행 중인 게임 자체도 점유로 본다. 사전 점검과 종료에 한해 확인한 대상의 점유만 따로 식별한다. Live Range와 다른 연결, 판정 불가는 계속 차단한다. PC별로 시작·종료·업데이트를 한 번에 하나만 수행하고 단계 사이에 수동 실행, 계정·단말·런처·장비·설정 변경이 있으면 중단한다. 확인한 실행 건이 교체되면 새 게임에 이전 종료 요청을 적용하지 않는다.
- **호환성** · v7의 네 제품과 [기존 실행 조건](../integration/mobile.md#실행-전-재검사와-중복-방지)을 유지한다. 다음 버전에서 현재 실행 조회, 제품별 종료, 조합 실행 지원 여부를 따로 협상한다. 이전 버전에는 새 버튼을 노출하지 않는다. 상세 정보는 해당 요청 단말에 한정한다. 서버·Agent·WPF·모바일의 명령명과 형식은 첫 검수 후 설계한다.
- **전환과 재시도** · 종료와 시작은 서로 다른 명령 ID와 요청 키를 사용한다. 같은 의도의 재전송은 기존 결과를 돌려주고 대상 실행 건·조합이 다르면 같은 키를 거절한다. [서버의 실행 판정](../../crates/server/src/software.rs)은 새 조회로 한 번만 사용한다. 허가 후 단절은 미확인으로 두고 [020 복구](020-pc-readiness.md#앱-재시작-후-명령-복구)로 같은 ID를 조회한다. 종료 미확인 상태로 전환을 이어가지 않는다.
- **중단과 원복** · 제품별 새 조작을 독립적으로 중단할 수 있게 한다. 신규 허가를 차단하고 이미 보낸 명령은 결과만 확인한다. 기존 등록·명령 이력과 v7을 유지한다. 공개 배포는 실기 검수 후 별도로 결정한다.

## 읽기 전용 실기 검수

Windows x64에서 런처와 같은 Windows 사용자로 실행한다. [VerifyGames](../../windows/VerifyGames/WindowsProbe.cs)는 서버·장비에 연결하지 않는다. 설치 정보와 실행 중인 프로세스의 대표 창을 읽고, 별도 명령으로 [런처 로그](../../windows/VerifyGames/LauncherLog.cs)에서 지정한 신호만 추린다. 원문, 경로, PID, 소켓 ID와 계정 정보는 출력하지 않는다.

```powershell
dotnet run --project windows/VerifyGames -- --self-test
dotnet run --project windows/VerifyGames -- --build
dotnet run --project windows/VerifyGames -- --watch 180
dotnet run --project windows/VerifyGames -- --logs 20261217
```

- **실행본 대조** · [`--build`](../../windows/VerifyGames/LauncherBuild.cs)는 Agent 설정과 같은 세션의 런처 경로 일치 여부, 각 위치의 DLL 해시와 시작 후 변경 여부를 표시한다. 메모리에 올라간 DLL을 읽지는 않는다. [월요일 검수표](019-qa-prep.md#12월-21일-현장-기록)와 함께 사용한다.
- **시작 전** · 인자 없이 실행하면 한 번 조회한다. `--watch`는 1~3600초 동안 약 1초 간격으로 확인하고 첫 상태·변경·마지막 상태를 출력한다. 검수 시작 전 켜져 있던 프로세스는 `existing=true`다. 같은 관찰 중 Windows 세션·PID·생성 시각이 달라지면 새 `instance`로 구분한다. 다른 세션은 `session=other`로만 표시한다. 새 번호가 생겨도 실행 출처나 소유권은 미확인이다.
- **019 검수 지원** · AIMY의 일반·개발 창, Refine과 Refine+의 실행 파일·창·소켓을 구분한다. 허용하는 제목·창 클래스가 다르면 `other`로 남긴다. 기존 13건에 경로·해시와 새 제품 구분을 추가한 [모의 검사](../../windows/VerifyGames/Checks.cs) 20건을 통과했다.
- **실기 대조** · 사용하지 않는 시험 PC에서 [019 실행 검수](019-launcher-software.md#검수와-배포)와 함께 진행한다. 등록된 Owner 휴대폰에서 GameDay를 한 번만 요청한다. 실행 전, 대기, 시험 라운드, 저장 중, PC에서 직접 저장·종료한 시각을 적고 [020 복구](020-pc-readiness.md#검증-기록과-인계) 전후에 같은 실행 건인지 확인한다. 확인할 수 없는 상태는 미확인으로 둔다. 종료 거부 시험은 게임 담당과 해당 버전의 저장 보호 동작을 합의한 뒤에 진행한다.
- **기록 대조** · `--logs`에는 런처 로그 파일이 **생성된 UTC 날짜**를 넣는다. 예를 들어 12월 18일 08시 KST에 시작한 런처라면 위 날짜를 사용한다. 파일별 `log`와 연결별 `Connection`은 이 출력 안에서만 비교한다. 다른 클라이언트는 `other`로 접속·단절만 표시한다. 창과 연결을 시각만으로 한 실행 건에 귀속하지 않는다. Debug 전용 로그 누락이나 짧은 상태 변화, 대표 창이 아닌 팝업은 놓칠 수 있다.

| 관찰 대상 | 구분할 근거 | 남는 한계 |
| --- | --- | --- |
| GameDay | 시작 파일과 `shipping` 프로세스, `UnrealWindow` 창을 따로 확인한다. [WPF](../../../uneekor-launcher/UneekorLauncher/Interface/AppServer/WebSocket.cs)는 `report_activity_menu`와 `report_activity_exit` 등을 받아 활동 보고로 전달한다. | 활동 보고에는 현재 저장 상태와 특정 종료 요청의 완료를 보증하는 계약이 없다. 소켓 단절과 창 소멸도 정상 종료를 보장하지 않는다. |
| VIEW | `VIEW`와 `SubVIEW`의 이미지 위치·창을 구분한다. [동반 실행](../../../uneekor-launcher/UneekorLauncher/WebViewModule/Module/Software.cs)도 기본 `VIEW.exe`를 열거나 기존 창을 발견하면 실행을 생략할 수 있다. | 단독·동반 여부는 실행 당시 선택과 실제 인스턴스를 대조한다. 자동 실행 설정과 창만으로 단정하지 않는다. |
| GSPro | `GSPLauncher`, `GSPconnect`, `Core\GSP` 또는 `Core\GSPv4` 아래 본체를 따로 본다. [커넥터](../../../uneekor-launcher/UneekorLauncher/Interface/ThirdPartyConnector/AppConnectors/AppConnectorGSPro.cs)는 Uneekor Connect 창을 찾고 로컬 TCP 연결을 시도한다. | 창 탐지, TCP 접속, 장비와 해당 게임의 실제 연동을 따로 확인한다. `connector_quit_requested`는 게임 종료 결과가 아니다. |

**12월 18일 런처 실행 전** · 관리 PC에서 Agent 0.19.2만 실행 중이었다. GameDay 2026.7.21, VIEW 2026.6.12와 두 위치의 GSPro 본체 파일을 확인했다. GSPro 실행 경로와 자동 실행·종료는 레지스트리에 지정되지 않았다. 기존 런처 로그 138개(UTC 생성일 11월 9일~12월 17일)에서 VIEW 접속 4건, GSPro 커넥터 초기화 2건을 확인했다. 두 차례 모두 커넥터 창 탐지 실패가 기록됐다. 이 형식으로 식별한 GameDay 접속은 0건이었다. 과거 기록으로 현재 사용권·타석 점유나 제품의 신호 지원 여부를 판정하지 않았다.

## 종료 응답 대조

**2026-12-18 · 격리 검증** · [VerifyWpf](../../windows/VerifyWpf/GameReplies.cs) 전용 프로세스에서 WPF의 `SendRequest`가 생성한 `app_exit` 요청을 메모리 안의 모의 연결 하나가 받았다. 실제 게임·소켓·런처 UI·Agent 프로필은 사용하지 않았다. [019 Windows ZIP](019-launcher-software.md#v7-전달-파일) 안의 런처 DLL과 시험 DLL의 SHA-256이 일치했다(`7212e12e5d9ea2b6b72e0b980e81305bb7793153e88d13aeb0d4226736583587`). 일반 Debug 3.0.4.0에서도 같은 결과가 나왔다.

| 모의 응답 | 두 빌드의 반환값 |
| --- | --- |
| 같은 ID, 같은 메서드, 수락 | `true` |
| 같은 ID, 같은 메서드, 거부 | `true` |
| 같은 ID, 다른 메서드 | `true` |
| 다른 ID 또는 무응답 | 각각 `false` |

[현재 구현](../../../uneekor-launcher/UneekorLauncher/Interface/AppServer/WebSocket.cs)은 응답 검증 결과를 로그에만 쓰고 ID가 같으면 참을 반환한다. [예제 클라이언트](../../../uneekor-launcher/AppInterfaceClient/AppInterface/Client.cs)도 종료 이벤트 호출 전에 성공을 회신한다. 이 예제는 실제 GameDay의 동작을 증명하지 않는다. 반환값만 바꾸면 [기존 Terminate](../../../uneekor-launcher/UneekorLauncher/Software/Util.cs)가 거부 후에도 요청을 반복할 수 있다. 기존 경로를 유지하고 021에서는 재사용하지 않는다.

아래 검사는 [격리 WPF 빌드](../legacy.md#pc-공유-wpf와-webview2-검증) 디렉터리를 사용한다. 019 전달본을 만든 PC에서는 첫 줄로 해당 디렉터리를 지정할 수 있다. 종료 코드 3은 응답 구분 실패다. 코드 0도 모의 응답 구분까지만 확인한다.

```powershell
$env:LINK_WPF_DIR = (Get-Content -LiteralPath 'target/release-019-v7/wpf-dir.txt' -Raw).Trim()
dotnet build windows/VerifyWpf/VerifyWpf.csproj --artifacts-path target/check-021
dotnet target/check-021/bin/VerifyWpf/debug/VerifyWpf.dll --game-replies
```

**12월 18일 재검사** · 일반 Debug DLL(`CDAB06A6…AEDE`) 복사본에서도 같은 ID의 거부·메서드 불일치에 참을 반환했다. 격리 검사의 종료 코드는 3이었다. 읽기 전용 관찰 도구의 모의 검사 13건은 통과했다.

**다음 결정** · GameDay 담당과 대기·라운드·저장 중 상태, 종료 직전 재검사, 거부·PC 확인 필요·수락 응답과 저장 후 정상 종료 완료를 같은 실행 건에서 확인할 방법을 정한다. 검증 전에는 PC 직접 종료 안내를 유지한다.

## 검수 기록

**최신 검수본** · [12월 21일 Windows ZIP](019-qa-prep.md#검수본과-확인-결과)의 `tools/VerifyGames.exe`는 AIMY·Refine+ 구분을 포함한 모의 검사 20건을 통과했다. `--build`로 실행본을 먼저 확인한다. 아래 13건은 초기 검증 기록이다.

12월 18일 Windows x64에서 두 검수 도구의 빌드와 [관찰 모의 검사](../../windows/VerifyGames/Checks.cs) 13건, 기존 WPF 제품 판정·시작 검사 189건을 통과했다. 실제 게임을 실행하거나 종료하지 않았다. 설치·등록과 서울 서비스 변경은 없다.

**Pixel 실기** · 11:35:50 KST에 런처 프로세스 한 건이 새로 나타났고 [앱 재시작 후](020-pc-readiness.md#pixel-결과-복구)에도 유지됐다. [Pixel과 PC의 제품 판정](019-launcher-software.md#pixel-제품-판정)에서 GameDay 사용권은 유효했지만 필수 업데이트로 실행할 수 없었다. 시작 요청과 게임 프로세스 생성은 없었다. PC의 GameDay 업데이트 후 제품을 다시 조회해 실행 가능할 때 [대기·라운드·저장 상태 관찰](#읽기-전용-실기-검수)을 이어간다.

| ID | 시험 상황 | 통과 기준 | 결과 |
| --- | --- | --- | --- |
| R1 | 독립 VIEW·동반 VIEW·기존 수동 실행·동명 게임 재시작 | 실제 조합과 실행 건을 구분하고 다른 프로그램을 건드리지 않는다. | [창·실행 건 모의 검사](#읽기-전용-실기-검수) 통과. 실제 조합 대조 대기 |
| R2 | 대기, 라운드·연습 중, 저장 중, 종료 거부, 응답 유실, 비정상 종료 | 허용된 대기 상태에서만 정상 종료한다. 기록 보존과 런처·Agent 유지를 확인한다. | [기존 WPF의 거부 응답 구분 실패](#종료-응답-대조). GameDay 실기 전 |
| R3 | 전환 전 사용권·업데이트 문제, 종료 후 장비 단절, 중간 취소 | 종료 요청 전에는 현재 게임을 유지한다. 종료 요청 후 취소하거나 장비 연결이 끊기면 다음 게임을 실행하지 않는다. | 미검증 |
| R4 | GSPro 양방향 전환, 자동 실행·종료 설정 조합, 일부 실행·종료, 연결만 끊김 | 실제 본체·VIEW·장비 연결을 대조한다. 강제 종료, 중복 실행, 임의의 다른 조합 실행이 없다. | 기존 커넥터 로그 대조. 조합·전환 실기 전 |
| R5 | Member·다른 단말, 권한 회수, PC 잠금, Live Range, 동시 탭·수동 조작 | 권한과 점유를 다시 검사한다. 진행 중인 샷 수신과 다른 사용자의 세션을 보호한다. | 미검증 |
| R6 | 허가 전후 망 단절, 앱·런처 재시작, 구버전과 기능 중단 | 같은 ID로 결과만 복구한다. 자동 재시도·예약 실행이 없고 기존 v7 기능을 유지한다. | 미검증 |
