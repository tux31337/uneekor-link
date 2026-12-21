param([switch]$Connection)

$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    if ($Connection) {
        $output = 'target/qa-023-connection'
        $project = 'windows/Agent/UneekorLinkAgent.csproj'
        $settings = @('-r', 'win-x64', '--self-contained', 'true', '-p:DefineConstants=VERIFY_UPDATE')
    } else {
        $output = 'target/qa-023-update'
        $project = 'windows/VerifySetup/VerifySetup.csproj'
        $settings = @('-p:SeoulRelease=true')
    }
    foreach ($build in 'A', 'B') {
        $version = if ($build -eq 'A') { '1.0.0' } else { '2.0.0' }
        dotnet publish $project -c Release @settings `
            -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true `
            -p:EnableCompressionInSingleFile=true "-p:Version=$version" `
            --artifacts-path "$output/build-$build" -o "$output/$build"
        if ($LASTEXITCODE -ne 0) { throw "$project $build publish failed" }
    }
    if ($Connection) {
        dotnet build windows/Verify/VerifyShared.csproj --artifacts-path $output
        if ($LASTEXITCODE -ne 0) { throw 'Mock launcher build failed' }
        $savedArtifacts = $env:LINK_TEST_ARTIFACTS
        try {
            $env:LINK_TEST_ARTIFACTS = (Resolve-Path $output).Path
            node scripts/smoke-account.mjs --shared-agent --update
            if ($LASTEXITCODE -ne 0) { throw 'Agent connection checks failed' }
        }
        finally { $env:LINK_TEST_ARTIFACTS = $savedArtifacts }
    } else {
        $testKey = '04' + ('01' * 64)
        $options = @('-p:SeoulRelease=true','-p:ManagedSetupTrial=true',"-p:UpdatePublicKey=$testKey",
            '-p:PublishSingleFile=true',
            '-p:IncludeNativeLibrariesForSelfExtract=true','-p:EnableCompressionInSingleFile=true')
        foreach ($audience in 'dev', 'user') {
            $channel = if ($audience -eq 'dev') { 'DEV' } else { 'QA' }
            $target = if ($audience -eq 'dev') { 'install' } else { 'install-user' }
            dotnet publish $project -c Release @options "-p:UpdateChannel=$channel" "-p:UpdateAudience=$audience" `
                --artifacts-path "$output/build-$target" -o "$output/$target"
            if ($LASTEXITCODE -ne 0) { throw "Managed $audience setup build failed" }
            & "$output/$target/VerifySetup.exe"
            if ($LASTEXITCODE -ne 0) { throw "Managed $audience setup checks failed" }
        }
        node scripts/verify-updater.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Managed updater replacement failed' }
        & "$output/A/VerifySetup.exe" --update
        if ($LASTEXITCODE -ne 0) { throw 'Agent update checks failed' }
    }
}
finally { Pop-Location }
