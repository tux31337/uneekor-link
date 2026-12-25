#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed record DownloadRequest(string action, Guid request_key, Guid? job_id = null,
    long? seq = null, string? release_id = null);
internal sealed record DownloadCall(Guid call_id, string device_id, Guid instance, string requester_tag,
    long expires_at_ms, DownloadRequest? request, bool review_supported = false, Guid? replay_job_id = null, bool catalog = false,
    Guid? update_session = null, Guid? setup_session = null, Guid? gameday_setup_session = null,
    Guid? trial_session = null, Guid? refine_setup_session = null)
{
    internal Guid? InstallSession => request?.action switch {
#if LINK_PRODUCT_TRIAL
        "setup" or "update" when trial_session != null => trial_session,
#endif
#if LINK_GAME_SERVICE
        "setup" when request.release_id == GameDayPackage.Release => gameday_setup_session,
        "setup" when request.release_id is RefineSetupPackage.Basic or RefineSetupPackage.Plus => refine_setup_session,
#endif
        "setup" when request.release_id == ViewPackage.ViewRelease => setup_session,
        "update" when request.release_id == RefinePackage.Release => update_session,
        _ => null
    };
}

// One login, one registered PC. An HTTP/pipe timeout is not the lifetime of a transfer.
internal sealed partial class GameDayDownload(string root, string registration, string user, Guid instance,
    CancellationToken ended, Func<string?> blocked, Func<CancellationToken, Task<string?>> eligibility,
    HttpClient? transport = null, GameDayReviewClient? reviewer = null, Func<bool>? reserved = null,
    Func<string, StagingPlan?>? resolve = null,
    Func<StagingPlan, CancellationToken, Task<string?>>? recheck = null,
    ICatalogInstaller? updater = null, Func<StagingPlan, CancellationToken, Task<string?>>? confirm = null)
{
    internal const string Release = GameDayReview.Release;
    private static readonly UpdateRelease Target = PackageDownload.LegacyTarget;
    private readonly object gate = new();
    private readonly GameDayJournal journal = new(root, registration, user);
    private bool loaded, unavailable;
    private readonly Dictionary<Guid, (DownloadRequest Request, GameUpdateJob Job)> accepted = new();
    private GameUpdateJob? current;
    // A catalog read may rehash a finished package. Only an accepted transfer
    // or a recoverable, unfinished download belongs on the launcher cards.
    private GameUpdateJob? visible;
    private string? lastPhase;
    internal UpdateStatus? LauncherStatus { get { lock (gate) return visible == current ? visible?.Status : null; } }
    internal Action<UpdateStatus>? LauncherPhaseChanged { get; init; }
    private CancellationTokenSource? transfer;
    private Task worker = Task.CompletedTask;
    internal UpdateStatus? Current { get { lock (gate) return current?.Status; } }
    internal Task WhenIdle { get { lock (gate) return worker; } }
#if LINK_GAME_SERVICE
    internal string RetainedRoot { get; init; } = RetainedPackage.Root;
#else
    internal string? RetainedRoot { get; init; }
#endif

    // Only the unified Refine distribution can have two logical release IDs.
    internal static bool SamePackage(StagingPlan saved, StagingPlan plan)
    {
        if (saved == plan) return true;
        if (saved.Id == null || !Version.TryParse(plan.Version, out var version) || version < new Version(2, 4, 0))
            return false;
        var suffix = "-release-" + (plan.From == "" ? "setup-" : "update-") + plan.Version;
        return ((saved.Id == "refine" + suffix && plan.Id == "refine_plus" + suffix) ||
                (saved.Id == "refine_plus" + suffix && plan.Id == "refine" + suffix)) &&
            saved with { Id = plan.Id } == plan;
    }

    private GameUpdateJob? Staged(StagingPlan plan) => accepted.Values.Select(entry => entry.Job).FirstOrDefault(job =>
        job.Status.Phase == UpdatePhase.Downloaded && job.Plan is { } saved && SamePackage(saved, plan));

    internal DownloadOffer Offer(DownloadChoice choice)
    {
        lock (gate)
        {
            if (choice.Plan == null || Staged(choice.Plan) == null) return choice.Offer;
            return choice.Offer with { state = "downloaded", release_id = null };
        }
    }

    internal void EndSession(bool shutdown = false)
    {
        lock (gate)
        {
            if (current == null || !loaded || unavailable) return;
            transfer?.Cancel();
            if (shutdown || !current.Status.CanCancel) return;
            // Cancel a catalog rehash without marking the retained source for cleanup.
            if (current.Status.Phase == UpdatePhase.Verifying && visible != current) return;
            // The journal is already scoped to this PC and login. Ending a login
            // must never discard previous installs or another job's retained files.
            if (current.UpdateIntent || current.Status.Phase == UpdatePhase.Verifying)
                current.Stop("session_ended");
            else
                current.Pause(current.Status.Seq, interrupted: true);
            try { Remember(); }
            catch (Exception error) when (CacheError(error)) { unavailable = true; }
        }
    }

    private static JsonElement Snapshot(GameUpdateJob? job)
    {
        var s = job?.Status;
        return JsonSerializer.SerializeToElement(new {
            job = s == null ? null : new {
                job_id = s.JobId, release_id = s.ReleaseId, seq = s.Seq,
                phase = s.WirePhase, received = s.Received,
                total = s.Total, reason = s.Reason, version = s.Version, starts = job!.InstallerStarted ? 1 : 0
            }
        });
    }

    private static JsonElement Error(string error) => JsonSerializer.SerializeToElement(new { error });

    private static bool CacheError(Exception error) => error is IOException or InvalidDataException or
        UnauthorizedAccessException or CryptographicException or JsonException;

    private void Remember()
    {
        if (unavailable || (ended.IsCancellationRequested && current?.UpdateIntent != true)) return;
        try
        {
            journal.Save(accepted.Values.GroupBy(x => x.Job).Select(group =>
                new GameDayJournal.Entry(group.Key.Key, group.Key.Status, group.Select(x => x.Request).ToArray(),
                    group.Key.InstallerStarted, group.Key.Plan, group.Key.StagedFiles))
                .ToArray());
        }
        catch (Exception error) when (CacheError(error))
        {
            unavailable = true;
            transfer?.Cancel();
            throw;
        }
        if (visible == current) PublishPhase();
    }

    // The 500 ms progress timer can miss short phases, especially when reusing files.
    // The listener only posts to the UI dispatcher. Never wait for it under gate.
    private void PublishPhase()
    {
        if (visible?.Status is not { } status || lastPhase == status.WirePhase) return;
        lastPhase = status.WirePhase;
        try { LauncherPhaseChanged?.Invoke(status); }
        catch (Exception) { /* Closing a view cannot change the transfer result. */ }
    }

    private void Restore()
    {
        loaded = true;
        var entries = journal.Load();
        var jobs = new HashSet<string>();
        foreach (var entry in entries)
        {
            if (entry?.Key is not { } key || entry.Status == null || key.Registration != registration ||
                key.User != user || key.ReleaseId != (entry.Plan?.Id ?? Release) || !Guid.TryParseExact(key.Session, "D", out _) ||
                !Guid.TryParseExact(key.JobId, "D", out var id) || id == Guid.Empty || !jobs.Add(key.JobId) ||
                entry.Requests is not [{ action: "start" or "update" or "setup" }, ..] || entry.Requests[0].release_id != key.ReleaseId ||
                (current != null && current.Status.Phase is not (UpdatePhase.Stopped or UpdatePhase.Downloaded or UpdatePhase.Completed)))
                throw new InvalidDataException();
            current = new GameUpdateJob(key, entry.Plan?.Target ?? Target) { Plan = entry.Plan };
            if (entry.Requests[0].action is "update" or "setup")
            {
                if ((entry.Requests[0].action == "setup") != GameUpdateJob.SetupRelease(key.ReleaseId))
                    throw new InvalidDataException();
                current.RestoreInstall(entry.Status, entry.Started);
            }
            else
            {
                if (entry.Started || !current.RestoreStaging(entry.Status, historical: entry != entries[^1]))
                    throw new InvalidDataException();
                current.StagedFiles = entry.Staged;
            }
            foreach (var request in entry.Requests)
            {
                if (request == null || request.request_key == Guid.Empty || accepted.Count >= 513 ||
                    !accepted.TryAdd(request.request_key, (request, current))) throw new InvalidDataException();
            }
        }
        if (current == null) return;
        // A GET rehashes locally. Keep the last complete receipt on disk until
        // the inspection finishes, even if the login changes mid-read.
        if (current.Status.Phase == UpdatePhase.Verifying)
        {
            Begin(current, inspectOnly: true);
            return;
        }
        Remember();
        if (current.Status.Phase is UpdatePhase.Paused or UpdatePhase.Interrupted)
            visible = current;
        if (current.Status.Phase == UpdatePhase.Stopped) QueueCleanup(current.Key);
    }

    internal async Task<JsonElement> HandleAsync(DownloadCall call, CancellationToken token)
    {
        var result = Handle(call);
        if (!call.review_supported || !result.TryGetProperty("job", out var status) ||
            status.ValueKind != JsonValueKind.Object || status.GetProperty("release_id").GetString() != Release) return result;
        // Only the original transfer may submit a review. Replays and queries
        // after process loss use the service's read-only operation, even on a miss.
        var phase = status.GetProperty("phase").GetString();
        if (phase != "downloaded" && !(phase == "stopped" &&
            status.GetProperty("reason").GetString() == "not_installed")) return result;
        UpdateKey key;
        lock (gate)
        {
            var job = call.request is { } request ? accepted[request.request_key].Job : current;
            if (job == null || job.Key.JobId != status.GetProperty("job_id").GetString()) return Error("state_changed");
            key = job.Key;
        }
        using var active = CancellationTokenSource.CreateLinkedTokenSource(ended, token);
        // By default the launcher checks its own build-time requirements.
        // A status query never opens the payload or starts an update.
        string reason = reviewer == null ? Uneekor.GameInstaller.ReleaseReview.Requirements() :
            await Task.Run(() => reviewer.Lookup(key, active.Token), active.Token);
        if (active.IsCancellationRequested || call.expires_at_ms <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
            return Error("unavailable");
        return JsonSerializer.SerializeToElement(new { job = status, install_review = reason });
    }

    internal JsonElement Handle(DownloadCall call)
    {
        lock (gate)
        {
            if (ended.IsCancellationRequested || call.device_id != registration || call.instance != instance ||
                call.expires_at_ms <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return Error("unavailable");
            // A loopback grant must never reach the Windows installer, even in the pilot build.
#if LINK_PRODUCT_TRIAL
            if (call.trial_session != null && (!call.catalog || updater is null or RefineClient))
#else
            if (call.trial_session != null)
#endif
                return Error("unsupported_action");
            if (unavailable) return Error("state_changed");
            try
            {
                if (!loaded) Restore();
                if (call.replay_job_id is Guid replay &&
                    (call.request is not { action: "start" or "update" or "setup" } retry ||
                     !accepted.TryGetValue(retry.request_key, out var saved) || saved.Job.Key.JobId != replay.ToString()))
                    return Error("state_changed");
                if (!call.catalog && current != null && current.Key.ReleaseId != Release && call.request?.action != "start")
                    return call.request == null ? Snapshot(null) : Error("state_changed");
                return call.request is { } request ? Control(request, call.review_supported, call.catalog, call.InstallSession) : Snapshot(current);
            }
            catch (Exception error) when (CacheError(error))
            {
                unavailable = true;
                return Error("state_changed");
            }
        }
    }

    internal void LocalControl(UpdateStatus displayed, string action)
    {
        lock (gate)
        {
            if (unavailable || ended.IsCancellationRequested || current?.Status.JobId != displayed.JobId ||
                action is not ("pause" or "resume" or "cancel")) return;
            try
            {
                Control(new(action, Guid.NewGuid(), Guid.Parse(displayed.JobId), action == "cancel" ? null : displayed.Seq),
                    reviewSupported: true, catalog: true);
            }
            catch (Exception ex) when (CacheError(ex)) { unavailable = true; }
        }
    }

    private JsonElement Control(DownloadRequest request, bool reviewSupported, bool catalog, Guid? session = null)
    {
        bool begin = false;
        if (accepted.TryGetValue(request.request_key, out var prior))
            return prior.Request == request ? Snapshot(prior.Job) : Error("request_key_conflict");
        if (request.request_key == Guid.Empty || (accepted.Count >= 512 && request.action != "cancel"))
            return Error("state_changed");
        if (request.action is "start" or "update" or "setup")
        {
            bool update = request.action is "update" or "setup";
            if (current?.Status.Phase == UpdatePhase.RepairRequired) return Error("state_changed");
            if (current?.Status.InstallingOrChecking == true) return Error("update_in_progress");
            if (request.release_id is not string id || request.job_id != null || request.seq != null)
                return Error("state_changed");
            if (current != null && current.Status.CanCancel &&
                (current.Key.ReleaseId != id || current.UpdateIntent != update))
                return Error("update_in_progress");
            var plan = catalog ? resolve?.Invoke(id) : null;
            if ((catalog && resolve != null && plan == null) || (plan?.Id ?? Release) != id)
                return Error("state_changed");
            if (update && (!reviewSupported || (request.action == "setup") != GameUpdateJob.SetupRelease(id) ||
                !CanUpdate(plan, session))) return Error("unsupported_action");
            if (current == null || current.Status.Phase is UpdatePhase.Stopped or UpdatePhase.Completed ||
                (current.Status.Phase == UpdatePhase.Downloaded && (update || current.Key.ReleaseId != id)))
            {
                var staged = plan == null ? null : Staged(plan);
                if (staged != null && !update) return Error("state_changed");
                if (blocked() is { } reason) return Error(reason);
                var key = new UpdateKey(registration, user, instance.ToString(), Guid.NewGuid().ToString(), id);
                current = new GameUpdateJob(key, plan?.Target ?? Target) { Plan = plan };
                if (update) current.BindUpdate(session!.Value, request.request_key, staged);
                begin = true;
            }
        }
        else
        {
            if (current == null || request.job_id?.ToString() != current.Key.JobId) return Error("state_changed");
            var before = current.Status;
            switch (request.action)
            {
                case "pause" when request.seq is long seq:
                    current.Pause(seq, interrupted: false);
                    if (current.Status != before) transfer?.Cancel();
                    break;
                case "resume" when request.seq == before.Seq:
                    if (blocked() is { } reason) return Error(reason);
                    current.Resume();
                    begin = current.Status != before;
                    break;
                case "cancel" when before.CanCancel:
                    current.Stop("canceled");
                    transfer?.Cancel();
                    QueueCleanup(current.Key);
                    break;
            }
            if (before == current.Status) return Error("state_changed");
        }
        accepted.Add(request.request_key, (request, current));
        Remember();
        if (begin && visible != current)
        {
            visible = current;
            lastPhase = null;
            PublishPhase();
        }
        if (begin) Begin(current, review: reviewSupported && current.Key.ReleaseId == Release ? reviewer : null);
        if (begin && request.action is ("start" or "update" or "setup") && reviewSupported)
            return JsonSerializer.SerializeToElement(new { job = Snapshot(current).GetProperty("job"), new_job = true });
        return Snapshot(current);
    }

    private void Begin(GameUpdateJob job, bool inspectOnly = false, GameDayReviewClient? review = null)
    {
        var previous = worker;
        var next = CancellationTokenSource.CreateLinkedTokenSource(ended);
        transfer = next;
        worker = Task.Run(async () => {
            try
            {
                // The previous read must have flushed its checkpoint and closed its handles.
                await previous;
                await Receive(job, next.Token, inspectOnly, review);
            }
            finally
            {
                lock (gate)
                {
                    if (transfer == next) transfer = null;
                    next.Dispose();
                }
            }
        });
    }

    private void QueueCleanup(UpdateKey key)
    {
        var previous = worker;
        worker = Task.Run(async () => { await previous; Discard(key); });
    }

    private void Discard(UpdateKey key)
    {
        try
        {
            var folder = Path.Combine(root, key.JobId);
            journal.CheckRoot();
            if (!Directory.Exists(folder) || File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (var name in new[] { "installer.part", "data.part", "download.json", "download.json.new" })
                File.Delete(Path.Combine(folder, name));
            Directory.Delete(folder, recursive: false);
        }
        catch (Exception e) when (CacheError(e)) { }
    }

    private async Task Receive(GameUpdateJob job, CancellationToken token, bool inspectOnly, GameDayReviewClient? review)
    {
        var folder = Path.Combine(root, job.Key.JobId);
        // A GET may race the worker immediately before process exit. Save the
        // terminal state under the same gate before another caller can see it.
        void Commit()
        {
            try { Remember(); }
            catch (Exception error) when (CacheError(error)) { /* Further controls fail closed. */ }
        }
        try
        {
            token.ThrowIfCancellationRequested();
            using var check = CancellationTokenSource.CreateLinkedTokenSource(token);
            check.CancelAfter(TimeSpan.FromSeconds(12));
            Task<string?> Eligible(CancellationToken ct) => job.Plan == null ? eligibility(ct) :
                recheck == null ? Task.FromResult<string?>("check_failed") : recheck(job.Plan, ct);
            var reason = inspectOnly ? null : await Eligible(check.Token);
            check.Token.ThrowIfCancellationRequested();
            // A missing registration permits only a requirements check. Never
            // open the setup cache or issue a download for an uninstalled game.
            if (reason == "not_installed" && review != null && blocked() == null)
                await review.Submit(job.Key, null, token);
            lock (gate)
            {
                token.ThrowIfCancellationRequested();
                if (!inspectOnly && (reason ?? blocked()) is { } failure)
                {
                    job.Stop(failure);
                    Commit();
                    return;
                }
            }
            journal.CheckRoot();
            // Only a fresh request may discover files. A shared staging job can
            // re-open them for inspection, but never resumes the source transfer.
            if (job.Plan is { } plan && (job.StagedFiles?.Shared == true ||
                (!inspectOnly && job.Status.Received == 0)))
            {
                var retained = RetainedPackage.Find(registration, plan, root, RetainedRoot,
                    (job.Cached ?? job).StagedFiles);
                if (retained == null && job.Cached != null) throw new InvalidDataException("Missing staged download");
                if (retained != null)
                {
                    lock (gate)
                    {
                        token.ThrowIfCancellationRequested();
                        if (!job.UpdateIntent) job.StagedFiles = retained.Hashes;
                        Progress(plan.Installer.Size, plan.Data?.Size ?? 0);
                    }
                    if (job.UpdateIntent) await ApplyInstall(job, retained.Folder, token);
                    else
                    {
                        await retained.Verify(plan, token, review == null || inspectOnly ? null : Review);
                        FinishDownload(retained.Hashes);
                    }
                    return;
                }
            }
#if LINK_INTERNAL_DEMO
            // Import only the pinned public bytes. Never adopt an old account's
            // journal, id, permission or cleanup path into this registration.
            if (job.UpdateIntent && job.Status.Received == 0 &&
                DemoCache.Find(job.Plan!) is string existing)
            {
                lock (gate)
                {
                    token.ThrowIfCancellationRequested();
                    job.Progress(job.Plan!.Installer.Size, job.Plan.Data?.Size ?? 0);
                    Remember();
                }
                await ApplyInstall(job, existing, token);
                return;
            }
#endif
#if LINK_GAME_SERVICE
            bool unified = RefineClient.UnifiedSetup(job.Plan);
            var prefix = unified && !inspectOnly && job.Status.Received < RefineSetupPackage.ImageSize + RetainedPackage.SharedBytes
                ? RetainedPackage.SetupPrefix(registration, root, RetainedRoot) : null;
            // Direct install needs only the service's protected copy. A download-only
            // request still creates a complete, separately resumable Setup cache.
            if (job.UpdateIntent && job.Status.Received == 0 && prefix != null && updater is RefineClient)
            {
                var parts = await RefineSetupParts.Read(job.Plan!, prefix, transport, token);
                lock (gate)
                {
                    token.ThrowIfCancellationRequested();
                    Progress(RefineSetupPackage.ImageSize, RefineSetupPackage.DataSize);
                }
                await ApplyInstall(job, folder, token, new RefineClient { SetupParts = parts });
                return;
            }
#endif
            if (job.Status.Received > 0 && !File.Exists(Path.Combine(folder, "download.json")))
                throw new InvalidDataException("Missing download checkpoint");
            if (!inspectOnly) Directory.CreateDirectory(folder);
            if (!inspectOnly && new DriveInfo(Path.GetPathRoot(folder)!).AvailableFreeSpace < job.Status.Total - job.Status.Received + 256L * 1024 * 1024)
            {
                lock (gate)
                {
                    token.ThrowIfCancellationRequested();
                    job.Stop("disk_full");
                    Commit();
                }
                return;
            }
            void Progress(long image, long data)
            {
                if (image + data < job.Status.Received) throw new InvalidDataException("Stale download");
                var before = job.Status;
                job.Progress(image, data);
                if (before != job.Status) Remember();
            }
            async Task Review(DownloadCheckpoint receipt, Stream image, Stream data)
            {
                // A long transfer can outlive a grant or a launcher session.
                using var final = CancellationTokenSource.CreateLinkedTokenSource(token);
                final.CancelAfter(TimeSpan.FromSeconds(12));
                reason = blocked() ?? await Eligible(final.Token) ?? blocked();
                final.Token.ThrowIfCancellationRequested();
                if (reason == null)
                {
                    if (reserved?.Invoke() != true) reason = "update_in_progress";
                    else await review!.Submit(job.Key, receipt, token, image, data);
                }
            }
            var package = job.Plan == null ? PackageDownload.GameDay(gate) : PackageDownload.ForPlan(job.Plan, gate);
            var completed = await package.ReceiveAsync(folder, job.Key, Progress, token,
                inspectOnly: inspectOnly, durable: true, transport: transport,
#if LINK_GAME_SERVICE
                prefix: prefix,
#endif
                verified: review == null || inspectOnly ? null : Review);
#if LINK_GAME_SERVICE
            if (unified && !RetainedPackage.ApprovedHashes(job.Plan!, completed))
                throw new InvalidDataException("Unrecognized Refine Setup files");
#endif
            if (job.UpdateIntent)
            {
                await ApplyInstall(job, folder, token);
                return;
            }
            GameDayJournal.Files? files = null;
            if (job.Plan != null)
            {
                if (!package.Complete(completed) ||
                    (job.StagedFiles != null && !job.StagedFiles.Matches(completed)))
                    throw new InvalidDataException("Incomplete or changed download");
                files = new(completed.InstallerHash, completed.DataHash, Shared: false);
            }
            FinishDownload(files);

            void FinishDownload(GameDayJournal.Files? verified)
            {
                lock (gate)
                {
                    token.ThrowIfCancellationRequested();
                    // Matching the observed digests is sufficient for staging, never for execution.
                    if (!inspectOnly && (reason ?? blocked()) is { } changed) job.Stop(changed);
                    else
                    {
                        job.StagedFiles = verified;
                        job.Downloaded();
                    }
                    Commit();
                }
            }
        }
        catch (Exception error)
        {
            lock (gate)
            {
                // EndSession decides whether this is a logout or a PC shutdown.
                if (!token.IsCancellationRequested)
                {
                    if (error is InvalidDataException) job.Stop("file_corrupt");
                    else if (job.Status.Phase == UpdatePhase.Downloading &&
                        error is HttpRequestException or EndOfStreamException or OperationCanceledException)
                        job.Pause(job.Status.Seq, interrupted: true);
                    else job.Stop("check_failed");
                    Commit();
                }
            }
        }
        finally
        {
            bool discard;
            lock (gate) discard = !unavailable && job.Status.Phase is UpdatePhase.Stopped or UpdatePhase.Completed;
            if (discard) Discard(job.Key);
        }
    }
}
