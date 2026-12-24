#if MANAGED_SETUP
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text.Json;
using Uneekor.Link.Updates;

namespace UneekorLauncher.Link;

// The same signed single-file application runs from a separate path while it
// replaces the Agent. Its trust anchor never comes from the download server.
internal sealed class ManagedSetup : IDisposable
{
    private static string Metadata(string name) => typeof(ManagedSetup).Assembly
        .GetCustomAttributes<AssemblyMetadataAttribute>().Single(a => a.Key == name).Value!;
    internal static string Channel => Metadata("UpdateChannel");
    internal static string Audience => Metadata("UpdateAudience");
    internal static bool Accepts(string id) => Audience != "user" || id.EndsWith("-user", StringComparison.Ordinal);
    private static Settings Expected => new(SeoulSetup.Origin, Channel, Metadata("UpdatePublicKey"));
    private readonly FileStream lease;
    private readonly string settings;
    private readonly UpdaterSwitch updater;
    private string Watcher => updater.Watcher;
    private readonly string shortcut;
    private readonly string attempt;
    private readonly string archive;
    private bool moved, committed, createdSettings, createdShortcut, createdWatcher, switched;

    private ManagedSetup(string folder)
    {
        settings = Path.Combine(folder, "updater.json");
        updater = new UpdaterSwitch(folder);
#if VERIFY_MANAGED_SETUP
        shortcut = Path.Combine(folder, "Uneekor Link Updater.lnk");
#else
        shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup), "Uneekor Link Updater.lnk");
#endif
        attempt = Path.Combine(folder, "update");
        archive = Path.Combine(folder, "previous-update-" + Guid.NewGuid().ToString("N"));
        try { lease = File.Open(Path.Combine(folder, "updater.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
        catch (IOException) { throw new InvalidOperationException("업데이트 확인이 끝난 뒤 다시 설치해 주세요."); }
    }

    internal static void Check(Settings current)
    {
#if VERIFY_MANAGED_SETUP
        var dir = new DirectoryInfo(Path.GetDirectoryName(AgentPipe.Config)!);
        if (dir.Parent?.FullName != Path.TrimEndingDirectorySeparator(Path.GetTempPath()) ||
            !dir.Name.StartsWith("link017-", StringComparison.Ordinal)) throw new InvalidDataException();
#else
        if (Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") != null) throw new InvalidDataException();
#endif
        if (current != Expected || (Channel, Audience) is not (("DEV", "dev") or ("QA", "qa" or "user")))
            throw new InvalidOperationException("기존 업데이트 채널과 서명 키가 일치하는 설치 파일을 사용하세요.");
    }

    internal static ManagedSetup Prepare(string folder, string source)
    {
        Check(Expected);
        var setup = new ManagedSetup(folder);
        try { setup.Stage(source); return setup; }
        catch { setup.Dispose(); throw; }
    }

    // Keep the deployed Agent and its receipt together. An installer built only
    // to service the watcher may not exist in the server's Agent catalog.
    internal static void UpdateWatcher()
    {
        Check(Expected);
        if (Channel != "DEV" || Audience != "dev") throw new InvalidOperationException();
        var folder = Path.GetDirectoryName(AgentPipe.Config)!;
        using var install = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate,
            FileAccess.ReadWrite, FileShare.None);
        using var setup = new ManagedSetup(folder);
        if (!File.Exists(setup.settings) || !File.Exists(setup.Watcher) || !File.Exists(SeoulSetup.InstalledPath) ||
            !File.Exists(Path.Combine(folder, PcCredential.Active)))
            throw new InvalidOperationException("기존 DEV 설치와 PC 등록을 확인하세요.");
        setup.Stage(Environment.ProcessPath!, watcherOnly: true);
        setup.Commit();
    }

    private void Stage(string source, bool watcherOnly = false)
    {
        if (File.Exists(settings))
            Check(JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(settings)) ?? throw new InvalidDataException());
        if (Directory.Exists(attempt))
        {
            using var record = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(attempt, "attempt.json")));
            if (record.RootElement.GetProperty("Phase").GetString() is not ("Committed" or "Reverted"))
                throw new InvalidOperationException("기존 업데이트 복구를 마친 뒤 다시 설치해 주세요.");
        }

        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true)!)!;
        dynamic link = shell.CreateShortcut(shortcut);
        var exists = File.Exists(shortcut);
        var guarded = updater.CheckInstallation();
        if (exists && ((!string.Equals((string)link.TargetPath, Watcher, StringComparison.OrdinalIgnoreCase) &&
                        !(guarded && string.Equals((string)link.TargetPath, updater.Bootstrap, StringComparison.OrdinalIgnoreCase))) ||
                       (string)link.Arguments != "--watch"))
            throw new InvalidOperationException("기존 시작 프로그램의 Link Updater 경로를 확인하세요.");

        var directory = Path.GetDirectoryName(Watcher)!;
        void SaveShortcut(string target)
        {
            var temp = Path.Combine(Path.GetDirectoryName(shortcut)!, Path.GetRandomFileName() + ".lnk");
            try
            {
                dynamic next = shell.CreateShortcut(temp);
                next.TargetPath = target;
                next.WorkingDirectory = directory;
                next.Arguments = "--watch";
                next.WindowStyle = 7;
                next.Save();
                File.Move(temp, shortcut, true);
            }
            finally { File.Delete(temp); }
        }
        Directory.CreateDirectory(directory);
        if (!File.Exists(Watcher))
        {
            if (File.Exists(settings)) throw new InvalidDataException();
            var temp = Path.Combine(directory, Path.GetRandomFileName());
            try
            {
                File.Copy(source, temp);
                if (AgentBuild.Hash(source) != AgentBuild.Hash(temp)) throw new InvalidDataException();
                File.Move(temp, Watcher);
                createdWatcher = true;
            }
            finally { File.Delete(temp); }
        }
        else if (!File.Exists(settings))
            throw new InvalidOperationException("기존 업데이트 도구 설정을 확인하세요.");
        else if (watcherOnly || AgentBuild.Hash(source) != AgentBuild.Hash(Watcher))
        {
            updater.Replace(source, () => SaveShortcut(updater.Bootstrap));
            switched = true;
        }
        if (watcherOnly) return;
        if (!File.Exists(settings))
        {
            using var output = File.Open(settings, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            createdSettings = true;
            JsonSerializer.Serialize(output, Expected);
            output.Flush(true);
        }
        if (!exists && !switched)
        {
            SaveShortcut(guarded ? updater.Bootstrap : Watcher);
            createdShortcut = true;
        }
        if (Directory.Exists(attempt))
        {
            // Do not archive the Agent receipt until the independent watcher switch succeeded.
            Directory.Move(attempt, archive);
            moved = true;
        }
    }

    internal void Commit() => committed = true;

    public void Dispose()
    {
        try
        {
            if (!committed)
            {
                if (moved) Directory.Move(archive, attempt);
                if (createdShortcut) File.Delete(shortcut);
                if (createdSettings) File.Delete(settings);
                if (createdWatcher) File.Delete(Watcher);
            }
        }
        finally { lease.Dispose(); }
#if !VERIFY_MANAGED_SETUP
        if (committed && !switched)
        {
            using var process = Process.Start(new ProcessStartInfo(Watcher, "--watch") {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(Watcher)!
            });
        }
#endif
    }
}
#endif
