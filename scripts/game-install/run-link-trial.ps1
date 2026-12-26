#requires -Version 5.1
[CmdletBinding()]
param([switch]$Interactive, [switch]$SkipBuild, [switch]$InstallService, [switch]$WebSnapshot,
    [switch]$LauncherSnapshot, [switch]$PhoneChecks, [switch]$DownloadChecks, [switch]$ReservationChecks,
    [switch]$GameDayRelease, [switch]$SafetyChecks, [switch]$PcServiceCheck, [string]$ReplayHistory,
    [switch]$CacheRecovery, [switch]$PcGameDayCheck, [switch]$ProductServiceReview,
    [switch]$RegisteredProductReview, [ValidateSet('update','setup')][string]$LauncherInstall, [switch]$Android,
    [switch]$RemoteUpdater, [switch]$TemporaryTask, [switch]$TransferControls)

$ErrorActionPreference = 'Stop'
function Get-Link025Baseline {
    $services = @(Get-Service -Name 'Uneekor*')
    [pscustomobject]@{
        LabService = $services.Name -contains 'UneekorLinkLab025'
        LabPath = Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'Link025Lab')
        RegistrationTest = @($services | Where-Object Name -eq 'UneekorLauncherRegistrationTest' |
            Select-Object Name,Status,StartType)
        Running = @(Get-Process | Where-Object ProcessName -in 'UneekorLauncher','UneekorLinkAgent' |
            Sort-Object Id | Select-Object ProcessName,Id,SessionId)
    }
}

