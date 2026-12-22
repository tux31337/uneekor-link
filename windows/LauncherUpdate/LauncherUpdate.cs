#nullable enable
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Software.Updates;

// Both entry points use the same launcher reservation, package and transaction.
// The caller supplies local consent or a final, job-bound Owner decision.
// Neither a transfer receipt nor a status query is a decision.
internal sealed class LauncherUpdate : IDisposable
{
    private readonly UpdatePlan plan;
    private readonly IInstallProduct product;
    private readonly InstallSafety safety;
    private readonly Action<string>? report;
    private LauncherActivity? reservation;
    private readonly object gate = new();
    internal UpdateOutcome? Recovery { get; }

    internal LauncherUpdate(UpdatePlan plan, IInstallProduct product, InstallSafety safety,
        Action<string>? report = null)
    {
        this.plan = plan;
        this.product = product;
        this.safety = safety;
        this.report = report;
        reservation = LauncherActivity.TryReserveGameUpdate(null);
        Recovery = reservation == null ? new(Guid.Empty, "update_in_progress") : Transaction().Recover();
        if (Recovery?.Reason != "repair_required") Release();
    }

    private UpdateTransaction Transaction(Action? onChecking = null) => new(plan, product, safety.Blocked, phase => {
        if (phase == "checking") onChecking?.Invoke();
        report?.Invoke(phase);
    });

    internal UpdateOutcome FromPc(Guid job, Action<int, Stream, CancellationToken> extract,
        Func<bool> consent, CancellationToken token) => Apply(job, "pc", extract, consent, token);

    internal UpdateOutcome? LookupPc(Guid job)
    {
        if (job == Guid.Empty) throw new ArgumentException(nameof(job));
        lock (gate) return reservation != null ? new(job, "repair_required") : Transaction().Lookup(job, "pc");
    }

    internal UpdateOutcome FromLink(UpdateKey key, Action<int, Stream, CancellationToken> extract,
        Func<UpdateKey, bool> finalPermit, CancellationToken token, Guid? requestKey = null, Action? onChecking = null)
    {
        if (key.ReleaseId != plan.Release || !Guid.TryParseExact(key.JobId, "D", out var job) ||
            job == Guid.Empty || string.IsNullOrWhiteSpace(key.Registration) ||
            string.IsNullOrWhiteSpace(key.User) || string.IsNullOrWhiteSpace(key.Session))
            return new(Guid.Empty, "state_changed");
        return Apply(job, Origin(key, requestKey), extract, () => finalPermit(key), token, onChecking);
    }

    private static string Origin(UpdateKey key, Guid? start) => Convert.ToHexString(SHA256.HashData(
        start == null ? JsonSerializer.SerializeToUtf8Bytes(new { key.Registration, key.User }) :
            JsonSerializer.SerializeToUtf8Bytes(new { key.Registration, key.User, key.Session, start })));

    internal UpdateOutcome? Lookup(UpdateKey key, Guid start)
    {
        lock (gate)
        {
            if (reservation != null) return new(Guid.Empty, "repair_required");
            if (plan.Release != key.ReleaseId || !Guid.TryParseExact(key.JobId, "D", out var job) || job == Guid.Empty)
                return new(Guid.Empty, "state_changed");
            return Transaction().Lookup(job, Origin(key, start));
        }
    }

    private UpdateOutcome Apply(Guid job, string origin, Action<int, Stream, CancellationToken> extract,
        Func<bool> authorize, CancellationToken token, Action? onChecking = null)
    {
        if (!Monitor.TryEnter(gate)) return new(job, "update_in_progress");
        try
        {
            if (reservation != null) return new(job, "repair_required");
            reservation = LauncherActivity.TryReserveGameUpdate(null);
            if (reservation == null) return new(job, "update_in_progress");
            bool hold = false;
            try
            {
                var result = Transaction(onChecking).Apply(job, origin, extract, authorize, token);
                hold = result.Reason == "repair_required";
                return result;
            }
            finally { if (!hold) Release(); }
        }
        finally { Monitor.Exit(gate); }
    }

    private void Release()
    {
        reservation?.Dispose();
        reservation = null;
    }

    public void Dispose() { lock (gate) Release(); }
}
