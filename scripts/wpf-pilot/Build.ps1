param(
    [ValidateSet('Debug', 'Release')][string]$Configuration = 'Debug',
    [switch]$Frontend,
    [switch]$SharedPc,
    [switch]$InternalDemo,
    [switch]$GameUpdateTrial,
    [switch]$RegistrationTrial
)
$ErrorActionPreference = 'Stop'
if ($SharedPc) { $Frontend = $true }
if ($InternalDemo -and ($Configuration -ne 'Release' -or $Frontend -or $RegistrationTrial -or $GameUpdateTrial)) {
    throw 'The 025 internal demo requires an isolated Release build'
}
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$native = (Resolve-Path "$root\..\uneekor-launcher").Path
$debug = "$native\Build\Debug"
if ($Frontend -and $Configuration -ne 'Debug') { throw 'The frontend launcher needs the Debug dev server' }
if ($RegistrationTrial -and ($Configuration -ne 'Debug' -or $Frontend -or $GameUpdateTrial)) {
    throw 'RegistrationTrial is only for a separate local Debug launcher'
}

# The original project has destructive pre/post targets. Only build a new, isolated copy.
$stage = Join-Path $root ('target\pilot-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
$copy = New-Item -ItemType Directory -Path "$stage\UneekorLauncher"
Get-ChildItem -LiteralPath "$native\UneekorLauncher" -Exclude obj,bin | Where-Object {
    $_.Name -notin 'obj','bin'
} | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $copy.FullName -Exclude static.zip,*.user -Recurse }
$project = "$copy\UneekorLauncher.csproj"
if ($RegistrationTrial) {
    # Only the pilot copy gets the startup hook. The normal launcher and the VM trial stay separate.
    & "$PSScriptRoot\registration\Build-Kit.ps1" -Stage $stage
}
if ($GameUpdateTrial) {
    if ($Frontend -or $Configuration -ne 'Debug') { throw 'GameUpdateTrial requires an isolated Debug build' }
    # Mirror the source substitutions in GameService.props without enabling the installed service.
    # Check the exact staged files that the trial will compile, leaving the stock launcher intact.
    Copy-Item -LiteralPath "$root\windows\Shared\AgentPipe.cs" -Destination "$copy\Link\AgentPipe.cs"
    Copy-Item -LiteralPath "$root\windows\GameService\Client\RetainedPackage.cs" -Destination "$copy\Link\GameUpdates\RetainedPackage.cs"
    foreach ($name in 'GameDayQueue','GameDayDownload','GameDayJournal','PackageDownload','GameDayRefine','GameDayRefineClient','GameDayRefinePackage','GameDayRefineTask') {
        Copy-Item -LiteralPath "$root\windows\GameUpdateTrial\$name.cs" -Destination "$copy\Link\GameUpdates\$name.cs"
    }
    python -B "$PSScriptRoot\check_shared.py" "$copy\Link"
    if ($LASTEXITCODE) { throw 'Launcher/Agent pipe or download source mismatch' }
    # Only this throwaway copy exposes its internal pipe and login types to the fixture host.
    Set-Content -LiteralPath "$copy\GameTrialAccess.cs" -Encoding UTF8 -Value @(
        '[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("VerifyWpf")]'
        '[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("VerifyLauncherUpdate")]'
    )
}
[xml]$xml = Get-Content -Raw -Encoding UTF8 -LiteralPath $project
if ($GameUpdateTrial) {
    $group = $xml.Project.AppendChild($xml.CreateElement('PropertyGroup'))
    $group.AppendChild($xml.CreateElement('DefineConstants')).InnerText = '$(DefineConstants);LINK_PRODUCT_TRIAL'
    Copy-Item -LiteralPath "$PSScriptRoot\ProductTrial.cs" -Destination $copy.FullName
}
foreach ($node in $xml.SelectNodes("//Target[@Name='PreBuild' or @Name='PostBuild'] | //ProjectReference | //COMReference")) {
    [void]$node.ParentNode.RemoveChild($node)
}
if ($xml.SelectSingleNode('//Exec | //ProjectReference | //COMReference | //PreBuildEvent | //PostBuildEvent')) {
    throw 'Unexpected build events'
}
$flags = @('-p:DebugType=None','-p:DebugSymbols=false',"-p:PathMap=$stage=/_/",'-p:RunAnalyzers=false','-p:EnableSourceControlManagerQueries=false',
    '-p:NuGetAudit=false','-p:SentryDisableSourceGenerator=true','-clp:ErrorsOnly')
$support = $debug
if ($Frontend -or $InternalDemo) {
    $support = "$stage\support"
    $xml.SelectSingleNode("//PackageReference[@Include='Sentry']").SetAttribute('ExcludeAssets','build;buildTransitive;analyzers')
    if ($InternalDemo) {
        $group = $xml.Project.AppendChild($xml.CreateElement('PropertyGroup'))
        $group.AppendChild($xml.CreateElement('DefineConstants')).InnerText = '$(DefineConstants);LINK_INTERNAL_DEMO'
        python -B "$PSScriptRoot\prepare-demo.py" $stage
    } else {
        $options = if ($SharedPc) { '--shared-pc' }
        python "$PSScriptRoot\frontend.py" $stage $options
    }
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the frontend launcher' }
    foreach ($name in 'UneekorLauncherSettings','UneekorLaunchMonitor') {
        $platform = if ($name -eq 'UneekorLaunchMonitor') { 'x86' } else { 'x64' }
        dotnet build "$stage\$name\$name.csproj" -c $Configuration "-p:Platform=$platform" -o $support @flags
        if ($LASTEXITCODE -ne 0) { throw "Failed to build $name" }
    }
}
$group = $xml.Project.AppendChild($xml.CreateElement('ItemGroup'))
foreach ($file in "$support\UneekorLauncherSettings.dll", "$support\UneekorLaunchMonitor.dll",
         "$native\UneekorLauncher\obj\x64\Debug\Interop.IWshRuntimeLibrary.dll") {
    $ref = $group.AppendChild($xml.CreateElement('Reference'))
    $ref.SetAttribute('Include', [IO.Path]::GetFileNameWithoutExtension($file))
    $ref.AppendChild($xml.CreateElement('HintPath')).InnerText = (Resolve-Path -LiteralPath $file).Path
}
$xml.Save($project)
dotnet build $project -c $Configuration -p:Platform=x64 @flags
if ($LASTEXITCODE -ne 0) { throw "Isolated x64 $Configuration build failed" }
$out = "$stage\Build\$Configuration"
if ($RegistrationTrial) {
    Copy-Item -LiteralPath "$stage\registration\RegistrationTestSetup.exe" -Destination $out
}
foreach ($name in 'UneekorLauncherSettings','UneekorLaunchMonitor') {
    foreach ($suffix in '.exe','.runtimeconfig.json','.deps.json') {
        Copy-Item -LiteralPath "$support\$name$suffix" -Destination $out
    }
}
foreach ($name in 'libcurl-d.dll','libcurl.dll','Valkyrie_LM.dll','zlib1.dll','zlibd1.dll') {
    if ($Frontend -and $name -eq 'Valkyrie_LM.dll') { continue }
    Copy-Item -LiteralPath "$debug\$name" -Destination $out
}
if ($Frontend -and !$SharedPc) { Copy-Item -LiteralPath "$PSScriptRoot\Start-Pilot.ps1" -Destination $out }
if (Test-Path -LiteralPath "$out\static") { throw 'Unexpected static web content' }
Write-Output $out
Get-FileHash -LiteralPath "$out\UneekorLauncher.dll"
