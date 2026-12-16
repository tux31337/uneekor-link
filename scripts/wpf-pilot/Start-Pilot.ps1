[CmdletBinding(DefaultParameterSetName='Run')]
param(
    [Parameter(Mandatory)][string]$SessionPath,
    [Parameter(ParameterSetName='Configure', Mandatory)][switch]$ConfigureOnly,
    [Parameter(ParameterSetName='Run')][string]$WebRoot = (Get-Location).Path
)
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $SessionPath).Path
if ($path.StartsWith('\\') -or (Get-Item -LiteralPath $path).Length -gt 8192) {
    throw 'Use a local PC pilot session file'
}
try {
    $bytes = [IO.File]::ReadAllBytes($path)
    $session = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
    $hash = [Security.Cryptography.SHA256]::Create()
    $pin = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($session.origin))).Replace('-', '')
    $hash.Dispose()
    if ($session.role -cne 'pc' -or $pin -cne '39C2F0C35DF47133F3957D01B5841C15D1B66EBEE541EC7CD43913286F851F9A' -or
        $session.pilot_client_id -cnotmatch '\A[a-f0-9]{32}\z' -or $session.pilot_token -cnotmatch '\A[a-f0-9]{64}\z') {
        throw 'Invalid session'
    }
} catch { throw 'Expected the dedicated Seoul PC test session' }

if ($ConfigureOnly) {
    Add-Type -AssemblyName System.Security
    $folder = Join-Path $env:LOCALAPPDATA 'Uneekor\LinkFirstPc'
    [void][IO.Directory]::CreateDirectory($folder)
    $saved = Join-Path $folder 'pilot-pc.dpapi'
    $encrypted = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
    $file = [IO.File]::Open($saved, 'CreateNew', 'Write', 'None')
    try { $file.Write($encrypted, 0, $encrypted.Length) } finally { $file.Dispose() }
    Write-Output 'Debug F5 is configured for this Windows user. Restart the launcher after rebuilding.'
    return
}

$exe = (Resolve-Path -LiteralPath "$PSScriptRoot\UneekorLauncher.exe").Path
if (Get-Process -Name UneekorLauncher -ErrorAction SilentlyContinue) {
    throw 'Another launcher is running. Use a separate test PC or exit the launcher normally first.'
}
$settings = Invoke-WebRequest -UseBasicParsing -Uri 'http://localhost:3004/settings/link/' -MaximumRedirection 0 -TimeoutSec 30
if ($settings.StatusCode -ne 200 -or !$settings.Content.Contains('Uneekor Launcher')) {
    throw 'Start pnpm dev in uneekor-launcher-web on port 3004 first'
}
# The ZIP omits the launcher's account API key. Use only the web project's matching public setting.
$apiKey = $env:NEXT_PUBLIC_API_KEY
foreach ($name in '.env.development.local', '.env.local', '.env.development', '.env') {
    if ($apiKey) { break }
    $envFile = Join-Path $WebRoot $name
    if (Test-Path -LiteralPath $envFile -PathType Leaf) {
        foreach ($line in [IO.File]::ReadLines($envFile)) {
            if ($line -cmatch '^\s*NEXT_PUBLIC_API_KEY\s*=\s*["'']?([^\s"''#]+)["'']?\s*(?:#.*)?$') {
                $apiKey = $Matches[1]
                break
            }
        }
    }
}
if (!$apiKey) { throw 'Specify -WebRoot with the launcher-web project containing NEXT_PUBLIC_API_KEY' }
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.WorkingDirectory = $PSScriptRoot
$start.UseShellExecute = $false
foreach ($key in @($start.EnvironmentVariables.Keys)) {
    if ($key -match '^(UNEEKOR_)?LINK_') { $start.EnvironmentVariables.Remove($key) }
}
$start.EnvironmentVariables['UNEEKOR_LINK_PILOT_SESSION'] = $path
$start.EnvironmentVariables['NEXT_PUBLIC_API_KEY'] = $apiKey
[void][Diagnostics.Process]::Start($start)
