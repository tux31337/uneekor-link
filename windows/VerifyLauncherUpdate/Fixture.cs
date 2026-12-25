using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Updates;

// The only registration writes in this harness are data files below a new
// temporary directory. The version-bearing DLLs have no game or program code.
internal sealed class Fixture
{
    internal const string Old = "2026.7.21", New = "2026.11.9";
    internal const string Main = "G3_Main.exe", Shipping = GameDayProduct.Shipping;
    internal const string Extra = @"Gameday_G\Content\Paks\new.pak";
    private const string Save = @"Gameday_G\Saved\test.save";
    private static readonly string[] Names = [Main, Extra, Shipping, "Uninstall.exe", @"Gameday_G\Content\Paks\old.pak"];
    internal readonly string DirectoryName;
    internal string Root => Path.Combine(DirectoryName, "GameDay");
    internal string Work => Path.Combine(Root, ".uneekor-update");
    internal string FileAt(string relative) => Path.Combine(Root, relative);
    internal readonly Guid Job;
    internal readonly UpdateKey Key;
    internal readonly GameDayProduct Product;
    internal UpdatePlan Plan;
    internal string? Corrupt { get; set; }
    internal bool StaleLauncher { get; set; }
    internal bool FailDisplay { get; set; }
    internal bool? Locked = false, Busy = false;
    internal int Extracted, Permits, Replaced;
    internal Action<string>? Moment;
    internal readonly Dictionary<string, byte[]> Contents;

    private sealed class Values(Fixture self, bool uninstall) : IGameDayValues
    {
        public string Read(string name) => (uninstall, name) switch
        {
            (false, "Path") or (true, "DisplayIcon") => self.FileAt(Main),
            (true, "UninstallString") => self.FileAt("Uninstall.exe"),
            (true, "DisplayName") => "Uneekor GameDay",
            (true, "Publisher") => "Uneekor",
            (true, "URLInfoAbout") => "https://www.uneekor.com",
            (false, "Version") or (true, "DisplayVersion") => File.ReadAllText(Path.Combine(self.DirectoryName, name)),
            _ => throw new InvalidDataException(name)
        };

        public void SetVersion(string value)
        {
            if (uninstall && self.FailDisplay && value == New) throw new UnauthorizedAccessException();
            string dest = Path.Combine(self.DirectoryName, uninstall ? "DisplayVersion" : "Version");
            File.WriteAllText(dest + ".tmp", value);
            File.Move(dest + ".tmp", dest, true);
        }
    }

    internal static byte[] Data(string relative, string version) => relative.EndsWith(".exe")
        ? File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, version, "Version.dll"))
        : Encoding.UTF8.GetBytes(relative + version);

    internal static Fingerprint Digest(byte[] bytes) => new(bytes.Length, Convert.ToHexString(SHA256.HashData(bytes)));

    internal Fixture(Guid job, bool create = true)
    {
        Job = job;
        DirectoryName = Path.Combine(AppContext.BaseDirectory, "trial-" + Job.ToString("N"));
        if (create)
        {
            if (Directory.Exists(DirectoryName)) throw new InvalidDataException();
            foreach (var name in Names.Append(Save))
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FileAt(name))!);
                if (name != Extra) File.WriteAllBytes(FileAt(name), Data(name, Old));
            }
            new Values(this, false).SetVersion(Old);
            new Values(this, true).SetVersion(Old);
        }
        Contents = Names.ToDictionary(name => name, name => Data(name, New));
        Plan = new("GameDay", "fixture-update", new Version(New),
            Names.Select(name => new UpdateFile(name.Replace('\\', '/'), Digest(Contents[name]))).ToArray());
        Key = new("trial-pc", "trial-owner", "trial-window", Job.ToString(), Plan.Release);
        Product = new(Root, new Values(this, false), new Values(this, true), () =>
            StaleLauncher ? new Version(Old) : GameDayInstallation.Inspect(Root).Version);
    }

    internal LauncherUpdate Open() => new(Plan, Product, new InstallSafety(() => Locked, () => Busy), phase =>
    {
        if (phase == "replaced") ++Replaced;
        Moment?.Invoke(phase);
    });

    internal void Extract(int i, Stream output, CancellationToken token)
    {
        ++Extracted;
        string name = Names[i];
        output.Write(Contents[name]);
        if (Corrupt == name) output.WriteByte(0);
    }

    internal UpdateOutcome Apply(LauncherUpdate session, bool remote = true, bool allowed = true,
        CancellationToken token = default)
    {
        bool Permit() { ++Permits; return allowed; }
        return remote ? session.FromLink(Key, Extract, k => k == Key && Permit(), token) :
            session.FromPc(Job, Extract, Permit, token);
    }

    internal void Expect(string version, bool clean = true)
    {
        foreach (var name in Names.Append(Save))
        {
            if (name == Extra && version == Old)
            {
                if (File.Exists(FileAt(name))) throw new InvalidDataException("Leaked new file");
                continue;
            }
            if (!File.ReadAllBytes(FileAt(name)).SequenceEqual(Data(name, name == Save ? Old : version)))
                throw new InvalidDataException("Content mismatch " + name);
        }
        Product.Confirm(new Version(version));
        if (clean && Directory.Exists(Work) && Directory.EnumerateFiles(Work)
            .Any(f => !f.EndsWith(".result") && Path.GetFileName(f) != "lock"))
            throw new InvalidDataException("Staging or backup leaked");
    }

    internal void KillAt(string phase)
    {
        var info = new ProcessStartInfo("dotnet") { UseShellExecute = false, CreateNoWindow = true };
        info.ArgumentList.Add(typeof(Fixture).Assembly.Location);
        info.ArgumentList.Add("--kill-at");
        info.ArgumentList.Add(Job.ToString("N"));
        info.ArgumentList.Add(phase);
        using var child = Process.Start(info)!;
        if (!child.WaitForExit(30000))
        {
            child.Kill();
            child.WaitForExit();
            throw new TimeoutException(phase);
        }
        if (child.ExitCode == 0 || !File.Exists(Path.Combine(DirectoryName, "hit-" + phase)))
            throw new InvalidOperationException("Did not reach " + phase);
    }

    internal void Interrupt(string phase)
    {
        Moment = point =>
        {
            if (point != (phase == "hive" ? "registered" : phase)) return;
            File.WriteAllText(Path.Combine(DirectoryName, "hit-" + phase), phase);
            Process.GetCurrentProcess().Kill();
            Thread.Sleep(Timeout.Infinite);
        };
        using var registry = phase == "hive" ? new PrivateRegistry(this, create: false) : null;
        using var session = registry == null ? Open() :
            new LauncherUpdate(Plan, registry.Product, new(() => false, () => false), Moment);
        if (phase != "restored") Console.WriteLine(Apply(session));
        throw new InvalidOperationException("Missed crash point " + phase);
    }
}
