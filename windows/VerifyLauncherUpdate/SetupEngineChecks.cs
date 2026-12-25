using Microsoft.Win32;
using System.Diagnostics;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Updates;
using static Fixture;

internal sealed class SetupEngineChecks : IDisposable
{
    private readonly Guid id;
    private readonly string home, root;
    private readonly RegistryKey user;
    private readonly GameDaySetup product;
    private readonly UpdatePlan plan;
    private readonly UpdateKey key;
    private GameDayPreparation ready = new(true, true, true, true, true);
    private int permits, extracts;
    private Action<string>? point;
    private Action? grant;

    private SetupEngineChecks(Guid id, bool create)
    {
        this.id = id;
        home = Path.Combine(AppContext.BaseDirectory, "fresh-" + id.ToString("N"));
        root = Path.Combine(home, "GameDay");
        if (create)
        {
            if (Path.Exists(home)) throw new InvalidDataException();
            Directory.CreateDirectory(home);
        }
        user = PrivateRegistry.OpenHive(home, create);
        product = new(user, root, () => GameDayInstallation.Inspect(root).Version, () => ready);
        plan = new("GameDay", "fixture-setup", new Version(New), GameDayProduct.Plan().Files
            .Select(x => new UpdateFile(x.Relative, Digest(Data(x.Relative, New)))).ToArray());
        key = new("trial-pc", "owner", "window", id.ToString(), plan.Release);
    }

    private LauncherUpdate Open() => new(plan, product, new(() => false, () => false), phase => point?.Invoke(phase));

    private UpdateOutcome Install(LauncherUpdate engine, bool pc = false)
    {
        void Extract(int i, Stream output, CancellationToken token)
        {
            ++extracts;
            output.Write(Data(plan.Files[i].Relative, New));
        }
        bool Permit() { ++permits; grant?.Invoke(); return true; }
        return pc ? engine.FromPc(id, Extract, Permit, default) :
            engine.FromLink(key, Extract, k => k == key && Permit(), default, id);
    }

    private void Empty()
    {
        using var entry = user.OpenSubKey(GameDayProduct.ProductKey);
        using var removal = user.OpenSubKey(GameDayProduct.UninstallKey);
        Require(entry == null && removal == null && !Path.Exists(root));
    }

    private void Confirm()
    {
        using var entry = user.OpenSubKey(GameDayProduct.ProductKey);
        using var removal = user.OpenSubKey(GameDayProduct.UninstallKey);
        Require(entry?.ValueCount == 2 && removal?.ValueCount == 6);
        product.Confirm(plan.Target);
        using var disk = new UpdateFiles();
        foreach (var file in plan.Files) Require(disk.Measure(Path.Combine(root, file.Relative)) == file.Expected);
    }

    private static void Require(bool result)
    {
        if (!result) throw new InvalidDataException("Unexpected setup state");
    }

    internal static void Interrupt(Guid id, string at)
    {
        using var trial = new SetupEngineChecks(id, false);
        trial.point = phase =>
        {
            if (phase != at) return;
            File.WriteAllText(Path.Combine(trial.home, "hit"), phase);
            Process.GetCurrentProcess().Kill();
            Thread.Sleep(Timeout.Infinite);
        };
        using var engine = trial.Open();
        if (at != "restored") trial.Install(engine);
        throw new InvalidOperationException("Missed setup crash point");
    }

    private void Kill(string phase)
    {
        var start = new ProcessStartInfo("dotnet") { UseShellExecute = false, CreateNoWindow = true };
        foreach (string arg in new[] { typeof(SetupEngineChecks).Assembly.Location, "--setup-kill-at", id.ToString("N"), phase })
            start.ArgumentList.Add(arg);
        using var child = Process.Start(start)!;
        if (!child.WaitForExit(30000))
        {
            child.Kill();
            throw new TimeoutException(phase);
        }
        Require(child.ExitCode != 0 && File.ReadAllText(Path.Combine(home, "hit")) == phase);
    }

