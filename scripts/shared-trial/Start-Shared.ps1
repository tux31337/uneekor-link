[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$LauncherPath,
    [string]$CredentialFile,
    [switch]$AllowLaunch,
    [switch]$OpenLauncher,
    [switch]$PrepareOnly
)
$ErrorActionPreference = 'Stop'
$base=(Get-Content -LiteralPath "$PSScriptRoot\origin.txt" -Raw -Encoding UTF8).Trim()
$origin=[uri]($base+'/shared/')
if ($origin.Scheme -ne 'https' -or !$origin.IsDefaultPort -or $origin.IsLoopback -or
    $origin.GetLeftPart([UriPartial]::Authority) -cne $base) {throw 'Check the pinned trial origin.'}
$agent=(Resolve-Path -LiteralPath "$PSScriptRoot\agent\UneekorLinkAgent.exe").ProviderPath
$launcher=(Resolve-Path -LiteralPath $LauncherPath).ProviderPath
if ([IO.Path]::GetFileName($launcher) -ne 'UneekorLauncher.exe' -or
    $agent.StartsWith('\\') -or $launcher.StartsWith('\\')) { throw 'Select the local x64 Debug launcher.' }
if (Get-Process -Name UneekorLinkAgent,UneekorLauncher -ErrorAction SilentlyContinue) {
    throw 'Close the existing launcher and Agent first. No existing process was stopped.'
}
$folder=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Uneekor\LinkSharedTrial'
[void][IO.Directory]::CreateDirectory($folder)
$config=Join-Path $folder 'agent.json'
$path=Join-Path $folder 'pc.dpapi'
if (Test-Path -LiteralPath $config) {
    $previous=Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($previous.Origin -cne $origin.AbsoluteUri -or !(Test-Path -LiteralPath $path)) {
        throw 'Check existing trial credentials before reconfiguration.'
    }
}
if (!(Test-Path -LiteralPath $path)) {
    if (!$CredentialFile) {throw 'Provide the separate PC session file on first start.'}
    & "$PSScriptRoot\Protect-PC.ps1" -Origin $origin -Folder $folder -CredentialFile $CredentialFile
} elseif ($CredentialFile) {
    throw 'This user already has a trial PC. Omit -CredentialFile to reuse this registration.'
}
$settings = @{Agent=$agent; Launcher=$launcher; Origin=$origin.AbsoluteUri; Ca=$null; AllowLaunch=$AllowLaunch.IsPresent}
[IO.File]::WriteAllText($config, ($settings | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
if ($PrepareOnly) {return}
$prior=$env:UNEEKOR_LINK_AGENT_CONFIG
try {
    $env:UNEEKOR_LINK_AGENT_CONFIG=$config
    $child=Start-Process -FilePath $agent -WorkingDirectory ([IO.Path]::GetDirectoryName($agent)) -WindowStyle Hidden -PassThru
    if ($child.WaitForExit(1800)) {throw "Agent exited with code $($child.ExitCode)."}
    Write-Host "Shared trial Agent PID $($child.Id)"
    if ($OpenLauncher) {
        Start-Process -FilePath $launcher -WorkingDirectory ([IO.Path]::GetDirectoryName($launcher)) -WindowStyle Normal
    }
} finally { $env:UNEEKOR_LINK_AGENT_CONFIG=$prior }
