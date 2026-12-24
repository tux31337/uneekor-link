#nullable enable
using System;
using System.IO;
using System.Security;
using System.Security.Principal;
using Microsoft.Win32;

namespace UneekorLauncher.Link;

// The elevated installer records only the consenting SID. Never read an
// executable path, a command or credentials from the consent marker.
internal static class ViewSetupConsent
{
    internal static readonly string Launcher = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Uneekor", "Launcher", "UneekorLauncher.exe");

    private static bool Read()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64);
            using var key = machine.OpenSubKey(@"Software\Uneekor\Link\ViewSetup");
            return key?.GetValue("Owner", null, RegistryValueOptions.DoNotExpandEnvironmentNames) is string owner &&
                owner == identity.User?.Value && File.Exists(Launcher);
        }
        catch (Exception error) when (error is IOException or SecurityException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    // Both ends select their peer when they open the pipe. Restart after a
    // local setup change without modifying the user's existing Agent profile.
    private static readonly bool Installed = Read();
    private static string? Review => Environment.GetEnvironmentVariable("UNEEKOR_LINK_VIEW_SETUP");
    internal static bool Enabled => Review == "1" || (Review == null && Installed);
    internal static bool Desktop => Installed && Enabled &&
        string.Equals(Environment.ProcessPath, Launcher, StringComparison.OrdinalIgnoreCase);

    internal static string Resolve(string original) => Select(original, Installed && Enabled,
        Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") != null, Review == "1");

    internal static string Select(string original, bool consent, bool customProfile, bool review) =>
        consent && (!customProfile || review) &&
        string.Equals(Path.GetFileName(original), "UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase)
            ? Launcher : original;
}
