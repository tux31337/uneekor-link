#requires -Version 5.1
# By default only inspect the portable kit and this host. Never start or restore a VM.
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$Kit = $PSScriptRoot,
    [string]$WindowsIso,
    [switch]$Create
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$name = 'LINK025-VM'
$trial = Join-Path $Kit 'Link025Lab.iso'
$manifest = Get-Content -LiteralPath (Join-Path $Kit 'Link025Lab.json') -Raw | ConvertFrom-Json
$hash = (Get-FileHash -LiteralPath $trial -Algorithm SHA256).Hash
if ($hash -ne $manifest.sha256) { throw 'Trial ISO hash mismatch' }
$expires = [DateTimeOffset]::FromUnixTimeSeconds($manifest.expires)
if ([DateTimeOffset]::UtcNow -ge $expires) { throw 'Expired trial ISO. Rebuild the kit.' }
Write-Host "Trial ISO SHA256 $hash"
Write-Host "Expires $($expires.ToString('u'))"

$issues = @()
if (!$WindowsIso) {
    $issues += 'Provide a separate local Windows x64 installer with -WindowsIso.'
} else {
    $media = Get-Item -LiteralPath $WindowsIso
    if ($media.PSIsContainer -or $media.Extension -ne '.iso' -or
        $media.FullName.StartsWith('\\') -or $media.PSDrive.DisplayRoot -or
        $media.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Get-FileHash -LiteralPath $media.FullName).Hash -eq $hash) {
        throw 'Expected a local Windows installation ISO, separate from Link025Lab.iso.'
    }
}
if (!(Get-Command Get-VM -ErrorAction SilentlyContinue) -or
    !(Get-Service -Name vmms -ErrorAction SilentlyContinue | Where-Object Status -eq Running)) {
    $issues += 'A Hyper-V lab host with management tools and a running VMMS is required for creation.'
} elseif (Get-VM | Where-Object Name -eq $name) {
    $issues += "Existing $name left untouched. Inspect its isolation and snapshot manually."
}
if ($issues.Count) {
    if ($Create) { throw ($issues -join ' ') }
    return [pscustomobject]@{ KitValid = $true; CanCreate = $false; Issues = $issues }
}

$path = Join-Path (Get-VMHost).VirtualMachinePath $name
if (Test-Path -LiteralPath $path) { throw "Existing path left untouched: $path" }
if (!$Create) {
    return [pscustomobject]@{ KitValid = $true; CanCreate = $true; Path = $path }
}
if (!$PSCmdlet.ShouldProcess($path, "Create an offline, powered-off $name for Windows setup")) { return }

# No switch, autostart, automatic checkpoints, guest login or service registration.
# Only the new VM object is modified. Leave it off for inspection on any failure.
$vm = New-VM -Name $name -Generation 2 -MemoryStartupBytes 4GB -Path $path `
    -NewVHDPath (Join-Path $path 'System.vhdx') -NewVHDSizeBytes 80GB
Get-VMNetworkAdapter -VM $vm | Remove-VMNetworkAdapter -Confirm:$false
if (Get-VMNetworkAdapter -VM $vm) { throw 'Network adapter still present. Leave the VM off.' }
Set-VM -VM $vm -ProcessorCount 2 -AutomaticStartAction Nothing -AutomaticCheckpointsEnabled $false -CheckpointType Standard
Set-VMKeyProtector -VM $vm -NewLocalKeyProtector
Enable-VMTPM -VM $vm
$dvd = Add-VMDvdDrive -VM $vm -Path $media.FullName -Passthru
Set-VMFirmware -VM $vm -EnableSecureBoot On -FirstBootDevice $dvd
Get-VM -Id $vm.Id | Select-Object Name,Id,State,Generation,AutomaticCheckpointsEnabled,CheckpointType
