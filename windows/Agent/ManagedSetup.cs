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
    private readonly string watcher;
    private readonly string shortcut;
    private readonly string attempt;
    private readonly string archive;
    private bool moved, committed, createdSettings, createdShortcut, createdWatcher;

    private ManagedSetup(string folder)
    {
        settings = Path.Combine(folder, "updater.json");
        watcher = Path.Combine(folder, "updater", "LinkUpdater.exe");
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

    private void Stage(string source)
    {
        if (File.Exists(settings))
            Check(JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(settings)) ?? throw new InvalidDataException());
        if (Directory.Exists(attempt))
        {
            using var record = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(attempt, "attempt.json")));
            if (record.RootElement.GetProperty("Phase").GetString() is not ("Committed" or "Reverted"))
                throw new InvalidOperationException("기존 업데이트 복구를 마친 뒤 다시 설치해 주세요.");
            // A completed receipt refers to the old EXE. Retain the backup without
            // making the watcher mistake a deliberate reinstall for corruption.
            Directory.Move(attempt, archive);
            moved = true;
        }

        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell", true)!)!;
        dynamic link = shell.CreateShortcut(shortcut);
        var exists = File.Exists(shortcut);
        if (exists && (!string.Equals((string)link.TargetPath, watcher, StringComparison.OrdinalIgnoreCase) ||
                       (string)link.Arguments != "--watch"))
            throw new InvalidOperationException("기존 시작 프로그램의 Link Updater 경로를 확인하세요.");

        var directory = Path.GetDirectoryName(watcher)!;
        Directory.CreateDirectory(directory);
        if (!File.Exists(watcher))
        {
            var temp = Path.Combine(directory, Path.GetRandomFileName());
            try
            {
                File.Copy(source, temp);
                if (AgentBuild.Hash(source) != AgentBuild.Hash(temp)) throw new InvalidDataException();
                File.Move(temp, watcher);
                createdWatcher = true;
            }
            finally { File.Delete(temp); }
        }
        else if (!File.Exists(settings))
            throw new InvalidOperationException("기존 업데이트 도구 설정을 확인하세요.");
        if (!File.Exists(settings))
        {
            using var output = File.Open(settings, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            createdSettings = true;
            JsonSerializer.Serialize(output, Expected);
            output.Flush(true);
        }
        if (!exists)
        {
            link.TargetPath = watcher;
            link.WorkingDirectory = directory;
            link.Arguments = "--watch";
            link.WindowStyle = 7;
            link.Save();
            createdShortcut = true;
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
                if (createdWatcher) File.Delete(watcher);
            }
        }
        finally { lease.Dispose(); }
#if !VERIFY_MANAGED_SETUP
        if (committed)
        {
            using var process = Process.Start(new ProcessStartInfo(watcher, "--watch") {
                UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(watcher)!
            });
        }
#endif
    }
}
#endif
