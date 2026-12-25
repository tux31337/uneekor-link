#requires -Version 5.1
# Builds an isolated kit and runs only the non-elevated process tests. No SCM or certificate store writes.
[CmdletBinding()]
param([switch]$Iso, [switch]$PassThru, [switch]$PcServiceKit)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PcServiceKit -and $Iso) { throw 'The local service check is never included in the VM kit' }
$root = (Resolve-Path "$PSScriptRoot\..\..").Path
$sources = Join-Path $root 'windows\InstallTrial'
$out = Join-Path $root ("target\qa-025-lab\" + [guid]::NewGuid().ToString('N'))
$kit = Join-Path $out 'Link025Lab'
$tools = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
$signTool = Get-ChildItem -Path "$tools\10.*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
$sdk = (dotnet --list-sdks | Select-Object -Last 1)
if (!$signTool -or $sdk -notmatch '^(\S+) \[(.+)\]$') { throw 'Windows SDK and .NET SDK required' }
$compiler = Join-Path $Matches[2] "$($Matches[1])\Roslyn\bincore\csc.dll"
$refs = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8"
$compile = @($compiler,'/nologo','/noconfig','/nostdlib','/langversion:latest','/platform:x64',
    '/optimize+','/deterministic','/warnaserror+')
foreach ($assembly in 'mscorlib','System','System.Core','System.Security','System.ServiceProcess','System.Management') {
    $compile += "/reference:$refs\$assembly.dll"
}
$sha = [System.Security.Cryptography.HashAlgorithmName]::SHA256
$pad = [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
$ascii = [Text.Encoding]::ASCII

function Set-FixtureSignature([string]$path) {
    # /dg and /di keep the private key out of both the filesystem and the Windows key store.
    & $signTool.FullName sign /q /fd SHA256 /f "$out\publisher.cer" /dg $out $path
    if ($LASTEXITCODE) { throw "Digest failed for $path" }
    $digest = "$out\$([IO.Path]::GetFileName($path)).dig"
    $bytes = [Convert]::FromBase64String([IO.File]::ReadAllText($digest))
    $signature = $key.SignHash($bytes, $sha, $pad)
    [IO.File]::WriteAllText("$digest.signed",[Convert]::ToBase64String($signature),$ascii)
    & $signTool.FullName sign /q /di $out $path
    if ($LASTEXITCODE) { throw "Signature failed for $path" }
    $check = Get-AuthenticodeSignature -LiteralPath $path
    if ($check.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or
        $check.Status -notin 'UnknownError','NotTrusted') {
        throw "Unexpected Authenticode result for $path : $($check.Status)"
    }
    Write-Host "$([IO.Path]::GetFileName($path)) SHA256 $((Get-FileHash -LiteralPath $path).Hash)"
}

New-Item -ItemType Directory -Path $kit | Out-Null
Write-Host "Kit $kit"
$key = [System.Security.Cryptography.RSACng]::new(3072)
$cert = $null
try {
    if (!$key.Key.IsEphemeral) { throw 'Expected ephemeral signing key' }
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=Link 025 isolated trial only', $key, $sha, $pad)
    $usage = [Security.Cryptography.OidCollection]::new()
    [void]$usage.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
    $request.CertificateExtensions.Add(
        [Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage,$true))
    $until = [DateTimeOffset]::UtcNow.AddDays(7)
    $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), $until)
    [IO.File]::WriteAllBytes("$out\publisher.cer",$cert.RawData)
    Write-Host "Pinned test certificate SHA256 $((Get-FileHash "$out\publisher.cer").Hash) (untrusted by Windows)"
    $embedded = @("/resource:$out\publisher.cer,publisher")
    foreach ($step in 1,2) {
        $exe = "$kit\probe$step.exe"
        $data = "$kit\probe$step.dat"
        $define = if ($step -eq 1) { 'FIRST' } else { 'SECOND' }
        dotnet @compile /target:winexe "/define:$define" "/out:$exe" "$sources\Probe.cs"
        if ($LASTEXITCODE) { throw 'Probe build failed' }
        Set-FixtureSignature $exe
        [IO.File]::WriteAllText($data,"Link025|1.$step.0",$ascii)
        $manifest = @('Link025','trial','update',"1.$($step-1).0","1.$step.0",'fixture-v1',
            $until.ToUnixTimeSeconds(),(Get-Item $exe).Length,(Get-FileHash $exe).Hash,
            (Get-Item $data).Length,(Get-FileHash $data).Hash) -join '|'
        $body = $ascii.GetBytes($manifest)
        [IO.File]::WriteAllBytes("$out\release$step",$body)
        [IO.File]::WriteAllBytes("$out\signature$step",$key.SignData($body,$sha,$pad))
        $embedded += "/resource:$out\release$step,release$step","/resource:$out\signature$step,signature$step"
    }
    $files = (Get-ChildItem -LiteralPath $sources -Filter '*.cs' | Where-Object Name -ne 'Probe.cs').FullName
    $files += "$root\windows\GameUpdateTrial\GameUpdateJob.cs","$root\windows\GameUpdateTrial\GameUpdateCoordinator.cs",
        "$root\windows\GameUpdateTrial\InstallSafety.cs"
    if ($PcServiceKit) { $compile += '/define:PC_SERVICE_CHECK' }
    dotnet @compile /target:exe "/out:$kit\Trial.exe" @embedded @files
    if ($LASTEXITCODE) { throw 'Trial build failed' }
    Set-FixtureSignature "$kit\Trial.exe"
    $image = [IO.File]::ReadAllBytes("$kit\Trial.exe")
    [IO.File]::WriteAllBytes("$kit\Trial.sig",$key.SignData($image,$sha,$pad))
}
finally {
    if ($cert) { $cert.Dispose() }
    $key.Dispose()
}
& "$kit\Trial.exe" verify
if ($LASTEXITCODE) { throw "Windows process trial failed ($LASTEXITCODE)" }
if ($Iso) {
    & "$PSScriptRoot\new-trial-iso.ps1" -Kit $kit
    # Run only the locally built, byte-for-byte checked extraction before packaging.
    & "$out\iso-check\Trial.exe" verify
    if ($LASTEXITCODE) { throw "Extracted Windows process trial failed ($LASTEXITCODE)" }
    & "$PSScriptRoot\export-lab-kit.ps1" -Directory $out
}
if ($PassThru) { Write-Output $out }
