using System;
using System.IO;
using UneekorLauncher.Link.GameUpdates;
using static UneekorLauncher.Link.GameUpdates.GameDayInstallation;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    internal static void Installation()
    {
        const string product = "Uneekor GameDay";
        Version target = new(2026, 11, 9);
        Version older = new(2026, 7, 21);
        var path = Path.GetTempPath();
        string? Reason(Version? first, Version? second) => Compare(path, first, second).CheckUpdate(target);
        Check(Inspect(null).CheckUpdate(target) == "not_installed", "missing registration");
        Check(Inspect("").CheckUpdate(target) == "not_installed", "empty registration");
        foreach (var invalid in new object[] { 1, @"\\host\game", @"C:GameDay", @"..\GameDay", @"C:\file:stream" })
            Check(Inspect(invalid).CheckUpdate(target) == "check_failed", "unsupported registration");
        Check(Inspect(Path.Combine(path, Guid.NewGuid().ToString("N"))).Error == "check_failed", "missing directory");
        Check(ReleaseVersion(product, "2026.7.21") == older, "GameDay product");
        Check(ReleaseVersion("Uneekor VIEW", "2026.7.21") == null, "wrong product");
        Check(ReleaseVersion(product, "2026.7.21 Beta") == null, "preview version");
        Check(ReleaseVersion(product, "0.0.0") == null, "unknown version");
        Check(Reason(null, older) == "check_failed", "missing main");
        Check(Reason(older, null) == "check_failed", "missing shipping");
        Check(Reason(older, target) == "check_failed", "partial update");
        Check(Reason(older, new(2026, 7, 21, 1)) == "check_failed", "different revisions");
        Check(Reason(older, new(2026, 7, 21, 0)) == null, "registered previous release");
        Check(Reason(target, target) == "release_changed", "no reinstall");
        Check(Reason(new(2026, 12, 1), new(2026, 12, 1)) == "release_changed", "no downgrade");
        Check(Compare(path, older, older) != Compare(path + "other", older, older), "changed registration");
        var installed = Compare(path, target, target);
        Check(installed.Confirm(target, "2026.11.9.0", target, path) == null, "updated and recognized");
        Check(installed.Confirm(target, "2026.11.9", target, null) == null, "new installation recognition");
        Check(installed.Confirm(target, "2026.11.9", target, path + "other") == "user_registration", "path changed");
        Check(installed.Confirm(target, null, target, path) == "user_registration", "registry version missing");
        Check(installed.Confirm(target, "2026.7.21", target, path) == "user_registration", "stale registry");
        Check(installed.Confirm(target, "2026.11.9", older, path) == "user_registration", "launcher stale");
        Check(installed.Confirm(target, "2026.11.9.1", target, path) == "user_registration", "wrong registry revision");
        Check((installed with { Revision = 1 }).Confirm(target, "2026.11.9.0", target, path) == "installed_files", "wrong build");
        Check(Compare(path, older, older).Confirm(target, "2026.11.9", target, path) == "installed_files", "files stale");
        Check(Inspect(null).Confirm(target, "2026.11.9", target, null) == "not_installed", "missing after exit");
        Console.WriteLine($"PASS {passed} installation checks");
    }
}
