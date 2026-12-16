# Read only the registration image of the local Debug launcher. Keep the QR off the terminal.
$ErrorActionPreference = 'Stop'
try {
    if (![Console]::IsOutputRedirected) { throw 'Run from the controller test' }
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing
    $packages = $env:NUGET_PACKAGES
    if (!$packages) { $packages = Join-Path $env:USERPROFILE '.nuget\packages' }
    $reader = Join-Path $packages 'zxing.net\0.16.11\lib\net48\zxing.dll'
    [void][Reflection.Assembly]::LoadFrom($reader)

    $expected = Resolve-Path "$PSScriptRoot\..\..\..\uneekor-launcher\Build\Debug\UneekorLauncher.exe"
    $launcher = @(Get-Process -Name UneekorLauncher | Where-Object { $_.Path -eq $expected.Path })
    if ($launcher.Count -ne 1) { throw 'Expected one Debug launcher' }

    $ae = [Windows.Automation.AutomationElement]
    $byProcess = [Windows.Automation.PropertyCondition]::new($ae::ProcessIdProperty, $launcher[0].Id)
    $windows = $ae::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $byProcess)
    $descendants = [Windows.Automation.TreeScope]::Descendants
    $byImage = [Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty, [Windows.Automation.ControlType]::Image)
    $link = @($windows | Where-Object { $_.Current.Name -eq 'Uneekor Link' })
    if ($link.Count -eq 1) {
        $images = $link[0].FindAll($descendants, $byImage)
    } elseif ($link.Count -eq 0) {
        # WebView2 hosts other QR codes too, including the account login. Check the route and accessible name first.
        $main = @($windows | Where-Object { $_.Current.Name -eq 'Uneekor Launcher' -and !$_.Current.IsOffscreen })
        if ($main.Count -ne 1) { throw 'Expected one launcher window' }
        $byDocument = [Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty, [Windows.Automation.ControlType]::Document)
        $docs = @($main[0].FindAll($descendants, $byDocument) | Where-Object {
            !$_.Current.IsOffscreen -and $_.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty) -cin @(
                'http://localhost:3004/settings/link/', 'http://localhost:3004/settings/link'
            )
        })
        if ($docs.Count -ne 1) { throw 'Expected the local Link settings page' }
        $labels = @('Registration QR code', 'PC 등록용 QR 코드', 'PC 登録用 QR コード', '电脑注册二维码',
                    'QR-Code zur Registrierung', 'Código QR de registro', "Code QR d’enregistrement")
        $images = @($docs[0].FindAll($descendants, $byImage) | Where-Object { $_.Current.Name -cin $labels })
    } else {
        throw 'Ambiguous Link windows'
    }
    if ($images.Count -ne 1 -or $images[0].Current.IsOffscreen) { throw 'Missing registration image' }
    $box = $images[0].Current.BoundingRectangle
    $size = [int]$box.Width
    if ($size -lt 180 -or $size -gt 900 -or [Math]::Abs($size - $box.Height) -gt 1) { throw 'Unexpected bounds' }
    if ($link.Count -eq 0) {
        if (!$docs[0].Current.BoundingRectangle.Contains($box)) { throw 'Clipped registration image' }
        $center = [Windows.Point]::new($box.Left + $box.Width / 2, $box.Top + $box.Height / 2)
        if (![Windows.Automation.Automation]::Compare($images[0], $ae::FromPoint($center))) { throw 'Covered registration image' }
    }

    $bitmap = [Drawing.Bitmap]::new($size, $size)
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        try { $graphics.CopyFromScreen([int]$box.Left, [int]$box.Top, 0, 0, $bitmap.Size) }
        finally { $graphics.Dispose() }

        $code = [ZXing.BarcodeReader]::new().Decode($bitmap)
        if ($code.Text -cnotmatch '\Auneekor-link:register:v1:[a-f0-9]{64}\z') { throw 'Invalid registration' }
        [Console]::WriteLine($code.Text)
    } finally { $bitmap.Dispose() }
} catch {
    [Console]::Error.WriteLine('Could not read the Debug launcher registration QR.')
    exit 1
}
