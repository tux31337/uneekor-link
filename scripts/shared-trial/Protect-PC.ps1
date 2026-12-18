[CmdletBinding()]
param(
    [Parameter(Mandatory)][uri]$Origin,
    [Parameter(Mandatory)][string]$CredentialFile,
    [Parameter(Mandatory)][string]$Folder
)
$ErrorActionPreference = 'Stop'
if ($Origin.Scheme -ne 'https' -or !$Origin.IsDefaultPort -or $Origin.IsLoopback -or
    $Origin.UserInfo -or $Origin.Fragment -or $Origin.PathAndQuery -cne '/shared/') {
    throw 'Expected the shared trial HTTPS endpoint.'
}
Add-Type -AssemblyName System.Security
$credential = Get-Content -LiteralPath $CredentialFile -Raw -Encoding UTF8 | ConvertFrom-Json
if ($credential.agent_token -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid PC credential.' }
$entropy = [Security.Cryptography.SHA256]::Create()
try {
    $scope = $entropy.ComputeHash([Text.Encoding]::UTF8.GetBytes("shared-pc" + [char]10 + $Origin.AbsoluteUri))
    $secret = [Text.Encoding]::UTF8.GetBytes($credential.agent_token)
    $protected = [Security.Cryptography.ProtectedData]::Protect($secret, $scope, 'CurrentUser')
    $file = [IO.File]::Open((Join-Path $Folder 'pc.dpapi'), 'CreateNew', 'Write', 'None')
    try { $file.Write($protected, 0, $protected.Length); $file.Flush($true) } finally { $file.Dispose() }
} finally {
    $entropy.Dispose()
    if ($secret) { [Array]::Clear($secret, 0, $secret.Length) }
}
