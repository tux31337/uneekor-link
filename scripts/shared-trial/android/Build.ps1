[CmdletBinding()]
param([Parameter(Mandatory)][string]$Origin)
$ErrorActionPreference='Stop'
$root=(Resolve-Path "$PSScriptRoot\..\..\..").ProviderPath
$sdk=if ($env:ANDROID_HOME) {$env:ANDROID_HOME} else {"$env:LOCALAPPDATA\Android\Sdk"}
$tools="$sdk\build-tools\35.0.1"
$framework="$sdk\platforms\android-35\android.jar"
$out="$root\target\shared-014"
$build=Join-Path $out ("android-" + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory("$build\bin")
[void][IO.Directory]::CreateDirectory("$build\dex")
function Invoke-TrialBuildStep([string]$Tool) {
    & $Tool @args
    if ($LASTEXITCODE) { throw "Build failed in $Tool" }
}
Invoke-TrialBuildStep node "$PSScriptRoot\assets.mjs" $Origin "$build\assets"
Invoke-TrialBuildStep javac -encoding UTF-8 -source 8 -target 8 -bootclasspath $framework -d "$build\bin" "$PSScriptRoot\Trial.java"
Invoke-TrialBuildStep jar cf "$build\app.jar" -C "$build\bin" .
Invoke-TrialBuildStep "$tools\d8.bat" --min-api 28 --lib $framework --output "$build\dex" "$build\app.jar"
Invoke-TrialBuildStep "$tools\aapt2.exe" link -I $framework --manifest "$PSScriptRoot\AndroidManifest.xml" -A "$build\assets" -o "$build\app.apk"
Invoke-TrialBuildStep jar uf "$build\app.apk" -C "$build\dex" classes.dex
Invoke-TrialBuildStep "$tools\zipalign.exe" -f 4 "$build\app.apk" "$build\aligned.apk"
$apk="$out\Link-Trial.apk"
Invoke-TrialBuildStep "$tools\apksigner.bat" sign --ks "$env:USERPROFILE\.android\debug.keystore" --ks-key-alias androiddebugkey --ks-pass pass:android --key-pass pass:android --out $apk "$build\aligned.apk"
Invoke-TrialBuildStep "$tools\apksigner.bat" verify --verbose $apk
Invoke-TrialBuildStep "$tools\zipalign.exe" -c 4 $apk
Get-FileHash $apk | Select-Object Hash
