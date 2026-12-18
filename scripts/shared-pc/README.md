# Uneekor Link · PC 공유 시험

일반 WPF Debug 런처와 Windows Agent, 로컬 시험 서버를 한 PC에서 실행한다. 휴대폰 한 대로 최초 등록과 창 제어를 확인하고, 두 대로 Member 승인과 회수를 시험할 수 있다. 서울 v4의 DB와 세션 파일은 사용하지 않는다.

## 시작 전

- **별도 시험 PC에서만** 진행한다. 일반 런처를 트레이에서도 종료한다. 시작 시 업데이트 검사, 캐시 정리와 관련 프로그램 종료가 일어날 수 있다. 사용 중인 타석에서는 실행하지 않는다.
- Windows x64 일반 사용자, 기존 런처 개발 환경과 장비 라이브러리, .NET 8 Desktop Runtime x64, 보조 프로그램용 .NET 8 Runtime x86, WebView2, Node 24, pnpm과 adb가 필요하다. 선택 드라이버 `Valkyrie_LM.dll`과 장비·외부 연동 키는 포함하지 않는다.
- ZIP을 로컬의 새 고정 폴더에 푼다. 아래 두 폴더는 같은 상위 폴더에 둔다. 런처 웹 소스와 로그인한 Android 개발 앱은 별도로 준비한다.

```text
C:\LinkTest\uneekor-launcher-web\.env
C:\LinkTest\shared-pc\Setup.ps1
```

런처 웹에는 **Settings → Uneekor Link**와 공유 QR 변경이 있어야 한다. 웹 프로젝트 루트의 `.env`에서 기존 `NEXT_PUBLIC_REST_API_ENDPOINT`와 `NEXT_PUBLIC_API_KEY`를 사용한다. 개발 앱의 `EXPO_PUBLIC_LINK_ORIGIN`은 비워 둔다. 기기별 USB 디버깅을 허용하고 `adb devices`에서 상태가 `device`인지 확인한다.

## 실행 순서

1. `uneekor-launcher-web` 폴더에서 `pnpm dev`를 실행한다. 웹 서버는 같은 PC의 3004번 포트를 사용한다.
2. 압축을 푼 `shared-pc` 폴더에서 PowerShell을 연다. 처음에는 아래 명령으로 임시 DB와 접속 경로를 검사한다. 이 검사는 계정 로그인이나 USB 연결, 시작 프로그램 설치를 하지 않는다.

   ```powershell
   node scripts/shared-pc/server.mjs --check
   ```

3. 같은 창에서 소유자 휴대폰을 연결하고 시험 서버를 켜 둔다. 두 대를 쓸 때는 두 번째 기기 번호를 공백으로 구분해 마지막에 추가한다. 8787번 전달을 이미 쓰는 기기는 기존 시험을 먼저 종료한다. 앱은 서버 주소와 계정별로 자격을 저장하므로 같은 휴대폰의 같은 계정을 다른 USB 시험 DB에 다시 등록하면 기존 제어 자격을 잃을 수 있다.

   ```powershell
   $ownerPhone = Read-Host 'Owner Android serial'
   node scripts/shared-pc/server.mjs --serve $ownerPhone
   ```

4. 같은 `shared-pc` 폴더에서 PowerShell을 하나 더 연다. **최초 설치 때만** 다음 명령을 순서대로 실행한다. `-WhatIf`는 설정 미리보기다. 적용하면 현재 Windows 사용자의 Agent가 시작되고 로그인 시 자동 실행된다. 완전히 종료한 런처를 앱에서 시작하는 시험까지 진행할 때는 두 번째 명령에만 `-AllowLaunch`를 추가한다.

   ```powershell
   .\Setup.ps1 -WhatIf
   .\Setup.ps1
   ```

5. PC 자격이 준비됐다는 메시지 후 `launcher\UneekorLauncher.exe`를 연다. 런처 오너로 로그인하고 **Settings → Uneekor Link**에서 PC 이름을 입력해 QR을 발급한다. 휴대폰에서 **설정 → Uneekor Link (Dev) → 서버 연결 → PC 등록 QR 스캔**으로 이동한다. PC 이름과 신청자가 맞을 때만 휴대폰에서 신청하고 PC에서 **Owner로 등록**을 누른다.

## 검수

| 시험 | 기대 결과 |
| --- | --- |
| 계정 전환과 로그아웃 | PC와 Link Owner가 유지된다. 앱에서 최소화·열기·최대화·창 상태·장비 상태를 눌러 실제 상태와 관찰 시각을 확인한다. |
| 런처 완전 종료 | PC는 온라인으로 남고 창 상태는 초기화된다. `-AllowLaunch`를 설정한 경우에만 열기로 같은 런처가 한 번 시작된다. |
| Windows 재로그인 | 서버 창에서 Ctrl+C로 종료하고 Windows에 다시 로그인한다. 웹과 시험 서버만 다시 켠다. 작업 관리자에서 Agent가 한 개이고 같은 휴대폰에서 QR 없이 같은 PC가 온라인으로 돌아오는지 확인한다. |
| 두 번째 사용자 | 두 휴대폰을 다른 계정으로 로그인한다. 등록된 PC의 새 QR을 두 번째 기기로 스캔한다. 승인 전 제어 차단, Owner 앱의 승인 후 제어, 회수 후 목록과 제어 권한 제거를 확인한다. |
| 잠금과 Live Range | 잠금·점유 중 창 조작이 거절되고 샷 수신과 기존 포커스가 유지돼야 한다. 실제 장비의 연결·해제·재연결과 선택 교체도 확인한다. |

## 종료와 원복

휴대폰을 연결한 채 서버 창에서 **Ctrl+C**를 누른다. 이번에 설정한 USB 전달만 해제한다. USB를 먼저 분리했으면 각 기기의 `adb -s <기기번호> reverse --list`에서 `tcp:8787 tcp:18788`이 남았는지 확인한다. 이 시험의 전달이 맞을 때만 `adb -s <기기번호> reverse --remove tcp:8787`로 해제한다.

자동 시작을 끄거나 실행 허용 설정을 바꾸려면 런처를 완전히 닫고 `.\Setup.ps1 -Disable`을 실행한 뒤 Windows에서 로그아웃하고 다시 로그인한다. 실행 중인 Agent는 강제 종료하지 않는다. 설정을 바꿀 때는 서버를 다시 켜고 같은 폴더에서 4번을 다시 진행한다.

전용 DB와 시험 인증서는 `%LOCALAPPDATA%\Uneekor\LinkSharedPc`, PC 자격과 실행 기록은 `%LOCALAPPDATA%\Uneekor\LinkAgent`에 남는다. 같은 사용자와 폴더를 유지한다. 자격 오류가 나면 기존 등록과 서버 상태를 먼저 확인한다. DB·자격·인증서·로그·QR을 공유하거나 임의로 지우지 않는다.

서버는 PC의 루프백에만 바인딩한다. Agent는 HTTPS 18787, 휴대폰은 USB를 통해 18788을 사용한다. 로그인 확인은 기존 계정 API에 요청한다. 방화벽을 열거나 시험 인증서를 Windows에 설치할 필요가 없다.
