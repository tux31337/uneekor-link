using Newtonsoft.Json.Linq;
using UneekorLauncher.Software.Availability;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

internal static class DownloadLicenseChecks
{
    internal static void Run()
    {
        const string pc = "fixture-pc";
        var now = new DateTimeOffset(2026, 12, 24, 0, 0, 0, TimeSpan.Zero);
        int count = 0;
        void Check(bool passed, string scenario)
        {
            if (!passed) throw new InvalidDataException("Download license: " + scenario);
            count++;
        }

        static JObject Item(string name, string status = "activated", string? machine = pc,
            string? serial = null, string? expiry = null) => JObject.FromObject(new
        {
            name, license_name = "Ultimate Package (trial)", status, machine_code = machine,
            serial_number = serial, expire_date = expiry
        });
        HashSet<Model>? Grants(params JObject[] items) => DownloadCatalog.ActivatedGrants(new JArray(items), pc, now);
        var products = AvailabilityRules.Products;
        void CanDownload(string name, params Model[] expected)
        {
            var grants = Grants(Item(name, "Activated", serial: "offline-device", expiry: "2027-01-01T00:00:00Z"));
            foreach (var product in products)
                Check(AvailabilityRules.AccessFor(product, grants, false) ==
                    (expected.Contains(product) ? Access.Granted : Access.Denied), $"{name} / {product}");
        }

        CanDownload("GameDay", Model.Gameday);
        CanDownload("view", Model.View);
        CanDownload("Refine", Model.Refine);
        CanDownload("Refine+", Model.RefinePlus);
        CanDownload("AIMY", Model.Aimy);
        CanDownload("AI Trainer", Model.Aimy);
        CanDownload("Player Package", Model.View);
        CanDownload("Pro Package", Model.View, Model.Refine);
        CanDownload("Champion Package", Model.View, Model.RefinePlus, Model.Aimy);
        CanDownload("Ultimate Package", Model.View, Model.RefinePlus, Model.Gameday, Model.Aimy);
        CanDownload("REFINE+ Course Add-on");
        CanDownload("GSPro");
        Check(Grants(Item("VIEW"), Item("VIEW"), Item("GameDay", serial: "another"))?
            .SetEquals([Model.View, Model.Gameday]) == true, "perpetual, duplicates and different serials");
        foreach (var status in new[] { "ready", "deactivated", "expired", "revoked", "unknown", "" })
            Check(Grants(Item("VIEW", status))?.Count == 0, status);
        foreach (var machine in new[] { "another-pc", "", null })
            Check(Grants(Item("VIEW", machine: machine))?.Count == 0, "other or missing PC");
        Check(Grants(Item("VIEW", expiry: "2026-12-24T09:00:00+09:00"))?.Count == 0, "expiry boundary");
        Check(Grants(Item("VIEW", expiry: "invalid")) == null, "invalid expiry");
        Check(Grants()?.Count == 0 && DownloadCatalog.ActivatedGrants(null, pc, now) == null, "empty vs failed");

        var offline = new Readiness(false, false, true, true, true);
        var game = new LocalGame(InstallState.Installed, new(2, 4, 3), false, false);
        Check(AvailabilityRules.Evaluate(Model.RefinePlus, Access.Granted, game, UpdateState.Current, offline)
            .ReasonCode == "device_disconnected", "starting a game still requires a monitor");
        Console.WriteLine($"Activated PC licenses and offline launch restrictions: {count} checks OK");
    }
}
