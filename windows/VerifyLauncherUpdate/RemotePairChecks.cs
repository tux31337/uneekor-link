using System.Security.Cryptography;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;

internal static class RemotePairChecks
{
    private static string Hash(byte[] data) => Convert.ToHexString(SHA256.HashData(data));

    internal static void Run()
    {
        string home = Directory.CreateTempSubdirectory("link025-pair-").FullName;
        try
        {
            var job = Guid.NewGuid();
            string folder = Directory.CreateDirectory(Path.Combine(home, "jobs", job.ToString("D"))).FullName;
            string other = Directory.CreateDirectory(Path.Combine(home, "jobs", Guid.NewGuid().ToString("D"))).FullName;
            string image = Path.Combine(folder, "installer.part");
            string data = Path.Combine(folder, "data.part");
            string foreign = Path.Combine(other, "data.part");
            var manifest = RandomNumberGenerator.GetBytes(16384);
            var payload = RandomNumberGenerator.GetBytes(262144);
            var receipt = new DownloadCheckpoint("local", manifest.Length, payload.Length, Hash(manifest), Hash(payload));
            int rejected = 0;
            RemoteUpdatePair Read(string release = RemoteUpdatePair.Trial, string? body = null,
                DownloadCheckpoint? observed = null, byte[]? verified = null)
            {
                using var a = File.Open(image, FileMode.Open, FileAccess.Read, FileShare.None);
                using var b = File.Open(body ?? data, FileMode.Open, FileAccess.Read, FileShare.None);
                return RemoteUpdatePair.ReadTrial(home, release, observed ?? receipt, a, b, verified ?? manifest);
            }
            void Reject(Func<RemoteUpdatePair> read)
            {
                try { read(); }
                catch (Exception ex) when (ex is FileNotFoundException or InvalidDataException) { rejected++; return; }
                throw new InvalidOperationException("Unexpected transfer candidate");
            }
            Reject(() => Read());
            File.WriteAllBytes(image, manifest);
            Reject(() => Read());
            File.WriteAllBytes(data, payload);
            File.WriteAllBytes(foreign, payload);
            Reject(() => Read(body: foreign));
            Reject(() => Read("fixture-view-update-2026.11.9"));
            Reject(() => Read("fixture-gameday-setup-2026.11.9"));
            Reject(() => Read("fixture-gameday-update-2026.7.21"));
            Reject(() => Read(GameDayReview.Release));
            Reject(() => Read(verified: new byte[manifest.Length]));
            Reject(() => Read(observed: receipt with { InstallerBytes = 0 }));
            Reject(() => Read(observed: receipt with { DataHash = Hash(manifest) }));
            File.WriteAllBytes(data, payload[..^1]);
            Reject(() => Read());
            File.WriteAllBytes(data, new byte[payload.Length]);
            Reject(() => Read());
            File.WriteAllBytes(data, payload);
            File.WriteAllBytes(image, new byte[manifest.Length]);
            Reject(() => Read());
            File.WriteAllBytes(image, manifest);
            var pair = Read();
            File.WriteAllBytes(data, new byte[payload.Length]);
            if (pair.Job != job || !pair.Manifest.SequenceEqual(manifest) || !pair.Data.SequenceEqual(payload))
                throw new InvalidDataException();
            Console.WriteLine($"PASS {rejected} invalid pairs rejected, one stable trial snapshot, no execution");
        }
        finally
        {
            var directory = new DirectoryInfo(home);
            if (directory.Parent?.FullName != Path.TrimEndingDirectorySeparator(Path.GetFullPath(Path.GetTempPath())) ||
                !directory.Name.StartsWith("link025-pair-", StringComparison.Ordinal)) throw new InvalidDataException();
            RemoteUpdatePair.CheckDirectory(home);
            directory.Delete(recursive: true);
        }
    }

    internal static void ReviewArchive()
    {
        // A production cache can never take the trial-key path. Even a verified
        // publisher inventory would still require the product installation checks.
        string root = Path.GetFullPath("target/qa-025");
        string name = Path.Combine(root, "GameDay_Update_2026.11.9.0");
        string image = name + ".exe.bin", body = name + ".nsisbin.bin";
        if (!File.Exists(image) || !File.Exists(body))
        {
            Console.WriteLine("SKIP local archive missing, no download or execution");
            return;
        }
        RemoteUpdatePair.CheckDirectory(root);
        using var a = File.OpenRead(image);
        using var b = File.OpenRead(body);
        var known = ReleaseReview.Update;
        RemoteUpdatePair.CheckPart(a, image, known.InstallerBytes, known.InstallerHash);
        RemoteUpdatePair.CheckPart(b, body, known.DataBytes, known.DataHash);
        string reason = ReleaseReview.Evaluate(known) switch {
            "publisher_missing" => "hash_unverified",
            null => "installer_unsupported",
            _ => throw new InvalidDataException("Publisher mismatch")
        };
        Console.WriteLine($"PASS offline EXE and NSISBIN {a.Length + b.Length} bytes, SHA-256 matched local records, {reason}, zero launches");
    }
}
