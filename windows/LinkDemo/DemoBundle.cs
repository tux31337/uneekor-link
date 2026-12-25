using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Link;

internal static class DemoBundle
{
    // Sign the complete relative file list, including the static UI, apphosts,
    // runtime configuration, dependencies and the separate Refine+ inventory.
    internal static byte[] Inventory(string home)
    {
        var hashes = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (string component in new[] { "Launcher", "Agent", "RefineUpdater" })
        {
            var folder = Path.Combine(home, component);
            foreach (string path in Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories))
            {
                var relative = Path.GetRelativePath(home, path);
                if (relative is @"RefineUpdater\demo-bundle.sig" or @"RefineUpdater\view-2026.7.30.claim" or
                    @"RefineUpdater\refine-2.4.3.claim") continue;
                if (Path.GetExtension(path).ToLowerInvariant() is ".pfx" or ".pdb" or ".pem" or ".env" or ".key")
                    throw new InvalidDataException(relative);
                using var input = File.OpenRead(path);
                hashes.Add(relative, Convert.ToHexString(SHA256.HashData(input)));
            }
        }
        foreach (string exe in new[] { @"Launcher\UneekorLauncher", @"Agent\UneekorLinkDemoAgent",
            @"RefineUpdater\UneekorRefineUpdater" })
            foreach (string suffix in new[] { ".exe", ".dll", ".runtimeconfig.json", ".deps.json" })
                if (!hashes.ContainsKey(exe + suffix)) throw new InvalidDataException(exe + suffix);
        foreach (string file in new[] { @"Launcher\static\index.html", @"Launcher\static\settings\link\index.html",
            @"Launcher\static\settings\software\index.html", @"Launcher\static\home\index.html",
            @"Launcher\static\version.txt", @"Launcher\web-key.txt",
            @"Launcher\runtimes\win-x64\native\WebView2Loader.dll", @"RefineUpdater\demo-space.json" })
            if (!hashes.ContainsKey(file)) throw new InvalidDataException(file);
        if (FileVersionInfo.GetVersionInfo(Path.Combine(home, @"Launcher\UneekorLauncher.dll")).FileVersion != "3.0.4.0")
            throw new InvalidDataException("launcher_version");
        return JsonSerializer.SerializeToUtf8Bytes(hashes);
    }

    internal static void Verify(string home, string? pin)
    {
        var directory = Path.Combine(home, "RefineUpdater");
        byte[] Read(string name) => File.ReadAllBytes(Path.Combine(directory, name));
        var key = Read("demo.p256");
        if (key.Length != 65 || key[0] != 4 || Convert.ToHexString(SHA256.HashData(key)) != pin)
            throw new UnauthorizedAccessException();
        using var signer = ECDsa.Create(new ECParameters {
            Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = key[1..33], Y = key[33..] }
        });
        if (!signer.VerifyData(Inventory(home), Read("demo-bundle.sig"), HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
            throw new InvalidDataException("demo_bundle");
        RefinePackage.Verify(key, Read("demo-refine.json"), Read("demo-refine.sig"));
    }
}
