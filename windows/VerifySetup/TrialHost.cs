using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using UneekorLauncher.Link;

internal abstract class TrialHost(string profile) : IUpdateHost, IDisposable
{
    internal List<string> Starts { get; } = [];
    internal int ProbeCount { get; private set; }
    protected string Profile => profile;
    private Process? child;
    internal bool Running => child is { HasExited: false };
    bool IUpdateHost.IsRunning() => Running;
    protected int? RunningId => Running ? child!.Id : null;
    protected abstract SettingsRequest Request();
    protected abstract AgentStart Evaluate(SettingsReply reply);
    protected virtual void Configure(ProcessStartInfo info, AgentBuild build) { }

    protected static FileStream Lock(string folder) => File.Open(Path.Combine(folder, "agent.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    protected void Attach(int pid, AgentBuild expected)
    {
        if (child != null || !expected.Matches(AgentPipe.Load().Agent))
            throw new InvalidOperationException("Unexpected trial Agent");
        child = Process.GetProcessById(pid);
        try
        {
            // Keep the process handle pinned while Probe checks the pipe peer, build and registration.
            _ = child.SafeHandle;
            var status = Probe(expected);
            if (status != AgentStart.Ready)
                throw new InvalidOperationException($"Existing trial Agent not ready: {status}");
        }
        catch
        {
            // A failed probe must not grant Dispose permission to stop this Agent.
            child.Dispose();
            child = null;
            throw;
        }
    }

    public FileStream StopAndLock()
    {
        if (child == null) return Lock(profile);
        var lease = AgentRestart.Acquire(profile);
        if (!child.WaitForExit(5000))
        {
            lease.Dispose();
            throw new TimeoutException("Trial Agent did not exit");
        }
        child.Dispose();
        child = null;
        return lease;
    }

    public AgentStart Start(AgentBuild expected)
    {
        if (child != null) throw new InvalidOperationException("Agent still present");
        var pipe = AgentPipe.Load();
        if (pipe.Agent != Path.Combine(profile, "app", "UneekorLinkAgent.exe") || !expected.Matches(pipe.Agent))
            return AgentStart.Failed;
        var info = new ProcessStartInfo(pipe.Agent, "--run") {
            WorkingDirectory = Path.GetDirectoryName(pipe.Agent)!, UseShellExecute = false, CreateNoWindow = true
        };
        Configure(info, expected);
        Starts.Add(expected.Id);
        try { child = Process.Start(info); }
        catch (Win32Exception) { return AgentStart.Failed; }
        if (child == null) return AgentStart.Failed;
        return Probe(expected);
    }

    public AgentStart Probe(AgentBuild expected)
    {
        ProbeCount++;
        if (child == null) return AgentStart.Failed;
        var pipe = AgentPipe.Load();
        // Exercise repeated live replies in accelerated time, with the real pipe's peer checks.
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        for (var probe = 0; probe < 3; probe++)
        {
            if (child.WaitForExit(probe == 0 ? 0 : 100)) return ExitStatus();
            try
            {
                var reply = pipe.Call<SettingsRequest, SettingsReply>(Request(), deadline.Token,
                    (peer, response, _) => peer.Id == child.Id ? Task.FromResult(response) :
                        throw new InvalidDataException("Wrong trial process")).GetAwaiter().GetResult();
                if (reply.Name != expected.Id) return AgentStart.Failed;
                var status = Evaluate(reply);
                if (status != AgentStart.Ready) return status;
            }
            catch (Exception e) when (e is TimeoutException or OperationCanceledException or IOException)
            {
                return child.WaitForExit(100) ? ExitStatus() : AgentStart.Timeout;
            }
        }
        return child.HasExited ? ExitStatus() : AgentStart.Ready;

        AgentStart ExitStatus() => child.ExitCode == 0 ? AgentStart.Stopped : AgentStart.Crashed;
    }

    public void Dispose()
    {
        // A failed start may have lost agent.lock to a different process. Never stop the winner.
        if (Running) StopAndLock().Dispose();
        else child?.Dispose();
    }
}
