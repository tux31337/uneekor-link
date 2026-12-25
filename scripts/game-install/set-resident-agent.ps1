# Internal 025 review build only. The signed Agent, its updater shortcut,
# the installed profile and the current registration are never overwritten.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Enable','Disable','Status')][string]$Action
)
$ErrorActionPreference = 'Stop'
$folder = (Resolve-Path "$PSScriptRoot\..\..\..\uneekor-launcher\Build\GameService025").Path
$launcher = Join-Path $folder 'UneekorLauncher.exe'
$agent = Join-Path $folder 'LinkAgent\UneekorLinkAgent.exe'
$homeDir = Join-Path $env:LOCALAPPDATA 'Uneekor\LinkAgent'
$profileFile = Join-Path $homeDir 'agent.json'
$startup = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$name = 'Uneekor Link 025'
$prefix = '"' + $agent + '" --resident '
$prior = (Get-Item -LiteralPath $startup).GetValue($name)
if ($prior -and !$prior.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'A different startup entry already owns that name.'
}
function Get-ResidentProcess {
    Get-Process -Name UneekorLinkAgent -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $agent }
}
function Wait-ResidentState([bool]$running) {
    for ($i=0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        if ([bool](Get-ResidentProcess) -eq $running) { return }
    }
    throw 'The expected 025 process state was not observed.'
}
if ($Action -eq 'Status') {
    [pscustomobject]@{ Startup = [bool]$prior; Running = [bool](Get-ResidentProcess) }
    return
}
if (Get-Process -Name UneekorLauncher -ErrorAction SilentlyContinue) {
    throw 'Close the launcher normally after all transfers and installations have finished.'
}
if ($Action -eq 'Disable') {
    if ($prior) {
        Remove-ItemProperty -LiteralPath $startup -Name $name
        Wait-ResidentState $false
    }
    return
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use the registered non-elevated Windows session.'
}
foreach ($file in @($launcher,$agent,[IO.Path]::ChangeExtension($agent,'.dll'),[IO.Path]::ChangeExtension($launcher,'.dll'))) {
    if ((Get-Item -LiteralPath $file).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected link'}
}
$settings = Get-Content -LiteralPath $profileFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($settings.Origin -ne 'https://54.180.163.150/shared/' -or $null -ne $settings.Ca -or
    $settings.AllowLaunch -ne $true -or $settings.Agent -ne "$homeDir\app\UneekorLinkAgent.exe" -or
    !(Test-Path -LiteralPath "$homeDir\pc.dpapi") -or (Test-Path -LiteralPath "$profileFile.disabled")) {
    throw 'An active Seoul DEV profile with AllowLaunch is required.'
}
$hostHash = (Get-FileHash -LiteralPath $launcher).Hash
$dllHash = (Get-FileHash -LiteralPath ([IO.Path]::ChangeExtension($launcher,'.dll'))).Hash
$command = "$prefix$hostHash $dllHash"
if ($prior -and $prior -cne $command) {throw 'Disable the previous pinned build before switching.'}
if (!$prior) {
    New-ItemProperty -LiteralPath $startup -Name $name -PropertyType String -Value $command | Out-Null
}
try {
    if (!(Get-ResidentProcess)) {
        $child = Start-Process -FilePath $agent -ArgumentList '--resident',$hostHash,$dllHash -WorkingDirectory (Split-Path -Parent $agent) -WindowStyle Hidden -PassThru
        if ($child.WaitForExit(3500)) {throw "025 startup failed ($($child.ExitCode))"}
    }
    Wait-ResidentState $true
} catch {
    if (!$prior -and (Get-Item -LiteralPath $startup).GetValue($name) -ceq $command) {
        Remove-ItemProperty -LiteralPath $startup -Name $name
    }
    throw
}
