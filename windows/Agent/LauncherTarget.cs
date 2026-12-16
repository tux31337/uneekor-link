using System.Diagnostics;
using System.IO;

namespace UneekorLauncher.Link;

internal sealed class LauncherTarget(AgentPipe pipe, bool allowLaunch)
{
    internal LinkClient Client()
    {
        var monitor = new MonitorSource(async (_, stop) =>
        {
            var result = await Sample(LinkAction.DeviceStatus, stop);
            return new MonitorEvidence(0, null, result.kind);
        }, (_, _, _) => Task.FromResult<bool?>(null));
        return new LinkClient((action, _, stop) => Sample(action, stop), monitor) { Forward = Execute };
    }

    private async Task<WindowResult> Sample(LinkAction action, CancellationToken stop)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(4000);
        try
        {
            return await pipe.Call<WindowRequest, WindowResult>(new(action, Environment.TickCount64 + 4000, true), timeout.Token);
        }
        catch (Exception) when (!stop.IsCancellationRequested)
        {
            return new(action == LinkAction.DeviceStatus ? "device_status_unknown" : "window_state_unconfirmed");
        }
    }

    private static bool Running(string name)
    {
        using var current = Process.GetCurrentProcess();
        var processes = Process.GetProcessesByName(name);
        try { return processes.Any(p => p.SessionId == current.SessionId && !p.HasExited); }
        finally { foreach (var p in processes) p.Dispose(); }
    }

    private static readonly string[] Games = {
        "G3_Main", "G3_Main-Win64-Shipping", "Gameday_G", "Gameday_G-Win64-Shipping", "Uneekor_Range",
        "VIEW", "REFINE_Run", "REFINE+_Run", "QED_Ignite", "QED_Ignite_SO", "GSPro", "E6Connect"
    };

    private async Task<WindowResult> Execute(LinkAction action, long deadline, CancellationToken stop)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(42));
        var token = timeout.Token;
        var request = new WindowRequest(action, deadline, false);
        try
        {
            try { return await pipe.Call<WindowRequest, WindowResult>(request, token); }
            catch (TimeoutException)
            {
                // Connect timeout precedes the write. Never resend after an ambiguous pipe failure.
                if (action != LinkAction.Open)
                    return new(action == LinkAction.DeviceStatus ? "device_status_unknown" : "window_state_unconfirmed");
            }
            if (!allowLaunch || !File.Exists(pipe.Launcher)) return new("occupancy_unknown");
            if (!Running("UneekorLauncher"))
            {
                if (Games.Any(Running)) return new("simulator_busy");
                var locked = WindowsSession.Locked();
                if (locked != false) return new(locked == true ? "session_locked" : "occupancy_unknown");
                token.ThrowIfCancellationRequested();
                if (Environment.TickCount64 >= deadline) return new("start_deadline_elapsed");
                // Both the executable and working directory are fixed by local setup, never by a command.
                using var process = Process.Start(new ProcessStartInfo(pipe.Launcher) {
                    WorkingDirectory = Path.GetDirectoryName(pipe.Launcher)!, UseShellExecute = false
                });
                if (process == null) return new("interrupted");
            }
            while (Environment.TickCount64 < deadline)
            {
                try { return await pipe.Call<WindowRequest, WindowResult>(request, token); }
                catch (TimeoutException) { await Task.Delay(150, token); }
            }
            return new("interrupted");
        }
        catch (Exception) when (!stop.IsCancellationRequested) { return new("interrupted"); }
    }
}
