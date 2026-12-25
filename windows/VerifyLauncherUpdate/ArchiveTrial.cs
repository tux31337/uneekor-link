using System.Diagnostics;
using UneekorLauncher.Software.Updates;

// Real archive bytes, synthetic previous files and a private registry hive.
// This verifier has no path argument, live product adapter or NSIS launch.
internal static class ArchiveTrial
{
    private const string Cache = "target/qa-025/GameDay_Update_2026.11.9.0";
    private const string Save = @"Gameday_G\Saved\test.save";
    private static readonly UpdatePlan Plan = new("GameDay", "offline-archive-trial-2026.11.9",
        new Version(Fixture.New), GameDayPayload.Inventory().Select(file =>
            new UpdateFile(file.path, new(file.size, file.sha256))).ToArray());

    private static void Require(bool ok, object? detail = null)
    {
        if (!ok) throw new InvalidDataException($"Unexpected archive trial state {detail}");
    }

    private static LauncherUpdate Open(Fixture fixture, PrivateRegistry hive, Action<string>? observe = null)
    {
        Require(hive.Product.Root == fixture.Root);
        return new(Plan, hive.Product, new(() => false, () => false), observe);
    }

    private static void VerifyFiles(Fixture fixture, PrivateRegistry hive, bool completed)
    {
        hive.Expect(completed ? Fixture.New : Fixture.Old);
        using var disk = new UpdateFiles();
        Require(disk.Open(fixture.Root, Plan.Files, recoverOnly: true));
        for (int i = 0; i < Plan.Files.Length; i++)
        {
            var file = Plan.Files[i];
            var expected = completed ? file.Expected : Fixture.Digest(Fixture.Data(file.Relative, Fixture.Old));
            Require(disk.Measure(disk.Paths[i]) == expected, file.Relative);
        }
        Require(disk.Measure(fixture.FileAt(Save)) == Fixture.Digest(Fixture.Data(Save, Fixture.Old)));
        Require(!disk.HasOrphans() && !File.Exists(disk.Work("pending")));
    }

    private static UpdateOutcome Apply(Fixture fixture, LauncherUpdate engine, Guid job)
    {
        string root = Path.GetFullPath("target/qa-025");
        RemoteUpdatePair.CheckDirectory(root);
        using var image = File.OpenRead(Cache + ".exe.bin");
        using var data = File.OpenRead(Cache + ".nsisbin.bin");
        Require(!File.GetAttributes(image.Name).HasFlag(FileAttributes.ReparsePoint) &&
            !File.GetAttributes(data.Name).HasFlag(FileAttributes.ReparsePoint));
        // Inspect rehashes both complete files against the built-in observations.
        // Extract verifies each block before the transaction can publish it.
        var payload = GameDayPayload.Inspect(image, data, default);
        Console.WriteLine($"PASS local SHA-256, {image.Length + data.Length} bytes, no detached publisher signature");
        int approvals = 0;
        var key = fixture.Key with { JobId = job.ToString(), ReleaseId = Plan.Release };
        var result = engine.FromLink(key, payload.Extract, k => k == key && ++approvals == 1, default, job);
        Require(approvals == 1, result);
        return result;
    }

    private static void Replay(Fixture fixture, LauncherUpdate engine, UpdateOutcome expected)
    {
        var key = fixture.Key with { JobId = expected.Job.ToString(), ReleaseId = Plan.Release };
        int attempts = 0;
        var saved = engine.FromLink(key, (_, _, _) => ++attempts, _ => ++attempts == 1, default, expected.Job);
        Require(saved == expected && attempts == 0, saved);
    }

    internal static void Interrupt(Guid id)
    {
        var fixture = new Fixture(id, create: false);
        using var hive = new PrivateRegistry(fixture, create: false);
        using var engine = Open(fixture, hive, phase =>
        {
            if (phase != "registered") return;
            Console.WriteLine("Reached first version write, interrupting verifier");
            Process.GetCurrentProcess().Kill();
            Thread.Sleep(Timeout.Infinite);
        });
        Require(engine.Recovery == null);
        throw new InvalidOperationException($"Missed interruption: {Apply(fixture, engine, id)}");
    }

    internal static void Run()
    {
        Require(Plan.Files.Length == 41 && Plan.Files.Sum(file => file.Expected.Size) == 7786663917L);
        var fixture = new Fixture(Guid.NewGuid());
        Console.WriteLine("Disposable archive trial " + fixture.DirectoryName);
        foreach (var file in Plan.Files)
        {
            Require(!Path.IsPathRooted(file.Relative) && !file.Relative.Contains("..") && !file.Relative.Contains(':'));
            string path = fixture.FileAt(file.Relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            if (!File.Exists(path)) File.WriteAllBytes(path, Fixture.Data(file.Relative, Fixture.Old));
        }
        using (var fresh = new PrivateRegistry(fixture, create: true)) fresh.Expect(Fixture.Old);
        var info = new ProcessStartInfo("dotnet") { UseShellExecute = false, CreateNoWindow = true };
        info.ArgumentList.Add(typeof(ArchiveTrial).Assembly.Location);
        info.ArgumentList.Add("--archive-interrupt");
        info.ArgumentList.Add(fixture.Job.ToString("N"));
        using (var child = Process.Start(info)!)
        {
            if (!child.WaitForExit(900000))
            {
                child.Kill();
                child.WaitForExit();
                throw new TimeoutException("Archive interruption");
            }
            Require(child.ExitCode != 0);
        }
        using (var hive = new PrivateRegistry(fixture, create: false))
        {
            Require(hive.Product.ReadVersions().SequenceEqual(new[] { Fixture.New, Fixture.Old }));
            using var engine = Open(fixture, hive);
            var interrupted = new UpdateOutcome(fixture.Job, "interrupted");
            Require(engine.Recovery == interrupted, engine.Recovery);
            Replay(fixture, engine, interrupted);
            VerifyFiles(fixture, hive, completed: false);
            Console.WriteLine("PASS interrupted after first registry write, restored 41 files and both versions, no replay");
        }
        var done = new UpdateOutcome(Guid.NewGuid(), "completed", Plan.Target);
        using (var hive = new PrivateRegistry(fixture, create: false))
        {
            int replaced = 0;
            using var engine = Open(fixture, hive, phase => { if (phase == "replaced") ++replaced; });
            Require(engine.Recovery == null);
            var actual = Apply(fixture, engine, done.Job);
            Require(actual == done && replaced == Plan.Files.Length, actual);
        }
        using (var hive = new PrivateRegistry(fixture, create: false))
        {
            using var reopened = Open(fixture, hive);
            Require(reopened.Recovery == null);
            Replay(fixture, reopened, done);
            VerifyFiles(fixture, hive, completed: true);
        }
        var dir = new DirectoryInfo(fixture.DirectoryName);
        Require(dir.Name == "trial-" + fixture.Job.ToString("N") &&
            dir.Parent?.FullName == Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory));
        RemoteUpdatePair.CheckDirectory(dir.FullName);
        dir.Delete(recursive: true);
        Console.WriteLine($"PASS {done.Job} 41 archive files, version {done.Version}, save preserved, no replay, trial removed");
    }
}
