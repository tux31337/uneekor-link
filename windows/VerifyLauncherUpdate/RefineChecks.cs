using System.Security.Cryptography;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Availability;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

internal static class RefineChecks
{
    private static void Require(bool ok, string check)
    {
        if (!ok) throw new InvalidDataException("Catalog installation: " + check);
    }

    // Read the sign-in user's actual results without repairing metadata or starting a game.
    internal static void InstalledCatalog()
    {
        Require(ViewPackage.Installed() && !ViewPackage.Ready(), "VIEW registration or file");
        Require(RefinePackage.Registered(true) && RefinePackage.Installed(true, RefinePackage.Observed.RunHash),
            "Refine+ registration or file");
        foreach (var (model, path, expected) in new[] {
            (Model.View, Path.Combine(ViewPackage.Game, "VIEW.exe"), new Version(2026, 7, 30)),
            (Model.RefinePlus, Path.Combine(RefinePackage.Game, RefinePackage.Executable), new Version(2, 4, 3))
        })
        {
            using var file = File.OpenRead(path);
            InstallerTrust.Verify(path);
            Require(LocalChecks.Installation(model) == (InstallState.Installed, expected), model + " launcher version");
            Console.WriteLine($"{model} {expected}: registered, installed hash, signature and launcher version OK");
        }
    }

    // Never run a real installer in the verifier. Exercise the same streaming
    // copy the manual path uses, including size and digest checks on both files.
    internal static async Task Cache(string source)
    {
        string root = Directory.CreateTempSubdirectory("refine-copy-").FullName;
        string image = Path.Combine(root, "RefineUpdate.exe");
        string data = Path.ChangeExtension(image, ".nsisbin");
        try
        {
            await RefineClient.CopyPair(source, image, default);
            using var exe = File.OpenRead(image);
            using var payload = File.OpenRead(data);
            InstallerTrust.Verify(image);
            Require(Convert.ToHexString(await SHA256.HashDataAsync(exe)) == RefinePackage.ImageHash &&
                Convert.ToHexString(await SHA256.HashDataAsync(payload)) == RefinePackage.Observed.PayloadHash,
                "local copy");
            Console.WriteLine($"Refine+ cached pair verified: {exe.Length + payload.Length} B, HTTP 0, installer 0");
        }
        finally { File.Delete(image); File.Delete(data); Directory.Delete(root); }
    }

    internal static async Task ViewCache(string source)
    {
        var package = new DesktopPackage(true, (file, stop) => RefineClient.CopyView(source, file, stop));
        var folder = Directory.CreateTempSubdirectory("view-copy-");
        var image = Path.Combine(folder.FullName, package.Image);
        try
        {
            await package.Copy(image, default);
            using var file = File.OpenRead(image);
            await package.Verify(file, null, default);
            InstallerTrust.Verify(image);
            var info = System.Diagnostics.FileVersionInfo.GetVersionInfo(image);
            Require(info.FileDescription == "Uneekor VIEW Setup" && info.ProductVersion == package.Version + ".0",
                "VIEW metadata");
            Console.WriteLine($"VIEW cached installer verified: {file.Length} bytes, HTTP requests 0, installer starts 0");
        }
        finally
        {
            File.Delete(image);
            folder.Delete(false);
        }
    }

    private sealed class Fixture : ICatalogInstaller
    {
        internal int Starts;
        internal int Exit;
        internal bool LoseResult;
        internal TaskCompletionSource Finished = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool Available(StagingPlan plan) => GameUpdateJob.Supported(plan);

        public async Task<int> Execute(StagingPlan plan, string folder, Guid job, Func<Task<long>> permit, Action started, CancellationToken stop)
        {
            Require(new FileInfo(Path.Combine(folder, "installer.part")).Length == 1000, "fixture exe");
            var data = new FileInfo(Path.Combine(folder, "data.part"));
            Require(plan.Data == null ? !data.Exists : data.Length == 12000, "fixture payload");
            long expires = await permit();
            if (expires == 0) return -1;
            Require(expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "fresh decision");
            Starts++;
            started();
            await Finished.Task;
            if (LoseResult) throw new IOException();
            return Exit;
        }
    }

