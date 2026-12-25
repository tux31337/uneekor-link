#requires -Version 5.1
# Inventory for the launcher installer. Read only, never authorization to install a game.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$root = 'C:\Uneekor\GameDay'
$programs = @("$root\G3_Main.exe", "$root\Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe")
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$admin = ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)

function Read-GameDayRegistration([string]$Name) {
    $entry = $null
    $parent = $null
    try {
        $entry = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Name)
        $parent = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey(
            (Split-Path -Parent $Name), [Microsoft.Win32.RegistryKeyPermissionCheck]::ReadWriteSubTree,
            [Security.AccessControl.RegistryRights]::CreateSubKey)
        [pscustomobject]@{ Name = $Name; Present = $null -ne $entry; ParentAllowsCreate = $null -ne $parent }
    } catch {
        [pscustomobject]@{ Name = $Name; Present = $null; ParentAllowsCreate = $null }
    } finally {
        if ($entry) { $entry.Dispose() }
        if ($parent) { $parent.Dispose() }
    }
}

function Read-LauncherRuntime([string]$Architecture, [Microsoft.Win32.RegistryView]$View) {
    $base = $null
    $entry = $null
    try {
        $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $View)
        $entry = $base.OpenSubKey("SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\$Architecture")
        $version = if ($entry) { $entry.GetValue('Version') }
        [pscustomobject]@{
            Component = "VC14-$Architecture"
            Installed = $null -ne $entry -and $entry.GetValue('Installed') -eq 1
            Version = $version
        }
    } catch {
        [pscustomobject]@{ Component = "VC14-$Architecture"; Installed = $null; Version = $null }
    } finally {
        if ($entry) { $entry.Dispose() }
        if ($base) { $base.Dispose() }
    }
}

$rules = @()
$profiles = @()
$policy = 'unknown'
try {
    $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore | ForEach-Object {
        [pscustomobject]@{ Name = $_.Name; Enabled = [string]$_.Enabled
            Inbound = [string]$_.DefaultInboundAction; Outbound = [string]$_.DefaultOutboundAction }
    })
    $filters = @(Get-NetFirewallApplicationFilter -PolicyStore ActiveStore |
        Where-Object { $_.Program -in $programs })
    $rules = @(foreach ($filter in $filters) {
        Get-NetFirewallRule -PolicyStore ActiveStore -Name $filter.InstanceID |
            Where-Object { $_.Enabled -eq 'True' } | ForEach-Object {
                [pscustomobject]@{ Program = $filter.Program; Direction = [string]$_.Direction
                    Action = [string]$_.Action; Profile = [string]$_.Profile
                    Enforcement = [string]$_.EnforcementStatus }
            }
    })
    # Rules for the exact paths are evidence only. Profile/port/scope, policy
    # merging and overlapping blocks require the product's approved network policy.
    $policy = if ($rules.Action -contains 'Block') { 'explicit_block_observed' }
        elseif ($rules.Count) { 'existing_rules_observed' } else { 'no_matching_rules' }
} catch {
    $policy = 'unknown'
    Write-Warning ('Cannot read ActiveStore: ' + $_.Exception.GetType().Name)
}
$registered = @(
    Read-GameDayRegistration 'Software\Uneekor\Software\GameDay'
    Read-GameDayRegistration 'Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor GameDay'
)
$runtime = @(
    Read-LauncherRuntime 'x64' Registry64
    Read-LauncherRuntime 'x86' Registry32
)
$present = try { $null = Get-Item -LiteralPath $root -Force; $true }
    catch [System.Management.Automation.ItemNotFoundException] { $false }
    catch { $null }
[pscustomobject]@{
    Product = 'GameDay'; DefaultDirectoryPresent = $present; Elevated = $admin
    CurrentUserRegistration = $registered; Components = $runtime
    ActiveStore = $policy; Profiles = $profiles; ProgramRules = $rules
    MachineChanges = 0; InstallSupported = $false
    MissingPolicy = @('approved_destination', 'required_runtime_versions', 'required_network_scope', 'publisher_inventory')
} | ConvertTo-Json -Depth 5
