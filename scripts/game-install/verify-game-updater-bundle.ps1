#requires -Version 5.1
# Build only from the isolated RemoteUpdater trial. Do not run the vendor setup scripts.
[CmdletBinding()]
param([switch]$ReviewInputs)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if (([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this test without elevation'
}
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$installer = Join-Path $root '..\uneekor_launcher_new\UneekorLauncher\Installer'
if ($ReviewInputs) {
    # Inspect the candidate pair as text only. Finding the files cannot approve a release.
    $versionSource = Get-Content -LiteralPath "$root\..\uneekor-launcher\UneekorLauncher\Properties\AssemblyInfo.cs" -Encoding UTF8 -Raw
    $expected = [regex]::Match($versionSource, 'AssemblyFileVersion\("([0-9.]+)"\)').Groups[1].Value
    if (!$expected) { throw 'Missing WPF version' }
    $issues = @()
    $reviewed = @{
        Setup = '14DADC4401BCC12E3DD66B2164932703771AB4E0E8C6783A11993EBC2B40A587'
        Update = '230A025CE4B9BCEC8AB71182BD1370077C7FE90E14327BF10228C67D3AEA1E63'
    }
    $candidates = foreach ($type in 'Setup','Update') {
        $script = "$installer\UneekorLauncher_$type.iss"
        if (!(Test-Path -LiteralPath $script -PathType Leaf)) { $issues += "$type source missing"; continue }
        $source = Get-Content -LiteralPath $script -Encoding UTF8 -Raw
        $id = [regex]::Match($source, '(?im)^AppId=(.+)$').Groups[1].Value.Trim()
        $hash = (Get-FileHash -LiteralPath $script).Hash
        if ($hash -ne $reviewed[$type]) { $issues += "$type source changed since review" }
        if ($id -ne '{{BCEFC861-B2E8-4507-92BB-5F0B34F54053}' -or
            $source -notmatch '(?im)^PrivilegesRequired=admin\s*$') { $issues += "$type identity or privilege mismatch" }
        if (!$source.Contains('#define LauncherExe ProjectPath + "\Installer\Deploy\Launcher\UneekorLauncher.exe"') -or
            !$source.Contains('#define AppVersion GetExeVersion(LauncherExe)')) { $issues += "$type version source changed" }
        $deletes = @([regex]::Matches($source, "(?im)^\s*DelTree\(ExpandConstant\('([^']+)'\)") |
            ForEach-Object { $_.Groups[1].Value })
        if ($deletes -notcontains '{app}\Launcher') { $issues += "$type deletion scope changed" }
        if (!$source.Contains('procedure CurUninstallStepChanged(')) { $issues += "$type uninstall hook missing" }
        foreach ($name in 'UneekorGameUpdater.exe','UneekorGameDayWorker.exe') {
            $declarations = @($source -split '\r?\n' | Where-Object {
                $_ -match '^\s*Source:\s*[^;]+' -and ($_.Split(';')[0] -match ([regex]::Escape($name) + '"?\s*$'))
            })
            if (!$declarations) { $issues += "$type $name integration unconfirmed" }
            elseif ($declarations -match 'DestDir:\s*"?\{app\}\\Launcher\b') { $issues += "$type $name below Launcher deletion path" }
        }
        [pscustomobject]@{ kind = $type; sha256 = $hash; appId = $id; deletes = $deletes }
    }
    if (@($candidates).Count -eq 2 -and $candidates[0].appId -ne $candidates[1].appId) { $issues += 'AppId mismatch' }
    $exe = "$installer\Deploy\Launcher\UneekorLauncher.exe"
    $actual = $null
    $exeHash = $null
    $signature = $null
    if (Test-Path -LiteralPath $exe -PathType Leaf) {
        $actual = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileVersion
        $exeHash = (Get-FileHash -LiteralPath $exe).Hash
        $signature = [string](Get-AuthenticodeSignature -LiteralPath $exe).Status
        if ($actual -ne $expected) { $issues += 'WPF version mismatch' }
        if ($signature -ne 'Valid') { $issues += 'Launcher signature not valid' }
    } else { $issues += 'Deployment EXE missing' }
    foreach ($name in 'UneekorGameUpdater.exe','UneekorGameDayWorker.exe') {
        if (Test-Path -LiteralPath "$installer\Deploy\Launcher\$name") {
            $issues += "$name would be placed below the Launcher deletion path"
        }
    }
    [ordered]@{ candidates = @($candidates); expected = $expected; actual = $actual; exeSha256 = $exeHash
        authenticode = $signature; issues = $issues } |
        ConvertTo-Json -Depth 4
    return
}
$artifacts = "$root\target\025-remote-updater"
$launcher = (Get-Content -LiteralPath "$artifacts\launcher.txt" -Encoding UTF8 -Raw).Trim()
if ($launcher -notmatch ('^' + [regex]::Escape("$root\target\") + 'pilot-[a-f0-9]{8}\\Build\\Debug$')) {
    throw 'Run the isolated RemoteUpdater build first'
}
$inputHashes = Get-Content -LiteralPath "$artifacts\updater\hashes.json" -Raw | ConvertFrom-Json
node "$PSScriptRoot\verify-updater-input.mjs" ([Diagnostics.Process]::GetCurrentProcess().SessionId) $identity.User.Value
if ($LASTEXITCODE) { throw 'Updater input checks failed' }
$inno = Join-Path $installer 'InnoSetup6'
foreach ($file in 'ISCC.exe','ISCmplr.dll') {
    if ((Get-AuthenticodeSignature -LiteralPath "$inno\$file").Status -ne 'Valid') {
        throw "Invalid compiler signature $file"
    }
}

$kit = (New-Item -ItemType Directory -Path "$artifacts\bundle-$([guid]::NewGuid().ToString('N'))").FullName
$script = 'BundleTrial.iss'
Write-Host "Bundle receipts $kit"
Copy-Item -LiteralPath "$root\windows\VerifyGameDaySetup\$script" -Destination $kit
foreach ($name in 'UneekorLauncher.exe','UneekorLauncher.dll') {
    Copy-Item -LiteralPath "$launcher\$name" -Destination $kit
}
Copy-Item -LiteralPath "$artifacts\updater\UneekorGameUpdater.exe" -Destination $kit
$payload = [ordered]@{}
foreach ($name in 'UneekorLauncher.exe','UneekorLauncher.dll','UneekorGameUpdater.exe') {
    $payload[$name] = (Get-FileHash -LiteralPath "$kit\$name").Hash
}
if ($payload['UneekorLauncher.dll'] -ne $inputHashes.wpf -or $payload['UneekorGameUpdater.exe'] -ne $inputHashes.helper) {
    throw 'Unexpected launcher or updater build'
}
$defines = @("/DLauncherHash=$($payload['UneekorLauncher.exe'])", "/DLibraryHash=$($payload['UneekorLauncher.dll'])",
    "/DHelperHash=$($payload['UneekorGameUpdater.exe'])")
$bundles = [ordered]@{}
foreach ($mode in 'Setup','Update') {
    & "$inno\ISCC.exe" /Q "/DMode=$mode" @defines "$kit\$script"
    if ($LASTEXITCODE) { throw "$mode bundle compilation failed" }
    $exe = "$kit\VerifyLauncher$($mode)Bundle.exe"
    $log = "$kit\$mode.log"
    $run = Start-Process -FilePath $exe -WorkingDirectory $kit -WindowStyle Hidden -Wait -PassThru -ArgumentList @(
        '/VERYSILENT','/SUPPRESSMSGBOXES','/SP-','/NORESTART',('/LOG="' + $log + '"')
    )
    if ($run.ExitCode -ne 0) { throw "$mode bundle check failed, inspect $log" }
    $output = Get-Content -LiteralPath $log -Raw -Encoding UTF8
    foreach ($item in $payload.GetEnumerator()) {
        if (!$output.Contains("PASS SHA256 $($item.Key) $($item.Value)")) { throw "Missing $mode payload proof" }
    }
    if (!$output.Contains("PASS $mode non-elevated updater self-check")) { throw "Missing $mode updater proof" }
    $bundles[$mode] = (Get-FileHash -LiteralPath $exe).Hash
    Write-Host "PASS $mode payload and non-elevated self-check $($bundles[$mode])"
}
[ordered]@{ launcher = $launcher; payload = $payload; bundles = $bundles } |
    ConvertTo-Json | Set-Content -LiteralPath "$kit\result.json" -Encoding UTF8
