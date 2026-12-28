#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed partial class GameDayDownload
{
    // All admission, checkpoints and scheduling use gate. A worker keeps its lane
    // until its previous file handles close, including during pause/resume races.
    internal int DownloadLimit { get; init; } = 2;
    internal Func<long>? FreeBytes { get; init; }
    private sealed class Lane(GameUpdateJob job)
    {
        internal readonly GameUpdateJob Job = job;
        internal CancellationTokenSource? Stop;
        internal Task Worker = Task.CompletedTask;
        internal TaskCompletionSource? Ready;
        internal string? LastPhase;
        internal long Expires { get; set; }
    }

    private bool closing;
    private readonly HashSet<string> pcFiles = new();

    // Local WebView actions can only stage native catalog files. No remote
    // identity, URL, installer permission or request key comes from the page.
    internal JsonElement StageLocal(string owner, string[] releases)
    {
        var items = releases.Select(id => new DownloadRequest("start", Guid.NewGuid(), release_id: id)).ToArray();
        return Handle(new(Guid.NewGuid(), registration, instance, "", Now + 5000,
            new("enqueue", Guid.Empty, items: items), catalog: true, queue_owner: owner), true);
    }

    internal bool IsLocalFile(string id)
    {
        lock (gate) return pcFiles.Contains(id);
    }

    private Timer? queueTimer;
    private bool queueManaged;
    internal string[] ManagedJobs
    {
        get { lock (gate) return lanes.Where(l => l.Job.Status.CanCancel && !pcFiles.Contains(l.Job.Key.JobId)).Select(l => l.Job.Key.JobId).ToArray(); }
    }

    internal bool CanResumeQueue(string id)
    {
        lock (gate) return lanes.Any(l => l.Job.Key.JobId == id && (pcFiles.Contains(id) || (!queueManaged || l.Expires > Environment.TickCount64) &&
            (!l.Job.UpdateIntent || l.Job.Connection != Guid.Empty)));
    }

    internal void SuperviseQueue()
    {
        lock (gate)
        {
            queueManaged = true;
            if (lanes.Count == 0 || queueTimer != null) return;
            queueTimer = new Timer(_ => {
                lock (gate)
                {
                    if (ended.IsCancellationRequested || !lanes.Any(l => l.Job.Status.CanCancel))
                    {
                        queueTimer?.Dispose();
                        queueTimer = null;
                        return;
                    }
                    foreach (var lane in lanes)
                        if (!pcFiles.Contains(lane.Job.Key.JobId) && lane.Job.Status.CanCancel && lane.Expires > 0 && lane.Expires <= Environment.TickCount64)
                            InterruptQueue(lane,false);
                }
            }, null, 500, 500);
        }
    }

    internal bool RenewQueue(Guid id, bool approved, long expires, Guid? session)
    {
        lock (gate)
        {
            var lane = lanes.FirstOrDefault(l => l.Job.Key.JobId == id.ToString());
            if (lane == null) return false;
            if (pcFiles.Contains(lane.Job.Key.JobId)) return true;
            if (ended.IsCancellationRequested || !lane.Job.Status.CanCancel) return true;
            if (!approved || expires <= Now) InterruptQueue(lane,true);
            else if (lane.Job.UpdateIntent && lane.Job.Connection != session)
            {
                // A different Agent connection needs an explicit authenticated resume.
                lane.Job.BindUpdate(Guid.Empty,lane.Job.Request,lane.Job.Cached);
                InterruptQueue(lane,false);
            }
            else lane.Expires = Environment.TickCount64 + Math.Min(15000, expires - Now);
            return true;
        }
    }

    private void InterruptQueue(Lane lane, bool revoked)
    {
        lane.Expires = 0;
        // A completed file-only transfer can finish hashing offline. No new
        // bytes, installation or authority can result from this local read.
        if (!revoked && !lane.Job.UpdateIntent && lane.Job.Status.Phase == UpdatePhase.Verifying) return;
        if (revoked) lane.Job.Stop("session_ended");
        else lane.Job.Pause(lane.Job.Status.Seq,true);
        CancelWork(lane);
        try { Remember(); }
        catch (Exception e) when (CacheError(e)) { unavailable = true; }
    }

    private readonly List<Lane> lanes = new();
    private readonly Queue<Lane> waiting = new();
    private readonly Queue<Lane> installs = new();
    private Lane? installing;
    private int receiving;
    private GameUpdateJob? Foreground => lanes.FirstOrDefault(x => x.Job.Status.InstallingOrChecking)?.Job ??
        lanes.FirstOrDefault(x => x.Job.Status.Busy)?.Job ?? current;
    internal UpdateStatus[] LauncherQueue
    {
        get { lock (gate) return lanes.Select(x => x.Job.Status).ToArray(); }
    }
    internal bool Busy { get { lock (gate) return Foreground?.Status.Busy == true; } }
    internal bool RepairBlocked(string id)
    {
        lock (gate) return accepted.Values.Any(e => e.Job.Status.Phase == UpdatePhase.RepairRequired &&
            ProductKey(e.Job.Key.ReleaseId) == ProductKey(id));
    }

    // From 2.4 onward both grants address the same physical installation.
    private static string ProductKey(string release)
    {
        var id = release.Split('-')[0];
        return id == "refine_plus" && Version.TryParse(release.Split('-')[^1], out var version) &&
            version >= new Version(2,4) ? "refine" : id;
    }

    private void PublishQueue()
    {
        foreach (var lane in lanes)
        {
            var status = lane.Job.Status;
            if (lane.LastPhase == status.WirePhase) continue;
            lane.LastPhase = status.WirePhase;
            try { LauncherPhaseChanged?.Invoke(status); }
            catch (Exception) { /* WebView lifetime is independent of transfer ownership. */ }
        }
    }

    private static JsonElement QueueStatus(GameUpdateJob job) => Snapshot(job).GetProperty("job");

    private JsonElement QueueReply(string owner, GameUpdateJob? selected = null, bool fresh = false)
    {
        var mine = lanes.Where(x => x.Job.QueueOwner == owner).Select(x => x.Job).ToArray();
        return JsonSerializer.SerializeToElement(new {
            queue = mine.Select(QueueStatus).ToArray(),
            pc_files = mine.Select(j => j.Key.JobId).Where(pcFiles.Contains).ToArray(),
            job = selected == null ? null : (JsonElement?)QueueStatus(selected),
            new_job = fresh
        });
    }

    private bool FitsQueue(IEnumerable<GameUpdateJob> jobs)
    {
        long staging = 0, install = 0;
        DownloadStorage? space = null;
        foreach (var job in jobs)
        {
            var plan = job.Plan!;
            var s = Storage(plan, 0, job.UpdateIntent);
            space = s;
            var remaining = s.total - job.Status.Received;
            if (remaining > 0 && job.Status.Received == 0)
            {
                if (RetainedPackage.Find(registration, plan, root, RetainedRoot)?.HasFiles(plan) == true)
                    remaining = 0;
#if LINK_GAME_SERVICE
                else if (job.UpdateIntent && RefineClient.UnifiedSetup(plan) &&
                    RetainedPackage.SetupPrefix(registration, root, RetainedRoot) != null) remaining = 0;
#endif
            }
            staging = checked(staging + remaining);
            install = checked(install + (s.install_required ?? 0));
        }
        if (space == null) return true;
        long free = FreeBytes?.Invoke() ?? space.download_free;
        long target = space.same_volume ? free : new DriveInfo(Path.GetPathRoot(RefinePackage.Root)!).AvailableFreeSpace;
        return DownloadStorage.Fits(staging, free, install, target, space.same_volume);
    }

    private JsonElement QueueCall(DownloadCall call, string owner, bool local)
    {
        var request = call.request;
        if (request == null) return QueueReply(owner);
        if (lanes.Any(l => l.Job.QueueOwner != owner && l.Job.Status.Busy)) return Error("update_in_progress");
        if (request.action is "pause" or "resume" or "cancel")
        {
            var target = lanes.FirstOrDefault(l => l.Job.Key.JobId == request.job_id?.ToString() && l.Job.QueueOwner == owner);
            if (target == null) return Error("state_changed");
            return QueueControl(target, request, call.queue_session);
        }
        bool batch = request.action == "enqueue";
        DownloadRequest[] items = batch ? request.items ?? [] : [request];
        if (items.Length is < 1 or > 5 || items.Any(i => i.request_key == Guid.Empty ||
            i.action is not ("start" or "setup" or "update") || i.release_id == null ||
            i.items != null || i.seq != null || i.job_id != null) ||
            items.Select(i => i.request_key).Distinct().Count() != items.Length) return Error("state_changed");
        if (items.Any(i => accepted.ContainsKey(i.request_key)))
        {
            if (items.Any(i => !accepted.TryGetValue(i.request_key, out var saved) || saved.Request != i ||
                saved.Job.QueueOwner != owner)) return Error("request_key_conflict");
            var prior = accepted[items[0].request_key].Job;
            if (call.replay_job_id is Guid replay && replay.ToString() != prior.Key.JobId) return Error("state_changed");
            return QueueReply(owner, batch ? null : prior);
        }
        if (call.replay_job_id != null || accepted.Count + items.Length > 512) return Error("state_changed");
        if (blocked() is { } reason) return Error(reason);
        var active = lanes.Where(l => l.Job.Status.Busy).Select(l => l.Job).ToList();
        var group = active.FirstOrDefault()?.Group ?? Guid.NewGuid();
        var additions = new List<(DownloadRequest Request, Lane Lane)>();
        foreach (var item in items)
        {
            string id = item.release_id!;
            var plan = resolve?.Invoke(id);
            if (plan == null || plan.Id != id || RepairBlocked(id)) return Error("state_changed");
            if (active.Any(j => ProductKey(j.Key.ReleaseId) == ProductKey(id) || SamePackage(j.Plan!, plan)))
                return Error("update_in_progress");
            var staged = Staged(plan);
            if (staged != null && item.action == "start") return Error("state_changed");
            var job = new GameUpdateJob(new(registration, user, instance.ToString(), Guid.NewGuid().ToString(), id),
                plan.Target) { Plan = plan, QueueOwner = owner, Group = group };
            if (item.action != "start")
            {
                var session = (call with { request = item }).InstallSession;
                if (!call.review_supported || (item.action == "setup") != GameUpdateJob.SetupRelease(id) ||
                    !CanUpdate(plan, session) || session != call.queue_session) return Error("unsupported_action");
                job.BindUpdate(session!.Value, item.request_key, staged);
            }
            job.Enqueue(initial: true);
            active.Add(job);
            additions.Add((item, new Lane(job)));
        }
        try { if (!FitsQueue(active)) return Error("disk_full"); }
        catch (Exception e) when (CacheError(e)) { return Error("state_changed"); }
        if (call.expires_at_ms <= Now || ended.IsCancellationRequested) return Error("unavailable");
        lanes.RemoveAll(l => l.Job.Group != group ||
            additions.Any(pair => ProductKey(pair.Lane.Job.Key.ReleaseId) == ProductKey(l.Job.Key.ReleaseId)));
        foreach (var (item,lane) in additions)
        {
            current = lane.Job;
            if (local) pcFiles.Add(lane.Job.Key.JobId);
            accepted.Add(item.request_key, (item, lane.Job));
            lanes.Add(lane);
            lane.Expires = Environment.TickCount64 + 15000;
            waiting.Enqueue(lane);
        }
        Remember();
        // Snapshot seq=1 before waking workers. The server binds each new job
        // to the original controller before a final permission can be issued.
        var reply = QueueReply(owner, batch ? null : current, fresh: true);
        Pump();
        return reply;
    }

    private JsonElement QueueControl(Lane lane, DownloadRequest request, Guid? session)
    {
        var job = lane.Job;
        if (accepted.TryGetValue(request.request_key, out var saved))
            return saved.Request == request && saved.Job == job ? QueueReply(job.QueueOwner!, job) : Error("request_key_conflict");
        if (request.request_key == Guid.Empty || (accepted.Count >= 512 && request.action != "cancel")) return Error("state_changed");
        var before = job.Status;
        switch (request.action)
        {
            case "pause" when request.seq is long seq:
                job.Pause(seq, false);
                break;
            case "cancel" when before.CanCancel:
                job.Stop("canceled");
                break;
            case "resume" when request.seq == before.Seq && before.Phase is UpdatePhase.Interrupted or UpdatePhase.Paused:
                if (blocked() is { } reason) return Error(reason);
                if (job.UpdateIntent)
                {
                    if (session == null || !CanUpdate(job.Plan, session)) return Error("state_changed");
                    job.BindUpdate(session.Value,job.Request,job.Cached);
                }
                job.Enqueue(initial: false);
                lane.Expires = Environment.TickCount64 + 15000;
                waiting.Enqueue(lane);
                break;
        }
        if (job.Status == before) return Error("state_changed");
        if (request.action != "resume")
        {
            CancelWork(lane);
            if (request.action == "cancel") QueueCleanup(job.Key);
        }
        accepted.Add(request.request_key,(request,job));
        Remember();
        var reply = QueueReply(job.QueueOwner!,job);
        Pump();
        return reply;
    }

    private void CancelWork(Lane lane)
    {
        // Drop the old turn before a resumed job is put at the back.
        static void Remove(Queue<Lane> queue, Lane lane)
        {
            for (int n = queue.Count; n > 0; n--)
            {
                var other = queue.Dequeue();
                if (other != lane) queue.Enqueue(other);
            }
        }
        Remove(waiting, lane);
        Remove(installs, lane);
        lane.Stop?.Cancel();
        lane.Ready?.TrySetCanceled();
    }

    private void Pump()
    {
        if (closing || unavailable || ended.IsCancellationRequested) return;
        while (installing == null && installs.TryDequeue(out var next))
        {
            if (next.Job.Status.Phase != UpdatePhase.InstallWait || next.Stop?.IsCancellationRequested != false) continue;
            installing = next;
            next.Job.VerifyInstall();
            Remember();
            next.Ready!.TrySetResult();
        }
        int capacity = Math.Clamp(DownloadLimit,1,2) - receiving;
        for (int n = waiting.Count; n > 0 && capacity > 0 && waiting.TryDequeue(out var next); n--)
        {
            if (next.Job.Status.Phase != UpdatePhase.Queued) continue;
            if (next.Stop != null) { waiting.Enqueue(next); continue; }
            next.Job.Dequeue();
            receiving++;
            capacity--;
            var lifetime = next.Stop = CancellationTokenSource.CreateLinkedTokenSource(ended);
            Remember();
            next.Worker = Task.Run(async () => {
                try { await Receive(next.Job,lifetime.Token,false,null); }
                finally
                {
                    lock (gate)
                    {
                        if (installing == next) installing = null;
                        if (next.Ready == null) receiving--;
                        next.Stop = null;
                        next.Ready = null;
                        lifetime.Dispose();
                        Pump();
                    }
                }
            });
            Track(next.Worker);
        }
    }

    private void BeginInspection(Lane lane)
    {
        var lifetime = lane.Stop = CancellationTokenSource.CreateLinkedTokenSource(ended);
        lane.Worker = Task.Run(async () => {
            try { await Receive(lane.Job, lifetime.Token, true, null); }
            finally
            {
                lock (gate) { lifetime.Dispose(); lane.Stop = null; Pump(); }
            }
        });
        Track(lane.Worker);
    }

    private void Track(Task task) => worker = worker.IsCompleted ? task : Task.WhenAll(worker,task);

    private async Task InstallInOrder(GameUpdateJob job, string folder, CancellationToken stop, ICatalogInstaller? installer = null)
    {
        if (job.QueueOwner != null)
        {
            Task turn;
            lock (gate)
            {
                stop.ThrowIfCancellationRequested();
                var lane = lanes.Single(l => l.Job == job);
                receiving--;
                job.WaitForInstall();
                lane.Ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
                turn = lane.Ready.Task;
                installs.Enqueue(lane);
                Remember();
                Pump();
            }
            await turn.WaitAsync(stop);
            stop.ThrowIfCancellationRequested();
            // The catalog may have changed while another installer held the slot.
            // Check before handing off files and once more in Authorize.
            using var check = CancellationTokenSource.CreateLinkedTokenSource(stop);
            check.CancelAfter(TimeSpan.FromSeconds(12));
            var reason = blocked() ?? await recheck!(job.Plan!,check.Token);
            if (reason != null || !FitsQueue([job]))
            {
                lock (gate) { stop.ThrowIfCancellationRequested(); job.Stop(reason ?? "disk_full"); Remember(); }
                return;
            }
        }
        await ApplyInstall(job,folder,stop,installer);
    }
}
