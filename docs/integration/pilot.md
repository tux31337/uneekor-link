# Uneekor Link 시험 서버 연결

**이전 시험 기록** · 현재 서울 실계정 개발은 [시작하기](README.md)와 [Windows 단일 EXE](launcher.md)를 따른다.

2026-12-16 · Windows x64 · 서울 시험 서버 v4 · 이 빌드는 실행 중인 런처 창을 제어하고 창과 장비 상태를 전달한다. 꺼진 PC나 종료한 런처는 시작할 수 없다. GameDay 명령은 지원하지 않는다.

## 시작 전

- PC와 휴대폰을 기존 서버 허용망에 연결한다. 양쪽에서 세션 파일의 `origin` 뒤에 `/pilot/healthz`를 붙인 주소가 HTTPS 204를 반환해야 한다. 접속이 지연되면 허용망을 확인한다. 인증서 검증은 유지한다.
- 별도 보안 경로로 받은 `pilot-pc.json`은 시험 PC, `pilot-app.json`은 모바일 개발용이다. 두 파일이 같은 시험 계정의 서로 다른 로그인이다. 자격은 소스·앱 번들·Git·로그에 넣지 않는다. 실계정 토큰이나 회사 API 키를 이 서버로 보내지 않는다.
- 한 쌍으로 PC 한 대와 휴대폰 한 대만 등록한다. 앱 재설치로 자격을 잃으면 새 시험 계정이 필요하다. 전달용 첫 등록은 실제 시험할 휴대폰에서 진행한다.

## Windows 런처

