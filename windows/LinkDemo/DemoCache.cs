#nullable enable
using System;
using System.IO;

namespace UneekorLauncher.Link.GameUpdates;

internal static class DemoCache
{
    internal static string? Find(StagingPlan plan) => Find(plan, Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Uneekor", "Link", "GameDay"));

    internal static string? Find(StagingPlan plan, string source)
    {
        bool view = plan.Id == ViewPackage.ViewRelease;
        if (!GameUpdateJob.Supported(plan) ||
            !DesktopPackage.Matches(plan, view, plan.Image.AbsoluteUri, plan.Version) ||
            !Directory.Exists(source)) return null;
        RefinePackage.Plain(source);
        foreach (var folder in Directory.EnumerateDirectories(source))
        {
            if (!Guid.TryParseExact(Path.GetFileName(folder), "D", out _) ||
                File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) continue;
            var record = DownloadCheckpoint.Read(folder);
            if (record == null || record.InstallerHash != (view ? ViewPackage.ViewHash : RefinePackage.ImageHash)) continue;
            // This receipt is a lookup hint. Both ends hash the entire stream
            // before the first and only final Owner check for the new job.
            if (record.InstallerBytes != plan.Installer.Size || record.DataBytes != (plan.Data?.Size ?? 0) ||
                record.DataHash != (view ? "" : RefinePackage.Observed.PayloadHash)) throw new InvalidDataException();
            Check("installer.part", record.InstallerBytes);
            if (!view) Check("data.part", record.DataBytes);
            return folder;

            void Check(string name, long length)
            {
                string file = Path.Combine(folder, name);
                RefinePackage.Plain(file);
                if (new FileInfo(file).Length != length) throw new InvalidDataException();
            }
        }
        return null;
    }
}
