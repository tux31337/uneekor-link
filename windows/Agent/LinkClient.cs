using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.WebSockets;
using System.Text.Json;

namespace UneekorLauncher.Link;

internal sealed record LauncherControl(bool allow_launch, bool installed, Guid? instance,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    Guid? software_revision = null,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    bool game_start = false,
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
    bool game_stop = false);

internal sealed class LinkClient(LauncherTarget launcher)
{
    internal volatile bool IsConnected;

    // Older servers omit the header. Re-evaluate it on every connection, including a downgrade.
    internal static int Protocol(IEnumerable<string>? values) =>
        values?.Contains("8") == true ? 8 :
        values?.Contains("7") == true ? 7 :
        values?.Contains("6") == true ? 6 :
        values?.Contains("5") == true ? 5 : 4;

    public async Task RunAsync(Uri origin, HttpMessageInvoker http, string deviceToken, string directory, CancellationToken stop, Guid? device = null)
    {
        var endpoint = new UriBuilder(new Uri(origin, "v1/agent")) { Scheme = "wss" }.Uri;
        Directory.CreateDirectory(directory);
        using var journal = new Journal(directory);
        int backoff = 1;
        while (!stop.IsCancellationRequested)
        {
            using var ws = new ClientWebSocket();
            ws.Options.CollectHttpResponseDetails = true;
            ws.Options.SetRequestHeader("Link-Protocol", "6");
            ws.Options.SetRequestHeader("Link-Game-Start", "7");
            ws.Options.SetRequestHeader("Link-Game-Stop", "8");
            ws.Options.SetRequestHeader("Link-Policy-Notifications", "1");
            ws.Options.SetRequestHeader("Link-Game-Download", "1");
            ws.Options.SetRequestHeader("Link-Product-Catalog", "1");
            ws.Options.SetRequestHeader("Link-Download-Details", "1");
            ws.Options.SetRequestHeader("Link-Download-Queue", "1");
            if (device != null)
            {
                ws.Options.SetRequestHeader("Link-Management", "1");
                ws.Options.SetRequestHeader("Link-Game-Control", "1");
            }
            if (ViewSetup) ws.Options.SetRequestHeader("Link-View-Setup", "1");
#if LINK_GAME_SERVICE || MANAGED_GAME_INSTALL
            ws.Options.SetRequestHeader("Link-GameDay-Setup", "1");
            ws.Options.SetRequestHeader("Link-Refine-Setup", "1");
            ws.Options.SetRequestHeader("Link-Aimy-Setup", "1");
            ws.Options.SetRequestHeader("Link-Aimy-Update", "1");
#endif
            if (RefineUpdates) ws.Options.SetRequestHeader("Link-Refine-Update", "1");
#if GAME_UPDATE_TRIAL
            ws.Options.SetRequestHeader("Link-Game-Update-Trial", "2");
            if (origin.IsLoopback && Environment.GetEnvironmentVariable("LINK_TEST_LAUNCHER_INSTALL") == "1")
                ws.Options.SetRequestHeader("Link-Launcher-Install", "1");
#endif
            ws.Options.SetRequestHeader("Authorization", "Bearer " + deviceToken);
            var lifetime = Stopwatch.StartNew();
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                await ws.ConnectAsync(endpoint, http, timeout.Token);
                var header = ws.HttpResponseHeaders?.TryGetValue("Link-Protocol", out var values) == true ? values : null;
                var management = ws.HttpResponseHeaders?.TryGetValue("Link-Management", out var support) == true &&
                    support.SequenceEqual(new[] { "1" }) && Protocol(header) >= 6;
                var games = management && Protocol(header) == 8 &&
                    ws.HttpResponseHeaders?.TryGetValue("Link-Game-Control", out var gamesHeader) == true &&
                    gamesHeader.SequenceEqual(new[] { "1" });
                await SessionAsync(ws, journal, Protocol(header), stop, management ? device : null, games);
            }
            catch (WebSocketException) when (ws.HttpStatusCode == HttpStatusCode.Unauthorized)
            {
                throw new HttpRequestException("Registration rejected", null, HttpStatusCode.Unauthorized);
            }
            catch (Exception e) when (e is WebSocketException or HttpRequestException or OperationCanceledException)
            {
                if (stop.IsCancellationRequested) return;
                Serilog.Log.Debug("[Link] Reconnecting");
            }
            finally { IsConnected = false; }
            ws.Abort();
            if (lifetime.Elapsed.TotalSeconds >= 20) backoff = 1;
            await Task.Delay(TimeSpan.FromSeconds(backoff), stop);
            backoff = Math.Min(20, backoff * 2);
        }
    }

    private static async Task<JsonElement> ReceiveAsync(ClientWebSocket ws, CancellationToken stop)
    {
        var buffer = new byte[4096];
        int offset = 0;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        while (offset < buffer.Length)
        {
            var part = await ws.ReceiveAsync(buffer.AsMemory(offset), timeout.Token);
            if (part.MessageType == WebSocketMessageType.Close) throw new WebSocketException();
            if (part.MessageType != WebSocketMessageType.Text) throw new InvalidDataException();
            offset += part.Count;
            if (part.EndOfMessage) return JsonSerializer.Deserialize<JsonElement>(buffer.AsSpan(0, offset));
        }
        throw new InvalidDataException("Oversized Link frame");
    }

    private async Task SessionAsync(ClientWebSocket ws, Journal journal, int version, CancellationToken login, Guid? device, bool games)
    {
        using var session = CancellationTokenSource.CreateLinkedTokenSource(login);
        var stop = session.Token;
        using var writer = new SemaphoreSlim(1, 1);
        async Task Send(object frame)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            await writer.WaitAsync(timeout.Token);
            try
            {
                await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(frame).AsMemory(),
                    WebSocketMessageType.Text, true, timeout.Token);
            }
            finally { writer.Release(); }
        }

        await Send(new { type = "hello", version, mode = "launcher" });
        IsConnected = true;
        // A slow command must not suspend monitoring. Retire all three loops on reconnect.
        var loops = new[] { CommandsAsync(ws, journal, version, Send, stop, device, games),
            WatchMonitorAsync(Send, stop), WatchWindowAsync(version, Send, stop, device, games) };
        await Task.WhenAny(loops);
        session.Cancel();
        await Task.WhenAll(loops);
    }

    private async Task WatchMonitorAsync(Func<object, Task> send, CancellationToken stop)
    {
        // WPF owns sensor identity and selection. Only a state crosses the local pipe.
        string? previous = null;
        long lastSent = 0;
        var renewal = new Stopwatch();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        do
        {
            var result = await launcher.Sample(LinkAction.DeviceStatus, stop);
            stop.ThrowIfCancellationRequested();
            if (result.kind == "start_deadline_elapsed" ||
                previous == result.kind && renewal.Elapsed < TimeSpan.FromSeconds(10)) continue;
            var state = result.kind switch
            {
                "device_not_configured" => "not_configured",
                "device_connected" => "connected",
                "device_disconnected" => "disconnected",
                "device_reachable" => "reachable",
                "device_unreachable" => "unreachable",
                _ => "unknown"
            };
            var observed_at_ms = Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), lastSent + 1);
            await send(new { type = "monitor_status", state, observed_at_ms });
            previous = result.kind;
            lastSent = observed_at_ms;
            renewal.Restart();
        } while (await timer.WaitForNextTickAsync(stop));
    }

