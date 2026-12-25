#nullable enable
using System;
using System.IO;
using System.Linq;
using Microsoft.Win32;

namespace UneekorLauncher.Link.GameUpdates;

// The 2.4.3 Setup and Update have different signed executables and uninstallers.
// Only a separately registered Setup task may use this full-file inventory.
internal static class RefineSetupPackage
{
    internal const string Basic = "refine-release-setup-2.4.3";
    internal const string Plus = "refine_plus-release-setup-2.4.3";
    internal const string Version = "2.4.3";
    internal const string Image = "REFINE+_Setup_2.4.3.0.exe";
    internal const string Url = "https://download.uneekor.com/dist/Uneekor/REFINE%2B/REFINE%2B_Setup_2.4.3.0.exe";
    internal const long ImageSize = 300_184, DataSize = 16_571_794_300;
    internal const string ImageHash = "F0DAED2E6FEB4F5AFE5CC82F60401A00FB316CC0F8A5B28F5D7077C8A181764D";
    internal const string DataHash = "576F0B28B16FA8AFE7EA7295E29B8C0BFBB552E09243DE761152DCB8A8C8F15A";
    internal const long Required = ImageSize + DataSize + 19_110_024_317 + 2L * 1024 * 1024 * 1024;
    private const string Removal = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor REFINE+";

    internal static bool Ready() => Blocked() == null;

    internal static string? Blocked()
    {
        RefinePackage.Plain(@"C:\Uneekor");
        using var product = Registry.CurrentUser.OpenSubKey(RefinePackage.RegistryPath);
        using var removal = Registry.CurrentUser.OpenSubKey(Removal);
        // A legacy REFINE installation lives in a different directory. Never
        // overwrite a partial REFINE+ tree or treat an existing install as missing.
        if (product != null || removal != null || Directory.EnumerateFileSystemEntries(@"C:\Uneekor", "REFINE+").Any())
            return "install_conflict";
        return RefinePackage.Busy() ? "software_running" : null;
    }

    internal static bool Installed()
    {
        using var removal = Registry.CurrentUser.OpenSubKey(Removal);
        return RefinePackage.Registered(true) &&
            RefinePackage.MatchesVersion(removal?.GetValue("DisplayVersion") as string, true) &&
            RefinePackage.Installed(true, RefinePackage.Observed.RunHash);
    }
}
