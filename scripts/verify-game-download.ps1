#requires -Version 5.1
# Only -DownloadGameDayRelease contacts the distribution server. No mode runs the installer.
[CmdletBinding(DefaultParameterSetName = 'Mock')]
param(
    [Parameter(Mandatory, ParameterSetName = 'GameDayRelease')]
    [string]$GameDayReleaseDirectory,
    [Parameter(Mandatory, ParameterSetName = 'Download')]
    [switch]$DownloadGameDayRelease,
    [Parameter(Mandatory, ParameterSetName = 'Cache')]
    [switch]$CheckGameDayCache,
    [Parameter(ParameterSetName = 'Cache')]
    [Parameter(ParameterSetName = 'GameDayRelease')]
    [Parameter(ParameterSetName = 'Download')]
    [string]$InstalledDirectory = 'C:\Uneekor\GameDay',
    [Parameter(ParameterSetName = 'Cache')]
    [Parameter(ParameterSetName = 'GameDayRelease')]
    [Parameter(ParameterSetName = 'Download')]
    [ValidatePattern('\A[0-9a-fA-F]{64}\z')]
    [string]$InstallerSha256,
    [Parameter(ParameterSetName = 'Cache')]
    [Parameter(ParameterSetName = 'GameDayRelease')]
    [Parameter(ParameterSetName = 'Download')]
    [ValidatePattern('\A[0-9a-fA-F]{64}\z')]
    [string]$NsisbinSha256
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Observations from the single release reviewed in docs/work/025-game-download.md.
# They identify the inspected bytes. Only the caller can supply independent publisher hashes.
$gameDay = @{
    Target = [version]'2026.11.9'
    InstallerHash = '9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39'
    NsisbinHash = '04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7'
    MainHash = 'C4875CB1084D6774084A17350E0CB4B5199D106FE9B0AB734B0578AFEFD9BB38'
    ShippingHash = '84287F8D47F8BD20BBA2B0BD16E7D87329A5239D8FD778E68F4C624333F28890'
    ForcedExitTargets = @('GameDay.exe', 'GameDay_BG.exe', 'G3_Main.exe',
        'G3_Main-Win64-Shipping.exe', 'G3_Main-Win64-DebugGame.exe', 'CrashReportClient.exe')
    FirewallRuleRequests = 4
}

function Get-UpdateFileCheck($path, $expectedHash, [long]$expectedSize, $inspectedHash = $null) {
    $check = [pscustomobject]@{ Status = 'file_missing'; Bytes = $null; Sha256 = $null }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $check }
    $file = Get-Item -LiteralPath $path
    $check.Bytes = $file.Length
    if ($check.Bytes -ne $expectedSize) {
        $check.Status = 'file_size_mismatch'
        return $check
    }
    # Report the observed digest even when we cannot verify it independently.
    $check.Sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    $check.Status = if ($inspectedHash -and $check.Sha256 -ne $inspectedHash) { 'file_corrupt' }
        elseif (!$expectedHash) { 'hash_unverified' }
        elseif ($check.Sha256 -ne $expectedHash) { 'file_corrupt' }
        else { 'matched' }
    return $check
}

function Open-GameDayRange($name, [long]$offset) {
    $request = [Net.HttpWebRequest]::Create("https://download.uneekor.com/dist/Uneekor/Gameday/$name")
    $request.AllowAutoRedirect = $false
    $request.Timeout = 30000
    $request.ReadWriteTimeout = 60000
    $request.AddRange($offset)
    return $request.GetResponse()
}

