using System.Diagnostics;
using System.IO;

namespace UneekorLauncher.Link;

internal sealed class LauncherTarget(AgentPipe pipe, bool allowLaunch)
{
    // WPF serves one window request at a time. A sensor sample can take longer
    // than the pipe's connect timeout, even when the launcher is healthy.
    private readonly SemaphoreSlim windowPipe = new(1, 1);

    internal async Task<object> GameDownload(System.Text.Json.JsonElement frame, CancellationToken stop)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(3500);
        var unavailable = new { error = "unavailable" };
        try
        {
            var expires = frame.GetProperty("expires_at_ms").GetInt64();
            var remaining = expires - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (remaining <= 0) return unavailable;
            var envelope = frame.TryGetProperty("target", out var target) ? target : frame;
            var request = new WindowRequest(LinkAction.GameDownload, Environment.TickCount64 + Math.Min(3500, remaining),
                false, envelope.GetProperty("instance").GetGuid(), Download: frame);
            var reply = await CallWindow(request, timeout.Token);
            if (reply.kind == "game_download" && reply.download is { } result) return result;
            return new { error = "unsupported_action" };
        }
        catch (Exception) when (!stop.IsCancellationRequested) { return unavailable; }
    }

#if GAME_UPDATE_TRIAL
    internal async Task<object> GameTrial(System.Text.Json.JsonElement frame, CancellationToken stop)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(3500);
        var unavailable = new { error = "unavailable" };
        try
        {
            await windowPipe.WaitAsync(timeout.Token);
            try
            {
                if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= frame.GetProperty("expires_at_ms").GetInt64())
                    return unavailable;
                // A legacy .window receiver must reject this envelope, never default it to Open.
                var request = new { Action = -1, Trial = frame };
                var reply = await pipe.Call<object, System.Text.Json.JsonElement>(request, timeout.Token);
                return reply.TryGetProperty("job", out _) || reply.TryGetProperty("error", out _) ||
                    reply.TryGetProperty("target", out _) ? reply : unavailable;
            }
            finally { windowPipe.Release(); }
        }
        catch (Exception) when (!stop.IsCancellationRequested) { return unavailable; }
    }
#endif

    // A missing pipe can mean the launcher is starting or draining its connections.
    // An inaccessible process must never count as a confirmed absence.
    private bool? Running()
    {
        try
        {
            using var current = Process.GetCurrentProcess();
            var candidates = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(pipe.Launcher));
            try
            {
                foreach (var process in candidates)
                {
                    if (process.SessionId != current.SessionId || process.HasExited) continue;
                    var path = process.MainModule?.FileName;
                    if (path == null) return null;
                    if (string.Equals(path, pipe.Launcher, StringComparison.OrdinalIgnoreCase)) return true;
                }
                return false;
            }
            finally { foreach (var process in candidates) process.Dispose(); }
        }
        catch (Exception) { return null; }
    }

    private static WindowResult Observed(string kind) => new(kind, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());

    private static async Task<WindowResult> ObserveExit(Process peer, WindowResult reply, CancellationToken stop)
    {
        if (reply.kind != "exit_accepted")
            return reply.kind is "session_locked" or "simulator_busy" or "occupancy_unknown" or "update_in_progress" or "start_deadline_elapsed"
                ? new(reply.kind) : new("launcher_exit_unconfirmed");
        await peer.WaitForExitAsync(stop);
        return peer.ExitCode == 0 ? Observed("launcher_exited") : new("launcher_exit_unconfirmed");
    }

    private async Task<WindowResult> CallWindow(WindowRequest request, CancellationToken stop)
    {
        await windowPipe.WaitAsync(stop);
        try
        {
            if (Environment.TickCount64 >= request.Deadline) return new("start_deadline_elapsed");
            if (request.Action == LinkAction.Exit)
            {
                if (Running() == false) return Observed("launcher_already_stopped");
                if (request.Instance == null) return new("launcher_exit_unconfirmed");
                return await pipe.Call<WindowRequest, WindowResult>(request, stop, ObserveExit);
            }
            return await pipe.Call<WindowRequest, WindowResult>(request, stop);
        }
        finally { windowPipe.Release(); }
    }

    private bool CanLaunch(bool verifyFiles) =>
#if LINK_GAME_SERVICE
        allowLaunch && GameAgent.CanLaunch(verifyFiles);
#else
        allowLaunch;
