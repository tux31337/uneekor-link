#if LAUNCHER_DOWNLOADS && GAME_UPDATE_TRIAL
using Microsoft.Win32;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Updates;

// A disposable fixture lives under the verification host's own smoke directory.
// No game paths, product keys, public downloads or launcher configuration.
internal sealed class LauncherInstallFixture
{
    private sealed record Part(string path, int size, int compressed, string sha256);
    private sealed record Manifest(string release, string sha256, Part[] files);
    private const int ImageLength = 16384, DataLength = 262144;
    private readonly string home;
    private readonly string root;
    private readonly RegistryKey hive;
    private readonly InstallSource source;
    private readonly RemoteUpdaterTrial? updater;

    internal static Func<string, string, Guid, CancellationToken, LauncherInstall>? Factory(GamePage page)
    {
        if (Environment.GetEnvironmentVariable("LINK_TEST_LAUNCHER_INSTALL") != "1") return null;
        using var identity = WindowsIdentity.GetCurrent();
        if (new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
            !new DirectoryInfo(AppContext.BaseDirectory).Name.StartsWith("uneekor-link-smoke-"))
            throw new InvalidOperationException("Expected isolated non-elevated launcher");
        var fixture = new LauncherInstallFixture();
        return (device, account, instance, ended) => {
            var install = new LauncherInstall(Path.Combine(fixture.home, "jobs"), device, account,
                instance, ended, fixture.source);
            if (fixture.updater != null) page.Watch(install, ended);
            return install;
        };
    }

    internal static async Task<string> Desktop(CancellationToken token)
    {
        if (Environment.GetEnvironmentVariable("LINK_TEST_LAUNCHER_INSTALL") != "1") throw new InvalidOperationException();
        var folder = Path.Combine(AppContext.BaseDirectory, "desktop");
        if (Path.Exists(folder)) throw new InvalidDataException();
        Directory.CreateDirectory(folder);
        var fixture = new LauncherInstallFixture(folder);
        using var user = fixture.hive;
        var job = Guid.NewGuid();
        long progress = 0;
        int permits = 0;
        Task<UpdateOutcome> Apply() => fixture.source.FromPc(folder, job,
            () => ++permits == 1, (a, b) => progress = a + b, token);
        var outcome = await Apply();
        if (outcome.Reason != "completed" || await Apply() != outcome || permits != 1 ||
            progress != ImageLength + DataLength) throw new InvalidDataException(outcome.Reason);
        return outcome.Version!.ToString();
    }

