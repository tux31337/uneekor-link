#nullable enable
using System;
using System.IO;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal interface ICatalogInstaller
{
    bool Available(StagingPlan plan);
    Task<int> Execute(StagingPlan plan, string folder, Guid job, Func<Task<long>> permit, Action started, CancellationToken stop);
}

internal sealed partial class GameUpdateJob
{
    internal static bool SetupRelease(string? release) => release is
#if LINK_PRODUCT_TRIAL
        ProductTrial.RefineSetup or ProductTrial.PlusSetup or ProductTrial.GameSetup or ProductTrial.AimySetup or
#endif
#if LINK_GAME_SERVICE
        GameDayPackage.Release or AimyPackage.SetupId or
#if !LINK_PRODUCT_TRIAL
        RefineSetupPackage.Basic or RefineSetupPackage.Plus or
#endif
#endif
        ViewPackage.ViewRelease;

    internal static bool Supported(StagingPlan? plan) =>
#if LINK_PRODUCT_TRIAL
        ProductTrial.Matches(plan) ||
#endif
#if LINK_GAME_SERVICE
        RefineClient.GameDaySetup(plan) || RefineClient.UnifiedSetup(plan) || RefineClient.Aimy(plan) != null ||
#endif
        plan is
        { Id: RefinePackage.Release, From: "2.4.2", Version: "2.4.3", Data: not null, Payload: not null } or
        { Id: ViewPackage.ViewRelease, From: "", Version: ViewPackage.Version, Data: null, Payload: null };
    internal bool UpdateIntent { get; private set; }
    internal bool InstallerStarted { get; private set; }
    internal GameUpdateJob? Cached { get; private set; }
    internal GameDayJournal.Files? StagedFiles { get; set; }
    internal Guid Connection { get; private set; }
    internal Guid Request { get; private set; }

    internal void BindUpdate(Guid connection, Guid request, GameUpdateJob? cached)
    {
        UpdateIntent = true;
        Connection = connection;
        Request = request;
        Cached = cached;
    }

    internal void InstallStarted()
    {
        if (Status.Phase != UpdatePhase.Permitted) throw new InvalidOperationException();
        InstallerStarted = true;
        StartResult(StartReply.Started);
    }

    internal void InstallResult(string? reason)
    {
        if (Status.Phase == UpdatePhase.Checking && reason == null && InstallerStarted)
            Move(UpdatePhase.Completed, version: release.Target);
#if LINK_GAME_SERVICE
        else if (Status.Phase == UpdatePhase.Permitted && !InstallerStarted && reason == "disk_full")
            Move(UpdatePhase.Stopped, reason);
#endif
        else if (Status.InstallingOrChecking)
            Move(UpdatePhase.RepairRequired, reason ?? "permit_unconfirmed");
        else Stop(reason ?? "check_failed");
    }

    // Neither a resumed login nor a GET inherits the original phone's authority.
    internal void RestoreInstall(UpdateStatus saved, bool started)
    {
        if (!Supported(Plan) ||
            saved.JobId != Key.JobId || saved.ReleaseId != Key.ReleaseId || saved.Total != Status.Total ||
            saved.Seq is < 1 or >= int.MaxValue || saved.Received < 0 || saved.Received > saved.Total ||
            (saved.Phase != UpdatePhase.Completed && saved.Version != null) ||
            ((saved.InstallingOrChecking || started || saved.Phase == UpdatePhase.RepairRequired) &&
                saved.Received != saved.Total)) throw new InvalidDataException();
        UpdateIntent = true;
        InstallerStarted = started;
        Status = saved;
        if (saved.InstallingOrChecking) InstallResult("permit_unconfirmed");
        else if (saved.CanCancel && !started && QueueOwner != null)
        {
            if (saved.Reason != null || (saved.Phase is UpdatePhase.InstallWait or UpdatePhase.Verifying && saved.Received != saved.Total))
                throw new InvalidDataException();
            if (saved.Phase is not (UpdatePhase.Interrupted or UpdatePhase.Paused)) Move(UpdatePhase.Interrupted);
        }
        else if (saved.CanCancel && !started) Stop("interrupted");
        else if (!(saved.Phase == UpdatePhase.Completed && started && saved.Version == release.Target && saved.Reason == null ||
            saved.Phase == UpdatePhase.RepairRequired && saved.Reason != null ||
            saved.Phase == UpdatePhase.Stopped && !started && saved.Reason != null)) throw new InvalidDataException();
    }
}

