#requires -Version 5.1
# Prepare reviewed Setup and Update sources in isolation. Never invoke either installer.
[CmdletBinding()]
param(
    [string]$Launcher,
    [string]$Updater,
    [switch]$SyntaxOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$installer = (Resolve-Path "$root\..\uneekor_launcher_new\UneekorLauncher\Installer").Path
if (!$Launcher) { $Launcher = "$installer\Deploy\Launcher" }
if (!$Updater) { $Updater = "$installer\Deploy\RefineUpdater" }
$review = (& "$PSScriptRoot\verify-game-updater-bundle.ps1" -ReviewInputs) | ConvertFrom-Json
if ($review.expected -ne '3.0.4.0' -or $review.candidates.Count -ne 2 -or
    ($review.issues -match 'source changed|identity or privilege|version source|deletion scope|hook missing|AppId mismatch')) {
    throw 'Recheck the vendor Setup and Update sources before integration'
}

function Copy-ViewFiles([string]$Source, [string]$Destination, [string]$Filter) {
    if ((Get-Item -LiteralPath $Source).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Unexpected package link'
    }
    foreach ($entry in Get-ChildItem -LiteralPath $Source -Filter $Filter -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected package link' }
        if ($entry.PSIsContainer) {
            $child = New-Item -ItemType Directory -Path (Join-Path $Destination $entry.Name)
            Copy-ViewFiles $entry.FullName $child.FullName '*'
        } else {
            Copy-Item -LiteralPath $entry.FullName -Destination $Destination
        }
    }
}

$inputs = @{ Launcher = $Launcher; RefineUpdater = $Updater }
$hashes = @{}
$missing = @()
foreach ($relative in 'static\index.html','runtimes\win-x64\native\WebView2Loader.dll') {
    if (!(Test-Path -LiteralPath (Join-Path $Launcher $relative) -PathType Leaf)) {
        $missing += "Missing launcher runtime input $relative"
    }
}
foreach ($item in $inputs.GetEnumerator()) {
    $base = if ($item.Key -eq 'Launcher') { 'UneekorLauncher' } else { 'UneekorRefineUpdater' }
    foreach ($ext in '.exe','.dll','.deps.json','.runtimeconfig.json') {
        $file = Join-Path $item.Value ($base + $ext)
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { $missing += "Missing $file"; continue }
        if ($ext -in '.exe','.dll') {
            $hashes["$($item.Key)\$base$ext"] = (Get-FileHash -LiteralPath $file).Hash
            $sig = Get-AuthenticodeSignature -LiteralPath $file
            if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Uneekor, Inc') {
                $missing += "Missing valid Uneekor signature on $file"
            }
            if ($item.Key -eq 'Launcher' -and [Diagnostics.FileVersionInfo]::GetVersionInfo($file).FileVersion -ne $review.expected) {
                throw 'Unexpected launcher version'
            }
        }
    }
}
if ($missing.Count -and !$SyntaxOnly) { throw ($missing -join [Environment]::NewLine) }
$stage = (New-Item -ItemType Directory -Path "$root\target\025-approval-view\check-$([guid]::NewGuid().ToString('N'))").FullName
$deploy = (New-Item -ItemType Directory -Path "$stage\Deploy").FullName
foreach ($item in $inputs.GetEnumerator()) {
    $folder = New-Item -ItemType Directory -Path (Join-Path $deploy $item.Key)
    $filter = if ($SyntaxOnly) { "Uneekor$($item.Key).*" } else { '*' }
    Copy-ViewFiles $item.Value $folder.FullName $filter
}
foreach ($file in $hashes.Keys) {
    if ((Get-FileHash -LiteralPath "$deploy\$file").Hash -ne $hashes[$file]) { throw 'Deployment input changed' }
}
$compiler = "$installer\InnoSetup6\ISCC.exe"
foreach ($file in $compiler,"$installer\InnoSetup6\ISCmplr.dll") {
    if ((Get-AuthenticodeSignature -LiteralPath $file).Status -ne 'Valid') { throw 'Invalid compiler signature' }
}
& $compiler /Q /O- "/DViewDeploy=$deploy" "$root\windows\VerifyRefineSetup\Check.iss"
if ($LASTEXITCODE) { throw 'Invalid VIEW setup include' }
Write-Output 'PASS VIEW setup include, output disabled'
if (!$SyntaxOnly) { Copy-Item -LiteralPath "$root\windows\LauncherSetup\LinkView.iss" -Destination $stage }
foreach ($variant in 'Setup','Update') {
    $name = "UneekorLauncher_$variant.iss"
    $script = Get-Content -LiteralPath "$installer\$name" -Encoding UTF8 -Raw
    $script = $script.Replace('[Code]', '#include "LinkView.iss"' + [Environment]::NewLine + '[Code]')
    $script = $script -replace '(?m)^(Name: "[^"]+"; Filename: ")\{app\}\\Launcher\\UneekorLauncher.exe"', '$1{code:LinkViewLauncherDir}\UneekorLauncher.exe"'
    $script = $script.Replace('ValueName: "Path"; ValueData: "{app}\Launcher"', 'ValueName: "Path"; ValueData: "{code:LinkViewLauncherDir}"')
    if ($variant -eq 'Update') {
        $old = "      Exec(ExpandConstant('{app}\Launcher\UneekorLauncher.exe'), '', ExpandConstant('{app}\Launcher'), SW_SHOW, ewNoWait, resultCode);"
        $new = "      ExecAsOriginalUser(LinkViewLauncherDir('') + '\UneekorLauncher.exe', '', LinkViewLauncherDir(''), SW_SHOW, ewNoWait, resultCode);"
        if (!$script.Contains($old)) { throw 'Update auto-start changed' }
        $script = $script.Replace($old, $new)
    }
    if ([regex]::Matches($script, '\{code:LinkViewLauncherDir\}').Count -ne 3 -or
        [regex]::Matches($script, '#include "LinkView.iss"').Count -ne 1) { throw "Unexpected $variant integration" }
    if (!$SyntaxOnly) { Set-Content -LiteralPath "$stage\$name" -Value $script -Encoding UTF8 }
    Write-Output "PASS $variant source integration"
}
if ($SyntaxOnly) {
    $missing | Write-Output
    Write-Output 'Syntax check only. No release scripts or installers generated.'
    return
}
Write-Output "Prepared source overlay for the approved installer tree in $stage"
