#requires -Version 5.1
# Build a disposable two-project solution. The adjacent solution and release scripts stay untouched.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Artifacts, [Parameter(Mandatory)][string]$Launcher)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$stage = (Resolve-Path -LiteralPath "$Launcher\..\..").Path
if ((Split-Path -Parent $stage) -ne "$root\target" -or
    (Split-Path -Leaf $stage) -notmatch '^pilot-[a-f0-9]{8}$' -or
    $Launcher -ne "$stage\Build\Debug" -or
    $Artifacts -notin "$root\target\025-remote-updater", "$root\target\025-remote-android") {
    throw 'Expected a new isolated launcher Debug build'
}
$project = (New-Item -Path "$stage\UneekorGameUpdater" -ItemType Directory).FullName
foreach ($name in 'Program.cs','UneekorGameUpdater.csproj') {
    Copy-Item -LiteralPath "$root\windows\UneekorGameUpdater\$name" -Destination $project
}
$nsis = @(
    "$env:ProgramFiles\NSIS\makensis.exe"
    "${env:ProgramFiles(x86)}\NSIS\makensis.exe"
    "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1-nsis-3.0.4.1\Bin\makensis.exe"
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$nsis) { throw 'NSIS 3 required' }
& $nsis /V2 /NOCONFIG "/DOUTPUT=$project\Control.exe" "$root\windows\VerifyGameDayApproval\Probe.nsi"
if ($LASTEXITCODE) { throw 'NSIS control build failed' }
$solution = "$stage\UneekorLauncher.sln"
dotnet new sln --output $stage --name UneekorLauncher --no-update-check
if ($LASTEXITCODE) { throw 'Isolated solution creation failed' }
dotnet sln $solution add "$stage\UneekorLauncher\UneekorLauncher.csproj" "$project\UneekorGameUpdater.csproj"
if ($LASTEXITCODE) { throw 'Adding the two projects failed' }
$published = "$Artifacts\updater"
dotnet publish "$project\UneekorGameUpdater.csproj" -c Debug -p:NuGetAudit=false -p:DebugType=None -o $published
if ($LASTEXITCODE) { throw 'Isolated GameDay updater build failed' }
$exe = "$published\UneekorGameUpdater.exe"
$probe = (Get-FileHash -LiteralPath "$project\Control.exe").Hash
if ((& $exe --self-check) -ne $probe -or $LASTEXITCODE) { throw 'Embedded NSIS control mismatch' }
$checked = & "$PSScriptRoot\verify-update-approval.ps1" -PrepareRemoteCheck
$checked | Select-Object -SkipLast 1 | Write-Host
$verifier = $checked[-1]
$adminProbe = Join-Path (Split-Path -Parent $verifier.Path) 'admin.exe'
$report = [ordered]@{ helper = (Get-FileHash -LiteralPath $exe).Hash; probe = $probe
    verifier = $verifier.Path; verifier_sha256 = $verifier.Hash; admin_probe = (Get-FileHash -LiteralPath $adminProbe).Hash
    wpf = (Get-FileHash -LiteralPath "$Launcher\UneekorLauncher.dll").Hash }
$report | ConvertTo-Json | Set-Content -LiteralPath "$published\hashes.json" -Encoding Ascii
Copy-Item -LiteralPath "$published\hashes.json" -Destination "$stage\updater-hashes.json"
Write-Host "PASS isolated two-project solution $solution"
Write-Host "GameDay trial updater SHA-256 $($report.helper)"
