# The invitation stays on the Windows profile which requested it.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Reader,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{32}$')][string]$Label,
    [Parameter(Mandatory)][System.Diagnostics.Process]$Tunnel
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,System.Net.Http,System.Security
[System.Windows.Forms.Application]::EnableVisualStyles()

function Submit-ReaderPassword([string]$Password) {
    if ($Tunnel.HasExited) { throw 'SSH stopped' }
    $owner = Get-NetTCPConnection -State Listen -LocalPort 18790 -LocalAddress 127.0.0.1 -ErrorAction Stop
    if ($owner.OwningProcess -ne $Tunnel.Id) { throw 'Tunnel changed' }
    $file = Join-Path $env:LOCALAPPDATA "UneekorLink\Admin\reader-$Label.dpapi"
    $code = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($file), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    if ($code.Length -ne 32) { throw 'Invalid invitation' }
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.BaseAddress = [uri]'http://127.0.0.1:18790/'
    $client.Timeout = [timespan]::FromSeconds(12)
    $payload = @{name=$Reader; invitation=[BitConverter]::ToString($code).Replace('-','').ToLowerInvariant(); password=$Password}
    $content = [Net.Http.StringContent]::new(($payload | ConvertTo-Json -Compress), [Text.Encoding]::UTF8, 'application/json')
    try {
        $response = $client.PostAsync('login', $content).GetAwaiter().GetResult()
        if (!$response.IsSuccessStatusCode) { return [int]$response.StatusCode }
        # The browser starts a separate session. Never put a token in a URL or on the clipboard.
        $result = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        $client.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('LinkAdmin', $result.session)
        try {
            $logout = $client.PostAsync('logout', $null).GetAwaiter().GetResult()
            $logout.Dispose()
        } catch { } # The next browser login also invalidates this session.
        return 200
    } finally {
        if ($response) { $response.Dispose() }
        $content.Dispose()
        $client.Dispose()
    }
}

$form = [Windows.Forms.Form]::new()
$form.Text = 'Uneekor Link · 서울 개발'
$form.ClientSize = [Drawing.Size]::new(460,450)
$form.AutoScaleMode = 'Dpi'
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.BackColor = [Drawing.Color]::White
$form.Font = [Drawing.Font]::new('Malgun Gothic',10)
function Add-SetupField($Type, $Top, $Height, $Text) {
    $control = New-Object "System.Windows.Forms.$Type"
    $control.SetBounds(28,$Top,404,$Height)
    $control.Text = $Text
    if ($Type -eq 'TextBox') {
        $control.MaxLength = 256
        $control.UseSystemPasswordChar = $true
    }
    $form.Controls.Add($control)
    return $control
}
$title = Add-SetupField Label 20 43 '관리자 비밀번호 설정'
$title.Font = [Drawing.Font]::new('Malgun Gothic',16,[Drawing.FontStyle]::Bold)
$account = Add-SetupField Label 70 28 "아이디   $Reader"
$hint = Add-SetupField Label 100 30 '초대 코드는 자동으로 입력됩니다.'
$hint.ForeColor = [Drawing.Color]::FromArgb(0,108,100)
$firstLabel = Add-SetupField Label 145 27 '새 비밀번호 (12~128자)'
$first = Add-SetupField TextBox 173 32 ''
$repeatLabel = Add-SetupField Label 218 27 '비밀번호 확인'
$repeat = Add-SetupField TextBox 246 32 ''
$showPassword = Add-SetupField CheckBox 283 30 '입력한 비밀번호 표시'
$showPassword.Add_CheckedChanged({
    $first.UseSystemPasswordChar = !$showPassword.Checked
    $repeat.UseSystemPasswordChar = !$showPassword.Checked
})
$form.Add_Deactivate({ $showPassword.Checked = $false })
$message = Add-SetupField Label 324 48 ''
$message.ForeColor = [Drawing.Color]::FromArgb(166,48,31)
$submit = Add-SetupField Button 378 45 '설정하고 로그인 화면 열기'
$submit.BackColor = [Drawing.Color]::FromArgb(0,108,100)
$submit.ForeColor = [Drawing.Color]::White
$submit.FlatStyle = 'Flat'
$form.AcceptButton = $submit
$form.Add_Shown({ $form.Activate(); [void]$first.Focus() })
$submit.Add_Click({
    $length = [regex]::Replace($first.Text, '[\uD800-\uDBFF][\uDC00-\uDFFF]', 'x').Length
    if ($length -lt 12 -or $length -gt 128 -or !$first.Text.Trim()) {
        $message.Text = '비밀번호를 12~128자로 입력하세요.'
        return
    }
    if (![string]::Equals($first.Text, $repeat.Text, [StringComparison]::Ordinal)) {
        $message.Text = '비밀번호가 일치하지 않습니다.'
        return
    }
    $submit.Enabled = $false
    $showPassword.Checked = $false
    $message.Text = '설정 중입니다…'
    $form.Refresh()
    try {
        $status = Submit-ReaderPassword $first.Text
        if ($status -eq 200) {
            $form.DialogResult = 'OK'
        } elseif ($status -eq 401) {
            $message.Text = '초대가 만료되었거나 이미 사용됐습니다. 이미 설정했다면 일반 로그인을 이용하세요.'
        } else {
            $message.Text = '설정이 지연되고 있습니다. 잠시 뒤 다시 시도하세요.'
        }
    } catch {
        $message.Text = '연결을 확인하세요. 요청한 뒤 끊겼다면 새 비밀번호로 일반 로그인을 먼저 시도하세요.'
    } finally {
        $first.Clear()
        $repeat.Clear()
        $submit.Enabled = $true
    }
})
try { $form.ShowDialog() -eq [Windows.Forms.DialogResult]::OK }
finally { $form.Dispose() }