    private LauncherInstallFixture(string? directory = null)
    {
        home = directory ?? AppContext.BaseDirectory;
        root = Path.Combine(home, "GameDay");
        var bytes = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "manifest.bin"));
        var manifest = Read(bytes);
        var tampered = (byte[])bytes.Clone();
        tampered[0] ^= 1;
        try
        {
            Read(tampered);
            throw new InvalidOperationException("Invalid signature accepted");
        }
        catch (InvalidDataException) { }
        var files = manifest.files.Select(x => new UpdateFile(x.path, new(x.size, x.sha256))).ToArray();
        var plan = new UpdatePlan("GameDay", manifest.release, new Version(Fixture.New), files);
        bool create = !File.Exists(Path.Combine(home, "trial.hiv"));
        hive = PrivateRegistry.OpenHive(home, create);
        bool setup = manifest.release == "fixture-gameday-setup-2026.11.9";
        // Desktop uses a separate directory and never enters the Link updater.
        if (directory == null && RemoteUpdaterTrial.Enabled)
        {
            if (setup) throw new InvalidDataException("Only GameDay updates are supported");
            updater = new(home);
        }
        if (create && !setup) Seed(files);
        Version? Recognized() => GameDayInstallation.Inspect(root).Version;
        // Trial-only observations. A missing prerequisite must reach the
        // requesting phone before any package bytes are requested.
        bool Ready(string name) => !File.Exists(Path.Combine(home, "hold-" + name));
        GameDayPreparation Preparation() => new(Ready("license"), Ready("terms"), Ready("components"),
            Ready("firewall") ? true : null, Ready("destination"));
        IInstallProduct product = setup ? new GameDaySetup(hive, root, Recognized, Preparation)
            : GameDayProduct.Open(hive, Recognized);
        if (product.Root != root) throw new InvalidDataException();
        var engine = new LauncherUpdate(plan, product, new(() => false, () => false), Report);
        if (engine.Recovery != null) Report("recovered-" + engine.Recovery.Reason);
        var image = new DownloadFile(ImageLength, "\"manifest\"", Convert.ToHexString(SHA256.HashData(bytes)));
        var body = new DownloadFile(DataLength, "\"body\"", manifest.sha256);
        int port = int.Parse(Program.Required("LINK_TEST_DOWNLOAD_PORT"));
        string? Eligible()
        {
            updater?.Registration.EnsureEnabled();
            if (product is not ISetupProduct fresh) return GameDayInstallation.Inspect(root).CheckUpdate(plan.Target);
            fresh.CheckEmpty();
            return Path.Exists(root) ? "already_installed" : null;
        }
        source = new(new(manifest.release, setup ? "" : Fixture.Old, Fixture.New, ImageLength, DataLength), engine,
            Eligible,
            gate => new PackageDownload(port, image, body, gate), (receipt, input, data) => {
                var received = new byte[ImageLength];
                input.ReadExactly(received);
                var verified = Read(received);
                if (!bytes.SequenceEqual(received)) throw new InvalidDataException();
                updater?.Stage(verified.release, receipt, input, data, received);
                Report("verified");
                return (index, output, token) => {
                    token.ThrowIfCancellationRequested();
                    var part = verified.files[index];
                    var block = new byte[part.compressed];
                    data.ReadExactly(block);
                    using var compressed = new DeflateStream(new MemoryStream(block), CompressionMode.Decompress);
                    var payload = new byte[part.size];
                    compressed.ReadExactly(payload);
                    if (compressed.ReadByte() != -1) throw new InvalidDataException();
                    output.Write(payload);
                };
            });
    }

    private static Manifest Read(byte[] bytes)
    {
        using var publisher = ECDsa.Create();
        var key = Convert.FromBase64String(Program.Required("LINK_TEST_INSTALL_PUBLIC"));
        publisher.ImportSubjectPublicKeyInfo(key, out int read);
        if (read != key.Length || publisher.KeySize != 256 || bytes.Length != ImageLength ||
            !publisher.VerifyData(bytes.AsSpan(64), bytes.AsSpan(0, 64), HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) throw new InvalidDataException("Fixture signature");
        var manifest = JsonSerializer.Deserialize<Manifest>(bytes.AsSpan(64))!;
        if (manifest.release is not ("fixture-gameday-update-2026.11.9" or "fixture-gameday-setup-2026.11.9") ||
            !manifest.files.Select(x => x.path).SequenceEqual(GameDayProduct.Plan().Files.Select(x => x.Relative)) ||
            manifest.files.Any(x => x.size is < 1 or > 65536 || x.compressed is < 1 or > 65536) ||
            manifest.files.Sum(x => x.compressed) > DataLength) throw new InvalidDataException();
        return manifest;
    }

    private void Seed(UpdateFile[] files)
    {
        if (Path.Exists(root)) throw new InvalidDataException();
        foreach (var file in files)
        {
            var path = Path.Combine(root, file.Relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllBytes(path, Fixture.Data(file.Relative, Fixture.Old));
        }
        using var entry = hive.CreateSubKey(GameDayProduct.ProductKey);
        string main = Path.Combine(root, Fixture.Main);
        entry.SetValue("Path", main);
        entry.SetValue("Version", Fixture.Old);
        using var removal = hive.CreateSubKey(GameDayProduct.UninstallKey);
        removal.SetValue("UninstallString", Path.Combine(root, "Uninstall.exe"));
        removal.SetValue("DisplayName", "Uneekor GameDay");
        removal.SetValue("DisplayIcon", main);
        removal.SetValue("DisplayVersion", Fixture.Old);
        removal.SetValue("URLInfoAbout", "https://www.uneekor.com");
        removal.SetValue("Publisher", "Uneekor");
        entry.Flush();
        removal.Flush();
    }

    private void Report(string step)
    {
        updater?.OnTransaction(step);
        File.AppendAllText(Path.Combine(home, "effects.txt"), step + "\n");
        var until = Environment.TickCount64 + 30000;
        while (File.Exists(Path.Combine(home, "hold-" + step)))
        {
            if (Environment.TickCount64 > until) throw new TimeoutException(step);
            Thread.Sleep(25);
        }
    }
}
#endif
