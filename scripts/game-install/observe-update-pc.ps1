#requires -Version 5.1
# Collect evidence only. No package execution, task changes, firewall edits or restart.
[CmdletBinding()]
param(
    [ValidateSet('Before','After','Rebooted')][string]$Phase = 'Before',
    [string]$Previous
)

$ErrorActionPreference = 'Stop'
if (($Phase -eq 'Before') -eq [bool]$Previous) { throw 'Use -Previous only for After and Rebooted' }
$root = 'C:\Uneekor\GameDay'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$schema = 'GameDay-Update-2026.11.9-v1'
$sha = [System.Security.Cryptography.SHA256]::Create()
try {
    $profile = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(
        "$env:COMPUTERNAME/$sid"))).Replace('-', '')
} finally { $sha.Dispose() }
if ($Previous) {
    $prior = Get-Content -LiteralPath $Previous -Raw -Encoding UTF8 | ConvertFrom-Json
    $expected = if ($Phase -eq 'After') { 'Before' } else { 'After' }
    if ($prior.Schema -ne $schema -or $prior.Profile -ne $profile -or $prior.Phase -ne $expected) {
        throw 'Expected the preceding observation on this PC under the same Windows account'
    }
}

function Read-GameDayImage([string]$Name, [string]$Hash) {
    $observed = $null
    $version = $null
    try {
        # Do not follow a junction from the default directory to another volume or network.
        $path = 'C:\'
        foreach ($segment in ("Uneekor\GameDay\" + $Name).Split('\')) {
            $path = Join-Path $path $segment
            $item = Get-Item -LiteralPath $path -Force
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
        }
        $version = $item.VersionInfo.ProductVersion
        $observed = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
        $status = if ($observed -eq $Hash) { 'target' } else { 'different' }
    } catch [System.Management.Automation.ItemNotFoundException] { $status = 'absent' }
      catch { $status = 'unknown' }
    [pscustomobject]@{ File = $Name; Status = $status; Version = $version; Sha256 = $observed }
}

$boot = try { (Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o') }
    catch { $null }
$paths = @('GameDay','GameDay_BG','G3_Main','G3_Main-Win64-Shipping','G3_Main-Win64-DebugGame','CrashReportClient')
$processes = @(Get-Process | Where-Object { $_.ProcessName -in $paths } |
    Sort-Object ProcessName,Id | Select-Object ProcessName,Id)
$facts = & "$PSScriptRoot\test-launcher-prerequisites.ps1" | ConvertFrom-Json
$images = @(
    Read-GameDayImage 'G3_Main.exe' 'C4875CB1084D6774084A17350E0CB4B5199D106FE9B0AB734B0578AFEFD9BB38'
    Read-GameDayImage 'Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe' '84287F8D47F8BD20BBA2B0BD16E7D87329A5239D8FD778E68F4C624333F28890'
    Read-GameDayImage 'Uninstall.exe' '43427B9A0EE7913983660074FEDB367C3A7654B292BC8FAFEEF25A985335ED88'
)
$product = 'HKEY_CURRENT_USER\Software\Uneekor\Software\GameDay'
$removal = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor GameDay'
$versions = try {
    [pscustomobject]@{
        Version = [Microsoft.Win32.Registry]::GetValue($product, 'Version', $null)
        DisplayVersion = [Microsoft.Win32.Registry]::GetValue($removal, 'DisplayVersion', $null)
        DefaultPath = [Microsoft.Win32.Registry]::GetValue($product, 'Path', $null) -eq "$root\G3_Main.exe"
    }
} catch { $null }
$task = try {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $found = @($scheduler.GetFolder('\').GetTasks(1) | Where-Object Name -eq "UneekorGameDayUpdate-$sid")
    [pscustomobject]@{ Count = $found.Count; Enabled = @($found | Where-Object Enabled).Count }
} catch { $null }
$rules = @($facts.ProgramRules | Sort-Object Program,Direction,Action,Profile,Enforcement)
$changes = $null
if ($Previous) {
    $changes = [pscustomobject]@{
        BootChanged = if ($boot -and $prior.Boot) { $boot -ne $prior.Boot } else { $null }
        ActiveRulesChanged = if ($facts.ActiveStore -ne 'unknown' -and $prior.ActiveStore -ne 'unknown') {
            (ConvertTo-Json -InputObject $rules -Compress) -ne (ConvertTo-Json -InputObject @($prior.Rules) -Compress)
        } else { $null }
        PriorProcessesNoLongerSeen = @($prior.Processes | Where-Object { $_.Id -notin $processes.Id })
    }
}
[pscustomobject]@{
    Schema = $schema; Phase = $Phase; Profile = $profile; Recorded = [DateTime]::UtcNow.ToString('o'); Boot = $boot
    Processes = $processes; Images = $images; Registration = $versions; Task = $task
    ActiveStore = $facts.ActiveStore; Rules = $rules; Profiles = $facts.Profiles
    Changes = $changes; MachineChanges = 0
} | ConvertTo-Json -Depth 6
