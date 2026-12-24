# 023 관리자 페이지에서 Windows Agent 배포

**2026-12-22 · Windows 격리 통합 검수 완료** · [서울 DEV 구성과 #4 결과](023-agent-release.md#재개-순서) · [핵심 개발 판정](023-auto-update.md#핵심-개발-완료-판정) · [사내 채널별 검수 대기](#사내-채널-검수)

[관리자 페이지](023-link-admin.md) · [Agent 업데이트 기획](023-auto-update.md) · [사내 검수 범위](022-023-pilot.md) · [현재 인계](../handoff.md)

이 문서는 임시 관리자 키를 쓰는 Windows 격리 시험을 다룬다. [12월 20일 21:01 KST 서울 웹](023-admin-web.md#서울-개발용-로그인-정책-배포)에는 Agent 배포가 없었다. [12월 21일 서울 DEV](023-agent-release.md#서울-dev-배포-기록)는 개인 관리자 로그인과 서명된 패키지를 사용한다. 아래 시험 키와 설정은 서울에 적용하지 않는다. [상태 보고와 정기 정책 조회 분리](023-agent-release.md#상태-보고와-정기-정책-조회-분리)는 로컬 검증만 마쳤다.

## 격리 시험

**2026-12-24 · 기존 빌드로 재검증** · `-SkipBuild`로 임시 PC의 DEV·QA 분리, 응답 지연, 재접속 후 최신 정책 적용, 중지·복귀와 교체 1회를 확인했다. 일반 배포는 보류 후 60,033ms에 재조회했다. `target/debug/link-server.exe` `210DB3CB…2B4CCA`와 `target/qa-023-managed`의 A·B EXE `B734B7B3…FC1005`·`840F643C…1A70F2`, 감시 도구·모의 런처 DLL `E47D1943…7B4659`·`06352C72…3F53D3`을 사용했다. 서울과 실설치본은 변경하지 않았다.

Windows x64에서 Rust MSVC, .NET 8 Windows Desktop SDK, Node 24, [공유 PC 시험 의존성](../legacy.md#pc-공유-로컬-검증)과 인접 런처의 검증용 소스를 준비한다. OpenSSL과 Caddy가 PATH에 없으면 `OPENSSL`, `CADDY`에 실행 파일 절대 경로를 지정한다. 브라우저 검사는 `LINK_ADMIN_BROWSER`에 설치한 Chromium과 맞는 playwright-core 디렉터리를 지정하면 추가된다.

**12월 21일 검증 PC** · Cargo가 PATH에 없으면 `target/.rustc_info.json`에 기록된 stable MSVC 도구와 `%TEMP%\uneekor-link-rust-78a9f64d` 아래의 `cargo`·`toolchains` 캐시가 남아 있는지 확인한다. 각각 `CARGO_HOME`·`RUSTUP_HOME`으로 쓰고 stable의 `bin`을 현재 세션 PATH에 추가했다. OpenSSL은 Git의 `usr\bin\openssl.exe`, Caddy는 `target/caddy-2.11.9/caddy.exe`를 썼다. 제한된 세션에서 모의 QR 연결이 시간 초과돼 Windows 사용자 세션에서 임시 프로필로 검증했다.

~~~powershell
.\scripts\verify-deployments.ps1
.\scripts\verify-deployments.ps1 -SkipBuild -Preview
~~~

첫 명령은 서버, A·B 시험 Agent, 모의 런처와 업데이트 도구를 빌드하고 로컬 시험을 실행한다. [자동 시험](../../scripts/account-qr/deployments.mjs)은 루프백에서 배포 저장부터 첫 정책 요청까지의 시간을 측정한다. A 다운로드를 지연하거나 마지막 교체 허가 직전에 정책을 바꿔 기존 B가 유지되는지도 검사한다. [재접속 시험](023-agent-release.md#재접속-시-누락-복구)에서는 감시 도구와 QA 연결을 유지한 채 DEV 소켓만 끊고 A 배포 후 중지 또는 B 복귀를 저장한다. 다음 heartbeat까지 알림과 정책 확인 횟수, 실행 파일과 교체 기록을 대조한다.

[필수 배포 보류 시험](023-agent-release.md#필수-배포-보류-해소-감지)은 등록된 임시 PC에서 [모의 런처](../../windows/Verify/Program.cs)를 다시 연다. B 배포를 보류한 A로 장비를 조회하고 모의 런처를 정상 종료한다. 필수는 종료 후 15초 안에, 일반은 보류 보고부터 1분 뒤에 첫 정책 요청이 도착하는지 검사한다. 중지·복귀 시에는 A의 파일과 교체 기록이 유지돼야 한다. 이전 시험본을 재사용할 때는 `--registered-launcher`가 포함된 VerifyShared를 빌드한다.

[확인 응답 지연 시험](023-agent-release.md#필수-배포-중-미확인-명령-결과)은 같은 절차에서 장비 조회의 `result_ack`만 중계기에 보관한다. 기존 Agent를 확인하는 도중과 30초 대기가 끝난 뒤에 각각 응답을 전달한다. 응답 전에는 교체 예약이 없어야 한다. 필수 배포는 응답 후 15초 안에 최신 정책 확인을 재개하고, 일반 배포는 원래 1분을 기다려야 한다. 응답 전에 중지하거나 A로 복귀하면 A와 직전 교체 기록을 유지한다. 각 경우에 같은 요청 키를 다시 보내 서버 결과, 로컬 저널, 실행 시작 메시지 수와 모의 런처 호출 횟수를 대조한다.

[다운로드 중 조회 시험](023-agent-release.md#다운로드-중-완료된-조회)은 B가 실행 중인 PC에 필수 A를 지정한다. 중계기는 A를 절반만 보낸 뒤 B의 `launcher.status` 결과가 저장되면 확인 응답을 잡아 두고 나머지를 전송한다. 응답 전에는 예약과 최종 허가가 없고 B와 직전 교체 기록·백업이 유지돼야 한다. 응답 후 15초 안에 정책을 다시 조회해 A를 한 번 적용하는 경우와 중지·복귀로 B를 유지하는 경우를 구분한다. 예약 거절과 불완전한 예약 응답은 별도로 검사한다.

[예약 요청 중 조회 시험](023-agent-release.md#예약-요청-중-완료된-조회)은 필수 A의 첫 `reserve`를 서버에 전달하기 전에 같은 조회를 완료한다. `result_ack`만 보류한 채 예약을 전달하고 서버가 발급한 티켓과 해제 요청·응답을 대조한다. 이때 `check`와 `stopped` 없이 한 번만 해제해야 한다. B의 연결과 잠금, 교체 기록·백업, 같은 요청 키의 결과를 검사한다. 응답 후 정책을 다시 확인해 A를 적용할 때는 같은 세션의 새 시도 ID를 사용해야 한다. 응답 전에 중지하거나 B로 복귀하면 새 예약이 없어야 한다.

**[교체 확정 전 차단 만료](023-agent-release.md#교체-확정-전-180초-차단-만료)**는 빌드 후 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry`로 따로 실행한다. 기존 시험본과 서버 경로를 환경 변수로 지정했다면 `node scripts/smoke-account.mjs --deployments --admin --confirmation-expiry`를 사용한다. 임시 DEV PC 한 대에서 B의 첫 연결을 늦추고 감시 도구를 중단한다. 서버에 저장된 차단 기한 180초를 실제로 기다린다.

[만료 후 새 조회](023-agent-release.md#차단-만료-후-서버에서-실행-중인-조회)의 결과 보고와 확인 응답을 순서대로 지연한다. 서버가 조회를 실행 중으로 표시할 때와 결과를 저장했을 때 감시 도구를 각각 다시 시작한다. 두 경우 모두 B의 첫 연결, 교체 기록, 백업과 미확인 결과가 유지돼야 한다. 확인 응답을 전달한 뒤 B의 교체 확정은 1회, 같은 키의 명령 재실행은 0회여야 한다.

**[2분 정상 확인 중단과 재개](023-agent-release.md#2분-정상-확인-중단과-재개)**는 `.\scripts\verify-deployments.ps1 -ConfirmationExpiry -FullConfirmation`으로 빌드하고 실행한다. 같은 빌드는 `-SkipBuild`로 재사용한다. 별도 시험본을 쓸 때는 위 Node 명령의 `--confirmation-expiry` 뒤에 `--full-confirmation`을 넣는다. 감시 도구를 중단하는 시험에는 아래 `-DisconnectResult` 또는 `-DisconnectAck`를 추가할 수 있다.

1. 독립 Debug 도구의 임시 프로필에서만 `LINK_TEST_FULL_CONFIRMATION=1`을 전달한다. B의 첫 연결을 허용하고 온라인 상태에서 5초 간격으로 대기 보고를 3회 이상 받은 뒤 감시 도구만 중단한다. 교체 기록은 이때 `Prepared`다.
2. 같은 180초 차단과 만료 후 조회를 검증한다. 조회 결과와 확인 응답을 각각 보류한 상태에서 감시 도구를 다시 시작한다. B와 A 백업, 원래 교체 기록·티켓과 미확인 저널을 유지해야 한다.
3. 응답을 전달하고 완료 저널을 대조한다. 119초 시점에도 교체가 미확정이고, 응답 후 첫 정상 검사부터 연속 120초 이상 지나야 `verified`를 한 번 보고해야 한다. 재기동 후에도 같은 키의 명령은 다시 실행되지 않아야 한다.

**[결과 전송 중 단절과 재접속](023-agent-release.md#결과-전송-중-단절과-재접속)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -DisconnectResult`로 실행한다. 별도 시험본을 쓰면 위 Node 명령 끝에 `--disconnect-result`를 붙인다. 감시 도구를 다시 시작한 뒤 중계기가 첫 `finished`를 서버에 전달하지 않고 B의 소켓만 끊는다.

- 오프라인에서도 저널 잠금이 유지되고, 같은 키로 요청하면 같은 ID의 `unknown / interrupted`가 반환돼야 한다.
- 재접속 후 B가 저널에서 다시 보낸 결과와 관찰 시각을 대조한다. 명령의 접수 시각과 실행 기한은 바뀌지 않아야 한다.
- 서버가 보낸 `result_ack` 한 건을 보류하는 동안 교체 기록·백업·미확인 저널을 보존해야 한다. 응답을 전달하면 명령 재실행 없이 한 번만 교체를 확정해야 한다.

**[서버 저장 후 확인 응답 유실](023-agent-release.md#서버-저장-후-확인-응답-유실)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -DisconnectAck`로 실행한다. 별도 시험본에서는 위 Node 명령 끝에 `--disconnect-ack`를 붙인다. `-DisconnectResult`와 함께 쓸 수 없다.

1. 첫 `finished`를 서버에 전달하고 `result_ack`를 잡아 둔다. 단건 조회와 같은 키 재전송으로 `succeeded / launcher_stopped`를 확인한 뒤 B의 소켓만 끊는다.
2. 오프라인과 재접속 후에도 명령 ID·결과·관찰 시각(`observed_at_ms`)·서버 기록 시각(`updated_at_ms`)이 처음 저장된 값과 같아야 한다. 재접속한 B가 저널에서 같은 결과를 다시 보내면 두 번째 확인 응답도 보류한다.
3. 감시 도구를 재시작해도 교체 기록·백업과 미확인 저널을 유지해야 한다. 두 번째 확인 응답만 전달한 뒤 저널 완료, 교체 확정 1회와 명령 재실행 0회를 확인한다.

**[2분 정상 확인 중 짧은 단절](023-agent-release.md#2분-정상-확인-중-짧은-단절)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -ShortDisconnect`로 실행한다. 별도 시험본은 `node scripts/smoke-account.mjs --deployments --admin --confirmation-expiry --full-confirmation --short-disconnect`를 쓴다. 독립 Debug 도구에서만 지원하며 다른 단절 옵션과 함께 쓸 수 없다. 약 3분 걸린다.

1. B의 정상 보고 3건 뒤 명령 소켓만 끊는다. 감시 도구가 보낸 정책 보고에 서버가 `online: false`로 응답하면 즉시 재접속을 허용한다. 첫 정상 보고부터 155초 안에 같은 검사에서 교체를 마쳐야 한다.
2. 재접속 후 첫 정상 보고에서 119초가 지나도 `Prepared`, A 백업과 원래 티켓이 남아야 한다. 연속 120초를 확인한 뒤 `Committed`와 `verified` 보고를 확인한다.
3. 중계기에서 `release`를 잠시 보류하고 새 키로 `launcher.status`를 보낸다. `409 update_in_progress`를 받고 키가 저장되지 않았는지 확인한다. 원래 티켓 해제 성공 직후 같은 키로 다시 보내 180초 만료 전에 한 번 접수되는지 검사한다. 감시 도구를 재기동한 뒤에도 같은 ID와 결과, 저널을 유지하고 명령을 다시 실행하지 않아야 한다.

**[티켓 해제 응답 유실](023-agent-release.md#티켓-해제-응답-유실)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -ShortDisconnect -LoseReleaseReply`로 실행한다. 별도 시험본은 위 Node 명령의 `--short-disconnect` 뒤에 `--lose-release-reply`를 붙인다. 약 4분 걸린다.

1. [중계기](../../scripts/account-qr/deployments.mjs)가 원래 티켓의 해제 요청을 서버로 전달한다. 서버의 HTTP 200과 티켓을 기록한 뒤 감시 도구에 응답 본문의 첫 글자만 전달한다.
2. 서버의 차단 기록이 사라지고 감시 도구에 `Pending`이 남은 상태에서 앞서 거절된 키의 조회가 성공해야 한다. 감시 도구를 재시작하지 않고 1분 뒤 같은 세션·시도 ID의 해제 요청을 확인한다.
3. 서버가 `409 transition_changed`로 응답하면 로컬 티켓이 비워져야 한다. 두 번째 `verified` 보고 후에도 교체 기록의 내용과 수정 시각, B 연결과 A 백업을 유지해야 한다. 감시 도구를 다시 시작해도 재예약과 명령 재실행이 없어야 한다.

**[티켓 해제 요청 전달 전 503](023-agent-release.md#티켓-해제-요청-전달-전-503)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -ShortDisconnect -FailReleaseRequest`로 실행한다. 별도 시험본은 위 Node 명령의 `--short-disconnect` 뒤에 `--fail-release-request`를 붙인다. 응답 유실 옵션과 함께 쓸 수 없다. 약 4분 걸린다.

1. 중계기가 첫 `release`를 서버에 전달하지 않고 503을 반환한다. B의 `verified` 보고와 로컬 `Pending`, 서버의 원래 티켓과 차단 기한이 유지돼야 한다.
2. 해제 직전, 503 직후, 180초 만료 직전에 같은 키로 보낸 `launcher.status`는 모두 `409 update_in_progress`로 거절되고 키가 저장되지 않아야 한다. 만료 후 감시 도구가 재시도하기 전에 같은 키로 한 번만 접수돼야 한다.
3. 첫 503에서 1분 뒤 감시 도구가 같은 티켓으로 해제를 재시도해야 한다. `409 transition_changed`에서 로컬 티켓이 비워지고, 두 번째 정상 보고와 감시 도구 재기동 후에도 교체와 명령을 반복하지 않아야 한다.

**[503 직후 감시 도구 재시작](023-agent-release.md#503-직후-감시-도구-재시작)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -ShortDisconnect -RestartAfterReleaseFailure`로 실행한다. 별도 시험본은 위 Node 명령의 `--short-disconnect` 뒤에 `--restart-after-release-failure`를 붙인다. 응답 유실이나 감시 도구를 유지하는 503 옵션과 함께 쓸 수 없다. 약 3분 걸린다.

1. 첫 해제 요청에 503을 반환하고 로컬 `Pending`과 서버의 원래 차단 기한을 확인한 뒤 임시 감시 도구만 다시 시작한다.
2. 재시작한 도구의 해제 요청을 잠시 보류한다. 동일한 티켓·교체 기록·차단 기한과 B의 연결·A 백업을 대조한다. 같은 키의 `launcher.status`는 계속 거절돼야 한다.
3. 두 번째 해제에 200을 받고 서버 차단과 로컬 티켓이 사라지는지 확인한다. 원래 180초 기한 전에 같은 키로 조회가 한 번 접수되고, 재예약·교체 재확정·명령 재실행이 없어야 한다.

**[2분 정상 확인 중 장시간 단절](023-agent-release.md#2분-정상-확인-중-장시간-단절)**은 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -LongDisconnect`로 실행한다. 별도 시험본은 `node scripts/smoke-account.mjs --deployments --admin --confirmation-expiry --full-confirmation --long-disconnect`를 쓴다. 독립 Debug 도구에서만 지원하며 다른 단절 옵션과 함께 쓸 수 없다. 실제 대기 시간을 포함해 약 6분 걸린다.

1. B가 온라인으로 정상 응답하면 임시 PC의 명령 소켓만 끊는다. 감시 도구가 계속 보내는 5초 간격 정책 보고에 서버가 `online: false`로 응답하는지 확인한다. 155초 대기 한도를 넘기면 `Prepared`가 `WaitingForConnection`으로 바뀌고 B 실행본, A 백업과 원래 티켓이 남아야 한다.
2. 기존 키로 A의 결과를 복구한다. 새 키는 180초 만료 직전 `409 update_in_progress`, 만료 후에도 오프라인이면 `409 device_offline`이어야 한다. 거절한 키는 DB에 남지 않아야 한다. B의 재접속을 허용하고 직전에 거절한 키로 런처 상태를 조회한다.
3. 감시 도구의 자동 재검사를 기다린다. 재접속 후 첫 정상 보고부터 119초에도 미확정이고, 연속 120초 이상 지난 뒤 한 번만 확정해야 한다. 만료된 티켓의 해제는 `409 transition_changed`다. 새 예약이나 같은 키의 재실행이 없는지 명령 이력과 저널, 시작 메시지로 확인한다.

### v7 조회 중 감시 도구 재시작

기존 시험본으로 `.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -NoResultDelay`를 실행한다. 빌드가 필요하면 `-SkipBuild`를 뺀다. 별도 시험본을 지정한 경우 `node scripts/smoke-account.mjs --deployments --admin --confirmation-expiry --full-confirmation --no-result-delay`를 쓴다. 단절·응답 지연 옵션을 함께 지정할 수 없다.

1. 루프백 서버에서 v7을 활성화한다. [중계기](../../scripts/account-qr/agent-update.mjs)는 Agent가 보낸 `Link-Game-Start`를 전달하고 서버의 협상 결과와 Agent의 `hello`를 대조한다. 모의 런처로 등록하고 열기 결과를 한 건 남긴 뒤 모의 런처를 종료한다. 게임 실행 요청은 없다.
2. B가 연결된 채로 임시 감시 도구만 중단한다. 원래 180초 차단 만료 후 접수한 `launcher.status`의 ID로 서버를 조회한다. `accepted`·`delivered` 동안 기다리고, 결과와 관찰 시각이 비어 있는 `running`에서만 기동한다. 같은 키로 재요청해 같은 실행 중 명령을 확인한다. 결과와 확인 응답은 보류하지 않는다.
3. [시험 스크립트](../../scripts/account-qr/deployments.mjs)는 완료 저널을 읽은 뒤 재시작한 자식 PID의 Windows `StartTime`을 읽는다. 같은 PC의 Unix 밀리초로 **서버 `running.updated_at_ms` ≤ 프로세스 생성 < 중계기의 해당 ID 첫 `finished` 수신**을 검사한다. 기동 전 이미 종료됐거나 시각이 누락되면 실패다. 첫 정책 요청과 `finished`의 차이는 별도로 기록한다.
4. `finished`의 결과와 관찰 시각, 완료 저널, 서버의 저장 결과를 대조한다. 확인 응답 전달 후 119초에 미확정이고 이후 연속 2분 이상 정상 보고를 거쳐 한 번만 확정해야 한다. 원래 명령과 조회는 각각 한 번만 실행돼야 한다.

**예약 요청 계측** · 차단 만료 시험은 임시 PC 한 대의 `POST /v1/pc/transition`을 중계한다. 중계기가 전달·응답 전에 기록한 `request.operation = reserve`만 센다. 중단 직전까지 대상 정책의 최초 요청 1회, 그 뒤 복구·티켓 해제·확정 후 감시 도구 재기동과 상태 보고까지 추가 요청 0회여야 한다. 같은 시도 ID의 재전송과 거절도 한 건씩 센다. 기존 티켓의 `check`·`stopped`·`release`는 별도로 대조한다.

**[최종 실측](023-agent-release.md#v7-재시작-시각과-예약-요청-실측)** · v7 기본·분리 2건과 v6 회귀 4건 모두 최초 예약 1회, 복구 중 0회, 교체 확정 1회, 명령 재실행 0회다. [서울 #4](023-auto-update.md#다음-작업)의 기동 시각과 요청 수는 격리 수치로 대체하지 않는다. 같은 조건의 재시험은 종료했다.

### 확인 응답 지연과 자동 재검사

`.\scripts\verify-deployments.ps1 -SkipBuild -ConfirmationExpiry -FullConfirmation -HoldAckThroughTimeout`으로 실행한다. 별도 시험본은 `node scripts/smoke-account.mjs --deployments --admin --confirmation-expiry --full-confirmation --hold-ack-through-timeout`을 쓴다. 독립 Debug 도구에서 단절 옵션 없이 약 10분 걸린다.

1. B가 정상 응답하는 도중 감시 도구만 중단한다. 180초 차단 만료 후 `launcher.status`를 접수하고 서버에 결과가 도착하기 전에 도구를 다시 시작한다. 서버가 결과를 저장하면 [중계기](../../scripts/account-qr/deployments.mjs)에서 `result_ack`를 보류한다.
2. B가 온라인이어도 150초 시점에는 `Prepared`, 155초 대기 한도를 넘기면 `WaitingForConnection`이어야 한다. 검사 잠금만 풀리고 감시 도구와 B의 저널 잠금, A 백업, 원래 티켓과 미확인 결과가 남아야 한다.
3. 같은 도구가 1분 뒤 자동 재검사를 시작하면 B의 보고를 4회 이상 확인한다. 같은 키로 재전송해 ID와 결과·시각을 대조한 뒤 확인 응답을 전달한다. 완료 저널은 미확인 저널과 내용이 같아야 한다. 이후 첫 정상 검사부터 120초 이상 지나 교체를 한 번 확정하고, 새 예약과 명령 재실행은 없어야 한다.

### 관리자 미리보기와 트레이 검사

`-Preview`는 임시 PC 한 대의 감시 도구와 트레이 아이콘을 시작한다. 콘솔에 표시한 루프백 주소와 키 파일로 관리자 화면에 로그인한다. DEV 게시 담당으로 B를 지정하면 자동 교체가 시작된다. **Uneekor Link → 업데이트 확인**에서 실행본과 대상을 대조한다. 복귀 담당으로 다시 로그인해 A로 되돌릴 수 있다. 콘솔 Enter는 `--once`로 적용까지 진행한다. q와 Enter로 시험을 종료한다. 임시 서명키와 등록은 보존하지 않는다. 기존 설치본이나 실제 계정을 쓰지 않는다.

자동 시험의 [트레이 검사](../../scripts/account-qr/TrayProbe.cs)는 독립 Debug 도구의 임시 프로필에서만 메뉴와 WPF 버튼을 호출한다. 창 본문은 `target/qa-023-managed/bin/LinkUpdater/debug/tray-*.png`에 저장한다. Release와 관리형 설치에는 이 검사 코드가 없다. 여러 배포 시험을 동시에 실행하면 같은 경로의 모의 런처가 교체를 막을 수 있으므로 서로 다른 빌드 폴더를 사용한다.

**이전 버전 호환성 재검사** · 위 빌드 후 별도 PowerShell에서 아래를 실행한다. [로컬 보관본 지문](023-agent-release.md#상태-보고와-정기-정책-조회-분리)을 먼저 대조한다. 첫 시험은 새 서버에서 이전 도구의 QA 등록 보고와 필수 배포 적용을 확인하고 새 도구로 이어간다. 두 번째는 이전 서버의 필드 없는 정책과 새 도구를 대조한다. 이전 도구를 지정하지 않으면 이전 형식의 보고 기록으로 검증한다.

~~~powershell
$env:LINK_TEST_ARTIFACTS = (Resolve-Path target/qa-023-managed).Path
$env:LINK_TEST_UPDATER = (Resolve-Path target/qa-023-managed/bin/LinkUpdater/debug/LinkUpdater.exe).Path
$env:LINK_TEST_PREVIOUS_UPDATER = (Resolve-Path target/qa-023-before-watch/bin/LinkUpdater/debug/LinkUpdater.exe).Path
$env:LINK_TEST_DEPLOYMENT_SERVER = (Resolve-Path target/debug/link-server.exe).Path
node scripts/smoke-account.mjs --deployments --admin
$env:LINK_TEST_DEPLOYMENT_SERVER = (Resolve-Path target/qa-023-schedule/previous-server.exe).Path
$env:LINK_TEST_PREVIOUS_SERVER = '1'
try { node scripts/smoke-account.mjs --deployments --admin }
finally { $env:LINK_TEST_PREVIOUS_SERVER = $null }
~~~

## 사용 흐름과 권한

| 관리자 인증 | 할 수 있는 작업 |
| --- | --- |
| 기존 조회 키 | 명령 진단, PC·계정 관계, 배포 이력과 실행 버전 조회 |
| 개인별 dev 키 | 서명과 파일 검증을 통과한 버전을 DEV에 지정 |
| 개인별 qa 키 | DEV에서 정상 확인한 동일한 파일을 QA에 지정 |
| 개인별 recovery 키 | 대상 채널의 신규 교체 중지, 해당 채널에서 정상 확인한 버전으로 복귀 |

1. PC마다 전환 설정을 한 번 적용한다. 등록별 첫 보고에서 채널을 고정한다. 미보고 PC에는 배포하지 않는다.
2. 관리자는 **Agent 배포 → 배포**에서 채널, 버전과 파일 지문, 대상 수·별칭, 오프라인 수를 확인한다. **일반 배포** 또는 **필수 배포**를 고르고 사유를 입력한 뒤 같은 구분의 확정 버튼을 누른다. 서버는 대상과 정책 순번을 다시 대조한다. 명단 변경 시 다시 확인한다. 승인한 목록에 없는 새 PC는 다음 배포에 포함한다.
3. 중지는 새 교체만 막는다. 이미 교체한 PC는 **복귀**로 정상본을 지정한다. 중지 요청 전 최종 교체 승인을 받은 PC는 먼저 현재 작업을 끝낸다. 이력 저장에 실패하면 정책도 바뀌지 않는다. 응답 유실 시 같은 요청으로 재확인할 수 있다.
4. 업데이트 도구는 서명과 지문, 등록, 로컬 설정, 여유 공간, 잠금·게임·런처·명령 상태를 확인한다. 런처가 트레이에 있거나 상태를 확인할 수 없어도 보류한다. 새 파일을 별도로 내려받아 같은 사용자·설치에서 Agent만 정상 종료하고 교체한다. 성공 전까지 직전 정상본을 보존한다.
5. 새 Agent의 경로·파일, 설정 파이프 대기, 등록과 명령 연결 및 미확인 결과를 대조한다. 일반 PC는 2분간 정상 응답을 확인한다. 임시 루프백 시험의 기본값은 600ms이며 `-FullConfirmation`으로 2분을 선택할 수 있다. 실행 실패 시 직전 정상본을 복원하고 실패 ID를 차단한다. 통신 장애는 재접속을 기다린다. 프로필이나 백업 상태가 불분명하면 수동 복구로 남긴다.
6. **정상 확인**은 목표와 실제 실행 ID·정책 순번이 일치하고 온라인이며 보고한 지 30분 이내인 PC만 센다. 내부 도구는 15분마다 정책을 확인하며 보류·오류는 1분 후 재시도한다. [일반용](023-agent-release.md#상태-보고와-정기-정책-조회-분리)은 상태를 15분마다 보고하고 정책을 24시간마다 확인한다. [실시간 알림](023-agent-release.md#실시간-알림과-중지복귀)을 받거나 [필수 배포의 보류 해소](023-agent-release.md#필수-배포-보류-해소-감지)를 감지하면 이 대기 시간을 건너뛰고 최신 정책을 확인한다.

## 배포 준비

이 단계는 승인한 사내 환경에서만 진행한다. 현재 서울 서비스에는 설정하지 않았다.

- **카탈로그** · 승인한 기존 설치 파일과 복귀본, 새 Agent를 각각 고유한 `ID.exe`로 준비한다. 같은 ID에 다른 파일을 배정하지 않는다. 최초 등록 시 현재 EXE 지문을 찾지 못하면 교체하지 않는다. 동일한 이름의 미승인 파일을 내려받거나 임의 URL을 입력하는 기능은 없다.
- **서명** · [카탈로그 작성기](../../scripts/sign-agent-catalog.mjs)는 별도 서명 환경에서 P-256 개인키를 사용한다. 예시는 새 디렉터리에 A.exe와 B.exe를 준비한 경우다. 만료 시각은 실제 배포 정책에 맞게 정한다. 서버에는 EXE들과 catalog.json만 전달하고 PC에는 신뢰할 공개키를 별도 경로로 배포한다. 회사 Authenticode 서명과 개인키 보관은 배포 담당자가 별도로 관리한다.

~~~powershell
node scripts/sign-agent-catalog.mjs .\releases .\signing\release-key.pem 2027-02-01T00:00:00Z A B
~~~

- **서버** · 기존 shared-pc 서버를 루프백에 바인딩한다. 별도 DB와 관리자 포트 `LINK_ADMIN_PORT`, 조회 키 파일 `LINK_ADMIN_TOKEN_FILE`, `LINK_AGENT_CATALOG`에 catalog.json 경로, `LINK_AGENT_OPERATORS`에 아래 형식의 JSON 파일 경로를 지정한다. 키는 각각 다른 무작위 32바이트의 64자리 16진수로 만든다. 파일 접근을 담당자별로 제한한다. 새 카탈로그 적용은 해당 사내 서비스 재기동이 필요하다. **시험 초기화 키와 가상 PC 키는 함께 켤 수 없다.**

~~~json
[
  {"name":"developer-1","role":"dev","token_file":"dev.key"},
  {"name":"reviewer-1","role":"qa","token_file":"qa.key"},
  {"name":"operator-1","role":"recovery","token_file":"recovery.key"}
]
~~~

- **접속** · 관리자 포트는 루프백 또는 관리용 터널에서만 사용한다. 사내 HTTPS [프록시 예시](../../deploy/shared/routes.caddy)에서 PC 전용 GET·POST /shared/v1/pc/updates, GET /shared/v1/pc/updates/{id}, POST /shared/v1/pc/transition을 허용하고 /shared 접두어를 제거해 전달한다. 관리 API와 시험 예약 경로는 노출하지 않는다.
- **Windows** · [업데이트 도구](../../windows/Updater/LinkUpdater.csproj)를 단일 EXE로 게시한다. 배포 승인 및 파일 확인 후 [설정 스크립트](../../windows/Updater/Set-LinkUpdater.ps1)와 같은 폴더에서 등록한 Windows 사용자로 실행한다. 기존 PC는 최초 한 번 설정하고 새 PC도 기존 QR 등록을 마친 뒤에 설정한다.

~~~powershell
dotnet publish windows/Updater/LinkUpdater.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -o target/release-023-deployments/windows
.\scripts\verify-deployments.ps1 -Release
~~~

승인한 PC에서만 다음 예시를 사용한다. `$publicKey`는 별도로 대조한 130자리 비압축 공개키다. `-AtLogin`을 명시하면 현재 사용자의 시작프로그램 폴더에 바로가기를 만든다. `--once`는 한 번 검사하고 `--watch`는 주기적으로 실행한다. 설정 후 첫 점검부터 이미 승인한 정책이 적용될 수 있다.

~~~powershell
.\Set-LinkUpdater.ps1 -Channel DEV -PublicKey $publicKey -AtLogin
& "$env:LOCALAPPDATA\Uneekor\LinkAgent\updater\LinkUpdater.exe" --once
~~~

중단할 때는 관리 화면에서 신규 배포를 중지하고 교체 완료 여부를 확인한다. `Set-LinkUpdater.ps1 -Disable`은 로그인 바로가기를 제거하고 설정을 비활성화한다. 진행 중인 작업을 강제로 종료하지 않는다. 문제가 있는 버전은 검증된 정상본으로 복귀하고 PC 키·등록·명령 저널과 최신 DB를 유지한다.

## 격리 배포 API

[서버](../../crates/server/src/deployments.rs) 내부 경로 기준이다. `/deployments`는 관리 리스너 전용이고 PC 요청은 등록된 설치의 Bearer로 인증한다. 상태 전용 옵션은 기존 POST 경로를 사용한다. [프록시 예시](../../deploy/shared/routes.caddy)에 조회용 GET을 추가했다.

**[Agent 알림](../../crates/server/src/sockets.rs) · 격리 환경** · 등록 PC가 `WSS /v1/agent` 업그레이드 요청에서 `Link-Policy-Notifications: 1`을 보낸다. PC Bearer·등록 검사와 v4~v7 `hello` 협상은 기존과 같다. 서버가 보내는 `{"type":"policy_changed","revision":42}`에는 변경 순번만 있다. 명령 ID, 응답 프레임과 앱 구독 변경은 없다. 지원 헤더가 없거나 값이 다르면 보내지 않는다. 이전 서버는 헤더를 무시한다.

DEV 일반·필수, QA 필수, 양쪽의 중지·복귀를 새로 저장하면 승인 목록의 온라인 세션에 한 번씩 보낸다. 같은 요청을 재전송해도 최초 순번만 반환한다. [Windows 동작과 검증](023-agent-release.md#실시간-알림과-중지복귀)

**[누락 복구](023-agent-release.md#재접속-시-누락-복구)** · 배포 카탈로그가 활성화된 서버는 세션 등록과 heartbeat 때 해당 채널의 최신 변경 한 건만 대조한다. 그 PC가 승인 목록에 있고 즉시 알림 대상이며 정책 순번이 PC의 수신 보고와 현재 연결에서 이미 알린 순번보다 모두 높아야 한다. 알림을 보낸 뒤 수신 보고 전에 끊기면 새 연결에서 다시 알릴 수 있다. 상태 전용 보고는 수신 순번을 바꾸지 않는다. 조회 오류가 나면 명령 연결을 유지하고 다음 heartbeat에서 다시 확인한다.

| 요청 | 입력과 응답 | 재시도·거절 |
| --- | --- | --- |
| `GET /deployments` → `POST /deployments` | 조회한 채널·대상 목록과 정책 순번을 사용한다. 변경 본문은 `request_id`(UUID), `channel`(DEV/QA), `action`(`deploy`, `stop`, `rollback`), `release`(중지 때만 `null`), `revision`, `devices`, `reason`(1~120자)과 배포 시 선택하는 `required`다. 필수 배포의 성공 응답 예시는 `{"revision":2,"required":true}`다. | 응답 유실 시 동일 담당자의 동일 요청을 확인한다. 같은 ID로 필수 여부를 바꾸거나 대상·순번이 달라지면 `409 deployment_changed`, 다른 역할은 `403 deployment_denied`다. |
| `GET /v1/pc/updates` | 본문과 PC ID 없이 자신의 정책을 조회한다. 응답은 `revision, target, required, online, builds`와 웹 패키지인 경우 대상 하나의 `package`다. 예를 들어 `revision=2, target.id=B, required=true`라도 기존 보고가 `1 / A / verified`면 그대로 남는다. | 자격이 없으면 401이다. 응답은 `no-store`다. 이전 서버·프록시의 404·405는 수동 조회 미지원으로 표시하고 POST로 대체하지 않는다. 다시 확인은 같은 GET을 사용한다. |
| `POST /v1/pc/updates` | `device_id, channel, counter, revision, running, state`를 보고한다. `running`은 실제 빌드 ID 또는 `null`이다. 응답은 `revision, target, required, online, builds`다. | 보고 순번은 양수로 증가한다. 잘못된 보고는 `400 invalid_report`, 오래된 보고는 `409 stale_report`다. |
| `POST /v1/pc/updates?status_only=true` | 위와 같은 본문으로 마지막 정상 상태를 다시 보낸다. 예를 들어 이전 보고가 `QA / 7 / A / verified`면 채널·정책 순번·실행 ID·상태를 유지하고 `counter`만 올린다. 서버는 보고 시각과 순번만 갱신하고 `204`를 반환한다. | 다른 PC의 자격은 `401`이다. 최초 보고, 값 불일치 또는 순번 중복은 `409 stale_report`다. 충돌 시 전체 정책을 다시 확인한다. 이전 서버의 `200` 정책 본문은 무시한다. |
| `GET /v1/pc/updates/{id}` | 해당 PC 정책의 유효한 목표만 `application/octet-stream`으로 내려준다. [목록](../../crates/protocol/src/updates.rs)의 `id, size, sha256, expires, signature`를 대조한다. | 미지정·만료·없는 버전은 404다. 후보 검증 실패 시 기존 Agent를 유지한다. |
| `POST /v1/pc/transition` | `{revision,release,request}`의 `request`는 `{device_id,operation,ticket}`이다. `reserve`에서 `ticket=null`로 시작하고 반환받은 `session_id`·`attempt_id` 쌍으로 `check` → `stopped` → `release`를 요청한다. | `409 transition_changed`이면 교체를 진행하지 않는다. 진행 중이거나 검토가 필요한 명령은 `command_in_progress`로 예약을 막는다. 이전 시도의 해제로 이후 예약을 풀 수 없다. |

**[배포 구분](023-agent-release.md#admin-일반필수-배포-구분)** · `"action":"deploy","required":true`는 해당 변경의 승인 대상에만 적용한다. 생략과 `false`는 일반으로 처리한다. 중지·복귀·게시·게시 중지에 `true`를 지정하면 `400 invalid_change`다. 관리 조회의 `channels[].required`, `devices[].required`, `history[].change.required`는 각각 채널 최신 정책, 해당 PC의 목표, 당시 이력을 나타낸다. PC 응답은 유효한 목표가 없으면 `false`다. 이전 서버에 필드가 없으면 새 도구는 일반으로 처리하고, 이전 도구는 새 응답 필드를 무시한다.

조회 응답의 `package`는 [서명된 설치 메타데이터](023-agent-release.md#패키지-만들기)와 같은 `build, audience, notes, signature`다. `build`는 `target`과 같아야 한다. Windows는 빌드와 변경 사항의 서명을 모두 검증하고 `notes`를 일반 텍스트로 표시한다. 정적 시험 카탈로그에는 변경 사항이 없으며 관리자 사유는 전달하지 않는다.

교체 예약 응답의 `ttl_ms`는 `10000`(10초)이다. `stopped`를 저장한 뒤 서버가 새 명령 접수를 막는 기간은 최대 180초다. 그 사이 새 키에는 `409 update_in_progress`가 올 수 있다. 서버 재시작은 차단 만료를 연장하거나 파일 교체를 다시 허가하지 않는다. 별도의 `POST /v1/pc/update-trial`은 루프백 Debug에서 `LINK_TEST_UPDATE=1`로 켜는 [예약 시험](023-auto-update.md#명령과-agent-교체-예약) 전용이다.

## 계약과 검증 근거

**2026-12-20 Windows x64 검수본** · `target/release-023-deployments/Uneekor-Link-023-Admin-Updater-win-x64.zip`에 서버, 업데이트 도구, 설정 스크립트, 카탈로그 작성기, 화면 예시, 시작 안내와 파일별 해시를 넣었다. 7개 항목의 압축 전후 SHA-256이 일치했다. ZIP의 SHA-256은 `8FB33D675AE04602AC503C8172550049D339797F2A2BA5A8E2FD9801C684E749`다. 배포용 회사 서명, 개인키, 사내 서버 설정, 실제 Agent는 포함하지 않는다.

Rust 테스트 82건, 형식과 Clippy 검사, Windows 빌드, 배포용 실행 파일을 사용한 임시 DEV·QA 프로필과 Chromium 화면 검증을 통과했다. 기존 가상 PC의 제어, 권한 회수, 단절·복구와 초기화 회귀 시험도 통과했다. 임시 프로필은 서로 다른 경로에 있는 모의 런처를 구분하며 일반 프로필은 같은 세션에서 실행 중인 런처가 있으면 교체를 보류한다.

- [공유 메시지](../../crates/protocol/src/updates.rs)와 [배포 API](../../crates/server/src/deployments.rs)는 기존 v4~v7 제어 소켓과 분리했다. PC는 등록 Bearer 자격으로 자신의 상태만 보고한다. 등록·채널·보고 순번과 정책 버전을 대조한다. 관리자 GET·POST /deployments는 별도 LinkAdmin 인증으로 조회·변경한다. 접근 거부는 401·403, 만료·미등록 버전은 404, 대상 변경이나 뒤늦은 보고는 409다.
- [교체 예약](../../crates/server/src/shared_pc/update_trial.rs)은 기존 Agent 정지 전 10초를 허용한다. 정지 확인 뒤에는 파일 교체 허가를 응답하기 전에 [DB에 차단 상태](../../crates/server/src/store/updates.rs)를 기록한다. 재시작해도 원래 만료 시각을 유지하고 같은 시도의 해제 또는 최대 3분 뒤 새 명령을 허용한다. 재전송된 기존 키는 이전 결과를 돌려준다.
- [변경 이력과 대상](../../crates/server/src/store/deployments.rs), [Windows 교체](../../windows/Updater/Program.cs), [서명 검증과 상태 보고](../../windows/Updater/Feed.cs), [관리자 화면](../../crates/server/src/admin/deployments.js), [통합 시험](../../scripts/account-qr/deployments.mjs)을 함께 검증한다.
- **Windows 로컬 검증** · 임시 프로필 두 개와 모의 계정·런처를 사용했다. 브라우저 조회/게시 권한, 대상 변경·중복 요청, 런처 실행 중 보류, 중지, 변조 파일 거부, A → B → A, 기동 불가 파일의 자동 복구·재적용 차단, 서버 재시작, 과거 명령 복구와 새 명령 처리, QA 승격을 확인했다.
- **검수 범위** · 위 ZIP과 개인별 키는 12월 20일 격리본에 해당한다. 서울 DEV는 개인 웹 계정을 사용한다. [실제 PC 한 대](023-agent-release.md#서울-dev-4-교체와-감시-도구-복구)에서 2분 정상 확인을 마쳤다. 사내 QA는 아직 배포하지 않았다.

## 사내 채널 검수

**별도 승인 전 대기** · [서명·검수 환경](023-auto-update.md#사내-검수-전-준비)과 [실기 검수표](023-auto-update.md#실기-검수표)를 먼저 확인한다. 아래 A·B·C는 사내 후보 버전이다. 서울 #4 PC와 개발용 다운로드는 대상에서 제외한다.

1. **대상 확인** · [변경 승인](../../crates/server/src/store/deployments.rs)은 해당 채널에 보고한 등록 PC 전체를 대조한다. QA 전용 대상만 있는 환경에서 명단과 오프라인 수, 직전 정상본을 확인한다. 임의의 한 대만 지정하거나 고정할 수 없다. 대상이 달라지면 확정하지 않는다.
2. **DEV 선행** · [패키지 대상 검사](../../crates/server/src/deployments.rs)에 맞게 회사 서명된 `-qa` 후보를 DEV에서 먼저 검증한다. 정상 보고를 확인한 동일 ID·지문의 파일을 QA에 지정한다. `-dev` 파일은 QA 승격 대상이 아니다. 내부 QA 파일은 일반용으로 게시하지 않는다.
3. **검수와 중단** · 신규·기존 PC에서 A → B → A → C를 대조한다. 중지는 최종 허가 전 교체를 막아야 하고 복귀는 해당 채널에서 확인된 A만 사용한다. 실행·백업 지문, 정책 순번, 보류·정상 보고, PC 권한과 기존 명령을 기록한다. 오적용·실행 중복·등록 손실이 있으면 확대를 중단한다. 실제 복귀는 승인된 범위에서만 진행한다.
