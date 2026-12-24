#if VERIFY_MANAGED_SETUP
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using Uneekor.Link.Updates;
using UneekorLauncher.Link;

internal static class UpdaterTests
{
    private static void Check(bool ok, string label)
    {
        if (!ok) throw new InvalidOperationException(label);
    }

    internal static int Child(string[] args)
    {
        var dir = new DirectoryInfo(Path.GetDirectoryName(AgentPipe.Config)!);
        if (dir.Parent?.FullName != Path.TrimEndingDirectorySeparator(Path.GetTempPath()) ||
            !dir.Name.StartsWith("link017-", StringComparison.Ordinal)) return 2;
        var scenario = Environment.GetEnvironmentVariable("LINK_UPDATER_TRIAL");
        var legacy = typeof(UpdaterTests).Assembly.GetName().Version!.Major == 1;
        if (args is ["--install-trial"])
        {
            if (!legacy) UpdaterSwitch.OnCheckpoint = point => {
                if (point == scenario) Environment.Exit(76);
            };
            try
            {
                if (scenario is "watcher-only" or "active-swap" or "watcher-signature")
                    ManagedSetup.UpdateWatcher();
                else
                {
                    using var setup = Lock(dir.FullName, "setup.lock");
                    AgentInstall.Install(InstallProfile.Read(AgentPipe.Config), Path.Combine(dir.FullName, LauncherDiscovery.FileName), true);
                }
                return 0;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine($"{scenario}: {e.GetType().Name} {e.Message}");
                return 91;
            }
        }
        if (legacy)
        {
            // The first deployed watcher only understands --watch and exits when settings disappear.
            using var watch = Lock(dir.FullName, "watch.lock");
            var deadline = Stopwatch.StartNew();
            while (File.Exists(Path.Combine(dir.FullName, "updater.json")) && deadline.Elapsed.TotalMinutes < 2)
                Thread.Sleep(100);
            return 0;
        }
        if (scenario == "failed" && Path.GetFileName(Environment.ProcessPath) == "LinkUpdater.exe") return 42;
        return Uneekor.Link.Updates.Program.Main(args);
    }

