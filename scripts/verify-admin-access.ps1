$ErrorActionPreference = 'Stop'
$shared = Join-Path $PSScriptRoot '..\deploy\shared'
. (Join-Path $shared 'Test-AdminAccess.ps1')
$officeNet = '192.0.2.10/32'
$deployIp = '198.51.100.3'
function New-TestPort([int]$Port, [string[]]$Cidrs) {
    [pscustomobject]@{fromPort=$Port; toPort=$Port; cidrs=$Cidrs; state='open'; protocol='tcp'; ipv6Cidrs=@(); cidrListAliases=@()}
}
$web = @((New-TestPort 443 '0.0.0.0/0'), (New-TestPort 80 '0.0.0.0/0'))
function Test-RuleCase($Ports, [bool]$Expected, $Source=$deployIp, $Office=$officeNet, $Deployment=$deployIp, [bool]$Only=$false) {
    if ((Test-AdminPortPolicy $Ports $Office $Source $Deployment $Only) -ne $Expected) {
        throw "Unexpected policy decision, expected $Expected"
    }
}
$ssh = New-TestPort 10022 @("$deployIp/32",$officeNet)
$normal = $web + @($ssh)
Test-RuleCase $normal $true
Test-RuleCase $normal $true '192.0.2.10'
Test-RuleCase $normal $false '192.0.2.11'
Test-RuleCase $normal $false -Only $true
Test-RuleCase $normal $false -Deployment ''
Test-RuleCase $normal $false -Office '192.0.2.10/24'
Test-RuleCase $normal $false -Deployment '198.51.100.4'
$single = $web + @((New-TestPort 10022 $officeNet))
Test-RuleCase $single $true '192.0.2.10' -Only $true
Test-RuleCase $single $false -Only $true
Test-RuleCase $single $false
foreach ($range in @('0.0.0.0/0','198.51.100.0/24','198.51.100.4/32',$officeNet)) {
    Test-RuleCase ($web + @((New-TestPort 10022 @($officeNet,$range)))) $false
}
foreach ($port in @(22,18790,8789)) {
    Test-RuleCase ($normal + @((New-TestPort $port '0.0.0.0/0'))) $false
}
foreach ($field in @('toPort','ipv6Cidrs','cidrListAliases','protocol','state')) {
    $copy = $ssh.PSObject.Copy()
    $copy.$field = 'unexpected'
    Test-RuleCase ($web + @($copy)) $false
}
'PASS: 22 management network checks'

# Use a throwaway per-user directory. No real credentials or clipboard changes.
$original = $env:LOCALAPPDATA
$temporary = Join-Path $env:TEMP ("link-test-" + [guid]::NewGuid())
try {
    $env:LOCALAPPDATA = $temporary
    $tool = Join-Path $shared 'AdminKey.ps1'
    $hash = & $tool -Action New -Label check
    if ($hash -cnotmatch '^[a-f0-9]{64}$' -or $hash -cne (& $tool -Action Fingerprint -Label check)) {
        throw 'Fingerprint mismatch'
    }
    $refused = $false
    try { & $tool -Action New -Label check } catch { $refused = $true }
    if (!$refused -or $hash -cne (& $tool -Action Fingerprint -Label check)) { throw 'Existing key overwritten' }
    'PASS: protected key creation, fingerprint and overwrite refusal'
} finally {
    $env:LOCALAPPDATA = $original
    $admin = Join-Path $temporary 'UneekorLink\Admin'
    $file = Join-Path $admin 'reader-check.dpapi'
    if (Test-Path -LiteralPath $file) { [IO.File]::Delete($file) }
    foreach ($dir in @($admin, (Join-Path $temporary 'UneekorLink'), $temporary)) {
        if ([IO.Directory]::Exists($dir)) { [IO.Directory]::Delete($dir, $false) }
    }
}
