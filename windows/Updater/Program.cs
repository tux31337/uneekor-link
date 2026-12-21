using System.Diagnostics;
using System.IO;
using System.Text.Json;
using UneekorLauncher.Link;

namespace Uneekor.Link.Updates;

internal sealed class Host(string folder, AgentPipe pipe, Feed feed) : IUpdateHost
{
    internal string? Confirming { get; set; }
    internal bool IsRunning()
    {
        using var self = Process.GetCurrentProcess();
        var agents = Process.GetProcessesByName("UneekorLinkAgent");
        try
        {
            return agents.Any(p => p.SessionId == self.SessionId && !p.HasExited &&
                string.Equals(pipe.Agent, p.MainModule?.FileName, StringComparison.OrdinalIgnoreCase));
        }
        finally { foreach (var agent in agents) agent.Dispose(); }
    }

    public FileStream StopAndLock()
    {
        var handle = AgentRestart.Acquire(folder);
        feed.Running = null;
        return handle;
    }

    public AgentStart Start(AgentBuild expected)
    {
        if (!expected.Matches(pipe.Agent) || AgentPipe.Load() != pipe) return AgentStart.Rejected;
        if (!IsRunning())
        {
            try
            {
                using var process = Process.Start(new ProcessStartInfo(pipe.Agent, "--run") {
                    UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(pipe.Agent)!
                });
                if (process == null || process.WaitForExit(500)) return AgentStart.Crashed;
            }
            catch (System.ComponentModel.Win32Exception) { return AgentStart.Failed; }
        }
        return Probe(expected);
    }

    public AgentStart Probe(AgentBuild expected)
    {
        if (!expected.Matches(pipe.Agent)) return AgentStart.Rejected;
        var deadline = Stopwatch.StartNew();
        var confirming = !feed.Trial && Confirming == expected.Id;
        var healthy = new Stopwatch();
        while (deadline.Elapsed < TimeSpan.FromSeconds(confirming ? 155 : 30))
        {
            if (!IsRunning()) return AgentStart.Crashed;
            try
            {
                feed.Running = expected.Id;
                if (AgentPipe.SettingsReady() && feed.Registered() && feed.Report("waiting").Online && feed.JournalClear)
                {
                    healthy.Start();
                    if (healthy.Elapsed >= TimeSpan.FromMilliseconds(confirming ? 120000 : 600))
                        return AgentStart.Ready;
                }
                else healthy.Reset();
            }
            catch (Exception) { return AgentStart.Waiting; }
            Thread.Sleep(confirming ? 5000 : 650);
        }
        return AgentStart.Waiting;
    }
}

internal static class Program
{
    private sealed record Attempt(AgentBuild Previous, AgentBuild Candidate, UpdatePhase Phase);

    private static string? Blocked(AgentPipe pipe, bool trial)
    {
        if (WindowsSession.Locked() != false) return "session";
        if (trial)
        {
            // Other isolated test suites run their own UneekorLauncher.exe as a pipe peer.
            var peers = Process.GetProcessesByName("UneekorLauncher");
            try
            {
                if (peers.Any(p => !p.HasExited && string.Equals(p.MainModule?.FileName, pipe.Launcher,
                        StringComparison.OrdinalIgnoreCase))) return "launcher";
            }
            finally { foreach (var peer in peers) peer.Dispose(); }
        }
        else if (WindowsSession.Running(Path.GetFileNameWithoutExtension(pipe.Launcher))) return "launcher";
        if (WindowsSession.SimulatorRunning() != false) return "game";
        return null;
    }

