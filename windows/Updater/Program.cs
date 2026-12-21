using System.Diagnostics;
using System.IO;
using System.Text.Json;
using UneekorLauncher.Link;

namespace Uneekor.Link.Updates;

internal sealed class Host(string folder, AgentPipe pipe, Feed feed) : IUpdateHost
{
    internal string? Confirming { get; set; }
    internal bool WaitingForJournal { get; private set; }
    internal bool IsRunning() => IsRunning(pipe);

    internal static bool IsRunning(AgentPipe pipe)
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

    internal static AgentStart Launch(AgentPipe pipe)
    {
        try
        {
            using var process = Process.Start(new ProcessStartInfo(pipe.Agent, "--run") {
                UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(pipe.Agent)!
            });
            return process == null || process.WaitForExit(500) ? AgentStart.Crashed : AgentStart.Waiting;
        }
        catch (System.ComponentModel.Win32Exception) { return AgentStart.Failed; }
    }

    public AgentStart Start(AgentBuild expected)
    {
        if (!expected.Matches(pipe.Agent) || AgentPipe.Load() != pipe) return AgentStart.Rejected;
        if (!IsRunning())
        {
            var status = Launch(pipe);
            if (status != AgentStart.Waiting) return status;
        }
        return Probe(expected);
    }

    public AgentStart Probe(AgentBuild expected)
    {
        WaitingForJournal = false;
        if (!expected.Matches(pipe.Agent)) return AgentStart.Rejected;
        var deadline = Stopwatch.StartNew();
        var confirming = !feed.Trial && Confirming == expected.Id;
        var healthy = new Stopwatch();
        var pendingResult = false;
        while (deadline.Elapsed < TimeSpan.FromSeconds(confirming ? 155 : 30))
        {
            if (!IsRunning()) return AgentStart.Crashed;
            try
            {
                feed.Running = expected.Id;
                if (!AgentPipe.SettingsReady() || !feed.Registered() || !feed.Report("waiting").Online)
                {
                    pendingResult = false;
                    healthy.Reset();
                }
                else if (!feed.JournalClear)
                {
                    pendingResult = true;
                    healthy.Reset();
                }
                else
                {
                    healthy.Start();
                    if (healthy.Elapsed >= TimeSpan.FromMilliseconds(confirming ? 120000 : 600))
                        return AgentStart.Ready;
                }
            }
            catch (Exception) { return AgentStart.Waiting; }
            Thread.Sleep(confirming ? 5000 : 650);
        }
        // An acknowledgement in the last sample may leave too little time to confirm health.
        WaitingForJournal = pendingResult;
        return AgentStart.Waiting;
    }
}

internal static class Program
{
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

