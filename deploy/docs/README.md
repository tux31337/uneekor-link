# 개발 문서 AWS 배포

[인계 현황](../../docs/handoff.md) · [019 v7 게시 결과](../../docs/work/019-launcher-software.md#서울-v7-배포-결과) · [016 재배포 결과](../../docs/work/017-developer-tools.md#016-개발자-배포와-문서) · [013 최초 구축](../../docs/archive/013-aws-docs.md) · [웹 문서 원본](../../docs/api/README.md)

문서만 별도 `https://…cloudfront.net/` 주소에서 제공한다. [사이트 설정](site.yaml)은 `us-east-1`에 전용 비공개 S3와 CloudFront, WAF를 만든다. 서울 Lightsail, 런처, 모바일, 시험 API와 DNS는 변경하지 않는다. 아래 명령은 저장소 루트의 Windows PowerShell에서 실행한다.

## 게시 전 조건

- 문서는 **지정한 공인 IPv4 한 개**에서만 로그인 없이 열린다. `state/docs-aws/office-ip.txt`에 실제 허용 주소 한 개를 `/32`로 적고 Git에서 제외한다. `office`는 이 한 주소만 허용하고 `closed`는 모든 요청을 차단한다.
- 업무용·게스트 Wi-Fi, 유선망, VPN을 별도로 구분하지 않는다. [WAF가 보는 요청 원본 주소](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-ipset-match.html)가 같으면 누구나 같은 권한을 얻는다. 다른 공인 IP로 바뀌면 이전 주소를 즉시 회수한다.
- [CloudFront Free 정액 플랜](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)에서 WAF 규칙 2개와 CloudFront 함수 2개를 사용한다. 요청 함수는 허용된 파일 경로만 통과시키고 CSP·저장 금지 등 보안 헤더는 [응답 함수](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html)가 적용한다. 별도 사용자 지정 응답 헤더 정책은 Free 대상에서 제외된다. 가입 실패 시 롤백과 잔여 리소스를 확인한다. 유료 플랜으로 자동 전환하지 않는다.
- [비공개 S3 원본](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)은 지정한 배포의 서명된 요청으로만 읽는다. [CachingDisabled](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html#managed-cache-caching-disabled)와 `no-store`를 함께 사용해 새 요청은 즉시 원본을 읽는다. 이미 내려받은 파일의 반출은 통제할 수 없다.

## 월 비용과 자동 차단

| 대상 | 기준 | 동작 |
| --- | --- | --- |
| CloudFront Free | 월 100만 요청·100 GB 전송, S3 Standard 저장 비용 5 GB 상당 크레딧 | 플랜에 포함된 트래픽 초과 요금은 없다. 지속적인 초과 시 전송 성능이 조정될 수 있다. [S3 요청](https://aws.amazon.com/s3/pricing/), 플랜 적용 전후의 [WAF](https://aws.amazon.com/waf/pricing/) 등은 별도 비용이 생길 수 있다. |
| 문서 스택 월 실제 비용 | 0.50 USD 초과 | 계정 예산과 같은 수신처로 이메일을 보낸다. |
| 문서 스택 월 실제 비용 | 1 USD 초과 | 이메일 및 [SNS](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-sns-policy.html)로 알린다. Lambda가 해당 월 문서 예산을 다시 조회하고 [WAF 허용 IP 집합](https://docs.aws.amazon.com/waf/latest/APIReference/API_UpdateIPSet.html)을 비운다. |
| [계정 전체](../../docs/work/001-aws-guardrails.md#진행-순서와-결정할-내용) | 월 실제 비용 7·10 USD 초과 | 이메일 경고만 한다. 기존 8.50 USD 실제 비용과 10 USD 예상 비용 알림도 유지한다. |

- 청구 콘솔에서 비용 할당 태그 `aws:cloudformation:stack-name`을 활성화한다. 문서 예산 `uneekor-link-docs-monthly`는 이 값이 `uneekor-link-docs`인 비용을 [필터링](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-create-filters.html)한다. `UnblendedCost`에서 크레딧과 환급을 제외한다. 태그가 없는 비용은 계정 예산에서도 확인한다.
- [AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)는 통상 8~12시간 간격으로 갱신된다. 청구 반영과 차단까지 추가 비용이 생길 수 있어 1 USD를 절대 한도로 보장할 수 없다. WAF가 차단한 요청은 CloudFront 플랜 사용량에서 제외된다.
- 여러 사용자가 사무실 공인 IP를 공유하므로 IP별 5분간 2,000건을 초기 차단 기준으로 정했다. 허용 규칙보다 먼저 평가하며 [추정치 기반 제한](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based-caveats.html)이라 시차가 있다. 비용 차단과 달리 요청이 줄면 제한이 풀린다.
- 비용 차단은 문서 열람만 중단한다. Lambda의 쓰기 권한은 문서 IP 집합과 전용 로그로 제한하며 로그는 7일간 보관한다. 버킷, 문서 파일과 서울 서버는 유지한다. 다음 달에도 자동으로 재개하지 않는다. [수동 복구](#장애-대응과-복구)를 따른다.

## 로컬 검사

Node 24와 Python 3.11 이상을 사용한다. 실제 배포에는 AWS CLI v2가 필요하다. 아래 검사는 AWS 자격을 사용하지 않는다. `access.mjs`는 로컬 주소가 공인 IPv4 `/32` 한 개인지 확인한다. [게시 도구](../../scripts/api-docs/publish.mjs)는 인자가 없으면 로컬 빌드와 파일 검사만 실행한다.

```powershell
npm ci --prefix scripts/api-docs --ignore-scripts
npm test --prefix scripts/api-docs
node scripts/api-docs/publish.mjs
node scripts/api-docs/access.mjs
```

## 스택 생성과 접근 제어

1. 승인된 전용 프로필로 로그인한다. 개인 계정이면 `uneekor-link-personal`과 계정 끝자리 `4606`을 대조한다. 기본 프로필을 사용하지 않는다. 승인된 계정 번호는 이 창의 환경 변수에만 두고 출력하거나 기록하지 않는다.

```powershell
$profileName = Read-Host '승인된 AWS 프로필'
if (!$profileName -or $profileName -eq 'default') { throw '전용 프로필 필요' }
$argsAws = @('--profile', $profileName, '--region', 'us-east-1', '--no-cli-pager')
$env:LINK_DOCS_ACCOUNT = aws sts get-caller-identity @argsAws --query Account --output text
if ($LASTEXITCODE -or $env:LINK_DOCS_ACCOUNT -notmatch '^\d{12}$') { throw 'AWS 로그인 확인 필요' }
$expected = Read-Host '승인된 계정 끝 네 자리'
if ($expected -notmatch '^\d{4}$' -or !$env:LINK_DOCS_ACCOUNT.EndsWith($expected)) { throw '계정 불일치' }
aws cloudformation validate-template @argsAws --template-body file://deploy/docs/site.yaml --query Description
if ($LASTEXITCODE) { throw '템플릿 확인 실패' }
```

2. [접근 검사 도구](../../scripts/api-docs/access.mjs)는 Git 제외 파일 `state/docs-aws/parameters.json`에 접근 모드와 IP를 쓴다. `closed`는 실제 주소 파일 없이도 쓸 수 있고 WAF의 허용 집합을 비운다. 최초 생성 시에만 `AlertEmail`을 함께 넣는다. 아래 예시의 마지막 줄은 운영 중인 사이트의 열람도 중단하므로 최초 생성이나 차단할 때만 실행한다.

```powershell
function Set-LinkDocsAccess {
    param([Parameter(Mandatory)][ValidateSet('closed','office')][string]$Mode)
    node scripts/api-docs/access.mjs $Mode
    if ($LASTEXITCODE) { throw '매개변수 준비 실패' }
    try {
        aws cloudformation deploy @argsAws --stack-name uneekor-link-docs --template-file deploy/docs/site.yaml --capabilities CAPABILITY_IAM --parameter-overrides file://state/docs-aws/parameters.json --no-fail-on-empty-changeset
        if ($LASTEXITCODE) { throw '스택 변경 실패. 구독과 롤백 상태 확인 필요' }
    } finally {
        Remove-Item -LiteralPath state/docs-aws/parameters.json
        Remove-Item -LiteralPath Env:LINK_DOCS_ALERT_EMAIL -ErrorAction SilentlyContinue
    }
}
# 신규 스택을 만들 때만 다음 줄의 주석을 해제한다. 갱신할 때에는 기존 수신처를 유지한다.
# $env:LINK_DOCS_ALERT_EMAIL = Read-Host '비용 알림 이메일'
Set-LinkDocsAccess closed
```

3. 생성 직후에는 허용 IP 집합이 비어 있어야 한다. AWS 콘솔에서 [Free 구독](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-pricingplanmanager-subscription.html)이 `ACTIVE`인지, 연결된 배포와 WAF가 스택의 리소스인지 확인한다. `Domain`은 해당 스택 출력만 사용한다. 아래 검사는 루트, Swagger 직접 링크와 모든 파일이 403인지 확인한다.

```powershell
$domain = aws cloudformation describe-stacks @argsAws --stack-name uneekor-link-docs --query "Stacks[0].Outputs[?OutputKey=='Domain'].OutputValue | [0]" --output text
if ($LASTEXITCODE -or $domain -notmatch '^d[a-z0-9]+\.cloudfront\.net$') { throw '도메인 확인 실패' }
node scripts/api-docs/access.mjs blocked $domain
if ($LASTEXITCODE) { throw '전체 차단 확인 실패' }
```

4. 스택이 `closed`인 동안 변경한 버전을 비공개로 올린다. `--stage`는 관리 PC의 전용 프로필만 허용한다. 이미 같은 산출물을 검증했다면 건너뛴다.

```powershell
npm test --prefix scripts/api-docs
if ($LASTEXITCODE) { throw '문서 검사 실패' }
node scripts/api-docs/publish.mjs --stage $profileName
if ($LASTEXITCODE) { throw '비공개 업로드 실패' }
node scripts/api-docs/access.mjs blocked $domain
if ($LASTEXITCODE) { throw '업로드 후 전체 차단 확인 실패' }
```

5. 허용할 공인 IP와 문서 예산을 확인하고 `Set-LinkDocsAccess office`로 연다. AWS 관리자 로그인은 배포에만 사용한다. WAF 적용 후 등록한 공인 IP에서 아래 검사를 실행한다.

```powershell
node scripts/api-docs/access.mjs verify $domain
if ($LASTEXITCODE) { throw '게시 결과 확인 실패' }
```

6. 이후 `office` 상태의 문서 갱신은 검사 후 `node scripts/api-docs/publish.mjs --publish $profileName`을 실행하고 위 검사를 반복한다. 게시 도구는 STS 계정, 스택의 리전·대상, `FREE`·`ACTIVE`와 접근 모드를 확인한다. 허용 파일만 `site/` 아래로 전송하며 파일마다 MIME 형식, `no-store`와 SHA-256을 지정한다. `index.html`은 마지막에 갱신한다. 스택 출력은 변경 당시의 값이다. 실제 구독 상태와 비용 차단 여부는 각각 CloudFront 구독과 WAF IP 집합에서 확인한다.

## 열람과 차단 검수

| 환경 | 통과 기준 |
| --- | --- |
| 등록한 공인 IP | `verify`로 로그인 없이 전체 경로 200, 보안 헤더와 로컬 빌드 바이트 일치를 확인한다. 브라우저에서 구조도, `http.html?op=sendCommand`, WebSocket, YAML과 JSON 다운로드를 확인한다. |
| 다른 공인 IP 또는 전체 차단 중 | `blocked`로 모든 경로가 403인지 확인한다. 접속한 네트워크의 이름과 무관하게 공인 IP가 동일하면 같은 접근 규칙이 적용된다. |
| 원본 및 경로 제한 | S3 버킷의 `site/index.html`과 `site/openapi.yaml` 직접 요청은 403, 등록한 IP에서 CloudFront의 `/console.html`과 `/pilot/healthz`는 404다. HTTP 요청은 거절되어야 한다. |
| 전달 | [공유 기록](../../docs/archive/009-team-pilot.md#개발자-문서-공유)에 주소, 버전, 파일 지문, 검수일과 미검증 항목을 남긴다. 실제 IP와 계정 정보는 기록하지 않는다. |

검수가 끝나면 PowerShell 창을 닫는다. 실제 회사 주소, 비밀번호, 계정 전체 번호와 등록 QR은 Git과 실행 로그에 남기지 않는다.

## 선택 사항 · GitHub Actions

[워크플로](../../.github/workflows/link-api-docs.yml)는 `main`의 문서·API·배포 관련 변경과 수동 실행에서 검사와 빌드를 수행한다. 기본값에서는 게시 작업이 실행되지 않는다. 먼저 필요한 파일과 현재 API가 같은 커밋에 있는지 확인한다.

1. IAM 변경 승인 후 기존 [GitHub OIDC 공급자](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)와 저장소의 실제 `sub` 형식을 확인한다. 공급자가 없으면 관리자에게 구성을 요청한다. `aud`는 `sts.amazonaws.com`이며 `sub`는 `repo:소유자/저장소:ref:refs/heads/main` 또는 소유자와 저장소에 각각 `@숫자ID`가 붙은 형식이다. `main`과 워크플로 변경 권한을 제한한다.
2. [별도 역할](github.yaml)을 같은 계정의 `us-east-1`에 배포한다. `Subject`에 위의 정확한 값을 지정한다. 예시는 `aws cloudformation deploy @argsAws --stack-name uneekor-link-docs-github --template-file deploy/docs/github.yaml --capabilities CAPABILITY_IAM --parameter-overrides "Subject=$subject"`다. 역할은 문서 스택 조회와 전용 버킷 `site/*` 쓰기만 허용한다.
3. 출력 `RoleArn`을 GitHub Actions 비밀값 `LINK_DOCS_ROLE_ARN`으로, 저장소 변수 `LINK_DOCS_PUBLISH`를 `true`로 설정한다. AWS 장기 키를 등록하지 않는다. 빌드와 게시 작업의 파일 목록 지문이 다르면 업로드를 중단한다. GitHub 실행기는 허용 IP에 추가하지 않는다. 게시 후 같은 커밋에서 빌드한 파일로 등록 IP에서 `verify`를 실행한다.

## 장애 대응과 복구

- 비용 차단 후에는 `Access=office`가 표시돼도 WAF의 실제 IP 집합이 비어 있을 수 있다. 모든 경로에서 403을 확인하고, `Set-LinkDocsAccess closed`로 스택 상태를 맞춘다. 지출 원인과 예산 초과 상태가 해소된 후 허용 IP를 재확인해 수동으로 `office`를 적용한다. 같은 달에 같은 경보가 다시 올 것으로 가정하지 않는다. 차단 알림 후에도 열리면 WAF에서 IP 집합을 즉시 비우고 SNS 구독과 Lambda 로그를 점검한다.
- 접근 차단 실패나 공인 IP 변경 시 GitHub 게시 변수를 끄고 `Set-LinkDocsAccess closed`로 허용 목록을 비운다. 긴급 시 콘솔에서 문서 전용 WAF IP 집합을 먼저 비운다. 반영 후 `blocked`를 확인하고 스택 설정을 일치시킨다. 새 IP를 지정할 때에는 기존 주소를 교체하고 `office` 전환과 검증을 반복한다.
- 파일별 교체이므로 중간 실패 시 서로 다른 버전이 섞일 수 있다. 자동 게시를 중단하고 검증한 직전 작업본으로 전체를 다시 빌드해 게시한다. 허용 파일 목록이 바뀌었다면 CloudFront Function의 목록도 함께 되돌린다. S3 전체 동기화나 삭제는 하지 않는다.
- 종료 시 역할 스택의 버킷 참조를 먼저 해제한다. 활성 구독의 취소는 청구 기간 말에 적용될 수 있다. 리소스 삭제 전 구독과 잔여 과금을 확인한다. 사이트 스택 삭제 후에도 보관되는 버킷과 객체는 별도 승인을 받아 정리한다.
