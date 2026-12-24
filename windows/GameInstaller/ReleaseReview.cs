#nullable enable
using System;
using System.Security.Cryptography;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.GameInstaller;

// The operator supplies the publisher key independently at build time. Never
// let a launcher, cache entry or the signed document select the trust anchor.
internal static class ReleaseReview
{
    // Local fingerprints constrain which decoder can be used. They cannot
    // authenticate a package without the independently signed inventory.
    internal static readonly ReviewFiles Update = new(69864, 7681818592,
        "9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39",
        "04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7");

    private static byte[]? Resource(string name, int maximum)
    {
        using var input = typeof(ReleaseReview).Assembly.GetManifestResourceStream(name);
        if (input == null || input.Length > maximum) return null;
        var bytes = new byte[input.Length];
        input.ReadExactly(bytes);
        return bytes;
    }

    // A signed inventory alone cannot enable a live file update.
    internal static string Requirements() => Evaluate(null) ?? "installer_unsupported";

    internal static string? Evaluate(ReviewFiles? files)
    {
        var key = Resource("publisher.p256", 65);
        var body = Resource("update.json", 4096);
        var signature = Resource("update.sig", 64);
        if (key == null || body == null || signature == null) return "publisher_missing";
        return Check(files, key, body, signature);
    }

    internal static string? Check(ReviewFiles? files, byte[] key, byte[] body, byte[] signature)
    {
        if (key.Length != 65 || key[0] != 4 || signature.Length != 64 || body.Length is < 1 or > 4096)
            return "package_mismatch";
        try
        {
            using var verifier = ECDsa.Create(new ECParameters {
                Curve = ECCurve.NamedCurves.nistP256,
                Q = new ECPoint { X = key[1..33], Y = key[33..] }
            });
            if (!verifier.VerifyData(body, signature, HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) return "package_mismatch";
        }
        catch (CryptographicException) { return "package_mismatch"; }
        // Requirements have no receipt, but must validate the same release.
        if (files != null && files != Update) return "package_mismatch";
        var expected = JsonSerializer.SerializeToUtf8Bytes(new {
            release_id = GameDayReview.Release, product = "GameDay", channel = "release",
            install_type = "update", target = "2026.11.9", signer = "Uneekor, Inc",
            files = new[] {
                new { name = "GameDay_Update_2026.11.9.0.exe", size = Update.InstallerBytes, sha256 = Update.InstallerHash },
                new { name = "GameDay_Update_2026.11.9.0.nsisbin", size = Update.DataBytes, sha256 = Update.DataHash }
            }
        });
        if (!body.AsSpan().SequenceEqual(expected)) return "package_mismatch";
        // The inventory only authenticates input for a byte comparison.
        return null;
    }
}
