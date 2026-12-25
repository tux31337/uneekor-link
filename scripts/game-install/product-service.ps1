#requires -Version 5.1
# Dot-sourced only for an explicitly selected product service review.
function Build-ProductReviewSetup([string]$Artifacts) {
    $options = @('-c','Release','-r','win-x64','--self-contained','false','-p:PublishSingleFile=true',
        '-p:DebugSymbols=false','-p:DebugType=None','-p:NuGetAudit=false','--artifacts-path',$Artifacts)
    dotnet publish windows/GameInstaller/UneekorGameInstaller.csproj @options -o "$Artifacts\service"
    if ($LASTEXITCODE) { throw 'Service release build failed' }
    $image = Join-Path $Artifacts 'service\UneekorGameInstaller.exe'
    dotnet publish windows/GameInstallerSetup/ReviewSetup.csproj @options "-p:ReviewImage=$image" -o "$Artifacts\setup"
    if ($LASTEXITCODE) { throw 'Review setup build failed' }
    $setup = Join-Path $Artifacts 'setup\ReviewSetup.exe'
    $embedded = & $setup --check
    if ($LASTEXITCODE -or $embedded -ne (Get-FileHash -LiteralPath $image).Hash) {
        throw 'Unexpected service image or pre-existing product service or directory'
    }
    Write-Host "PASS: release service embedded, service and directory absent. SHA-256 $embedded"
}

function Start-ProductReviewSession([string]$Artifacts, [hashtable]$Session) {
    $setup = Join-Path $Artifacts 'setup\ReviewSetup.exe'
    $id = [guid]::NewGuid().ToString('N')
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $Session.Image = [IO.File]::Open($setup,'Open','Read','Read')
    foreach ($signal in 'ready','stop','start','finish') {
        $fresh = $false
        $Session[$signal] = [Threading.EventWaitHandle]::new($false,
            [Threading.EventResetMode]::AutoReset,"Local\UneekorGameInstaller-$id-$signal",[ref]$fresh)
        if (!$fresh) { throw 'Unexpected existing review event' }
    }
    $Session.Process = Start-Process -FilePath $setup -ArgumentList '--temporary',$id,$sid -Verb RunAs -WindowStyle Hidden -PassThru
    if (!$Session.ready.WaitOne(30000) -or $Session.Process.HasExited) { throw 'Review service did not start' }
    $env:LINK_TEST_PRODUCT_SESSION = $id
}

function Stop-ProductReviewSession([hashtable]$Session) {
    try {
        if ($Session.Process) {
            [void]$Session.finish.Set()
            if (!$Session.Process.WaitForExit(35000) -or $Session.Process.ExitCode -ne 0) {
                throw 'Review setup failed. Inspect UneekorGameInstaller service and folder before retrying.'
            }
        }
    } finally {
        foreach ($value in $Session.Values) { $value.Dispose() }
        $env:LINK_TEST_PRODUCT_SESSION = $null
    }
}
