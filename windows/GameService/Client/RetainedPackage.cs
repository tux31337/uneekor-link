#nullable enable
using System;
using System.IO;
using System.Linq;

namespace UneekorLauncher.Link.GameUpdates;

internal static class RetainedPackage
{
    internal static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Uneekor", "Link", "GameDay");

    internal static string? Find(string device, string account, StagingPlan plan, string root)
    {
        bool view = plan.Id == ViewPackage.ViewRelease;
        if (!Directory.Exists(root) || !GameUpdateJob.Supported(plan) ||
            !DesktopPackage.Matches(plan, view, plan.Image.AbsoluteUri, plan.Version)) return null;
        RefinePackage.Plain(root);
        var entries = new GameDayJournal(root, device, account).Load();
        string imageHash = view ? ViewPackage.ViewHash : RefinePackage.ImageHash;
        foreach (string folder in Directory.EnumerateDirectories(root))
        {
            var id = Path.GetFileName(folder);
            if (!Guid.TryParseExact(id, "D", out _)) continue;
            RefinePackage.Plain(folder);
            var receipt = DownloadCheckpoint.Read(folder);
            if (receipt?.InstallerHash != imageHash) continue;
            // A receipt cannot authorize a different account or a new install.
            // Do not silently fetch another copy when the retained job is inconsistent.
            var entry = entries.FirstOrDefault(x => x.Key.JobId == id && x.Key.Registration == device &&
                x.Key.User == account && x.Key.ReleaseId == plan.Id && x.Status.Phase == UpdatePhase.Downloaded &&
                x.Status.Received == plan.Target.InstallerSize + plan.Target.DataSize && !x.Started && x.Plan == plan);
            if (entry == null || receipt.Binding != DownloadCheckpoint.Bind(entry.Key, plan.Installer, plan.Data) ||
                receipt.InstallerBytes != plan.Installer.Size || receipt.DataBytes != (plan.Data?.Size ?? 0) ||
                receipt.DataHash != (view ? "" : RefinePackage.Observed.PayloadHash))
                throw new InvalidDataException("retained_job_mismatch");
            return folder;
        }
        return null;
    }
}
