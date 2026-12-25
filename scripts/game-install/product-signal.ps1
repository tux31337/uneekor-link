#requires -Version 5.1
param([Parameter(Mandatory)][ValidateSet('inspect','stop','start')][string]$Action)
$ErrorActionPreference = 'Stop'
$id = [guid]::ParseExact($env:LINK_TEST_PRODUCT_SESSION, 'N').ToString('N')
$prefix = "Local\UneekorGameInstaller-$id"
if ($Action -ne 'inspect') {
    $ready = [Threading.EventWaitHandle]::OpenExisting("$prefix-ready")
    $signal = [Threading.EventWaitHandle]::OpenExisting("$prefix-$Action")
    try {
        [void]$signal.Set()
        if (!$ready.WaitOne(20000)) { throw 'Missing service response' }
    } finally { $signal.Dispose(); $ready.Dispose() }
}
$service = Get-CimInstance -ClassName Win32_Service -Filter "Name='UneekorGameInstaller'"
if ($service.StartName -ne 'NT SERVICE\UneekorGameInstaller' -or $service.StartMode -ne 'Manual' -or
    $service.PathName -ne ('"' + (Join-Path $env:ProgramFiles 'UneekorGameInstaller\UneekorGameInstaller.exe') + '"')) {
    throw 'Unexpected service configuration'
}
if ($Action -eq 'stop') {
    if ($service.State -ne 'Stopped') { throw 'Service did not stop' }
} elseif ($service.State -ne 'Running' -or $service.ProcessId -le 0) { throw 'Service unavailable' }
$service.ProcessId