기존 런처를 트레이에서도 종료하고 시험 PC에서 진행한다. 일반 런처 빌드와 시작 시 출력 폴더·캐시 정리와 관련 프로그램 종료가 일어날 수 있다. [빌드 주의사항](../archive/006-wpf-integration.md#새-대화에서-시작할-곳)을 먼저 확인한다.

같은 PC에서 Link 변경이 들어간 `uneekor-launcher-web` 작업본의 개발 설정과 의존성을 준비한다. `pnpm dev`를 실행해 `http://localhost:3004/settings/link/`가 열리는지 확인하고 서버를 계속 켜 둔다. 두 실행 방식 모두 정적 프론트 빌드는 필요 없다.

### 일반 Debug F5

1. 최초 한 번만 Link 저장소 루트에서 아래 명령을 실행한다. PC 세션은 Windows 현재 사용자 DPAPI로 암호화되어 `%LOCALAPPDATA%\Uneekor\LinkFirstPc\pilot-pc.dpapi`에 저장된다. 기존 파일이 있으면 덮어쓰지 않는다.

```powershell
.\scripts\wpf-pilot\Start-Pilot.ps1 -ConfigureOnly -SessionPath 'C:\private\pilot-pc.json'
```

2. Visual Studio에서 변경된 `UneekorLauncher.sln`의 일반 Debug x64를 빌드하고 F5로 시작한다. 이후에는 별도 스크립트나 세션 환경 변수가 필요 없다. 실행 중인 구버전은 변경을 읽지 않는다.
3. 시험 오너로 로그인한다. PC 시험 세션은 처음 로그인한 오너에 귀속된다. 미등록 PC는 **Settings → Uneekor Link → QR 코드 만들기**에서 개인정보가 없는 PC 이름을 입력하고 QR 발급과 취소를 확인한다. QR은 5분간 유효하다. 등록 후에는 같은 오너 로그인 시 자동 재접속하고 **연결됨**이 표시된다.

로컬 시험의 원점·CA 설정이 있으면 저장된 기본 세션을 사용하지 않는다. 명시한 `UNEEKOR_LINK_PILOT_SESSION`과 로컬 시험을 섞으면 연결을 거부한다. 활성 세션을 바꾸려면 런처를 종료한다. 기본 연결을 끄려면 위 `pilot-pc.dpapi`만 사용자 전용 위치로 옮긴다. 오너 연결 파일과 기기 자격은 유지한다. Release에는 서울 시험 분기가 없다.

### 프론트 개발자용 ZIP

`uneekor-link-launcher-frontend-win-x64-v4.zip`의 [실행 안내](../../scripts/wpf-pilot/frontend.md)를 따른다. 새 폴더에 압축을 풀고, 웹 작업 폴더의 두 번째 PowerShell에서 아래 경로를 실제 위치로 바꿔 실행한다. ZIP에는 웹 소스나 빌드가 없다. 별도 PC 시험 세션이 필요하다.

```powershell
& 'C:\LinkDev\launcher\Start-Pilot.ps1' -SessionPath 'C:\private\pilot-pc.json'
```

다른 폴더에서 실행할 때는 `-WebRoot`로 웹 작업 폴더를 지정한다. 런처의 기존 계정 API는 웹 프로젝트의 `NEXT_PUBLIC_API_KEY`를 사용한다. 서울 Link 요청에는 전용 시험 자격만 보낸다. F5와 ZIP 모두 HTTPS 원점 지문과 Windows 인증서 검증을 통과해야 한다.

### 다시 시도

| 화면 안내 | 확인할 내용 |
| --- | --- |
| Uneekor Link가 활성화된 런처의 설정에서 등록할 수 있다는 안내 | 개발 웹에서는 메뉴가 항상 보인다. 실제 런처의 `getLauncherInfo`가 `linkSettingsEnabled: true`를 반환해야 한다. 실행 파일 버전, PC 세션 역할과 원점, 로컬 환경 변수 충돌을 확인하고 다시 시작한다. 버튼은 런처 정보를 다시 읽는다. |
| 등록 상태를 확인하지 못했다는 안내 | 오너와 WebView2 세션, 등록 상태 조회 응답과 허용망을 점검한다. 이때 버튼은 등록 상태를 다시 조회한다. |
| 다시 로그인하라는 안내 | 처음 연결한 오너인지 확인한다. 다른 오너의 저장 자격을 재사용하지 않는다. |

## 배포 서버 확인

API 원점은 별도 시험 파일의 `origin`이다. HTTPS의 `/pilot/v1/devices`와 WSS의 `/pilot/v1/app/events`에서 같은 상태를 확인한다. 로그인과 등록에는 전용 시험 세션을 사용한다. 기기별로 `online`과 `supported_actions`를 먼저 확인한다.

| 명령 | 기대 결과 |
| --- | --- |
| `launcher.open` | 트레이나 최소화 상태에서 창을 복원하고 `window_visible`을 확인한다. |
| `launcher.minimize` | Windows 최소화 확인 후 `window_minimized` |
| `launcher.maximize` | Windows 최대화 확인 후 `window_maximized` |
| `launcher.status` | 창을 움직이지 않고 `window_normal`, `window_minimized`, `window_maximized`, `window_tray` 중 하나를 확인한다. |
| `device.status` | 선택한 장비를 다시 확인한다. `device_reachable`은 네트워크 응답이며 실제 연결 확인은 `device_connected`다. |

`POST /pilot/v1/commands`의 202는 접수 결과다. 같은 ID의 최종 상태를 구독하거나 `GET /pilot/v1/commands/{id}`로 확인한다. 창을 변경하거나 직접 상태를 조회하지 않아도 `devices[].launcher`와 `devices[].monitor`에 최신 `state`와 `observed_at_ms`가 온다. 오프라인 또는 30초 동안 갱신이 없으면 해당 값은 `null`이다.

- 창 상태는 `normal`, `minimized`, `maximized`, `tray`, `unknown`이다. 트레이에 있어도 서버에 연결돼 있으면 온라인이다.
- 장비 상태는 `connected`, `disconnected`, `reachable`, `unreachable`, `not_configured`, `unknown`이다.
- 401은 세션 파일과 역할을, 403은 등록한 제어 기기 자격을 확인한다. 409이면 오류 코드로 오프라인, 미지원 동작, 다른 명령 실행 중을 구분한다. QR과 토큰은 기록하지 않는다.