function Copy-UpdateRange($response, $output, [long]$size, $etag) {
    $offset = $output.Length
    # The pinned ETag prevents mixing revisions during resume. It cannot establish trust.
    if ([int]$response.StatusCode -ne 206 -or $response.Headers['ETag'] -cne $etag -or
        $response.Headers['Content-Range'] -cne "bytes $offset-$($size - 1)/$size" -or
        $response.ContentLength -ne ($size - $offset)) {
        throw 'Unexpected download range or revision'
    }
    $output.Position = $offset
    $stream = $response.GetResponseStream()
    $buffer = [byte[]]::new(1MB)
    $nextProgress = $offset
    try {
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            if ($output.Position + $read -gt $size) {
                $output.SetLength($offset)
                throw 'Oversized download'
            }
            $output.Write($buffer, 0, $read)
            if ($size -ge 1MB -and $output.Position -ge $nextProgress) {
                $percent = [math]::Floor(100.0 * $output.Position / $size)
                Write-Progress -Activity 'GameDay release download' -Status "$($output.Position) / $size bytes" -PercentComplete $percent
                $nextProgress = $output.Position + 32MB
            }
        }
        if ($output.Length -ne $size) { throw 'Incomplete download' }
    }
    finally {
        $stream.Dispose()
        if ($size -ge 1MB) { Write-Progress -Activity 'GameDay release download' -Completed }
    }
}

function Save-UpdateFile($path, [long]$size, $etag, [scriptblock]$openRange) {
    # Never replace a complete cache entry. The release report checks it again on every run.
    if ([IO.File]::Exists($path)) { return }
    $partial = "$path.part"
    if ([IO.File]::Exists($partial) -and ([IO.File]::GetAttributes($partial) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid partial file'
    }
    $output = [IO.File]::Open($partial, 'OpenOrCreate', 'Write', 'None')
    try {
        $offset = $output.Length
        if ($offset -gt $size) { throw 'Oversized partial file' }
        if ($offset -lt $size) {
            if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($path)).AvailableFreeSpace -lt ($size - $offset)) {
                throw 'Insufficient disk space'
            }
            Write-Verbose "Requesting bytes $offset-$($size - 1) of $size"
            $response = & $openRange $offset
            try { Copy-UpdateRange $response $output $size $etag }
            finally { $response.Dispose() }
        }
    }
    finally { $output.Dispose() }
    [IO.File]::Move($partial, $path)
}

function Get-GameDayBinary($path) {
    $binary = [pscustomobject]@{ Version = $null; Sha256 = $null }
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $binary }
    $info = (Get-Item -LiteralPath $path).VersionInfo
    if ($info.ProductName -cne 'Uneekor GameDay') { return $binary }
    # Match the three version components sent by the launcher. Ignore cached registry values.
    $version = $null
    $raw = if ($info.ProductVersion) { $info.ProductVersion } else { $info.FileVersion }
    if (![version]::TryParse($raw, [ref]$version) -or $version.Build -lt 0) { return $binary }
    $current = [version]$version.ToString(3)
    if ($current -gt [version]'0.0.0') { $binary.Version = $current }
    if ($current -eq $gameDay.Target) {
        $binary.Sha256 = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    }
    return $binary
}

function Get-GameDayInstallationStatus($main, $shipping) {
    if (!$main.Version -or !$shipping.Version) { return 'installation_unknown' }
    if ($main.Version -ne $shipping.Version) { return 'installation_inconsistent' }
    if ($main.Version -lt $gameDay.Target) { return 'older_version' }
    if ($main.Version -gt $gameDay.Target) { return 'newer_version' }
    # The bootstrap EXE is written first. Its version alone cannot confirm a finished update.
    if ($main.Sha256 -ne $gameDay.MainHash -or $shipping.Sha256 -ne $gameDay.ShippingHash) {
        return 'installed_file_mismatch'
    }
    return 'target_files_match'
}

function Get-GameDayRegistration {
    # Match LocalChecks.Installation in the signed-in user's 64-bit launcher. Never
    # follow a network path or interpret a service account's HKCU as this user's.
    $record = [pscustomobject]@{ State = 'missing'; Directory = $null }
    $hive = $key = $null
    try {
        $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')
        $key = $hive.OpenSubKey('Software\Uneekor\Software\GameDay', $false)
        if ($null -eq $key) { return $record }
        $record.State = 'unconfirmed'
        $value = $key.GetValue('Path')
        if ($value -isnot [string] -or $value -notmatch '^[a-zA-Z]:\\' -or
            [IO.DriveInfo]::new($value.Substring(0,3)).DriveType -ne 'Fixed') { return $record }
        $path = [IO.Path]::GetFullPath($value)
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { return $record }
        $record.Directory = if ($item.PSIsContainer) { $item.FullName } else { $item.DirectoryName }
        $record.State = 'registered'
    }
    catch { $record.State = 'unconfirmed' }
    finally {
        if ($null -ne $key) { $key.Dispose() }
        if ($null -ne $hive) { $hive.Dispose() }
    }
    return $record
}

