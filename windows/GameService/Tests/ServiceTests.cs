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
            if (args is ["--verify-refine-setup" or "--stream-refine-setup", var source, var parts])
            {
                await RefineSetupFixture.FullPair(source, parts, args[0] == "--stream-refine-setup");
                return 0;
            }
            await RefineSetupFixture.CheckDistribution();
            await RefineSetupFixture.CheckPrefix();
            await Verify.Main();
            CheckProgress();
            const long stage = 9L << 30, install = 18L << 30;
            Expect(DownloadStorage.Fits(stage, stage + install, install, stage + install, true), "combined exact fit");
            Expect(!DownloadStorage.Fits(stage, stage + install - 1, install, stage + install - 1, true), "combined one byte short");
            Expect(DownloadStorage.Fits(0, 0, install, install, false), "reuse without staging");
            Expect(!DownloadStorage.Fits(0, 0, install, install - 1, false), "reuse still requires install space");
            Expect(!DownloadStorage.Fits(stage, stage, install, install, false), "download reserve");
            Expect(DownloadStorage.Fits(stage, stage + DownloadStorage.Reserve, install, install, false), "separate volumes");
            CheckViewClaims();
            Expect(RegistrationFlow.Service == GameService.Name && !GameService.Ready, "Default availability");
            var owner = current.User!;
            if (args.Length > 1) throw new ArgumentException("Expected at most one launcher directory");
#if MANAGED_GAME_INSTALL
            if (args.Length != 1) throw new ArgumentException("Expected the managed launcher directory");
