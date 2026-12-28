[CmdletBinding()]
param(
    [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$')] [string]$Version,
    [Parameter(Mandatory)] [ValidateSet('dev','qa','user')] [string]$Audience,
    [Parameter(Mandatory)] [string]$PrivateKey,
    [Parameter(Mandatory)] [string]$Notes,
    [Parameter(Mandatory)] [DateTimeOffset]$Expires,
    [Parameter(Mandatory)] [string]$Output,
    [switch]$IncludeGameService,
    [string]$PreviousPackage,
    [string]$CompanyThumbprint,
    [uri]$TimestampServer
)
$ErrorActionPreference = 'Stop'
if ($Expires -le [DateTimeOffset]::UtcNow) { throw 'Expected a future expiration' }
if ($IncludeGameService -and $Audience -ne 'dev') { throw 'The game installation service is DEV only.' }
if ($Audience -eq 'user' -and (!$CompanyThumbprint -or !$TimestampServer)) {
    throw 'User releases require the company Authenticode certificate and a timestamp service.'
}
$Audience = $Audience.ToLowerInvariant()
$channel = if ($Audience -eq 'dev') { 'DEV' } else { 'QA' }
$PrivateKey = (Resolve-Path -LiteralPath $PrivateKey).Path
$Notes = (Resolve-Path -LiteralPath $Notes).Path
if ($PreviousPackage) { $PreviousPackage = (Resolve-Path -LiteralPath $PreviousPackage).Path }
if (Test-Path -LiteralPath $Output) { throw 'Choose a new output folder for this release.' }
$destination = (New-Item -ItemType Directory -Path $Output).FullName
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $key = node scripts/package-agent.mjs $PrivateKey
    if ($LASTEXITCODE -ne 0 -or $key -notmatch '^04[0-9a-f]{128}$') { throw 'Invalid P-256 public key' }
    $build = Join-Path $destination 'build'
    $options = @("-p:Version=$Version", "-p:UpdateChannel=$channel", "-p:UpdateAudience=$Audience", "-p:UpdatePublicKey=$key")
    if ($IncludeGameService) {
        $game = Join-Path $destination 'game'
        dotnet publish windows/GameService/UneekorGameService.csproj -c Release --artifacts-path "$game\build" `
            -o "$game\service" "-p:GameServiceBuild=$game" -p:EnableSourceControlManagerQueries=false `
            -p:DebugType=None -p:DebugSymbols=false -p:UseSharedCompilation=false
        if ($LASTEXITCODE) { throw 'Game service publish failed' }
        $options += "-p:ManagedGameBuild=$game"
    }
    dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -p:SeoulRelease=true @options --artifacts-path $build -o "$build/publish"
    if ($LASTEXITCODE -ne 0) { throw 'Agent publish failed' }
    $id = "$Version-$Audience"
    $exe = Join-Path $destination "UneekorLinkAgent-$id.exe"
    Copy-Item -LiteralPath "$build/publish/UneekorLinkAgent.exe" -Destination $exe
    if ($CompanyThumbprint) {
        $certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$CompanyThumbprint"
        $parameters = @{FilePath=$exe; Certificate=$certificate; HashAlgorithm='SHA256'}
        if ($TimestampServer) { $parameters.TimestampServer = $TimestampServer.AbsoluteUri }
        $signed = Set-AuthenticodeSignature @parameters
        $check = Get-AuthenticodeSignature -LiteralPath $exe
        if ($signed.Status -ne 'Valid' -or $check.Status -ne 'Valid' -or
            $check.SignerCertificate.Thumbprint -ne $CompanyThumbprint -or
            ($Audience -eq 'user' -and !$check.TimeStamperCertificate)) { throw 'Company signature verification failed' }
    }
    if ($IncludeGameService) {
        $check = Start-Process -FilePath $exe -ArgumentList '--check-game-package' -Wait -PassThru -WindowStyle Hidden
        if ($check.ExitCode -ne 0) { throw 'Embedded game service check failed' }
    }
    node scripts/package-agent.mjs $PrivateKey $exe $id $Audience $Expires.ToString('o') $Notes "$destination\$id.link"
    if ($LASTEXITCODE -ne 0) { throw 'Release signing failed' }
    if ($PreviousPackage) {
        # Carry just the two signed release descriptions, never the publishing key.
        $pair = foreach ($path in $PreviousPackage, "$destination\$id.link") {
            $reader = [IO.File]::OpenText($path)
            try { $package = $reader.ReadLine() | ConvertFrom-Json }
            finally { $reader.Dispose() }
            if ($package.audience -cne $Audience) { throw 'Updater audience mismatch' }
            $package.build
        }
        [IO.File]::WriteAllText("$exe.updates.json", ($pair | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    }
    $catalog = @{public_key=$key;builds=@()} | ConvertTo-Json
    [IO.File]::WriteAllText("$destination\catalog.json",$catalog,[Text.UTF8Encoding]::new($false))
    Get-FileHash -LiteralPath $exe,"$destination\$id.link" -Algorithm SHA256
} finally { Pop-Location }
