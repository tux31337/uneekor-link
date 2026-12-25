param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$stage = Join-Path $root ('target\025-demo-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
$iscc = (Resolve-Path "$root\..\uneekor_launcher_new\UneekorLauncher\Installer\InnoSetup6\ISCC.exe").Path
$flags = @('-c','Release','-p:NuGetAudit=false','-p:EnableSourceControlManagerQueries=false','-p:DebugType=None')

New-Item -ItemType Directory -Path $stage | Out-Null
Write-Output $stage
node "$PSScriptRoot\build-demo-web.mjs" $stage
if ($LASTEXITCODE) { throw 'Static web build failed' }
$result = & "$root\scripts\wpf-pilot\Build.ps1" -InternalDemo -Configuration Release
$launcher = $result | Where-Object { $_ -is [string] -and $_ -match '\\pilot-[a-f0-9]{8}\\Build\\Release$' }
if (!$launcher -or !(Test-Path -LiteralPath "$launcher\UneekorLauncher.dll")) { throw 'Missing isolated WPF build' }
Write-Output $launcher
$deploy = "$stage\Deploy"
foreach ($part in 'Agent','Worker','Check') {
    $out = switch ($part) {
        'Agent' { "$deploy\Agent" }
        'Worker' { "$deploy\RefineUpdater" }
        'Check' { "$stage\Check" }
    }
    dotnet publish "$root\windows\LinkDemo\$part" @flags --artifacts-path "$stage\obj-$part" -o $out
    if ($LASTEXITCODE) { throw "$part publish failed" }
}
Copy-Item -LiteralPath $launcher -Destination "$deploy\Launcher" -Recurse -Exclude *.pdb,*.pfx,*.user
Copy-Item -LiteralPath "$stage\web\build" -Destination "$deploy\Launcher\static" -Recurse
Copy-Item -LiteralPath "$stage\web-key.txt" -Destination "$deploy\Launcher"
& "$stage\Check\DemoCheck.exe" --seal $stage
if ($LASTEXITCODE) { throw 'Demo bundle checks failed' }
$pin = (Get-Content -LiteralPath "$stage\key-hash.txt" -Raw).Trim()
if ($pin -cnotmatch '^[A-F0-9]{64}$') { throw 'Missing demo key pin' }
& $iscc /Qp "/DStage=$stage" "/DPin=$pin" "$root\windows\LinkDemo\LinkDemo.iss"
if ($LASTEXITCODE) { throw 'Installer build failed' }
$setup = "$stage\Installer\UneekorLauncher-3.0.4-LinkDemo-Setup.exe"
$hash = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
Set-Content -LiteralPath "$setup.sha256" -Encoding Ascii -Value "$hash  $([IO.Path]::GetFileName($setup))"
Write-Output "$hash  $setup"
