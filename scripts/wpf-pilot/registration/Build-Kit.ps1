# Builds in the disposable WPF copy only. Never requests elevation or registers a service.
param([Parameter(Mandatory)][string]$Stage)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$kit = (New-Item -ItemType Directory -Path "$Stage\registration").FullName
$inno = Join-Path $root '..\uneekor_launcher_new\UneekorLauncher\Installer\InnoSetup6'
foreach ($file in 'ISCC.exe','ISCmplr.dll') {
    $signature = Get-AuthenticodeSignature -LiteralPath "$inno\$file"
    if ($signature.Status -ne 'Valid') { throw "Invalid Inno Setup compiler signature: $file" }
}
$sdk = (dotnet --list-sdks | Select-Object -Last 1)
if ($sdk -notmatch '^(\S+) \[(.+)\]$') { throw 'Install the .NET SDK' }
$compiler = Join-Path $Matches[2] "$($Matches[1])\Roslyn\bincore\csc.dll"
$refs = "${env:ProgramFiles(x86)}\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.8"
$compile = @($compiler,'/nologo','/noconfig','/nostdlib','/platform:x64','/deterministic',
    "/reference:$refs\mscorlib.dll","/reference:$refs\System.dll","/reference:$refs\System.ServiceProcess.dll")
& dotnet @compile /target:exe "/out:$kit\Verify.exe" "$PSScriptRoot\RegistrationFlow.cs" "$PSScriptRoot\Verify.cs"
if ($LASTEXITCODE) { throw 'Registration checks build failed' }
& "$kit\Verify.exe"
if ($LASTEXITCODE) { throw 'Registration checks failed' }
& dotnet @compile /target:winexe "/out:$kit\RegistrationTest.exe" "$PSScriptRoot\RegistrationTest.cs"
if ($LASTEXITCODE) { throw 'Registration test service build failed' }
Copy-Item -LiteralPath "$PSScriptRoot\RegistrationTest.iss" -Destination $kit
& "$inno\ISCC.exe" /Qp "$kit\RegistrationTest.iss"
if ($LASTEXITCODE) { throw 'Registration setup build failed' }

$setupHash = (Get-FileHash -LiteralPath "$kit\RegistrationTestSetup.exe").Hash
$serviceHash = (Get-FileHash -LiteralPath "$kit\RegistrationTest.exe").Hash
$source = Get-Content -Raw -Encoding UTF8 -LiteralPath "$PSScriptRoot\RegistrationWindow.cs"
$source.Replace('__SETUP_HASH__', $setupHash).Replace('__SERVICE_HASH__', $serviceHash) |
    Set-Content -LiteralPath "$Stage\UneekorLauncher\RegistrationWindow.cs" -Encoding UTF8
Copy-Item -LiteralPath "$PSScriptRoot\RegistrationFlow.cs" -Destination "$Stage\UneekorLauncher"
Write-Host "Local registration test only. Setup SHA-256 $setupHash"
