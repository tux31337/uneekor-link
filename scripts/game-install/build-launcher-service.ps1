param(
    [string]$WebRoot = "$PSScriptRoot\..\..\..\uneekor-launcher-web\build",
    [switch]$StageOnly
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$native = (Resolve-Path "$root\..\uneekor-launcher").Path
$web = (Resolve-Path -LiteralPath $WebRoot).Path
$project = "$native\UneekorLauncher\UneekorLauncher.csproj"
$build = "$root\target\025-service-start"
$out = "$native\Build\GameService025"
if ($StageOnly) {
    $build = Join-Path "$root\target" ("025-service-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
    $out = Join-Path $build 'launcher'
} elseif (Test-Path -LiteralPath "$env:ProgramFiles\UneekorLauncherGameInstall025\registration.json") {
    throw 'Already registered. Use -StageOnly and explicitly approve the replacement after verification.'
}
foreach ($page in 'index.html','home\index.html','settings\software\index.html','settings\link\index.html','version.txt') {
    if (!(Test-Path -LiteralPath "$web\$page")) { throw "Missing launcher web page $page" }
}
if (!(Get-ChildItem "$web\_next\static" -Filter '*.js' -Recurse |
    Select-String -SimpleMatch 'gameDayDownloadNotification' -List | Select-Object -First 1)) {
    throw 'The 3.0.4 static web export must include the remote game status handler.'
}
[xml]$wpf = Get-Content -LiteralPath $project -Raw -Encoding UTF8
foreach ($event in 'PreBuild','PostBuild') {
    if (!$wpf.SelectSingleNode("//Target[@Name='$event']").Condition.StartsWith("'`$(GameServiceDemo)' != 'true'")) {
        throw "Unexpected launcher build event $event"
    }
}
$flags = @('-c','Release','--nologo','-p:EnableSourceControlManagerQueries=false','-p:NuGetAudit=false',
    '-p:DebugType=None','-p:DebugSymbols=false','-p:UseSharedCompilation=false')
dotnet publish "$root\windows\GameService\UneekorGameService.csproj" @flags --artifacts-path "$build\build-service" -o "$build\service" "-p:GameServiceBuild=$build"
if ($LASTEXITCODE) { throw 'Game service build failed' }
dotnet build "$root\windows\Agent\UneekorLinkAgent.csproj" @flags -p:GameServiceDemo=true --artifacts-path "$build\build-agent" -o "$build\agent"
if ($LASTEXITCODE) { throw 'Companion Agent build failed' }
$pin = (Get-FileHash -LiteralPath "$build\service\UneekorGameService.exe" -Algorithm SHA256).Hash
# Use the actual WPF project, with its own output path and no stock clean/kill events.
dotnet build $project @flags -p:GameServiceDemo=true -p:Platform=x64 "-p:GameServiceBuild=$build" "-p:GameServiceWeb=$web" -o $out -p:RunAnalyzers=false -p:SentryDisableSourceGenerator=true -clp:ErrorsOnly -fl "-flp:logfile=$build\launcher-warnings.log;warningsonly"
if ($LASTEXITCODE) { throw 'Launcher 3.0.4 build failed' }
foreach ($item in 'UneekorLauncher.exe','UneekorLauncher.dll','UneekorLauncher.runtimeconfig.json',
    'GameService\UneekorGameService.exe','LinkAgent\UneekorLinkAgent.exe','LinkAgent\UneekorLinkAgent.dll',
    'static\index.html','static\settings\link\index.html','static\home\index.html','static\settings\software\index.html',
    'runtimes\win-x64\native\WebView2Loader.dll','UneekorLauncherSettings.dll','UneekorLaunchMonitor.dll') {
    if (!(Test-Path -LiteralPath "$out\$item")) { throw "Missing launcher file $item" }
}
if ((Get-FileHash -LiteralPath "$out\GameService\UneekorGameService.exe" -Algorithm SHA256).Hash -ne $pin -or
    (Get-Item -LiteralPath "$out\UneekorLauncher.dll").VersionInfo.FileVersion -ne '3.0.4.0') { throw 'Unexpected build' }
Get-FileHash -LiteralPath "$out\UneekorLauncher.dll","$out\GameService\UneekorGameService.exe","$out\LinkAgent\UneekorLinkAgent.dll" | Format-List Path,Hash
Write-Output "$out\UneekorLauncher.exe"
