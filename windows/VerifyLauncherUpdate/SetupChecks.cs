using Microsoft.Win32;
using System.Net;
using System.Net.Http.Headers;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Updates;
using static Fixture;

// Feasibility test only. There is no production setup command, installer
// process, real game data, HKCU handle or user-selected destination here.
internal sealed class SetupChecks : IGameUpdateHost, IDisposable
{
    private const string ReleaseId = "fixture-gameday-setup";
    private readonly UpdateKey key = new("trial-pc", "trial-owner", "trial-window", Guid.NewGuid().ToString(), ReleaseId);
    private readonly string folder, stage, target;
    private readonly RegistryKey hive;
    private readonly string[] names = GameDayProduct.Plan().Files.Select(x => x.Relative).ToArray();
    private readonly GameUpdateCoordinator jobs;
    private readonly Package package;
    private LauncherActivity? reservation;
    private bool allowed = true, terms = true, prerequisites = true, locked, failRegistration;
    private bool? firewall = true;
    private int starts, permits;
    private InstallationReport? result;

    // Exercise the actual two-file receiver without a network fallback. The
    // body consists entirely of inert test versions and short text records.
    private sealed class Package(byte[] data) : HttpMessageHandler
    {
        private readonly byte[] image = "GameDay Setup fixture"u8.ToArray();
        internal int Reads;
        internal bool Corrupt;
        internal UpdateRelease Spec => new(ReleaseId, "", New, image.Length, data.Length);
        private static DownloadFile Describe(byte[] bytes) => new(bytes.Length, "\"trial\"", Digest(bytes).Hash);
        internal PackageDownload Download => new(1, Describe(image), Describe(data));

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            var bytes = request.RequestUri?.AbsolutePath switch
            {
                "/installer" => image,
                "/data" => data.ToArray(),
                _ => throw new InvalidDataException()
            };
            if (Corrupt && bytes != image) bytes[0] ^= 1;
            ++Reads;
            var response = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new ByteArrayContent(bytes) };
            response.Headers.ETag = new EntityTagHeaderValue("\"trial\"");
            response.Content.Headers.ContentRange = new ContentRangeHeaderValue(0, bytes.Length - 1, bytes.Length);
            return Task.FromResult(response);
        }
    }

    private SetupChecks()
    {
        folder = Path.Combine(AppContext.BaseDirectory, "setup-" + Guid.NewGuid().ToString("N"));
        stage = Path.Combine(folder, "staging");
        target = Path.Combine(folder, "GameDay");
        if (Path.Exists(folder) || names.Length != 41) throw new InvalidDataException();
        Directory.CreateDirectory(folder);
        hive = PrivateRegistry.OpenHive(folder, true);
        package = new Package(names.SelectMany(name => Data(name, New)).ToArray());
        jobs = new GameUpdateCoordinator(package.Spec, this, new InstallSafety(() => locked, () => false));
    }

    private bool Empty()
    {
        using var software = hive.OpenSubKey(GameDayProduct.ProductKey);
        using var uninstall = hive.OpenSubKey(GameDayProduct.UninstallKey);
        return software == null && uninstall == null && !Path.Exists(target);
    }

    private bool Ready() => terms && prerequisites && firewall == true && Empty();

    public bool IsCurrent(UpdateKey request) => request == key;
    public bool TryReserve(UpdateKey request) => IsCurrent(request) &&
        (reservation = LauncherActivity.TryReserveGameUpdate(null)) != null;
    public void Release(UpdateKey request)
    {
        reservation?.Dispose();
        reservation = null;
    }

    public PermitReply Authorize(UpdateKey request)
    {
        ++permits;
        return allowed && IsCurrent(request) && Ready() ? PermitReply.Granted : PermitReply.Denied;
    }

    private void VerifyTree(string root)
    {
        using var disk = new UpdateFiles();
        foreach (string name in names)
            if (disk.Measure(Path.Combine(root, name)) != Digest(Data(name, New)))
                throw new InvalidDataException(name);
    }

    private void Confirm(RegistryKey root)
    {
        VerifyTree(target);
        using var product = GameDayProduct.Open(root, () => GameDayInstallation.Inspect(target).Version);
        product.Confirm(new Version(New));
    }

    public StartReply Start(UpdateKey request)
    {
        if (!IsCurrent(request) || reservation == null || !allowed || !Ready()) return StartReply.Rejected;
        VerifyTree(stage);
        ++starts;
        Directory.Move(stage, target);
        // A new, private hive with exactly one writer. Never use these
        // fixture-only cleanup rules on existing product registrations.
        try
        {
            string main = Path.Combine(target, Main);
            using (var software = hive.CreateSubKey(GameDayProduct.ProductKey))
            {
                software.SetValue("Path", main);
                software.SetValue("Version", New);
                software.Flush();
            }
            if (failRegistration) throw new UnauthorizedAccessException();
            using (var removal = hive.CreateSubKey(GameDayProduct.UninstallKey))
            {
                removal.SetValue("UninstallString", Path.Combine(target, "Uninstall.exe"));
                removal.SetValue("DisplayName", "Uneekor GameDay");
                removal.SetValue("DisplayIcon", main);
                removal.SetValue("DisplayVersion", New);
                removal.SetValue("URLInfoAbout", "https://www.uneekor.com");
                removal.SetValue("Publisher", "Uneekor");
                removal.Flush();
            }
            Confirm(hive);
            result = new(key, 0, "GameDay", New, New, true, key.User, New, false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
        catch (UnauthorizedAccessException)
        {
            hive.DeleteSubKey(GameDayProduct.UninstallKey, false);
            hive.DeleteSubKey(GameDayProduct.ProductKey, false);
            Directory.Move(target, stage);
            if (!Empty()) throw;
            result = new(key, 1, "GameDay", "", "", false, key.User, "", true, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
        return StartReply.Started;
    }

    public InstallationReport? Lookup(UpdateKey request) => request == key ? result : null;

    private async Task<UpdateStatus?> Request(Action? pending, Action? permitted)
    {
        if (!Ready() || jobs.Accept(key) == null) return null;
        if (jobs.Accept(key with { ReleaseId = GameDayReview.Release }) != null ||
            jobs.Accept(key with { User = "another-owner" }) != null) throw new InvalidDataException();
        using var client = new HttpClient(package, disposeHandler: false);
        try
        {
            await package.Download.ReceiveAsync(folder, key,
                (a, b) => jobs.Progress(key, jobs.Status(key)!.Seq, a, b), default,
                durable: true, transport: client, verified: (_, _, stream) =>
                {
                    foreach (string name in names)
                    {
                        string path = Path.GetFullPath(Path.Combine(stage, name));
                        if (!path.StartsWith(stage + Path.DirectorySeparatorChar, StringComparison.Ordinal))
                            throw new InvalidDataException(name);
                        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                        using var output = UpdateFiles.Create(path);
                        var bytes = new byte[Data(name, New).Length];
                        stream.ReadExactly(bytes);
                        output.Write(bytes);
                    }
                    if (stream.Position != stream.Length) throw new InvalidDataException();
                    VerifyTree(stage);
                    return Task.CompletedTask;
                });
        }
        catch (InvalidDataException) { jobs.InvalidFiles(key); }
        jobs.Verified(key, true, pending);
        if (jobs.Status(key)?.Phase == UpdatePhase.Permitted) permitted?.Invoke();
        jobs.Start(key);
        jobs.Check(key);
        jobs.Lookup(key);
        var status = jobs.Status(key);
        if (jobs.Accept(key) != status) throw new InvalidDataException("Replay changed the result");
        jobs.Start(key);
        return status;
    }

    internal static async Task Run()
    {
        int passed = 0;
        async Task Test(string label, UpdatePhase? phase, string? reason = null, Action<SetupChecks>? before = null,
            Action<SetupChecks>? pending = null, Action<SetupChecks>? permitted = null, Action<SetupChecks>? verify = null)
        {
            using var trial = new SetupChecks();
            before?.Invoke(trial);
            var status = await trial.Request(() => pending?.Invoke(trial), () => permitted?.Invoke(trial));
            int expectedStarts = phase is UpdatePhase.Completed or UpdatePhase.Failed ? 1 : 0;
            int expectedPermits = phase == null || reason is "canceled" or "file_corrupt" ? 0 : 1;
            if (status?.Phase != phase || status?.Reason != reason || trial.reservation != null ||
                trial.package.Reads != (phase == null ? 0 : 2) || trial.permits != expectedPermits ||
                trial.starts != expectedStarts) throw new InvalidOperationException($"{label}: {status}");
            if (phase == UpdatePhase.Completed)
            {
                trial.hive.Dispose();
                using var reopened = PrivateRegistry.OpenHive(trial.folder, false);
                trial.Confirm(reopened);
            }
            else if (verify == null && !trial.Empty()) throw new InvalidDataException(label);
            verify?.Invoke(trial);
            Console.WriteLine($"ok {++passed} {label}");
        }

        await Test("empty PC, 41 inert paths, 8 registry values, reopen and replay", UpdatePhase.Completed);
        await Test("missing firewall prerequisite", null, before: x => x.firewall = false);
        await Test("unknown firewall prerequisite", null, before: x => x.firewall = null);
        await Test("missing prerequisites", null, before: x => x.prerequisites = false);
        await Test("terms not accepted", null, before: x => x.terms = false);
        await Test("locked session", null, before: x => x.locked = true);
        await Test("partial registration", null, before: x =>
        {
            using var key = x.hive.CreateSubKey(GameDayProduct.UninstallKey);
            key.SetValue("Existing", 1);
        }, verify: x =>
        {
            using var key = x.hive.OpenSubKey(GameDayProduct.UninstallKey);
            if (key?.GetValue("Existing") is not 1 || Path.Exists(x.target)) throw new InvalidDataException();
        });
        static void Existing(SetupChecks x)
        {
            Directory.CreateDirectory(x.target);
            File.WriteAllText(Path.Combine(x.target, Main), "existing");
        }
        static void Preserved(SetupChecks x)
        {
            if (File.ReadAllText(Path.Combine(x.target, Main)) != "existing") throw new InvalidDataException();
        }
        await Test("existing tree", null, before: Existing, verify: Preserved);
        await Test("existing tree after permit", UpdatePhase.Stopped, "start_rejected", permitted: Existing, verify: Preserved);
        await Test("changed package", UpdatePhase.Stopped, "file_corrupt", before: x => x.package.Corrupt = true);
        await Test("cancel while checking owner", UpdatePhase.Stopped, "canceled", pending: x => x.jobs.Cancel(x.key));
        await Test("owner revoked", UpdatePhase.Stopped, "permit_denied", pending: x => x.allowed = false);
        await Test("policy changed after permit", UpdatePhase.Stopped, "start_rejected", permitted: x => x.firewall = null);
        await Test("registration failure restores absence", UpdatePhase.Failed, "installer_failed",
            before: x => x.failRegistration = true);
        Console.WriteLine($"PASS {passed} isolated Setup checks, simulated Owner, no game installation");
    }

    public void Dispose()
    {
        reservation?.Dispose();
        package.Dispose();
        hive.Dispose();
        if (Path.GetDirectoryName(folder) != Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory) ||
            !Path.GetFileName(folder).StartsWith("setup-", StringComparison.Ordinal) ||
            File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        Directory.Delete(folder, recursive: true);
    }
}
