using System.IO;
using System.Net.Http;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using UneekorLauncher.Link;

// This mock launcher is the authorized peer of the real Agent's settings pipe.
internal sealed partial class ConnectionTrial(string profile) : TrialHost(profile)
{
    private string? device;

    protected override SettingsRequest Request() => new(Guid.NewGuid(), "probe", device);

    protected override AgentStart Evaluate(SettingsReply reply) => reply.State switch
    {
        "waiting" => AgentStart.Waiting,
        "ready" when device == null && !reply.Online => AgentStart.Ready,
        "registered" when device != null => reply.Online &&
            !Directory.EnumerateFiles(Path.Combine(Profile, device), "*.pending").Any()
                ? AgentStart.Ready : AgentStart.Waiting,
        _ => AgentStart.Rejected
    };

    private static FileStream? TryLock(string folder, string name)
    {
        try
        {
            return File.Open(Path.Combine(folder, name), FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None);
        }
        catch (IOException e) when (e.HResult == unchecked((int)0x80070020)) // ERROR_SHARING_VIOLATION
        {
            return null;
        }
    }

    internal static async Task Run(string folder, string mode)
    {
        var root = new DirectoryInfo(folder).Parent!;
        var origin = new Uri(Environment.GetEnvironmentVariable("LINK_TEST_ORIGIN")!, UriKind.Absolute);
        var ca = Path.Combine(root.FullName, "root.pem");
        if (root.Parent?.FullName != Path.TrimEndingDirectorySeparator(Path.GetTempPath()) ||
            !root.Name.StartsWith("uneekor-link-smoke-", StringComparison.Ordinal) ||
            !origin.IsLoopback || origin.Scheme != "https" || origin.PathAndQuery != "/" ||
            origin.UserInfo != "" || origin.Fragment != "" || AgentPipe.Config != Path.Combine(folder, "agent.json"))
            throw new InvalidDataException("Expected an isolated local Agent profile");

        string Source(string build) => Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,
            "..", "..", "..", build, "UneekorLinkAgent.exe"));
        if (mode == "--deny-create")
        {
            // Only deny adding files to the scratch directory itself. Keep its files readable.
            var directory = new DirectoryInfo(Path.Combine(folder, "download"));
            if (root.LinkTarget != null || directory.Parent!.LinkTarget != null || directory.LinkTarget != null)
                throw new InvalidDataException("Expected a local scratch directory");
            using var identity = WindowsIdentity.GetCurrent();
            var rule = new FileSystemAccessRule(identity.User!, FileSystemRights.CreateFiles, AccessControlType.Deny);
            var access = directory.GetAccessControl(AccessControlSections.Access);
            access.AddAccessRule(rule);
            directory.SetAccessControl(access);
            try
            {
                Console.WriteLine(directory.Name);
                await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60));
            }
            finally
            {
                access.RemoveAccessRuleSpecific(rule);
                directory.SetAccessControl(access);
            }
            return;
        }
        if (mode is "--hold-candidate" or "--hold-policy" or "--hold-withdrawal"
            or "--lock-policy" or "--lock-pending" or "--lock-pending-withdrawal")
        {
            var cache = Path.Combine(folder, "download");
            var file = mode switch
            {
                "--hold-candidate" => Directory.EnumerateFiles(cache, AgentBuild.Hash(Source("B")) + ".*").Single(),
                "--hold-withdrawal" => Path.Combine(cache, "policy.withdrawal"),
                "--lock-pending" => Path.Combine(cache, "policy.pending"),
                "--lock-pending-withdrawal" => Path.Combine(cache, "policy.withdrawal.pending"),
                _ => Path.Combine(cache, "policy.json")
            };
            // Keep the handle across updater restarts. Exclusive locks also deny reads.
            var share = mode.StartsWith("--lock-", StringComparison.Ordinal) ? FileShare.None : FileShare.Read;
            using var held = File.Open(file, FileMode.Open, FileAccess.Read, share);
            Console.WriteLine(Path.GetFileName(file));
            await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60));
            return;
        }

        // Serialize login with the entire download and replacement, including the shorter setup.lock transaction.
        using var updater = TryLock(folder, "updater.lock");
        if (updater == null)
        {
            Console.WriteLine("Updater busy");
            return;
        }
        var a = new AgentBuild("1.0.0.0", AgentBuild.Hash(Source("A")));
        var b = new AgentBuild("2.0.0.0", AgentBuild.Hash(Source("B")));
        using var host = new ConnectionTrial(folder);
        Guid? registered = Environment.GetEnvironmentVariable("LINK_TEST_REGISTERED_PC") is { } pc
            ? Guid.ParseExact(pc, "D") : null;
        host.device = registered?.ToString("D");
        var installation = new InstallationCheck(folder, origin, ca, registered);
        if (mode == "--login")
        {
            var result = await host.Login(new AgentUpdate(folder, a, b, host), installation);
            updater.Dispose();
            Console.WriteLine(result);
            // The fixture owns only the Agent it started. Release both locks before a fresh login probe.
            if (host.Running) await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60));
            return;
        }
        if (!installation.CheckProfile()) throw new InvalidDataException("Expected an isolated local Agent profile");
        var pipe = AgentPipe.Load();
        var expectedPid = int.Parse(Environment.GetEnvironmentVariable("LINK_TEST_AGENT_PID")!);
        host.Attach(expectedPid, a);
        Console.WriteLine(host.device == null ? "A ready" : "A attached");
        var view = Guid.NewGuid();
        Task<SettingsReply> Settings(string op, string? name = null) =>
            pipe.Call<SettingsRequest, SettingsReply>(new(view, op, name), CancellationToken.None);
        AgentDownload? download = null;
        var checkpoints = new List<UpdatePoint>();

        // EOF also releases the child if the parent smoke test fails.
        while (await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(60)) is { } line)
        {
            if (host.device == null && Guid.TryParseExact(line, "D", out var id))
            {
                host.device = Guid.NewGuid().ToString("D");
                if (host.Probe(a) != AgentStart.Rejected) throw new InvalidOperationException("Wrong PC ID accepted");
                host.device = id.ToString("D");
                if (host.Probe(a) != AgentStart.Ready) throw new InvalidOperationException("A registration not online");
                Console.WriteLine("A registered");
                continue;
            }
            UpdatePoint? pauseAt = line switch
            {
                "pause-before-stop" => UpdatePoint.Prepared,
                "pause-after-stop" => UpdatePoint.Stopped,
                _ => null
            };
            if (pauseAt != null) line = "apply-download";
            var trial = new AgentUpdate(folder, a, b, host, point =>
            {
                checkpoints.Add(point);
                if (point != pauseAt) return;
                Console.WriteLine($"Update {point}");
                if (Console.ReadLine() != "continue") throw new InvalidDataException("Expected activity change");
            });
            if (line.StartsWith("schedule ", StringComparison.Ordinal) && download == null && host.device != null)
            {
                var feed = JsonSerializer.Deserialize<DownloadFeed>(line[9..]) ?? throw new InvalidDataException();
                var check = new InstallationCheck(folder, origin, ca, Guid.Parse(host.device));
                await host.RunSchedule(trial, check, ca, feed, a, b);
                return;
            }
            if (line.StartsWith("feed ", StringComparison.Ordinal) && download == null && host.device != null)
            {
                var feed = JsonSerializer.Deserialize<DownloadFeed>(line[5..]) ?? throw new InvalidDataException();
                download = new AgentDownload(folder, ca, feed, b);
                Console.WriteLine("Feed ready");
                continue;
            }
            if (download != null && line.Split(' ') is [var pause, var command] &&
                pause is "pause-during-write" or "pause-after-flush" or "pause-after-save" &&
                command is "download" or "apply-download")
            {
                // The parent kills only this updater while it still owns updater.lock.
                var point = pause switch
                {
                    "pause-during-write" => PolicyPoint.Writing,
                    "pause-after-flush" => PolicyPoint.Flushed,
                    _ => PolicyPoint.Saved
                };
                download.PolicyCheckpoint = reached =>
                {
                    if (reached != point) return;
                    Console.WriteLine($"Policy {point}");
                    Console.ReadLine();
                };
                line = command;
            }
            if (download != null && line is "download" or "apply-download")
            {
                string result;
                try
                {
                    if (line == "apply-download")
                    {
                        var check = new InstallationCheck(folder, origin, ca, Guid.Parse(host.device!));
                        var applied = await download.Apply(trial, check);
                        if (applied != UpdatePhase.Deferred)
                        {
                            if (!host.Starts.SequenceEqual([b.Id]) || !host.Running ||
                                checkpoints.Count(point => point == UpdatePoint.Prepared) != 1 ||
                                checkpoints.Count(point => point == UpdatePoint.Replaced) != 1)
                                throw new InvalidOperationException("Expected a single downloaded Agent replacement");
                            Console.WriteLine($"{check.Result} {applied}");
                            continue;
                        }
                        // Only an interrupted shutdown may restart A. Count the next attempt separately.
                        if (checkpoints.SequenceEqual([UpdatePoint.Prepared, UpdatePoint.Stopped]))
                        {
                            if (!host.Starts.SequenceEqual([a.Id]) || host.RunningId is not int restarted)
                                throw new InvalidOperationException("Expected only A after a late deferral");
                            expectedPid = restarted;
                            host.Starts.Clear();
                        }
                        else if (checkpoints.Count != 0 && !checkpoints.SequenceEqual([UpdatePoint.Prepared]))
                            throw new InvalidOperationException("Deferred after replacement");
                        checkpoints.Clear();
                        result = $"{download.DeferredBy ?? check.Result} {applied}";
                    }
                    else result = (await download.Stage()).ToString();
                }
                catch (HttpIOException e) when (e.HttpRequestError == HttpRequestError.ResponseEnded)
                {
                    result = "Interrupted";
                }
                catch (HttpRequestException) { result = "Unavailable"; }
                catch (InvalidDataException e) { result = e.Message; }
                if (host.RunningId != expectedPid || host.Starts.Count != 0 || Directory.Exists(Path.Combine(folder, "update")))
                    throw new InvalidOperationException("Download disturbed A");
                Console.WriteLine(result);
                continue;
            }
            if (download != null && line != "recover")
                throw new InvalidDataException("Download trial requires a verified candidate");
            if (line == "qr")
            {
                if ((await Settings("status")).State != "ready" ||
                    (await Settings("create", "Transition PC")).State != "preparing")
                    throw new InvalidOperationException("Test QR not issued");
                Console.WriteLine("QR active");
                continue;
            }
            if (line == "cancel")
            {
                if ((await Settings("cancel")).State != "checking")
                    throw new InvalidOperationException("Test QR not canceled");
                Console.WriteLine("QR canceled");
                continue;
            }
            if (line == "stop")
            {
                host.StopAndLock().Dispose();
                Console.WriteLine("A stopped");
                continue;
            }
            if (line.Split(' ') is ["transition", var target])
            {
                Guid? expected = target == "none" ? null : Guid.ParseExact(target, "D");
                var check = new InstallationCheck(folder, origin, ca, expected);
                var running = host.Running;
                var previous = host.device;
                host.device = expected?.ToString("D");
                var result = trial.Apply(Source("B"), check);
                if (result == UpdatePhase.Deferred)
                {
                    host.device = previous;
                    if (running != host.Running || host.Starts.Count != 0)
                        throw new InvalidOperationException("Deferred transition disturbed A");
                }
                else if (!host.Starts.SequenceEqual([b.Id]))
                    throw new InvalidOperationException("Unexpected transition starts");
                Console.WriteLine($"{check.Result} {result}");
                continue;
            }
            var phase = line switch
            {
                // The interrupted-result test deliberately replaces A during a server outage.
                "apply-offline" => trial.Apply(Source("B")),
                "recover" => trial.Recover(),
                _ => throw new InvalidDataException("Unknown test step")
            };
            if (!host.Starts.SequenceEqual([b.Id]) || !host.Running) throw new InvalidOperationException("Unexpected restart");
            if (download != null && phase == UpdatePhase.Committed &&
                (!checkpoints.SequenceEqual([UpdatePoint.Prepared, UpdatePoint.Stopped, UpdatePoint.Replaced,
                    UpdatePoint.Ready, UpdatePoint.Committed]) ||
                    host.Probe(b) != AgentStart.Ready))
                throw new InvalidOperationException("Expected one committed attempt and a live B");
            if (phase == UpdatePhase.Committed) download?.ConfirmConnection();
            Console.WriteLine(phase);
        }
    }
}
