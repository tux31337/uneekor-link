#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Microsoft.Win32;
using UneekorLauncher.Link;

namespace UneekorLauncher.Link.GameUpdates;

// A release in the download catalog is not an installer approval. The desktop
// and worker must be built with the same reviewed, operation-specific inventory.
internal sealed record AimyPackage(InstallProduct Product, string ImageHash, string DataHash,
    string Description, string Arguments, long ExpandedBytes, AimyPackage.Files Result, AimyPackage.Files? Previous)
{
    internal sealed record Files(string Version, string MainHash, string ShippingHash);
    internal const string Target = "0.1.22";
    internal const string SetupId = "aimy-release-setup-" + Target;
    internal const string UpdateId = "aimy-release-update-" + Target;
    internal const string SetupHash = "EAB459E6E9A218290E7B9BAA49BCB9CFFFA8F835D8915DEED5662CCC949DDD5C";
    internal const string SetupMainHash = "E1AF3BCC39BCEEFD85DD195E17CC08567F51B6AE3DFF593DD6E9BEEE44DA672E";
    private const string Parent = @"C:\Uneekor";
    internal const string Game = Parent + @"\AIMY";
    internal const string Main = Game + @"\AIMY.exe";
    internal const string Shipping = Game + @"\AIMY\Binaries\Win64\AIMY-Win64-Shipping.exe";
    private const string Key = @"Software\Uneekor\Software\AIMY";
    private const string Removal = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Uneekor AIMY";
    internal static string Claim => Path.Combine(GameService.Root, "aimy-0.1.22.claim");
    internal bool Setup => Product == InstallProduct.AimySetup;
    internal string Id => Setup ? SetupId : UpdateId;
    internal string Image => Setup ? "AIMY_Setup_0.1.22.1.exe" : "AIMY_Update_0.1.22.1.exe";
    internal string Url => "https://download.uneekor.com/dist/Uneekor/AIMY/" + Image;
    internal long ImageSize => Setup ? 85_840 : 85_024;
    internal long DataSize => Setup ? 3_529_659_807 : 3_529_659_656;
    internal string ImageTag => Setup ? "\"3930276c161f2aebd9487c23ed857a6b\"" : "\"456132881f9c8d43803251ada653e1f5\"";
    internal string DataTag => Setup ? "\"1963afc979ce004acc18d3ef0c983f14-68\"" : "\"f085d1ef49a2de8addc9be0a7b65412c-68\"";
    internal long Required => checked(ImageSize + DataSize + ExpandedBytes + (2L << 30));

    // Supply neither defaults nor a runtime override. Setup needs the complete
    // payload and silent invocation review. Update also needs a verified source
    // tree and a recovery procedure for that exact upgrade.
    private static readonly AimyPackage[] Approved = [
#if AIMY_SERVICE_TESTS
        .. AimyFixture.Inventory,
#endif
    ];

    internal static AimyPackage? Reviewed(InstallProduct product)
    {
        if (product is not (InstallProduct.AimySetup or InstallProduct.AimyUpdate)) return null;
        var package = Approved.SingleOrDefault(item => item.Product == product);
        return package?.Valid() == true ? package : null;
    }

    internal static bool CanRegister(InstallProduct product) =>
        product is not (InstallProduct.AimySetup or InstallProduct.AimyUpdate) || Reviewed(product) != null;

    internal bool Valid()
    {
        static bool Hash(string value) => value is { Length: 64 } && value.All(Uri.IsHexDigit) &&
            value == value.ToUpperInvariant() && value.Any(c => c != '0');
        static bool Verified(Files files) => Hash(files.MainHash) && Hash(files.ShippingHash);
        if (ExpandedBytes is <= 0 or > (240L << 30) || string.IsNullOrWhiteSpace(Arguments) ||
            string.IsNullOrWhiteSpace(Description) || !Hash(ImageHash) || !Hash(DataHash) ||
            Result.Version != Target || !Verified(Result)) return false;
        if (Setup) return Previous == null && Description == "Uneekor AIMY Setup" &&
            ImageHash == SetupHash && Result.MainHash == SetupMainHash;
        return Product == InstallProduct.AimyUpdate && Previous != null && Verified(Previous) &&
            Version.TryParse(Previous.Version, out var from) && from.Build >= 0 &&
            from.ToString(3) == Previous.Version && from > new Version(0, 0, 0) && from < Version.Parse(Target);
    }

    internal static bool MatchesRegistration(string? path, string? version, string? display, string expected) =>
        string.Equals(path, Main, StringComparison.OrdinalIgnoreCase) &&
        (version == expected || version == expected + ".0") && (display == expected || display == expected + ".0");

    private static bool Registered(Files expected)
    {
        using var product = Registry.CurrentUser.OpenSubKey(Key);
        using var removal = Registry.CurrentUser.OpenSubKey(Removal);
        return MatchesRegistration(product?.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string,
            product?.GetValue("Version") as string, removal?.GetValue("DisplayVersion") as string, expected.Version);
    }

    private static bool Matches(Files expected)
    {
        if (!Registered(expected)) return false;
        RefinePackage.Plain(Main);
        RefinePackage.Plain(Shipping);
        using var image = File.OpenRead(Main);
        using var shipping = File.OpenRead(Shipping);
        var info = FileVersionInfo.GetVersionInfo(Main);
        var version = info.ProductVersion ?? info.FileVersion;
        return info.ProductName == "Uneekor AIMY" && (version == expected.Version || version == expected.Version + ".0") &&
            Convert.ToHexString(SHA256.HashData(image)) == expected.MainHash &&
            Convert.ToHexString(SHA256.HashData(shipping)) == expected.ShippingHash;
    }

    internal bool Installed() => Matches(Result);
    internal bool Registered() => Registered(Result);

    internal bool Ready()
    {
        RefinePackage.Plain(Parent);
        // Setup removes the destination and attempts to stop these processes.
        // A stale key, partial directory or running helper is never disposable.
        if (Setup)
        {
            using var product = Registry.CurrentUser.OpenSubKey(Key);
            using var removal = Registry.CurrentUser.OpenSubKey(Removal);
            if (product != null || removal != null || Directory.EnumerateFileSystemEntries(Parent, "AIMY").Any())
                return false;
        }
        else
        {
            if (Previous == null || !Matches(Previous)) return false;
            DemoStorage.CheckTree(Game);
        }
        foreach (string name in new[] { "AIMY", "SwingMx", "AgentCore", "VoiceCore", "AIMY-Win64-Shipping",
                                        "AIMY-Win64-Development", "AIMY_Setup_0.1.22.1", "AIMY_Update_0.1.22.1" })
        {
            var processes = Process.GetProcessesByName(name);
            foreach (var process in processes) process.Dispose();
            if (processes.Length != 0) return false;
        }
        return true;
    }
}
