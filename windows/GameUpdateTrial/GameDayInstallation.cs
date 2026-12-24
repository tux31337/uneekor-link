#nullable enable
using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Security;

namespace UneekorLauncher.Link.GameUpdates;

// Read in the signed-in launcher, never under the service account. This is a
// local eligibility snapshot, not a trusted install destination for a service.
internal sealed record GameDayInstallation(string? Directory, Version? Version, string? Error,
    int Revision = 0, string? RegisteredVersion = null)
{
    internal static GameDayInstallation Read(string registryKey)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(registryKey, writable: false);
            return Inspect(key?.GetValue("Path")) with { RegisteredVersion = key?.GetValue("Version") as string };
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or SecurityException or ArgumentException)
        {
            return new(null, null, "check_failed");
        }
    }

    internal static GameDayInstallation Inspect(object? registered)
    {
        if (registered is null or "") return new(null, null, "not_installed");
        try
        {
            if (registered is not string path || path.Length < 3 || !char.IsAsciiLetter(path[0]) ||
                path[1] != ':' || path[2] != '\\' || path.AsSpan(2).Contains(':') ||
                new DriveInfo(path[..3]).DriveType != DriveType.Fixed)
                return new(null, null, "check_failed");
            var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            var attributes = PlainPath(full);
            if (!attributes.HasFlag(FileAttributes.Directory) &&
                !Path.GetFileName(full).Equals("G3_Main.exe", StringComparison.OrdinalIgnoreCase))
                return new(null, null, "check_failed");
            var directory = attributes.HasFlag(FileAttributes.Directory) ? full : Path.GetDirectoryName(full)!;
            Version? ReadVersion(string name)
            {
                var file = Path.Combine(directory, name);
                if (PlainPath(file).HasFlag(FileAttributes.Directory)) return null;
                var info = FileVersionInfo.GetVersionInfo(file);
                return ReleaseVersion(info.ProductName, info.ProductVersion ?? info.FileVersion);
            }
            var main = ReadVersion("G3_Main.exe");
            var shipping = ReadVersion(@"Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe");
            return Compare(directory, main, shipping);
        }
        catch (Exception e) when (e is IOException or ArgumentException or NotSupportedException or
            UnauthorizedAccessException or SecurityException or System.ComponentModel.Win32Exception)
        {
            return new(null, null, "check_failed");
        }
    }

    private static FileAttributes PlainPath(string full)
    {
        // Check parents first so a junction cannot redirect the metadata read to a share.
        var current = full[..3];
        var attributes = FileAttributes.Directory;
        foreach (var name in full[3..].Split('\\', StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, name);
            attributes = File.GetAttributes(current);
            if (attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Unexpected link");
        }
        return attributes;
    }

    internal static Version? ReleaseVersion(string? product, string? value) =>
        product == "Uneekor GameDay" && System.Version.TryParse(value, out var v) &&
        v.Build >= 0 && v.Major > 0 ? v : null;

    // Require the same file revision, then compare three components like the launcher.
    internal static GameDayInstallation Compare(string directory, Version? main, Version? shipping) =>
        main is { Build: >= 0 } && shipping != null && main.Major == shipping.Major &&
        main.Minor == shipping.Minor && main.Build == shipping.Build &&
        Math.Max(0, main.Revision) == Math.Max(0, shipping.Revision)
            ? new(directory, new(main.Major, main.Minor, main.Build), null, Math.Max(0, main.Revision))
            : new(null, null, "check_failed");

    internal string? CheckUpdate(Version target) =>
        Error ?? (Version == null || Directory == null ? "check_failed" : Version >= target ? "release_changed" : null);

    // The service cannot attest what the signed-in launcher's HKCU resolves to.
    // This observation alone never establishes a successful installer exit.
    internal string? Confirm(Version target, object? registeredVersion, Version? recognized, string? priorDirectory)
    {
        if (Error != null) return Error;
        if (Version != target || Revision != 0 || Directory == null) return "installed_files";
        if (priorDirectory != null && !string.Equals(priorDirectory, Directory, StringComparison.OrdinalIgnoreCase))
            return "user_registration";
        if (registeredVersion is not string value || !System.Version.TryParse(value, out var registry) ||
            registry.Build < 0 || registry.Revision > 0 || new Version(registry.Major, registry.Minor, registry.Build) != target ||
            recognized != target) return "user_registration";
        return null;
    }

    public override string ToString() => nameof(GameDayInstallation);
}
