# 작업 기록

[현재 인계 현황](../handoff.md) · [모바일 연동 시작](../integration/mobile.md) · [배포 런처 실행](../integration/pilot.md) · [API 문서](../api/README.md)

## 이번 인계

| 문서 | 확인할 내용 |
| --- | --- |
| [013 AWS 개발 문서](013-aws-docs.md) | CloudFront Free와 비공개 문서 배포, 비용 차단, 지정 공인 IP에서의 열람 검증 |
| [012 PC별 Owner와 Member, Windows Agent](012-shared-pc.md) | 새 제품 기준, 런처 전용 QR과 승인·회수, 기존 시험과 구분할 사항 |
| [011 서버 배포와 런처 인계](011-internal-handoff.md) | [일반 Debug F5 연결과 프론트 개발자용 ZIP](011-internal-handoff.md#일반-debug-f5-연결과-프론트-개발자용-zip), 서울 v4 검수 결과와 원복 |
| [009 사내 파일럿](009-team-pilot.md) | 설정 QR과 트레이 등록의 차이, 실계정 시험 이력 |
| [008 기기 등록](008-device-registration.md#첫-등록-시험-api) | 첫 PC 등록, 계정 일치, 세션 폐기, 후속 기기 등록 정책 |

## 별도 검증과 운영

- [010 창 제어와 장비 상태](010-launcher-controls.md)에서 v2·v3 동작과 센서 실기 범위를 확인한다. 서울 시험 서버에서는 v4의 창 제어와 상태 조회를 사용한다.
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
