using System.Reflection;
using System.Runtime.Loader;
using System.Security.Principal;
using System.Text.Json;
using Uneekor.RefineUpdater;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Views;

internal static class ServiceTests
{
    private static void Expect(bool pass, string name)
    {
        if (!pass) throw new InvalidDataException(name);
    }

    private static async Task<int> Main(string[] args)
    {
        try
        {
            using var current = WindowsIdentity.GetCurrent();
            Expect(!new WindowsPrincipal(current).IsInRole(WindowsBuiltInRole.Administrator), "Use a non-elevated desktop");
            await Verify.Main();
            CheckProgress();
            CheckViewClaims();
            Expect(RegistrationFlow.Service == GameService.Name && !GameService.Ready, "Default availability");
            var owner = current.User!;
            if (args.Length > 1) throw new ArgumentException("Expected at most one launcher directory");
            if (args.Length == 1) CheckLauncher(owner, args[0]);
            else Console.WriteLine("Standalone checks. Supply the launcher directory to verify WPF startup and its service pin.");
            Expect(RefinePackage.Load() == RefinePackage.Observed, "Refine+ signed inventory");
            Console.WriteLine("Internal Refine+ signature OK");
            using var layout = typeof(ServiceTests).Assembly.GetManifestResourceStream("refine-space.json")!;
            Console.WriteLine($"Refine+ bytes required {DemoStorage.Required(false, layout)}, free {new DriveInfo("C").AvailableFreeSpace}");
            await Pipe(owner);
            foreach (bool view in new[] { true, false })
                foreach (string result in new[] { "ok", "deny", "unknown", "mismatch", "space" })
                    await CheckIntent(view, result);
            Console.WriteLine("VIEW + Refine+ installation checks OK. No UAC, installer, credential change or network.");
            return 0;
        }
        catch (Exception e) { Console.Error.WriteLine(e); return 1; }
    }