function Get-Link025ApprovalInventory {
    $scheduler = New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    $tasks = $scheduler.GetFolder('\').GetTasks(1)
    [pscustomobject]@{
        Tasks = @($tasks | Where-Object { $_.Name -like 'UneekorLink025Approval-*' }).Count
        Folders = @(Get-ChildItem -LiteralPath $env:ProgramFiles -Filter 'UneekorLink025Approval-*' -Force).Count
        Processes = @(Get-Process -Name 'VerifyGameDaySetup','ApprovalProbe','UneekorGameUpdater' -ErrorAction SilentlyContinue).Count
    }
}

$root = (Resolve-Path "$PSScriptRoot\..\..").Path
if ($TransferControls) {
    if ($PSBoundParameters.Count -ne 1 + [int]$SkipBuild.IsPresent) {
        throw 'TransferControls uses only the offline cache and disposable Android emulator.'
    }
    $CacheRecovery = $Android = $true
}
if ($TemporaryTask -and (!$RemoteUpdater -or $SkipBuild -or $Android)) {
    throw 'TemporaryTask requires a fresh RemoteUpdater build without Android'
}
if ($RemoteUpdater) {
    if ($PSBoundParameters.Count -ne 1 + [int]$SkipBuild.IsPresent + [int]$TemporaryTask.IsPresent + [int]$Android.IsPresent + [int]$WebSnapshot.IsPresent) {
        throw 'RemoteUpdater is an isolated update-only trial.'
    }
    $LauncherInstall = 'update'
}
if ($Android -and !$LauncherInstall -and !$CacheRecovery) { throw 'Android requires -LauncherInstall update or setup, or -CacheRecovery' }
if ($LauncherInstall -and !$RemoteUpdater -and ($PSBoundParameters.Count -gt 1 + [int]$SkipBuild.IsPresent + [int]$Android.IsPresent)) {
    throw 'LauncherInstall uses only the signed loopback fixture'
}
$allChecks = !($PhoneChecks -or $DownloadChecks -or $ReservationChecks -or $SafetyChecks)
if (($ProductServiceReview -or $RegisteredProductReview) -and $PSBoundParameters.Count -ne 1) {
    throw 'Use the isolated product review by itself'
}
if ($RegisteredProductReview) {
    . "$PSScriptRoot\product-service.ps1"
    $ProductServiceReview = $true
}
if ($PcGameDayCheck -and ($WebSnapshot -or $LauncherSnapshot -or $InstallService -or $Interactive -or !$allChecks -or
        $PcServiceCheck -or $GameDayRelease -or $ReplayHistory -or $SkipBuild -or $CacheRecovery)) {
    throw 'Use the offline GameDay registration check by itself'
}
if ($CacheRecovery -and ($LauncherInstall -or $LauncherSnapshot -or $InstallService -or $Interactive -or !$allChecks -or
        $PcServiceCheck -or $GameDayRelease -or $ReplayHistory -or ($SkipBuild -and !$Android))) {
    throw 'Use only a fresh, offline cache recovery build'
}
if ($ReplayHistory -and ($WebSnapshot -or $LauncherSnapshot -or $InstallService -or $Interactive -or !$allChecks -or $PcServiceCheck -or $GameDayRelease)) {
    throw 'Replay uses a local history file and current UI only'
}
if ($GameDayRelease -and ($LauncherSnapshot -or $InstallService -or $Interactive -or !$allChecks)) {
    throw 'Run the actual release transfer separately with the current launcher'
}
if ($PcServiceCheck) {
    if ($SkipBuild -or $LauncherSnapshot -or $InstallService -or $GameDayRelease -or $Interactive -or !$allChecks) {
        throw 'The PC service check requires its own fresh build and explicit setup'
    }
    $InstallService = $true
}
if (!$allChecks) { $InstallService = $true }
if ($InstallService -and $Interactive) { throw 'The signed installation trial is automated only' }
$artifacts = Join-Path $root $(if ($PcServiceCheck) { 'target\game-pc-service' }
    elseif ($RemoteUpdater -and $Android) { 'target\025-remote-android' }
    elseif ($RemoteUpdater) { 'target\025-remote-updater' }
    elseif ($LauncherInstall) { 'target\025-install-flow' }
    elseif ($ProductServiceReview) { 'target\025-product-service' }
    elseif ($PcGameDayCheck) { 'target\025-pc-gameday' }
    elseif ($TransferControls) { 'target\025-transfer-controls' }
    elseif ($CacheRecovery -and $Android) { 'target\025-download-android' }
    elseif ($CacheRecovery) { 'target\025-recovery-wpf' }
    elseif ($GameDayRelease -or $ReplayHistory) { 'target\game-release' }
    elseif ($InstallService) { 'target\game-install-trial' } else { 'target\game-trial' })
$launcherPath = Join-Path $artifacts 'launcher.txt'
$old = @{ LINK_TEST_RELEASE_HISTORY = $env:LINK_TEST_RELEASE_HISTORY }
if ($ReplayHistory) { $env:LINK_TEST_RELEASE_HISTORY = (Resolve-Path -LiteralPath $ReplayHistory).Path }
foreach ($key in 'LINK_WPF_DIR','LINK_TEST_ARTIFACTS','LINK_TEST_PC_SERVICE','LINK_TEST_PRODUCT_SESSION','OPENSSL','CADDY','RestoreSources','DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE') {
    $old[$key] = [Environment]::GetEnvironmentVariable($key)
}
Push-Location $root
try {
    $env:LINK_TEST_PRODUCT_SESSION = $null
    # Use only packages already present on this machine, including in the staged WPF build.
    $env:RestoreSources = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { "$env:USERPROFILE\.nuget\packages" }
    $env:DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = '1'
    if (!$env:OPENSSL -and (Test-Path "$env:ProgramFiles\Git\usr\bin\openssl.exe")) {
        $env:OPENSSL = "$env:ProgramFiles\Git\usr\bin\openssl.exe"
    }
    if (!$env:CADDY -and (Test-Path "$root\target\caddy-2.11.9\caddy.exe")) {
        $env:CADDY = "$root\target\caddy-2.11.9\caddy.exe"
    }
    if (!$SkipBuild) {
        cargo build --locked --offline -p link-server
        if ($LASTEXITCODE) { throw 'Link Debug build failed' }
        if ($LauncherSnapshot) {
            # The adjacent launcher can be on a branch without Link. Reuse only the reviewed pilot.
            $stage = "$root\target\pilot-af8fcc4a"
            $env:LINK_WPF_DIR = "$stage\Build\Debug"
            if ((Get-FileHash -LiteralPath "$env:LINK_WPF_DIR\UneekorLauncher.dll").Hash -ne
                'D29960E9C7124597AFB33A63E8124DA4A4CCE793A258BB40DA969596A6C0C890') {
                throw 'Unexpected launcher snapshot'
            }
            python scripts/wpf-pilot/check_shared.py "$stage\UneekorLauncher\Link" --legacy
            if ($LASTEXITCODE) { throw 'Launcher snapshot/Agent pipe mismatch' }
        } else {
            $build = & "$root\scripts\wpf-pilot\Build.ps1" -Configuration Debug -GameUpdateTrial
            $env:LINK_WPF_DIR = Split-Path -Parent $build[-1].Path
        }
        if ($RemoteUpdater) {
            & "$PSScriptRoot\build-game-updater.ps1" -Artifacts $artifacts -Launcher $env:LINK_WPF_DIR
        }
        dotnet publish windows/Agent/UneekorLinkAgent.csproj -c Debug -p:GameUpdateTrial=true -p:NuGetAudit=false --artifacts-path $artifacts -o "$artifacts\publish"
        if ($LASTEXITCODE) { throw 'Trial Agent build failed' }
        $options = @()
        if ($LauncherInstall) {
            foreach ($version in '2026.7.21','2026.11.9') {
                dotnet build windows/VerifyLauncherUpdate/Fixture -c Release "-p:Version=$version" -o "$artifacts\$version" --artifacts-path $artifacts -p:NuGetAudit=false
                if ($LASTEXITCODE) { throw 'Inert PE build failed' }
            }
        }
        if ($RegisteredProductReview) {
            Build-ProductReviewSetup $artifacts
        } elseif ($ProductServiceReview) {
            dotnet build windows/GameInstaller/UneekorGameInstaller.csproj -c Debug -p:NuGetAudit=false --artifacts-path $artifacts
            if ($LASTEXITCODE) { throw 'Product review build failed' }
        }
        if (!$LauncherSnapshot) { $options += '-p:LauncherDownloads=true' }
        if ($InstallService) {
            $kit = & "$PSScriptRoot\verify-windows.ps1" -PcServiceKit:$PcServiceCheck -PassThru | Select-Object -Last 1
            $options += "-p:InstallTrialKit=$kit"
            if ($PcServiceCheck) { $options += '-p:PcServiceKit=true' }
        }
        dotnet build windows/VerifyWpf/VerifyWpf.csproj -c Debug -p:GameUpdateTrial=true -p:NuGetAudit=false --artifacts-path $artifacts @options
        if ($LASTEXITCODE) { throw 'Trial host build failed' }
        Set-Content -LiteralPath $launcherPath -Value $env:LINK_WPF_DIR -Encoding UTF8
    }
    $env:LINK_WPF_DIR = (Get-Content -LiteralPath $launcherPath -Raw -Encoding UTF8).Trim()
    $env:LINK_TEST_ARTIFACTS = $artifacts
    $modes = if ($PcServiceCheck) {
        $env:LINK_TEST_PC_SERVICE = 'register-restart-remove'
        '--game-install-service'
    } elseif ($InstallService) {
        if ($allChecks -or $SafetyChecks) {
            '--game-install-busy','--game-install-live','--game-install-unknown','--game-install-locked'
        }
        if ($allChecks -or $ReservationChecks) {
            '--game-install-manual','--game-install-paused','--game-install-exclusive'
        }
        if ($allChecks -or $DownloadChecks) {
            '--game-install-transfer','--game-install-cancel','--game-install-corrupt',
            '--game-install-tamper','--game-install-handoff','--game-install-restart','--game-install-disconnect'
        }
        if ($allChecks -or $DownloadChecks -or $PhoneChecks) { '--game-install-revoke' }
        if ($allChecks -or $PhoneChecks) { '--game-install-granted','--game-install-replace' }
        if ($allChecks) {
            '--game-install-reconnect','--game-install-pair',
            '--game-install-recorded','--game-install-exited','--game-install-saved'
        }
    }
        elseif ($LauncherInstall -eq 'update') { '--game-download-engine' }
        elseif ($LauncherInstall -eq 'setup') { '--game-download-setup' }
        elseif ($ProductServiceReview) { '--game-download-review' }
        elseif ($PcGameDayCheck) { '--game-download-registration' }
        elseif ($CacheRecovery) { '--game-download-cache' }
        elseif ($ReplayHistory) { '--game-download-replay' }
        elseif ($GameDayRelease) { '--game-download-release' }
        elseif ($Interactive) { '--game-update-console' } else { '--game-update' }
    $web = @()
    if ($TemporaryTask) { $web += '--remote-updater-task' }
    elseif ($RemoteUpdater -and $Android) { $web += '--remote-updater-android' }
    elseif ($RemoteUpdater) { $web += '--remote-updater' }
    elseif ($TransferControls) { $web += '--android-controls' }
    elseif ($Android) { $web += '--android' }
    if ($WebSnapshot) { $web += '--web-snapshot' }
    if ($PcServiceCheck) {
        $before = Get-Link025Baseline
        if ($before.LabService -or $before.LabPath) { throw 'Lab service or path already present' }
        $evidence = Join-Path $kit 'baseline.json'
        $before | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $evidence -Encoding UTF8
        Write-Host "PC service baseline: $evidence"
    }
    if ($RegisteredProductReview) {
        $session = @{}
        $evidence = New-Item -ItemType Directory -Path (Join-Path $artifacts ([guid]::NewGuid().ToString('N')))
        $before = Get-Link025Baseline
        $before | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath "$evidence\baseline.json" -Encoding UTF8
    }
    if ($TemporaryTask) {
        $inventory = Get-Link025ApprovalInventory
        if ($inventory.Tasks -or $inventory.Folders -or $inventory.Processes) { throw 'Existing trial must be reviewed first' }
        $evidence = New-Item -ItemType Directory -Path "$artifacts\approval-$([guid]::NewGuid().ToString('N'))"
        $inventory | ConvertTo-Json | Set-Content -LiteralPath "$evidence\before.json" -Encoding UTF8
        Write-Host "Temporary task inventory $evidence"
    }
    try {
        if ($RegisteredProductReview) { Start-ProductReviewSession $artifacts $session }
        foreach ($mode in $modes) {
            node scripts/smoke-account.mjs --shared-wpf $mode @web
            if ($LASTEXITCODE) { throw "GameDay trial failed ($mode)" }
        }
    } finally {
        if ($TemporaryTask) {
            $inventory = Get-Link025ApprovalInventory
            $inventory | ConvertTo-Json | Set-Content -LiteralPath "$evidence\after.json" -Encoding UTF8
            if ($inventory.Tasks -or $inventory.Folders -or $inventory.Processes) {
                throw "Check temporary task cleanup: $evidence"
            }
            Write-Host 'PASS no temporary tasks, protected directories or trial processes'
        }
        if ($RegisteredProductReview) {
            try { Stop-ProductReviewSession $session }
            finally {
                $after = Get-Link025Baseline
                $after | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath "$evidence\after.json" -Encoding UTF8
                if ((Get-Service -Name 'UneekorGameInstaller' -ErrorAction SilentlyContinue) -or
                    (Test-Path -LiteralPath "$env:ProgramFiles\UneekorGameInstaller") -or
                    ($before | ConvertTo-Json -Depth 4) -ne ($after | ConvertTo-Json -Depth 4)) {
                    throw "PC state changed. Inspect $evidence before retrying."
                }
                Write-Host "PASS: product service and directory absent, baseline matches $evidence"
            }
        }
        if ($PcServiceCheck) {
            $after = Get-Link025Baseline
            $after | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $kit 'after.json') -Encoding UTF8
            if (($before | ConvertTo-Json -Depth 4) -ne ($after | ConvertTo-Json -Depth 4)) {
                throw "PC state changed. Inspect baseline.json and after.json in $kit before any further test."
            }
            Write-Host 'PASS: lab service and folder absent, existing processes and registration test unchanged'
        }
    }
}
finally {
    Pop-Location
    foreach ($key in $old.Keys) { [Environment]::SetEnvironmentVariable($key, $old[$key]) }
}
