# Uneekor Link · 서울 외부망 시험

**2026-12-17부터 서울 `/shared`는 [015 실계정 설정](mobile.md#실제-앱의-회사-계정-확인)을 사용한다.** 아래 시험 계정과 APK는 014 인증으로 복구한 환경에서만 사용한다.

공유 서버 시험용 자료다. 모바일 앱과 Windows Agent 모두 서버에 직접 연결한다. 같은 Wi-Fi, USB, 로컬 Link 서버, VPN, 포트 포워딩은 필요 없다. 외부 HTTPS와 WSS를 허용하는 IPv4 연결이 필요하다. 이 시험 주소는 인스턴스를 중지하고 다시 시작하면 바뀔 수 있다.

## 먼저 준비할 것

- 전달 ZIP의 `origin.txt`에 신뢰할 HTTPS 원점이 있다. 아래 경로를 원점 뒤에 붙인다. SDK는 `/shared`를 자동으로 붙인다.
- 담당자에게 PC별 `pc.json`과 사용자별 `owner.json` 또는 `member.json`을 개별 보안 채널로 받는다. Android 시험 앱에서는 같은 시험 계정의 로그인 QR을 사용한다. 한 계정은 첫 제어 단말 한 대에 연결된다. 등록 후 앱 데이터 삭제, 재설치, 단말 교체 시 제어 자격이 사라질 수 있다.
- 회사 API 키, 앱 로그인 토큰, 런처 로그인 토큰을 보내지 않는다. 기존 모바일 앱의 `EXPO_PUBLIC_LINK_ORIGIN`만 교체하면 실계정 토큰을 보낼 수 있으므로 시험 전용 클라이언트를 쓴다. 자격, QR 내용, HTTP 인증 헤더와 소켓 첫 메시지를 로그·저장소·빌드 설정에 기록하지 않는다.

| 용도 | 경로 | 기대값 |
| --- | --- | --- |
| 서버 확인 | `GET /shared/healthz` | 204 |
| PC 목록 | `GET /shared/v1/devices` | 인증 성공 시 200, 미인증 401 |
| 앱 실시간 상태 | `WSS /shared/v1/app/events` | 인증 후 전체 스냅샷 |
| PC 공유 | `POST /shared/v1/access/preview`, `request`, `{id}` | 최초 소유자 신청, 공유 요청, 승인·거절·회수 |
| 명령 | `POST /shared/v1/commands`, `GET /shared/v1/commands/{id}` | 접수 결과와 최종 결과를 분리 |
| Windows Agent | `WSS /shared/v1/agent` | 등록된 PC만 연결. 외부 설치 자격 발급은 404 |

## Windows 담당자

Windows x64, .NET 8 Desktop Runtime, WebView2, 공유 설정과 AgentPipe를 지원하는 일반 Debug 런처를 준비한다. 런처의 개발 웹 화면을 사용하는 환경에서는 해당 웹 UI를 먼저 실행한다. USB 시험용 통합 ZIP이나 이전 /pilot 런처와 혼용하지 않는다. 기존 런처와 Agent를 종료한 뒤 ZIP을 풀고 PowerShell에서 실행한다.

```powershell
.\Start-Shared.ps1 -LauncherPath 'C:\work\uneekor-launcher\Build\Debug\UneekorLauncher.exe' -CredentialFile 'C:\private\pc.json' -OpenLauncher -AllowLaunch
```

- 최초 한 번만 `-CredentialFile`을 지정한다. PC 자격은 현재 Windows 사용자와 서버 주소에 묶어 DPAPI로 보호한다. 시험 프로필은 `%LOCALAPPDATA%\Uneekor\LinkSharedTrial`에 보관한다. 기존 프로필과 시작 프로그램은 바꾸지 않는다. 원본 PC 파일은 보호된 보관소로 돌려놓는다.
- `-OpenLauncher`는 지금 런처를 열고, `-AllowLaunch`는 완전 종료 뒤 휴대폰에서 열 수 있게 한다. 다음 실행에도 필요한 옵션을 명시한다. 런처 설정 → Uneekor Link에서 PC 이름을 확인하고 등록 QR을 띄운다.
- 종료 시 런처를 종료하고 이 스크립트가 출력한 Agent PID를 작업 관리자에서 확인한 뒤 종료한다. 다시 열 때는 동일 경로에서 `-CredentialFile`을 빼고 실행한다.

## Android에서 바로 시험

1. 시험 APK를 별도 전달받아 Android 9 이상과 최신 WebView 환경에서 설치한다. 개발 서명 앱이다. 외부망 검수 때는 Wi-Fi를 끄고 모바일 데이터가 표시되는지 확인한다.
2. 앱의 **시험 계정 QR 스캔**으로 담당자가 별도 제공한 로그인 QR을 읽는다. 계정 QR은 비밀번호처럼 취급한다. 휴대폰의 카메라 영상은 기기 안에서만 처리된다.
3. **PC 등록 · 공유 QR 스캔**으로 런처에 표시된 일회용 QR을 읽는다. 이름을 확인하고 내 PC 등록을 신청한다. PC에서 신청자 표시를 확인한 뒤 승인한다.
4. 앱에 **실시간**과 **온라인**이 모두 표시되면 창 조회, 열기, 최소화, 최대화, 장비 조회를 각각 실행한다. 결과와 실제 창 상태를 함께 확인한다. 완전 종료 후 열기는 일반 Debug와 `-AllowLaunch`가 필요하다.
5. 다른 휴대폰은 별도 Member 시험 계정으로 로그인하고 등록된 PC의 공유 QR을 읽는다. Owner 앱이 승인하기 전에는 제어할 수 없다. 회수하면 명령이 차단되고 목록에서 사라진다.

## React Native 연동

`sdk/`와 `connect.ts`를 같은 디렉터리에 복사한다. 별도 런타임 의존성 없이 표준 fetch, URL, WebSocket을 사용한다. `connect.ts`에 시험 원점이 고정돼 있다. Node 24에서 ZIP 루트의 `node probe.mjs C:\private\owner.json`을 실행하면 등록 없이 HTTPS와 WSS 조회만 검사한다.

```ts
import { connectTrial } from './connect';
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';

const link = connectTrial(session, {
  read: key => SecureStore.getItemAsync(key),
  write: (key, value) => SecureStore.setItemAsync(key, value),
});
const unsubscribe = link.subscribe(renderSnapshot, renderConnection);
const preview = await link.preview(scannedPcQr);
if (['claim', 'request'].includes(preview.info.intent) && await userConfirmed(preview.info)) {
  await preview.request();
}
// PC 승인과 온라인 상태를 확인한 뒤 한 번 누를 때 한 개만 생성한다.
const key = randomUUID();
const accepted = await link.send(deviceId, 'launcher.status', key);
const latest = await link.command(accepted.id);
// 화면 이탈, 로그아웃 또는 백그라운드 전환 시 호출한다.
unsubscribe();
```

`session`은 시험 자격 파일을 파싱한 `SharedTestSession`이다. 위 예제의 화면 표시·확인 함수는 앱이 제공한다. Expo 의존성은 예제에만 사용한다. 화면 복귀 시 다시 구독한다.

- `preview`는 PC 등록용 v2 QR만 허용한다. `request`가 새 제어 토큰을 먼저 보안 저장소에 저장한다. `awaiting_pc`는 PC 승인, `pending`은 Owner 승인을 기다린다. 기존 `owner`·`member`는 다시 신청하지 않는다. 관리 가능한 신청만 `link.decide(id, 'approve' | 'reject' | 'revoke')`로 처리한다.
- `supported_actions`에 있는 동작만 노출한다. 명령 접수 후 `recent_commands`나 `command(id)`에서 같은 ID의 최종 상태와 관측 결과를 확인한다. 통신 중단 시 같은 의도에는 같은 요청 키를 사용한다. 새 탭에는 새 키를 발급한다. `unknown`이면 상태 조회부터 한다.
- 401은 시험 계정, 403은 제어 단말 자격, 404는 QR 만료 또는 접근 권한, 429는 재시도 대기 시간을 확인한다. `simulator_busy`와 `occupancy_unknown`이면 런처의 점유·로그인 상태를 확인한다. `device_not_configured`는 연결된 장비가 없다는 조회 결과다.
- 실측 기록에는 접속망, 시각, 명령 종류와 최종 상태만 남긴다. LTE·5G, 집, 회사 Wi-Fi에서 각각 확인한다.
