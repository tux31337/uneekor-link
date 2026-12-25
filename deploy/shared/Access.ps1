param([Parameter(Mandatory)][ValidateSet('Open','Restrict')][string]$Action)
$ErrorActionPreference='Stop'
$awsArgs=@('--profile','uneekor-link-personal','--region','ap-northeast-2','--no-cli-pager')
$name='uneekor-link-test'
$sshConfig=Join-Path $env:USERPROFILE '.ssh\uneekor-link-test\config'
$sshArgs=@('-F',$sshConfig,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=8')
$profileSettings=ssh @sshArgs -G link-personal
$ip=($profileSettings | Where-Object { $_ -match '^hostname ' }) -replace '^hostname ',''
$sshPort=[int](($profileSettings | Where-Object { $_ -match '^port ' }) -replace '^port ','')
if ($ip -notmatch '^(\d{1,3}\.){3}\d{1,3}$' -or $sshPort -notin @(22,10022)) { throw 'Check target' }
$account = aws sts get-caller-identity @awsArgs --output text --query Account
if ("$account" -notmatch '^\d{8}4606$') {throw 'Check AWS profile'}
$instance=aws lightsail get-instance @awsArgs --instance-name $name --query 'instance.[publicIpAddress, isStaticIp, state.name]' | ConvertFrom-Json
if ($instance[0] -ne $ip -or $instance[2] -ne 'running') {throw 'Check instance'}
$ports=(aws lightsail get-instance-port-states @awsArgs --instance-name $name | ConvertFrom-Json).portStates
if ($LASTEXITCODE -ne 0) { throw 'Cloud port check failed' }
$connection=(ssh @sshArgs link-personal 'printenv SSH_CONNECTION') -split '\s+'
if ($LASTEXITCODE -or $connection.Count -ne 4 -or $connection[3] -ne "$sshPort") {throw 'Check SSH connection'}
$office=$connection[0]
$legacy=($ports | Where-Object {$_.fromPort -eq 443}).cidrs[0]
$sshPorts=@($ports | Where-Object {$_.fromPort -in @(22,10022)} | Select-Object -ExpandProperty fromPort -Unique)
$sshRanges=@(($ports | Where-Object {$_.fromPort -eq $sshPort}).cidrs)
# The additional SSH address is for deployment only. Never derive legacy HTTPS access from rule order.
$legacySSH=ssh @sshArgs link-personal 'sudo -n sed -n "s/^SHARED_LEGACY_NET=//p" /etc/link-shared/shared.env'
if ($LASTEXITCODE -or $office -notmatch '^(\d{1,3}\.){3}\d{1,3}$' -or $legacySSH -ne ($office+'/32') -or
    $sshRanges -notcontains $legacySSH -or $sshRanges.Count -notin @(1,2) -or
    ($sshRanges | Where-Object {$_ -notmatch '^(\d{1,3}\.){3}\d{1,3}/32$'})) {throw 'SSH source must be the original management address'}
if ($Action -eq 'Open') {
 if ($legacy -ne $legacySSH) { throw 'Expected restricted HTTPS first' }
 $hashes=ssh @sshArgs link-personal 'sudo -n sha256sum /etc/link-personal/Caddyfile /etc/link-personal/legacy-routes.caddy /etc/systemd/system/link-proxy.service.d/shared.conf'
 if ($LASTEXITCODE -or $hashes[0] -notlike '26c54179fe3c825cb36018416f6df2bbc0063f463d9f0add117fed863aec0dc3 *' -or
  $hashes[1] -notlike 'b0e26c1599dc03b25b1f95a124e463fee51c5feca89ae501d7ea4ef28c4ae4a2 *' -or
  $hashes[2] -notlike '6dcccacce399808d5fde48eadbc7da9e8ada066fbff8fc9489189adeafd01101 *') {throw 'Review proxy before changing ingress'}
 $gate=@'
set -eu
ip=$(sudo sed -n 's/^LINK_IP=//p' /etc/link-personal/address.env)
office=$(sudo sed -n 's/^SHARED_LEGACY_NET=\(.*\)\/32/\1/p' /etc/link-shared/shared.env)
[[ $office == "$(echo "$SSH_CLIENT" | cut -d' ' -f1)" ]]
check() {
    [[ $(curl -sS --max-time 5 --connect-to "$ip:443:127.0.0.1:443" -H "X-Forwarded-For: $office" -o /dev/null -w '%{http_code}' "https://$ip$1") == "$2" ]]
}
for r in / /healthz /pilot/healthz /v1/devices /pilot/v1/devices /docs/; do check "$r" 403; done
check /shared/healthz 204
check /shared/v1/devices 401
check /shared/v1/pc/enroll 404
check /shared/accounts/info 404
#
'@
 $gate.Replace([string][char]13,'') | ssh @sshArgs link-personal 'bash -se'
 if ($LASTEXITCODE) {throw 'Non-office proxy test failed'}
 $target='0.0.0.0/0'
} else {
 if ($legacy -ne '0.0.0.0/0') { throw 'Expected public HTTPS first' }
 $target=$legacySSH
}
function Test-SharedPortPolicy($Rules, [string]$Range) {
 # During an SSH migration the two ports must have exactly the same restricted sources.
 $expected=$sshPorts + @(80,443)
 if (($Rules.fromPort | Sort-Object) -join ',' -ne (($expected | Sort-Object) -join ',')) {return $false}
 foreach ($p in $Rules) {
  if ($p.fromPort -ne $p.toPort -or $p.protocol -ne 'tcp' -or $p.state -ne 'open' -or $p.ipv6Cidrs.Count -or $p.cidrListAliases.Count) {return $false}
  $cidrs=if ($p.fromPort -eq 80) {'0.0.0.0/0'} elseif ($p.fromPort -eq 443) {$Range} else {($sshRanges | Sort-Object) -join ','}
  if ((($p.cidrs | Sort-Object) -join ',') -ne $cidrs) {return $false}
 }
 return $true
}
if (!(Test-SharedPortPolicy $ports $legacy)) {throw 'Existing network policy changed'}
function Set-SharedHttpsRange([string]$Range) {
 # Preserve all verified SSH rules and replace only the HTTPS source.
 $rules=foreach ($p in $ports) {
  $cidr=if ($p.fromPort -eq 443) {$Range} else {$p.cidrs -join ','}
  "fromPort=$($p.fromPort),toPort=$($p.toPort),protocol=tcp,cidrs=$cidr"
 }
 $operation=aws lightsail put-instance-public-ports @awsArgs --instance-name $name --port-infos @rules --query operation.id --output text
 if ($LASTEXITCODE -or !$operation) {throw 'Lightsail HTTPS update failed'}
 for ($i=0;$i -lt 8;$i++) {
  Start-Sleep -Seconds 1
  $after=(aws lightsail get-instance-port-states @awsArgs --instance-name $name | ConvertFrom-Json).portStates
  if ($LASTEXITCODE) {continue}
  if (Test-SharedPortPolicy $after $Range) {return}
 }
 throw 'Review post-change rules'
}
try {
 Set-SharedHttpsRange $target
 if ($Action -eq 'Open') {
$httpTests=[ordered]@{'/healthz'=204;'/v1/devices'=401;'/pilot/healthz'=204;'/pilot/v1/devices'=401;'/shared/healthz'=204;'/shared/v1/devices'=401;'/shared/v1/pc'=401;'/shared/v1/pc/enroll'=404;'/shared/accounts/info'=404;'/shared/v1/first-pc'=404;'/shared/docs/'=404}
foreach($r in $httpTests.Keys) {
 $code=curl.exe --max-time 6 -sS -o NUL -w '%{http_code}' "https://$ip$r"
 "$r $code"
 if ($code -ne "$($httpTests[$r])") {throw 'Unexpected HTTPS response'}
}
 }
} catch {
 if ($Action -eq 'Open') { Set-SharedHttpsRange $legacySSH }
 throw
}
"HTTPS $Action verified. SSH and HTTP unchanged."
