param()
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
Push-Location -LiteralPath $root
try {
    if (Test-Path -LiteralPath 'target\uneekor-link-shared-pc-win-x64.zip') {
        throw 'Archive already exists. Keep the previous version separately before rebuilding.'
    }
    $kit = 'target\shared-pc-kit'
    $previous = $env:CARGO_ENCODED_RUSTFLAGS
    try {
        # Rust panic locations can otherwise contain the build user's full Cargo cache path.
        $flags = @("--remap-path-prefix=$env:USERPROFILE=/user", "--remap-path-prefix=$root=/link")
        if ($env:CARGO_HOME) { $flags += "--remap-path-prefix=$env:CARGO_HOME=/cargo" }
        $env:CARGO_ENCODED_RUSTFLAGS = $flags -join [char]31
        cargo build --release --locked -p link-server --target-dir "$kit\server-build"
        if ($LASTEXITCODE) { throw 'Shared PC server build failed' }
    } finally {
        $env:CARGO_ENCODED_RUSTFLAGS = $previous
    }
    $build = & "$root\scripts\wpf-pilot\Build.ps1" -SharedPc
    $output = Split-Path -Parent $build[-1].Path
    dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Release --artifacts-path "$kit\agent-build" -o "$kit\agent" -p:DebugType=None -p:DebugSymbols=false -p:NuGetAudit=false
    if ($LASTEXITCODE) { throw 'Shared PC Agent build failed' }
    python -B scripts/wpf-pilot/package.py $output --shared-pc
    if ($LASTEXITCODE) { throw 'Shared PC packaging failed' }
} finally {
    Pop-Location
}
