#nullable enable
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace UneekorLauncher.Link.GameUpdates;

// The original window ID identifies the on-disk bytes only. Every incoming
// call is still bound to the current window, account and PC registration.
internal sealed class GameDayJournal(string root, string device, string account, string release = GameDayDownload.Release)
{
    internal sealed record Entry(UpdateKey Key, UpdateStatus Status, DownloadRequest[] Requests,
        [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
        bool Started = false, StagingPlan? Plan = null);
    private readonly byte[] scope = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
        new { device, account, release }));
    private string PathName => Path.Combine(root, Convert.ToHexString(scope) + ".job");
    private const int Limit = 1024 * 1024;

    internal void CheckRoot()
    {
        if (File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("Unexpected cache link");
    }

    internal Entry[] Load()
    {
        try
        {
            CheckRoot();
            var path = PathName;
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint) ||
                new FileInfo(path).Length is < 1 or > Limit) throw new InvalidDataException();
            var data = ProtectedData.Unprotect(File.ReadAllBytes(path), scope, DataProtectionScope.CurrentUser);
            var entries = JsonSerializer.Deserialize<Entry[]>(data);
            return entries is { Length: > 0 and <= 512 } ? entries : throw new InvalidDataException();
        }
        catch (FileNotFoundException) { return []; }
        catch (DirectoryNotFoundException) { return []; }
    }

    internal void Save(Entry[] entries)
    {
        Directory.CreateDirectory(root);
        CheckRoot();
        var data = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(entries), scope,
            DataProtectionScope.CurrentUser);
        if (data.Length > Limit) throw new InvalidDataException();
        string temp = PathName + "." + Guid.NewGuid().ToString("N") + ".tmp";
        using (var file = File.Open(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            file.Write(data);
            file.Flush(true);
        }
        File.Move(temp, PathName, overwrite: true);
    }

    internal void Forget()
    {
        if (!Directory.Exists(root)) return;
        CheckRoot();
        File.Delete(PathName);
    }
}
