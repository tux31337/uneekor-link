#nullable enable
using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;

namespace UneekorLauncher.Link;

// Linked only into the internal build. No environment switch, user profile or
// phone message can change the trust root, executable names or remote origin.
internal static class DemoLayout
{
    internal const string Key = @"Software\Uneekor\Link\Demo025";
    internal const string Origin = "https://54.180.163.150/shared/";
    internal static readonly string Home = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Uneekor Link Demo");
    internal static string Launcher => Path.Combine(Home, "Launcher", "UneekorLauncher.exe");
    internal static string Agent => Path.Combine(Home, "Agent", "UneekorLinkDemoAgent.exe");
    internal static readonly string Profile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Uneekor", "LinkDemo025");

    internal static string? ApprovedKey()
    {
        using var user = WindowsIdentity.GetCurrent();
        using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
        using var key = machine.OpenSubKey(Key);
        return key?.GetValue("Owner") as string == user.User!.Value &&
            key.GetValue("KeyHash") is string { Length: 64 } hash ? hash : null;
    }

    internal static bool InProcess(string path)
    {
        using var identity = WindowsIdentity.GetCurrent();
        return Environment.Is64BitProcess && Environment.UserInteractive &&
            !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) &&
            string.Equals(Environment.ProcessPath, path, StringComparison.OrdinalIgnoreCase) &&
            ApprovedKey() != null;
    }
}
