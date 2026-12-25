# GameDay 2026.11.9 검수 PC 기록

복원 가능한 별도 Windows PC에서 같은 계정으로 기록한다. 기본 경로는 `C:\Uneekor\GameDay`다. 이 도구는 게임이나 설치기를 실행하지 않는다. 프로세스 종료, 작업 등록, 방화벽 변경과 재부팅도 하지 않는다. 각 단계는 실제 시험과 구분해서 기록한다.

## 보관 파일 확인

Node.js 24.2 이상에서 원래 이름의 `GameDay_Update_2026.11.9.0.exe`와 `GameDay_Update_2026.11.9.0.nsisbin`을 같은 폴더에 둔다. 예시의 폴더를 실제 위치로 바꾼다. 이 묶음에는 게임 파일이 없다.

```powershell
node .\review-release.mjs --local "D:\GameDay-Update"
```

`local_hashes_match`가 참이면 두 파일의 크기와 SHA-256이 보관 기록과 일치한다. `hash_unverified`는 발행자를 별도로 확인하지 않았다는 뜻이다. 오류가 나거나 결과가 없으면 일치로 기록하지 않는다.

## 상태 기록

압축을 푼 폴더에서 Windows PowerShell 5.1을 열고 단계마다 해당 명령 한 줄만 실행한다. 회차별로 다른 폴더를 사용한다.

1. 이전 버전 설치·등록과 사용권, 백업을 확인한 뒤 시험 전에 기록한다.

```powershell
.\observe-update-pc.ps1 -Phase Before | Out-File -Encoding utf8 -NoClobber .\before.json
```

2. 승인된 시험을 마친 직후 기록한다. 강제 종료 원인과 시점은 별도 시험 로그에서 확인한다.

```powershell
.\observe-update-pc.ps1 -Phase After -Previous .\before.json | Out-File -Encoding utf8 -NoClobber .\after.json
```

3. 실제 재시작 후 같은 계정으로 로그인해 기록한다.

```powershell
.\observe-update-pc.ps1 -Phase Rebooted -Previous .\after.json | Out-File -Encoding utf8 -NoClobber .\rebooted.json
```

## 확인 기준

- `Changes.BootChanged`가 마지막 단계에서 참이어야 재부팅이 관측된 것이다. `null`, `unknown`은 미확인이다.
- `Registration`의 두 버전이 `2026.11.9`이고 `DefaultPath`가 참인지, `Images` 세 파일이 모두 `target`인지 확인한다. 전체 파일 대조와 실제 게임 동작은 별도 검수한다.
- `Processes`와 `PriorProcessesNoLongerSeen`은 프로세스 이름과 ID의 변화다. PID가 사라져도 종료 원인은 알 수 없다. 다른 게임의 충돌 보고 프로세스가 포함될 수 있다.
- `Rules`와 `Profiles`에서 두 실행 경로의 인바운드·아웃바운드, 차단·중복과 적용 프로필을 전후 비교한다. 규칙 수만으로 실제 통신 성공을 판정할 수 없다.
- `Task`는 현재 계정에 해당하는 이름의 작업 개수와 활성 수다. 소유권이나 실행 성공을 증명하지 않는다. `MachineChanges`는 이 도구가 직접 변경한 설정 수다.
- JSON에는 PC·계정 조합의 지문과 부팅 시각이 있다. 검수 장소에 보관하고 외부 전달 전 공유 범위를 확인한다.