function Get-GameDayUpdateCandidate($registration, $directory, $installation) {
    if ($registration.State -eq 'missing') { return 'user_registration_missing' }
    if ($registration.State -ne 'registered') { return 'user_registration_unknown' }
    if ([IO.Path]::GetFullPath($directory).TrimEnd('\') -ne $registration.Directory.TrimEnd('\')) {
        return 'user_registration_mismatch'
    }
    if ($installation -eq 'older_version') { return 'existing_update_candidate' }
    if ($installation -in 'newer_version','target_files_match') { return 'not_an_update' }
    return $installation
}

function Get-GameDayAssessment($installation, $installer, $sidecar, $level) {
    $review = [pscustomobject]@{
        Unattended = 'unverified'
        ForcedExitTargets = $null
        FirewallRuleRequests = $null
        Result = $null
    }
    # Only the pinned, signed installer has this reviewed NSIS MainSection.
    # These are requested actions, not a record of processes or rules changed on this PC.
    if ($installer -in 'matched', 'hash_unverified') {
        $review.Unattended = if ($level -ceq 'requireAdministrator') { 'pc_approval_required' }
            else { 'privileges_unknown' }
        $review.ForcedExitTargets = $gameDay.ForcedExitTargets
        $review.FirewallRuleRequests = $gameDay.FirewallRuleRequests
    }
    $review.Result = if ($installation -in 'newer_version', 'target_files_match') { 'not_an_update' }
        elseif ($installation -ne 'older_version') { $installation }
        elseif ($installer -notin 'matched', 'hash_unverified') { $installer }
        elseif ($sidecar -ne 'matched') { $sidecar }
        elseif ($installer -eq 'hash_unverified') { $installer }
        else { $review.Unattended }
    return $review
}

function Get-GameDayReleaseReport([bool]$explicitDirectory) {
    # Only this release was inspected. An alpha, setup or replacement EXE needs its own evidence.
    $targetVersion = $gameDay.Target
    $exeName = "GameDay_Update_$targetVersion.0.exe"
    $payloadName = [IO.Path]::ChangeExtension($exeName, '.nsisbin')
    $exeSize = 69864
    $payloadSize = 7681818592L
    if ($DownloadGameDayRelease -or $CheckGameDayCache) {
        $cache = Join-Path $PSScriptRoot '..\target\qa-025'
        $exe = Join-Path $cache "$exeName.bin"
        $payload = Join-Path $cache "$payloadName.bin"
        if ($DownloadGameDayRelease) {
            $null = [IO.Directory]::CreateDirectory($cache)
            Save-UpdateFile $exe $exeSize '"fbccf14bc65729504eb6c8edab1f4833"' {
                param($start) Open-GameDayRange $exeName $start
            }
        }
    } else {
        $exe = Join-Path $GameDayReleaseDirectory $exeName
        $payload = Join-Path $GameDayReleaseDirectory $payloadName
    }
    $registration = Get-GameDayRegistration
    if (!$explicitDirectory -and $registration.State -eq 'registered') {
        $InstalledDirectory = $registration.Directory
    }
    $main = Get-GameDayBinary (Join-Path $InstalledDirectory 'G3_Main.exe')
    $shipping = Get-GameDayBinary (Join-Path $InstalledDirectory 'Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe')
    $installation = Get-GameDayInstallationStatus $main $shipping
    $exeCheck = Get-UpdateFileCheck $exe $InstallerSha256 $exeSize $gameDay.InstallerHash
    $installer = $exeCheck.Status
    $signature = 'unchecked'
    $level = 'unknown'
    if ($installer -in 'matched', 'hash_unverified') {
        $file = Get-Item -LiteralPath $exe
        $info = $file.VersionInfo
        $signatureInfo = Get-AuthenticodeSignature -LiteralPath $exe
        $signature = $signatureInfo.Status.ToString()
        if ($signature -ne 'Valid' -or $signatureInfo.SignatureType -ne 'Authenticode' -or
            $signatureInfo.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'Uneekor, Inc') {
            $installer = 'source_unverified'
        } elseif ($info.ProductName -cne 'Uneekor GameDay' -or $info.FileDescription -cne 'Uneekor GameDay Update') {
            $installer = 'package_product_mismatch'
        } elseif ($info.ProductVersion -cne "$targetVersion.0" -or $info.FileVersion -cne "$targetVersion") {
            $installer = 'package_version_mismatch'
        } else {
            # This pinned NSIS stub embeds a UTF-8 manifest. Do not infer privileges from /S.
            $text = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($file.FullName))
            if ($text -cmatch '<requestedExecutionLevel\s+level="(\w+)"') {
                $level = $Matches[1]
            }
        }
    }
    if ($DownloadGameDayRelease -and $installer -in 'matched', 'hash_unverified') {
        Save-UpdateFile $payload $payloadSize '"059987b8f918f1529b24ddb323ab6998-147"' {
            param($start) Open-GameDayRange $payloadName $start
        }
    }
    $payloadCheck = Get-UpdateFileCheck $payload $NsisbinSha256 $payloadSize $gameDay.NsisbinHash
    $sidecar = $payloadCheck.Status
    $review = Get-GameDayAssessment $installation $installer $sidecar $level

    [pscustomobject]@{
        Channel = 'release'
        InstallType = 'update'
        UserRegistration = $registration.State
        UpdateCandidate = Get-GameDayUpdateCandidate $registration $InstalledDirectory $installation
        # This reviewed installer always requests task termination and firewall changes.
        # Neither matching hashes nor a valid user registration can enable it.
        RemoteInstallAllowed = $false
        InstalledVersion = $main.Version
        InstalledShippingVersion = $shipping.Version
        Installation = $installation
        TargetVersion = $targetVersion
        Installer = $installer
        InstallerBytes = $exeCheck.Bytes
        ObservedInstallerSha256 = $exeCheck.Sha256
        Authenticode = $signature
        RequestedExecutionLevel = $level
        Unattended = $review.Unattended
        ForcedExitTargets = $review.ForcedExitTargets
        FirewallRuleRequests = $review.FirewallRuleRequests
        Nsisbin = $sidecar
        NsisbinBytes = $payloadCheck.Bytes
        ObservedNsisbinSha256 = $payloadCheck.Sha256
        Result = $review.Result
    }
}

