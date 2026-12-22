#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Software.Updates;

// The launcher supplies a trusted catalogue, extractor and product adapter.
// A Link message can only select an existing release. No installer is executed.
internal sealed record InstallSource(UpdateRelease Release, LauncherUpdate Engine,
    Func<string?> Eligible, Func<object, PackageDownload> Receiver,
    Func<DownloadCheckpoint, Stream, Stream, Action<int, Stream, CancellationToken>> Verify)
{
    internal async Task<UpdateOutcome> Receive(string folder, UpdateKey key, object gate,
        Action<long, long> progress, Func<Action<int, Stream, CancellationToken>, UpdateOutcome> apply,
        CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (key.ReleaseId != Release.Id) throw new UpdateBlocked("release_changed");
        if (Eligible() is { } reason) throw new UpdateBlocked(reason);
        if (new DriveInfo(Path.GetPathRoot(folder)!).AvailableFreeSpace <
            checked(Release.InstallerSize + Release.DataSize + 256L * 1024 * 1024))
            throw new UpdateBlocked("disk_full");
        Directory.CreateDirectory(folder);
        UpdateOutcome? outcome = null;
        await Receiver(gate).ReceiveAsync(folder, key, progress, token, durable: true,
            verified: (receipt, image, data) => {
                var extract = Verify(receipt, image, data);
                token.ThrowIfCancellationRequested();
                outcome = apply(extract);
                return Task.CompletedTask;
            }).ConfigureAwait(false);
        return outcome ?? throw new InvalidDataException();
    }

    // Opt-in desktop automation. Manual NSIS remains a separate user choice.
    internal async Task<UpdateOutcome> FromPc(string cache, Guid job, Func<bool> consent,
        Action<long, long> progress, CancellationToken token)
    {
        if (Engine.LookupPc(job) is { } saved) return saved;
        var key = new UpdateKey("pc", "local", "desktop", job.ToString(), Release.Id);
        try
        {
            return await Receive(Path.Combine(cache, key.JobId), key, new object(), progress,
                extract => Engine.FromPc(job, extract, () => Eligible() == null && consent(), token), token)
                .ConfigureAwait(false);
        }
        catch (UpdateBlocked denied) { return new(job, denied.Message); }
        catch (OperationCanceledException) { return new(job, "canceled"); }
        catch (InvalidDataException) { return new(job, "file_corrupt"); }
        catch (UnauthorizedAccessException) { return new(job, "permission_denied"); }
        catch (Exception e) when (e is IOException or HttpRequestException) { return new(job, "check_failed"); }
    }
}

internal sealed record InstallTarget(Guid session, Guid instance, Guid request_key, Guid job_id, string release_id);
internal sealed record InstallDecision(InstallTarget target, bool approved, long expires_at_ms);

