using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace UneekorLauncher.Link;

internal static class UpdateSignals
{
    private static readonly string Profile =
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(AgentPipe.Config.ToUpperInvariant())));
    internal static readonly string Retry = @"Local\Uneekor.Link.UpdateRetry." + Profile;
    private static readonly string PolicyChanged = @"Local\Uneekor.Link.PolicyChanged." + Profile;

    // The tray, --once and the watcher share this flag. It never authorizes a replacement.
    internal static EventWaitHandle ActivityHold() =>
        new(false, EventResetMode.ManualReset, @"Local\Uneekor.Link.ActivityHold." + Profile);
    internal static EventWaitHandle JournalHold() =>
        new(false, EventResetMode.ManualReset, @"Local\Uneekor.Link.JournalHold." + Profile);

    // Both a download and the watcher must see a change. Only the watcher clears it under updater.lock.
    internal static EventWaitHandle ListenForChanges() => new(false, EventResetMode.ManualReset, PolicyChanged);

    internal static void NotifyWatcher()
    {
        // An older or stopped watcher has no listener. Never start a process from a socket frame.
        try
        {
            if (EventWaitHandle.TryOpenExisting(PolicyChanged, out var signal))
                using (signal) signal.Set();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or WaitHandleCannotBeOpenedException)
        {
            // The scheduled policy check is independent of the Agent command connection.
        }
    }
}

// The installer can ask this user's Agent to release its profile. Never kill a
// process by name: another profile may be running in the same Windows session.
internal sealed class AgentRestart : IDisposable
{
    private static string Name => @"Local\Uneekor.Link.Restart." +
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(AgentPipe.Config.ToUpperInvariant())));
    private readonly EventWaitHandle signal = new(false, EventResetMode.AutoReset, Name);
    private readonly RegisteredWaitHandle listener;

    internal AgentRestart(CancellationTokenSource lifetime)
    {
        listener = ThreadPool.RegisterWaitForSingleObject(signal, (_, _) => lifetime.Cancel(),
            null, Timeout.Infinite, true);
    }

    public void Dispose()
    {
        listener.Unregister(null);
        signal.Dispose();
    }

    internal static FileStream Acquire(string folder)
    {
        FileStream Lease() => File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate,
            FileAccess.ReadWrite, FileShare.None);
        try { return Lease(); }
        catch (IOException)
        {
            if (!EventWaitHandle.TryOpenExisting(Name, out var request))
                throw new InvalidOperationException("이전 버전의 Link Agent를 종료한 뒤 다시 시도하세요.");
            using (request) request.Set();
            for (var i = 0; i < 100; i++)
            {
                Thread.Sleep(50);
                try { return Lease(); }
                catch (IOException) { }
            }
            throw new InvalidOperationException("Agent가 종료 중입니다. 잠시 후 다시 시도하세요.");
        }
    }
}

#if SEOUL_RELEASE
internal sealed record InstallProfile(string? Launcher, bool AllowLaunch, bool Reinstall, bool OtherServer, bool Disabled)
{
    private sealed record Previous(string? Launcher, string Origin, bool AllowLaunch, string? Ca);

    internal static InstallProfile Read(string config)
    {
        var folder = Path.GetDirectoryName(config)!;
        var disabled = File.Exists(config + ".disabled");
        var settings = disabled ? config + ".disabled" : config;
        if (disabled && File.Exists(config)) throw new InvalidDataException();
        var active = Path.Combine(folder, PcCredential.Active);
        var pending = Path.Combine(folder, PcCredential.Pending);
        var hasKey = File.Exists(active) || File.Exists(pending);
        if (File.Exists(active) && File.Exists(pending)) throw new InvalidDataException();
        var previous = File.Exists(settings)
            ? JsonSerializer.Deserialize<Previous>(File.ReadAllText(settings)) ?? throw new InvalidDataException()
            : null;
        var other = false;
        if (previous != null)
        {
            if (!Uri.TryCreate(previous.Origin, UriKind.Absolute, out var origin)) throw new InvalidDataException();
            other = origin.AbsoluteUri != SeoulSetup.Origin;
        }
        if (!other)
        {
            if (previous != null && (!hasKey || previous.Ca != null)) throw new InvalidDataException();
            if (hasKey) PcCredential.Read(File.Exists(active) ? active : pending, PcCredential.Scope(new(SeoulSetup.Origin)));
        }
        return new(previous?.Launcher, !other && previous?.AllowLaunch == true, hasKey || previous != null, other, disabled);
    }

