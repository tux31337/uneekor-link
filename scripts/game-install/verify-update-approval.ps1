#requires -Version 5.1
# The default test only builds inert fixtures and validates an in-memory definition.
[CmdletBinding()]
param([switch]$TemporaryTask, [switch]$PrepareRemoteCheck)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PrepareRemoteCheck -and $TemporaryTask) { throw 'PrepareRemoteCheck builds and validates only' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Start from the ordinary, non-elevated launcher account'
}
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$source = Join-Path $root 'windows\VerifyGameDayApproval'
$out = Join-Path $root ('target\025-approval\' + [Guid]::NewGuid().ToString('N'))
$nsis = @(
    "$env:ProgramFiles\NSIS\makensis.exe"
    "${env:ProgramFiles(x86)}\NSIS\makensis.exe"
    "$env:LOCALAPPDATA\electron-builder\Cache\nsis\nsis-3.0.4.1-nsis-3.0.4.1\Bin\makensis.exe"
) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (!$nsis) { throw 'Install NSIS 3 or prepare the local electron-builder NSIS cache' }
$sdk = dotnet --list-sdks | Select-Object -Last 1
if ($sdk -notmatch '^(\S+) \[(.+)\]$') { throw 'A .NET SDK is required' }
$compiler = Join-Path $Matches[2] "$($Matches[1])\Roslyn\bincore\csc.dll"
$refs = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8"
$flags = @('/nologo','/noconfig','/nostdlib','/langversion:latest','/platform:x64','/optimize+',
    '/deterministic','/warnaserror+')
foreach ($assembly in 'mscorlib','System','System.Core','Microsoft.CSharp') {
    $flags += "/reference:$refs\$assembly.dll"
}
New-Item -ItemType Directory -Path $out | Out-Null
Write-Output "Local approval check $out"
foreach ($variant in 'admin','control') {
    $image = Join-Path $out "$variant.exe"
    $options = @('/V2','/NOCONFIG',"/DOUTPUT=$image")
    if ($variant -eq 'admin') { $options += '/DELEVATED' }
    & $nsis @options "$source\Probe.nsi"
    if ($LASTEXITCODE) { throw "NSIS $variant fixture build failed" }
    $flags += "/resource:$image,$variant"
}
$test = Join-Path $out 'VerifyGameDayApproval.exe'
if ($PrepareRemoteCheck) {
    $test = Join-Path $out 'VerifyGameDaySetup.exe'
    $flags += @('/define:REMOTE_UPDATER_TRIAL', "$root\windows\VerifyGameDaySetup\UpdateRequests.cs",
        "$root\windows\VerifyGameDaySetup\SetupPolicy.cs", "$root\windows\VerifyGameDaySetup\SetupChecks.cs",
        "$root\windows\LauncherSetup\GameDayTask.cs", "$root\windows\VerifyGameDaySetup\TaskChecks.cs")
}
dotnet $compiler @flags "/out:$test" "$source\Program.cs" "$source\ApprovalTask.cs"
if ($LASTEXITCODE) { throw 'Approval check build failed' }
$mode = if ($TemporaryTask) { '--temporary' } else { '--check' }
"Verifier SHA-256 $((Get-FileHash -LiteralPath $test).Hash)" | Tee-Object -FilePath "$out\checks.txt"
& $test $mode | Tee-Object -FilePath "$out\checks.txt" -Append
if ($LASTEXITCODE) { throw "Approval check failed with code $LASTEXITCODE" }
if ($PrepareRemoteCheck) { Get-FileHash -LiteralPath $test }
