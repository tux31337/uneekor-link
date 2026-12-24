using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace UneekorLauncher.Link.GameUpdates;

// A checkpoint only detects a stale transfer or changed local bytes. The expected
// release and both complete-file hashes must come from outside the cache.
internal sealed record DownloadCheckpoint(string Binding, long InstallerBytes, long DataBytes,
    string InstallerHash, string DataHash)
{
    private const string Name = "download.json";

    internal static string Bind(UpdateKey key, DownloadFile installer, DownloadFile? data) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { key, installer, data })));

    internal static DownloadCheckpoint? Read(string root)
    {
        var file = new FileInfo(Path.Combine(root, Name));
        if (!file.Exists) return null;
        if (file.Length is < 1 or > 1024 || file.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("Invalid transfer record");
        try
        {
            return JsonSerializer.Deserialize<DownloadCheckpoint>(File.ReadAllBytes(file.FullName))
                ?? throw new InvalidDataException("Empty transfer record");
        }
        catch (JsonException error) { throw new InvalidDataException("Invalid transfer record", error); }
    }

    internal void Save(string root)
    {
        string path = Path.Combine(root, Name);
        // A process may have exited before the atomic replacement.
        string next = path + ".new";
        if (File.Exists(next))
        {
            if (File.GetAttributes(next).HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException("Unexpected checkpoint link");
            File.Delete(next);
        }
        using (var file = File.Open(next, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(file, this);
            file.Flush(true);
        }
        File.Move(next, path, overwrite: true);
    }
}
