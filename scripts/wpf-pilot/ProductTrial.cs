#nullable enable
using System;

namespace UneekorLauncher.Link.GameUpdates;

// Compiled only in a disposable Debug copy. No service, executable, or registry access.
internal static class ProductTrial
{
    internal const string RefineSetup = "refine-release-setup-2.4.3";
    internal const string PlusSetup = "refine_plus-release-setup-2.4.3";
    internal const string GameSetup = "gameday-release-setup-2026.11.10";
    internal const string AimySetup = "aimy-release-setup-1.0.1";

    internal static bool Matches(StagingPlan? plan)
    {
        if (plan == null) return false;
        var (physical, from, version) = plan.Id switch {
            RefineSetup or PlusSetup => ("refine_plus", "", "2.4.3"),
            "refine-release-update-2.4.3" or RefinePackage.Release => ("refine_plus", "2.4.2", "2.4.3"),
            ViewPackage.ViewRelease => ("view", "", "2026.7.30"),
            "view-release-update-2026.7.30" => ("view", "2026.7.29", "2026.7.30"),
            GameSetup => ("gameday", "", "2026.11.10"),
            "gameday-release-update-2026.11.10" => ("gameday", "2026.11.9", "2026.11.10"),
            AimySetup => ("aimy", "", "1.0.1"),
            "aimy-release-update-1.0.1" => ("aimy", "1.0.0", "1.0.1"),
            _ => ("", "", "")
        };
        var kind = from == "" ? "setup" : "update";
        var url = $"https://download.uneekor.com/dist/test/{physical}/{kind}";
        return physical != "" && plan.From == from && plan.Version == version &&
            plan.Image.AbsoluteUri == url + ".exe" && plan.Installer.Size == 1000 &&
            (physical == "view" ? plan.Payload == null && plan.Data == null :
                plan.Payload?.AbsoluteUri == url + ".nsisbin" && plan.Data?.Size == 12000);
    }
}
