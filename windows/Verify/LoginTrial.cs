using System.IO;
using UneekorLauncher.Link;

internal sealed partial class ConnectionTrial
{
    private sealed class TrialClock : TimeProvider
    {
        private readonly DateTimeOffset login = DateTimeOffset.UtcNow;
        private long elapsed;
        public override DateTimeOffset GetUtcNow() => login.AddMilliseconds(elapsed);

        internal void AdvanceTo(long milliseconds)
        {
            if (milliseconds < elapsed) throw new InvalidDataException("Trial clock moved backwards");
            elapsed = milliseconds;
        }
    }

    private async Task RunSchedule(AgentUpdate update, InstallationCheck installation, string ca,
        DownloadFeed feed, AgentBuild a, AgentBuild b)
    {
        var pid = RunningId ?? throw new InvalidOperationException("Expected a live A");
        if (await Login(update, installation) != $"Kept {pid}")
            throw new InvalidOperationException("Login did not keep the registered Agent");

        // Time advances only for scheduling and signed expirations. HTTPS deadlines stay real.
        var clock = new TrialClock();
        var download = new AgentDownload(Profile, ca, feed, b, clock);
        var schedule = new DownloadSchedule(download, clock);
        Console.WriteLine(await schedule.Tick(online: true));
        while (await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60)) is { } line)
        {
            if (line == "apply-download")
            {
                try { await download.Apply(update, installation); }
                catch (InvalidDataException e) when (e.Message == "NotVerified")
                {
                    Console.WriteLine(e.Message);
                    continue;
                }
                throw new InvalidOperationException("Scheduled trial must reject a withdrawn candidate");
            }
            if (line.Split(' ') is not ["tick", var time, var network] || network is not ("online" or "offline"))
                throw new InvalidDataException("Expected a trial clock and network state");
            clock.AdvanceTo(long.Parse(time));
            Console.WriteLine(await schedule.Tick(network == "online"));
        }
        if (RunningId != pid || Starts.Count != 0 || !installation.Unchanged() ||
            Directory.Exists(Path.Combine(Profile, "update")) || Probe(a) != AgentStart.Ready)
            throw new InvalidOperationException("Scheduled download disturbed A");
    }

    private async Task<string> Login(AgentUpdate update, InstallationCheck installation)
    {
        using var setup = TryLock(Profile, "setup.lock");
        if (setup == null || !installation.CheckProfile() || update.LoginBuild() is not { } build ||
            !installation.Unchanged()) return "Deferred";

        // Never use AgentRestart.Acquire to detect an existing Agent. It requests shutdown.
        var available = TryLock(Profile, "agent.lock");
        if (available == null) return await ProbeExisting(build);
        available.Dispose();
        var status = Start(build);
        if (RunningId is not int id || !Starts.SequenceEqual([build.Id]) ||
            status is not (AgentStart.Ready or AgentStart.Waiting))
            throw new InvalidOperationException($"Login start failed: {status}");
        return $"Started {id} {status}";
    }

    private async Task<string> ProbeExisting(AgentBuild build)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(6));
        try
        {
            // AgentPipe pins the peer after checking its user, session and full executable path.
            // Do not attach it to TrialHost, whose teardown would stop it.
            int? pid = null;
            var reply = await AgentPipe.Load().Call<SettingsRequest, SettingsReply>(Request(), timeout.Token,
                (peer, response, _) =>
                {
                    if (!peer.HasExited) pid = peer.Id;
                    return Task.FromResult(response);
                });
            if (pid != null && reply.Name == build.Id && Evaluate(reply) == AgentStart.Ready)
                return $"Kept {pid}";
        }
        catch (Exception e) when (e is IOException or TimeoutException or OperationCanceledException
            or UnauthorizedAccessException or InvalidDataException or ArgumentException or InvalidOperationException)
        {
            // A locked profile with an unresponsive or disappearing peer is still occupied.
        }
        return "Deferred";
    }
}