#endif
            if (args.Length == 1) CheckLauncher(owner, args[0]);
            else Console.WriteLine("Standalone checks. Supply the launcher directory to verify WPF startup and its service pin.");
            Expect(RefinePackage.Load() == RefinePackage.Observed, "Refine+ signed inventory");
            Console.WriteLine("Internal Refine+ signature OK");
            using var layout = typeof(ServiceTests).Assembly.GetManifestResourceStream("refine-space.json")!;
            Console.WriteLine($"Refine+ bytes required {DemoStorage.Required(false, layout)}, free {new DriveInfo("C").AvailableFreeSpace}");
            await Pipe(owner);
            AimyFixture.Check();
            foreach (var product in Enum.GetValues<InstallProduct>())
            {
                foreach (string result in new[] { "ok", "deny", "revoked", "unknown", "mismatch", "space", "late-space", "failed" })
                    await CheckIntent(product, result);
                await CheckIntent(product, "ok", currentFolder: true);
                await CheckIntent(product, "ok", sameAccount: true);
            }
            await CheckIntent(InstallProduct.GameDay, "ok", currentFolder: true, sameAccount: true);
            await CheckIntent(InstallProduct.RefineSetup, "ok", basic: true);
            await CheckIntent(InstallProduct.RefineSetup, "deny", basic: true);
            await CheckIntent(InstallProduct.RefineSetup, "ok", otherAlias: true, basic: true);
            await CheckIntent(InstallProduct.RefineSetup, "ok", currentFolder: true, sameAccount: true, otherAlias: true);
            Console.WriteLine("Five-product simulation OK. No UAC, installer, credential change or network.");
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
            Expect(InstallClaims.NextSetup(first, null) == first && !File.Exists(first), "read-only first offer");
            Expect(InstallClaims.NextSetup(first, Guid.Empty) == null, "empty job");
            File.WriteAllBytes(first, id.ToByteArray());
            Expect(InstallClaims.NextSetup(first, next) == null, "unconfirmed attempt");
            using (var marker = File.Open(first, FileMode.Append, FileAccess.Write, FileShare.None))
            {
                marker.Write(Receipt(id));
                Expect(InstallClaims.NextSetup(first, next) == null, "still writing result");
            }
            var original = File.ReadAllBytes(first);
            var second = InstallClaims.NextSetup(first, next);
            Expect(second == first + ".000001" && InstallClaims.NextSetup(first, null) == second &&
                InstallClaims.NextSetup(first, id) == null, "fresh job only after verified success");
            using (var slot = File.Open(second!, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                slot.Write(next.ToByteArray());
            Expect(InstallClaims.NextSetup(first, null) == null, "second attempt incomplete");
            using (var slot = File.Open(second!, FileMode.Append, FileAccess.Write, FileShare.None))
                slot.Write(Receipt(next));
            Expect(InstallClaims.NextSetup(first, id) == null && InstallClaims.NextSetup(first, next) == null &&
                InstallClaims.NextSetup(first, Guid.NewGuid()) == first + ".000002" &&
                File.ReadAllBytes(first).SequenceEqual(original), "history and replay after second success");
            File.WriteAllBytes(first + ".000003", original);
            Expect(InstallClaims.NextSetup(first, null) == null, "gap in history");

            foreach (var (name, bytes) in new (string, byte[])[] {
                ("failed", Receipt(id, exit: 1)), ("missing", Receipt(id, installed: false)),
                ("other", Receipt(next)), ("partial", Receipt(id)[..^2]),
                ("incomplete", JsonSerializer.SerializeToUtf8Bytes(new { id, installed = true, exit = 0 }))
            })
            {
                string path = First(name);
                File.WriteAllBytes(path, [.. id.ToByteArray(), .. bytes]);
                Expect(InstallClaims.NextSetup(path, null) == null && InstallClaims.NextSetup(path, next) == null, name);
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
        // Executing Debug's selector also runs the launcher's module initializer.
        // Resolve its dependencies beside the tested DLL, without running WPF Main.
        var dll = Path.ChangeExtension(launcher, ".dll");
        var resolver = new AssemblyDependencyResolver(dll);
        var context = new AssemblyLoadContext("LauncherCheck");
        context.Resolving += (loader, name) => resolver.ResolveAssemblyToPath(name) is string path
            ? loader.LoadFromAssemblyPath(path) : null;
        var assembly = context.LoadFromAssemblyPath(dll);
        // The packaged WPF must not inherit the synthetic approvals of this test process.
        var aimy = assembly.GetType(typeof(AimyPackage).FullName!, true)!;
        var inventory = aimy.GetField("Approved", BindingFlags.NonPublic | BindingFlags.Static);
        Expect(inventory?.GetValue(null) is Array { Length: 0 } && assembly.GetType("AimyFixture") == null,
            "unreviewed AIMY release in launcher");
        const BindingFlags hidden = BindingFlags.NonPublic | BindingFlags.Instance;
        var window = assembly.GetType("UneekorLauncher.Views.MainWindow", true)!;
        foreach (var method in new[] { "OnContentRendered", "ConfirmGameService", "RegisterGameService" })
            Expect(window.GetMethod(method, hidden)?.DeclaringType == window, "WPF " + method);
#if MANAGED_GAME_INSTALL
        Expect(window.GetMethod("StartGameAgent", hidden) == null &&
            assembly.GetType("UneekorLauncher.Link.GameAgent") == null, "duplicate companion");
        var approved = CheckManagedPackage(owner, launcher, assembly);
#else
        Expect(window.GetMethod("StartGameAgent", hidden)?.DeclaringType == window, "WPF StartGameAgent");
        string service = Path.Combine(Path.GetDirectoryName(launcher)!, "GameService", GameService.FileName);
        var approved = GameService.Registration.Capture(owner, launcher, service);
#endif
        var prior = approved with { AssemblyHash = new string('1', 64) };
        string expected = new string('A', 64);
        Expect(ServiceRegistration.CanRenew(prior, approved, expected, expected), "explicit renewal");
        Expect(!ServiceRegistration.CanRenew(approved, approved, expected, expected) &&
            !ServiceRegistration.CanRenew(prior, approved, expected, new string('B', 64)), "stale renewal");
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

#if MANAGED_GAME_INSTALL
    private static GameService.Registration CheckManagedPackage(SecurityIdentifier owner, string launcher, Assembly assembly)
    {
        var type = assembly.GetType("UneekorLauncher.Link.GameUpdates.InstalledGameService", true)!;
        var stage = type.GetMethod("Stage", BindingFlags.NonPublic | BindingFlags.Static)!;
        var temp = Directory.CreateTempSubdirectory("link-managed-package-");
        try
        {
            string profile = temp.CreateSubdirectory("profile").FullName;
            string output = temp.CreateSubdirectory("launcher").FullName;
            string Copy() => (string)stage.Invoke(null, [profile, output])!;
            void Reject()
            {
                try { Copy(); throw new Exception("Untrusted service accepted"); }
                catch (TargetInvocationException e) when (e.InnerException is InvalidDataException or IOException) { }
            }
            Reject();
            ManagedGamePackage.Verify();
            ManagedGamePackage.Stage(profile);
            ManagedGamePackage.Stage(profile);
            string copy = Copy();
            Expect(copy == Path.Combine(output, "GameService", GameService.FileName) && Copy() == copy, "image location");
            var approved = GameService.Registration.Capture(owner, launcher, copy);
            File.WriteAllText(copy, "other");
            Reject();
            Expect(File.ReadAllText(copy) == "other", "replaced an unrelated image");
            File.Delete(copy);
            File.WriteAllText(Path.Combine(profile, "GameService", GameServicePin.Sha256, GameService.FileName), "changed");
            Reject();
            Expect(!File.Exists(copy), "copied corrupt image");
            try { ManagedGamePackage.Stage(profile); throw new Exception("Reused corrupt image"); }
            catch (InvalidDataException) { }
            Console.WriteLine("Managed DEV staging, reuse, missing image, tamper rejection and no companion OK");
            return approved;
        }
        finally { temp.Delete(true); }
    }
#endif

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
        foreach (var product in Enum.GetValues<InstallProduct>())
        {
            var frame = GameService.Frame(product, Guid.NewGuid(), Environment.ProcessId);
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
            await GameService.Exchange(name, GameService.Frame(InstallProduct.View, Guid.NewGuid(), Environment.ProcessId),
                () => Environment.ProcessId + 1, token);
            throw new Exception("wrong service PID accepted");
        }
        catch (UnauthorizedAccessException) { }
        Console.WriteLine("Local pipe checked SID, console session, path and PID for every action, foreign service refused");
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
            if (result == "late-space") throw new GameService.SpaceRequired();
            Starts++;
            started();
            if (result == "unknown") throw new IOException();
            return result == "failed" ? 1 : 0;
        }
    }

    private static async Task CheckIntent(InstallProduct product, string result, bool currentFolder = false, bool sameAccount = false,
        bool basic = false, bool otherAlias = false)
    {
        using var transport = new HttpClient(new NoNetwork());
        const string url = "https://download.uneekor.com/dist/fixture";
        bool view = product == InstallProduct.View, game = product == InstallProduct.GameDay;
        bool unified = product == InstallProduct.RefineSetup;
        var aimy = AimyPackage.Reviewed(product);
        bool setup = view || game || unified || aimy?.Setup == true;
        const string gameUrl = "https://download.uneekor.com/dist/Uneekor/Gameday/" + GameDayPackage.Image;
        var plan = aimy != null ? AimyFixture.Plan(aimy) :
            unified ? new StagingPlan(basic ? RefineSetupPackage.Basic : RefineSetupPackage.Plus, "", "2.4.3",
            new(RefineSetupPackage.Url), new(RefineSetupPackage.Url[..^4] + ".nsisbin"),
            new(RefineSetupPackage.ImageSize, "\"a\"", null), new(RefineSetupPackage.DataSize, "\"b\"", null)) :
            game ? new StagingPlan(GameDayPackage.Release, "", GameDayPackage.Version, new(gameUrl),
            new(gameUrl[..^4] + ".nsisbin"), new(GameDayPackage.ImageSize, "\"a\"", null), new(GameDayPackage.DataSize, "\"b\"", null)) :
            view ? new StagingPlan(ViewPackage.ViewRelease, "", ViewPackage.Version, new(url + ".exe"),
            null, new(ViewPackage.ViewSize, "\"a\"", null), null) :
            new StagingPlan(RefinePackage.Release, "2.4.2", "2.4.3", new(url + ".exe"), new(url + ".nsisbin"),
                new(RefinePackage.ImageSize, "\"a\"", null), new(RefinePackage.DataSize, "\"b\"", null));
        if (game)
        {
            Expect(GameUpdateJob.Supported(plan) && !GameUpdateJob.Supported(plan with { From = "2026.7.21" }) &&
                !GameUpdateJob.Supported(plan with { Payload = null }) &&
                !GameUpdateJob.Supported(plan with { Installer = plan.Installer with { Size = 69864 } }) &&
                !GameUpdateJob.Supported(plan with { Data = plan.Data! with { Size = 7681818592 } }) &&
                !GameUpdateJob.Supported(plan with { Image = new Uri(PackageDownload.GameDayUrl) }),
                "only the exact GameDay Setup pair");
        }
        if (unified)
        {
            Expect(GameUpdateJob.Supported(plan) && !GameUpdateJob.Supported(plan with { From = "2.4.2" }) &&
                !GameUpdateJob.Supported(plan with { Version = "2.4.4" }) &&
                !GameUpdateJob.Supported(plan with { Data = plan.Data! with { Size = 13000 } }) &&
                !GameUpdateJob.Supported(plan with { Installer = plan.Installer with { Size = 1 } }) &&
                !GameUpdateJob.Supported(plan with { Image = new(url + ".exe"), Payload = new(url + ".nsisbin") }) &&
                !GameUpdateJob.Supported(plan with { Payload = null }), "only the reviewed unified setup pair");
        }
        var saved = otherAlias ? plan with { Id = basic ? RefineSetupPackage.Plus : RefineSetupPackage.Basic } : plan;
        if (otherAlias)
            Expect(GameDayDownload.SamePackage(saved, plan) &&
                !GameDayDownload.SamePackage(saved with { From = "2.4.1" }, plan) &&
                !GameDayDownload.SamePackage(saved with { Data = saved.Data! with { Size = 1 } }, plan) &&
                !GameDayDownload.SamePackage(saved with { Id = RefinePackage.Release, From = "2.4.2" }, plan),
                "share identical setup files across aliases only");
        var temp = Directory.CreateTempSubdirectory("uneekor-service-test-");
        string originals = Path.Combine(temp.FullName, "fixture"), cache = Path.Combine(temp.FullName, "session");
        if (currentFolder) cache = originals;
        string device = Guid.NewGuid().ToString(), account = "fixture";
        var key = new UpdateKey(device, sameAccount ? account : "original", Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), saved.Id);
        string source = Path.Combine(originals, key.JobId);
        Directory.CreateDirectory(source);
        var old = new GameUpdateJob(key, saved.Target);
        old.Progress(plan.Installer.Size, plan.Data?.Size ?? 0);
        old.Downloaded();
        var stagingRequest = new DownloadRequest("start", Guid.NewGuid(), release_id: saved.Id);
        var history = new List<GameDayJournal.Entry> { new(key, old.Status, [stagingRequest], Plan: saved) };
        if (currentFolder && sameAccount)
        {
            // Historical files are checked by the worker. The latest download is rehashed on
            // login, so use a later canceled request to exercise this branch without a 7 GiB file.
            var canceled = new GameUpdateJob(key with { JobId = Guid.NewGuid().ToString() }, saved.Target);
            canceled.Stop("canceled");
            history.Add(new(canceled.Key, canceled.Status, [stagingRequest with { request_key = Guid.NewGuid() }], Plan: saved));
        }
        new GameDayJournal(originals, device, key.User).Save(history.ToArray());
        var receipt = new DownloadCheckpoint(DownloadCheckpoint.Bind(key, plan.Installer, plan.Data), plan.Installer.Size,
            plan.Data?.Size ?? 0, aimy != null ? aimy.ImageHash : game ? GameDayPackage.ImageHash : view ? ViewPackage.ViewHash :
            unified ? RefineSetupPackage.ImageHash : RefinePackage.ImageHash,
            aimy != null ? aimy.DataHash : game ? GameDayPackage.DataHash : view ? "" : unified ? RefineSetupPackage.DataHash : RefinePackage.Observed.PayloadHash);
        receipt.Save(source);
        var session = Guid.NewGuid();
        var instance = Guid.NewGuid();
        var request = new DownloadRequest(setup ? "setup" : "update", Guid.NewGuid(), release_id: plan.Id);
        var install = new Install(source, result);
        bool offered = true;
        int checks = 0;
        var phases = new List<string>();
        GameDayDownload Open() => new(cache, device, account, instance, default, () => null,
            _ => throw new InvalidOperationException(), transport, reserved: () => true, resolve: _ => offered ? plan : null,
            recheck: (_, _) => Task.FromResult<string?>(result == "revoked" && install.Calls > 0 ? "license_required" : null),
            updater: install, confirm: (_, _) =>
            {
                checks++;
                return Task.FromResult<string?>(result == "mismatch" ? "installed_files" : null);
            }) {
                RetainedRoot = currentFolder ? Path.Combine(temp.FullName, "empty") : originals,
                LauncherPhaseChanged = status => phases.Add(status.WirePhase)
            };
        var pc = Open();
        long Deadline() => DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds();
        JsonElement Send(Guid? grant) => pc.Handle(new(Guid.NewGuid(), device, instance, account, Deadline(),
            request, true, catalog: true, setup_session: view ? grant : null, update_session: product == InstallProduct.RefinePlus ? grant : null,
            aimy_setup_session: aimy?.Setup == true ? grant : null, aimy_update_session: aimy?.Setup == false ? grant : null,
            gameday_setup_session: game ? grant : null, refine_setup_session: unified ? grant : null));
        async Task Decide(Guid job)
        {
            var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", expires_at_ms = Deadline() });
            JsonElement target;
            using var limit = new CancellationTokenSource(4000);
            do
            {
                await Task.Delay(15, limit.Token);
                Expect(pc.Current?.Phase != UpdatePhase.Stopped, $"stopped before permit: {pc.Current}");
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
            if (!sameAccount && result == "ok")
            {
                Expect(RetainedPackage.Find(Guid.NewGuid().ToString(), plan, originals) == null, "other PC");
                foreach (var invalid in new[] {
                    receipt with { Binding = new string('0', 64) },
                    receipt with { InstallerHash = new string('0', 64) },
                    receipt with { DataHash = new string('0', 64) },
                    receipt with { InstallerBytes = receipt.InstallerBytes - 1 },
                    receipt with { DataBytes = receipt.DataBytes + 1 }
                })
                {
                    invalid.Save(source);
                    try
                    {
                        RetainedPackage.Find(device, plan, originals);
                        throw new Exception("modified legacy receipt accepted");
                    }
                    catch (InvalidDataException) { }
                }
                receipt.Save(source);
                var snapshot = pc.Handle(new(Guid.NewGuid(), device, instance, account, Deadline(), null, true, catalog: true));
                Expect(snapshot.GetProperty("job").ValueKind == JsonValueKind.Null, "previous login's job exposed");
            }
            if (aimy != null)
            {
                var wrong = new DownloadCall(Guid.NewGuid(), device, instance, account, Deadline(), request, true,
                    catalog: true, setup_session: session, update_session: session, gameday_setup_session: session,
                    refine_setup_session: session, aimy_setup_session: setup ? null : session, aimy_update_session: setup ? session : null);
                Expect(pc.Handle(wrong).TryGetProperty("error", out _) && install.Calls == 0, "wrong AIMY permission");
                Expect(pc.Handle(wrong with { request = request with { action = setup ? "update" : "setup" } })
                    .TryGetProperty("error", out _) && install.Calls == 0, "wrong AIMY action");
            }
            if (unified)
            {
                var otherGrants = new DownloadCall(Guid.NewGuid(), device, instance, account, Deadline(), request,
                    true, catalog: true, setup_session: session, update_session: session, gameday_setup_session: session);
                Expect(pc.Handle(otherGrants).TryGetProperty("error", out _) && install.Calls == 0, "wrong setup permission");
                Expect(pc.Handle(otherGrants with { request = request with { action = "update" }, refine_setup_session = session })
                    .TryGetProperty("error", out _) && install.Calls == 0, "wrong action");
            }
            if (game)
            {
                var oldPhone = new DownloadCall(Guid.NewGuid(), device, instance, account, Deadline(), request,
                    true, catalog: true, setup_session: session, update_session: session);
                Expect(pc.Handle(oldPhone).TryGetProperty("error", out _) && install.Calls == 0, "VIEW grant not reusable");
                if (currentFolder && sameAccount)
                {
                    var current = pc.Handle(oldPhone with { request = null, gameday_setup_session = session });
                    await pc.WhenIdle;
                    var previous = pc.Handle(oldPhone with { request = stagingRequest, gameday_setup_session = session });
                    Expect(current.GetProperty("job").GetProperty("reason").GetString() == "canceled" &&
                        previous.GetProperty("job").GetProperty("phase").GetString() == "downloaded" &&
                        install.Calls == 0, "GET and staging replay cannot install a previous download");
                }
            }
            Expect(Send(null).TryGetProperty("error", out _) && install.Calls == 0, "missing grant");
            Expect(pc.LauncherStatus == null && phases.Count == 0, "lookup did not start a visible job");
            var job = Send(session).GetProperty("job").GetProperty("job_id").GetGuid();
            Expect(job.ToString() != key.JobId, "original job reused");
            if (result == "revoked")
            {
                await pc.WhenIdle;
                Expect(pc.Current is { Phase: UpdatePhase.Stopped, Reason: "license_required" } &&
                    install.Calls == 1 && install.Starts == 0 && checks == 0, "late license revocation");
                Console.WriteLine($"{plan.Id} license revoked before grant, starts=0");
                return;
            }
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
                "deny" or "late-space" => UpdatePhase.Stopped, "ok" => UpdatePhase.Completed, _ => UpdatePhase.RepairRequired
            };
            if (result == "late-space") Expect(pc.Current?.Reason == "disk_full", "pre-start disk check");
            if (result == "failed") Expect(pc.Current?.Reason == "installer_failed", "nonzero exit");
            Expect(pc.Current?.Phase == expected && install.Starts == (result is "deny" or "late-space" ? 0 : 1) &&
                checks == (result is "ok" or "mismatch" ? 1 : 0), "terminal status");
            if (result == "ok")
            {
                Expect(pc.Current?.Version == plan.Version, "confirmed version");
                Expect(phases.SequenceEqual(["downloading", "verifying", "installing", "checking", "completed"]),
                    "visible install steps with retained files");
            }
            instance = Guid.NewGuid();
            pc = Open();
            phases.Clear();
            Expect(Send(Guid.NewGuid()).GetProperty("job").GetProperty("job_id").GetGuid() == job, "replay id");
            await pc.WhenIdle;
            Expect(install.Calls == 1 && pc.Current?.Phase == expected &&
                RetainedPackage.Find(device, plan, originals)?.Folder == source, "duplicate or lost fixture");
            Expect(phases.Count == 0 && pc.LauncherStatus == null, "no second completion on replay");
            Console.WriteLine($"{plan.Id} {result}: {expected}, starts={install.Starts}, replay suppressed");
            if (expected == UpdatePhase.Stopped) return;
            var original = request;
            request = request with { request_key = Guid.NewGuid() };
            if (expected == UpdatePhase.RepairRequired)
            {
                Expect(Send(session).TryGetProperty("error", out _) && install.Calls == 1, "repair blocks another setup");
                return;
            }
            if (!setup) return;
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
            Console.WriteLine($"{product} removed: new offer and permit required, first and second keys each executed once");
        }
        finally { await pc.WhenIdle; temp.Delete(true); }
    }
}
