using System.Diagnostics;
using System.IO;
using UneekorLauncher.Link;

// Only the single-file VerifySetup fixtures implement these failure modes. Neither contacts a server.
internal sealed class UpdateHost(string profile) : TrialHost(profile)
{
    internal enum Fault { None, Crash, Timeout, WrongBuild, Stop }
    internal Fault CandidateFault { get; init; }
    internal Fault PreviousFault { get; init; }

    internal static int RunAgent()
    {
        var folder = Path.GetDirectoryName(AgentPipe.Config)!;
        var pipe = AgentPipe.Load();
        if (!SeoulSetup.IsInstalledAgent() || pipe.Agent != Environment.ProcessPath ||
            InstallProfile.Read(AgentPipe.Config) is not { Reinstall: true, Disabled: false, OtherServer: false })
            return 2;

        using var lease = Lock(folder);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var restart = new AgentRestart(stop);
        var fault = Enum.Parse<Fault>(Environment.GetEnvironmentVariable("LINK_TRIAL_FAULT")!);
        var version = typeof(UpdateHost).Assembly.GetName().Version!.ToString();
        var state = File.Exists(Path.Combine(folder, PcCredential.Pending)) ? "pending" : "registered";
        if (fault == Fault.Timeout) stop.Token.WaitHandle.WaitOne();
        else
        {
            try
            {
                pipe.Listen<SettingsRequest, SettingsReply>((request, _) =>
                {
                    if (request.Operation != "probe") throw new InvalidDataException();
                    return Task.FromResult(new SettingsReply(state, fault == Fault.WrongBuild ? "unknown" : version, false));
                }, stop.Token, (_, _, _) =>
                {
                    if (fault is Fault.Crash or Fault.Stop) stop.Cancel();
                    return Task.CompletedTask;
                }).GetAwaiter().GetResult();
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
        return fault == Fault.Crash ? 42 : 0;
    }

    protected override void Configure(ProcessStartInfo info, AgentBuild build)
    {
        var fault = build.Id == "1.0.0.0" ? PreviousFault : CandidateFault;
        info.Environment["LINK_TRIAL_FAULT"] = fault.ToString();
    }

    protected override SettingsRequest Request() => new(Guid.NewGuid(), "probe");

    protected override AgentStart Evaluate(SettingsReply reply)
    {
        var state = File.Exists(Path.Combine(Profile, PcCredential.Pending)) ? "pending" : "registered";
        return reply.State == state ? AgentStart.Ready : AgentStart.Failed;
    }
}