    private static async Task Scenario(string mode, bool view)
    {
        var root = Directory.CreateTempSubdirectory("refine-update-").FullName;
        var device = Guid.NewGuid().ToString();
        var session = Guid.NewGuid();
        var window = Guid.NewGuid();
        var source = new ProductDownloads.Source();
        using var http = new HttpClient(source);
        var installer = new Fixture { Exit = mode == "exit" ? 1 : 0, LoseResult = mode == "lost" };
        var confirm = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        string release = view ? ViewPackage.ViewRelease : RefinePackage.Release;
        string version = view ? ViewPackage.Version : "2.4.3";
        int reads = view ? 1 : 2;
        const string url = "https://download.uneekor.com/dist/test";
        var plan = view ? new StagingPlan(release, "", version, new(url + ".exe"), null,
            new(1000, "\"ok\"", null), null) : new StagingPlan(release, "2.4.2", "2.4.3", new(url + ".exe"), new(url + ".nsisbin"),
            new(1000, "\"ok\"", null), new(12000, "\"ok\"", null));
        int checks = 0;
        var phases = new List<UpdateStatus>();
        GameDayDownload Open() => new(root, device, "owner", window, default, () => null, _ => throw new InvalidOperationException(),
            http, reserved: () => true, resolve: id => id == release ? plan : null,
            recheck: (_, _) => Task.FromResult(++checks == 2 && mode == "license" ? "license_required" : null),
            updater: installer, confirm: (target, _) => target == plan ? confirm.Task : throw new InvalidDataException())
            { LauncherPhaseChanged = phases.Add };
        var pc = Open();
        long Expires() => DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds();
        JsonElement Call(DownloadRequest? request = null, bool enabled = true) =>
            pc.Handle(new(Guid.NewGuid(), device, window, "owner", Expires(), request, true,
                catalog: true, update_session: enabled && !view ? session : null, setup_session: enabled && view ? session : null));
        async Task Wait(UpdatePhase phase)
        {
            for (int i = 0; i < 500 && pc.Current?.Phase != phase; i++) await Task.Delay(10);
            Require(pc.Current?.Phase == phase, $"{mode}: expected {phase}, got {pc.Current}");
        }

        try
        {
            var update = new DownloadRequest(view ? "setup" : "update", Guid.NewGuid(), release_id: release);
            Require(Call(update, false).TryGetProperty("error", out _), "disabled");
            if (mode == "cache")
            {
                Call(new("start", Guid.NewGuid(), release_id: release));
                await Wait(UpdatePhase.Downloaded);
                Require(installer.Starts == 0 && source.Reads == reads, "staging only");
            }
            var start = Call(update);
            var id = start.GetProperty("job").GetProperty("job_id").GetGuid();
            Require(start.GetProperty("new_job").GetBoolean() && !Call(update).TryGetProperty("new_job", out _), "replay");
            if (mode == "license")
            {
                await Wait(UpdatePhase.Stopped);
                Require(pc.Current?.Reason == "license_required" && installer.Starts == 0, "revocation");
                return;
            }
            var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", expires_at_ms = Expires() });
            JsonElement target = default;
            for (int i = 0; i < 300; i++)
            {
                target = pc.Permission(poll).GetProperty("target");
                if (target.ValueKind == JsonValueKind.Object) break;
                await Task.Delay(10);
            }
            Require(target.GetProperty("session").GetGuid() == session && target.GetProperty("instance").GetGuid() == window &&
                target.GetProperty("job_id").GetGuid() == id && target.GetProperty("request_key").GetGuid() == update.request_key &&
                source.Reads == reads, "bound permit and no extra fetch");
            Require(pc.Permission(poll).GetProperty("target").ValueKind == JsonValueKind.Null, "one poll");
            if (mode == "cancel") Call(new("cancel", Guid.NewGuid(), id));
            if (mode == "revoke")
            {
                pc.Supervise(true);
                pc.Renew(id, false, Expires());
            }
            pc.Permission(JsonSerializer.SerializeToElement(new { type = "game_install_decision", target,
                approved = mode != "deny", expires_at_ms = Expires() }));
            if (mode is "cancel" or "deny" or "revoke")
            {
                await Wait(UpdatePhase.Stopped);
                Require(installer.Starts == 0, "stopped before installer");
                return;
            }
            await Wait(UpdatePhase.Installing);
            Require(pc.LauncherStatus == pc.Current, "install snapshot");
            Require(Call(new("cancel", Guid.NewGuid(), id)).TryGetProperty("error", out _), "cancel after launch");
            Require(Call(update).GetProperty("job").GetProperty("starts").GetInt32() == 1, "one launch");
            installer.Finished.SetResult();
            if (mode is not ("exit" or "lost"))
            {
                await Wait(UpdatePhase.Checking);
                Require(pc.LauncherStatus == pc.Current, "version snapshot");
                confirm.SetResult(mode == "mismatch" ? "user_registration" : null);
            }
            var expected = mode is "ok" or "cache" ? UpdatePhase.Completed : UpdatePhase.RepairRequired;
            await Wait(expected);
            await pc.WhenIdle;
            Require(pc.Current!.Version == (expected == UpdatePhase.Completed ? version : null), "confirmed version");
            if (expected == UpdatePhase.Completed)
                Require(phases.Where(s => s.JobId == id.ToString()).Select(s => s.WirePhase)
                    .SequenceEqual(["downloading", "verifying", "installing", "checking", "completed"]), "launcher phases");
            window = Guid.NewGuid();
            pc = Open();
            phases.Clear();
            Require(Call(update).GetProperty("job").GetProperty("job_id").GetGuid() == id &&
                pc.Current?.Phase == expected && installer.Starts == 1 && source.Reads == reads, "read-only recovery");
            Require(pc.LauncherStatus == null && phases.Count == 0, "no historical progress");
            if (expected == UpdatePhase.RepairRequired)
                Require(Call(update with { request_key = Guid.NewGuid() }).TryGetProperty("error", out _), "no blind retry");
        }
        finally
        {
            installer.Finished.TrySetResult();
            confirm.TrySetResult("check_failed");
            await pc.WhenIdle;
            for (int i = 0; ; i++)
            {
                try { Directory.Delete(root, true); break; }
                catch (IOException) when (i < 5) { await Task.Delay(100); }
            }
        }
    }

