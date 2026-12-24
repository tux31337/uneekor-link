#nullable enable
using System;
using System.Collections.Generic;

namespace UneekorLauncher.Link.GameUpdates;

internal enum PermitReply { Unconfirmed, Denied, Granted }
internal enum StartReply { Unconfirmed, Rejected, Started }

// Only Start and Lookup may perform I/O. A pipe client drives these from a worker thread.
internal interface IGameUpdateHost
{
    bool IsCurrent(UpdateKey key);
    bool TryReserve(UpdateKey key);
    void Release(UpdateKey key);
    PermitReply Authorize(UpdateKey key);
    StartReply Start(UpdateKey key);
    InstallationReport? Lookup(UpdateKey key);
}

internal sealed class GameUpdateCoordinator(UpdateRelease release, IGameUpdateHost host, InstallSafety? safety = null)
{
    private readonly object gate = new();
    private readonly Dictionary<string, GameUpdateJob> jobs = new();
    private GameUpdateJob? current;
    private GameUpdateJob? pendingPermit;
    private bool exchanging;

    public bool RestoreDownload(UpdateKey key, UpdateStatus saved)
    {
        lock (gate)
            return current?.Key == key && current.Status.Seq == 1 && host.IsCurrent(key) &&
                current.RestoreDownload(saved);
    }

    public bool RestoreForLookup(UpdateKey key, long lastSeq)
    {
        lock (gate)
        {
            if (current != null || lastSeq < 1 || lastSeq > long.MaxValue - 2 ||
                key.ReleaseId != release.Id || string.IsNullOrWhiteSpace(key.JobId) ||
                !host.IsCurrent(key) || !host.TryReserve(key)) return false;
            current = new GameUpdateJob(key, release, lastSeq);
            jobs.Add(key.JobId, current);
            return true;
        }
    }

    public UpdateStatus? Accept(UpdateKey key, UpdateKey? retryOf = null)
    {
        lock (gate)
        {
            if (!host.IsCurrent(key) || key.ReleaseId != release.Id || string.IsNullOrWhiteSpace(key.JobId))
                return null;
            if (jobs.TryGetValue(key.JobId, out var previous))
                return previous.Key == key ? previous.Status : null;
            if (retryOf != current?.Key || safety?.Blocked() != null) return null;
            if (current != null && (!current.Status.CanRetry || key != current.Key with { JobId = key.JobId }))
                return null;

            current = new GameUpdateJob(key, release);
            jobs.Add(key.JobId, current);
            return current.Status;
        }
    }

    public UpdateStatus? Status(UpdateKey key)
    {
        lock (gate)
            return host.IsCurrent(key) && jobs.TryGetValue(key.JobId, out var job) && job.Key == key
                ? job.Status : null;
    }

    // A delayed worker callback must not append to a resumed transfer. A cancellation, however,
    // still applies to the same job when its last chunk has just arrived.
    private void Change(UpdateKey key, Action<GameUpdateJob> change, long? seq = null)
    {
        lock (gate)
        {
            if (current == null || current.Key != key || !host.IsCurrent(key) ||
                (seq != null && current.Status.Seq != seq)) return;
            change(current);
        }
    }

    public void Progress(UpdateKey key, long seq, long installer, long data) =>
        Change(key, job => job.Progress(installer, data), seq);

    public void Pause(UpdateKey key, long seq) => Change(key, job => job.Pause(seq, interrupted: false));
    public void Interrupt(UpdateKey key, long seq) => Change(key, job => job.Pause(seq, interrupted: true));
    public void Resume(UpdateKey key, long seq) => Change(key, job => job.Resume(), seq);
    public void Cancel(UpdateKey key) => Change(key, job => Stop(job, "canceled"));
    public void InvalidFiles(UpdateKey key) => Change(key, job => Stop(job, "file_corrupt"));

    private void Stop(GameUpdateJob job, string reason)
    {
        job.Stop(reason);
        if (pendingPermit != job) return;
        pendingPermit = null;
        host.Release(job.Key);
    }

    public void EndSession(UpdateKey key)
    {
        lock (gate)
        {
            if (current == null || current.Key != key) return;
            if (current.Status.CanCancel) Stop(current, "session_ended");
            else current.Unconfirmed();
        }
    }

    public void Verified(UpdateKey key, bool filesMatch, Action? checkPermission = null)
    {
        GameUpdateJob job;
        lock (gate)
        {
            if (current?.Key != key || current.Status.Phase != UpdatePhase.Verifying ||
                pendingPermit != null || !host.IsCurrent(key)) return;
            job = current;
            if (!filesMatch) { job.Stop("file_corrupt"); return; }
            if (safety?.Blocked() is { } blocked) { job.Stop(blocked); return; }
            if (!host.TryReserve(key)) { job.Stop("reserved"); return; }
            pendingPermit = job;
        }

        // Hold the launcher reservation while waiting for the Owner, never the coordinator
        // lock. Cancellation can release it and a late reply must not touch a new job.
        try
        {
            checkPermission?.Invoke();
            lock (gate)
            {
                if (pendingPermit != job) return;
                if (!host.IsCurrent(key)) { Stop(job, "session_ended"); return; }
                if (safety?.Blocked() is { } blocked) { Stop(job, blocked); return; }
                switch (host.Authorize(key))
                {
                    case PermitReply.Granted: job.Permit(); break;
                    case PermitReply.Denied: Stop(job, "permit_denied"); break;
                    default: job.Unconfirmed(); break;
                }
                pendingPermit = null;
            }
        }
        catch
        {
            lock (gate)
                if (pendingPermit == job) Stop(job, "permit_denied");
            // No start was sent. A failed permission check must not fault the
            // background worker or strand the launcher's reservation.
        }
    }

    public void Start(UpdateKey key) => Exchange(key, start: true);
    public void Check(UpdateKey key) => Change(key, job => job.Check());
    public void Lookup(UpdateKey key) => Exchange(key, start: false);

    private void Exchange(UpdateKey key, bool start)
    {
        long seq;
        lock (gate)
        {
            if (exchanging || current?.Key != key || !host.IsCurrent(key)) return;
            var phase = current.Status.Phase;
            if (start ? phase != UpdatePhase.Permitted : phase is not (UpdatePhase.Checking or UpdatePhase.Unknown))
                return;
            if (start && safety?.Blocked() is { } blocked)
            {
                current.StartResult(StartReply.Rejected, blocked);
                host.Release(key);
                return;
            }
            seq = current.Status.Seq;
            exchanging = true;
        }

        // A slow pipe must not block snapshots or session termination. A lost response
        // consumes the start attempt even when the service outcome is still unknown.
        StartReply reply = StartReply.Unconfirmed;
        InstallationReport? report = null;
        try
        {
            if (start) reply = host.Start(key);
            else report = host.Lookup(key);
        }
        finally
        {
            lock (gate)
            {
                exchanging = false;
                if (current.Key == key && current.Status.Seq == seq)
                {
                    if (!host.IsCurrent(key)) current.Unconfirmed();
                    else if (start) current.StartResult(reply);
                    else current.Resolve(report);
                    if (current.Status.Phase is UpdatePhase.Stopped or UpdatePhase.Completed or UpdatePhase.Failed)
                        host.Release(key);
                }
            }
        }
    }
}
