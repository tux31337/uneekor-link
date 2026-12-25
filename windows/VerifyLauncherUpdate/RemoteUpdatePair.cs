using System;
using System.IO;
using System.Security.Cryptography;
using UneekorLauncher.Link.GameUpdates;

// The two open streams belong to one download. Never reopen a path supplied by
// the requester. A cache receipt is a consistency check, not a publisher approval.
internal sealed record RemoteUpdatePair(Guid Job, byte[] Manifest, byte[] Data)
{
    internal const string Trial = "fixture-gameday-update-2026.11.9";

    internal static RemoteUpdatePair ReadTrial(string home, string release, DownloadCheckpoint receipt,
        Stream installer, Stream data, byte[] signedManifest)
    {
        if (release != Trial || installer is not FileStream image || data is not FileStream body ||
            !Guid.TryParseExact(Directory.GetParent(image.Name)?.Name, "D", out var job) || job == Guid.Empty ||
            receipt.InstallerBytes != 16384 || receipt.DataBytes != 262144 || signedManifest.Length != 16384)
            throw new InvalidDataException();
        string jobs = Path.Combine(home, "jobs");
        string folder = Path.Combine(jobs, job.ToString("D"));
        CheckDirectory(home);
        CheckDirectory(jobs);
        CheckDirectory(folder);
        var manifest = new byte[16384];
        var bytes = new byte[262144];
        CheckPart(image, Path.Combine(folder, "installer.part"), receipt.InstallerBytes, receipt.InstallerHash, manifest);
        if (!manifest.AsSpan().SequenceEqual(signedManifest)) throw new InvalidDataException();
        CheckPart(body, Path.Combine(folder, "data.part"), receipt.DataBytes, receipt.DataHash, bytes);
        return new(job, manifest, bytes);
    }

    internal static void CheckDirectory(string path)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
            throw new InvalidDataException();
    }

    internal static void CheckPart(FileStream file, string expected, long length, string digest, byte[]? snapshot = null)
    {
        if (file.Name != Path.GetFullPath(expected) || file.Length != length || file.Position != 0 ||
            File.GetAttributes(file.Name).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        try
        {
            // Large release files are hashed as streams and never materialized in memory.
            if (snapshot != null)
            {
                if (snapshot.LongLength != length) throw new InvalidDataException();
                file.ReadExactly(snapshot);
            }
            var actual = snapshot == null ? SHA256.HashData(file) : SHA256.HashData(snapshot);
            if (file.Position != length || file.Length != length || Convert.ToHexString(actual) != digest)
                throw new InvalidDataException();
        }
        finally { file.Position = 0; }
    }
}
