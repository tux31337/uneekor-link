#nullable enable
using Microsoft.Win32;
using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Threading;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Software.Updates;

internal interface IGameDayValues
{
    string Read(string name);
    void SetVersion(string value);
}

// The caller opens both existing HKCU keys with query/set access, without
// creating registrations. Never obtain a key name or a path from Link.
internal sealed class GameDayValues(RegistryKey key, bool removal) : IGameDayValues, IDisposable
{
    internal static GameDayValues Open(RegistryKey user, string name, bool removal) => new(
        user.OpenSubKey(name, RegistryKeyPermissionCheck.ReadWriteSubTree,
            RegistryRights.QueryValues | RegistryRights.SetValue) ?? throw new UpdateBlocked("not_installed"), removal);

    public void Dispose() => key.Dispose();

    public string Read(string name)
    {
        if (key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) is not string text ||
            key.GetValueKind(name) != RegistryValueKind.String) throw new UpdateBlocked("user_registration");
        return text;
    }

    public void SetVersion(string value)
    {
        key.SetValue(removal ? "DisplayVersion" : "Version", value, RegistryValueKind.String);
        key.Flush();
    }
}

internal sealed class GameDayProduct(string root, IGameDayValues software, IGameDayValues uninstall,
    Func<Version?> recognized) : IInstalledProduct, IDisposable
{
    internal const string ProductKey = @"Software\Uneekor\Software\GameDay";
    internal const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor GameDay";
    internal const string Shipping = @"Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe";
    public string Root => root;

    internal static GameDayProduct Open(RegistryKey user, Func<Version?> recognized)
    {
        var software = GameDayValues.Open(user, ProductKey, false);
        GameDayValues? removal = null;
        try
        {
            // Do not require a consistent pair of executables until an
            // interrupted job at this registered location has been recovered.
            string path = software.Read("Path");
            if (!Path.IsPathFullyQualified(path) ||
                !string.Equals(Path.GetFileName(path), "G3_Main.exe", StringComparison.OrdinalIgnoreCase))
                throw new UpdateBlocked("user_registration");
            removal = GameDayValues.Open(user, UninstallKey, true);
            var product = new GameDayProduct(Path.GetDirectoryName(path)!, software, removal, recognized);
            product.ReadVersions();
            return product;
        }
        catch
        {
            removal?.Dispose();
            software.Dispose();
            throw;
        }
    }

    public void Dispose()
    {
        (software as IDisposable)?.Dispose();
        (uninstall as IDisposable)?.Dispose();
    }

    internal static UpdatePlan Plan() => new("GameDay", GameDayReview.Release, new(2026, 11, 9),
        GameDayPayload.Inventory().Select(x => new UpdateFile(x.path, new(x.size, x.sha256))).ToArray(),
        ReleaseReview.Requirements());

    // Keep decoding a local archive for inspection separate from accepting
    // verified input for a live update. The normal build has no publisher key.
    internal static GameDayPayload Verify(DownloadCheckpoint receipt, Stream image, Stream data, CancellationToken token)
    {
        var files = new ReviewFiles(receipt.InstallerBytes, receipt.DataBytes, receipt.InstallerHash, receipt.DataHash);
        if (ReleaseReview.Evaluate(files) is { } reason) throw new UpdateBlocked(reason);
        return GameDayPayload.Inspect(image, data, token);
    }

    public string[] ReadVersions()
    {
        string main = Path.Combine(Root, "G3_Main.exe");
        bool Matches(string name, string expected) =>
            string.Equals(uninstall.Read(name), expected, StringComparison.OrdinalIgnoreCase);
        // An in-place update must not redirect a shortcut, removal command or
        // install path. Only Version and DisplayVersion should actually change.
        if (!string.Equals(software.Read("Path"), main, StringComparison.OrdinalIgnoreCase) ||
            !Matches("UninstallString", Path.Combine(Root, "Uninstall.exe")) ||
            !Matches("DisplayIcon", main) || !Matches("DisplayName", "Uneekor GameDay") ||
            !Matches("Publisher", "Uneekor") || !Matches("URLInfoAbout", "https://www.uneekor.com"))
            throw new UpdateBlocked("user_registration");
        return [software.Read("Version"), uninstall.Read("DisplayVersion")];
    }

    public void SetVersion(int index, string value)
    {
        var key = index switch { 0 => software, 1 => uninstall, _ => throw new InvalidDataException() };
        key.SetVersion(value);
    }

    public void Confirm(Version expected)
    {
        var versions = ReadVersions();
        var snapshot = GameDayInstallation.Inspect(Root);
        if (snapshot.Confirm(expected, versions[0], recognized(), Root) is { } reason)
            throw new UpdateBlocked(reason);
        if (versions[1] != versions[0] || !File.Exists(Path.Combine(Root, "Uninstall.exe")))
            throw new UpdateBlocked("user_registration");
    }
}