    internal static AgentPipe LoadPipe(string folder)
    {
        var pipe = AgentPipe.Load();
        if (!string.Equals(pipe.Agent, Path.Combine(folder, "app", "UneekorLinkAgent.exe"), StringComparison.OrdinalIgnoreCase)
            || !Path.GetFileName(pipe.Launcher).Equals("UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();
        return pipe;
    }

    private static (string Result, TimeSpan Delay) Cycle(string folder, Settings settings, bool forcePolicy, LocalHolds holds)
    {
        if (!forcePolicy && File.Exists(Path.Combine(folder, PcCredential.Pending)))
            return ("unregistered", RetryDelay);
        var pipe = LoadPipe(folder);
        var profile = File.ReadAllBytes(AgentPipe.Config);
        var config = JsonSerializer.Deserialize<Profile>(profile) ?? throw new InvalidDataException();
        using var feed = new Feed(folder, config, settings);
        holds.Device = feed.Device;
        var host = new Host(folder, pipe, feed);
        if (!forcePolicy && feed.UntilPolicy > TimeSpan.Zero && feed.LastCheck is { } check &&
            AgentWatch.VerifiedBuild(folder, settings) == check.Running)
        {
            if (!host.IsRunning() || !AgentPipe.SettingsReady() || !feed.Registered() || !feed.JournalClear)
                return ("waiting", RetryDelay);
            if (feed.Refresh(check)) return ("reported", feed.NextReport);
        }
        var result = CheckPolicy(folder, pipe, profile, feed, host);
        // A lost release response can leave a pending ticket even after a successful swap.
        var next = feed.NextReport;
        return (result, PolicyCheck.Completed(result) && next > TimeSpan.Zero ? next : RetryDelay);
    }

    internal static string CheckPolicy(string folder, AgentPipe pipe, byte[] profile, Feed feed, Host host,
        UpdateOffer? expected = null)
    {
        string Finish(string state, bool pendingResult = false)
        {
            if (!host.IsRunning()) feed.Running = null;
            return feed.Complete(state, pendingResult);
        }

        var policy = feed.Report("waiting");
        if (expected != null && !expected.Matches(policy)) return "changed";
        string FinishAttempt(UpdatePhase phase)
        {
            if (phase is UpdatePhase.Committed or UpdatePhase.Reverted && feed.Running is { } running)
                AgentWatch.Remember(folder, policy.Builds, running);
            return Finish(State(phase));
        }

        var attemptDir = Path.Combine(folder, "update");
        var record = Path.Combine(attemptDir, "attempt.json");
        var digest = File.Exists(pipe.Agent) ? AgentBuild.Hash(pipe.Agent) : null;
        var current = policy.Builds.SingleOrDefault(b => b.Sha256 == digest);
        AgentUpdate.Attempt? prior = null;
        if (File.Exists(record))
        {
            prior = JsonSerializer.Deserialize<AgentUpdate.Attempt>(File.ReadAllBytes(record)) ?? throw new InvalidDataException();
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
                return FinishAttempt(result);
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
            if (host.Start(current.Build) != AgentStart.Ready) return Finish("waiting", host.WaitingForJournal);
        }
        feed.Running = current.Id;
        if (host.Probe(current.Build) != AgentStart.Ready) return Finish("waiting", host.WaitingForJournal);
        // A deployment may stay on hold for hours. Keep the running build bootable during that wait.
        AgentWatch.Remember(folder, policy.Builds, current.Id);
        policy = feed.Report("ready");
        if (expected != null && !expected.Matches(policy)) return "changed";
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
        var pendingResult = false;
        bool Allow(UpdatePoint point)
        {
            try
            {
                if (Blocked(pipe, feed.Trial) is string hold) { reason = hold; return false; }
                if (!profile.SequenceEqual(File.ReadAllBytes(AgentPipe.Config)) ||
                    !feed.Registered() ||
                    candidate.Expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return false;
                if (point != UpdatePoint.Stopped && !host.IsRunning()) return false;
                return feed.Reserve(point, candidate, revision, out pendingResult);
            }
            catch (Exception) { return false; }
        }

        var canRelease = true;
        try
        {
            bool StillAssigned(Policy next) => next.Revision == revision && next.Target == candidate;
            if (!StillAssigned(feed.Report("downloading"))) return Finish("busy");
            var source = feed.Download(candidate);
            if (source == null) return Finish("busy");
            if (!StillAssigned(feed.Report("applying"))) return Finish("busy");
            host.Confirming = candidate.Id;
            var update = new AgentUpdate(folder, current.Build, candidate.Build, host);
            canRelease = false;
            var phase = update.Apply(source, canReplace: Allow, prior: prior);
            canRelease = phase is UpdatePhase.Committed or UpdatePhase.Reverted or UpdatePhase.Deferred;
            if (phase == UpdatePhase.Reverted) feed.Block(candidate.Id);
            if (phase is UpdatePhase.Committed or UpdatePhase.Reverted) File.Delete(source);
            if (phase != UpdatePhase.Deferred) return FinishAttempt(phase);
            return pendingResult ? Finish("waiting", pendingResult: true) : Finish(reason);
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

    private static readonly TimeSpan RetryDelay = TimeSpan.FromMinutes(1);

    private static bool ActivityCleared(string folder, LocalHolds holds)
    {
        try
        {
            if (!holds.ShouldCheckActivity(folder)) return false;
            var pipe = LoadPipe(folder);
            var config = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(AgentPipe.Config))
                ?? throw new InvalidDataException();
            var origin = Feed.CheckProfile(folder, config, LoadSettings(folder));
            return Blocked(pipe, origin.IsLoopback) == null;
        }
        catch (Exception)
        {
            // An unreadable process or profile is not an idle PC. Keep the one-minute retry.
            return false;
        }
    }

    private static bool WaitForCheck(string folder, WaitHandle[] signals, TimeSpan due, AgentWatch watch,
        DateTime credential, LocalHolds holds, ref bool forcePolicy)
    {
        var timer = Stopwatch.StartNew();
        var started = DateTime.UtcNow;
        var tick = TimeSpan.FromSeconds(5);
        while (File.Exists(Path.Combine(folder, "updater.json")))
        {
            // Notice enrollment and missed deadlines after sleep without polling the server every tick.
            if (File.GetLastWriteTimeUtc(Path.Combine(folder, PcCredential.Active)) != credential) return true;
            var elapsed = DateTime.UtcNow - started;
            var remaining = due - (elapsed > timer.Elapsed ? elapsed : timer.Elapsed);
            if (remaining <= TimeSpan.Zero) return true;
            var signal = WaitHandle.WaitAny(signals, remaining < tick ? remaining : tick);
            if (signal == WaitHandle.WaitTimeout)
            {
                if (timer.Elapsed < due) watch.Check();
                if (ActivityCleared(folder, holds))
                {
                    forcePolicy = true;
                    return true;
                }
                continue;
            }
            forcePolicy = true;
            // A new assignment supersedes the current wait, including a hold on the old target.
            if (signal == 0) return true;
            // Keep the fallback deadline even when a required update is watching for local activity.
            var earlier = timer.Elapsed + RetryDelay;
            if (earlier < due) due = earlier;
        }
        return false;
    }

    internal static Settings LoadSettings(string folder)
    {
        var settings = JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(Path.Combine(folder, "updater.json")))
            ?? throw new InvalidDataException();
#if MANAGED_SETUP
        ManagedSetup.Check(settings);
#endif
        return settings;
    }

    public static int Main(string[] args)
    {
        if (args is not (["--once"] or ["--watch"])) return 2;
        try
        {
            var folder = Path.GetDirectoryName(AgentPipe.Config)!;
#if MANAGED_SETUP
            var transition = new UpdaterSwitch(folder);
            if (transition.IsBootstrap)
            {
                if (args[0] != "--watch") return 2;
                transition.Login();
                return 0;
            }
#endif
            using var watcher = args[0] == "--watch" ? File.Open(Path.Combine(folder, "watch.lock"),
                FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None) : null;
            using var retry = new EventWaitHandle(false, EventResetMode.AutoReset, UpdateSignals.Retry);
            using var changed = UpdateSignals.ListenForChanges();
            using var holds = new LocalHolds();
            var watch = new AgentWatch(folder);
#if MANAGED_SETUP
            LoadSettings(folder);
            transition.Ready(watcher != null);
#endif
            using var tray = watcher != null ? new UpdateTray(folder, retry) : null;
            if (watcher != null) watch.Check();
            var forcePolicy = watcher == null;
            do
            {
                string result;
                var delay = RetryDelay;
                var credential = File.GetLastWriteTimeUtc(Path.Combine(folder, PcCredential.Active));
                try
                {
                    // Release between checks so an explicit reinstall can take the same lease.
                    using var lease = File.Open(Path.Combine(folder, "updater.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                    if (watcher != null && changed.WaitOne(0))
                    {
                        changed.Reset();
                        forcePolicy = true;
                    }
                    // Consume under the lease. Only a fresh required hold can arm the next check.
                    holds.Reset();
                    (result, delay) = Cycle(folder, LoadSettings(folder), forcePolicy, holds);
                    forcePolicy = false;
                }
                catch (System.Net.Http.HttpRequestException e) { result = "error-" + (e.StatusCode?.ToString() ?? e.HttpRequestError.ToString()); }
                catch (IOException e) when (watcher != null && changed.WaitOne(0) && (e.HResult & 0xffff) == 32)
                {
                    // A concurrent tray check holds updater.lock. Leave the signal set for its download too.
                    Thread.Sleep(500);
                    if (!File.Exists(Path.Combine(folder, "updater.json"))) return 0;
                    continue;
                }
                catch (Exception e) { result = "error-" + e.GetType().Name; }
                Console.WriteLine(result);
                if (watcher == null)
                {
                    if (!PolicyCheck.Completed(result)) retry.Set();
                    return result.StartsWith("error-") || result is "manual" or "failed" ? 1 : 0;
                }
                if (!WaitForCheck(folder, [changed, retry], delay, watch, credential, holds, ref forcePolicy)) return 0;
            } while (true);
        }
        catch (Exception) { return 2; }
    }
}
