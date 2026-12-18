param(
    [ValidateSet('Observe','Settings','Issue','Share','Cancel','Confirm','Ready','Exit','Home')]
    [string]$Action='Observe',
    [int]$ExpectedId=0,
    [string]$PcName
)
$ErrorActionPreference = 'Stop'
$expected = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..\..\uneekor-launcher\Build\Debug\UneekorLauncher.exe").Path
$apps = @(Get-Process -Name UneekorLauncher -ErrorAction SilentlyContinue)
if (!$apps.Count -and $Action -eq 'Observe') { Write-Output 'stopped'; return }
if ($apps.Count -ne 1 -or $apps[0].Path -ne $expected) { throw 'Check Debug process count or path' }
$app = $apps[0]
if ($ExpectedId -and $app.Id -ne $ExpectedId) { throw 'Debug launcher changed' }
if ($Action -eq 'Observe') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WindowState015 {
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
}
'@
    $handle=$app.MainWindowHandle
    $state = if (![WindowState015]::IsWindowVisible($handle)) {'tray'}
        elseif ([WindowState015]::IsIconic($handle)) {'minimized'}
        elseif ([WindowState015]::IsZoomed($handle)) {'maximized'} else {'normal'}
    Write-Output "$state $($app.Id)"
    return
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
$ae=[Windows.Automation.AutomationElement]
$desc=[Windows.Automation.TreeScope]::Descendants
function Get-LauncherDocument {
    $app.Refresh()
    if (!$app.MainWindowHandle.ToInt64()) { return }
    $main=$ae::FromHandle($app.MainWindowHandle)
    $condition=[Windows.Automation.PropertyCondition]::new($ae::ControlTypeProperty,[Windows.Automation.ControlType]::Document)
    $docs=@($main.FindAll($desc,$condition) | Where-Object {
        !$_.Current.IsOffscreen -and $_.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty) -cmatch '^http://localhost:3004/'
    })
    if ($docs.Count -eq 1) { return $docs[0] }
}
function Find-LauncherControl([string[]]$Labels,[string]$Type) {
    $end=[DateTime]::UtcNow.AddSeconds(18)
    do {
        $doc=Get-LauncherDocument
        if ($doc) {
            $items=@($doc.FindAll($desc,[Windows.Automation.Condition]::TrueCondition) | Where-Object {
                $_.Current.ControlType.ProgrammaticName -match "^ControlType\.($Type)$" -and
                $_.Current.Name -cin $Labels -and !$_.Current.IsOffscreen -and $_.Current.IsEnabled
            })
            if ($items.Count -eq 1) {return $items[0]}
            if ($items.Count -gt 1) {throw 'Ambiguous launcher control'}
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $end)
    throw "Missing launcher control $Type $($Labels[0])"
}
function Invoke-LauncherControl([string[]]$Labels,[string]$Type='Button') {
    $item=Find-LauncherControl $Labels $Type
    $item.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    Start-Sleep -Milliseconds 400
}
function Test-LinkSettings {
    $doc=Get-LauncherDocument
    return $doc -and $doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty) -cmatch '^http://localhost:3004/settings/link/?$'
}
function Find-LauncherMenu {
    # The button's accessible name is the signed-in owner's nickname, not its tooltip.
    $end=[DateTime]::UtcNow.AddSeconds(30)
    do {
        $doc=Get-LauncherDocument
        if ($doc -and $doc.GetCurrentPropertyValue([Windows.Automation.ValuePattern]::ValueProperty) -cmatch '^http://localhost:3004/home/?$') {
            $buttons=@($doc.FindAll($desc,[Windows.Automation.Condition]::TrueCondition) | Where-Object {
                $_.Current.ControlType -eq [Windows.Automation.ControlType]::Button -and
                $_.Current.ClassName.Contains('h-14 gap-2 pr-5 pl-3 title-small-medium') -and
                !$_.Current.IsOffscreen -and $_.Current.IsEnabled
            })
            if ($buttons.Count -eq 1) {return $buttons[0].GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)}
        }
        Start-Sleep -Milliseconds 300
    } while ([DateTime]::UtcNow -lt $end)
    throw 'Expected the signed-in home menu'
}
function Open-LauncherMenu {
    if (Test-LinkSettings) {Invoke-LauncherControl @('닫기','Close') 'Hyperlink'}
    $menu=Find-LauncherMenu
    $menu.Expand()
    Start-Sleep -Milliseconds 500
}
if ($Action -eq 'Home') {
    [void](Find-LauncherMenu)
    return
}
if ($Action -eq 'Exit') {
    if (!$ExpectedId) {throw 'Expected process ID required'}
    # An assertion can stop the control test while the QA window is minimized.
    if ((Get-LauncherDocument) -eq $null) {
        $window=$ae::FromHandle($app.MainWindowHandle).GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
        if ($window.Current.WindowVisualState -eq [Windows.Automation.WindowVisualState]::Minimized) {
            $window.SetWindowVisualState([Windows.Automation.WindowVisualState]::Normal)
            Start-Sleep -Milliseconds 500
        }
    }
    Open-LauncherMenu
    Invoke-LauncherControl @('런처 종료','Exit Launcher') 'MenuItem|Button'
    return
}
if ($Action -eq 'Settings' -and !(Test-LinkSettings)) {
    Open-LauncherMenu
    Invoke-LauncherControl @('설정','Settings') 'MenuItem|Hyperlink'
    Invoke-LauncherControl @('Uneekor Link') 'Hyperlink'
    [void](Find-LauncherControl @('QR 코드 만들기','Create QR code') 'Button')
}
if (!(Test-LinkSettings)) {throw 'Expected the Debug Link screen'}
switch ($Action) {
    'Issue' {
        if ($PcName -cnotmatch '^Link Debug 015( [a-f0-9]{8})?$') {throw 'Invalid PC name'}
        $edit=Find-LauncherControl @('PC 이름','PC name') 'Edit'
        if ($edit.Current.AutomationId -ne 'link-pc-name') { throw 'Expected PC name field' }
        $edit.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($PcName)
        Start-Sleep -Milliseconds 300
        Invoke-LauncherControl @('QR 코드 만들기','Create QR code')
        [void](Find-LauncherControl @('PC 등록용 QR 코드','Registration QR code') 'Image')
    }
    'Share' {
        if (!$ExpectedId -or $PcName -cnotmatch '^Link Debug 015 [a-f0-9]{8}$') {throw 'Expected the isolated PC'}
        [void](Find-LauncherControl @('QR 코드 만들기','Create QR code') 'Button')
        [void](Find-LauncherControl @($PcName) 'Text')
        Invoke-LauncherControl @('QR 코드 만들기','Create QR code')
        [void](Find-LauncherControl @('PC 등록용 QR 코드','Registration QR code') 'Image')
    }
    'Cancel' {
        [void](Find-LauncherControl @('PC 등록용 QR 코드','Registration QR code') 'Image')
        Invoke-LauncherControl @('취소','Cancel')
        [void](Find-LauncherControl @('QR 코드 만들기','Create QR code') 'Button')
    }
    'Confirm' {
        # Only the isolated flow has a unique PC name and a matched, frozen applicant.
        if (!$ExpectedId -or $PcName -cnotmatch '^Link Debug 015 [a-f0-9]{8}$' -or !$env:LINK_QA_APPLICANT) {throw 'Missing claim identity'}
        # The PC name is already visible on the QR screen before the next status poll.
        [void](Find-LauncherControl @('Owner로 등록','Register as Owner') 'Button')
        [void](Find-LauncherControl @($PcName) 'Text')
        $doc=Get-LauncherDocument
        $matchesApplicant=@($doc.FindAll($desc,[Windows.Automation.Condition]::TrueCondition) | Where-Object {
            $_.Current.Name -ceq $env:LINK_QA_APPLICANT -and !$_.Current.IsOffscreen
        })
        if ($matchesApplicant.Count -ne 1) {throw 'Unexpected applicant'}
        Invoke-LauncherControl @('Owner로 등록','Register as Owner')
    }
    'Ready' {
        [void](Find-LauncherControl @('PC 이름','PC name') 'Edit')
        [void](Find-LauncherControl @('QR 코드 만들기','Create QR code') 'Button')
    }
}
