#if GAME_UPDATE_TRIAL
using System.Diagnostics;
using System.Text.Json;
using System.Windows.Threading;
using GameUpdateTrial;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Views;

internal sealed record GameRequest(string action, Guid request_key, string? job_id = null,
    long? seq = null, string scenario = "normal");

internal sealed record GameCall(Guid call_id, string device_id, Guid instance, string requester_tag,
    long expires_at_ms, GameRequest? request);

// Only the memory fixture advances on the dispatcher. The signed trial publishes worker snapshots.
internal sealed class GameTrial(MainWindow window, GamePage page) : IAsyncDisposable
{
#if LAUNCHER_DOWNLOADS
    // Only the QA process supplies a fixture entitlement. The product handler reads
    // its own signed-in account, installed version and release/update catalog.
    private readonly LinkCommandHandler handler = new(window, GameDayCache.Eligibility,
        System.IO.Path.Combine(AppContext.BaseDirectory,
            Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_EMPTY") == "1" ? "empty-gameday" : "gameday"),
        page.NotifyDownload, GameDayCache.Open(),
        GameDayCache.Reviewer(), LauncherInstallFixture.Factory(page));
#else
    private readonly LinkCommandHandler handler = new(window);
#endif
    private readonly Dictionary<Guid, (GameRequest Request, UpdateKey Key)> accepted = new();
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromMilliseconds(50) };
    private readonly CancellationTokenSource lifetime = new();
#if GAME_INSTALL_TRIAL
    private readonly InstallSession pc = new();
    internal int HostPid => pc.HostPid;
    internal object Permission => pc.Permission;
    internal void Captured() => pc.Captured();
    internal void ObserveLock() => pc.ObserveLock();
#else
    private readonly MemorySession pc = new();
#endif
    private string? device;
    private LinkLogin? owner;
    private Guid? instance;
    private UpdateStatus? sent;

    internal async Task Listen()
    {
#if LAUNCHER_DOWNLOADS
        if (Environment.GetEnvironmentVariable("LINK_TEST_ANDROID_DOWNLOAD") == "1" &&
            Environment.GetEnvironmentVariable("LINK_TEST_GAMEDAY_CACHE") != null)
            page.DownloadView = handler.HandleDownloadView;
        await GameDayCache.ReviewArchive(lifetime.Token);
#endif
        await pc.Open();
        window.Closed += Closed;
        timer.Tick += (_, _) => Tick();
        var stop = lifetime.Token;
        _ = Task.Run(async () =>
        {
            try { await AgentPipe.Load().Listen<JsonElement, object>(Dispatch, stop); }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        });
    }

    // Use the launcher's peer-checked .window pipe. Only monitoring and the dedicated
    // -1 envelope are accepted here, even if an ordinary command reaches this fixture.
    private async Task<object> Dispatch(JsonElement input, CancellationToken stop)
    {
        if (input.GetProperty("Action").GetInt32() == -1)
        {
            var frame = input.GetProperty("Trial");
#if GAME_INSTALL_TRIAL
            var type = frame.GetProperty("type").GetString();
            if (type is "game_update_trial_poll" or "game_update_trial_decision")
                return await window.Dispatcher.InvokeAsync(() => PermissionFrame(frame), DispatcherPriority.Normal, stop);
#endif
            var call = frame.Deserialize<GameCall>()!;
            return await window.Dispatcher.InvokeAsync(() => Handle(call), DispatcherPriority.Normal, stop);
        }
        var sample = input.Deserialize<WindowRequest>()!;
#if LAUNCHER_DOWNLOADS
        if (sample.Action == LinkAction.GameDownload)
        {
            var answer = await handler.Handle(sample, stop);
            // Show the actual install reply in the isolated WebView. Observing a
            // reply must never issue a second request or advance an installation.
            if (answer.download is { ValueKind: JsonValueKind.Object } reply &&
                reply.TryGetProperty("install_release", out _) && sample.Download is { } frame)
            {
                var call = frame.Deserialize<DownloadCall>()!;
                await window.Dispatcher.InvokeAsync(() => page.ObserveInstall(call, reply.GetProperty("job"),
                    frame.GetProperty("install_session").GetGuid()),
                    DispatcherPriority.Background, stop);
            }
            return answer;
        }
#endif
        if (!sample.Sample || sample.Action is not (LinkAction.LauncherStatus or LinkAction.DeviceStatus))
            return new WindowResult("interrupted");
        var result = await handler.Handle(sample, stop);
        if (result.instance is Guid id) await window.Dispatcher.InvokeAsync(() => instance = id);
        return result;
    }

#if GAME_INSTALL_TRIAL
    private object PermissionFrame(JsonElement frame)
    {
        var model = window.GetMainViewModel();
        if (owner == null || owner != model.RemoteLink.Login || owner.Ended.IsCancellationRequested ||
            owner.Uid != model.MainModel.AccountOwner?.Uid || !page.Ready ||
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= frame.GetProperty("expires_at_ms").GetInt64())
            return new { error = "unavailable" };
        if (frame.GetProperty("type").GetString() == "game_update_trial_poll")
            return new { target = pc.Poll() };
        var decision = frame.Deserialize<InstallDecision>()!;
        if (decision.target.instance == instance) pc.Decide(decision);
        return new { job = (object?)null };
    }
#endif

