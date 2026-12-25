using System.Diagnostics;
using System.Security.Cryptography;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Updates;

internal static class Archive
{
    // The Setup pair has different full-file hashes and a different removal
    // program. Only the 40 reviewed game blocks share the Update inventory.
    internal static void CheckSetup()
    {
        const string cache = @"C:\Uneekor\Download\GameDay\GameDay_Setup_2026.11.9.0";
        using var image = File.OpenRead(cache + ".exe");
        using var data = File.OpenRead(cache + ".nsisbin");
        var plan = GameDaySetup.Plan();
        var update = GameDayProduct.Plan();
        if (plan.Release == update.Release || plan.DisabledReason != "publisher_missing" ||
            plan.Files.Length != 41 || !plan.Files[..40].SequenceEqual(update.Files[..40]) ||
            plan.Files[40] == update.Files[40]) throw new InvalidDataException();
        var payload = GameDayPayload.InspectSetup(image, data, default);
        for (int i = 0; i < plan.Files.Length; ++i) payload.Extract(i, Stream.Null, default);
        Console.WriteLine($"PASS Setup {image.Length + data.Length} bytes, 40 game blocks and distinct uninstaller verified, no installs");
    }

    // A single temporary, non-installable part at a time. No extraction
    // to the game or trial installation, and no network transport.
    internal static void Check()
    {
        const string cache = "target/qa-025/GameDay_Update_2026.11.9.0";
        using var image = File.OpenRead(cache + ".exe.bin");
        using var data = File.OpenRead(cache + ".nsisbin.bin");
        var files = ReleaseReview.Update;
        var receipt = new DownloadCheckpoint("offline", image.Length, data.Length, files.InstallerHash, files.DataHash);
        if (ReleaseReview.Requirements() != "publisher_missing") throw new InvalidDataException();
        try
        {
            GameDayProduct.Verify(receipt, image, data, default);
            throw new InvalidOperationException("Unsigned update accepted");
        }
        catch (UpdateBlocked denied) when (denied.Message == "publisher_missing" && data.Position == 0) { }
        Console.WriteLine("PASS WPF unsigned release blocked before reading package");
        var payload = GameDayPayload.Inspect(image, data, default);
        var plan = GameDayProduct.Plan();
        long total = 0;
        int versions = 0;
        for (int i = 0; i < plan.Files.Length; ++i)
        {
            var item = plan.Files[i];
            string path = Path.Combine(AppContext.BaseDirectory, Guid.NewGuid().ToString("N") + ".part");
            var output = UpdateFiles.Create(path);
            try
            {
                using (output)
                {
                    payload.Extract(i, output, default);
                    output.Flush(true);
                }
                using var input = File.OpenRead(path);
                if (input.Length != item.Expected.Size || Convert.ToHexString(SHA256.HashData(input)) != item.Expected.Hash)
                    throw new InvalidDataException(item.Relative);
                if (item.Relative.Replace('/', '\\') is "G3_Main.exe" or GameDayProduct.Shipping or "Uninstall.exe")
                {
                    var info = FileVersionInfo.GetVersionInfo(path);
                    var version = GameDayInstallation.ReleaseVersion(info.ProductName, info.ProductVersion);
                    if (version?.ToString(3) != plan.Target.ToString() || version.Revision > 0)
                        throw new InvalidDataException($"Unexpected version for {item.Relative}: {info.ProductVersion}");
                    ++versions;
                    Console.WriteLine($"PASS {item.Relative} {version} ({input.Length} bytes)");
                }
                total += input.Length;
            }
            finally { File.Delete(path); }
        }
        if (total != 7786596573L + 67344 || versions != 3 || plan.Files.Length != 41)
            throw new InvalidDataException();
        Console.WriteLine($"PASS archive {image.Length + data.Length} bytes, {plan.Files.Length} verified files, {total} bytes, no installs");
    }
}
