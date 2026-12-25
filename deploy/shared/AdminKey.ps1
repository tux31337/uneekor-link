# Run as the invitee. The administrator receives only the fingerprint of this one-time code.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('New','Fingerprint','Copy')][string]$Action,
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$')][string]$Label
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$directory = Join-Path $env:LOCALAPPDATA 'UneekorLink\Admin'
$file = Join-Path $directory ("reader-$Label.dpapi")
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Action -eq 'New') {
    [void][IO.Directory]::CreateDirectory($directory)
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
    $stream = [IO.File]::Open($file, 'CreateNew', 'Write', 'None')
    try { $stream.Write($protected, 0, $protected.Length) } finally { $stream.Dispose() }
}
$bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file), $null, $scope)
if ($bytes.Length -ne 32) { throw 'Unexpected key length' }
$key = [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()
if ($Action -eq 'Copy') {
    Set-Clipboard -Value $key
    'Paste into the invitation field. Clipboard clears in 30 seconds if unchanged.'
    try { Start-Sleep -Seconds 30 }
    finally { if ((Get-Clipboard -Raw) -ceq $key) { Set-Clipboard -Value '' } }
} else {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = $sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($key))
        [BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant()
    } finally { $sha.Dispose() }
}
