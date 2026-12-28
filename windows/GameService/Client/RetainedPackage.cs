#nullable enable
using System;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed record RetainedPackage(string Folder, DownloadCheckpoint Receipt)
{
    internal GameDayJournal.Files Hashes => new(Receipt.InstallerHash, Receipt.DataHash, Shared: true);
    internal static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Uneekor", "Link", "GameDay");

#if LINK_GAME_SERVICE
    // The signed Setup table references exactly the same 13,700 compressed
    // blocks. Its executable and uninstaller must always come from Setup.
    internal const long SharedBytes = 16_571_745_508;
    internal const string SharedHash = "BAFB1B97C1ED1D0633ECBF11D14AC47E1E168EE0E55F29CDE80C09E6BD63839C";
    internal static StagingPlan RefineUpdateSource()
    {
        const string url = "https://download.uneekor.com/dist/Uneekor/REFINE%2B/REFINE%2B_Update_2.4.3.0.exe";
        return new(RefinePackage.Release, "2.4.2", RefineSetupPackage.Version, new(url), new(url[..^4] + ".nsisbin"),
            new(RefinePackage.ImageSize, "\"16e1d638c4f4a94e9ef9ef1417d46cfd\"", null),
            new(RefinePackage.DataSize, "\"077ba27ded18abcc539e0996f0fcb59a-317\"", null));
    }

    internal static PackageDownload.LocalPrefix? SetupPrefix(string device, string root, string? legacy)
    {
        var previous = Find(device, RefineUpdateSource(), root, legacy);
        if (previous == null) return null;
        string path = Path.Combine(previous.Folder, "data.part");
        if (!File.Exists(path)) return null;
        RefinePackage.Plain(path);
        return new(path, RefinePackage.DataSize, SharedBytes, SharedHash);
    }
#endif

    internal static bool ApprovedHashes(StagingPlan plan, DownloadCheckpoint receipt)
    {
#if LINK_GAME_SERVICE
        if (RefineClient.Aimy(plan) is { } aimy)
            return receipt.InstallerHash == aimy.ImageHash && receipt.DataHash == aimy.DataHash;
        if (plan.Id == GameDayPackage.Release)
            return RefineClient.GameDaySetup(plan) && receipt.InstallerHash == GameDayPackage.ImageHash &&
                receipt.DataHash == GameDayPackage.DataHash;
        if (plan.Id == ViewPackage.ViewRelease)
            return DesktopPackage.Matches(plan, true, plan.Image.AbsoluteUri, plan.Version) &&
                receipt.InstallerHash == ViewPackage.ViewHash;
        if (RefineClient.UnifiedSetup(plan))
            return receipt.InstallerHash == RefineSetupPackage.ImageHash && receipt.DataHash == RefineSetupPackage.DataHash;
        if (plan.Id is RefinePackage.Release or "refine-release-update-2.4.3")
            return DesktopPackage.Matches(plan with { Id = RefinePackage.Release }, false, plan.Image.AbsoluteUri, plan.Version) &&
                receipt.InstallerHash == RefinePackage.ImageHash && receipt.DataHash == RefinePackage.Observed.PayloadHash;
#endif
        // Staging a catalog release never adds it to the installer's allowlist.
        return true;
    }

    internal static RetainedPackage? Find(string device, StagingPlan plan, string root, string? legacy = null,
        GameDayJournal.Files? expected = null)
    {
        var package = PackageDownload.ForPlan(plan, new object());
        bool damaged = false;
        foreach (var directory in new[] { root, legacy })
        {
            if (!Directory.Exists(directory)) continue;
            RefinePackage.Plain(directory);
            foreach (var (folder, binding, hashes) in GameDayJournal.Completed(directory, device, plan, package))
            {
                if (!Directory.Exists(folder)) continue;
                try
                {
                    RefinePackage.Plain(folder);
                    var receipt = DownloadCheckpoint.Read(folder);
                    if (receipt != null && receipt.Binding == binding && package.Complete(receipt) &&
                        ApprovedHashes(plan, receipt) && (hashes == null || hashes.Matches(receipt)) &&
                        (expected == null || expected.Matches(receipt)))
                        return new(folder, receipt);
                }
                catch (InvalidDataException) { /* Another completed copy may still match. */ }
                damaged = true;
            }
        }
        if (damaged || expected != null) throw new InvalidDataException("Invalid retained download");
        return null;
    }

    // A catalog preview checks the receipt and lengths only. The worker still verifies the contents.
    internal bool HasFiles(StagingPlan plan)
    {
        bool Matches(string name, long size)
        {
            string path = Path.Combine(Folder, name);
            if (!File.Exists(path)) return false;
            RefinePackage.Plain(path);
            return new FileInfo(path).Length == size;
        }
        return Matches("installer.part", plan.Installer.Size) &&
            (plan.Data is { } data ? Matches("data.part", data.Size) : !File.Exists(Path.Combine(Folder, "data.part")));
    }

    // Installers verify the streams while copying to protected storage. A file-only
    // request has no such copy, so rehash in place without opening the source for writing.
    internal async Task Verify(StagingPlan plan, CancellationToken token,
        Func<DownloadCheckpoint, Stream, Stream, Task>? review)
    {
        FileStream Open(string name)
        {
            string path = Path.Combine(Folder, name);
            if (!File.Exists(path)) throw new InvalidDataException("Missing retained file");
            RefinePackage.Plain(path);
            return File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        }
        async Task Check(Stream input, long size, string hash)
        {
            if (input.Length != size || Convert.ToHexString(await SHA256.HashDataAsync(input, token)) != hash)
                throw new InvalidDataException("Retained file changed");
            input.Position = 0;
        }
        using var image = Open("installer.part");
        using var payload = plan.Data == null ? null : Open("data.part");
        await Check(image, plan.Installer.Size, Receipt.InstallerHash);
        if (plan.Data is { } data) await Check(payload!, data.Size, Receipt.DataHash);
        else if (File.Exists(Path.Combine(Folder, "data.part"))) throw new InvalidDataException("Unexpected data file");
        if (review != null) await review(Receipt, image, payload!);
    }
}