#if LINK_GAME_SERVICE || MANAGED_GAME_INSTALL
    // Negotiate installation capabilities on connect. WPF publishes each offer
    // only while the registered service is ready, including after first consent.
    private static bool ViewSetup => true;
    private static bool RefineUpdates => true;
#else
    private static bool ViewSetup => ViewSetupConsent.Enabled;
#if LINK_INTERNAL_DEMO
    private static bool RefineUpdates => ViewSetupConsent.Enabled;
#else
    private static bool RefineUpdates => Environment.GetEnvironmentVariable("UNEEKOR_LINK_REFINE_UPDATE") == "1";
#endif
#endif

    private async Task WatchWindowAsync(int version, Func<object, Task> send, CancellationToken stop, Guid? device, bool games)
    {
        string? previous = null;
        LauncherControl? previousControl = null;
        string? lastContext = null;
        Guid[] lastJobs = [];
        long lastSent = 0;
        var renewal = new Stopwatch();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        do
        {
            var result = await launcher.Sample(LinkAction.LauncherStatus, stop, watchSoftware: version >= 6, device: device);
            stop.ThrowIfCancellationRequested();
            // Never include the native login in launcher_status, command results or the journal.
            if (device != null)
            {
                JsonElement? context = result.management?.GetProperty("context");
                // Older agents only forward context. Never send the new field to a legacy server.
                if (games && result.management is { } sample && context is { } current &&
                    sample.TryGetProperty("game_control", out var supported) && supported.ValueKind == JsonValueKind.True)
                    context = JsonSerializer.SerializeToElement(new {
                        instance = current.GetProperty("instance"), login = current.GetProperty("login"),
                        account_tag = current.GetProperty("account_tag"), game_control = true
                    });
                Guid? job = result.management?.GetProperty("job").Deserialize<Guid?>();
                Guid[] jobs = result.management is { } m && m.TryGetProperty("jobs", out var list)
                    && list.ValueKind == JsonValueKind.Array && list.GetArrayLength() <= 5
                    ? list.Deserialize<Guid[]>()! : job.HasValue ? [job.Value] : [];
                // Use one legacy renewal per job. Do not renew a newly sampled ID
                // until its acceptance has had a polling interval to reach SQLite.
                if (lastContext != context?.GetRawText() || (jobs.Length == 0 && lastJobs.Length != 0))
                    await send(new { type = "management_context", context, job = (Guid?)null });
                else
                    foreach (var id in jobs.Intersect(lastJobs))
                        await send(new { type = "management_context", context, job = id });
                lastContext = context?.GetRawText();
                lastJobs = jobs;
            }
            bool pollInstall = RefineUpdates || ViewSetup;
#if GAME_UPDATE_TRIAL
            pollInstall |= Environment.GetEnvironmentVariable("LINK_TEST_LAUNCHER_INSTALL") == "1";
#endif
            if (version >= 6 && result.instance.HasValue && pollInstall)
            {
                var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", instance = result.instance,
                    expires_at_ms = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 3500 });
                if (await launcher.GameDownload(poll, stop) is JsonElement install &&
                    install.TryGetProperty("target", out var check) && check.ValueKind == JsonValueKind.Object)
                    await send(new { type = "game_install_check", target = check });
            }