internal sealed class LauncherInstall(string cache, string device, string user, Guid window,
    CancellationToken ended, InstallSource source)
{
    private sealed class Job(UpdateKey key, UpdateStatus status, DownloadRequest[] controls, Guid session)
    {
        internal readonly UpdateKey Key = key;
        internal readonly List<DownloadRequest> Controls = new(controls);
        internal readonly Guid Session = session;
        internal UpdateStatus State = status;
        internal long DownloadingSince = status.Seq;
        internal bool Terminal => State.Phase is UpdatePhase.Stopped or UpdatePhase.Completed or
            UpdatePhase.Failed or UpdatePhase.RepairRequired;
        internal bool Started;
    }

    private readonly object gate = new();
    private readonly GameDayJournal journal = new(cache, device, user, source.Release.Id);
    private readonly List<Job> jobs = new();
    private readonly Dictionary<Guid, (DownloadRequest Request, Job Job)> accepted = new();
    private Job? Current => jobs.LastOrDefault();
    private bool loaded, unavailable, polled;
    private InstallTarget? pending;
    private TaskCompletionSource<InstallDecision>? approval;
    private CancellationTokenSource? transfer;
    private Task worker = Task.CompletedTask;
    private static long Now => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    private static JsonElement Error(string code) => JsonSerializer.SerializeToElement(new { error = code });
    private JsonElement Snapshot(Job? job, bool new_job = false)
    {
        var s = job?.State;
        return JsonSerializer.SerializeToElement(new { new_job, install_release = source.Release.Id, job = s == null ? null : new {
            job_id = s.JobId, release_id = s.ReleaseId, seq = s.Seq, received = s.Received, total = s.Total,
            phase = s.Phase == UpdatePhase.RepairRequired ? "repair_required" : s.Phase.ToString().ToLowerInvariant(),
            reason = s.Reason, version = s.Version, starts = job!.Started ? 1 : 0
        }});
    }

    private void Save()
    {
        try { journal.Save(jobs.Select(j => new GameDayJournal.Entry(j.Key, j.State, j.Controls.ToArray(), j.Started)).ToArray()); }
        catch { unavailable = true; transfer?.Cancel(); throw; }
    }

    private static void Move(Job job, UpdatePhase phase, string? reason = null, string? version = null)
    {
        job.State = job.State with { Seq = checked(job.State.Seq + 1), Phase = phase, Reason = reason, Version = version };
    }

    private static void Finish(Job job, UpdateOutcome result)
    {
        if (result.Reason == "completed" && result.Version != null)
            Move(job, UpdatePhase.Completed, version: result.Version.ToString());
        else if (result.Reason == "repair_required") Move(job, UpdatePhase.RepairRequired, result.Reason);
        else Move(job, job.Started ? UpdatePhase.Failed : UpdatePhase.Stopped, result.Reason);
    }

    private void Restore()
    {
        // A new window cannot inherit a permit or restart a transfer. Resolve
        // only the protected transaction result after startup recovery.
        foreach (var entry in journal.Load())
        {
            if (entry.Key.Registration != device || entry.Key.User != user ||
                entry.Key.JobId != entry.Status.JobId || entry.Key.ReleaseId != entry.Status.ReleaseId ||
                entry.Key.ReleaseId != source.Release.Id ||
                !Guid.TryParseExact(entry.Key.JobId, "D", out var id) || id == Guid.Empty ||
                entry.Requests is not [{ action: "start" }, ..] || entry.Requests[0].release_id != entry.Key.ReleaseId ||
                Current is { Terminal: false }) throw new InvalidDataException();
            var job = new Job(entry.Key, entry.Status, entry.Requests, Guid.Empty) { Started = entry.Started };
            jobs.Add(job);
            foreach (var req in job.Controls)
                if (!accepted.TryAdd(req.request_key, (req, job))) throw new InvalidDataException();
        }
        if (Current is { Terminal: false } current)
        {
            var outcome = source.Engine.Lookup(current.Key, current.Controls[0].request_key);
            Finish(current, outcome ?? new(Guid.Empty, current.Started ? "repair_required" : "interrupted"));
            Save();
            if (current.State.Phase != UpdatePhase.RepairRequired) Discard(current);
        }
        loaded = true;
    }

    internal JsonElement Handle(DownloadCall call, Guid session)
    {
        lock (gate)
        {
            if (session == Guid.Empty || ended.IsCancellationRequested || unavailable ||
                call.device_id != device || call.instance != window || call.expires_at_ms <= Now)
                return Error("unavailable");
            try
            {
                if (!loaded) Restore();
                if (call.request is not { } request) return Snapshot(Current);
                if (accepted.TryGetValue(request.request_key, out var existing))
                    return request == existing.Request && (call.replay_job_id == null ||
                        call.replay_job_id.ToString() == existing.Job.Key.JobId)
                        ? Snapshot(existing.Job) : Error("request_key_conflict");
                if (request.request_key == Guid.Empty || call.replay_job_id != null ||
                    (accepted.Count >= 512 && request.action != "cancel")) return Error("state_changed");
                Job job;
                bool begin = false;
                if (request.action == "start")
                {
                    if (request.release_id == null || request.job_id != null || request.seq != null)
                        return Error("state_changed");
                    if (Current is { Terminal: false } active)
                    {
                        if (active.Key.ReleaseId != request.release_id) return Error("update_in_progress");
                        job = active;
                    }
                    else
                    {
                        if (Current?.State.Phase == UpdatePhase.RepairRequired) return Error("state_changed");
                        var release = source.Release;
                        if (release.Id != request.release_id) return Error("unsupported_action");
                        var key = new UpdateKey(device, user, window.ToString(), Guid.NewGuid().ToString(), release.Id);
                        job = new(key, new(key.JobId, release.Id, 1, UpdatePhase.Downloading, 0,
                            checked(release.InstallerSize + release.DataSize)), [], session);
                        jobs.Add(job);
                        begin = true;
                    }
                }
                else
                {
                    if (Current is not { } active || request.job_id?.ToString() != active.Key.JobId)
                        return Error("state_changed");
                    job = active;
                    var before = job.State;
                    switch (request.action)
                    {
                        case "pause" when before.Phase == UpdatePhase.Downloading &&
                            request.seq >= job.DownloadingSince && request.seq <= before.Seq:
                            Move(job, UpdatePhase.Paused);
                            transfer?.Cancel();
                            break;
                        case "resume" when request.seq == before.Seq && session == job.Session &&
                            before.Phase is UpdatePhase.Paused or UpdatePhase.Interrupted:
                            Move(job, UpdatePhase.Downloading);
                            job.DownloadingSince = job.State.Seq;
                            begin = true;
                            break;
                        case "cancel" when before.CanCancel:
                            Move(job, UpdatePhase.Stopped, "canceled");
                            transfer?.Cancel();
                            break;
                        default: return Error("state_changed");
                    }
                }
                job.Controls.Add(request);
                accepted.Add(request.request_key, (request, job));
                Save();
                if (begin) Begin(job);
                else if (job.Terminal) worker = worker.ContinueWith(_ => Discard(job), TaskScheduler.Default);
                return Snapshot(job, begin && request.action == "start");
            }
            catch (Exception) { unavailable = true; return Error("state_changed"); }
        }
    }

    // These messages arrive over the same peer-checked Agent pipe as the start.
    // Do not wait for the socket while holding the job gate or WPF dispatcher.
    internal JsonElement Permission(JsonElement frame)
    {
        lock (gate)
        {
            if (ended.IsCancellationRequested || unavailable || frame.GetProperty("expires_at_ms").GetInt64() <= Now)
                return Error("unavailable");
            if (frame.GetProperty("type").GetString() == "game_install_poll")
            {
                var target = polled ? null : pending;
                if (target != null) polled = true;
                return JsonSerializer.SerializeToElement(new { target });
            }
            var decision = frame.Deserialize<InstallDecision>();
            if (polled && decision != null && decision.target == pending) approval?.TrySetResult(decision);
            return JsonSerializer.SerializeToElement(new { });
        }
    }

    private bool Permit(Job job, CancellationToken token)
    {
        Task<InstallDecision> wait;
        lock (gate)
        {
            token.ThrowIfCancellationRequested();
            if (Current != job || job.State.Phase != UpdatePhase.Verifying || source.Eligible() != null) return false;
            polled = false;
            pending = new(job.Session, window, job.Controls[0].request_key, Guid.Parse(job.Key.JobId), job.Key.ReleaseId);
            approval = new(TaskCreationOptions.RunContinuationsAsynchronously);
            wait = approval.Task;
        }
        try
        {
            var decision = wait.WaitAsync(TimeSpan.FromSeconds(10), token).GetAwaiter().GetResult();
            lock (gate)
            {
                token.ThrowIfCancellationRequested();
                if (!decision.approved || decision.expires_at_ms <= Now || source.Eligible() != null ||
                    job.State.Phase != UpdatePhase.Verifying || ended.IsCancellationRequested) return false;
                Move(job, UpdatePhase.Installing);
                job.Started = true;
                Save();
                return decision.expires_at_ms > Now;
            }
        }
        catch (TimeoutException) { return false; }
        finally { lock (gate) { pending = null; approval = null; } }
    }

    private void Begin(Job job)
    {
        var previous = worker;
        var next = transfer = CancellationTokenSource.CreateLinkedTokenSource(ended);
        worker = Task.Run(async () => {
            try
            {
                await previous.ConfigureAwait(false);
                await Receive(job, next.Token).ConfigureAwait(false);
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

    private void Discard(Job job)
    {
        try
        {
            journal.CheckRoot();
            var folder = Path.Combine(cache, job.Key.JobId);
            if (File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) return;
            foreach (var name in new[] { "installer.part", "data.part", "download.json", "download.json.new" })
                File.Delete(Path.Combine(folder, name));
            Directory.Delete(folder, false);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    private async Task Receive(Job job, CancellationToken token)
    {
        UpdateOutcome result;
        try
        {
            token.ThrowIfCancellationRequested();
            journal.CheckRoot();
            var folder = Path.Combine(cache, job.Key.JobId);
            void Progress(long image, long data)
            {
                var bytes = checked(image + data);
                if (bytes < job.State.Received || bytes > job.State.Total) throw new InvalidDataException();
                if (bytes == job.State.Received) return;
                job.State = job.State with { Received = bytes };
                Move(job, bytes == job.State.Total ? UpdatePhase.Verifying : UpdatePhase.Downloading);
                Save();
            }
            var requestKey = job.Controls[0].request_key;
            result = await source.Receive(folder, job.Key, gate, Progress,
                extract => source.Engine.FromLink(job.Key, extract, key =>
                    key == job.Key && Permit(job, token), token, requestKey, () => {
                        lock (gate) { Move(job, UpdatePhase.Checking); Save(); }
                    }), token).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            lock (gate)
            {
                if (token.IsCancellationRequested && !job.Started) return;
                if (job.State.Phase == UpdatePhase.Downloading &&
                    e is HttpRequestException or EndOfStreamException or OperationCanceledException)
                {
                    Move(job, UpdatePhase.Interrupted);
                    Save();
                    return;
                }
            }
            result = new(Guid.Empty, e switch {
                UpdateBlocked => e.Message, InvalidDataException => "file_corrupt",
                UnauthorizedAccessException => "permission_denied", _ => "check_failed"
            });
        }
        lock (gate)
        {
            if (job.Terminal || job.State.Phase == UpdatePhase.Paused) return;
            Finish(job, result);
            Save();
        }
        Discard(job);
    }
}
