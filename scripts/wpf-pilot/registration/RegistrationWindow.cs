#if DEBUG
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Win32;
using Serilog;

namespace UneekorLauncher.Views;

// This partial class is added only to the isolated -RegistrationTrial copy.
public partial class MainWindow
{
    private const string RegistrationTitle = "Uneekor Launcher · 로컬 서비스 등록 테스트";
    private readonly RegistrationFlow registration = new();

    protected override async void OnContentRendered(EventArgs e)
    {
        base.OnContentRendered(e);
        if (!IsVisible || WindowState == WindowState.Minimized || Environment.GetCommandLineArgs().Length != 1)
            return;
        try
        {
            var outcome = await registration.CheckAsync(
                () => RegistrationFlow.Read(MatchesRegistration), ConfirmRegistration, RegisterTestAsync);
            Log.Information("Launcher registration test {Outcome}", outcome);
            var message = outcome switch
            {
                RegistrationFlow.Outcome.Installed => "테스트 서비스 등록을 확인했습니다. 다음 실행부터 등록을 묻지 않습니다.\n제거하려면 Windows 설정의 설치된 앱에서 Uneekor Launcher Registration Test를 선택하세요.",
                RegistrationFlow.Outcome.Conflict => "같은 이름의 다른 서비스가 있어 등록하지 않았습니다.",
                RegistrationFlow.Outcome.Failed => "테스트 서비스 등록을 확인하지 못했습니다. 자동으로 재시도하지 않습니다.",
                _ => null
            };
            if (message != null && IsVisible) MessageBox.Show(this, message, RegistrationTitle);
        }
        catch (Exception error)
        {
            Log.Error(error, "Launcher registration test failed");
            if (IsVisible) MessageBox.Show(this, "서비스 확인 또는 등록에 실패했습니다. 런처는 계속 사용할 수 있습니다.", RegistrationTitle);
        }
    }

    private bool ConfirmRegistration() =>
        IsVisible && WindowState != WindowState.Minimized &&
        MessageBox.Show(this,
            "이 PC에 로컬 테스트용 Windows 서비스를 등록할까요?\n\n" +
            "Uneekor Launcher Registration Test\n" +
            "수동 시작 · 자동 실행 없음 · 게임 설치 기능 없음\n\n" +
            "예를 누르면 Windows 관리자 승인을 요청합니다. 아니요를 누르면 등록 없이 런처를 사용합니다.",
            RegistrationTitle, MessageBoxButton.YesNo, MessageBoxImage.Question,
            MessageBoxResult.No) == MessageBoxResult.Yes;

    private static bool MatchesRegistration()
    {
        const string name = RegistrationFlow.Service;
        using var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + name);
        var file = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), name, "RegistrationTest.exe");
        if (!string.Equals(key?.GetValue("ImagePath") as string, "\"" + file + "\"", StringComparison.OrdinalIgnoreCase)
            || !string.Equals(key.GetValue("ObjectName") as string, @"NT AUTHORITY\LocalService", StringComparison.OrdinalIgnoreCase)
            || key.GetValue("Start") is not 3 || !File.Exists(file)) return false;
        using var stream = File.OpenRead(file);
        return Convert.ToHexString(SHA256.HashData(stream)) == "__SERVICE_HASH__";
    }

    private static async Task<int> RegisterTestAsync()
    {
        var setup = Path.Combine(AppContext.BaseDirectory, "RegistrationTestSetup.exe");
        using var source = File.Open(setup, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (Convert.ToHexString(await SHA256.HashDataAsync(source)) != "__SETUP_HASH__")
            throw new InvalidDataException("Registration test installer does not match this build.");
        using var process = Process.Start(new ProcessStartInfo(setup, "/SILENT /NORESTART")
        {
            UseShellExecute = true,
            Verb = "runas"
        }) ?? throw new InvalidOperationException("Registration setup did not start.");
        await process.WaitForExitAsync();
        return process.ExitCode;
    }
}
#endif