if ($PSCmdlet.ParameterSetName -ne 'Mock') {
    Get-GameDayReleaseReport ($PSBoundParameters.ContainsKey('InstalledDirectory'))
    return
}

# Fixed reference hashes for "Mock update 1.1.0 <filename>", independent of the staged files.
$releases = @{
    GameDay = [ordered]@{
        'GameDay_Update.nsisbin' = '9A564AD17CCE8A38748C9CB243237819CFE2ED9D192090D9F9AA4551BED4EB30'
        'GameDay_Update.exe' = 'C43DA69D09927C54C1EDD6A64103E658DEEB8BAC1CE9D10C5924A5D9E61D2155'
    }
    VIEW = @{
        'VIEW_Update.exe' = 'F2268ADFEFAE5247D701F8E94AAD2F1D0004A039D3B848A60B88398179D64AAD'
    }
}
$target = [version]'1.1.0'

function Invoke-MockInstaller($sample, $counts) {
    $counts.Attempts++
    switch ($sample.Launch) {
        'Approval' { return 'pc_approval_required' }
        'Canceled' { return 'canceled' }
        'Failed'   { return 'launch_failed' }
        'Started'  { $counts.Starts++ }
        default    { throw "Unexpected launch fixture: $($sample.Launch)" }
    }

    # Even a successful exit after a dialog does not prove unattended operation.
    if ($sample.Interactive) { return 'pc_interaction_required' }
    if ($null -eq $sample.ExitCode) { return 'exit_unknown' }
    if ($sample.ExitCode -eq 3010) { return 'reboot_required' }
    if ($sample.ExitCode -ne 0) { return 'install_failed' }
    if ($sample.AfterProduct -ne $sample.Product) { return 'installed_product_mismatch' }
    if ($null -eq $sample.After) { return 'version_unknown' }
    if ($sample.After -eq $sample.Before) { return 'unchanged' }
    if ($sample.After -ne $target) { return 'version_mismatch' }
    return 'completed'
}