    private object Handle(GameCall call)
    {
        if (call.instance != instance || DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= call.expires_at_ms)
            return new { error = "unavailable" };
        var model = window.GetMainViewModel();
        var login = model.RemoteLink.Login;
        if (login.Uid == null || login.Ended.IsCancellationRequested || model.MainModel.AccountOwner?.Uid != login.Uid ||
            !new SoftwareRequest(call.call_id, Guid.Empty, call.requester_tag).Matches(login.Uid))
            return new { error = "account_mismatch" };
        if (!page.Ready || (owner != null && (device != call.device_id || owner != login)))
            return new { error = "unavailable" };
#if GAME_INSTALL_TRIAL
        if (pc.Blocked) return new { error = "state_changed" };
        if (pc.Pending is { } saved)
        {
            if (saved.Device != call.device_id || saved.Account != login.Uid)
                return new { error = "account_mismatch" };
            if (owner == null)
            {
                device = call.device_id;
                owner = login;
                accepted.Add(saved.Start, (new GameRequest("start", saved.Start), saved.Key));
                foreach (var control in saved.Controls ?? [])
                    accepted.Add(control.request_key, (control, saved.Key));
                foreach (var id in saved.Lookups)
                    accepted.Add(id, (new GameRequest("lookup", id, Guid.Parse(saved.Key.JobId).ToString()), saved.Key));
                timer.Start();
                pc.Resume(saved, login);
            }
            // Do not expose an idle job or accept a new start while the lookup is in flight.
            return new { error = "unavailable" };
        }
#endif
        if (call.request is not { } request) return new { job = Snapshot(pc.Key) };

        if (accepted.TryGetValue(request.request_key, out var previous))
        {
            if (previous.Request != request) return new { error = "request_key_conflict" };
            return new { job = Snapshot(previous.Key) };
        }
        if (accepted.Count >= 256) return new { error = "trial_full" };
        if (!pc.Accept(request, call, login) || pc.Key is not { } key)
            return new { error = "state_changed" };
        device = call.device_id;
        owner = login;
        timer.Start();
        accepted.Add(request.request_key, (request, key));
        Publish();
#if GAME_INSTALL_TRIAL
        if (request.action == "start") return new { job = Snapshot(key), check_install = true };
#endif
        return new { job = Snapshot(key) };
    }

#if !GAME_INSTALL_TRIAL
    private sealed class MemorySession
    {
        private readonly Stopwatch clock = new();
        private Trial? pc;
        internal UpdateKey? Key => pc?.Key;
        internal Task Open() => Task.CompletedTask;
        internal Task Close() => Task.CompletedTask;
        internal void Tick() => pc?.At(clock.ElapsedMilliseconds);
        internal void End() => pc?.Jobs.EndSession(pc.Key);
        internal UpdateStatus? State(UpdateKey key) => pc?.Jobs.Status(key);
        internal int Starts(UpdateKey key) => pc!.Service.StartsFor(key);

        internal bool Accept(GameRequest request, GameCall call, LinkLogin login)
        {
            if (!Enum.TryParse<Scenario>(request.scenario, true, out var scenario) || !Enum.IsDefined(scenario))
                return false;
            if (request.action == "start" && pc == null)
            {
                pc = new Trial(scenario, call.device_id, login.Uid!, call.instance.ToString());
                clock.Start();
                return true;
            }
            if (pc == null || request.job_id != pc.Key.JobId) return false;
            var before = pc.Status;
            switch (request.action)
            {
                case "pause" when request.seq is long seq: pc.Jobs.Pause(pc.Key, seq); break;
                case "resume" when request.seq == before.Seq: pc.Resume(); break;
                case "cancel": pc.Jobs.Cancel(pc.Key); break;
                case "retry": pc.Retry(scenario); break;
                case "lookup" when before.Phase == UpdatePhase.Unknown:
                    pc.Service.HideResult = false;
                    pc.Jobs.Lookup(pc.Key);
                    break;
                default: return false;
            }
            return pc.Status != before;
        }
    }
#endif

    private object? Snapshot(UpdateKey? key)
    {
        if (key == null || pc.State(key) is not { } state) return null;
        return Snapshot(key, state);
    }

    private object Snapshot(UpdateKey key, UpdateStatus state)
    {
        return new {
            job_id = Guid.Parse(state.JobId), release_id = state.ReleaseId, seq = state.Seq,
            phase = JsonNamingPolicy.SnakeCaseLower.ConvertName(state.Phase.ToString()), received = state.Received,
            total = state.Total, reason = state.Reason, version = state.Version, starts = pc.Starts(key)
        };
    }

    private void Tick()
    {
        if (owner!.Ended.IsCancellationRequested)
        {
            timer.Stop();
            pc.End();
            page.CloseSession();
            return;
        }
#if !GAME_INSTALL_TRIAL
        pc.Tick();
#endif
        Publish();
    }

    private void Publish()
    {
        if (pc.Key is not { } key || pc.State(key) is not { } state ||
            (sent?.JobId == state.JobId && sent.Seq >= state.Seq)) return;
        sent = state;
        page.Update(state, Snapshot(key, state));
    }

    private void Closed(object? sender, EventArgs e)
    {
        timer.Stop();
        pc.End();
        lifetime.Cancel();
    }

    public async ValueTask DisposeAsync()
    {
        window.Closed -= Closed;
        Closed(null, EventArgs.Empty);
        await pc.Close();
        lifetime.Dispose();
    }
}
#endif
