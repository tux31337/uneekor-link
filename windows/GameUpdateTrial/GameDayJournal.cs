#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;

namespace UneekorLauncher.Link.GameUpdates;

// The original window ID identifies the on-disk bytes only. Every incoming
// call is still bound to the current window, account and PC registration.
internal sealed class GameDayJournal(string root, string device, string account, string release = GameDayDownload.Release)
{
    internal sealed record Files(string InstallerHash, string DataHash, bool Shared)
    {
        internal bool Matches(DownloadCheckpoint receipt) =>
            receipt.InstallerHash == InstallerHash && receipt.DataHash == DataHash;
    }
    internal sealed record Entry(UpdateKey Key, UpdateStatus Status, DownloadRequest[] Requests,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
        bool Started = false, StagingPlan? Plan = null,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        Files? Staged = null, string? QueueOwner = null, Guid Group = default, bool PcFile = false);
    private static byte[] Scope(string device, string account, string release) =>
        SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new { device, account, release }));
    private readonly byte[] scope = Scope(device, account, release);
    private string PathName => Path.Combine(root, Convert.ToHexString(scope) + ".job");
    private const int Limit = 1024 * 1024;

    internal void CheckRoot()
    {
        if (File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("Unexpected cache link");
    }

    private static Entry[] Read(string path, byte[] entropy)
    {
        if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        // A catalog scan must not prevent a worker from replacing its checkpoint.
        byte[] snapshot;
        using (var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
        {
            var length = file.Length;
            if (length is < 1 or > Limit) throw new InvalidDataException();
            snapshot = new byte[(int)length];
            file.ReadExactly(snapshot);
        }
        var data = ProtectedData.Unprotect(snapshot, entropy, DataProtectionScope.CurrentUser);
        var entries = JsonSerializer.Deserialize<Entry[]>(data);
        return entries is { Length: > 0 and <= 512 } ? entries : throw new InvalidDataException();
    }

    internal Entry[] Load()
    {
        try
        {
            CheckRoot();
            return Read(PathName, scope);
        }
        catch (FileNotFoundException) { return []; }
        catch (DirectoryNotFoundException) { return []; }
    }

    // Older downloads have no separate file index. The filename is the original
    // DPAPI entropy. Only emit physical file identities, never another login's
    // requests, session, control state or authorization.
    internal static IEnumerable<(string Folder, string Binding, Files? Hashes)> Completed(
        string root, string device, StagingPlan plan, PackageDownload package)
    {
        foreach (var path in Directory.EnumerateFiles(root, "*.job"))
        {
            var name = Path.GetFileNameWithoutExtension(path);
            if (name.Length != 64 || !Array.TrueForAll(name.ToCharArray(), char.IsAsciiHexDigit)) continue;
            var entropy = Convert.FromHexString(name);
            Entry[] entries;
            try { entries = Read(path, entropy); }
            catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException or
                CryptographicException or JsonException) { continue; }

            var owner = entries[0]?.Key;
            if (owner?.Registration != device || string.IsNullOrWhiteSpace(owner.User) ||
                !entropy.AsSpan().SequenceEqual(Scope(device, owner.User, GameDayDownload.Release))) continue;
            foreach (var entry in entries)
            {
                if (entry?.Key is not { } key || key.Registration != device || key.User != owner.User ||
                    !Guid.TryParseExact(key.JobId, "D", out var id) || id == Guid.Empty ||
                    !Guid.TryParseExact(key.Session, "D", out _) || entry.Started || entry.Staged?.Shared == true ||
                    entry.Plan is not { } saved || key.ReleaseId != saved.Id || !GameDayDownload.SamePackage(saved, plan))
                    continue;
                if (entry.Status is not { Phase: UpdatePhase.Downloaded, Reason: "hash_unverified", Version: null,
                        ObservedAtMs: null, Seq: > 0 and < int.MaxValue } status ||
                    entry.Requests is not [{ action: "start" } start, ..] || start.release_id != key.ReleaseId ||
                    start.request_key == Guid.Empty || status.JobId != key.JobId || status.ReleaseId != key.ReleaseId ||
                    status.Received != status.Total || status.Total != plan.Installer.Size + (plan.Data?.Size ?? 0)) continue;
                yield return (Path.Combine(root, key.JobId), package.Binding(key), entry.Staged);
            }
        }
    }

    internal void Save(Entry[] entries)
    {
        Directory.CreateDirectory(root);
        CheckRoot();
        var data = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(entries), scope,
            DataProtectionScope.CurrentUser);
        if (data.Length > Limit) throw new InvalidDataException();
        string temp = PathName + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var file = File.Open(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        try
        {
            using (file)
            {
                file.Write(data);
                file.Flush(true);
            }
            // A Windows reader can keep the old file open for hundreds of ms under load.
            // Retry only the rename for a bounded 1.06 s under the queue lock. A permanent
            // failure must still leave the previous journal authoritative.
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    File.Move(temp, PathName, overwrite: true);
                    return;
                }
                catch (Exception error) when (attempt < 8 && error is IOException or UnauthorizedAccessException &&
                    (error.HResult & 0xffff) is 5 or 32 or 33)
                {
                    Thread.Sleep(Math.Min(10 << attempt, 250));
                }
            }
        }
        catch
        {
            try { File.Delete(temp); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
            throw;
        }
    }

    internal void Forget()
    {
        if (!Directory.Exists(root)) return;
        CheckRoot();
        File.Delete(PathName);
    }
}
