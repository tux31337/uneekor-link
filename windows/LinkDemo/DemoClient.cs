#nullable enable
using System;
using System.Diagnostics;
using System.IO;

namespace UneekorLauncher.Link;

// Replaces the production consent reader only in the two demo clients.
internal static class ViewSetupConsent
{
    internal static bool Desktop => DemoLayout.InProcess(DemoLayout.Launcher);
    internal static bool Enabled => Desktop || DemoLayout.InProcess(DemoLayout.Agent);

    internal static void StartAgent()
    {
        if (!Desktop) throw new UnauthorizedAccessException();
        using var agent = Process.Start(new ProcessStartInfo(DemoLayout.Agent, $"--launcher {Environment.ProcessId}") {
            WorkingDirectory = Path.GetDirectoryName(DemoLayout.Agent)!, UseShellExecute = false
        }) ?? throw new InvalidOperationException();
        if (agent.WaitForExit(800)) throw new InvalidOperationException();
    }

    internal static Process Parent(string[] args)
    {
        if (!DemoLayout.InProcess(DemoLayout.Agent) || args is not ["--launcher", var value] ||
            !int.TryParse(value, out int pid)) throw new UnauthorizedAccessException();
        var process = Process.GetProcessById(pid);
        using var self = Process.GetCurrentProcess();
        if (process.SessionId != self.SessionId || !string.Equals(process.MainModule?.FileName,
            DemoLayout.Launcher, StringComparison.OrdinalIgnoreCase)) throw new UnauthorizedAccessException();
        return process;
    }
}