    private static void CheckViewClaims()
    {
        var temp = Directory.CreateTempSubdirectory("uneekor-view-claims-");
        try
        {
            var id = Guid.NewGuid();
            var next = Guid.NewGuid();
            var start = DateTime.UtcNow.AddSeconds(-2);
            byte[] Receipt(Guid recorded, int exit = 0, bool installed = true) =>
                JsonSerializer.SerializeToUtf8Bytes(new { id = recorded, pid = 42, exit, installed, start, end = DateTime.UtcNow });
            string First(string name) => Path.Combine(temp.FullName, name + ".claim");
            string first = First("view");
            Expect(InstallClaims.NextView(first, null) == first && !File.Exists(first), "read-only first offer");
            Expect(InstallClaims.NextView(first, Guid.Empty) == null, "empty job");
            File.WriteAllBytes(first, id.ToByteArray());
            Expect(InstallClaims.NextView(first, next) == null, "unconfirmed attempt");
            using (var marker = File.Open(first, FileMode.Append, FileAccess.Write, FileShare.None))
            {
                marker.Write(Receipt(id));
                Expect(InstallClaims.NextView(first, next) == null, "still writing result");
            }
            var original = File.ReadAllBytes(first);
            var second = InstallClaims.NextView(first, next);
            Expect(second == first + ".000001" && InstallClaims.NextView(first, null) == second &&
                InstallClaims.NextView(first, id) == null, "fresh job only after verified success");
            using (var slot = File.Open(second!, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                slot.Write(next.ToByteArray());
            Expect(InstallClaims.NextView(first, null) == null, "second attempt incomplete");
            using (var slot = File.Open(second!, FileMode.Append, FileAccess.Write, FileShare.None))
                slot.Write(Receipt(next));
            Expect(InstallClaims.NextView(first, id) == null && InstallClaims.NextView(first, next) == null &&
                InstallClaims.NextView(first, Guid.NewGuid()) == first + ".000002" &&
                File.ReadAllBytes(first).SequenceEqual(original), "history and replay after second success");
            File.WriteAllBytes(first + ".000003", original);
            Expect(InstallClaims.NextView(first, null) == null, "gap in history");

            foreach (var (name, bytes) in new (string, byte[])[] {
                ("failed", Receipt(id, exit: 1)), ("missing", Receipt(id, installed: false)),
                ("other", Receipt(next)), ("partial", Receipt(id)[..^2]),
                ("incomplete", JsonSerializer.SerializeToUtf8Bytes(new { id, installed = true, exit = 0 }))
            })
            {
                string path = First(name);
                File.WriteAllBytes(path, [.. id.ToByteArray(), .. bytes]);
                Expect(InstallClaims.NextView(path, null) == null && InstallClaims.NextView(path, next) == null, name);
            }
            Console.WriteLine("VIEW receipts: verified prior installs retained, incomplete results and replay blocked");
        }
        finally { temp.Delete(true); }
    }

    private static void CheckProgress()
    {
        var job = new UpdateStatus("test", RefinePackage.Release, 1, UpdatePhase.Downloading, 3, 8);
        foreach (var phase in new[] { UpdatePhase.Downloading, UpdatePhase.Paused, UpdatePhase.Interrupted })
        {
            var transfer = job with { Phase = phase };
            Expect(transfer.DownloadPercent == 37 && !transfer.Indeterminate, $"Transfer {phase}");
        }
        foreach (var phase in new[] { UpdatePhase.Verifying, UpdatePhase.Permitted, UpdatePhase.Installing, UpdatePhase.Checking })
        {
            var active = job with { Phase = phase, Received = job.Total };
            Expect(active.DownloadPercent == null && active.Indeterminate && active.Received == active.Total, $"Working {phase}");
        }
        foreach (var phase in new[] { UpdatePhase.Downloaded, UpdatePhase.Completed, UpdatePhase.Stopped,
            UpdatePhase.Failed, UpdatePhase.RepairRequired, UpdatePhase.Unknown, UpdatePhase.RebootRequired })
        {
            var terminal = job with { Phase = phase, Received = job.Total };
            Expect(terminal.DownloadPercent == null && !terminal.Indeterminate, $"Stopped {phase}");
        }
        Console.WriteLine("Transfer percentages, indeterminate stages and terminal states OK");
    }

    private static void CheckLauncher(SecurityIdentifier owner, string directory)
    {
        string launcher = Path.Combine(Path.GetFullPath(directory), "UneekorLauncher.exe");
        string service = Path.Combine(Path.GetDirectoryName(launcher)!, "GameService", GameService.FileName);
        var approved = GameService.Registration.Capture(owner, launcher, service);
        var prior = approved with { AssemblyHash = new string('1', 64) };
        string expected = new string('A', 64);
        Expect(ServiceRegistration.CanRenew(prior, approved, expected, expected), "explicit renewal");
        Expect(!ServiceRegistration.CanRenew(approved, approved, expected, expected) &&
            !ServiceRegistration.CanRenew(prior, approved, expected, new string('B', 64)), "stale renewal");
        // Executing Debug's selector also runs the launcher's module initializer.
        // Resolve its dependencies beside the tested DLL, without running WPF Main.
        var dll = Path.ChangeExtension(launcher, ".dll");
        var resolver = new AssemblyDependencyResolver(dll);
        var context = new AssemblyLoadContext("LauncherCheck");
        context.Resolving += (loader, name) => resolver.ResolveAssemblyToPath(name) is string path
            ? loader.LoadFromAssemblyPath(path) : null;
        var assembly = context.LoadFromAssemblyPath(dll);
        const BindingFlags hidden = BindingFlags.NonPublic | BindingFlags.Instance;
        var window = assembly.GetType("UneekorLauncher.Views.MainWindow", true)!;
        foreach (var method in new[] { "OnContentRendered", "ConfirmGameService", "RegisterGameService", "StartGameAgent" })
            Expect(window.GetMethod(method, hidden)?.DeclaringType == window, "WPF " + method);
        var pin = assembly.GetType(typeof(GameServicePin).FullName!, true)!
            .GetField("Sha256", BindingFlags.NonPublic | BindingFlags.Static)!.GetRawConstantValue();
        Expect(approved.ServiceHash == GameServicePin.Sha256 && (string?)pin == approved.ServiceHash, "Service pin");
        if (assembly.GetType("UneekorLauncher.Link.DebugGameStartup") is { } startup)
            CheckDebugStartup(owner, assembly, startup, Path.GetDirectoryName(launcher)!);
        foreach (var other in new[] { approved with { Owner = "S-1-5-18" }, approved with { Launcher = launcher + ".other" } })
        {
            Expect(!ServiceRegistration.CanRenew(prior, other, expected, expected), "unrelated renewal");
            try { other.Verify(owner, launcher); throw new Exception("different registration accepted"); }
            catch (UnauthorizedAccessException) { }
        }
        Console.WriteLine("WPF 3.0.4 startup and service pin OK");
    }

    private static void CheckDebugStartup(SecurityIdentifier owner, Assembly assembly, Type startup, string directory)
    {
        Expect(assembly.EntryPoint?.DeclaringType == startup, "Debug startup selection");
        foreach (string file in new[] { "UneekorLinkAgent.exe", "UneekorLinkAgent.dll", "UneekorLinkAgent.runtimeconfig.json",
            "UneekorLinkAgent.deps.json", "Serilog.dll" })
            RefinePackage.Plain(Path.Combine(directory, "LinkAgent", file));
        var select = startup.GetMethod("ApprovedLauncher", BindingFlags.NonPublic | BindingFlags.Static)!;
        string? Selected(string folder) => (string?)select.Invoke(null, [folder]);
        Expect(Selected(Path.Combine(directory, "other")) == null, "Debug must reject a different sibling");
        var actual = Selected(directory);
        var sibling = Path.GetFullPath(@"..\GameService025\UneekorLauncher.exe", directory);
        if (GameService.RunningPid() > 0 && File.Exists(GameService.Receipt) &&
            GameService.Registration.Read() is { } registration && registration.Owner == owner.Value &&
            registration.ServiceHash == GameServicePin.Sha256 &&
            string.Equals(sibling, registration.Launcher, StringComparison.OrdinalIgnoreCase))
        {
            registration.Verify(owner, sibling);
            Expect(actual == sibling, "Debug must reuse the approved 3.0.4 launcher");
            Console.WriteLine("Debug selects verified GameService025 and rejects unrelated paths. No process launched.");
        }
        else
        {
            Expect(actual == null, "Debug must use local WPF without matching approval");
            Console.WriteLine("Debug selects local WPF and rejects unrelated paths. No process launched.");
        }
    }

    private static async Task Pipe(SecurityIdentifier owner)
    {
        var name = "UneekorGameInstallTest." + Guid.NewGuid().ToString("N");
        using var pipe = GameInstallService.Open(name, owner);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(6));
        var token = timeout.Token;
        foreach (bool view in new[] { true, false })
        {
            var frame = GameService.Frame(view, Guid.NewGuid(), Environment.ProcessId);
            var wait = pipe.WaitForConnectionAsync(token);
            var client = GameService.Exchange(name, frame, () => Environment.ProcessId, token);
            await wait;
            var received = await GameInstallService.Read(pipe, owner, Environment.ProcessPath!, token);
            Expect(frame.SequenceEqual(received), "pipe frame");
            await GameInstallService.Acknowledge(pipe, received, token);
            await client;
            pipe.Disconnect();
        }
        try
        {
            await GameService.Exchange(name, GameService.Frame(true, Guid.NewGuid(), Environment.ProcessId),
                () => Environment.ProcessId + 1, token);
            throw new Exception("wrong service PID accepted");
        }
        catch (UnauthorizedAccessException) { }
        Console.WriteLine("Local pipe checked SID, console session, path and PID for both actions, foreign service refused");
    }

    private sealed class NoNetwork : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token) =>
            throw new InvalidOperationException("Network forbidden");
    }

    private sealed class Install(string source, string result) : ICatalogInstaller
    {
        internal int Calls, Starts;
        public bool Available(StagingPlan plan) => true;
        public async Task<int> Execute(StagingPlan plan, string folder, Guid job, Func<Task<long>> permit,
            Action started, CancellationToken token)
        {
            Expect(folder == source && ++Calls == 1, "wrong source or duplicate request");
            if (result == "space") throw new GameService.SpaceRequired();
            if (await permit() <= 0) return -1;
            Starts++;
            started();
            if (result == "unknown") throw new IOException();
            return 0;
        }
    }

    private static async Task CheckIntent(bool view, string result)
    {
        using var transport = new HttpClient(new NoNetwork());
        const string url = "https://download.uneekor.com/dist/fixture";
        var plan = view ? new StagingPlan(ViewPackage.ViewRelease, "", ViewPackage.Version, new(url + ".exe"),
            null, new(ViewPackage.ViewSize, "\"a\"", null), null) :
            new StagingPlan(RefinePackage.Release, "2.4.2", "2.4.3", new(url + ".exe"), new(url + ".nsisbin"),
                new(RefinePackage.ImageSize, "\"a\"", null), new(RefinePackage.DataSize, "\"b\"", null));
        var temp = Directory.CreateTempSubdirectory("uneekor-service-test-");
        string originals = Path.Combine(temp.FullName, "fixture"), cache = Path.Combine(temp.FullName, "session");
        string device = Guid.NewGuid().ToString(), account = "fixture";
        var key = new UpdateKey(device, account, Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), plan.Id);
        string source = Path.Combine(originals, key.JobId);
        Directory.CreateDirectory(source);
        var old = new GameUpdateJob(key, plan.Target);
        old.Progress(plan.Installer.Size, plan.Data?.Size ?? 0);
        old.Downloaded();
        new GameDayJournal(originals, device, account).Save([new(key, old.Status,
            [new("start", Guid.NewGuid(), release_id: plan.Id)], Plan: plan)]);
        new DownloadCheckpoint(DownloadCheckpoint.Bind(key, plan.Installer, plan.Data), plan.Installer.Size,
            plan.Data?.Size ?? 0, view ? ViewPackage.ViewHash : RefinePackage.ImageHash,
            view ? "" : RefinePackage.Observed.PayloadHash).Save(source);
        var session = Guid.NewGuid();
        var instance = Guid.NewGuid();
        var request = new DownloadRequest(view ? "setup" : "update", Guid.NewGuid(), release_id: plan.Id);
        var install = new Install(source, result);
        bool offered = true;
        int checks = 0;
        GameDayDownload Open() => new(cache, device, account, instance, default, () => null,
            _ => throw new InvalidOperationException(), transport, reserved: () => true, resolve: _ => offered ? plan : null,
            recheck: (_, _) => Task.FromResult<string?>(null), updater: install, confirm: (_, _) =>
            {
                checks++;
                return Task.FromResult<string?>(result == "mismatch" ? "installed_files" : null);
            }) { RetainedRoot = originals };
        var pc = Open();
        long Deadline() => DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds();
        JsonElement Send(Guid? grant) => pc.Handle(new(Guid.NewGuid(), device, instance, account, Deadline(),
            request, true, catalog: true, setup_session: view ? grant : null, update_session: view ? null : grant));
        async Task Decide(Guid job)
        {
            var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", expires_at_ms = Deadline() });
            JsonElement target;
            using var limit = new CancellationTokenSource(4000);
            do
            {
                await Task.Delay(15, limit.Token);
                target = pc.Permission(poll).GetProperty("target");
            } while (target.ValueKind != JsonValueKind.Object);
            Expect(target.GetProperty("job_id").GetGuid() == job &&
                target.GetProperty("request_key").GetGuid() == request.request_key &&
                target.GetProperty("session").GetGuid() == session &&
                pc.Permission(poll).GetProperty("target").ValueKind == JsonValueKind.Null, "wrong final permit");
            pc.Permission(JsonSerializer.SerializeToElement(new { type = "game_install_decision", target,
                approved = result != "deny", expires_at_ms = Deadline() }));
            await pc.WhenIdle;
        }
        try
        {
            try
            {
                RetainedPackage.Find(device, "other", plan, originals);
                throw new Exception("wrong account accepted");
            }
            catch (InvalidDataException) { }
            Expect(Send(null).TryGetProperty("error", out _) && install.Calls == 0, "missing grant");
            var job = Send(session).GetProperty("job").GetProperty("job_id").GetGuid();
            if (result == "space")
            {
                await pc.WhenIdle;
                Expect(pc.Current is { Phase: UpdatePhase.Stopped, Reason: "disk_full" } && install.Starts == 0 &&
                    checks == 0 && install.Calls == 1, "space preflight");
                Console.WriteLine($"{plan.Id} space: stopped before grant, starts=0");
                return;
            }
            await Decide(job);
            var expected = result switch {
                "deny" => UpdatePhase.Stopped, "ok" => UpdatePhase.Completed, _ => UpdatePhase.RepairRequired
            };
            Expect(pc.Current?.Phase == expected && install.Starts == (result == "deny" ? 0 : 1) &&
                checks == (result is "ok" or "mismatch" ? 1 : 0), "terminal status");
            if (result == "ok") Expect(pc.Current?.Version == plan.Version, "confirmed version");
            instance = Guid.NewGuid();
            pc = Open();
            Expect(Send(Guid.NewGuid()).GetProperty("job").GetProperty("job_id").GetGuid() == job, "replay id");
            await pc.WhenIdle;
            Expect(install.Calls == 1 && pc.Current?.Phase == expected &&
                RetainedPackage.Find(device, account, plan, originals) == source, "duplicate or lost fixture");
            Console.WriteLine($"{plan.Id} {result}: {expected}, starts={install.Starts}, replay suppressed");
            if (!view || expected == UpdatePhase.Stopped) return;
            var original = request;
            request = new DownloadRequest("setup", Guid.NewGuid(), release_id: plan.Id);
            if (expected == UpdatePhase.RepairRequired)
            {
                Expect(Send(session).TryGetProperty("error", out _) && install.Calls == 1, "repair blocks another setup");
                return;
            }
            offered = false;
            Expect(Send(session).TryGetProperty("error", out _) && install.Calls == 1, "already installed");

            // Simulate a fresh catalog after removal, without touching a real installation.
            offered = true;
            install = new Install(source, result);
            pc = Open();
            Expect(Send(null).TryGetProperty("error", out _) && install.Calls == 0, "no inherited permission");
            session = Guid.NewGuid();
            var next = Send(session).GetProperty("job").GetProperty("job_id").GetGuid();
            Expect(next != job && Send(session).GetProperty("job").GetProperty("job_id").GetGuid() == next,
                "independent new job, duplicate tap suppressed");
            await Decide(next);
            Expect(pc.Current?.Phase == UpdatePhase.Completed && checks == 2 && install.Starts == 1, "fresh approval");
            request = original;
            pc = Open();
            Expect(Send(session).GetProperty("job").GetProperty("job_id").GetGuid() == job &&
                pc.Current?.JobId == next.ToString() && install.Calls == 1, "first request still cannot run again");
            Console.WriteLine("VIEW removed: new offer and permit required, first and second keys each executed once");
        }
        finally { await pc.WhenIdle; temp.Delete(true); }
    }
}