function Invoke-MockUpdate($product, $directory, $sample, $counts) {
    if ($null -eq $sample.Before) { return 'installation_unknown' }
    if ($sample.Before -ge $target) { return 'not_an_update' }
    if (!$sample.Trusted) { return 'source_unverified' }
    if ($sample.Product -ne $product) { return 'package_product_mismatch' }
    if ($sample.Version -ne $target) { return 'package_version_mismatch' }

    # Match DownloadModel.Load: GameDay needs the sidecar with the same stem as the EXE.
    $exe = "${product}_Update.exe"
    $required = @($exe)
    if ($product -eq 'GameDay') {
        $required = @([IO.Path]::ChangeExtension($exe, '.nsisbin'), $exe)
    }
    foreach ($name in $required) {
        $path = Join-Path $directory $name
        $hash = if ($name -ne $sample.NoHash) { $releases[$product][$name] }
        $size = [Text.Encoding]::UTF8.GetByteCount("Mock update $target $name")
        $status = (Get-UpdateFileCheck $path $hash $size).Status
        if ($status -ne 'matched') { return $status }
    }
    Invoke-MockInstaller $sample $counts
}

function Test-UpdateCase($product, $rule, $expected, $expectedStarts, [hashtable]$changes = @{}) {
    $sample = @{
        Product = $product
        Version = $target
        Trusted = $true
        Missing = $null
        Corrupt = $null
        Truncated = $null
        NoHash = $null
        Before = [version]'1.0.0'
        Launch = 'Started'
        Interactive = $false
        ExitCode = 0
        AfterProduct = $product
        After = $target
    }
    foreach ($key in $changes.Keys) {
        if (!$sample.ContainsKey($key)) { throw "Unknown fixture field: $key" }
        $sample[$key] = $changes[$key]
    }

    $directory = Join-Path ([IO.Path]::GetTempPath()) ("link-025-" + [guid]::NewGuid())
    $null = New-Item -ItemType Directory -Path $directory
    try {
        foreach ($file in $releases[$product].Keys) {
            if ($file -eq $sample.Missing) { continue }
            $content = "Mock update $target $file"
            if ($file -eq $sample.Corrupt) { $content = $content.Replace('Mock', 'Bad!') }
            if ($file -eq $sample.Truncated) { $content = $content.Substring(1) }
            [IO.File]::WriteAllText((Join-Path $directory $file), $content)
        }

        $counts = @{ Attempts = 0; Starts = 0 }
        $actual = Invoke-MockUpdate $product $directory $sample $counts
        # R1 must reject a bad package before even attempting to start the installer.
        $expectedAttempts = if ($rule -eq 'R1') { 0 } else { 1 }
        $fileCase = @($sample.Missing, $sample.Corrupt, $sample.Truncated, $sample.NoHash) -join ''
        $label = "$rule $product $expected $fileCase".TrimEnd()
        if ($actual -cne $expected -or $counts.Attempts -ne $expectedAttempts -or $counts.Starts -ne $expectedStarts) {
            throw "$label expected attempts=$expectedAttempts starts=$expectedStarts, got $actual attempts=$($counts.Attempts) starts=$($counts.Starts)"
        }
        Write-Output "PASS $label attempts=$($counts.Attempts) starts=$($counts.Starts)"
    }
    finally {
        foreach ($file in $releases[$product].Keys) {
            [IO.File]::Delete((Join-Path $directory $file))
        }
        [IO.Directory]::Delete($directory)
    }
}

