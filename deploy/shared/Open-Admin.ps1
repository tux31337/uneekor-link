[CmdletBinding()]
param([switch]$FirstReader, [switch]$Check)
$ErrorActionPreference = 'Stop'
$config = Join-Path $env:USERPROFILE '.ssh\uneekor-link-test\config'
$target = 'link-personal'
$options = @('-F', $config, '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8')
$profile = ssh @options -G $target
if ($LASTEXITCODE -or $profile -notcontains 'hostname 54.180.163.150' -or $profile -notcontains 'port 10022') {
    throw '서울 개발 서버 SSH 설정을 확인하세요.'
}
$url = 'http://127.0.0.1:18790/'
$arguments = @('-F', ('"' + $config + '"'), '-o', 'StrictHostKeyChecking=yes', '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=8', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30',
    '-N', '-L', '127.0.0.1:18790:127.0.0.1:18790', $target)
$tunnel = Start-Process -FilePath "$env:WINDIR\System32\OpenSSH\ssh.exe" -ArgumentList $arguments -WindowStyle Hidden -PassThru
try {
    # A different process on this port must never receive a password or an invite.
    $listening = $false
    for ($attempt = 0; $attempt -lt 16; $attempt++) {
        if ($tunnel.HasExited) { break }
        $listener = Get-NetTCPConnection -State Listen -LocalPort 18790 -LocalAddress 127.0.0.1 -ErrorAction SilentlyContinue
        if ($listener -and $listener.OwningProcess -eq $tunnel.Id) { $listening = $true; break }
        Start-Sleep -Milliseconds 500
    }
    if (!$listening -or $tunnel.HasExited) { throw 'SSH 연결과 18790 포트 사용 여부를 확인하세요.' }
    $page = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 6 -MaximumRedirection 0
    if ($page.StatusCode -ne 200 -or $page.Content -notmatch 'data-environment="seoul-dev"' -or
        $page.Content -notmatch 'id="reader-name"') { throw '서울 관리자 화면을 확인할 수 없습니다.' }
    if ($Check) { 'PASS Seoul login page over local SSH forwarding'; return }
    if ($FirstReader) {
        $keyTool = Join-Path $PSScriptRoot 'AdminKey.ps1'
        # Resume an unclaimed invitation only on the Windows profile that created it.
        # Never reset an existing password or issue a second grant on retry.
        $lookup = @'
import json, pathlib, sqlite3, time
rows = json.loads(pathlib.Path('/etc/link-admin-read/readers.json').read_bytes())
if not rows:
    print('{"state":"new"}')
elif len(rows) != 1:
    print('{"state":"multiple"}')
else:
    row = rows[0]
    with sqlite3.connect('file:/var/lib/link-shared/account-pc.sqlite3.admin-access?mode=ro',uri=True) as db:
        exists = db.execute("select 1 from sqlite_master where type='table' and name='admin_passwords'").fetchone()
        if exists and db.execute('select 1 from admin_passwords where grant_id=?',(row['grant_id'],)).fetchone():
            print('{"state":"active"}')
        elif row['expires_ms'] <= time.time() * 1000:
            print('{"state":"expired"}')
        else:
            print(json.dumps(dict(state='pending',name=row['name'],fingerprint=row['invite_sha256'])))
'@
        $result = $lookup | ssh @options $target 'sudo -n python3 -I -'
        if ($LASTEXITCODE -or !$result) { throw '첫 계정의 등록 상태를 확인하지 못했습니다.' }
        $registered = $result | ConvertFrom-Json
        if ($registered.state -eq 'new') {
            Write-Host '서울 개발 서버의 진단 기록 전체를 조회할 본인 계정을 등록합니다. 다른 계정을 발급할 권한은 부여되지 않습니다.'
            $name = ([string](Read-Host '첫 조회 아이디를 입력하세요. 취소하려면 Enter를 누르세요')).Trim()
            if (!$name) { return }
            if ($name -cnotmatch '^[a-z0-9][a-z0-9_-]{0,47}$') { throw '아이디는 영문 소문자, 숫자, 밑줄, 하이픈으로 최대 48자까지 입력하세요.' }
            if ($tunnel.HasExited) { throw 'SSH 연결이 종료됐습니다.' }
            $label = [guid]::NewGuid().ToString('N')
            $digest = & $keyTool -Action New -Label $label
            $digest | ssh @options $target "sudo -n /usr/local/sbin/link-admin-readers invite $name"
            if ($LASTEXITCODE) { throw '초대 결과를 서버 관리자에게 확인하세요.' }
        } elseif ($registered.state -eq 'pending') {
            $name = $registered.name
            $label = $null
            $directory = Join-Path $env:LOCALAPPDATA 'UneekorLink\Admin'
            foreach ($file in Get-ChildItem -LiteralPath $directory -Filter 'reader-*.dpapi' -File -ErrorAction SilentlyContinue) {
                if ($file.Name -cnotmatch '^reader-([a-f0-9]{32})\.dpapi$') { continue }
                $candidate = $Matches[1]
                try { $digest = & $keyTool -Action Fingerprint -Label $candidate } catch { continue }
                if ($digest -ceq $registered.fingerprint) { $label = $candidate; break }
            }
            if (!$label) { throw '이 Windows 사용자에게 발급된 초대 코드를 찾지 못했습니다.' }
        } elseif ($registered.state -eq 'expired') {
            throw '첫 초대가 만료됐습니다. 서버 관리자에게 재발급을 요청하세요.'
        } elseif ($registered.state -ne 'active') {
            throw '첫 계정 등록 대상이 아닙니다. 일반 로그인으로 접속하세요.'
        }
        if ($registered.state -ne 'active') {
            $complete = & (Join-Path $PSScriptRoot 'Set-AdminPassword.ps1') -Reader $name -Label $label -Tunnel $tunnel
            if (!$complete) { return }
            Write-Host '비밀번호 설정이 완료됐습니다. 브라우저에서 같은 아이디와 비밀번호로 로그인하세요.'
        }
    }
    if ($tunnel.HasExited) { throw 'SSH 연결이 종료됐습니다.' }
    Start-Process -FilePath $url
    [void](Read-Host '관리 화면을 사용하는 동안 이 창을 유지하세요. 로그아웃 후 Enter를 누르면 터널이 닫힙니다')
} finally {
    if (!$tunnel.HasExited) { $tunnel.Kill(); $tunnel.WaitForExit() }
    $tunnel.Dispose()
}
