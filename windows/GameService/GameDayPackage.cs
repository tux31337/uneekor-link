#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Microsoft.Win32;

namespace UneekorLauncher.Link.GameUpdates;

// Only the explicitly approved internal 3.0.4 service contains these Setup pins.
// The same-version Update has different NSIS files and cannot be used here.
internal static class GameDayPackage
{
    internal const string Release = "gameday-release-setup-2026.11.9";
    internal const string Version = "2026.11.9";
    internal const string Image = "GameDay_Setup_2026.11.9.0.exe";
    internal const long ImageSize = 70_664, DataSize = 7_681_818_749;
    internal const string ImageHash = "0E63B6E8289077F0A2EF590E295206C3F12AC06D3DCB90947BEED0E7E057A494";
    internal const string DataHash = "653AF65919A3E39FA0C758C7A99C14E0EFBC0FE772C371292C030F29E23E0BAB";
    internal const string Game = @"C:\Uneekor\GameDay";
    internal const string Main = Game + @"\G3_Main.exe";
    internal const string Shipping = Game + @"\Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe";
    private const string Product = @"Software\Uneekor\Software\GameDay";
    private const string Removal = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor GameDay";
    internal static string Claim => Path.Combine(GameService.Root, "gameday-2026.11.9.claim");
    // Both the protected staging copy and the unpacked game must fit on C:.
    internal const long Required = ImageSize + DataSize + 7_786_596_573 + 2L * 1024 * 1024 * 1024;

    internal static bool Ready()
    {
        RefinePackage.Plain(@"C:\Uneekor");
        using var product = Registry.CurrentUser.OpenSubKey(Product);
        using var removal = Registry.CurrentUser.OpenSubKey(Removal);
        if (product != null || removal != null || Directory.EnumerateFileSystemEntries(@"C:\Uneekor", "GameDay").Any())
            return false;
        // This NSIS build tries to stop every process with these names, including unrelated crash reporters.
        foreach (var name in new[] { "GameDay", "GameDay_BG", "G3_Main", "G3_Main-Win64-Shipping",
                                     "G3_Main-Win64-DebugGame", "CrashReportClient" })
        {
            var running = Process.GetProcessesByName(name);
            foreach (var process in running) process.Dispose();
            if (running.Length != 0) return false;
        }
        return true;
    }

    private static bool Matches(string? value) => value is Version or Version + ".0";

    internal static bool Registered()
    {
        using var product = Registry.CurrentUser.OpenSubKey(Product);
        using var removal = Registry.CurrentUser.OpenSubKey(Removal);
        return Matches(product?.GetValue("Version") as string) &&
            string.Equals(product?.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string,
                Main, StringComparison.OrdinalIgnoreCase) &&
            Matches(removal?.GetValue("DisplayVersion") as string);
    }

    internal static bool Installed()
    {
        static bool Check(string path, string hash)
        {
            RefinePackage.Plain(path);
            using var file = File.OpenRead(path);
            var version = FileVersionInfo.GetVersionInfo(path);
            return version.ProductName == "Uneekor GameDay" && Matches(version.ProductVersion ?? version.FileVersion) &&
                Convert.ToHexString(SHA256.HashData(file)) == hash;
        }
        return Registered() && Check(Main, "C4875CB1084D6774084A17350E0CB4B5199D106FE9B0AB734B0578AFEFD9BB38") &&
            Check(Shipping, "84287F8D47F8BD20BBA2B0BD16E7D87329A5239D8FD778E68F4C624333F28890");
    }
}