function Test-DownloadCase($case) {
    $path = Join-Path ([IO.Path]::GetTempPath()) ("link-025-" + [guid]::NewGuid() + '.bin')
    $partial = "$path.part"
    $expected = '123456789'
    $hash = '15E2B0D3C33891EBB0F1EF609EC419420C20E320CE94C65FBC8C3312448EB225'
    $prefix = switch ($case) {
        'fresh' { '' }
        'complete_partial' { $expected }
        'oversized' { $expected + '0' }
        default { '123' }
    }
    $open = {
        param($start)
        if ($start -ne $prefix.Length -or $start -ge $expected.Length) { throw 'Unexpected range request' }
        $response = [pscustomobject]@{
            StatusCode = 206
            Headers = @{ 'Content-Range' = "bytes $start-8/9"; ETag = '"v1"' }
            ContentLength = 9 - $start
            Body = $expected.Substring($start)
        }
        switch ($case) {
            'ignored_range' { $response.StatusCode = 200 }
            'other_revision' { $response.Headers.ETag = '"v2"' }
            'wrong_offset' { $response.Headers['Content-Range'] = 'bytes 2-8/9' }
            'wrong_total' { $response.Headers['Content-Range'] = 'bytes 3-8/10' }
            'wrong_length' { $response.ContentLength-- }
            'interrupted' { $response.Body = '45' }
            'extra_bytes' { $response.Body += '0' }
        }
        $response | Add-Member ScriptMethod GetResponseStream { [IO.MemoryStream]::new([Text.Encoding]::ASCII.GetBytes($this.Body)) }
        $response | Add-Member ScriptMethod Dispose {}
        return $response
    }
    try {
        if ($prefix) { [IO.File]::WriteAllText($partial, $prefix) }
        $failure = $null
        try { Save-UpdateFile $path 9 '"v1"' $open }
        catch { $failure = $_.Exception.Message }
        $expectedFailure = switch ($case) {
            'interrupted' { 'Incomplete download' }
            'extra_bytes' { 'Oversized download' }
            'oversized' { 'Oversized partial file' }
            { $_ -in 'fresh', 'resume', 'complete_partial' } { $null }
            default { 'Unexpected download range or revision' }
        }
        if ($failure -cne $expectedFailure) { throw "$case unexpected download result: $failure" }
        if ($failure) {
            if ($case -eq 'interrupted') { $prefix += '45' }
            if ([IO.File]::Exists($path) -or [IO.File]::ReadAllText($partial) -cne $prefix) {
                throw "$case damaged partial file or published incomplete data"
            }
        } else {
            Save-UpdateFile $path 9 '"v1"' { throw 'Unexpected repeat request' }
            $check = Get-UpdateFileCheck $path $null 9
            if ([IO.File]::Exists($partial) -or $check.Status -ne 'hash_unverified' -or $check.Sha256 -cne $hash) {
                throw "$case invalid cached download"
            }
        }
        Write-Output "PASS R1 GameDay download $case"
    }
    finally {
        [IO.File]::Delete($partial)
        [IO.File]::Delete($path)
    }
}

function Test-LargeDownloadRange {
    # Exercise the real last 64 KiB offset without creating a multi-gigabyte fixture.
    $output = [pscustomobject]@{ Length = 7681753056L; Position = 0L }
    $output | Add-Member ScriptMethod Write {
        param($bytes, $start, $count)
        $this.Position += $count
        $this.Length = $this.Position
    }
    $response = [pscustomobject]@{
        StatusCode = 206
        ContentLength = 65536
        Headers = @{ 'Content-Range' = 'bytes 7681753056-7681818591/7681818592'; ETag = '"v1"' }
    }
    $response | Add-Member ScriptMethod GetResponseStream { [IO.MemoryStream]::new([byte[]]::new(65536)) }
    Copy-UpdateRange $response $output 7681818592L '"v1"'
    if ($output.Length -ne 7681818592L) { throw 'Invalid 64-bit download position' }
    Write-Output 'PASS R1 GameDay download large_offset'
}

