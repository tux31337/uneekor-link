[CmdletBinding(SupportsShouldProcess, DefaultParameterSetName='Enable')]
param(
    [Parameter(ParameterSetName='Enable')][switch]$AllowLaunch,
    [Parameter(Mandatory, ParameterSetName='Disable')][switch]$Disable
)
$ErrorActionPreference = 'Stop'
$agent = Join-Path $PSScriptRoot 'agent\UneekorLinkAgent.exe'
$launcher = Join-Path $PSScriptRoot 'launcher\UneekorLauncher.exe'
$setup = Join-Path $PSScriptRoot 'agent\Set-LinkAgent.ps1'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Uneekor\LinkAgent'
$config = Join-Path $folder 'agent.json'
if (Get-Process -Name UneekorLauncher -ErrorAction SilentlyContinue) {
    throw 'Exit the launcher and tray first. Use a dedicated test PC.'
}
if ($Disable) {
    if (!(Test-Path -LiteralPath $config)) { return }
    if ((Get-Content -LiteralPath $config -Raw -Encoding UTF8 | ConvertFrom-Json).Agent -ne $agent) {
        throw 'This Agent belongs to a different installation.'
    }
    & $setup -Disable -WhatIf:$WhatIfPreference
    return
}
if (Get-Process -Name UneekorLinkAgent -ErrorAction SilentlyContinue) {
    throw 'An Agent is already running. To change settings, disable it and sign out of Windows first.'
}
node "$PSScriptRoot\scripts\shared-pc\server.mjs" --ready
if ($LASTEXITCODE) { throw 'Start the shared-PC server before configuring the Agent.' }
$ca = Join-Path $env:LOCALAPPDATA 'Uneekor\LinkSharedPc\tls\pki\authorities\local\root.crt'
if ($WhatIfPreference) { Write-Output "Remote start after launcher exit: $AllowLaunch" }
& $setup -Origin 'https://localhost:18787' -AgentPath $agent -LauncherPath $launcher -LocalCa $ca -Startup -AllowLaunch:$AllowLaunch -WhatIf:$WhatIfPreference
if ($WhatIfPreference) { return }
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    Start-Sleep -Milliseconds 500
    $active = Get-Process -Name UneekorLinkAgent -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $agent }
    if ($active -and (Test-Path -LiteralPath "$folder\pc.dpapi" -PathType Leaf)) {
        Write-Output "PC credential present. Start the launcher from this folder. Remote start: $AllowLaunch"
        return
    }
} while ([DateTime]::UtcNow -lt $deadline)
throw 'Check the local server and Agent before continuing. Do not delete or recreate saved credentials.'
