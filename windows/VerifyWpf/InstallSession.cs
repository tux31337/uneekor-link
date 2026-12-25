#if GAME_INSTALL_TRIAL
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using Link025;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using Registration = Link025.Registration;

internal sealed record InstallTarget(Guid call_id, Guid instance, Guid job_id, string release_id);
internal sealed record InstallDecision(InstallTarget target, bool approved, long expires_at_ms);

// Compiled only into the signed-fixture Debug runner. The normal launcher, service manager
// and WebView never receive a path, start grant or package bytes from this session.
internal sealed partial class InstallSession
{
    private readonly string root = Path.Combine(AppContext.BaseDirectory, "install-state");
    private readonly string service = Path.Combine(AppContext.BaseDirectory, "Trial.exe");
    private readonly InstallActivity activity = new();
    private volatile bool lockObserved;
    internal void ObserveLock() => lockObserved = true;
    private readonly InstallSafety safety;

    internal InstallSession()
    {
        safety = new(() => lockObserved ? true : WindowsSession.Locked(),
            UneekorLauncher.Software.Availability.LocalChecks.Occupied);
    }
    private Registration pc = null!;
    private ECDsaCng? issuer;
    private InstallCheckpoint? checkpoint;
    private readonly CancellationTokenSource stop = new();
    private readonly SemaphoreSlim captured = new(0, 1);
    private sealed class InstallCheck(InstallTarget target)
    {
        internal readonly InstallTarget Target = target;
        internal readonly TaskCompletionSource<long> Deadline = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal bool Sent;
    }
    private volatile InstallCheck? check;
    private Request? transfer;
    private bool? approved;
    internal object Permission => new { approved, signed = transfer?.Grant != null };
    private readonly Dictionary<UpdateKey, InstallServiceClient> clients = new();
    private readonly Dictionary<UpdateKey, int> starts = new();
    private readonly string mode = Program.Required("LINK_TEST_INSTALL_TRIAL");
    private bool InterruptHost => mode is "recorded" or "exited" or "saved";
    private Process? host;
    internal int HostPid => localService?.Pid ?? (host is { HasExited: false } ? host.Id :
        throw new InvalidOperationException("Trial host unavailable"));
    private interface ITestService : IDisposable
    {
        int Pid { get; }
        string Root { get; }
        void Restart();
    }
    private ITestService? localService;
    private Task worker = Task.CompletedTask;
    private string Profile => Path.Combine(root, "launcher-version");
    private string Ticket(UpdateKey key) => Path.Combine(root, "lookup-" + key.JobId);
    internal InstallCheckpoint? Pending => Key == null ? checkpoint : null;
    internal bool Blocked { get; private set; }
    internal UpdateKey? Key { get; private set; }
    private UpdateStatus? sending;
    internal UpdateStatus? State(UpdateKey key) =>
        sending?.JobId == key.JobId ? sending : clients.GetValueOrDefault(key)?.Status;
    internal int Starts(UpdateKey key) => starts.GetValueOrDefault(key);
    internal void Captured() => captured.Release();

