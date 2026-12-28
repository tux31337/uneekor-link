#nullable enable
using System;

namespace UneekorLauncher.Link.GameUpdates;

internal enum UpdatePhase
{
    Downloading, Paused, Interrupted, Verifying, Permitted, Installing, Checking,
    Unknown, Stopped, Failed, RepairRequired, RebootRequired, Completed, Downloaded, Queued, InstallWait
}

// Only the status crosses the UI boundary. The local binding stays on the PC.
internal sealed record UpdateKey(string Registration, string User, string Session, string JobId, string ReleaseId);
internal sealed record UpdateRelease(string Id, string From, string Target, long InstallerSize, long DataSize,
    string Product = "GameDay");
internal sealed record UpdateStatus(string JobId, string ReleaseId, long Seq, UpdatePhase Phase,
    long Received, long Total, string? Reason = null, string? Version = null, long? ObservedAtMs = null)
{
    internal int Percent => (int)(100m * Received / Total);
    // The wire counters stay full after transfer, including while waiting for the installer.
    internal int? DownloadPercent => Phase is UpdatePhase.Downloading or UpdatePhase.Paused or UpdatePhase.Interrupted
        ? Percent : null;
    internal bool Indeterminate => Phase == UpdatePhase.Verifying || InstallingOrChecking;
    internal bool InstallingOrChecking => Phase is UpdatePhase.Permitted or UpdatePhase.Installing or UpdatePhase.Checking;
    internal bool Busy => CanCancel || InstallingOrChecking;
    internal string WirePhase => Phase switch {
        UpdatePhase.Permitted => "verifying",
        UpdatePhase.InstallWait => "install_wait",
        UpdatePhase.RepairRequired => "repair_required",
        _ => Phase.ToString().ToLowerInvariant()
    };
    internal bool CanCancel => Phase is UpdatePhase.Queued or UpdatePhase.InstallWait or UpdatePhase.Downloading or UpdatePhase.Paused
        or UpdatePhase.Interrupted or UpdatePhase.Verifying;
    internal bool CanRetry => Phase == UpdatePhase.Failed || (Phase == UpdatePhase.Stopped && Reason != "session_ended");
}

internal sealed record InstallationReport(UpdateKey Key, int? ExitCode, string Product,
    string Main, string Shipping, bool ContentMatches, string LauncherUser, string LauncherVersion,
    bool PreviousIntact, long ObservedAtMs);

internal sealed partial class GameUpdateJob
{
    private readonly UpdateRelease release;
    internal string? QueueOwner { get; init; }
    internal Guid Group { get; init; }
    private long downloadingSince = 1;

    internal void Enqueue(bool initial)
    {
        if (initial) Status = Status with { Phase = UpdatePhase.Queued };
        else Move(UpdatePhase.Queued);
        downloadingSince = Status.Seq;
    }

    internal void Dequeue() => Move(Status.Received == Status.Total ? UpdatePhase.Verifying : UpdatePhase.Downloading);
    internal void WaitForInstall() => Move(UpdatePhase.InstallWait);
    internal void VerifyInstall() => Move(UpdatePhase.Verifying);
    internal UpdateKey Key { get; }
    internal UpdateStatus Status { get; private set; }

    internal GameUpdateJob(UpdateKey key, UpdateRelease release, long? recoverySeq = null)
    {
        if (release.InstallerSize <= 0 || release.DataSize < 0)
            throw new ArgumentOutOfRangeException(nameof(release));
        Key = key;
        this.release = release;
        long total = checked(release.InstallerSize + release.DataSize);
        Status = recoverySeq is long seq
            ? new(key.JobId, key.ReleaseId, checked(seq + 1), UpdatePhase.Unknown, total, total, "permit_unconfirmed")
            : new(key.JobId, key.ReleaseId, 1, UpdatePhase.Downloading, 0, total);
    }

    private void Move(UpdatePhase phase, string? reason = null, string? version = null,
        long? observedAtMs = null, long? received = null)
    {
        Status = Status with
        {
            Seq = Status.Seq + 1, Phase = phase, Reason = reason, Version = version,
            ObservedAtMs = observedAtMs, Received = received ?? Status.Received
        };
    }

    internal void Progress(long installer, long data)
    {
        if (Status.Phase != UpdatePhase.Downloading ||
            installer < 0 || installer > release.InstallerSize || data < 0 || data > release.DataSize ||
            (installer < release.InstallerSize && data != 0)) return;
        long received = installer + data;
        if (received <= Status.Received) return;
        Move(received == Status.Total ? UpdatePhase.Verifying : UpdatePhase.Downloading, received: received);
    }

