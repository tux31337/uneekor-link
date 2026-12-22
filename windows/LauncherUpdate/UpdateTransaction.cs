#nullable enable
using System;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;

namespace UneekorLauncher.Software.Updates;

internal sealed record UpdatePlan(string Product, string Release, Version Target, UpdateFile[] Files,
    string? DisabledReason = null);
internal sealed record UpdateOutcome(Guid Job, string Reason, Version? Version = null);
internal sealed class UpdateBlocked(string reason) : Exception(reason);

// Each product owns its registration format and executable checks. Journal
// entries never provide paths, registry names or commands to the updater.
internal interface IInstallProduct
{
    string Root { get; }
    void Confirm(Version expected);
}

internal interface IInstalledProduct : IInstallProduct
{
    string[] ReadVersions();
    void SetVersion(int index, string value);
}

internal sealed partial class UpdateTransaction(UpdatePlan plan, IInstallProduct destination,
    Func<string?> blocked, Action<string>? report = null)
{
    private IInstalledProduct product => (IInstalledProduct)destination;
    private sealed record Record(Guid Job, string Origin, string[] Versions, Fingerprint?[]? Originals = null,
        UpdateOutcome? Outcome = null, string? Tree = null);

    private readonly byte[] scope = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
        new { format = destination is ISetupProduct ? 2 : 1, destination.Root, plan }));
    private readonly UpdateFiles disk = new();
    private string Pending => disk.Work("pending");
    private string Result(Guid job) => disk.Work(job.ToString("N") + ".result");
    private string Target => plan.Target.ToString();

    private Record? Load(string path)
    {
        using var file = UpdateFiles.Existing(path);
        if (file == null) return null;
        // CryptUnprotectData can accept trailing bytes. Require an exact frame.
        if (file.Length is < 5 or > 1048580) throw new InvalidDataException();
        Span<byte> length = stackalloc byte[4];
        file.ReadExactly(length);
        Require(BitConverter.ToInt32(length) == file.Length - length.Length);
        var bytes = new byte[file.Length - length.Length];
        file.ReadExactly(bytes);
        var clear = ProtectedData.Unprotect(bytes, scope, DataProtectionScope.CurrentUser);
        var record = JsonSerializer.Deserialize<Record>(clear);
        if (record == null || record.Job == Guid.Empty || record.Versions.Length == 0 ||
            (record.Originals != null && record.Originals.Length != plan.Files.Length) ||
            (record.Outcome != null && record.Outcome.Job != record.Job))
            throw new InvalidDataException();
        return record;
    }

    private void Save(string path, Record record, bool overwrite = false)
    {
        string temp = disk.Work("writing");
        UpdateFiles.Remove(temp);
        using (var file = UpdateFiles.Create(temp))
        {
            var bytes = ProtectedData.Protect(JsonSerializer.SerializeToUtf8Bytes(record), scope,
                DataProtectionScope.CurrentUser);
            if (bytes.Length > 1048576) throw new InvalidDataException();
            file.Write(BitConverter.GetBytes(bytes.Length));
            file.Write(bytes);
            file.Flush(true);
        }
        File.Move(temp, path, overwrite);
    }

    private UpdateOutcome? Previous(Guid job, string origin)
    {
        var saved = Load(Result(job));
        if (saved == null) return null;
        if (saved.Job != job || saved.Outcome == null) throw new InvalidDataException();
        if (saved.Origin != origin) return new(job, "state_changed");
        return saved.Outcome;
    }

    private void Cleanup()
    {
        for (int i = 0; i < plan.Files.Length; ++i)
        {
            UpdateFiles.Remove(disk.Stage(i));
            UpdateFiles.Remove(disk.Backup(i));
        }
        UpdateFiles.Remove(disk.Work("writing"));
        UpdateFiles.Remove(Pending);
    }

    private UpdateOutcome Finish(Record state, string reason, Version? version = null)
    {
        var outcome = new UpdateOutcome(state.Job, reason, version);
        // Commit before discarding backups. A crash after this rename must
        // finish cleanup, never roll back a confirmed update or run it again.
        Save(Result(state.Job), state with { Outcome = outcome });
        report?.Invoke("recorded");
        if (destination is ISetupProduct setup && reason == "completed") setup.Commit(state.Job);
        Cleanup();
        return outcome;
    }

    private static string Failure(Exception error) => error switch
    {
        UpdateBlocked => error.Message,
        OperationCanceledException => "canceled",
        UnauthorizedAccessException => "permission_denied",
        InvalidDataException => "file_corrupt",
        _ => "check_failed"
    };

    private static void Require(bool matches)
    {
        if (!matches) throw new InvalidDataException("Unexpected update state");
    }

    private void Check(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (blocked() is { } reason) throw new UpdateBlocked(reason);
    }

    private void Replace(string source, Fingerprint next, string path, Fingerprint previous,
        CancellationToken token, bool restoring = false)
    {
        for (int attempt = 0; ; ++attempt)
        {
            Require(disk.Measure(path, token) == previous);
            Require(disk.Measure(source, token) == next);
            if (!restoring) Check(token);
            try
            {
                File.Replace(source, path, null);
                return;
            }
            catch (IOException error) when (error.HResult == unchecked((int)0x80070497) && attempt < 3)
            {
                // ERROR_UNABLE_TO_REMOVE_REPLACED (1175) can be transient.
                // Only retry this rename if both files still match exactly.
                Thread.Sleep(40 << attempt);
            }
        }
    }

    private void Restore(Record state)
    {
        if (state.Originals is not { } old) return; // Staging never touches the installation.
        var current = product.ReadVersions();
        Require(current.Length == state.Versions.Length);
        for (int i = 0; i < current.Length; ++i)
            Require(current[i] == state.Versions[i] || current[i] == Target);

        // Verify the whole recovery set before touching it. A foreign write
        // or missing backup must leave the evidence in place for repair.
        for (int i = 0; i < old.Length; ++i)
        {
            var value = disk.Measure(disk.Paths[i]);
            if (value == old[i]) continue;
            Require(value == plan.Files[i].Expected || value == null);
            if (old[i] != null) Require(disk.Measure(disk.Backup(i)) == old[i]);
        }
        for (int i = old.Length - 1; i >= 0; --i)
        {
            string path = disk.Paths[i];
            var value = disk.Measure(path);
            if (value == old[i]) continue;
            Require(value == plan.Files[i].Expected || value == null);
            if (old[i] == null) UpdateFiles.Remove(path);
            else
            {
                string copy = disk.Backup(i);
                if (value == null)
                {
                    Require(disk.Measure(copy) == old[i]);
                    File.Move(copy, path);
                }
                else Replace(copy, old[i]!, path, value, default, restoring: true);
            }
            Require(disk.Measure(path) == old[i]);
            report?.Invoke("restored");
        }
        for (int i = 0; i < current.Length; ++i)
            if (current[i] != state.Versions[i]) product.SetVersion(i, state.Versions[i]);
        Require(product.ReadVersions().SequenceEqual(state.Versions));
        product.Confirm(Version.Parse(state.Versions[0]));
    }

    private UpdateOutcome Resolve(Record state, string failure)
    {
        if (Previous(state.Job, state.Origin) is { } done)
        {
            Require(done.Reason != "state_changed");
            if (destination is ISetupProduct setup && done.Reason == "completed") setup.Commit(state.Job);
            Cleanup();
            return done;
        }
        if (destination is ISetupProduct fresh) RestoreSetup(fresh, state);
        else Restore(state);
        return Finish(state, failure);
    }

    // Called on updater startup, before accepting work. Recovery never needs
    // the package, a new permit, or an intact pair of game executables.
    internal UpdateOutcome? Recover() => Run(Guid.Empty, "", null, null, default);

    internal UpdateOutcome? Lookup(Guid job, string origin) => Run(job, origin, null, null, default);

    internal UpdateOutcome Apply(Guid job, string origin, Action<int, Stream, CancellationToken> extract,
        Func<bool> authorize, CancellationToken token) =>
        job == Guid.Empty ? throw new ArgumentException(nameof(job)) : Run(job, origin, extract, authorize, token)!;

    private UpdateOutcome? Run(Guid job, string origin, Action<int, Stream, CancellationToken>? extract,
        Func<bool>? authorize, CancellationToken token)
    {
        bool unresolved = false;
        using (disk)
        {
            try
            {
                if (plan.DisabledReason != null) return new(job, plan.DisabledReason);
                if (!disk.Open(destination.Root, plan.Files, recoverOnly: extract == null, setup: destination is ISetupProduct))
                    return null;
                unresolved = true;
                if (extract == null && job != Guid.Empty) return Previous(job, origin);
                if (Load(Pending) is { } pending)
                {
                    if ((pending.Originals != null || pending.Tree != null) &&
                        Previous(pending.Job, pending.Origin) == null) Check(default);
                    var recovered = Resolve(pending, "interrupted");
                    if (job == Guid.Empty || (job == recovered.Job && origin == pending.Origin)) return recovered;
                    return new(job, "state_changed");
                }
                if (disk.HasOrphans()) throw new InvalidDataException("Missing recovery record");
                if (job == Guid.Empty) return null;
                if (Previous(job, origin) is { } prior) return prior;
                unresolved = false;
                Check(token);
                if (destination is ISetupProduct setup)
                    return ApplySetup(setup, job, origin, extract!, authorize!, token);
                var versions = product.ReadVersions();
                var before = Version.Parse(versions[0]);
                if (before >= plan.Target || versions.Any(v => Version.Parse(v) != before))
                    throw new UpdateBlocked("release_changed");
                long required = 256L * 1024 * 1024;
                for (int i = 0; i < plan.Files.Length; ++i)
                {
                    using var existing = UpdateFiles.Existing(disk.Paths[i]);
                    required = checked(required + (existing?.Length ?? 0) + plan.Files[i].Expected.Size);
                }
                if (new DriveInfo(product.Root[..3]).AvailableFreeSpace < required)
                    throw new UpdateBlocked("disk_full");
                product.Confirm(before);

                var state = new Record(job, origin, versions);
                Save(Pending, state);
                unresolved = true;
                try
                {
                    var originals = new Fingerprint?[plan.Files.Length];
                    for (int i = 0; i < plan.Files.Length; ++i)
                    {
                        token.ThrowIfCancellationRequested();
                        using (var staged = UpdateFiles.Create(disk.Stage(i)))
                        {
                            extract!(i, staged, token);
                            staged.Flush(true);
                        }
                        originals[i] = disk.Measure(disk.Paths[i], token, disk.Backup(i));
                    }
                    report?.Invoke("prepared");
                    Check(token);
                    product.Confirm(before);
                    Require(product.ReadVersions().SequenceEqual(versions));
                    for (int i = 0; i < plan.Files.Length; ++i)
                    {
                        Require(disk.Measure(disk.Paths[i], token) == originals[i]);
                        Require(disk.Measure(disk.Stage(i), token) == plan.Files[i].Expected);
                        Require(disk.Measure(disk.Backup(i), token) == originals[i]);
                    }
                    Check(token);
                    if (!authorize!()) throw new UpdateBlocked("permit_denied");
                    Check(token);
                    // No live write until the original fingerprints and both
                    // registration values can survive a process termination.
                    state = state with { Originals = originals };
                    Save(Pending, state, overwrite: true);
                    report?.Invoke("applying");
                    for (int i = 0; i < plan.Files.Length; ++i)
                    {
                        string path = disk.Paths[i];
                        if (originals[i] is { } previous)
                            Replace(disk.Stage(i), plan.Files[i].Expected, path, previous, token);
                        else
                        {
                            Require(disk.Measure(disk.Stage(i), token) == plan.Files[i].Expected);
                            Check(token);
                            File.Move(disk.Stage(i), path);
                        }
                        report?.Invoke("replaced");
                    }
                    for (int i = 0; i < plan.Files.Length; ++i)
                        Require(disk.Measure(disk.Paths[i], token) == plan.Files[i].Expected);
                    Require(product.ReadVersions().SequenceEqual(versions));
                    for (int i = 0; i < versions.Length; ++i)
                    {
                        Check(token);
                        product.SetVersion(i, Target);
                        report?.Invoke("registered");
                    }
                    Require(product.ReadVersions().SequenceEqual(versions.Select(_ => Target)));
                    report?.Invoke("checking");
                    product.Confirm(plan.Target);
                    Check(token);
                    return Finish(state, "completed", plan.Target);
                }
                catch (Exception error)
                {
                    return Resolve(Load(Pending) ?? throw new InvalidDataException(), Failure(error));
                }
            }
            catch (Exception error)
            {
                return new(job, unresolved ? "repair_required" : Failure(error));
            }
        }
    }
}
