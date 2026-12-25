[CmdletBinding()]
param(
    [string]$DeploymentAddress,
    [switch]$OfficeOnly,
    [switch]$CheckWeb,
    [switch]$CreateShortcut
)
$ErrorActionPreference = 'Stop'

function Test-AdminPortPolicy($Rules, [string]$Office, [string]$Source, [string]$Deployment, [bool]$OnlyOffice) {
    # Pin both approved hosts. A second, unrelated /32 is not interchangeable.
    $expected = @($Office)
    if (!$OnlyOffice) {
        if (!$Deployment -or "$Deployment/32" -eq $Office) { return $false }
        $expected += "$Deployment/32"
    }
    foreach ($cidr in $expected) {
        $address = $cidr -replace '/32$', ''
        $parsed = [ipaddress]::None
        if (![ipaddress]::TryParse($address, [ref]$parsed) -or
            $parsed.AddressFamily -ne 'InterNetwork' -or "$parsed/32" -ne $cidr) { return $false }
    }
    if ($expected -notcontains "$Source/32" -or $Rules.Count -ne 3 -or
        (($Rules.fromPort | Sort-Object) -join ',') -ne '80,443,10022') { return $false }
    foreach ($rule in $Rules) {
        if ($rule.protocol -ne 'tcp' -or $rule.fromPort -ne $rule.toPort -or $rule.state -ne 'open' -or
            $rule.ipv6Cidrs.Count -or $rule.cidrListAliases.Count) { return $false }
        $allowed = if ($rule.fromPort -eq 10022) { ($expected | Sort-Object) -join ',' } else { '0.0.0.0/0' }
        if ((($rule.cidrs | Sort-Object) -join ',') -ne $allowed) { return $false }
    }
    return $true
}

function Get-AdminCertificateExpiry([string]$ServerName) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        if (!$client.ConnectAsync($ServerName,443).Wait(8000)) { throw 'Admin HTTPS timeout' }
        $stream = [Net.Security.SslStream]::new($client.GetStream(), $false)
        try {
            if (!$stream.AuthenticateAsClientAsync($ServerName).Wait(8000)) { throw 'Admin TLS timeout' }
            $certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($stream.RemoteCertificate)
            try { return $certificate.NotAfter } finally { $certificate.Dispose() }
        } finally { $stream.Dispose() }
    } finally { $client.Dispose() }
}

if ($MyInvocation.InvocationName -eq '.') { return }
$awsArgs = @('--profile','uneekor-link-personal','--region','ap-northeast-2','--no-cli-pager')
$account = aws sts get-caller-identity @awsArgs --output text --query Account
if ($LASTEXITCODE -or "$account" -notmatch '^\d{8}4606$') { throw 'Check Seoul AWS login' }
$instance = aws lightsail get-instance @awsArgs --instance-name uneekor-link-test --query 'instance.[publicIpAddress,state.name]' | ConvertFrom-Json
if ($LASTEXITCODE -or $instance[0] -ne '54.180.163.150' -or $instance[1] -ne 'running') { throw 'Check Seoul instance' }
$rules = (aws lightsail get-instance-port-states @awsArgs --instance-name uneekor-link-test | ConvertFrom-Json).portStates
if ($LASTEXITCODE) { throw 'Check Lightsail rules' }
$sshArgs = @('-F', (Join-Path $env:USERPROFILE '.ssh\uneekor-link-test\config'),
    '-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=8')
$profile = ssh @sshArgs -G link-personal
if ($LASTEXITCODE -or $profile -notcontains "hostname $($instance[0])" -or $profile -notcontains 'port 10022') {
    throw 'Check registered SSH endpoint'
}
$peer = (ssh @sshArgs link-personal 'printenv SSH_CONNECTION') -split '\s+'
if ($LASTEXITCODE -or $peer.Count -ne 4 -or $peer[3] -ne '10022') { throw 'Check SSH source' }
$office = ssh @sshArgs link-personal 'sudo -n sed -n s/^SHARED_LEGACY_NET=//p /etc/link-shared/shared.env'
if ($LASTEXITCODE -or !(Test-AdminPortPolicy $rules $office $peer[0] $DeploymentAddress $OfficeOnly.IsPresent)) {
    throw 'Unexpected management networks or ports'
}
'Seoul target and management networks verified'
if ($CheckWeb -or $CreateShortcut) {
    $origin = 'https://' + $instance[0]
    $expected = [ordered]@{'/admin/'=200; '/admin/web.js'=200; '/admin/admin.css'=200; '/admin/admins'=401;
        '/admin/devices'=401; '/admin/audit'=401; '/shared/healthz'=204; '/shared/v1/devices'=401; '/shared/admin/'=404}
    foreach ($path in $expected.Keys) {
        $status = curl.exe --max-time 8 -sS -o NUL -w '%{http_code}' "$origin$path"
        if ($LASTEXITCODE -or $status -ne "$($expected[$path])") { throw "Unexpected HTTPS status for $path" }
    }
    $page = Invoke-WebRequest -UseBasicParsing -Uri "$origin/admin/" -MaximumRedirection 0 -TimeoutSec 8
    if ($page.Content -notmatch 'id="otp"' -or $page.Headers['Cache-Control'] -notmatch 'no-store') {
        throw 'Expected the MFA login page'
    }
    $expiry = Get-AdminCertificateExpiry $instance[0]
    if ($expiry -le (Get-Date).AddHours(24)) { throw 'Check admin certificate renewal' }
    "Admin HTTPS verified. Certificate valid until $($expiry.ToUniversalTime().ToString('u'))"
    if ($CreateShortcut) {
        $shortcut = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Uneekor Link Admin.url'
        $content = "[InternetShortcut]`r`nURL=$origin/admin/`r`n"
        if (Test-Path -LiteralPath $shortcut) {
            if ([IO.File]::ReadAllText($shortcut) -cne $content) { throw 'Review existing shortcut' }
        } else {
            $file = [IO.File]::Open($shortcut, 'CreateNew', 'Write')
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($content)
                $file.Write($bytes, 0, $bytes.Length)
            } finally { $file.Dispose() }
        }
    }
}