    internal void Save(string config, string agent, string launcher, bool allowLaunch)
    {
        if (!LauncherDiscovery.LocalExe(launcher, LauncherDiscovery.FileName)) throw new FileNotFoundException();
        if (this != Read(config)) throw new InvalidOperationException("설정이 변경됐습니다. 설치 창을 다시 열어 주세요.");
        var folder = Path.GetDirectoryName(config)!;
        var temp = Path.Combine(folder, Path.GetRandomFileName());
        var backup = Path.Combine(folder, "previous-" + Guid.NewGuid().ToString("N"));
        var oldConfig = Disabled ? config + ".disabled" : config;
        var archived = new List<(string From, string To)>();
        var created = false;
        try
        {
            File.WriteAllBytes(temp, JsonSerializer.SerializeToUtf8Bytes(new {
                Agent = agent, Launcher = launcher, SeoulSetup.Origin, AllowLaunch = allowLaunch
            }));
            if (OtherServer || Disabled)
            {
                Directory.CreateDirectory(backup);
                void Archive(string file)
                {
                    if (!File.Exists(file)) return;
                    var destination = Path.Combine(backup, Path.GetFileName(file));
                    File.Move(file, destination);
                    archived.Add((file, destination));
                }
                Archive(oldConfig);
                if (OtherServer)
                {
                    Archive(Path.Combine(folder, PcCredential.Active));
                    Archive(Path.Combine(folder, PcCredential.Pending));
                }
            }
            if (OtherServer || !Reinstall)
            {
                PcCredential.CreatePending(folder, new(SeoulSetup.Origin));
                created = true;
            }
            // Publish last: the launcher starts using the pipe when agent.json appears.
            File.Move(temp, config, overwrite: Reinstall && !OtherServer && !Disabled);
        }
        catch
        {
            if (created) File.Delete(Path.Combine(folder, PcCredential.Pending));
            foreach (var (from, to) in archived.AsEnumerable().Reverse()) File.Move(to, from);
            throw;
        }
        finally { File.Delete(temp); }
    }
}

internal static class AgentInstall
{
    internal static void Install(InstallProfile profile, string launcher, bool allowLaunch)
    {
        if (!LauncherDiscovery.LocalExe(launcher, LauncherDiscovery.FileName)) throw new FileNotFoundException();
        var source = Environment.ProcessPath!;
        var config = AgentPipe.Config;
        var folder = Path.GetDirectoryName(config)!;
#if MANAGED_SETUP
        using var deployment = ManagedSetup.Prepare(folder, source);
#endif
        var target = SeoulSetup.InstalledPath;
        var app = Path.GetDirectoryName(target)!;
        Directory.CreateDirectory(app);
        var staged = Path.Combine(app, Path.GetRandomFileName());
        var rollback = Path.Combine(app, Path.GetRandomFileName());
        var copy = !string.Equals(source, target, StringComparison.OrdinalIgnoreCase);
        try
        {
            if (copy) File.Copy(source, staged);
            using (AgentRestart.Acquire(folder))
            {
                if (copy)
                {
                    if (File.Exists(target)) File.Replace(staged, target, rollback);
                    else File.Move(staged, target);
                }
                try { profile.Save(config, target, launcher, allowLaunch); }
                catch
                {
                    if (File.Exists(rollback)) File.Move(rollback, target, true);
                    else if (copy) File.Delete(target);
                    throw;
                }
            }
#if MANAGED_SETUP
            deployment.Commit();
#endif
            File.Delete(rollback);
        }
        finally { File.Delete(staged); }
        using var process = Process.Start(new ProcessStartInfo(target, "--run") {
            WorkingDirectory = app, UseShellExecute = false
        });
        if (process == null || process.WaitForExit(1000))
            throw new InvalidOperationException("설정은 저장됐지만 Agent를 시작하지 못했습니다. 다시 설치해 주세요.");
    }
}
#endif
