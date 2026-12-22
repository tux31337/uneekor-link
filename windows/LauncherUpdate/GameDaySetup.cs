#nullable enable
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

namespace UneekorLauncher.Software.Updates;

// Collected locally. Missing observations never turn into consent or a request
// to elevate. The installer can prepare machine-wide dependencies separately.
internal sealed record GameDayPreparation(bool? Licensed, bool? Terms, bool? Components,
    bool? Firewall, bool? DestinationApproved)
{
    internal string? Blocked => Licensed != true ? "license_required" :
        Terms != true ? "terms_required" : Components != true ? "prerequisites_required" :
        Firewall != true ? "firewall_required" : DestinationApproved != true ? "permission_denied" : null;
}

internal sealed class GameDaySetup(RegistryKey user, string root, Func<Version?> recognized,
    Func<GameDayPreparation> preparation) : ISetupProduct
{
    // A separate release identity and inventory prevent an Update receipt
    // from being used to create a registration, even for the same version.
    internal static UpdatePlan Plan() => new("GameDay", "gameday-release-setup-2026.11.9", new(2026, 11, 9),
        GameDayPayload.Inventory(setup: true).Select(x => new UpdateFile(x.path, new(x.size, x.sha256))).ToArray(),
        "publisher_missing");

    private const string Owner = "LinkSetupOwner";
    private static readonly string[] Keys = [GameDayProduct.ProductKey, GameDayProduct.UninstallKey];
    public string Root => root;

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern int RegCreateKeyEx(SafeRegistryHandle parent, string name, uint reserved,
        string? type, uint options, int access, IntPtr security, out SafeRegistryHandle key, out int disposition);

    private static RegistryKey NewKey(RegistryKey parent, string name, Guid job)
    {
        // CreateSubKey would silently reuse an existing registration. Require
        // REG_CREATED_NEW_KEY even if the earlier absence check succeeded.
        int status = RegCreateKeyEx(parent.Handle, name, 0, null, 0, 0x2001f, IntPtr.Zero, out var handle, out int created);
        if (status != 0 || created != 1)
        {
            handle?.Dispose();
            throw new UpdateBlocked(status == 0 ? "already_installed" : "permission_denied");
        }
        var key = RegistryKey.FromHandle(handle);
        try
        {
            key.SetValue(Owner, job.ToString("N"));
            key.Flush();
            return key;
        }
        catch { key.Dispose(); throw; }
    }

    public void CheckEmpty()
    {
        if (preparation().Blocked is { } reason) throw new UpdateBlocked(reason);
        foreach (var name in Keys)
        {
            using var existing = user.OpenSubKey(name);
            if (existing != null) throw new UpdateBlocked("already_installed");
        }
    }

    private Dictionary<string, string> Values(string key, Version version)
    {
        string main = Path.Combine(Root, "G3_Main.exe");
        return key == GameDayProduct.ProductKey
            ? new() { ["Path"] = main, ["Version"] = version.ToString() }
            : new() {
                ["UninstallString"] = Path.Combine(Root, "Uninstall.exe"), ["DisplayName"] = "Uneekor GameDay",
                ["DisplayIcon"] = main, ["DisplayVersion"] = version.ToString(),
                ["URLInfoAbout"] = "https://www.uneekor.com", ["Publisher"] = "Uneekor"
            };
    }

    public void Register(Guid job, Version version, Action checkpoint)
    {
        CheckEmpty();
        foreach (var name in Keys)
        {
            using var key = NewKey(user, name, job);
            foreach (var item in Values(name, version))
            {
                key.SetValue(item.Key, item.Value, RegistryValueKind.String);
                key.Flush();
                checkpoint();
            }
        }
    }

    public void Confirm(Version expected)
    {
        using var installed = GameDayProduct.Open(user, recognized);
        if (installed.Root != Root) throw new UpdateBlocked("user_registration");
        installed.Confirm(expected);
    }

    private bool Owned(string name, Guid job, Version version)
    {
        using var key = user.OpenSubKey(name);
        if (key == null) return false;
        var expected = Values(name, version);
        expected.Add(Owner, job.ToString("N"));
        if (key.SubKeyCount != 0 || key.GetValue(Owner) as string != expected[Owner] ||
            key.GetValueNames().Any(field => !expected.TryGetValue(field, out var value) ||
                key.GetValueKind(field) != RegistryValueKind.String || key.GetValue(field) as string != value))
            throw new InvalidDataException("Registration changed outside this setup");
        return true;
    }

    public void Rollback(Guid job, Version version)
    {
        // Check both before removing either. A foreign value requires repair.
        foreach (var name in Keys) Owned(name, job, version);
        foreach (var name in Keys.Reverse())
            if (Owned(name, job, version)) user.DeleteSubKey(name, throwOnMissingSubKey: true);
        user.Flush();
    }

    public void Commit(Guid job)
    {
        foreach (var name in Keys)
        {
            using var key = user.OpenSubKey(name, writable: true) ?? throw new InvalidDataException();
            if (!key.GetValueNames().Contains(Owner)) continue;
            if (key.GetValue(Owner) as string != job.ToString("N")) throw new InvalidDataException();
            key.DeleteValue(Owner);
            key.Flush();
        }
    }
}
