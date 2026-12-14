$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    cargo build --release --locked -p link-windows-agent
    if ($LASTEXITCODE -ne 0) { throw 'Simulator build failed' }

    # Include only the executable and the pairing script. Registration stays on the target PC.
    $files = @('target\release\link-windows-agent.exe', 'scripts\simulate.ps1')
    $archive = 'target\link-simulator.zip'
    Compress-Archive -LiteralPath $files -DestinationPath $archive -Force
    Get-FileHash -LiteralPath $archive -Algorithm SHA256
} finally {
    Pop-Location
}
