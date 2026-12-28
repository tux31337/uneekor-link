using UneekorLauncher.Link.GameUpdates;

// Only ServiceTests compiles these synthetic pins. No worker or launcher can
// load a review from a phone request, environment variable or on-disk file.
internal static class AimyFixture
{
    internal static readonly AimyPackage[] Inventory = [
        new(InstallProduct.AimySetup, AimyPackage.SetupHash, new string('A', 64),
            "Uneekor AIMY Setup", "fixture-only", 5L << 30,
            new(AimyPackage.Target, AimyPackage.SetupMainHash, new string('B', 64)), null),
        new(InstallProduct.AimyUpdate, new string('C', 64), new string('D', 64),
            "Fixture", "fixture-only", 6L << 30,
            new(AimyPackage.Target, new string('E', 64), new string('F', 64)),
            new("0.1.21", new string('1', 64), new string('2', 64)))
    ];

    internal static StagingPlan Plan(AimyPackage item) => new(item.Id, item.Previous?.Version ?? "",
        AimyPackage.Target, new(item.Url), new(item.Url[..^4] + ".nsisbin"),
        new(item.ImageSize, item.ImageTag, null), new(item.DataSize, item.DataTag, null));

    internal static void Check()
    {
        static void Expect(bool ok)
        {
            if (!ok) throw new InvalidDataException("AIMY review boundary");
        }
        foreach (var item in Inventory)
        {
            var plan = Plan(item);
            var other = Plan(Inventory.Single(x => x != item));
            Expect(item.Valid() && !(item with { DataHash = "" }).Valid() &&
                !(item with { Arguments = "" }).Valid() &&
                !(item with { Previous = Inventory.Single(x => x != item).Previous }).Valid());
            Expect(GameUpdateJob.Supported(plan) && GameUpdateJob.SetupRelease(plan.Id) == item.Setup);
            Expect(!new RefineClient().Available(plan)); // No registered service in the test process.
            foreach (var changed in new[] {
                plan with { Id = other.Id }, plan with { From = other.From }, plan with { Version = "1.0.1" },
                plan with { Image = other.Image }, plan with { Payload = other.Payload }, plan with { Payload = null },
                plan with { Installer = plan.Installer with { Size = item.ImageSize + 1 } },
                plan with { Installer = plan.Installer with { ETag = other.Installer.ETag } },
                plan with { Data = plan.Data! with { Size = item.DataSize - 1 } },
                plan with { Data = plan.Data! with { ETag = other.Data!.ETag } }
            }) Expect(!GameUpdateJob.Supported(changed));
            long remaining = item.Required - item.ImageSize - item.DataSize;
            Expect(GameService.FitsAfterStaging(item.Required, item.ImageSize, item.DataSize, remaining));
            Expect(!GameService.FitsAfterStaging(item.Required, item.ImageSize, item.DataSize, remaining - 1));
        }
        Expect(AimyPackage.MatchesRegistration(AimyPackage.Main, "0.1.22", "0.1.22.0", AimyPackage.Target));
        Expect(!AimyPackage.MatchesRegistration(AimyPackage.Main, "0.1.21", "0.1.22", AimyPackage.Target));
        Expect(!AimyPackage.MatchesRegistration(AimyPackage.Main, "0.1.22", null, AimyPackage.Target));
        Expect(!AimyPackage.MatchesRegistration(AimyPackage.Shipping, "0.1.22", "0.1.22", AimyPackage.Target));
    }
}
