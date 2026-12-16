# Uneekor Link · 프론트 개발용 Windows 런처 v4

Windows x64에서 .NET 8 Desktop Runtime x64, WebView2와 기존 런처 개발 환경을 준비한다. 장비 보조 프로그램은 .NET 8 Runtime x86이 필요하다. 이 ZIP은 사내 개발용이다. 정적 웹, 프론트 소스, 시험 세션은 별도로 관리한다.

1. 기존 런처를 트레이에서도 종료하고 ZIP을 새 폴더에 푼다. 시작 시 캐시 정리와 관련 프로그램 종료가 있을 수 있어 실사용 중인 타석은 피한다.
2. Link 설정 화면이 포함된 `uneekor-launcher-web` 작업 폴더에서 기존 개발 설정과 의존성을 준비하고 `pnpm dev`를 실행한다. 같은 PC의 `http://localhost:3004/settings/link/`가 열려야 한다. 웹 서버를 켜 둔다.
3. 같은 웹 작업 폴더에서 PowerShell을 하나 더 열고 아래의 두 경로를 바꿔 실행한다. 시작 스크립트는 웹 프로젝트의 `NEXT_PUBLIC_API_KEY`만 읽어 기존 런처 계정 API에 사용한다. Link에는 별도로 받은 PC 시험 세션만 사용한다.

```powershell
& 'C:\LinkDev\launcher\Start-Pilot.ps1' -SessionPath 'C:\private\pilot-pc.json'
```

4. 시험 오너로 로그인하고 **Settings → Uneekor Link**로 이동한다. 미등록 PC는 이름 입력과 **QR 코드 만들기 → 취소**, 등록된 PC는 **연결됨** 표시를 확인한다. 일반 브라우저에서는 등록할 수 없다.

첫 오너에 세션이 연결된다. 시험 계정당 PC와 휴대폰은 각각 한 대만 등록할 수 있다. 다른 PC와 세션을 공유하지 않는다. 앱 세션과 QR을 채팅이나 로그에 남기지 않는다.

**다시 시도** 옆에 활성화 안내가 보이면 새 런처를 위 스크립트로 다시 시작한다. 등록 상태 조회 실패라면 오너 로그인과 허용망을 확인한다. PC 세션의 `origin` 뒤에 `/pilot/healthz`를 붙인 주소의 정상 응답은 HTTPS 204다.

창 열기·최소화·최대화, 창과 장비 상태 조회용이다. EYE MINI LITE 실기용 선택 드라이버는 포함하지 않는다. GameDay 실행과 별도 장비·시뮬레이터 인증이 필요한 기능은 검수 범위에서 제외한다.