    private static string Cycle(string folder, Settings settings)
    {
        var pipe = AgentPipe.Load();
        if (!string.Equals(pipe.Agent, Path.Combine(folder, "app", "UneekorLinkAgent.exe"), StringComparison.OrdinalIgnoreCase)
            || !Path.GetFileName(pipe.Launcher).Equals("UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        var profile = File.ReadAllBytes(AgentPipe.Config);
        var config = JsonSerializer.Deserialize<Profile>(profile) ?? throw new InvalidDataException();
        using var feed = new Feed(folder, config, settings);
        var host = new Host(folder, pipe, feed);
        string Finish(string state)
        {
            if (!host.IsRunning()) feed.Running = null;
            feed.Report(state);
            return state;
        }

        var policy = feed.Report("waiting");
        var attemptDir = Path.Combine(folder, "update");
        var record = Path.Combine(attemptDir, "attempt.json");
        var digest = File.Exists(pipe.Agent) ? AgentBuild.Hash(pipe.Agent) : null;
        var current = policy.Builds.SingleOrDefault(b => b.Sha256 == digest);
        Attempt? prior = null;
        if (File.Exists(record))
        {
            prior = JsonSerializer.Deserialize<Attempt>(File.ReadAllBytes(record)) ?? throw new InvalidDataException();
            if (!policy.Builds.Any(b => b.Build == prior.Previous) || !policy.Builds.Any(b => b.Build == prior.Candidate))
                return Finish("manual");
            if (prior.Phase is not (UpdatePhase.Committed or UpdatePhase.Reverted))
            {
                // Do not rely on a new target to finish an already persisted replacement.
                if (Blocked(pipe, feed.Trial) is string hold) return Finish(hold);
                var recovery = new AgentUpdate(folder, prior.Previous, prior.Candidate, host);
                host.Confirming = prior.Candidate.Id;
                if (prior.Phase == UpdatePhase.WaitingForConnection && !host.IsRunning())
                    host.Start(prior.Candidate);
                if (host.IsRunning() && prior.Phase is UpdatePhase.Prepared or UpdatePhase.Restoring)
                    return Finish("manual");
                var result = recovery.Recover();
                if (result == UpdatePhase.Reverted) feed.Block(prior.Candidate.Id);
                if (result is UpdatePhase.Committed or UpdatePhase.Reverted) feed.ReleasePending();
                return Finish(State(result));
            }
            if ((prior.Phase == UpdatePhase.Committed ? prior.Candidate : prior.Previous) != current?.Build)
                return Finish("manual");
            if (prior.Phase == UpdatePhase.Reverted) feed.Block(prior.Candidate.Id);
        }
        if (current == null || feed.Blocked(current.Id)) return Finish("manual");
        feed.ReleasePending();
        if (!host.IsRunning())
        {
            using var setup = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            if (host.Start(current.Build) != AgentStart.Ready) return Finish("waiting");
        }
        feed.Running = current.Id;
        if (host.Probe(current.Build) != AgentStart.Ready) return Finish("waiting");
        policy = feed.Report("ready");
        if (policy.Target is not { } candidate) return Finish(policy.Revision == 0 ? "ready" : "stopped");
#if MANAGED_SETUP
        if (!ManagedSetup.Accepts(candidate.Id)) return Finish("blocked");
#endif
        if (candidate.Id == current.Id) return Finish("verified");
        if (feed.Blocked(candidate.Id)) return Finish("blocked");
        if (Blocked(pipe, feed.Trial) is string busy) return Finish(busy);
        var volume = new DriveInfo(Path.GetPathRoot(folder)!);
        if (volume.AvailableFreeSpace < candidate.Size * 2 + 32L * 1024 * 1024) return Finish("storage");
        var revision = policy.Revision;
        var reason = "busy";
        bool Allow(UpdatePoint point)
        {
            try
            {
                if (Blocked(pipe, feed.Trial) is string hold) { reason = hold; return false; }
                if (!profile.SequenceEqual(File.ReadAllBytes(AgentPipe.Config)) ||
                    !feed.Registered() || !feed.JournalClear ||
                    candidate.Expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return false;
                if (point != UpdatePoint.Stopped && !host.IsRunning()) return false;
                return feed.Reserve(point, candidate, revision);
            }
            catch (Exception) { return false; }
        }

        var canRelease = true;
        try
        {
            if (feed.Report("downloading").Revision != revision) return Finish("busy");
            var source = feed.Download(candidate);
            if (feed.Report("applying").Revision != revision) return Finish("busy");
            if (prior != null)
            {
                using var setup = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                if (!current.Build.Matches(pipe.Agent)) return Finish("manual");
                // Retain the previous backup until the next verified build is ready.
                var old = Path.Combine(folder, "last-update");
                if (Directory.Exists(old))
                {
                    foreach (var name in new[] { "previous.exe", "attempt.json", "candidate.exe" })
                        File.Delete(Path.Combine(old, name));
                    Directory.Delete(old);
                }
                Directory.Move(attemptDir, old);
            }
            host.Confirming = candidate.Id;
            var update = new AgentUpdate(folder, current.Build, candidate.Build, host);
            canRelease = false;
            var phase = update.Apply(source, canReplace: Allow);
            canRelease = phase is UpdatePhase.Committed or UpdatePhase.Reverted or UpdatePhase.Deferred;
            if (phase == UpdatePhase.Reverted) feed.Block(candidate.Id);
            if (phase is UpdatePhase.Committed or UpdatePhase.Reverted) File.Delete(source);
            return Finish(phase == UpdatePhase.Deferred ? reason : State(phase));
        }
        catch (Exception)
        {
            return Finish("failed");
        }
        finally { if (canRelease) feed.Release(candidate.Id, revision); }
    }

    private static string State(UpdatePhase phase) => phase switch {
        UpdatePhase.Committed => "verified", UpdatePhase.Reverted => "reverted",
        UpdatePhase.WaitingForConnection => "waiting", _ => "manual"
    };

    public static int Main(string[] args)
    {
        if (args is not (["--once"] or ["--watch"])) return 2;
        try
        {
            var folder = Path.GetDirectoryName(AgentPipe.Config)!;
            using var watcher = args[0] == "--watch" ? File.Open(Path.Combine(folder, "watch.lock"),
                FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None) : null;
            do
            {
                string result;
                try
                {
                    // Release between checks so an explicit reinstall can take the same lease.
                    using var lease = File.Open(Path.Combine(folder, "updater.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                    var settings = JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(Path.Combine(folder, "updater.json")))
                        ?? throw new InvalidDataException();
#if MANAGED_SETUP
                    ManagedSetup.Check(settings);
#endif
                    result = Cycle(folder, settings);
                }
                catch (System.Net.Http.HttpRequestException e) { result = "error-" + (e.StatusCode?.ToString() ?? e.HttpRequestError.ToString()); }
                catch (Exception e) { result = "error-" + e.GetType().Name; }
                Console.WriteLine(result);
                if (args[0] == "--once") return result.StartsWith("error-") || result is "manual" or "failed" ? 1 : 0;
                var seconds = result is "verified" or "stopped" or "ready" ? 900 : 60;
                for (var elapsed = 0; elapsed < seconds; elapsed += 5)
                {
                    if (!File.Exists(Path.Combine(folder, "updater.json"))) return 0;
                    Thread.Sleep(5000);
                }
            } while (true);
        }
        catch (Exception) { return 2; }
    }
}
