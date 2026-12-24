param(
    [switch]$Preview, [switch]$SkipBuild, [switch]$Release, [switch]$ConfirmationExpiry,
    [switch]$DisconnectResult, [switch]$DisconnectAck, [switch]$FullConfirmation,
    [switch]$LongDisconnect, [switch]$ShortDisconnect, [switch]$LoseReleaseReply, [switch]$FailReleaseRequest,
    [switch]$RestartAfterReleaseFailure, [switch]$HoldAckThroughTimeout, [switch]$NoResultDelay
)
$ErrorActionPreference = 'Stop'
if ($Preview -and $ConfirmationExpiry) { throw 'Choose either -Preview or -ConfirmationExpiry' }
if (@($DisconnectResult, $DisconnectAck, $LongDisconnect, $ShortDisconnect, $HoldAckThroughTimeout, $NoResultDelay).Where({ $_.IsPresent }).Count -gt 1) {
    throw 'Choose only one of -DisconnectResult, -DisconnectAck, -LongDisconnect, -ShortDisconnect, -HoldAckThroughTimeout or -NoResultDelay'
}
if (@($LoseReleaseReply, $FailReleaseRequest, $RestartAfterReleaseFailure).Where({ $_.IsPresent }).Count -gt 1) {
    throw 'Choose only one of -LoseReleaseReply, -FailReleaseRequest or -RestartAfterReleaseFailure'
}
if (($LoseReleaseReply -or $FailReleaseRequest -or $RestartAfterReleaseFailure) -and -not $ShortDisconnect) {
    throw '-LoseReleaseReply, -FailReleaseRequest and -RestartAfterReleaseFailure require -ShortDisconnect'
}
if (($LongDisconnect -or $ShortDisconnect -or $HoldAckThroughTimeout -or $NoResultDelay) -and -not $FullConfirmation) {
    throw '-LongDisconnect, -ShortDisconnect, -HoldAckThroughTimeout and -NoResultDelay require -FullConfirmation'
}
if (($DisconnectResult -or $DisconnectAck -or $FullConfirmation) -and -not $ConfirmationExpiry) {
    throw '-DisconnectResult, -DisconnectAck and -FullConfirmation require -ConfirmationExpiry'
}
if ($FullConfirmation -and $Release) { throw '-FullConfirmation requires the standalone Debug updater' }
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$oldArtifacts = $env:LINK_TEST_ARTIFACTS
$oldUpdater = $env:LINK_TEST_UPDATER
$oldServer = $env:LINK_TEST_DEPLOYMENT_SERVER
$oldRelease = $env:LINK_TEST_RELEASE
try {
    $out = 'target/qa-023-managed'
    if (-not $SkipBuild) {
        $profile = if ($Release) { 'release' } else { 'dev' }
        cargo build --locked -p link-server --profile $profile
        if ($LASTEXITCODE -ne 0) { throw 'Link server build failed' }
        foreach ($build in 'A','B') {
            $version = if ($build -eq 'A') { '1.0.0' } else { '2.0.0' }
            dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release -r win-x64 --no-self-contained `
                -p:DefineConstants=VERIFY_UPDATE -p:PublishSingleFile=true "-p:Version=$version" `
                --artifacts-path "$out/build-$build" -o "$out/$build"
            if ($LASTEXITCODE -ne 0) { throw "Agent $build build failed" }
        }
        foreach ($project in 'windows/Verify/VerifyShared.csproj','windows/Updater/LinkUpdater.csproj') {
            dotnet build $project --artifacts-path $out
            if ($LASTEXITCODE -ne 0) { throw "Build failed for $project" }
        }
    }
    $env:LINK_TEST_ARTIFACTS = (Resolve-Path -LiteralPath $out).Path
    $env:LINK_TEST_UPDATER = (Resolve-Path -LiteralPath "$out/bin/LinkUpdater/debug/LinkUpdater.exe").Path
    $env:LINK_TEST_RELEASE = if ($Release) { '1' } else { $null }
    if ($Release) {
        $env:LINK_TEST_DEPLOYMENT_SERVER = (Resolve-Path -LiteralPath 'target/release/link-server.exe').Path
        $env:LINK_TEST_UPDATER = (Resolve-Path -LiteralPath 'target/release-023-deployments/windows/LinkUpdater.exe').Path
    } else { $env:LINK_TEST_DEPLOYMENT_SERVER = $null }
    $mode = if ($Preview) { '--admin-preview' } else { '--admin' }
    $options = @('--deployments', $mode)
    if ($ConfirmationExpiry) { $options += '--confirmation-expiry' }
    if ($FullConfirmation) { $options += '--full-confirmation' }
    if ($NoResultDelay) { $options += '--no-result-delay' }
    if ($HoldAckThroughTimeout) { $options += '--hold-ack-through-timeout' }
    if ($LongDisconnect) { $options += '--long-disconnect' }
    if ($ShortDisconnect) { $options += '--short-disconnect' }
    if ($LoseReleaseReply) { $options += '--lose-release-reply' }
    if ($FailReleaseRequest) { $options += '--fail-release-request' }
    if ($RestartAfterReleaseFailure) { $options += '--restart-after-release-failure' }
    if ($DisconnectResult) { $options += '--disconnect-result' }
    if ($DisconnectAck) { $options += '--disconnect-ack' }
    node scripts/smoke-account.mjs @options
    if ($LASTEXITCODE -ne 0) { throw 'Deployment integration failed' }
} finally {
    $env:LINK_TEST_ARTIFACTS = $oldArtifacts
    $env:LINK_TEST_UPDATER = $oldUpdater
    $env:LINK_TEST_DEPLOYMENT_SERVER = $oldServer
    $env:LINK_TEST_RELEASE = $oldRelease
    Pop-Location
}