#if GAME_UPDATE_TRIAL
            // A phone can disconnect after Start. Fetch the one-shot check independently of GETs.
            if (version >= 6 && result.instance.HasValue &&
                Environment.GetEnvironmentVariable("LINK_TEST_INSTALL_TRIAL") != null)
            {
                var poll = JsonSerializer.SerializeToElement(new { type = "game_update_trial_poll",
                    expires_at_ms = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 3500 });
                if (await launcher.GameTrial(poll, stop) is JsonElement reply &&
                    reply.TryGetProperty("target", out var target) && target.ValueKind == JsonValueKind.Object)
                    await send(new { type = "game_update_trial_check", target });
            }
#endif
            var state = result.kind switch
            {
                "window_normal" => "normal",
                "window_minimized" => "minimized",
                "window_maximized" => "maximized",
                "window_tray" => "tray",
                "launcher_stopped" when version >= 5 => "stopped",
                _ => "unknown"
            };
            var control = version >= 5 ? launcher.Control(result.instance) with {
                software_revision = version >= 6 ? result.software_revision : null,
                game_start = version >= 7 && result.game_start && result.software_revision.HasValue && result.instance.HasValue,
                game_stop = version >= 8 && result.game_stop && result.game_start && result.software_revision.HasValue && result.instance.HasValue
            } : null;
            if (previous == state && previousControl == control && renewal.Elapsed < TimeSpan.FromSeconds(10)) continue;
            var observed_at_ms = Math.Max(result.observed_at_ms ?? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), lastSent + 1);
            if (control == null) await send(new { type = "launcher_status", state, observed_at_ms });
            else await send(new { type = "launcher_status", state, observed_at_ms, control });
            previousControl = control;
            previous = state;
            lastSent = observed_at_ms;
            renewal.Restart();
        } while (await timer.WaitForNextTickAsync(stop));
    }

    private async Task CommandsAsync(ClientWebSocket ws, Journal journal, int version,
        Func<object, Task> Send, CancellationToken stop, Guid? device, bool games)
    {
        Task Report(Guid id, WindowResult result)
        {
            // A downgraded peer cannot decode newer results. Keep them pending for a compatible connection.
            if (result.game_stop)
            {
                if (version < 8) return Task.CompletedTask;
                result = result with { game_stop = false };
            }
            if (result.game_start)
            {
                if (version < 7) return Task.CompletedTask;
                result = result with { game_start = false };
            }
            if (version < 6 && result.kind == "software_checked") return Task.CompletedTask;
            if (version == 4)
            {
                if (result.kind is "launcher_exited" or "launcher_already_stopped" or "launcher_exit_unconfirmed")
                    return Task.CompletedTask;
                if (result.kind is "launch_disabled" or "launcher_not_installed" or "update_in_progress")
                    result = new("occupancy_unknown");
                if (result.kind == "launcher_stopped") result = new("window_state_unconfirmed");
            }
            if (version >= 8 && result.kind == "software_checked" && result.occupancy is { } occupancy)
                return Send(new { type = "finished", command_id = id, result = result with { occupancy = null }, occupancy });
            return Send(new { type = "finished", command_id = id, result = result with { occupancy = null } });
        }
        foreach (var (id, result) in journal.Unconfirmed()) await Report(id, result);

        long lastNotification = 0;
        async Task<JsonElement> NextCommand()
        {
            while (true)
            {
                var message = await ReceiveAsync(ws, stop);
                var type = message.GetProperty("type").GetString();
                if (type == "heartbeat_ack") continue;
                if (type != "policy_changed") return message;
                if (message.TryGetProperty("revision", out var value) && value.ValueKind == JsonValueKind.Number &&
                    value.TryGetInt64(out var revision) && revision > lastNotification)
                {
                    lastNotification = revision;
                    UpdateSignals.NotifyWatcher();
                }
            }
        }

        (Guid Id, LinkAction Action, Guid? Instance, SoftwareRequest? Software, JsonElement? Management)? offered = null;
        var elapsed = new Stopwatch();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(20));
        var tick = timer.WaitForNextTickAsync(stop).AsTask();
        var receive = NextCommand();
        while (true)
        {
            while (await Task.WhenAny(tick, receive) == tick)
            {
                await tick;
                await Send(new { type = "heartbeat" });
                tick = timer.WaitForNextTickAsync(stop).AsTask();
            }
            var frame = await receive;
            // Keep consuming notifications during a long WPF observation, with one socket reader.
            receive = NextCommand();
            var type = frame.GetProperty("type").GetString();
            if (type == "game_download" && version >= 6)
            {
                var result = await launcher.GameDownload(frame, stop);
                await Send(new { type = "game_download_reply", call_id = frame.GetProperty("call_id"), result });
                continue;
            }
            if ((type == "game_install_decision" || type == "management_renewal") && version >= 6)
            {
                await launcher.GameDownload(frame, stop);
                continue;
            }
#if GAME_UPDATE_TRIAL
            if (type == "game_update_trial_decision" && version >= 6)
            {
                await launcher.GameTrial(frame, stop);
                continue;
            }
            if (type == "game_update_trial" && version >= 6)
            {
                var result = await launcher.GameTrial(frame, stop);
                await Send(new { type = "game_update_trial_reply", call_id = frame.GetProperty("call_id"), result });
                continue;
            }
#endif
            Guid command_id = frame.GetProperty("command_id").GetGuid();
            switch (type)
            {
                case "offer":
                    var action = frame.GetProperty("action").GetString() switch
                    {
                        "launcher.open" => LinkAction.Open,
                        "launcher.minimize" => LinkAction.Minimize,
                        "launcher.maximize" => LinkAction.Maximize,
                        "launcher.status" => LinkAction.LauncherStatus,
                        "launcher.exit" when version >= 5 => LinkAction.Exit,
                        "software.status" when version >= 6 => LinkAction.SoftwareStatus,
                        "gameday.start" when version >= 7 => LinkAction.GamedayStart,
                        "view.start" when version >= 7 => LinkAction.ViewStart,
                        "refine_plus.start" when version >= 7 => LinkAction.RefinePlusStart,
                        "aimy.start" when version >= 7 => LinkAction.AimyStart,
                        "gameday.stop" when version >= 8 => LinkAction.GamedayStop,
                        "view.stop" when version >= 8 => LinkAction.ViewStop,
                        "refine_plus.stop" when version >= 8 => LinkAction.RefinePlusStop,
                        "aimy.stop" when version >= 8 => LinkAction.AimyStop,
                        "device.status" => LinkAction.DeviceStatus,
                        _ => throw new InvalidDataException("Unsupported Link action")
                    };
                    SoftwareRequest? software = null;
                    var game = version >= 7 && action.Product() != null;
                    Guid? target = null;
                    if (action == LinkAction.SoftwareStatus || game)
                    {
                        var query = frame.GetProperty("software");
                        if (game) target = query.GetProperty("instance").GetGuid();
                        GameControlPermit? shared = null;
                        if (query.TryGetProperty("game_control", out var proof))
                        {
                            shared = proof.Deserialize<GameControlPermit>();
                            if (!games || shared is not { version: 1 } || shared.device_id != device ||
                                shared.grant_id == Guid.Empty || shared.action != frame.GetProperty("action").GetString() ||
                                (game && shared.instance != target))
                                throw new WebSocketException("Invalid game permit");
                        }
                        software = new(command_id, query.GetProperty("revision").GetGuid(),
                            query.GetProperty("requester_tag").GetString() ?? throw new InvalidDataException(), version >= 8, shared);
                    }
                    if (action == LinkAction.Exit && frame.TryGetProperty("exit_instance", out var instance))
                        target = instance.GetGuid();
                    JsonElement? permit = frame.TryGetProperty("management", out var grant) ? grant : null;
                    if (permit is { } authorization && (software != null || authorization.GetProperty("version").GetInt32() != 1 ||
                        authorization.GetProperty("device_id").GetGuid() != device))
                        throw new WebSocketException("Invalid management permit");
                    offered = (command_id, action, target, software, permit);
                    elapsed.Restart();
                    await Send(new { type = "received", command_id });
                    break;
                case "start" when offered is { } accepted && accepted.Id == command_id:
                    offered = null;
                    long deadline = frame.GetProperty("start_by_ms").GetInt64();
                    long remaining = frame.GetProperty("remaining_ms").GetInt64();
                    bool CanStart() => !stop.IsCancellationRequested && elapsed.ElapsedMilliseconds < remaining
                        && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() < deadline;
                    var isStop = accepted.Action.IsStop();
                    var isStart = accepted.Action.Product() != null && !isStop;
                    var result = journal.Begin(command_id, isStart, isStop);
                    if (result is null)
                    {
                        result = new("start_deadline_elapsed");
                        if (CanStart())
                        {
                            await Send(new { type = "started", command_id });
                            if (CanStart())
                            {
                                var until = Environment.TickCount64 + Math.Min(remaining - elapsed.ElapsedMilliseconds,
                                    deadline - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                                var execution = launcher.Execute(accepted.Action, accepted.Instance, accepted.Software, until, stop, accepted.Management);
                                // A single WPF pipe can stay occupied for the whole game observation.
                                while (await Task.WhenAny(execution, tick) == tick)
                                {
                                    await tick;
                                    await Send(new { type = "heartbeat" });
                                    tick = timer.WaitForNextTickAsync(stop).AsTask();
                                }
                                result = await execution;
                            }
                        }
                        journal.Save(command_id, result with { game_start = isStart, game_stop = isStop });
                    }
                    await Report(command_id, result);
                    break;
                case "result_ack":
                    journal.Acknowledge(command_id);
                    break;
                default:
                    throw new InvalidDataException("Unexpected Link frame");
            }
        }
    }
}
