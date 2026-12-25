#if GAME_INSTALL_TRIAL
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using Link025;
using UneekorLauncher.Link.GameUpdates;

// Only the current job can be resumed. Neither the issuer nor an apply request survives WPF.
internal sealed record InstallCheckpoint(string Device, string Account, UpdateKey Key, int Step,
    long Seq, Guid Start, Guid[] Lookups, GameRequest[]? Controls = null, UpdateStatus? Download = null,
    DownloadCheckpoint? Prefix = null)
{
    // The driver retains the last observation independently of the temporary profile.
    private sealed record Observation(Guid job_id, string release_id, long seq);

    private static byte[] Binding(string root) =>
        SHA256.HashData(File.ReadAllBytes(Path.Combine(root, "registration")));

    internal static InstallCheckpoint Load(string root, string observation)
    {
        var seen = JsonSerializer.Deserialize<Observation>(observation) ?? throw new InvalidDataException();
        var data = ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(root, "current")),
            Binding(root), DataProtectionScope.CurrentUser);
        var saved = JsonSerializer.Deserialize<InstallCheckpoint>(data) ?? throw new InvalidDataException();
        // WPF may have recorded a later transition before the previous HTTP response arrived.
        if (seen.job_id == Guid.Empty || seen.seq < 1 || saved.Seq < seen.seq || saved.Seq > long.MaxValue - 2 ||
            saved.Key == null || saved.Lookups == null || saved.Lookups.Length >= 256 ||
            saved.Lookups.Append(saved.Start).Distinct().Count() != saved.Lookups.Length + 1 ||
            saved.Key.JobId != seen.job_id.ToString("N") || saved.Key.ReleaseId != seen.release_id ||
            new Package(saved.Step).Digest != saved.Key.ReleaseId)
            throw new InvalidDataException("Stale installation checkpoint");
        var controls = saved.Controls ?? [];
        if (controls.Length + saved.Lookups.Length >= 256 ||
            controls.Any(r => r.job_id != seen.job_id.ToString() || r.action is not ("pause" or "resume")) ||
            controls.Select(r => r.request_key).Concat(saved.Lookups).Append(saved.Start).Distinct().Count() !=
                controls.Length + saved.Lookups.Length + 1 ||
            (saved.Download == null) != (saved.Prefix == null) ||
            (saved.Download != null && (saved.Download.Seq != saved.Seq || saved.Lookups.Length != 0)))
            throw new InvalidDataException("Invalid download checkpoint");
        return saved;
    }

    internal void Save(string root)
    {
        var data = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(this),
            Binding(root), DataProtectionScope.CurrentUser);
        string temp = Path.Combine(root, Guid.NewGuid().ToString("N") + ".tmp");
        Engine.Create(temp, data);
        File.Move(temp, Path.Combine(root, "current"), overwrite: true);
    }
}
#endif
