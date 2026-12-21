[CmdletBinding(SupportsShouldProcess, DefaultParameterSetName='Install')]
param(
    [Parameter(Mandatory, ParameterSetName='Install')]
    [ValidateSet('DEV','QA')] [string]$Channel,
    [Parameter(Mandatory, ParameterSetName='Install')]
    [ValidatePattern('^04[0-9a-fA-F]{128}$')] [string]$PublicKey,
    [Parameter(ParameterSetName='Install')] [switch]$AtLogin,
    [Parameter(Mandatory, ParameterSetName='Disable')] [switch]$Disable
)
$ErrorActionPreference = 'Stop'
if ($env:UNEEKOR_LINK_AGENT_CONFIG) { throw 'Close the test profile before configuring a registered PC.' }
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Uneekor\LinkAgent'
$targetFolder = Join-Path $folder 'updater'
$target = Join-Path $targetFolder 'LinkUpdater.exe'
$settings = Join-Path $folder 'updater.json'
$shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'Uneekor Link Updater.lnk'
if (Test-Path -LiteralPath $shortcut) {
    $previous = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if ($previous.TargetPath -ne $target -or $previous.Arguments -ne '--watch') { throw 'Unexpected shortcut. No changes made.' }
}
if ($Disable) {
    if ($PSCmdlet.ShouldProcess($target, 'Disable update checks and remove the login shortcut')) {
        if (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
        if (Test-Path -LiteralPath $settings) { Move-Item -LiteralPath $settings -Destination ($settings + '.disabled') -Force }
    }
    return
}
$source = Join-Path $PSScriptRoot 'LinkUpdater.exe'
if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw 'Place the published Windows x64 LinkUpdater.exe beside this script.' }
$profile = Get-Content -LiteralPath (Join-Path $folder 'agent.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$origin = [Uri]$profile.Origin
if ($origin.Scheme -ne 'https' -or $origin.PathAndQuery -ne '/shared/' -or $origin.IsLoopback -or
    -not $origin.IsDefaultPort -or $origin.UserInfo -or $origin.Fragment -or $profile.Ca -or
    $profile.Agent -ne (Join-Path $folder 'app\UneekorLinkAgent.exe') -or
    -not (Test-Path -LiteralPath $profile.Agent -PathType Leaf) -or
    -not (Test-Path -LiteralPath (Join-Path $folder 'pc.dpapi') -PathType Leaf) -or
    (Test-Path -LiteralPath (Join-Path $folder 'pc.pending.dpapi'))) { throw 'Expected a registered shared PC.' }
if (Test-Path -LiteralPath $settings) {
    $prior = Get-Content -LiteralPath $settings -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($prior.Channel -ne $Channel -or $prior.PublicKey -ne $PublicKey -or $prior.Origin -ne $origin.AbsoluteUri) {
        throw 'Channel, origin or signing key changed. Review the installation first.'
    }
}
if (-not $PSCmdlet.ShouldProcess($target, "Configure $Channel updates. Start at login = $AtLogin")) { return }
$lease = [IO.File]::Open((Join-Path $folder 'updater.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    [void][IO.Directory]::CreateDirectory($targetFolder)
    $data = @{ Channel=$Channel.ToUpperInvariant(); PublicKey=$PublicKey; Origin=$origin.AbsoluteUri } | ConvertTo-Json
    [IO.File]::WriteAllText(($settings + '.new'), $data, [Text.UTF8Encoding]::new($false))
    Copy-Item -LiteralPath $source -Destination ($target + '.new')
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath ($target + '.new')).Hash) {
        throw 'Updater copy verification failed.'
    }
    Move-Item -LiteralPath ($target + '.new') -Destination $target -Force
    Move-Item -LiteralPath ($settings + '.new') -Destination $settings -Force
    if ($AtLogin) {
        $entry = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
        $entry.TargetPath = $target
        $entry.Arguments = '--watch'
        $entry.WorkingDirectory = $targetFolder
        $entry.WindowStyle = 7
        $entry.Save()
    } elseif (Test-Path -LiteralPath $shortcut) { Remove-Item -LiteralPath $shortcut }
} finally { $lease.Dispose() }
Write-Output "Configured $target for $Channel. Run with --once or --watch."
