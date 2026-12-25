using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

// Exercise the new path from an unpaired profile to a fresh, one-shot
// permission check. Never open an installer, connect to a server or run a task.
internal static class FlowChecks
{
    internal static StagingPlan Plan(bool view)
    {
        const string url = "https://download.uneekor.com/dist/read-only";
        return view ? new StagingPlan(ViewPackage.ViewRelease, "", ViewPackage.Version, new(url + ".exe"),
            null, new(ViewPackage.ViewSize, "\"test\"", null), null) :
            new StagingPlan(RefinePackage.Release, "2.4.2", "2.4.3", new(url + ".exe"), new(url + ".nsisbin"),
                new(RefinePackage.ImageSize, "\"test\"", null), new(RefinePackage.DataSize, "\"test\"", null));
    }

    private static void Expect(bool ok)
    {
        if (!ok) throw new InvalidDataException("Installer permission or recovery check failed");
    }

    private sealed class NoNetwork : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
            => throw new InvalidOperationException("No network in the permission test");
    }

    private sealed class Fixture(string source, string mode) : ICatalogInstaller
    {
        internal int Calls, Starts;
        public bool Available(StagingPlan plan) => true;
        public async Task<int> Execute(StagingPlan plan, string folder, Guid job, Func<Task<long>> permit,
            Action started, CancellationToken stop)
        {
            Expect(folder == source && ++Calls == 1);
            if (await permit() == 0) return -1;
            Starts++;
            started();
            if (mode == "lost") throw new IOException();
            return 0;
        }
    }

    internal static async Task Run()
    {
        using var transport = new HttpClient(new NoNetwork());
        foreach (bool view in new[] { true, false })
        {
            var plan = Plan(view);
            var source = DemoCache.Find(plan) ?? throw new FileNotFoundException("Expected a retained cache candidate");
            foreach (string mode in new[] { "deny", "approve", "lost", "mismatch" })
            {
                var folder = Directory.CreateTempSubdirectory("link-permit-");
                var probe = new Fixture(source, mode);
                var device = Guid.NewGuid().ToString();
                var session = Guid.NewGuid();
                var instance = Guid.NewGuid();
                var request = new DownloadRequest(view ? "setup" : "update", Guid.NewGuid(), release_id: plan.Id);
                GameDayDownload Open() => new(folder.FullName, device, "new-owner", instance, default,
                    () => null, _ => throw new InvalidOperationException(), transport, reserved: () => true,
                    resolve: id => id == plan.Id ? plan : null, recheck: (_, _) => Task.FromResult<string?>(null),
                    updater: probe, confirm: (_, _) => Task.FromResult<string?>(mode == "mismatch" ? "installed_files" : null));
                var pc = Open();
                long Deadline() => DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds();
                JsonElement Send(Guid? permit) => pc.Handle(new(Guid.NewGuid(), device, instance, "new-owner",
                    Deadline(), request, true, catalog: true, setup_session: view ? permit : null,
                    update_session: view ? null : permit));
                try
                {
                    Expect(Send(null).TryGetProperty("error", out _) && probe.Calls == 0);
                    var job = Send(session).GetProperty("job").GetProperty("job_id").GetGuid();
                    var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", expires_at_ms = Deadline() });
                    JsonElement target;
                    using var limit = new CancellationTokenSource(3000);
                    do
                    {
                        await Task.Delay(20, limit.Token);
                        target = pc.Permission(poll).GetProperty("target");
                    } while (target.ValueKind != JsonValueKind.Object);
                    Expect(target.GetProperty("job_id").GetGuid() == job &&
                        target.GetProperty("request_key").GetGuid() == request.request_key &&
                        target.GetProperty("session").GetGuid() == session &&
                        pc.Permission(poll).GetProperty("target").ValueKind == JsonValueKind.Null);
                    pc.Permission(JsonSerializer.SerializeToElement(new { type = "game_install_decision", target,
                        approved = mode != "deny", expires_at_ms = Deadline() }));
                    await pc.WhenIdle;
                    var expected = mode switch {
                        "deny" => UpdatePhase.Stopped, "approve" => UpdatePhase.Completed, _ => UpdatePhase.RepairRequired
                    };
                    Expect(pc.Current?.Phase == expected && probe.Starts == (mode == "deny" ? 0 : 1));
                    instance = Guid.NewGuid();
                    pc = Open();
                    Expect(Send(Guid.NewGuid()).GetProperty("job").GetProperty("job_id").GetGuid() == job);
                    await pc.WhenIdle;
                    Expect(probe.Calls == 1 && pc.Current?.Phase == expected && DemoCache.Find(plan) == source);
                }
                finally { await pc.WhenIdle; folder.Delete(true); }
            }
            Console.WriteLine($"{plan.Id}: no grant, denied, approved, lost result, version mismatch, replay OK (fixture)");
        }
        Console.WriteLine("No real installer starts, network or changes to registration.");
    }
}