    internal bool RestoreDownload(UpdateStatus saved)
    {
        if (saved.JobId != Key.JobId || saved.ReleaseId != Key.ReleaseId ||
            saved.Seq < 1 || saved.Seq >= int.MaxValue || saved.Total != Status.Total ||
            saved.Reason != null || saved.Version != null || saved.ObservedAtMs != null ||
            saved.Received < 0 || saved.Received >= saved.Total ||
            saved.Phase is not (UpdatePhase.Downloading or UpdatePhase.Paused or UpdatePhase.Interrupted) &&
                !(QueueOwner != null && saved.Phase == UpdatePhase.Queued))
            return false;
        Status = saved;
        if (saved.Phase is UpdatePhase.Downloading or UpdatePhase.Queued) Move(UpdatePhase.Interrupted);
        return true;
    }

    // Staging can only recover bytes. A completed download must be hashed again,
    // and no installation state, result or permit can enter through this journal.
    internal bool RestoreStaging(UpdateStatus saved, bool historical = false)
    {
        if (RestoreDownload(saved)) return true;
        if (saved.JobId != Key.JobId || saved.ReleaseId != Key.ReleaseId || saved.Total != Status.Total ||
            saved.Seq < 1 || saved.Seq >= int.MaxValue || saved.Version != null || saved.ObservedAtMs != null ||
            saved.Received < 0 || saved.Received > Status.Total) return false;
        if (saved.Phase == UpdatePhase.Stopped && saved.Reason != null) Status = saved;
        else if (historical && saved.Phase == UpdatePhase.Downloaded && saved.Received == saved.Total &&
            saved.Reason == "hash_unverified") Status = saved;
        else if (saved.Received == saved.Total &&
            ((saved.Phase == UpdatePhase.Downloaded && saved.Reason == "hash_unverified") ||
             (saved.Phase == UpdatePhase.Verifying && saved.Reason == null)))
            Status = saved with { Phase = UpdatePhase.Verifying, Reason = null, Seq = saved.Seq + 1 };
        else return false;
        return true;
    }

    internal void Pause(long seq, bool interrupted)
    {
        // A tap can cross another chunk in the same transfer, but never a pause/resume cycle.
        if ((Status.Phase is UpdatePhase.Downloading or UpdatePhase.Queued or UpdatePhase.InstallWait ||
             (interrupted && QueueOwner != null && Status.Phase == UpdatePhase.Verifying)) &&
            seq >= downloadingSince && seq <= Status.Seq)
            Move(interrupted ? UpdatePhase.Interrupted : UpdatePhase.Paused);
    }

    internal void Resume()
    {
        if (Status.Phase is not (UpdatePhase.Paused or UpdatePhase.Interrupted)) return;
        Move(UpdatePhase.Downloading);
        downloadingSince = Status.Seq;
    }

    internal void Stop(string reason)
    {
        if (Status.CanCancel) Move(UpdatePhase.Stopped, reason);
    }

    internal void Permit()
    {
        if (Status.Phase == UpdatePhase.Verifying) Move(UpdatePhase.Permitted);
    }

    internal void Downloaded()
    {
        if (Status.Phase == UpdatePhase.Verifying) Move(UpdatePhase.Downloaded, "hash_unverified");
    }

    internal void StartResult(StartReply reply, string reason = "start_rejected")
    {
        if (Status.Phase != UpdatePhase.Permitted) return;
        if (reply == StartReply.Started) Move(UpdatePhase.Installing);
        else if (reply == StartReply.Rejected) Move(UpdatePhase.Stopped, reason);
        else Unconfirmed();
    }

    internal void Check()
    {
        if (Status.Phase == UpdatePhase.Installing) Move(UpdatePhase.Checking);
    }

    internal void Unconfirmed()
    {
        if (Status.Phase is UpdatePhase.Verifying or UpdatePhase.Permitted or UpdatePhase.Installing or UpdatePhase.Checking)
            Move(UpdatePhase.Unknown, "permit_unconfirmed");
    }

    internal void Resolve(InstallationReport? report)
    {
        if (Status.Phase is not (UpdatePhase.Checking or UpdatePhase.Unknown)) return;
        if (report?.Key != Key || report.ExitCode == null)
            Unconfirmed();
        else if (report.ExitCode == 3010)
            Move(UpdatePhase.RebootRequired, "reboot_required");
        else if (report.ExitCode != 0)
        {
            if (report.PreviousIntact && report.Product == release.Product && report.Main == release.From &&
                report.Shipping == release.From && report.LauncherUser == Key.User && report.LauncherVersion == release.From)
                Move(UpdatePhase.Failed, "installer_failed");
            else
                Move(UpdatePhase.RepairRequired, "previous_unconfirmed");
        }
        else if (report.Product != release.Product || report.Main != release.Target ||
            report.Shipping != release.Target || !report.ContentMatches)
            Move(UpdatePhase.RepairRequired, "installed_files");
        else if (report.LauncherUser != Key.User || report.LauncherVersion != release.Target)
            Move(UpdatePhase.RepairRequired, "user_registration");
        else
            Move(UpdatePhase.Completed, version: release.Target, observedAtMs: report.ObservedAtMs);
    }
}
