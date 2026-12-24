#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Link;

// Only the local Debug configuration uses this entry point. No WPF window,
// single-instance mutex or Agent lease may be opened before selecting the host.
internal static class DebugGameStartup
{
    internal static string? ApprovedLauncher(string directory)
    {
        if (!File.Exists(GameService.Receipt) || GameService.RunningPid() <= 0) return null;
        using var user = WindowsIdentity.GetCurrent();
        if (new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator)) return null;
        string sibling = Path.GetFullPath(@"..\GameService025\UneekorLauncher.exe", directory);
        if (string.Equals(sibling, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)) return null;
        try
        {
            var saved = GameService.Registration.Read();
            // Never launch a path obtained from a receipt. Only the fixed, previously
            // approved sibling can reuse the existing service's owner and image pins.
            if (saved.ServiceHash != GameServicePin.Sha256 ||
                !string.Equals(saved.Launcher, sibling, StringComparison.OrdinalIgnoreCase)) return null;
            saved.Verify(user.User!, sibling);
            var agent = Path.Combine(Path.GetDirectoryName(sibling)!, "LinkAgent", "UneekorLinkAgent.exe");
            RefinePackage.Plain(agent);
            RefinePackage.Plain(Path.ChangeExtension(agent, ".dll"));
            return sibling;
        }
        catch (Exception error)
        {
            Debug.WriteLine($"[Link] Existing approval unavailable ({error.GetType().Name}).");
            return null;
        }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Length == 0 && ApprovedLauncher(AppContext.BaseDirectory) is string approved)
        {
            Debug.WriteLine($"[Link] Reusing registered launcher {approved}");
            try
            {
                using var child = Process.Start(new ProcessStartInfo(approved) {
                    UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(approved)!
                });
                if (child != null) return;
            }
            catch (Exception error)
            {
                Debug.WriteLine($"[Link] Approved launcher could not start ({error.GetType().Name}).");
            }
        }

        // New PCs and a registration for this exact Debug executable use the real
        // WPF startup, consent flow, companion Agent and service client directly.
        App.Main();
    }
}