    private static FileStream Lock(string dir, string name) =>
        File.Open(Path.Combine(dir, name), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    private static Process Start(string file, string arg, string? scenario = null)
    {
        var info = new ProcessStartInfo(file, arg) { UseShellExecute = false, CreateNoWindow = true };
        info.Environment["LINK_UPDATER_TRIAL"] = scenario;
        return Process.Start(info)!;
    }

    private static int RunChild(string file, string arg, string? scenario = null)
    {
        using var child = Start(file, arg, scenario);
        Check(child.WaitForExit(45000), "child timeout " + scenario);
        return child.ExitCode;
    }

    private static int Count(string watcher)
    {
        var all = Process.GetProcessesByName("LinkUpdater");
        try { return all.Count(p => !p.HasExited && p.MainModule?.FileName == watcher); }
        finally { foreach (var p in all) p.Dispose(); }
    }

    internal static void Run(string dir, string scenario)
    {
        var a = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "install-A", "VerifySetup.exe"));
        var b = Environment.ProcessPath!;
        var launcher = Path.Combine(dir, LauncherDiscovery.FileName);
        var watcher = Path.Combine(dir, "updater", "LinkUpdater.exe");
        var bootstrap = Path.Combine(dir, "updater", "LinkBootstrap.exe");
        var backup = Path.Combine(dir, "updater", "previous.exe");
        var receipt = Path.Combine(dir, "updater", "transition.json");
        var settings = Path.Combine(dir, "updater.json");
        File.WriteAllBytes(launcher, []);
        Check(RunChild(a, "--install-trial") == 0, "managed A install");
        var before = AgentBuild.Hash(watcher);
        var after = AgentBuild.Hash(b);
        Check(before == AgentBuild.Hash(a) && before != after, "distinct managed fixtures");
        var device = Guid.NewGuid();
        var reports = Path.Combine(dir, $"update-{device:D}.json");
        File.WriteAllBytes(reports, JsonSerializer.SerializeToUtf8Bytes(new Receipt(device, "DEV", 3, 47, ["bad-dev"], null,
            new PolicyCheck(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), "1.0.0-dev", "verified"))));
        var journal = Directory.CreateDirectory(Path.Combine(dir, device.ToString("D"))).FullName;
        var pending = Path.Combine(journal, $"{Guid.NewGuid():D}.pending");
        File.WriteAllText(pending, """{"kind":"window_visible","observed_at_ms":1}""");
        var record = Path.Combine(Directory.CreateDirectory(Path.Combine(dir, "update")).FullName, "attempt.json");
        File.WriteAllText(record, scenario == "active-swap" ? """{"Phase":"Prepared"}""" : """{"Phase":"Committed"}""");
        var agentPid = File.ReadAllText(AgentPipe.Config + ".pid");
        var receiptHash = AgentBuild.Hash(record);
        var credential = Path.Combine(dir, PcCredential.Active);
        File.Move(Path.Combine(dir, PcCredential.Pending), credential);
        string[] Snapshot() => new[] { AgentPipe.Config, credential,
            settings, launcher, pending, reports }.Select(AgentBuild.Hash).ToArray();
        var saved = Snapshot();
        bool Watching()
        {
            try { using var lease = Lock(dir, "watch.lock"); return false; }
            catch (IOException) { return true; }
        }
        void Stopped() => Check(SpinWait.SpinUntil(() => !Watching() && Count(watcher) == 0, 12000), "watcher exit");
        var running = scenario is "running" or "paused" or "failed" or "watcher-only";
        var success = scenario is "running" or "stopped" or "watcher-only";
        var refused = scenario is "signature" or "audience" or "mismatch" or "busy" or "active-swap" or "watcher-signature";
        var ambiguous = scenario is "corrupt" or "unknown" or "record";
        using var old = running ? Start(watcher, "--watch") : null;
        try
        {
            if (running) Check(SpinWait.SpinUntil(Watching, 10000), "old watcher");
            Check(Count(watcher) == (running ? 1 : 0), "initial watcher count");
            int status;
            using (scenario == "locked" ? File.OpenRead(watcher) : null)
            using (scenario == "busy" ? Lock(dir, "updater.lock") : null)
                status = RunChild(b, "--install-trial", ambiguous ? "replaced" : scenario);
            var interrupted = !success && !refused && scenario is not ("failed" or "locked");
            Check(status == (interrupted ? 76 : success ? 0 : 91), "setup result " + scenario + " " + status);
            var reinstalled = success && scenario != "watcher-only";
            Check(AgentBuild.Hash(SeoulSetup.InstalledPath) == (reinstalled ? after : before), "Agent image");
            Check(reinstalled ? Directory.GetDirectories(dir, "previous-update-*").Length == 1 :
                File.ReadAllText(AgentPipe.Config + ".pid") == agentPid && AgentBuild.Hash(record) == receiptHash, "Agent PID and receipt");
            if (interrupted)
            {
                if (scenario == "committed")
                {
                    Check(SpinWait.SpinUntil(Watching, 5000), "committed watcher");
                    File.Move(settings, settings + ".off");
                    Stopped();
                    File.Move(settings + ".off", settings);
                }
                else if (scenario != "ready") Stopped();
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true)!)!;
                dynamic link = shell.CreateShortcut(Path.Combine(dir, "Uneekor Link Updater.lnk"));
                Check((string)link.TargetPath == bootstrap && (string)link.Arguments == "--watch", "login recovery path");
                if (scenario == "corrupt") File.WriteAllText(backup, "unknown backup");
                if (scenario == "unknown") File.WriteAllText(watcher, "unknown target");
                if (scenario == "record") File.WriteAllText(receipt, "{}");
                var login = RunChild(bootstrap, "--watch");
                Check(login == (ambiguous ? 2 : 0), "login recovery " + scenario);
            }
            if (refused || ambiguous)
            {
                Check(!Watching() && Count(watcher) == 0, "ambiguous files never launched");
                if (refused) Check(!File.Exists(receipt) && AgentBuild.Hash(watcher) == before, "refused before switch");
            }
            else
            {
                var committed = success || scenario == "committed";
                Check(AgentBuild.Hash(watcher) == (committed ? after : before), "active watcher digest");
                if (committed) Check(AgentBuild.Hash(backup) == before, "backup");
                using var state = JsonDocument.Parse(File.ReadAllBytes(receipt));
                Check(state.RootElement.GetProperty("Phase").GetString() == (committed ? "Committed" : "Reverted"), "phase");
                Check(Watching() && Count(watcher) == 1, "single active watcher");
                if (success)
                {
                    Check(RunChild(watcher, "--watch") == 2 && RunChild(bootstrap, "--watch") == 0 &&
                        Count(watcher) == 1, "duplicate login");
                }
            }
            Check(saved.SequenceEqual(Snapshot()), "settings, credential, journal, policy time, revision and failures");
            Console.WriteLine($"PASS managed updater {scenario}, {before[..10]} -> {AgentBuild.Hash(watcher)[..10]}, watchers {Count(watcher)}");
        }
        finally
        {
            File.Delete(settings);
            Stopped();
        }
    }
}
#endif