    internal static void Run()
    {
        int passed = 0;
        void Test(string name, Action<SetupEngineChecks> check)
        {
            var id = Guid.NewGuid();
            var trial = new SetupEngineChecks(id, true);
            try { using (trial) check(trial); }
            catch { Console.Error.WriteLine("Setup failure " + name + " " + trial.home); throw; }
            if (Path.GetDirectoryName(trial.home) != Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory) ||
                File.GetAttributes(trial.home).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
            Directory.Delete(trial.home, true);
            Console.WriteLine($"ok {++passed} {name}");
        }

        foreach (bool pc in new[] { true, false })
            Test(pc ? "PC setup and replay" : "Link setup and replay", t =>
            {
                using var engine = t.Open();
                var first = t.Install(engine, pc);
                Require(first.Reason == "completed" && first.Version == t.plan.Target);
                Require(first == t.Install(engine, pc) && t.permits == 1 && t.extracts == 41);
                Require(t.Install(engine, !pc).Reason == "state_changed");
                t.Confirm();
            });

        var ok = new GameDayPreparation(true, true, true, true, true);
        foreach (var (missing, reason) in new[] {
            (ok with { Terms = false }, "terms_required"), (ok with { Licensed = false }, "license_required"),
            (ok with { Components = null }, "prerequisites_required"), (ok with { Firewall = false }, "firewall_required"),
            (ok with { Firewall = null }, "firewall_required"), (ok with { DestinationApproved = false }, "permission_denied")
        })
            Test("preflight " + reason, t =>
            {
                t.ready = missing;
                using var engine = t.Open();
                Require(t.Install(engine).Reason == reason && t.extracts == 0 && t.permits == 0);
                t.Empty();
            });
        Test("policy changed during permit", t =>
        {
            t.grant = () => t.ready = ok with { Components = false };
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "prerequisites_required");
            t.Empty();
        });
        Test("new folder at final permission stays untouched", t =>
        {
            t.grant = () => Directory.CreateDirectory(t.root);
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "already_installed" && !Directory.EnumerateFileSystemEntries(t.root).Any());
        });
        Test("verified files remain locked through permission", t =>
        {
            bool locked = false;
            t.grant = () => {
                var tree = Path.Combine(t.home, ".uneekor-setup-GameDay", t.id.ToString("N") + ".part");
                try { using var stream = File.OpenWrite(Path.Combine(tree, Main)); }
                catch (IOException error) when ((error.HResult & 0xffff) == 32) { locked = true; }
            };
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "completed" && locked);
            t.Confirm();
        });
        Test("late addition never published or deleted", t =>
        {
            var extra = Path.Combine(t.home, ".uneekor-setup-GameDay", t.id.ToString("N") + ".part", "unexpected");
            t.grant = () => File.WriteAllText(extra, "keep");
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "repair_required" && File.ReadAllText(extra) == "keep");
            t.Empty();
        });
        Test("pre-existing uninstall entry", t =>
        {
            using var key = t.user.CreateSubKey(GameDayProduct.UninstallKey);
            key.SetValue("existing", 1);
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "already_installed" && !Path.Exists(t.root) && key.GetValue("existing") is 1);
        });
        foreach (int write in new[] { 1, 2, 3, 8 })
            Test("rollback after value " + write, t =>
            {
                int n = 0;
                t.point = phase => { if (phase == "registered" && ++n == write) throw new UnauthorizedAccessException(); };
                using var engine = t.Open();
                Require(t.Install(engine).Reason == "permission_denied");
                t.Empty();
            });
        Test("foreign registry value preserved", t =>
        {
            t.point = phase => {
                if (phase != "registered") return;
                using var entry = t.user.OpenSubKey(GameDayProduct.ProductKey, true)!;
                entry.SetValue("foreign", 42);
                throw new IOException();
            };
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "repair_required");
            using var key = t.user.OpenSubKey(GameDayProduct.ProductKey);
            Require(key?.GetValue("foreign") is 42);
        });
        Test("foreign file preserved", t =>
        {
            t.point = phase => { if (phase == "published") File.WriteAllText(Path.Combine(t.root, "save"), "keep"); };
            using var engine = t.Open();
            Require(t.Install(engine).Reason == "repair_required" && File.ReadAllText(Path.Combine(t.root, "save")) == "keep");
        });
        foreach (string phase in new[] { "prepared", "applying", "published", "registered", "restored", "recorded" })
            Test("process loss " + phase, t =>
            {
                t.Dispose();
                if (phase == "restored") t.Kill("registered");
                t.Kill(phase);
                using var next = new SetupEngineChecks(t.id, false);
                using var recovered = next.Open();
                Require(recovered.Recovery?.Reason == (phase == "recorded" ? "completed" : "interrupted"));
                Require(next.Install(recovered) == recovered.Recovery && next.permits == 0 && next.extracts == 0);
                if (phase == "recorded") next.Confirm();
                else next.Empty();
            });
        Console.WriteLine($"PASS {passed} WPF fresh installation and recovery checks");
    }

    public void Dispose() => user.Dispose();
}
