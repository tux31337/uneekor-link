[CmdletBinding(SupportsShouldProcess, DefaultParameterSetName='Enable')]
param(
    [Parameter(Mandatory,ParameterSetName='Enable')][uri]$Origin,
    [Parameter(Mandatory,ParameterSetName='Enable')][string]$AgentPath,
    [Parameter(Mandatory,ParameterSetName='Enable')][string]$LauncherPath,
    [Parameter(ParameterSetName='Enable')][string]$LocalCa,
    [Parameter(ParameterSetName='Enable')][switch]$AllowLaunch,
    [Parameter(ParameterSetName='Enable')][switch]$Startup,
    [Parameter(Mandatory,ParameterSetName='Disable')][switch]$Disable
)
$ErrorActionPreference = 'Stop'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Uneekor\LinkAgent'
$config = Join-Path $folder 'agent.json'
$startupFile = Join-Path ([Environment]::GetFolderPath('Startup')) 'Uneekor Link Agent.lnk'
if ($env:UNEEKOR_LINK_AGENT_CONFIG) { throw 'Remove the test config override before using per-user setup.' }
if ($Disable) {
    if (-not (Test-Path -LiteralPath $config)) { return }
    $settings = Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($PSCmdlet.ShouldProcess($config,'Disable Link Agent for the next sign-in and retain PC credentials')) {
        if (Test-Path -LiteralPath $startupFile) {
            $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($startupFile)
            if ($shortcut.TargetPath -ne $settings.Agent) { throw 'Unexpected startup shortcut target.' }
            Remove-Item -LiteralPath $startupFile
        }
        Move-Item -LiteralPath $config -Destination "$config.disabled" -Force
    }
    return
}
if ($Origin.Scheme -ne 'https' -or $Origin.UserInfo -or $Origin.PathAndQuery -ne '/' -or $Origin.Fragment) {
    throw 'Expected a fixed HTTPS origin.'
}
if ($LocalCa -and -not $Origin.IsLoopback) { throw 'A test CA is only supported on loopback.' }
$agent = (Resolve-Path -LiteralPath $AgentPath).ProviderPath
$launcher = (Resolve-Path -LiteralPath $LauncherPath).ProviderPath
if ([IO.Path]::GetFileName($agent) -ne 'UneekorLinkAgent.exe' -or
    [IO.Path]::GetFileName($launcher) -ne 'UneekorLauncher.exe' -or
    $agent.StartsWith('\\') -or $launcher.StartsWith('\\')) { throw 'Use local Agent and launcher executables.' }
$ca = if ($LocalCa) { (Resolve-Path -LiteralPath $LocalCa).ProviderPath } else { $null }
$settings = @{ Agent = $agent; Launcher = $launcher; Origin = $Origin.AbsoluteUri; Ca = $ca; AllowLaunch = $AllowLaunch.IsPresent }
$configured = (Test-Path -LiteralPath $config) -or (Test-Path -LiteralPath "$config.disabled")
$hasCredential = Test-Path -LiteralPath (Join-Path $folder 'pc.dpapi')
if ($configured -and -not $hasCredential) { throw 'Missing PC credential. Check initial enrollment or restore the original registration.' }
if ($configured) {
    $previous = if (Test-Path -LiteralPath $config) { $config } else { "$config.disabled" }
    if ((Get-Content -LiteralPath $previous -Raw -Encoding UTF8 | ConvertFrom-Json).Origin -ne $settings.Origin) {
        throw 'This installation is bound to a different server.'
    }
}
if (Test-Path -LiteralPath $startupFile) {
    $existing = (New-Object -ComObject WScript.Shell).CreateShortcut($startupFile)
    if ($existing.TargetPath -ne $agent) { throw 'Unexpected startup shortcut target.' }
}
if ($PSCmdlet.ShouldProcess($config, "Configure and start Link Agent (start at sign-in: $Startup)")) {
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    [IO.File]::WriteAllText($config, ($settings | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
    if ($Startup) {
        $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($startupFile)
        $shortcut.TargetPath = $agent
        $shortcut.WorkingDirectory = [IO.Path]::GetDirectoryName($agent)
        $shortcut.Save()
    } elseif (Test-Path -LiteralPath $startupFile) {
        Remove-Item -LiteralPath $startupFile
    }
    if ($hasCredential) {
        Start-Process -FilePath $agent -WindowStyle Hidden
    } else {
        Start-Process -FilePath $agent -WindowStyle Hidden -ArgumentList '--initialize'
    }
}
