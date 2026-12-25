#requires -Version 5.1
# Export the checked ISO and host tools only. Keep signing inputs and working files out.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Directory)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$iso = Join-Path $Directory 'Link025Lab.iso'
$manifest = Join-Path $Directory 'Link025Lab.json'
$zip = Join-Path $Directory 'Link025Lab.zip'
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new((Resolve-Path "$Directory\publisher.cer").Path)
$expires = ([DateTimeOffset]$cert.NotAfter).ToUnixTimeSeconds()
foreach ($step in 1,2) {
    $release = (Get-Content -LiteralPath "$Directory\release$step" -Raw).Split('|')
    if ($release.Length -ne 11 -or [long]$release[6] -ne $expires) { throw 'Inconsistent release expiry' }
}
if ($expires -le [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { throw 'Expired kit' }
if (Test-Path -LiteralPath $zip) { throw "Already packaged: $zip" }
[ordered]@{ sha256 = (Get-FileHash -LiteralPath $iso).Hash; expires = $expires } |
    ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding ASCII
Compress-Archive -LiteralPath $iso,$manifest,"$PSScriptRoot\prepare-lab-vm.ps1","$PSScriptRoot\lab-guide.md" -DestinationPath $zip
Write-Host "Host kit $zip SHA256 $((Get-FileHash -LiteralPath $zip).Hash)"
