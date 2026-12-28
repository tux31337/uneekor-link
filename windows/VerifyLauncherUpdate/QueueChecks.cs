using UneekorLauncher.Software.Availability;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

// Runs against the isolated Debug WPF assembly, an in-memory HTTP handler
// and a temporary DPAPI journal. Never loads a real product or service.
internal sealed partial class ProductTrialHost
{
    private async Task AllProducts()
    {
        foreach (var product in versions.Keys) grants.Add(product);
        choices = await Catalog();
        source.SingleFile = true;
    }

    internal static async Task CheckQueue()
    {
        await QueueFaults();
        await using var host = new ProductTrialHost();
        await host.AllProducts();
        host.source.Hold = true;
        var device = Guid.NewGuid().ToString();
        var agent = Guid.NewGuid();
        var instance = Guid.NewGuid();
        var owner = new string('a',64);
        var free = long.MaxValue;
        GameDayDownload Open() => new(host.root.FullName, device, "catalog", instance, default, () => null,
            _ => throw new InvalidOperationException(), host.http, reserved: () => true,
            resolve: id => host.choices.FirstOrDefault(x => x.Plan?.Id == id)?.Plan,
            recheck: host.Recheck, updater: host, confirm: host.Confirm) { FreeBytes = () => free };
        var pc = host.pc = Open();
        static void Check(bool ok, string detail)
        {
            if (!ok) throw new InvalidDataException("Queue: " + detail);
        }
        static async Task Until(Func<bool> ok)
        {
            using var deadline = new CancellationTokenSource(8000);
            while (!ok()) await Task.Delay(10, deadline.Token);
        }
        JsonElement Call(DownloadRequest? request = null, string? account = null, bool legacy = false) =>
            pc.Handle(new(Guid.NewGuid(), device, instance, "trial", DateTimeOffset.UtcNow.AddMinutes(1).ToUnixTimeMilliseconds(),
                request, true, catalog: true, trial_session: agent, queue_owner: legacy ? null : account ?? owner,
                queue_session: legacy ? null : agent));
        DownloadRequest Batch(string action) => new("enqueue", Guid.Empty, items: host.choices.Where(c => c.Plan != null)
            .Select(c => c.Plan!.Id).Distinct().Select(id => new DownloadRequest(action,Guid.NewGuid(),release_id:id)).ToArray());
        void Control(string op,UpdateStatus job)
        {
            var reply=Call(new(op, Guid.NewGuid(), Guid.Parse(job.JobId), op=="cancel"?null:job.Seq));
            Check(!reply.TryGetProperty("error",out _),op+" "+reply);
        }
        UpdateStatus[] Queue() => pc.LauncherQueue;
        var batch = Batch("setup");
        Check(batch.items!.Length==4,"five licenses share a single Refine setup");
        free = DownloadStorage.Reserve + 20000;
        Check(Call(batch).GetProperty("error").GetString()=="disk_full" && host.source.Reads==0,"aggregate space");
        free=long.MaxValue;
        var first=Call(batch);
        Check(first.GetProperty("new_job").GetBoolean(), "admission");
        await Until(()=>host.source.Reads==2);
        Check(Queue().Count(x=>x.Phase==UpdatePhase.Downloading)==2 &&
              Queue().Count(x=>x.Phase==UpdatePhase.Queued)==2, "two lanes");
        Check(Call(batch).GetProperty("new_job").GetBoolean()==false && host.source.Reads==2,"batch replay");
        Check(Call(Batch("setup")).GetProperty("error").GetString()=="update_in_progress","duplicate");
        Check(Call(null,new string('b',64)).GetProperty("queue").GetArrayLength()==0,"account isolation");
        Check(Call(null,legacy:true).GetProperty("job").ValueKind==JsonValueKind.Null, "legacy isolation");
        Check(Call(new("cancel",Guid.NewGuid(),Guid.Parse(Queue()[0].JobId)),legacy:true).TryGetProperty("error",out _),
            "legacy control");
        pc.LocalControl(Queue()[1],"pause");
        await Until(()=>Queue()[1].Phase==UpdatePhase.Paused && host.source.Reads>=3);
        foreach(var job in Queue().Where(j=>j.Phase!=UpdatePhase.Paused)) Control("pause",job);
        await pc.WhenIdle.WaitAsync(TimeSpan.FromSeconds(6));
        Check(Queue().All(j=>j.Phase==UpdatePhase.Paused),"pause all");
        foreach(var job in Queue()) Control("resume",job);
        await Until(()=>Queue().Count(j=>j.Phase==UpdatePhase.Downloading)==2);
        var ids=Queue().Select(j=>j.JobId).ToArray();
        pc.EndSession(true);
        await pc.WhenIdle.WaitAsync(TimeSpan.FromSeconds(6));
        agent=Guid.NewGuid();
        instance=Guid.NewGuid();
        pc=host.pc=Open();
        Call();
        Check(ids.SequenceEqual(Queue().Select(j=>j.JobId)) && Queue().All(j=>j.Phase==UpdatePhase.Interrupted),
            "restart keeps IDs without authorization");
        pc.LocalControl(Queue()[0],"resume");
        Check(Queue()[0].Phase==UpdatePhase.Interrupted,"local resume cannot inherit phone authority");
        host.source.Hold=false;
        foreach(var job in Queue()) Control("resume",job);
        await Until(()=>Queue().Count(j=>j.Phase==UpdatePhase.InstallWait)==3);
        var lead=Queue().Single(j=>j.Phase==UpdatePhase.Verifying);
        var waiting=Queue().First(j=>j.Phase==UpdatePhase.InstallWait);
        Control("pause",waiting);
        Control("resume",Queue().Single(j=>j.JobId==waiting.JobId));
        await Until(()=>Queue().Count(j=>j.Phase==UpdatePhase.InstallWait)==3);
        var withdrawn=Queue().Last(j=>j.Phase==UpdatePhase.InstallWait);
        host.grants.Remove(DownloadCatalog.Downloads[withdrawn.ReleaseId.Split('-')[0]]);
        if (withdrawn.ReleaseId.StartsWith("refine")) host.grants.Remove(Model.Refine);
        int permits=0;
        async Task Grant()
        {
            JsonElement target=default;
            await Until(()=>{
                target=pc.Permission(JsonSerializer.SerializeToElement(new { type="game_install_poll",expires_at_ms=DateTimeOffset.UtcNow.AddSeconds(5).ToUnixTimeMilliseconds()})).GetProperty("target");
                return target.ValueKind==JsonValueKind.Object;
            });
            Check(target.GetProperty("session").GetGuid()==agent && target.GetProperty("instance").GetGuid()==instance,"fresh context");
            pc.Permission(JsonSerializer.SerializeToElement(new { type="game_install_decision",target,approved=true,expires_at_ms=DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds()}));
            permits++;
        }
        await Grant();
        await Until(()=>host.starts==1);
        Check(Queue().Single(j=>j.InstallingOrChecking).JobId==lead.JobId, "one installer");
        host.failFirst=true;
        host.finish.TrySetResult();
        host.confirm.TrySetResult();
        await Grant();
        await Grant();
        await pc.WhenIdle.WaitAsync(TimeSpan.FromSeconds(8));
        Check(permits==3 && host.starts==3 && Queue().Count(j=>j.Phase==UpdatePhase.Completed)==2 &&
            Queue().Single(j=>j.JobId==withdrawn.JobId).Reason=="license_required" &&
            Queue().Single(j=>j.JobId==lead.JobId).Phase==UpdatePhase.RepairRequired,
            "independent grants, revoked license and installer failure: "+Call());
        pc=host.pc=Open();
        Call();
        Check(host.starts==3 && !pc.Busy && Queue().Any(j=>j.Phase==UpdatePhase.RepairRequired),"no re-install after recovery");
        Console.WriteLine("PASS five products, two downloads, one installer, restart, pause/resume, grant and failure isolation");
    }

