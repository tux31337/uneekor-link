param(
    [Parameter(Mandatory)][uri]$Origin,
    [string]$Name = $env:COMPUTERNAME,
    [string]$Agent = "$PSScriptRoot\..\target\debug\link-windows-agent.exe"
)
$ErrorActionPreference = 'Stop'
if ($Origin.Scheme -ne 'https' -or $Origin.UserInfo -or $Origin.PathAndQuery -ne '/' -or $Origin.Fragment) {
    throw 'Expected HTTPS server origin'
}
if (-not (Test-Path -LiteralPath $Agent -PathType Leaf)) { throw 'Build the agent first' }
$server = $Origin.GetLeftPart([UriPartial]::Authority)
$directory = Join-Path $env:LOCALAPPDATA 'UneekorLink\Simulator'
New-Item -ItemType Directory -Path $directory -Force | Out-Null
$file = Join-Path $directory 'registration.xml'
if (Test-Path -LiteralPath $file) {
    $registration = Import-Clixml -LiteralPath $file
    if ($registration.Origin -ne $server) { throw 'Saved registration belongs to a different server' }
} else {
    $params = @{ Method = 'Post'; ContentType = 'application/json; charset=utf-8'; MaximumRedirection = 0 }
    $body = @{ name = $Name } | ConvertTo-Json
    $pair = Invoke-RestMethod @params -Uri "$server/v1/pairings" -Body $body
    Write-Host "Approve this PC in the app within 5 minutes: $Name / $($pair.code)"
    $until = [DateTime]::UtcNow.AddSeconds($pair.expires_in)
    $exchange = @{ secret = $pair.secret } | ConvertTo-Json
    do {
        Start-Sleep -Seconds 3
        if ([DateTime]::UtcNow -ge $until) { throw 'Pairing expired' }
        $result = Invoke-RestMethod @params -Uri "$server/v1/pairings/exchange" -Body $exchange
    } while ($result.pending)
    $registration = [pscustomobject]@{
        Origin = $server
        Device = [guid]$result.device_id
        Token = ConvertTo-SecureString -String $result.agent_token -AsPlainText -Force
    }
    $registration | Export-Clixml -LiteralPath $file -NoClobber
}
Write-Host "Simulator device $($registration.Device)"
$oldToken, $oldOrigin, $oldDb = $env:LINK_AGENT_TOKEN, $env:LINK_ORIGIN, $env:LINK_AGENT_DB
try {
    $env:LINK_ORIGIN = $server
    $env:LINK_AGENT_DB = Join-Path $directory "$([guid]$registration.Device).sqlite3"
    $env:LINK_AGENT_TOKEN = [System.Net.NetworkCredential]::new('', $registration.Token).Password
    & $Agent --simulate
} finally {
    $env:LINK_AGENT_TOKEN, $env:LINK_ORIGIN, $env:LINK_AGENT_DB = $oldToken, $oldOrigin, $oldDb
}
