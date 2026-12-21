param([switch]$Preview, [switch]$SkipBuild, [switch]$Release, [switch]$ConfirmationExpiry)
$ErrorActionPreference = 'Stop'
if ($Preview -and $ConfirmationExpiry) { throw 'Choose either -Preview or -ConfirmationExpiry' }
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
    node scripts/smoke-account.mjs @options
    if ($LASTEXITCODE -ne 0) { throw 'Deployment integration failed' }
} finally {
    $env:LINK_TEST_ARTIFACTS = $oldArtifacts
    $env:LINK_TEST_UPDATER = $oldUpdater
    $env:LINK_TEST_DEPLOYMENT_SERVER = $oldServer
    $env:LINK_TEST_RELEASE = $oldRelease
    Pop-Location
}
