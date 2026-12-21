#if MANAGED_SETUP
using System.Diagnostics;
using System.IO;
using System.Text.Json;
using Uneekor.Link.Updates;

namespace UneekorLauncher.Link;

// The installer and the login bootstrap run outside LinkUpdater.exe. Both hold
// updater.lock, so an old --once or --watch cannot be in the middle of a cycle.
internal sealed class UpdaterSwitch(string folder)
{
    private sealed record Transition(Release Previous, Release Candidate, string Phase);

    private string DirectoryPath => Path.Combine(folder, "updater");
    internal string Watcher => Path.Combine(DirectoryPath, "LinkUpdater.exe");
    internal string Bootstrap => Path.Combine(DirectoryPath, "LinkBootstrap.exe");
    private string Backup => Path.Combine(DirectoryPath, "previous.exe");
    private string Record => Path.Combine(DirectoryPath, "transition.json");
    private string SettingsPath => Path.Combine(folder, "updater.json");
    private string Paused => Path.Combine(DirectoryPath, "paused.json");
    private const string ReadyVariable = "UNEEKOR_LINK_UPDATER_READY";
#if VERIFY_MANAGED_SETUP
    internal static Action<string>? OnCheckpoint;
#endif

    [Conditional("VERIFY_MANAGED_SETUP")]
    private static void Checkpoint(string point)
    {
#if VERIFY_MANAGED_SETUP
        OnCheckpoint?.Invoke(point);
#endif
    }

    private static bool Same(string? a, string b) => string.Equals(a, b, StringComparison.OrdinalIgnoreCase);

    private static void Require(bool valid)
    {
        if (!valid) throw new InvalidDataException("Updater files do not match the signed releases.");
    }

