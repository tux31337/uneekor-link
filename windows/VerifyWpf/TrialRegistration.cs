#if LAUNCHER_DOWNLOADS && GAME_UPDATE_TRIAL
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using Link025.Approval;
using UneekorLauncher.Software.Updates;

// Only the local QA control pipe can simulate PC choices. This disposable
// record is never a Windows task, an elevation grant or a product trust root.
internal sealed class TrialRegistration
{
    private sealed record Entry(string Owner, string Helper, bool Enabled);
    private readonly string path;
    private readonly string helper;
    private readonly string owner;
    private readonly string digest;

    internal TrialRegistration()
    {
        if (!RemoteUpdaterTrial.Enabled ||
            !new DirectoryInfo(AppContext.BaseDirectory).Name.StartsWith("uneekor-link-smoke-", StringComparison.Ordinal))
            throw new InvalidOperationException();
        using var user = WindowsIdentity.GetCurrent();
        owner = user.User!.Value;
        digest = Program.Required("LINK_TEST_UPDATER_SHA256");
        string directory = Path.Combine(AppContext.BaseDirectory, "updater");
        RemoteUpdatePair.CheckDirectory(directory);
        path = Path.Combine(directory, "registration.json");
        helper = Path.Combine(directory, "UneekorGameUpdater.exe");
    }

    private Registration Read()
    {
        var file = new FileInfo(path);
        if (!file.Exists) return Registration.Absent;
        if (file.Length is < 1 or > 512 || file.Attributes.HasFlag(FileAttributes.ReparsePoint)) return Registration.Foreign;
        Entry? entry;
        try { entry = JsonSerializer.Deserialize<Entry>(File.ReadAllBytes(path)); }
        catch (JsonException) { return Registration.Foreign; }
        if (entry?.Owner != owner) return Registration.Foreign;
        if (entry.Helper != digest) return Registration.Damaged;
        return entry.Enabled ? Registration.Enabled : Registration.Disabled;
    }

    private bool HelperMatches()
    {
        RemoteUpdatePair.CheckDirectory(Path.GetDirectoryName(helper)!);
        if (!File.Exists(helper) || File.GetAttributes(helper).HasFlag(FileAttributes.ReparsePoint)) return false;
        using var image = File.Open(helper, FileMode.Open, FileAccess.Read, FileShare.Read);
        return Convert.ToHexString(SHA256.HashData(image)) == digest;
    }

    internal void EnsureEnabled()
    {
        try
        {
            var state = Read();
            // Keep the PC's explicit choice even when eligibility is checked again at the grant.
            if (state == Registration.Disabled) throw new UpdateBlocked("update_disabled");
            if (state != Registration.Enabled || !HelperMatches()) throw new UpdateBlocked("prerequisites_required");
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            throw new UpdateBlocked("check_failed");
        }
    }

    internal string Apply(Change change)
    {
        var state = Read();
        var operation = SetupPolicy.Plan(state, change, state != Registration.Foreign, consent: true);
        if (operation is Operation.Register or Operation.Restore or Operation.Disable)
        {
            if (operation != Operation.Disable && !HelperMatches()) return Operation.Block.ToString();
            var next = path + ".new";
            using (var file = File.Open(next, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(file, new Entry(owner, digest, operation != Operation.Disable));
                file.Flush(true);
            }
            File.Move(next, path, overwrite: state != Registration.Absent);
        }
        else if (operation == Operation.Remove) File.Delete(path);
        return operation.ToString();
    }
}
#endif