#endif

    internal LauncherControl Control(Guid? instance) => new(CanLaunch(false), File.Exists(pipe.Launcher), instance);

    internal async Task<WindowResult> Sample(LinkAction action, CancellationToken stop, bool watchSoftware = false, Guid? device = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        // Allow a pending license read (8 s) to release the single WPF pipe first.
        int budget = watchSoftware || action == LinkAction.DeviceStatus ? 12000 : 4000;
        timeout.CancelAfter(budget);
        try
        {
            return await CallWindow(new(action, Environment.TickCount64 + budget, true, WatchSoftware: watchSoftware, ManagementDevice: device), timeout.Token);
        }
        catch (Exception e) when (stop.IsCancellationRequested && e is TimeoutException or IOException)
        {
            // A pending pipe connect can time out just as the Agent or command session shuts down.
            throw new OperationCanceledException("Launcher sampling canceled", e, stop);
        }
        catch (Exception) when (!stop.IsCancellationRequested)
        {
            if (action == LinkAction.LauncherStatus && Running() == false) return Observed("launcher_stopped");
            return new(action == LinkAction.DeviceStatus ? "device_status_unknown" : "window_state_unconfirmed");
        }
    }

    internal async Task<WindowResult> Execute(LinkAction action, Guid? instance, SoftwareRequest? software, long deadline, CancellationToken stop, System.Text.Json.JsonElement? management = null)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var product = action.Product();
        timeout.CancelAfter(TimeSpan.FromSeconds(product == null ? 42 : 88));
        var token = timeout.Token;
        if (software?.GameControl is { } shared && (management != null ||
            (product != null && instance != shared.instance) || !software.IncludeOccupancy))
            return new("conditions_changed");
        var request = new WindowRequest(action, deadline, false, instance, software, Management: management);
        try
        {
            if (product != null)
            {
                // A missing or ambiguous WPF reply must never trigger a second start or cold launch.
                if (software == null || !instance.HasValue) return new("conditions_changed");
                var reply = await CallWindow(request with { ObserveBy = Environment.TickCount64 + 85_000 }, token);
                if (action.IsStop()) return reply.kind switch
                {
                    "game_stopped" when reply.observed_at_ms is > 0 => new(reply.kind, reply.observed_at_ms),
                    "conditions_changed" or "session_locked" or "stop_failed" or "simulator_busy"
                        or "occupancy_unknown" or "start_deadline_elapsed" => new(reply.kind),
                    _ => new("stop_unconfirmed")
                };
                if (reply.kind == product + "_running" || reply.kind == product + "_already_running")
                    return reply.observed_at_ms is > 0 ? new(reply.kind, reply.observed_at_ms) : new("start_unconfirmed");
                return reply.kind switch
                {
                    "start_blocked" when reply.reason != null => new("start_blocked", reason: reply.reason),
                    "start_deadline_elapsed" or "conditions_changed" or "start_failed" or "session_locked"
                        or "simulator_busy" or "occupancy_unknown" or "interrupted" => new(reply.kind),
                    _ => new("start_unconfirmed")
                };
            }
            // A read must never enter the launch/retry path, even if the PC has allowLaunch set.
            if (action == LinkAction.SoftwareStatus)
            {
                if (software == null) return new("interrupted");
                var reply = await CallWindow(request, token);
                return reply is { kind: "software_checked", observed_at_ms: > 0, products.Length: 4 }
                    ? new(reply.kind, reply.observed_at_ms, products: reply.products, occupancy: software.IncludeOccupancy ? reply.occupancy : null)
                    : new(reply.kind == "start_deadline_elapsed" ? reply.kind : "interrupted");
            }
            var started = false;
            while (Environment.TickCount64 < deadline)
            {
                if (started && management is { } cold)
                {
                    // The pipe can be ready before WebView2 has restored the login.
                    // Only repeat a read. Never retry an Open after sending it to WPF.
                    var sample = await Sample(LinkAction.LauncherStatus, token,
                        device: cold.GetProperty("device_id").GetGuid());
                    var account = sample.management?.GetProperty("context").GetProperty("account_tag").GetString();
                    if (account == null)
                    {
                        await Task.Delay(250, token);
                        continue;
                    }
                    if (account != cold.GetProperty("account_tag").GetString()) return new("interrupted");
                }
                try { return await CallWindow(request, token); }
                catch (TimeoutException)
                {
                    // Connect timeout precedes the write. Never resend after an ambiguous pipe failure.
                    if (action == LinkAction.Exit) return new("launcher_exit_unconfirmed");
                    if (action == LinkAction.LauncherStatus && Running() == false) return Observed("launcher_stopped");
                    if (action != LinkAction.Open)
                        return new(action == LinkAction.DeviceStatus ? "device_status_unknown" : "window_state_unconfirmed");
                }
                if (started)
                {
                    await Task.Delay(150, token);
                    continue;
                }
                if (Running() != false) return new("occupancy_unknown");
                // A live window permit cannot be reused to launch a replacement process.
                if (management is { } permit && permit.GetProperty("instance").ValueKind != System.Text.Json.JsonValueKind.Null)
                    return new("interrupted");
#if LINK_GAME_SERVICE
                if (management == null) return new("launch_disabled");
#endif
                if (!CanLaunch(true)) return new("launch_disabled");
                if (!File.Exists(pipe.Launcher)) return new("launcher_not_installed");
                // A second installation can forward startup to the singleton in a different directory.
                if (WindowsSession.Running(Path.GetFileNameWithoutExtension(pipe.Launcher))) return new("occupancy_unknown");
                var busy = WindowsSession.SimulatorRunning();
                if (busy != false) return new(busy == true ? "simulator_busy" : "occupancy_unknown");
                var locked = WindowsSession.Locked();
                if (locked != false) return new(locked == true ? "session_locked" : "occupancy_unknown");
                token.ThrowIfCancellationRequested();
                if (Environment.TickCount64 >= deadline) return new("start_deadline_elapsed");
                // Both the executable and working directory are fixed by local setup, never by a command.
                using var process = Process.Start(new ProcessStartInfo(pipe.Launcher) {
                    WorkingDirectory = Path.GetDirectoryName(pipe.Launcher)!, UseShellExecute = false
                });
                if (process == null) return new("interrupted");
                started = true;
            }
            return new(started ? "interrupted" : "start_deadline_elapsed");
        }
        catch (Exception) when (!stop.IsCancellationRequested)
        {
            if (action.IsStop()) return new("stop_unconfirmed");
            if (product != null) return new("start_unconfirmed");
            if (action == LinkAction.Exit) return new("launcher_exit_unconfirmed");
            if (action == LinkAction.Open && !File.Exists(pipe.Launcher)) return new("launcher_not_installed");
            return new("interrupted");
        }
    }
}