    private static void Local(string path) =>
        Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0);

    private static bool Matches(Release release, string path)
    {
        Local(path);
        return new FileInfo(path).Length == release.Size && release.Build.Matches(path);
    }

    private Settings Settings()
    {
        var path = File.Exists(Paused) ? Paused : SettingsPath;
        Require(path != Paused || !File.Exists(SettingsPath));
        Local(path);
        var settings = JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(path)) ?? throw new InvalidDataException();
        ManagedSetup.Check(settings);
        return settings;
    }

    private void Verify(Transition state)
    {
        Local(folder);
        Local(DirectoryPath);
        var settings = Settings();
        Require(state.Previous.Id != state.Candidate.Id && state.Previous.Sha256 != state.Candidate.Sha256);
        foreach (var build in new[] { state.Previous, state.Candidate })
        {
            build.Verify(settings.PublicKey);
            Require(build.Id.EndsWith("-" + ManagedSetup.Audience, StringComparison.Ordinal));
        }
    }

    private Transition Read()
    {
        Local(Record);
        var state = JsonSerializer.Deserialize<Transition>(File.ReadAllBytes(Record)) ?? throw new InvalidDataException();
        Verify(state);
        return state;
    }

    private void Save(Transition state)
    {
        var temp = Path.Combine(DirectoryPath, Path.GetRandomFileName());
        try
        {
            using (var output = File.Open(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(output, state);
                output.Flush(true);
            }
            File.Move(temp, Record, true);
        }
        finally { File.Delete(temp); }
    }

    private static void Copy(Release build, string source, string target)
    {
        var temp = Path.Combine(Path.GetDirectoryName(target)!, Path.GetRandomFileName());
        try
        {
            using (var input = File.OpenRead(source))
            using (var output = File.Open(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
            }
            Require(Matches(build, temp));
            File.Move(temp, target, true);
        }
        finally { File.Delete(temp); }
    }

    private FileStream Lock(string name) =>
        File.Open(Path.Combine(folder, name), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    private bool Watching()
    {
        try { using var lease = Lock("watch.lock"); return false; }
        catch (IOException e) when ((e.HResult & 0xffff) == 32) { return true; }
    }

    private static void WaitUntil(Func<bool> condition, int seconds)
    {
        var timer = Stopwatch.StartNew();
        while (!condition())
        {
            if (timer.Elapsed > TimeSpan.FromSeconds(seconds)) throw new TimeoutException();
            Thread.Sleep(100);
        }
    }

    // Older watchers check for updater.json every five seconds. Persist the
    // recovery path before asking them to stop, even when the EXE is locked.
    private void Stop()
    {
        if (!Watching()) return;
        File.Move(SettingsPath, Paused);
        try
        {
            Checkpoint("paused");
            WaitUntil(() => !Watching(), 12);
        }
        catch (TimeoutException) { throw new InvalidOperationException("기존 업데이트 도구가 종료된 뒤 다시 시도하세요."); }
        finally { File.Move(Paused, SettingsPath); }
    }

    private static Process Launch(string path, string? ready = null)
    {
        var info = new ProcessStartInfo(path, "--watch") {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(path)!
        };
        if (ready != null) info.Environment[ReadyVariable] = ready;
        return Process.Start(info) ?? throw new InvalidOperationException("업데이트 도구를 시작할 수 없습니다.");
    }

    private Release Active(Transition state)
    {
        Require(!File.Exists(Paused));
        if (state.Phase == "Committed" && Matches(state.Previous, Backup)) return state.Candidate;
        if (state.Phase == "Reverted") return state.Previous;
        throw new InvalidDataException();
    }

    private void Start(Transition state)
    {
        using var file = File.OpenRead(Watcher);
        Require(Matches(Active(state), Watcher));
        if (Watching()) return;
        using var process = Launch(Watcher);
        WaitUntil(() => process.HasExited || Watching(), 15);
        if (process.HasExited)
            throw new InvalidOperationException("업데이트 도구를 시작할 수 없습니다.");
    }

    private void Restore(Transition state)
    {
        if (File.Exists(Paused)) File.Move(Paused, SettingsPath);
        if (!Matches(state.Previous, Watcher))
        {
            Require(Matches(state.Candidate, Watcher) && Matches(state.Previous, Backup));
            WaitUntil(() => !Watching(), 12);
            using var lease = Lock("watch.lock");
            Copy(state.Previous, Backup, Watcher);
        }
        var reverted = state with { Phase = "Reverted" };
        Save(reverted);
        Start(reverted);
    }

    internal bool CheckInstallation()
    {
        Local(folder);
        if (Directory.Exists(DirectoryPath)) Local(DirectoryPath);
        if (!File.Exists(Record))
        {
            Require(!File.Exists(Paused) && !File.Exists(Bootstrap) && !File.Exists(Backup));
            return false;
        }
        var state = Read();
        if (state.Phase == "Prepared") Restore(state);
        else Require(Matches(Active(state), Watcher));
        return true;
    }

    private void CheckProfile()
    {
        Uneekor.Link.Updates.Program.LoadPipe(folder);
        var config = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(AgentPipe.Config)) ?? throw new InvalidDataException();
        Feed.CheckProfile(folder, config, Settings());
        Require(InstallProfile.Read(AgentPipe.Config) is { Reinstall: true, OtherServer: false, Disabled: false });
    }

    internal void Replace(string source, Action installBootstrap)
    {
        Require(Same(source, Environment.ProcessPath!) && !Same(source, Watcher) && !Same(source, Bootstrap));
        var proof = source + ".updates.json";
        if (!File.Exists(proof))
            throw new InvalidOperationException("기존 도구와 새 도구의 서명 정보(.updates.json)를 설치 파일 옆에 두세요.");
        var builds = JsonSerializer.Deserialize<Release[]>(File.ReadAllBytes(proof), new JsonSerializerOptions(JsonSerializerDefaults.Web));
        if (builds is not [var previous, var candidate]) throw new InvalidDataException();
        var state = new Transition(previous, candidate, "Prepared");
        Verify(state);
        Require(candidate.Expires > DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() &&
            Matches(previous, Watcher) && Matches(candidate, source));
        CheckProfile();
        Save(state);
        try
        {
            Copy(candidate, source, Bootstrap);
            installBootstrap();
            Checkpoint("prepared");
            Stop();
            using (Lock("watch.lock"))
            {
                Copy(previous, Watcher, Backup);
                Copy(candidate, source, Watcher);
            }
            Checkpoint("replaced");
            using var file = File.OpenRead(Watcher);
            Require(Matches(candidate, Watcher));
            var name = @"Local\Uneekor.Link.WatchReady." + Guid.NewGuid().ToString("N");
            using var ready = new EventWaitHandle(false, EventResetMode.ManualReset, name);
            using var process = Launch(Watcher, name);
            try
            {
                var timer = Stopwatch.StartNew();
                while (!ready.WaitOne(100))
                    if (process.HasExited || timer.Elapsed > TimeSpan.FromSeconds(15))
                        throw new InvalidOperationException("새 업데이트 도구가 감시를 시작하지 못했습니다.");
                Require(Read() == state && Matches(previous, Backup) && Watching() && !process.HasExited);
                Checkpoint("ready");
                Save(state with { Phase = "Committed" });
                Checkpoint("committed");
            }
            catch
            {
                // Only the child we started, still waiting for commit, may be stopped here.
                if (!process.HasExited) process.Kill();
                process.WaitForExit(5000);
                throw;
            }
        }
        catch
        {
            if (Read() == state) Restore(state);
            throw;
        }
    }

    internal bool IsBootstrap => Same(Environment.ProcessPath, Bootstrap);

    internal void Login()
    {
        using var lease = Lock("updater.lock");
        var state = Read();
        if (state.Phase == "Prepared") Restore(state);
        else
        {
            if (state.Phase == "Committed") Require(Matches(state.Candidate, Bootstrap));
            Start(state);
        }
    }

    // Called by the real watcher after taking watch.lock. Never report a policy
    // or launch an Agent from an uncommitted candidate.
    internal void Ready(bool watch)
    {
        Require(Same(Environment.ProcessPath, Watcher));
        if (!File.Exists(Record))
        {
            CheckInstallation();
            return;
        }
        var state = Read();
        if (state.Phase == "Prepared")
        {
            Require(watch && Matches(state.Candidate, Watcher) && Matches(state.Previous, Backup));
            CheckProfile();
            var name = Environment.GetEnvironmentVariable(ReadyVariable) ?? throw new InvalidDataException();
            Environment.SetEnvironmentVariable(ReadyVariable, null);
            using (var ready = EventWaitHandle.OpenExisting(name)) ready.Set();
            // The installer closes this event on commit or death. Do not wait on
            // updater.lock here: a recovering bootstrap may already hold it.
            WaitUntil(() => {
                if (!EventWaitHandle.TryOpenExisting(name, out var owner)) return true;
                owner.Dispose();
                return false;
            }, 20);
            var committed = Read();
            Require(committed == (state with { Phase = "Committed" }));
            state = committed;
            WaitUntil(() => {
                try { using var lease = Lock("updater.lock"); return true; }
                catch (IOException) { return false; }
            }, 30);
        }
        Require(Matches(Active(state), Watcher));
    }
}
#endif
