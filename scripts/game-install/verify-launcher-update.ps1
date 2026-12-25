#requires -Version 5.1
[CmdletBinding()]
param([switch]$Archive, [switch]$SetupTrial, [switch]$SetupArchive, [switch]$RemotePair,
    [switch]$ArchiveTrial)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$run = Join-Path $root ("target\025-launcher-update\run-" + [guid]::NewGuid().ToString('N'))
$previous = @{}
foreach ($name in 'RestoreSources', 'DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE', 'LINK_WPF_DIR') {
    $previous[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location $root
try {
    $user = [Security.Principal.WindowsIdentity]::GetCurrent()
    if (([Security.Principal.WindowsPrincipal]::new($user)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Run from a non-elevated shell'
    }
    $env:RestoreSources = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { "$env:USERPROFILE\.nuget\packages" }
    $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = '1'
    $build = & "$root\scripts\wpf-pilot\Build.ps1" -Configuration Debug -GameUpdateTrial
    $env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
    $bin = Join-Path $run 'bin\VerifyLauncherUpdate\debug'
    $test = Join-Path $bin 'VerifyLauncherUpdate.dll'
    $flags = @('--artifacts-path', $run, '-p:NuGetAudit=false', '-clp:ErrorsOnly')
    dotnet build windows/VerifyLauncherUpdate -c Debug @flags
    if ($LASTEXITCODE) { throw 'Verifier build failed' }
    foreach ($version in '2026.7.21', '2026.11.9') {
        dotnet build windows/VerifyLauncherUpdate/Fixture -c Release "-p:Version=$version" -o "$bin\$version" @flags
        if ($LASTEXITCODE) { throw "Fixture build failed for $version" }
    }
    if ((Get-FileHash -LiteralPath "$bin\UneekorLauncher.dll").Hash -ne $build[-1].Hash) {
        throw 'Wrong launcher assembly'
    }
    $build[-1] | Format-List | Out-File "$run\launcher.txt" -Encoding UTF8
    Write-Output "Offline verification in $run"
    dotnet $test | Tee-Object -FilePath "$run\checks.txt"
    if ($LASTEXITCODE) { throw 'Update checks failed' }
    if ($RemotePair) {
        dotnet $test --remote-pair | Tee-Object -FilePath "$run\remote-pair.txt"
        if ($LASTEXITCODE) { throw 'Remote update file pair checks failed' }
    }
    if ($Archive) {
        # File-only inspection. No source fallback, installation or package execution.
        dotnet $test --archive | Tee-Object -FilePath "$run\archive.txt"
        if ($LASTEXITCODE) { throw 'Archive checks failed' }
    }
    if ($ArchiveTrial) {
        node scripts/game-install/inspect-payload.mjs --actions |
            Set-Content -LiteralPath "$run\update-actions.json" -Encoding UTF8
        if ($LASTEXITCODE) { throw 'Update installer actions did not match' }
        dotnet $test --archive-trial | Tee-Object -FilePath "$run\archive-trial.txt"
        if ($LASTEXITCODE) { throw 'Offline archive trial failed' }
    }
    if ($SetupTrial) {
        dotnet $test --setup-trial | Tee-Object -FilePath "$run\setup-checks.txt"
        if ($LASTEXITCODE) { throw 'Setup trial checks failed' }
    }
    if ($SetupArchive) {
        # The real cache is never a source of files for the synthetic setup.
        node scripts/game-install/inspect-payload.mjs --setup-actions |
            Set-Content -LiteralPath "$run\setup-actions.json" -Encoding UTF8
        if ($LASTEXITCODE) { throw 'Setup installer actions did not match' }
        dotnet $test --setup-archive | Tee-Object -FilePath "$run\setup-archive.txt"
        if ($LASTEXITCODE) { throw 'Setup archive checks failed' }
    }
}
finally {
    Pop-Location
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
}