    internal static async Task Run()
    {
        const string viewUrl = "https://download.uneekor.com/dist/VIEW_Setup_2026.7.30.0.exe";
        var view = new StagingPlan(DesktopPackage.ViewRelease, "", "2026.7.30", new(viewUrl), null,
            new(DesktopPackage.ViewSize, "\"view\"", null), null);
        Require(DesktopPackage.Matches(view, true, viewUrl, "2026.7.30") &&
            !DesktopPackage.Matches(view, false, viewUrl, "2026.7.30") &&
            !DesktopPackage.Matches(view, true, viewUrl, "2026.7.31") &&
            !DesktopPackage.Matches(view, true, viewUrl + "?stale", "2026.7.30") &&
            !DesktopPackage.Matches(view with { From = "2026.6.1" }, true, viewUrl, "2026.7.30") &&
            !DesktopPackage.Matches(view with { Data = view.Installer }, true, viewUrl, "2026.7.30"), "VIEW setup scope");
        using var issuer = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var point = issuer.ExportParameters(false).Q;
        byte[] key = [4, ..point.X!, ..point.Y!];
        byte[] body = RefinePackage.Observed.Inventory();
        byte[] sig = issuer.SignData(body, HashAlgorithmName.SHA256);
        Require(RefinePackage.Verify(key, body, sig) == RefinePackage.Observed, "test publisher");
        sig[0] ^= 1;
        try { RefinePackage.Verify(key, body, sig); throw new Exception("bad signature accepted"); }
        catch (InvalidDataException) { }
        try
        {
            await RefinePackage.Copy(new MemoryStream([1, 2, 3]), Stream.Null, 3, RefinePackage.ImageHash, default);
            throw new Exception("changed files accepted");
        }
        catch (InvalidDataException) { }
        foreach (string name in new[] { "ok", "cache", "cancel", "deny", "revoke", "license", "mismatch", "exit", "lost" })
        {
            await Scenario(name, false);
            await Scenario(name, true);
            Console.WriteLine($"Refine+ and VIEW fixtures: {name} OK");
        }
    }
}