function Test-GameDayReferences {
    $path = Join-Path ([IO.Path]::GetTempPath()) ("link-025-" + [guid]::NewGuid() + '.bin')
    $known = '15E2B0D3C33891EBB0F1EF609EC419420C20E320CE94C65FBC8C3312448EB225'
    $other = '0' * 64
    try {
        [IO.File]::WriteAllText($path, '123456789')
        foreach ($case in @(
            @('local_only', $null, $known, 'hash_unverified'),
            @('local_changed', $null, $other, 'file_corrupt'),
            @('publisher_mismatch', $other, $known, 'file_corrupt'),
            @('different_release', $known, $other, 'file_corrupt'),
            @('both_match', $known.ToLowerInvariant(), $known, 'matched')
        )) {
            $name, $publisher, $inspected, $expected = $case
            $actual = Get-UpdateFileCheck $path $publisher 9 $inspected
            if ($actual.Status -cne $expected) { throw "$name got $($actual.Status)" }
            Write-Output "PASS R1 GameDay references $name"
        }
    }
    finally { [IO.File]::Delete($path) }
}

function Test-GameDayAssessment {
    foreach ($case in @(
        @('hash_unverified', 'hash_unverified', 'requireAdministrator', 'hash_unverified', 'pc_approval_required'),
        @('matched', 'hash_unverified', 'requireAdministrator', 'hash_unverified', 'pc_approval_required'),
        @('hash_unverified', 'matched', 'requireAdministrator', 'hash_unverified', 'pc_approval_required'),
        @('matched', 'matched', 'requireAdministrator', 'pc_approval_required', 'pc_approval_required'),
        @('matched', 'matched', 'unknown', 'privileges_unknown', 'privileges_unknown'),
        @('matched', 'file_corrupt', 'requireAdministrator', 'file_corrupt', 'pc_approval_required'),
        @('source_unverified', 'matched', 'unknown', 'source_unverified', 'unverified'),
        @('file_corrupt', 'matched', 'unknown', 'file_corrupt', 'unverified')
    )) {
        $exe, $payload, $level, $result, $unattended = $case
        $review = Get-GameDayAssessment older_version $exe $payload $level
        $label = "R2 GameDay review $exe $payload $level"
        if ($review.Result -cne $result -or $review.Unattended -cne $unattended) {
            throw "$label got $($review.Result) $($review.Unattended)"
        }
        if ($unattended -eq 'unverified') {
            if ($null -ne $review.ForcedExitTargets -or $null -ne $review.FirewallRuleRequests) {
                throw "$label reused an unrelated review"
            }
        } elseif ($review.ForcedExitTargets.Count -ne 6 -or $review.ForcedExitTargets -notcontains 'CrashReportClient.exe' -or
            $review.FirewallRuleRequests -ne 4) { throw "$label missing reviewed actions" }
        Write-Output "PASS $label"
    }
}

function Test-GameDayInstalledFiles {
    $old = @{ Version = [version]'2026.7.21' }
    $newer = @{ Version = [version]'2026.12.2' }
    $missing = @{ Version = $null }
    $main = @{ Version = $gameDay.Target; Sha256 = $gameDay.MainHash }
    $shipping = @{ Version = $gameDay.Target; Sha256 = $gameDay.ShippingHash }
    foreach ($case in @(
        @('before', $old, $old, 'older_version', 'pc_approval_required'),
        @('missing_main', $missing, $shipping, 'installation_unknown', 'installation_unknown'),
        @('missing_shipping', $main, $missing, 'installation_unknown', 'installation_unknown'),
        @('main_only', $main, $old, 'installation_inconsistent', 'installation_inconsistent'),
        @('shipping_only', $old, $shipping, 'installation_inconsistent', 'installation_inconsistent'),
        @('wrong_main', $shipping, $shipping, 'installed_file_mismatch', 'installed_file_mismatch'),
        @('wrong_shipping', $main, $main, 'installed_file_mismatch', 'installed_file_mismatch'),
        @('target', $main, $shipping, 'target_files_match', 'not_an_update'),
        @('newer', $newer, $newer, 'newer_version', 'not_an_update')
    )) {
        $name, $first, $second, $expected, $result = $case
        $status = Get-GameDayInstallationStatus $first $second
        $review = Get-GameDayAssessment $status matched matched requireAdministrator
        if ($status -cne $expected -or $review.Result -cne $result) {
            throw "$name got $status $($review.Result)"
        }
        Write-Output "PASS R3 GameDay installed $name"
    }
}

