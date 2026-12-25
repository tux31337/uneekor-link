# Link 025 · 격리 Windows 서비스 검수

## 호스트에서 준비

서비스 설치·제거와 복원이 허용된 폐기용 Windows x64 VM 전용이다. ZIP과 ISO의 SHA-256을 별도로 받은 검수 기록과 대조한다. ZIP을 호스트에서 풀고 PowerShell에서 아래 첫 줄로 지문과 만료, Hyper-V 준비 상태를 확인한다. 동봉한 JSON은 파일 대조용이다. 승인된 출처인지 판단하는 근거로 쓰지 않는다.

```powershell
.\prepare-lab-vm.ps1
# 새 VM이 필요한 Hyper-V 검수 호스트에서만 별도의 Windows 설치 ISO 경로를 지정한다.
.\prepare-lab-vm.ps1 -WindowsIso D:\Media\Windows.iso -Create -WhatIf
.\prepare-lab-vm.ps1 -WindowsIso D:\Media\Windows.iso -Create
```

- 인자 없는 점검은 읽기 전용이다. 새 VM 생성은 [Hyper-V](https://learn.microsoft.com/en-us/powershell/module/hyper-v/new-vm)와 관리 권한이 있는 호스트에서만 진행한다. 기존 VM·경로는 덮어쓰지 않는다. 생성 도중 오류가 나면 전원을 켜지 말고 호스트에서 상태를 확인한다.
- 생성 설정은 2세대, CPU 2개, 메모리 4 GiB, 가상 디스크 80 GiB, 보안 부팅과 가상 TPM, 네트워크 어댑터 없음이다. 자동 시작과 자동 검사점을 끈다. 출력된 VM ID를 기록한다. Windows 설치와 부팅은 별도다. 기존 VirtualBox·VMware 격리 VM도 아래 조건을 충족하면 사용할 수 있다.
- 기본 콘솔에서 오프라인 설치 가능한 Windows x64를 준비한다. 게스트 이름을 `LINK025-VM`으로 지정하고 관리자와 별도로 로컬 표준 사용자 `LinkLabA`, `LinkLabB`를 만든다. UAC 활성화, .NET Framework 4.8 이상, A·B의 첫 로그인과 재부팅을 마친다. 설치 미디어, 네트워크, 공유 폴더·드라이브, 클립보드 공유와 고급 세션을 분리한다.
- 시험 ISO만 게스트 광학 드라이브에 연결한다. 호스트에서 시험 파일을 실행하거나 시험 인증서를 신뢰 저장소에 등록하지 않는다. 만료 전까지 검수를 끝낼 수 없으면 새 검수본으로 처음부터 다시 진행한다.

## 게스트 검수와 기록

명령은 광학 드라이브의 실제 문자로 바꾼다. A와 B는 각각 활성 콘솔의 일반 권한으로 실행한다. 모든 기록은 VM 밖에 보관한다. 예상 밖 파일·방화벽 변경, 추가 UAC, 중복 실행, 시간 초과 또는 지문 불일치가 발생하면 중단하고 증거 보존 후 원래 스냅샷으로 복원한다.

| 순서 | 작업과 통과 조건 | 기록 |
| --- | --- | --- |
| 1 | 서비스 `UneekorLinkLab025`, `%ProgramFiles%\Link025Lab`, 두 사용자의 `HKCU\Software\Link025Lab`이 없는 상태로 **표식을 만들기 전에** 스냅샷을 만든다. A가 `D:\Trial.exe guest-mark`를 1회 실행한다. | ISO 지문·만료, VM·스냅샷 ID, 시각, 비교 코드, 기준 SHA-256, 서비스 키·방화벽 규칙 수 |
| 2 | 같은 스냅샷을 복원하고 같은 ISO를 다시 연결한다. A와 B가 각각 `D:\Trial.exe guest-check <code>`로 기준 일치와 등록 없음을 확인한다. A의 표식이 사라져야 한다. 표식을 직접 지우지 않는다. B가 출력한 `B confirmation`을 기록한다. | 복원 ID·시각, A·B 결과, B 확인값 |
| 3 | A가 `D:\Trial.exe guest-pair --snapshot-restored <code> <B>`를 실행하고 첫 UAC를 취소한다. 기준 일치, 서비스·폴더·사용자 등록 0건을 확인한다. | 취소 횟수와 변경 여부 |
| 4 | A가 3번 명령을 반복해 한 번 승인한다. 관리자 창을 유지하고 `Pair finished`를 기다린다. 변조 시작 0회, 정상 두 건은 각각 1회, 종료 코드 0, 추가 조작 0회여야 한다. | 두 작업 ID, 시작·승인 횟수, 1.1.0 → 1.2.0 |
| 5 | A를 로그아웃하지 않고 B로 전환해 `D:\Trial.exe guest-b`를 실행한다. 파이프·등록 쓰기·결과 읽기 거절 후 A로 돌아가 추가 호출이 없는지 확인한다. | B 차단·호출 결과 |
| 6 | 관리자 창에서 `restart`를 입력한다. A의 `Both results recovered` 확인 후 `disable`을 입력한다. 각 대기는 10분 이내다. | PID 변경, 두 ID 유지, 추가 시작 0회 |
| 7 | A의 `Disabled request blocked` 확인 후 관리자 창에 `remove`를 입력한다. 서비스·설치 폴더 제거와 A 등록 유지 여부를 확인한다. | 제거 후 지문과 A 버전 |
| 8 | 증거를 보존하고 같은 스냅샷을 복원한다. 같은 ISO로 A와 B가 2번을 반복해 등록이 모두 사라진 것을 확인한 뒤 ISO를 분리한다. | 최종 복원 ID·시각, A·B 지문 |

`<code>`에는 1번의 25자 비교 코드, `<B>`에는 2번의 12자 확인값을 꺾쇠 없이 입력한다. B 확인값은 같은 시험의 기록을 대조하는 용도다. 호스트에서 실제 복원한 스냅샷 ID와 A의 표식 소멸을 따로 확인한다. 이 시험에는 실제 GameDay 패키지, 서울 서버 또는 배포 작업이 포함되지 않는다.
