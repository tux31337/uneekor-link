# 작업 기록

[023 개발자 테스트 등록 관리](023-developer-reset.md) · 전용 계정 배정과 회수, 등록 해제, 새 QR 등록 및 격리 검증

[현재 인계 현황](../handoff.md) · [019~024 개발 순서](../remote-control.md#019-이후-개발-순서) · [모바일 연동](../integration/mobile.md) · [Windows 연동](../integration/launcher.md) · [API 문서](../api/README.md)

## 이번 인계

| 문서 | 확인할 내용 |
| --- | --- |
| [② Power-U 리포트 중계](report-relay.md) | [필드 대조](report-mapping.md), 서버·SDK·RN 데이터 전용 모의 검증 완료. 실측·외부 계약 확인 전 |
| [⑦ 선택 PC](selected-device.md) | 계정별 선택 저장·복원과 권한 상실 시 초기화, 모바일 연동 |
| **[023 Windows Agent 설치와 관리자 배포](023-agent-release.md)** | 서울 DEV의 [0.23.0 복귀 #3](023-agent-release.md#서울-dev-복귀-검수)을 확인했다. [교체 확정 전 180초 차단 만료](023-agent-release.md#교체-확정-전-180초-차단-만료)는 Windows 격리 검증을 마쳤다. 다음은 [서버에서 실행 중인 조회](023-agent-release.md#재개-순서)다. |
| **[023 관리자 페이지와 Agent 업데이트](023-agent-deployments.md)** | 임시 PC 두 대에서 DEV 배포·중지·복귀, 자동 복구와 QA 승격을 검증했다. 사내 실제 배포 전이다. |
| **[023 Link Agent 자동 업데이트와 롤백](023-auto-update.md#예약-응답-유실과-도구-중단)** | 파일 교체 전후 서버 재시작과 [새 Agent 확정 전 명령 차단](023-agent-deployments.md#계약과-검증-근거)을 검증했다. |
| **[최우선 · 019 PC 탭 실행 결과와 장비 상태](019-launcher-software.md#pc-탭-실행-결과와-장비-상태)** | 먼저 AIMY의 과거 실행 결과 문구와 시각을 바로잡는다. 이어서 장비 카드와 **Check software**의 새로고침을 대조하고 PC 스캔에서 안전하게 재사용할 판정 기준을 확인한다. |
| [021 게임 정상 종료와 전환](021-game-switching.md) | [관찰 도구](021-game-switching.md#읽기-전용-실기-검수) 검증 완료. GameDay 필수 업데이트로 실행 대기. [WPF 거부 응답 구분 실패](021-game-switching.md#종료-응답-대조)로 원격 종료 보류 |
| [020 PC 준비 상태와 실행 진단](020-pc-readiness.md) | [Pixel에서 앱 재시작과 Wi-Fi 재연결 후 Show 결과 복구](020-pc-readiness.md#pixel-결과-복구) 확인. 모바일망 전환과 게임 실행 중 복구 대기 |
| [019 런처 종료와 제품별 실행](019-launcher-software.md) | [서울 v7 재기동과 등록 초기화](019-launcher-software.md#서울-v7-재기동과-등록-초기화) 후 검수 PC 1대 재등록. [Windows 수정본](019-launcher-software.md#런치모니터-수정본-검증과-전달) 설치와 [Pixel 실기](019-launcher-software.md#pixel-제품-판정) 대조 대기. |
| [018 Link 연결 해제와 재등록](018-unlink.md) | 신청 취소·나가기, PC 등록 해제·재등록, 휴대폰 목록은 서울 019에서 지원. 이메일 OTP 변경은 실발송 연동 전까지 비활성 |
| [017 설치와 개발자 관리 도구](017-developer-tools.md) | 설치·재설치 로컬 검증, 서울 서버 배포 및 신규 QR 발급·취소 확인. DB 관리 API, 등록 초기화, 관리자 웹과 가상 PC는 계획 단계 |
| [016 개발자 배포 및 문서](016-developer-release.md) | 단일 Windows EXE, 015 기준 개발 문서와 기존 CloudFront 재배포 검증 |
| [015 실제 런처와 실계정 모바일 연동](015-real-launcher.md#r5-두-실계정-검증-결과) | 서울 격리 환경에서 두 실계정의 Owner·Member 권한 관리, 명령 5종과 회수 후 재접속 통과. 공개 PC는 휴대폰 첫 등록 대기 |

## 이전 배포와 연동 이력

| 문서 | 당시 범위 |
| --- | --- |
| [014 서울 외부망 PC 공유 시험](014-shared-trial.md) | 외부 HTTPS·WSS, 시험 인증, Windows Agent와 Android 전달 자료, 실측 및 원복 |
| [013 AWS 개발 문서](013-aws-docs.md) | CloudFront Free와 비공개 문서 배포, 비용 차단, 지정 공인 IP에서의 열람 검증 |
| [012 PC별 Owner와 Member, Windows Agent](012-shared-pc.md) | 새 제품 기준, 런처 전용 QR과 승인·회수, 기존 시험과 구분할 사항 |
| [011 서버 배포와 런처 인계](011-internal-handoff.md) | [일반 Debug F5 연결과 프론트 개발자용 ZIP](011-internal-handoff.md#일반-debug-f5-연결과-프론트-개발자용-zip), 서울 v4 검수 결과와 원복 |
| [009 사내 파일럿](009-team-pilot.md) | 설정 QR과 트레이 등록의 차이, 실계정 시험 이력 |
| [008 기기 등록](008-device-registration.md#첫-등록-시험-api) | 첫 PC 등록, 계정 일치, 세션 폐기, 후속 기기 등록 정책 |

## 별도 검증과 운영

- [010 창 제어와 장비 상태](010-launcher-controls.md)에서 v2·v3 동작과 센서 실기 범위를 확인한다. 서울 019는 v4의 5종과 v5의 런처 종료, v6의 제품 조회, v7의 게임 실행 4종을 지원한다.
- [006 WPF 연동](006-wpf-integration.md)에는 기존 출력 보호, 오너 전환과 창 복원 기록이 있다.
- [001 개인 AWS](001-aws-guardrails.md)에는 관리망 접근, 비용, 인증서 갱신과 복구 기록이 있다.

## 이전 검증 기록

| 문서 | 당시 범위 |
| --- | --- |
| [007 LTE 시험](007-lte-direct.md) | Android 임시 접속과 예외 회수 |
| [005 HTML 콘솔](005-html-console.md) | 관리 PC의 모의 등록과 명령 확인 |
| [004 런처 직접 연결](004-launcher-direct.md) | v1 명령, 결과와 코드 승인 방식 |
| [003 서버 전달](003-server-launcher.md) | 모의 PC 두 대 중 한 대에 명령 보내기 |
| [002 PC 연결 방식](002-pc-connection.md) | 런처 직접 연결 결정 배경 |

각 문서의 환경과 절차는 작성 시점 기준이다. 새 시험은 [개발 안내](../../README.md)에서 시작한다.
