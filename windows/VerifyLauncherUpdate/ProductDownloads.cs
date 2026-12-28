using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Availability;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

internal static class ProductDownloads
{
    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidDataException("Product download contract");
    }

    internal sealed class Source : HttpMessageHandler
    {
        internal int Reads;
        internal bool Hold;
        internal Func<Uri, CancellationToken, Task>? BeforeRead;
        internal bool SingleFile;
        internal bool Interrupt;
        internal Action? AfterRead;
        internal bool Corrupt;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
        {
            Interlocked.Increment(ref Reads);
            if (BeforeRead != null) await BeforeRead(request.RequestUri!, stop);
            if (SingleFile || request.RequestUri!.AbsolutePath.EndsWith(".nsisbin"))
            {
                if (Interrupt) { Interrupt = false; throw new HttpRequestException(); }
                if (Hold) await Task.Delay(Timeout.Infinite, stop);
            }
            AfterRead?.Invoke();
            var range = request.Headers.Range!.Ranges.Single();
            long first = range.From!.Value, last = range.To!.Value;
            var reply = new HttpResponseMessage(HttpStatusCode.PartialContent)
            {
                Content = new ByteArrayContent(new byte[last - first + 1])
            };
            reply.Headers.ETag = new EntityTagHeaderValue(Corrupt ? "\"bad\"" : "\"ok\"");
            reply.Content.Headers.ContentRange = new ContentRangeHeaderValue(first, last, last + 1);
            return reply;
        }
    }

    internal static async Task Run()
    {
        DownloadLicenseChecks.Run();
        await ProductTrialHost.CheckCatalogs();
        await ManagementChecks.Run();
        await SessionCache();
        await ProductTrialHost.CheckSharedDownloads();
        Require(DownloadCatalog.DownloadTarget(Model.Refine, false, new(2, 3, 9)) == Model.Refine);
        Require(DownloadCatalog.DownloadTarget(Model.Refine, false, new(2, 4, 0)) == Model.RefinePlus);
        Require(DownloadCatalog.DownloadTarget(Model.Refine, true, null) == Model.RefinePlus);
        Require(AvailabilityRules.AccessFor(Model.RefinePlus, new HashSet<Model> { Model.Refine }, false) == Access.Denied);
        Require(AvailabilityRules.AccessFor(Model.RefinePlus, new HashSet<Model> { Model.Refine }, true) == Access.RefineOnly);
        Require(AvailabilityRules.AccessFor(Model.Refine, new HashSet<Model> { Model.SubscriptionPro }, false) == Access.Granted);
        using var source = new Source { Hold = true };
        using var http = new HttpClient(source);
        var root = Directory.CreateTempSubdirectory("link-download-").FullName;
        var instance = Guid.NewGuid();
        var device = Guid.NewGuid().ToString();
        var plans = new Dictionary<string, StagingPlan>();
        foreach (var product in DownloadCatalog.Downloads.Keys)
        foreach (var kind in new[] { "setup", "update" })
        {
            var id = $"{product}-release-{kind}-3.0.1";
            var url = $"https://download.uneekor.com/dist/{product}/{kind}";
            plans[id] = new(id, kind == "setup" ? "" : "3.0.0", "3.0.1", new(url + ".exe"),
                product == "view" ? null : new(url + ".nsisbin"), new(1000, "\"ok\"", null),
                product == "view" ? null : new(12000, "\"ok\"", null));
        }
        var common = plans["refine-release-update-3.0.1"];
        DownloadChoice[] lowerOnly = [
            new(new("refine", "update", common.Id, common.Version), common),
            new(new("refine_plus", "license_required"))
        ];
        DownloadCatalog.ShareRefine(lowerOnly);
        Require(lowerOnly[0].Plan == common && lowerOnly[1].Offer.state == "license_required");
        string? denial = null;
        var published = new List<UpdateStatus>();
        GameDayDownload Open() => new(root, device, "owner", instance, default, () => null,
            _ => throw new InvalidOperationException(), http, resolve: plans.GetValueOrDefault,
            recheck: (plan, _) => Task.FromResult(denial)) { LauncherPhaseChanged = published.Add };
        var pc = Open();
        JsonElement Call(DownloadRequest? request = null) => pc.Handle(new(Guid.NewGuid(), device, instance, "owner",
            DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds(), request, true, catalog: true));
        DownloadRequest Start(string release) => new("start", Guid.NewGuid(), release_id: release);
        async Task<UpdateStatus> Wait(UpdatePhase phase)
        {
            for (int i = 0; i < 300; i++)
            {
                if (pc.Current is { } s && s.Phase == phase) return s;
                await Task.Delay(10);
            }
            throw new InvalidDataException(pc.Current?.ToString() ?? "missing job");
        }

        try
        {
            Require(!PackageDownload.Allowed(new("https://download.uneekor.com.example/dist/test.exe")));
            Require(!PackageDownload.Allowed(new("file:///C:/test.exe")));
            Require(Call().GetProperty("job").ValueKind == JsonValueKind.Null);
            Require(Call(Start("view-release-update-9.9.9")).TryGetProperty("error", out _));
            Require(pc.LauncherStatus == null && published.Count == 0);
            var first = Start(plans.Keys.First());
            var id = Call(first).GetProperty("job").GetProperty("job_id").GetGuid();
            Require(Call(first).GetProperty("job").GetProperty("job_id").GetGuid() == id);
            Require(Call(Start(plans.Keys.Last())).GetProperty("error").GetString() == "update_in_progress");
            for (int i = 0; i < 300 && pc.Current?.Received != 1000; i++) await Task.Delay(10);
            Require(pc.Current?.Received == 1000);
            pc.LocalControl(pc.Current!, "pause");
            var paused = await Wait(UpdatePhase.Paused);
            Require(pc.LauncherStatus == paused);
            var mobile = Call().GetProperty("job");
            Require(mobile.GetProperty("job_id").GetGuid() == id && mobile.GetProperty("phase").GetString() == "paused" &&
                mobile.GetProperty("seq").GetInt64() == paused.Seq && mobile.GetProperty("received").GetInt64() == paused.Received);
            pc.LocalControl(paused, "resume");
            var resumed = await Wait(UpdatePhase.Downloading);
            mobile = Call().GetProperty("job");
            Require(mobile.GetProperty("job_id").GetGuid() == id && mobile.GetProperty("phase").GetString() == "downloading" &&
                mobile.GetProperty("seq").GetInt64() > paused.Seq);
            pc.LocalControl(resumed, "pause");
            paused = await Wait(UpdatePhase.Paused);
            pc.EndSession(shutdown: true);
            instance = Guid.NewGuid();
            pc = Open();
            Require(Call().GetProperty("job").GetProperty("job_id").GetGuid() == id);
            Require(pc.Current?.Received == 1000 && pc.LauncherStatus == paused);
            Call(new("resume", Guid.NewGuid(), id, paused.Seq));
            pc.LocalControl(await Wait(UpdatePhase.Downloading), "cancel");
            Require((await Wait(UpdatePhase.Stopped)).Reason == "canceled");
            denial = "license_required";
            Call(Start(plans.Keys.Last()));
            Require((await Wait(UpdatePhase.Stopped)).Reason == denial);
            denial = null;
            source.Hold = false;
            source.Corrupt = true;
            Call(Start(plans.Keys.Last()));
            Require((await Wait(UpdatePhase.Stopped)).Reason == "file_corrupt");
            source.Corrupt = false;
            foreach (var plan in plans.Values)
            {
                var start = Call(Start(plan.Id));
                Require(start.GetProperty("new_job").GetBoolean());
                var done = await Wait(UpdatePhase.Downloaded);
                Require(pc.LauncherStatus == done && published.Where(s => s.JobId == done.JobId)
                    .Select(s => s.WirePhase).SequenceEqual(["downloading", "verifying", "downloaded"]));
                Require(done.ReleaseId == plan.Id && done.Percent == 100 && done.Version == null &&
                    done.Total == (plan.Data == null ? 1000 : 13000));
                Require(File.Exists(Path.Combine(root, done.JobId, "data.part")) == (plan.Data != null));
                Require(Call().GetProperty("job").GetProperty("starts").GetInt32() == 0);
            }
            var previous = plans.Values.First();
            Require(pc.Offer(new(new("gameday", "setup", previous.Id, previous.Version), previous)).state == "downloaded");
            Require(Call(Start(previous.Id)).TryGetProperty("error", out _));
            int reads = source.Reads;
            pc.EndSession(shutdown: true);
            instance = Guid.NewGuid();
            pc = Open();
            published.Clear();
            Require(Call().GetProperty("job").GetProperty("phase").GetString() == "verifying");
            Require(pc.LauncherStatus == null);
            await Wait(UpdatePhase.Downloaded);
            Require(pc.LauncherStatus == null && published.Count == 0 && source.Reads == reads);
            Console.WriteLine("5 products x setup/update, UI controls, conflicts, license, ETag, journal recovery OK");
        }
        finally { Directory.Delete(root, recursive: true); }
    }

    private static async Task SessionCache()
    {
        using var source = new Source { Hold = true };
        using var http = new HttpClient(source);
        var root = Directory.CreateTempSubdirectory("link-session-");
        var session = new LinkSession();
        var device = Guid.NewGuid().ToString();
        var window = Guid.NewGuid();
        var view = new StagingPlan(ViewPackage.ViewRelease, "", ViewPackage.Version,
            new("https://download.uneekor.com/dist/view.exe"), null, new(1000, "\"ok\"", null), null);
        var pair = new StagingPlan(RefinePackage.Release, "2.4.2", "2.4.3",
            new("https://download.uneekor.com/dist/update.exe"), new("https://download.uneekor.com/dist/update.nsisbin"),
            new(1000, "\"ok\"", null), new(12000, "\"ok\"", null));
        GameDayDownload Open()
        {
            var login = session.Login;
            var pc = new GameDayDownload(root.FullName, device, login.Uid!, window, login.Ended,
                () => null, _ => throw new InvalidOperationException(), http,
                resolve: id => id == view.Id ? view : pair, recheck: (_, _) => Task.FromResult<string?>(null));
            login.Ended.Register(() => pc.EndSession(login.PreserveDownloads));
            return pc;
        }
        JsonElement Call(GameDayDownload pc, DownloadRequest? request = null) => pc.Handle(
            new(Guid.NewGuid(), device, window, "owner", long.MaxValue, request, true, catalog: true));
        var start = new DownloadRequest("start", Guid.NewGuid(), release_id: view.Id);
        var jobs = new List<GameDayDownload>();
        try
        {
            await session.BeforeTokenUpdateAsync("owner", "first", true);
            var first = Open();
            jobs.Add(first);
            var original = Call(first, start).GetProperty("job").GetProperty("job_id").GetString()!;
            await first.WhenIdle.WaitAsync(TimeSpan.FromSeconds(5));
            Require(first.Current?.Phase == UpdatePhase.Downloaded);
            var file = Path.Combine(root.FullName, original, "installer.part");
            var previous = session.Login;
            await session.BeforeTokenUpdateAsync("owner", "second", true);
            await first.WhenIdle;
            Require(previous.Ended.IsCancellationRequested && Call(first).GetProperty("error").GetString() == "unavailable");
            Require(File.Exists(file));
            var inspecting = Open();
            jobs.Add(inspecting);
            Require(Call(inspecting).GetProperty("job").GetProperty("phase").GetString() == "verifying");
            await session.BeforeTokenUpdateAsync("other", "during-inspection", true);
            await inspecting.WhenIdle;
            Require(File.Exists(file) && RetainedPackage.Find(device, view, root.FullName)?.Folder == Path.GetDirectoryName(file));
            await session.BeforeTokenUpdateAsync("owner", "after-inspection", true);
            var restored = Open();
            jobs.Add(restored);
            Require(Call(restored, start).GetProperty("job").GetProperty("job_id").GetString() == original);
            await restored.WhenIdle;
            Require(source.Reads == 1 && restored.Current?.Phase == UpdatePhase.Downloaded && restored.LauncherStatus == null);
            Call(restored, new("start", Guid.NewGuid(), release_id: pair.Id));
            using var limit = new CancellationTokenSource(5000);
            while (restored.Current?.Received != 1000) await Task.Delay(10, limit.Token);
            var partial = Path.Combine(root.FullName, restored.Current.JobId);
            await session.BeforeTokenUpdateAsync("owner", "third", true);
            await restored.WhenIdle;
            var next = Open();
            jobs.Add(next);
            int reads = source.Reads;
            Require(Call(next).GetProperty("job").GetProperty("phase").GetString() == "interrupted");
            Require(next.LauncherStatus?.Phase == UpdatePhase.Interrupted);
            Require(Call(next, start).GetProperty("job").GetProperty("starts").GetInt32() == 0 &&
                source.Reads == reads && File.Exists(file) && Directory.Exists(partial));
            await session.StopAsync();
            await next.WhenIdle;
            Require(File.Exists(file) && Directory.Exists(partial) && root.EnumerateFiles("*.job").Any());
            await session.BeforeTokenUpdateAsync("owner", "fourth", true);
            var last = Open();
            jobs.Add(last);
            Call(last, start);
            await last.WhenIdle;
            await session.BeforeTokenUpdateAsync("other", "fifth", true);
            await last.WhenIdle;
            Require(Call(Open()).GetProperty("job").ValueKind == JsonValueKind.Null && File.Exists(file) &&
                RetainedPackage.Find(device, pair, root.FullName) == null);
            await session.BeforeTokenUpdateAsync("owner", "sixth", true);
            var returned = Open();
            jobs.Add(returned);
            Require(Call(returned).GetProperty("job").GetProperty("phase").GetString() == "interrupted");
            Require(Call(returned, start).GetProperty("job").GetProperty("job_id").GetString() == original);
            Require(source.Reads == reads && File.Exists(file) && Directory.Exists(partial));
            Console.WriteLine("Re-login and account switch preserve files without exposing jobs or automatically resuming");
        }
        finally
        {
            await session.StopAsync();
            foreach (var pc in jobs) await pc.WhenIdle;
            root.Delete(true);
        }
    }
}