function Test-GameDayUpdateCandidate {
    $directory = Join-Path ([IO.Path]::GetTempPath()) 'GameDay'
    foreach ($case in @(
        @('missing', $null, 'older_version', 'user_registration_missing'),
        @('unconfirmed', $null, 'older_version', 'user_registration_unknown'),
        @('registered', "$directory-other", 'older_version', 'user_registration_mismatch'),
        @('registered', $directory, 'installation_inconsistent', 'installation_inconsistent'),
        @('registered', $directory, 'installation_unknown', 'installation_unknown'),
        @('registered', $directory, 'target_files_match', 'not_an_update'),
        @('registered', $directory, 'older_version', 'existing_update_candidate')
    )) {
        $state, $path, $installation, $expected = $case
        $candidate = Get-GameDayUpdateCandidate @{ State = $state; Directory = $path } $directory $installation
        if ($candidate -ne $expected) { throw "Unexpected update candidate $candidate" }
        Write-Output "PASS R1 GameDay registration $candidate"
    }
}

Test-GameDayUpdateCandidate
Test-GameDayReferences
Test-GameDayAssessment
Test-GameDayInstalledFiles
Test-LargeDownloadRange
foreach ($case in 'fresh', 'resume', 'complete_partial', 'interrupted', 'oversized', 'extra_bytes',
                  'ignored_range', 'other_revision', 'wrong_offset', 'wrong_total', 'wrong_length') {
    Test-DownloadCase $case
}

foreach ($product in 'GameDay', 'VIEW') {
    $other = if ($product -eq 'GameDay') { 'VIEW' } else { 'GameDay' }
    foreach ($file in $releases[$product].Keys) {
        Test-UpdateCase $product R1 file_missing 0 @{ Missing = $file }
        Test-UpdateCase $product R1 file_corrupt 0 @{ Corrupt = $file }
        Test-UpdateCase $product R1 file_size_mismatch 0 @{ Truncated = $file }
        Test-UpdateCase $product R1 hash_unverified 0 @{ NoHash = $file }
    }
    Test-UpdateCase $product R1 package_product_mismatch 0 @{ Product = $other }
    Test-UpdateCase $product R1 package_version_mismatch 0 @{ Version = [version]'1.2.0' }
    Test-UpdateCase $product R1 source_unverified 0 @{ Trusted = $false }
    Test-UpdateCase $product R1 installation_unknown 0 @{ Before = $null }
    Test-UpdateCase $product R1 not_an_update 0 @{ Before = $target }

    Test-UpdateCase $product R2 pc_approval_required 0 @{ Launch = 'Approval' }
    Test-UpdateCase $product R2 canceled 0 @{ Launch = 'Canceled' }
    Test-UpdateCase $product R2 launch_failed 0 @{ Launch = 'Failed' }
    Test-UpdateCase $product R2 pc_interaction_required 1 @{ Interactive = $true }

    Test-UpdateCase $product R3 completed 1
    Test-UpdateCase $product R3 unchanged 1 @{ After = [version]'1.0.0' }
    Test-UpdateCase $product R3 version_mismatch 1 @{ After = [version]'1.2.0' }
    Test-UpdateCase $product R3 version_unknown 1 @{ After = $null }
    Test-UpdateCase $product R3 installed_product_mismatch 1 @{ AfterProduct = $other }
    Test-UpdateCase $product R3 install_failed 1 @{ ExitCode = 1 }
    Test-UpdateCase $product R3 reboot_required 1 @{ ExitCode = 3010 }
    Test-UpdateCase $product R3 exit_unknown 1 @{ ExitCode = $null }
}