    internal Task Open() => Task.Run(() =>
    {
        using var identity = WindowsIdentity.GetCurrent();
        var scratch = new DirectoryInfo(AppContext.BaseDirectory);
        if ((!InterruptHost && mode is not ("pair" or "reconnect" or "replace" or "revoke" or "granted"
#if PC_SERVICE_CHECK
                or "service"
#endif
                or "manual" or "paused" or "exclusive" or "busy" or "live" or "unknown" or "locked"
                or "transfer" or "cancel" or "corrupt" or "restart" or "tamper" or "handoff" or "disconnect")) ||
            new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
            !scratch.Name.StartsWith("uneekor-link-smoke-", StringComparison.Ordinal) ||
            !Path.TrimEndingDirectorySeparator(Path.GetTempPath()).Equals(scratch.Parent?.FullName, StringComparison.OrdinalIgnoreCase) ||
            scratch.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidOperationException("Expected a non-elevated test profile");
        if (Environment.GetEnvironmentVariable("LINK_TEST_INSTALL_RESUME") is string observation)
        {
            try
            {
                if (File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
                checkpoint = InstallCheckpoint.Load(root, observation);
                pc = Registration.Load(root);
                // A saved start may still be running before the first Owner lookup.
                // Restored downloads have no start grant and leave the PC available.
                if (checkpoint.Download == null && !activity.TryReserve(checkpoint.Key))
                    throw new InvalidOperationException("Cannot reserve the launcher for recovery");
            }
            catch (Exception error) when (InvalidRecord(error)) { Blocked = true; }
            return;
        }
        if (Directory.Exists(root)) throw new InvalidOperationException("Expected a new test profile");
        Directory.CreateDirectory(Path.Combine(root, "state"));
        pc = new Registration();
        issuer = new ECDsaCng(256);
        pc.PublicKey = issuer.Key.Export(CngKeyBlobFormat.EccPublicBlob);
        pc.Save(root);
        File.WriteAllText(Path.Combine(root, "enabled"), "trial");
        File.WriteAllText(Profile, "1.0.0");
        StartHost(initial: true);
    });

    private static bool InvalidRecord(Exception error) => error is IOException or InvalidDataException or
        UnauthorizedAccessException or CryptographicException or JsonException or InvalidOperationException;

    private void StartHost(bool initial = false)
    {
        if (localService != null) { localService.Restart(); return; }
        StopHost();
        using var image = File.Open(service, FileMode.Open, FileAccess.Read, FileShare.Read);
        Package.VerifyService(service);
#if PC_SERVICE_CHECK
        if (mode == "service")
        {
            if (!initial) throw new InvalidOperationException("No setup during recovery");
            localService = new PcService(service, pc);
            return;
        }
#endif
        string fault = initial && InterruptHost ? mode : "none";
        host = Process.Start(new ProcessStartInfo(service) {
            ArgumentList = { "console", root, fault }, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true
        }) ?? throw new InvalidOperationException("Missing trial host");
        var ready = host.StandardOutput.ReadLineAsync();
        if (!ready.Wait(10000) || ready.Result != "ready") throw new IOException("Trial host unavailable");
    }

    private void StopHost()
    {
        localService?.Dispose();
        localService = null;
        if (host == null) return;
        using var child = host;
        host = null;
        child.StandardInput.Close();
        if (!child.WaitForExit(15000)) throw new TimeoutException("Trial host did not stop");
        if (child.ExitCode != 0 && (!InterruptHost || child.ExitCode != 25)) throw new IOException("Trial host failed");
    }

    private TrialLauncher Launcher(LinkLogin login, bool readOnly) =>
        new(pc, () => HostPid, () => !stop.IsCancellationRequested && !login.Ended.IsCancellationRequested,
            () => File.ReadAllText(Profile), version => {
                if (readOnly) throw new InvalidOperationException("Lookup cannot change registration");
                File.WriteAllText(Profile, version);
            }, activity, safety);

    // The worker waits without holding the coordinator or blocking the .window listener.
    // Missing, stale and mismatched decisions never reach the local trial signer.
    private long Confirm(GameCall call, UpdateKey key)
    {
        var pending = new InstallCheck(new(call.call_id, call.instance, Guid.Parse(key.JobId), key.ReleaseId));
        check = pending;
        try
        {
            var deadline = pending.Deadline.Task;
            return deadline.Wait(8000, stop.Token) ? deadline.Result : 0;
        }
        finally { check = null; }
    }

    internal InstallTarget? Poll()
    {
        if (check is not { Sent: false } pending) return null;
        pending.Sent = true;
        return pending.Target;
    }

    internal void Decide(InstallDecision decision)
    {
        if (check is not { Sent: true } pending || pending.Target != decision.target ||
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= decision.expires_at_ms) return;
        if (pending.Deadline.TrySetResult(decision.approved ? decision.expires_at_ms : 0))
            approved = decision.approved;
    }

    internal bool Accept(GameRequest request, GameCall call, LinkLogin login)
    {
        if (stop.IsCancellationRequested || request.scenario != "normal") return false;
        if (request.action is "pause" or "cancel" or "resume") return ControlDownload(request);
        if (!worker.IsCompletedSuccessfully) return false;
        if (request.action == "start" && issuer != null && clients.Count < 2 &&
            (Key == null || State(Key)?.Phase == UpdatePhase.Completed))
        {
            if (safety.Blocked() != null || !activity.TryBeginDownload()) return false;
            var files = new Request { Job = Guid.NewGuid(), Release = new Package(clients.Count + 1) };
            InstallServiceClient client;
            try
            {
                client = new InstallServiceClient(Launcher(login, false), files,
                    new TrialOwner(pc, issuer, key => Confirm(call, key)),
                    bytes => Engine.Create(Path.Combine(root, $"lookup-{files.Job:N}"), bytes));
            }
            catch (Exception error) when (InvalidRecord(error))
            {
                // The session or occupancy can change between admission and Jobs.Accept.
                return false;
            }
            transfer = files;
            approved = null;
            Key = client.Key;
            clients.Add(Key, client);
            checkpoint = new InstallCheckpoint(call.device_id, login.Uid!, Key, files.Release.Step,
                client.Status.Seq, request.request_key, []);
            BeginDownload(client, files, checkpoint);
            return true;
        }
        if (request.action != "lookup" || Key == null || request.job_id != Guid.Parse(Key.JobId).ToString() ||
            State(Key) is not { Phase: UpdatePhase.Unknown } last || checkpoint?.Key != Key ||
            checkpoint.Seq != last.Seq) return false;
        worker = Recover(checkpoint with { Lookups = [.. checkpoint.Lookups, request.request_key] }, login);
        return true;
    }

    private int CountStarts(int step)
    {
        string log = Path.Combine(localService?.Root ?? root, "state", step.ToString(), "calls.log");
        return File.Exists(log) ? File.ReadAllLines(log).Length : 0;
    }

    private async Task Apply(InstallServiceClient client, Package release, InstallCheckpoint job)
    {
        var key = client.Key;
        checkpoint = job with { Seq = client.Status.Seq };
        // Keep the previous snapshot visible until its successor is durable, even for GETs
        // arriving between a pipe reply and the next dispatcher tick.
        async Task Advance(Action change, int captureTimeoutMs = 30000)
        {
            if (!await captured.WaitAsync(captureTimeoutMs, stop.Token)) throw new TimeoutException("Missing phase capture");
            sending = client.Status;
            var next = await Task.Run(() => {
                change();
                var saved = checkpoint with { Seq = client.Status.Seq };
                // A definite refusal cannot be recovered by presenting a lookup ticket.
                if (client.Status.Phase == UpdatePhase.Stopped)
                {
                    File.Delete(Path.Combine(root, "current"));
                    File.Delete(Ticket(key));
                }
                else saved.Save(root);
                return (saved, count: CountStarts(release.Step));
            });
            checkpoint = next.saved;
            starts[key] = next.count;
            sending = null;
        }
        await Advance(() => {
            checkpoint.Save(root);
            client.Jobs.Start(key);
            if (InterruptHost && (!host!.WaitForExit(5000) || host.ExitCode != 25))
                throw new IOException("Expected the trial host to stop at the selected checkpoint");
        });
        if (client.Status.Phase != UpdatePhase.Installing || stop.IsCancellationRequested) return;
        await Advance(() => client.Jobs.Check(key));
        if (stop.IsCancellationRequested) return;
        // Keep the original host alive when only the Agent or phone changes.
        // Only the Agent restart test holds the post-start observation for over 90 s.
        bool reconnect = mode == "reconnect" && client.Status.Phase == UpdatePhase.Checking;
        await Advance(() => {
            if (!reconnect && mode is not ("replace" or "granted")) StartHost();
            client.Jobs.Lookup(key);
        }, captureTimeoutMs: reconnect ? 150000 : 30000);
    }

    internal void Resume(InstallCheckpoint saved, LinkLogin login) =>
        worker = saved.Download != null ? RestoreTransfer(saved, login) : Recover(saved, login);

    private async Task Recover(InstallCheckpoint saved, LinkLogin login)
    {
        var key = saved.Key;
        try
        {
            var result = await Task.Run(() => {
                // Validate the signed, lookup-only ticket against the registration and job
                // before opening a pipe. A restart never needs the original package files.
                var client = InstallServiceClient.Recover(Launcher(login, true), key,
                    File.ReadAllBytes(Ticket(key)), saved.Seq);
                StartHost();
                client.Jobs.Lookup(key);
                return (client, count: CountStarts(saved.Step));
            });
            bool Current() => !stop.IsCancellationRequested && !login.Ended.IsCancellationRequested &&
                checkpoint?.Key == key && checkpoint.Seq == saved.Seq &&
                (Key == null || (Key == key && State(key)?.Seq == saved.Seq));
            if (!Current() || result.client.Status.Seq <= saved.Seq) return;
            var next = saved with { Seq = result.client.Status.Seq };
            await Task.Run(() => next.Save(root));
            if (!Current()) return;
            checkpoint = next;
            clients[key] = result.client;
            starts[key] = result.count;
            Key = key;
        }
        catch (Exception error) when (InvalidRecord(error)) { Blocked = true; }
    }

    internal void End()
    {
        stop.Cancel();
        if (Key != null) clients[Key].Jobs.EndSession(Key);
    }

    internal async Task Close()
    {
        try { await worker; }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        finally
        {
            activity.Dispose();
            receiving?.Dispose();
            issuer?.Dispose();
            captured.Dispose();
            stop.Dispose();
            await Task.Run(StopHost);
        }
    }
}
#endif