internal sealed partial class GameDayDownload
{
    private sealed record TargetRequest(Guid session, Guid instance, Guid request_key, Guid job_id, string release_id);
    private sealed record Verdict(TargetRequest target, bool approved, long expires_at_ms);
    private TargetRequest? pending;
    private TaskCompletionSource<Verdict>? decision;
    private bool sent;
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    internal bool CanUpdate(StagingPlan? plan, Guid? session) =>
        session is Guid id && id != Guid.Empty && confirm != null && recheck != null &&
        GameUpdateJob.Supported(plan) &&
        updater?.Available(plan!) == true;

    internal JsonElement Permission(JsonElement frame)
    {
        lock (gate)
        {
            if (ended.IsCancellationRequested || unavailable || frame.GetProperty("expires_at_ms").GetInt64() <= Now)
                return Error("unavailable");
            if (frame.GetProperty("type").GetString() == "game_install_poll")
            {
                var target = sent ? null : pending;
                if (target != null) sent = true;
                return JsonSerializer.SerializeToElement(new { target });
            }
            var answer = frame.Deserialize<Verdict>();
            if (sent && pending != null && answer?.target == pending) decision?.TrySetResult(answer);
            return JsonSerializer.SerializeToElement(new { });
        }
    }

    private async Task ApplyInstall(GameUpdateJob job, string folder, CancellationToken stop, ICatalogInstaller? installer = null)
    {
        long deadline = 0;
        string? reason = "permit_denied";
        async Task<long> Authorize()
        {
            using var final = CancellationTokenSource.CreateLinkedTokenSource(stop);
            final.CancelAfter(TimeSpan.FromSeconds(20));
            reason = blocked() ?? await recheck!(job.Plan!, final.Token);
            if (reason != null) return 0;
            reason = "permit_denied";
            Task<Verdict> next;
            lock (gate)
            {
                final.Token.ThrowIfCancellationRequested();
                if ((job.QueueOwner == null ? current : installing?.Job) != job || job.Status.Phase != UpdatePhase.Verifying ||
                    reserved?.Invoke() != true || blocked() != null || unavailable || pending != null) return 0;
                sent = false;
                pending = new(job.Connection, instance, job.Request, Guid.Parse(job.Key.JobId), job.Key.ReleaseId);
                decision = new(TaskCreationOptions.RunContinuationsAsynchronously);
                next = decision.Task;
            }
            try
            {
                var answer = await next.WaitAsync(TimeSpan.FromSeconds(10), final.Token);
                lock (gate)
                {
                    final.Token.ThrowIfCancellationRequested();
                    if (!answer.approved || answer.expires_at_ms <= Now || blocked() != null ||
                        (job.QueueOwner == null ? current : installing?.Job) != job || job.Status.Phase != UpdatePhase.Verifying ||
                        reserved?.Invoke() != true || unavailable) return 0;
                    // Persist the irreversible boundary before the helper sees a grant.
                    job.Permit();
                    Remember();
                    if (answer.expires_at_ms <= Now || blocked() != null || stop.IsCancellationRequested) return 0;
                    return deadline = answer.expires_at_ms;
                }
            }
            catch (TimeoutException) { return 0; }
            finally { lock (gate) { pending = null; decision = null; } }
        }

        void Started()
        {
            lock (gate)
            {
                if (deadline == 0) throw new InvalidDataException();
                job.InstallStarted();
                Remember();
            }
        }

        try
        {
            stop.ThrowIfCancellationRequested();
            int exit = await (installer ?? updater!).Execute(job.Plan!, folder, Guid.Parse(job.Key.JobId), Authorize, Started, stop);
            if (job.InstallerStarted)
            {
                lock (gate) { job.Check(); Remember(); }
                reason = exit switch {
                    0 when !ended.IsCancellationRequested => await confirm!(job.Plan!, ended),
                    0 => "session_ended",
                    3010 => "reboot_required",
                    _ => "installer_failed"
                };
            }
        }
        catch (Exception ex)
        {
            reason = ex switch {
#if LINK_GAME_SERVICE
                GameService.SpaceRequired when !job.InstallerStarted => "disk_full",
#endif
                _ when job.Status.InstallingOrChecking => "permit_unconfirmed",
                InvalidDataException => "file_corrupt",
                UnauthorizedAccessException => "permission_denied",
                OperationCanceledException => "interrupted",
                _ => "check_failed"
            };
        }
        lock (gate)
        {
            if (!job.Status.InstallingOrChecking && stop.IsCancellationRequested) return;
            job.InstallResult(reason);
            Remember();
        }
    }
}