    private static void CheckJournalContention(DirectoryInfo root, string device)
    {
        var journal = new GameDayJournal(root.FullName, device, "catalog");
        var entries = journal.Load();
        var path = root.EnumerateFiles("*.job").Single().FullName;
        // Test both legacy readers and concurrent catalog snapshots on Windows.
        foreach (var (sharing, holdMs) in new[] {
            (FileShare.Read, 40), (FileShare.Read | FileShare.Delete, 40), (FileShare.Read, 350) })
        {
            using var reader = File.Open(path, FileMode.Open, FileAccess.Read, sharing);
            var release = new Thread(() => { Thread.Sleep(holdMs); reader.Dispose(); });
            release.Start();
            try { journal.Save(entries); }
            finally { release.Join(); }
        }
        using (File.OpenRead(path))
        {
            var rejected = false;
            try { journal.Save(entries[..^1]); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { rejected = true; }
            if (!rejected) throw new InvalidDataException("Locked journal replaced");
        }
        if (root.EnumerateFiles("*.job.*.tmp").Any() ||
            !journal.Load().Select(x => x.Status).SequenceEqual(entries.Select(x => x.Status)))
            throw new InvalidDataException("Journal changed after failed replacement");
        Console.WriteLine("PASS temporary journal contention and failed replacement preserves the previous state");
    }

    private static async Task QueueFaults()
    {
        await using var host = new ProductTrialHost();
        await host.AllProducts();
        var device=Guid.NewGuid().ToString();
        var agent=Guid.NewGuid();
        var instance=Guid.NewGuid();
        var owner=new string('a',64);
        long space=long.MaxValue;
        var pc=host.pc=new GameDayDownload(host.root.FullName,device,"catalog",instance,default,()=>null,
            _=>throw new InvalidOperationException(),host.http,reserved:()=>true,
            resolve:id=>host.choices.FirstOrDefault(c=>c.Plan?.Id==id)?.Plan,
            recheck:host.Recheck,updater:host,confirm:host.Confirm)
            { DownloadLimit=1, FreeBytes=()=>Interlocked.Read(ref space) };
        void Send(DownloadRequest request)
        {
            var reply=pc.Handle(new(Guid.NewGuid(),device,instance,"trial",DateTimeOffset.UtcNow.AddMinutes(1).ToUnixTimeMilliseconds(),
                request,true,catalog:true,trial_session:agent,queue_owner:owner,queue_session:agent));
            if(reply.TryGetProperty("error",out _)) throw new InvalidDataException(reply.ToString());
        }
        static DownloadRequest Command(string action,UpdateStatus job) =>
            new(action,Guid.NewGuid(),Guid.Parse(job.JobId),action=="cancel"?null:job.Seq);
        var items=host.choices.Where(c=>c.Plan!=null).Select(c=>c.Plan!.Id).Distinct()
            .Select(id=>new DownloadRequest("start",Guid.NewGuid(),release_id:id)).ToArray();
        host.source.Interrupt=true;
        host.source.Hold=true;
        Send(new("enqueue",Guid.Empty,items:items));
        using var stop=new CancellationTokenSource(10000);
        while(host.source.Reads<2) await Task.Delay(10,stop.Token);
        var jobs=pc.LauncherQueue;
        if(jobs[0].Phase!=UpdatePhase.Interrupted || jobs[1].Phase!=UpdatePhase.Downloading ||
            jobs.Skip(2).Any(j=>j.Phase!=UpdatePhase.Queued)) throw new InvalidDataException("lost network blocked next file");
        Send(Command("resume",jobs[0]));
        pc.RenewQueue(Guid.Parse(jobs[3].JobId),false,0,agent);
        foreach(var job in pc.LauncherQueue.Where(j=>j.CanCancel)) Send(Command("cancel",job));
        await pc.WhenIdle.WaitAsync(stop.Token);
        if(pc.LauncherQueue.Count(j=>j.Reason=="canceled")!=3 || pc.LauncherQueue[3].Reason!="session_ended")
            throw new InvalidDataException("cancel and revoke");
        var release=host.choices.First(c=>c.Plan?.Data!=null).Plan!.Id;
        host.source.Hold=false;
        host.source.AfterRead=()=>Interlocked.Exchange(ref space,1);
        Send(new("start",Guid.NewGuid(),release_id:release));
        await pc.WhenIdle.WaitAsync(stop.Token);
        if(pc.LauncherQueue.Single() is not {Reason:"disk_full",Received:>0}) throw new InvalidDataException("disk failure");
        host.source.AfterRead=null;
        Interlocked.Exchange(ref space,long.MaxValue);
        Send(new("start",Guid.NewGuid(),release_id:release));
        await pc.WhenIdle.WaitAsync(stop.Token);
        if(pc.LauncherQueue.Single().Phase!=UpdatePhase.Downloaded || host.starts!=0)
            throw new InvalidDataException("retry after disk failure");
        var completed = pc.LauncherQueue.Single();
        CheckJournalContention(host.root, device);
        var choice = host.choices.First(c => c.Plan?.Id == release);
        if (pc.Offer(choice).state != "downloaded") throw new InvalidDataException("retained file not offered");
        var reads = host.source.Reads;
        // Cache cleanup removes the package directory, preserving the signed-in user's history.
        Directory.Move(Path.Combine(host.root.FullName, completed.JobId), Path.Combine(host.root.FullName, "archived"));
        if (pc.Offer(choice) != choice.Offer) throw new InvalidDataException("missing files hide the download");
        Send(new("start", Guid.NewGuid(), release_id: release));
        await pc.WhenIdle.WaitAsync(stop.Token);
        var replacement = pc.LauncherQueue.Single();
        if (replacement.JobId == completed.JobId || replacement.Phase != UpdatePhase.Downloaded ||
            host.source.Reads <= reads || host.starts != 0 || pc.Offer(choice).state != "downloaded")
            throw new InvalidDataException("expected a new file transfer after cache cleanup");
        Console.WriteLine("PASS removed cache offered again, new job and bytes, no installer");
        Console.WriteLine("PASS network interruption, configured single slot, management withdrawal, cancel all, mid-download disk loss");
    }
}
