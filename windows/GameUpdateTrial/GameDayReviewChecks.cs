using System;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    internal static void Review()
    {
        using var signer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var q = signer.ExportParameters(false).Q;
        byte[] key = [4, ..q.X!, ..q.Y!];
        var files = ReleaseReview.Update;
        string canonical = JsonSerializer.Serialize(new {
            release_id = GameDayReview.Release, product = "GameDay", channel = "release",
            install_type = "update", target = "2026.11.9", signer = "Uneekor, Inc",
            files = new[] {
                new { name = "GameDay_Update_2026.11.9.0.exe", size = 69864L, sha256 = files.InstallerHash },
                new { name = "GameDay_Update_2026.11.9.0.nsisbin", size = 7681818592L, sha256 = files.DataHash }
            }
        });
        string? Evaluate(string json, ReviewFiles? observed, bool tamper = false)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            byte[] signature = signer.SignData(bytes, HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation);
            if (tamper) signature[3] ^= 1;
            return ReleaseReview.Check(observed, key, bytes, signature);
        }
        Check(ReleaseReview.Evaluate(files) == "publisher_missing", "unconfigured publisher");
        Check(Evaluate(canonical, files) == null, "signature authenticates inventory for comparison only");
        Check(Evaluate(canonical, null) == null, "requirements verify the same update");
        Check(Evaluate(canonical.Replace("update", "setup"), null) == "package_mismatch", "requirements reject setup");
        Check(Evaluate(canonical.Replace(files.DataHash, files.InstallerHash),
            files with { DataHash = files.InstallerHash }) == "package_mismatch", "different signed build");
        Check(Evaluate(canonical, files, true) == "package_mismatch", "invalid signature");
        Check(Evaluate(canonical.Replace("update", "setup"), files) == "package_mismatch", "setup");
        Check(Evaluate(canonical.Replace("Update", "Setup"), files) == "package_mismatch", "filenames");
        Check(Evaluate(canonical.Replace("release_id", "args"), files) == "package_mismatch", "arbitrary arguments");
        Check(Evaluate(canonical, files with { DataBytes = 1 }) == "package_mismatch", "size");
        Check(Evaluate(canonical, files with { DataHash = files.InstallerHash }) == "package_mismatch", "data change");
        Check(Evaluate(canonical, files with { InstallerHash = files.DataHash }) == "package_mismatch", "image change");
        Check(Evaluate(canonical.Replace("{\"release_id\"", "{\"product\":\"Other\",\"release_id\""), files)
            == "package_mismatch", "duplicate keys");
        Console.WriteLine($"PASS {passed} service review checks");
    }
}
