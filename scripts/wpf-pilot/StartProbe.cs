using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link;
using UneekorLauncher.Software;
using UneekorLauncher.Software.Availability;
using UneekorLauncher.Views;
using UneekorLauncher.WebViewModule.Module;
using static UneekorLauncher.WebViewModule.Protocol;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

// Compiled only in check_starts.py's disposable copy. No game, account, monitor or desktop calls.
internal static class StartProbe
{
    internal static int Cleanups, Backups, Minimizes, Watches;
    private static int creates, attempts, fallbacks, checks;
    private static bool fail, permitted, incomplete;
    private static string? target;
    private static Action? atExplorer;
    private static Func<Task>? preparing;
    internal static bool Started => attempts > 0 && !fail;

    internal static async Task<(MessageStatus, string, string)> Arguments(SoftwareStartOptions options)
    {
        if (preparing != null) await preparing();
        var local = options == SoftwareStartOptions.Local;
        if (options.RefreshCredentials != local || options.RequireCompleteArguments == local)
            throw new InvalidOperationException("Unexpected credential policy");
        return (incomplete ? MessageStatus.Error : MessageStatus.Ok, "", "fixture");
    }

    internal static (bool, int) Explorer()
    {
        creates++;
        atExplorer?.Invoke();
        return (true, 0);
    }

    internal static bool Create(string path, string args)
    {
        attempts++;
        target = Path.GetFileName(path);
        return !fail && args == "fixture";
    }

    internal static Process Fallback()
    {
        fallbacks++;
        throw new InvalidOperationException("Simulated fallback failure");
    }

    private static void Reset()
    {
        if (LauncherActivity.CheckExit(false) != null) throw new InvalidOperationException("Leaked reservation");
        fail = incomplete = false;
        permitted = true;
        creates = attempts = fallbacks = Cleanups = Backups = Minimizes = Watches = 0;
        atExplorer = null;
        preparing = null;
        target = null;
    }

    private static void Check(bool ok, string name)
    {
        if (!ok) throw new InvalidOperationException($"{name}: creates={creates} attempts={attempts} fallback={fallbacks} cleanup={Cleanups} minimize={Minimizes} watch={Watches}");
        checks++;
    }

    [STAThread]
    private static void Main(string[] args)
    {
        // Resolve AgentPipe.Config once inside the fixture. No installed profile participates.
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG", Path.GetFullPath("fixture-agent.json"));
        if (args is ["--install-play", "gameday" or "view" or "refine_plus", ..])
            CheckInstallPlay(args[1], args.Contains("--reconnect"), args.Contains("--sync")).GetAwaiter().GetResult();
        else if (args is ["--product-starts"]) CheckProductStarts().GetAwaiter().GetResult();
        else if (args is ["--session"]) MainWindow.CheckLinkLifetime();
        else CheckStarts().GetAwaiter().GetResult();
    }

    private sealed record Offer(string action, Guid command_id, Guid revision, string requester_tag);

    // The catalog host has checked its temporary installation and registration.
    // End at the same instrumented process boundary as a normal v7 launch.
    private static async Task CheckProductStarts()
    {
        int launches = 0;
        while (Console.ReadLine() is string line)
        {
            Reset();
            var offer = JsonSerializer.Deserialize<Offer>(line)!;
            var product = offer.action.Split('.')[0];
            var model = LinkSoftware.ModelFor(product);
            var request = new SoftwareRequest(offer.command_id, offer.revision, offer.requester_tag);
            Check(offer.action == product + ".start" && request.Matches("one"), "Expected Owner start");
            var window = new StartWindowProbe("one", request.Revision);
            var result = await window.Start(model, false, request);
            Check(result.kind == product + "_running" && creates == 1 && attempts == 1 && fallbacks == 0 &&
                target == Define.SoftwareFilename[model] && window.Notices == 1 && window.Remembered == 1,
                $"Catalog {product} => {result.kind} {result.reason}");
            launches++;
            Console.WriteLine(JsonSerializer.Serialize(new { result.kind }));
        }
        Check(launches == 12, "Expected 12 starts from the 25 initial catalog cases");
        Console.Error.WriteLine($"PASS {launches} catalog launches through WPF, one process and notice each");
    }

    // Only the disposable process receives these loopback offers, in order.
    private static async Task CheckInstallPlay(string product, bool reconnect, bool sync)
    {
        Reset();
        var model = LinkSoftware.ModelFor(product);
        SoftwareRequest Receive(string action)
        {
            var offer = JsonSerializer.Deserialize<Offer>(Console.ReadLine() ?? throw new EndOfStreamException())!;
            var request = new SoftwareRequest(offer.command_id, offer.revision, offer.requester_tag);
            Check(offer.action == action && request.Matches("one"), $"Expected fixture Owner {action}");
            return request;
        }

        StartWindowProbe Query(bool current)
        {
            var request = Receive("software.status");
            var window = new StartWindowProbe("one", request.Revision);
            var products = LinkSoftware.Project(window.EvaluateProducts(current, model), null, null);
            Console.WriteLine(JsonSerializer.Serialize(new { kind = "software_checked", products }));
            return window;
        }

        Query(false);
        if (sync) Query(false); // Recovery of the interrupted transfer must be read-only.
        Query(true); // The launcher revision can arrive before the job's final poll.
        var installed = Query(true);
        if (reconnect)
        {
            Check(Console.ReadLine() == null && creates == 0 && attempts == 0 && installed.Notices == 0,
                "Reconnected phone must not request a launch");
            return;
        }
        var result = await installed.Start(model, false, Receive(product + ".start"));
        Check(result.kind == product + "_running" && creates == 1 && attempts == 1 && fallbacks == 0 &&
            target == Define.SoftwareFilename[model] && installed.Notices == 1 && installed.Remembered == 1,
            $"Install and play => {result.kind} {result.reason}");
        Console.WriteLine(JsonSerializer.Serialize(new { result.kind }));
    }

    private static async Task CheckStarts()
    {
        const string key = "UNEEKOR_LINK_AGENT_CONFIG";
        var config = AgentPipe.Config;
        var products = new[] { Model.Gameday, Model.View, Model.RefinePlus, Model.Aimy };
        foreach (var model in products)
        foreach (var mode in new[] { "pc", "pc-failed", "link", "link-failed", "link-revoked", "pc-incomplete", "link-incomplete" })
        {
            Reset();
            bool link = mode.StartsWith("link");
            Environment.SetEnvironmentVariable(key, link ? config : null);
            if (AgentPipe.Enabled != link) throw new InvalidOperationException("Unexpected Agent mode");
            fail = mode.EndsWith("failed");
            incomplete = mode.EndsWith("incomplete");
            bool revoke = mode.EndsWith("revoked");
            if (revoke) preparing = () => { permitted = false; return Task.CompletedTask; };
            using var held = link ? LauncherActivity.BeginStart(model.ToString(), remote: true) : null;
            var (status, message) = link
                ? await Software.StartSoftware(null!, model, held!, () => permitted)
                : await Software.StartSoftware(null!, model);

            bool blocked = link && incomplete;
            var expected = revoke ? MessageStatus.Cancelled : fail || blocked ? MessageStatus.Error : MessageStatus.Ok;
            Check(status == expected && creates == (revoke || blocked ? 0 : 1) &&
                attempts == (!link && fail ? 5 : creates) && fallbacks == (!link && fail ? 1 : 0) &&
                (creates == 0 || target == Define.SoftwareFilename[model]) &&
                Cleanups == (!link && model is (Model.View or Model.Aimy) ? 1 : 0) &&
                Backups == (blocked ? 0 : 1) && Minimizes == (!link && !fail ? 1 : 0) &&
                Watches == (status == MessageStatus.Ok ? 1 : 0), $"{model} {mode} {status} {message}");
        }

        Environment.SetEnvironmentVariable(key, config);
        foreach (var model in products)
        {
            await Reservations(model);
            await StartRequests(model, legacy: false);
        }
        await StartRequests(Model.Gameday, legacy: true);
        await CheckGameDayStation();
        Reset();
        var paired = await Software.StartSoftware(null!, Model.RefinePlus, "View");
        Check(paired.status == MessageStatus.Ok && attempts == 2 && Cleanups == 1 && Minimizes == 2 &&
            target == Define.SoftwareFilename[Model.RefinePlus], "PC Refine+ with VIEW");
        Reset();
        using var unsupported = LauncherActivity.BeginStart(nameof(Model.Refine), remote: true);
        var rejected = await Software.StartSoftware(null!, Model.Refine, unsupported!, () => true);
        Check(rejected.status == MessageStatus.Cancelled && creates == 0, "unsupported product");
        Console.WriteLine($"Passed {checks} launch checks, including all 20 original cases.");
    }

    private static async Task CheckGameDayStation()
    {
        var ready = StartWindowProbe.ReadyStation;
        foreach (var (station, reason) in new (Readiness, string?)[]
        {
            (ready, null),
            (ready with { Connected = false }, "device_disconnected"),
            (ready with { Connected = null }, "check_failed"),
            (ready with { Registered = false }, "registration_required"),
            (ready with { Calibrated = false }, "calibration_required"),
            (ready with { DualDisplay = false }, "dual_display_required"),
            (ready with { DualDisplay = null }, "check_failed"),
            (ready with { Occupied = true }, "simulator_busy")
        })
        {
            Reset();
            var window = new StartWindowProbe { Station = station };
            SoftwareProduct GameDay(bool installed) => LinkSoftware.Project(window.EvaluateProducts(installed), null, null)
                .Single(row => row.product == "gameday");
            var before = GameDay(false);
            var after = GameDay(true);
            Check(before.reason == (station.Occupied == true ? "simulator_busy" : "not_installed") &&
                after.reason == reason && (after.state == "ready") == (reason == null), $"GameDay readiness {reason}");

            // Even a previously accepted request must recheck the station before creating a process.
            var result = await window.Start(Model.Gameday, legacy: false);
            int expected = reason == null ? 1 : 0;
            Check(result.kind == (reason == null ? "gameday_running" : "start_blocked") && result.reason == reason &&
                creates == expected && attempts == expected && fallbacks == 0 && window.Notices == expected &&
                window.Remembered == expected, $"GameDay {reason} => {result.kind} {result.reason}");
            Console.WriteLine($"GameDay fixture: {reason ?? "ready"}, process attempts={attempts}, web notices={window.Notices}");
        }
    }

    private static async Task Reservations(Model model)
    {
        Reset();
        using (var local = LauncherActivity.BeginStart(model.ToString()))
        {
            var wrong = await Software.StartSoftware(null!, model, local!, () => true);
            Check(wrong.status == MessageStatus.Cancelled && creates == 0, $"{model} local reservation");
        }
        var stale = LauncherActivity.BeginStart(model.ToString(), remote: true)!;
        stale.Dispose();
        using (var held = LauncherActivity.BeginStart(model.ToString(), remote: true))
        {
            var old = await Software.StartSoftware(null!, model, stale, () => true);
            var other = await Software.StartSoftware(null!, model == Model.View ? Model.Aimy : Model.View, held!, () => true);
            Check(old.status == MessageStatus.Cancelled && other.status == MessageStatus.Cancelled && creates == 0,
                $"{model} stale or mismatched reservation");
            var first = await Software.StartSoftware(null!, model, held!, () => true);
            var second = await Software.StartSoftware(null!, model, held!, () => true);
            Check(first.status == MessageStatus.Ok && second.status == MessageStatus.Cancelled && attempts == 1,
                $"{model} duplicate start");
        }
        Reset();
        using var stop = new CancellationTokenSource();
        using var reservation = LauncherActivity.BeginStart(model.ToString(), remote: true);
        atExplorer = stop.Cancel;
        var cancelled = await Software.StartSoftware(null!, model, reservation!, () => true, stop.Token);
        Check(cancelled.status != MessageStatus.Ok && creates == 1 && attempts == 0 && fallbacks == 0,
            $"{model} cancelled at Win32 boundary");
    }

    private static async Task StartRequests(Model model, bool legacy)
    {
        string name = legacy ? "direct GameDay" : $"Agent {model}";
        foreach (var change in legacy ? new[] { "device", "deadline", "running" } :
            new[] { "owner", "device", "deadline", "expires", "running" })
        {
            Reset();
            var window = new StartWindowProbe();
            atExplorer = () => window.Change(change);
            var result = await window.Start(model, legacy);
            var expected = change switch
            {
                "device" when legacy => "device_status_unknown",
                "deadline" => "start_deadline_elapsed",
                "owner" => "start_blocked",
                "running" => legacy ? "gameday_running" : "start_blocked",
                _ => "conditions_changed"
            };
            Check(result.kind == expected && creates == 1 && attempts == 0 && fallbacks == 0 &&
                Watches == 0 && window.Notices == 0 && window.Remembered == 0, $"{name} changed {change} => {result.kind}");
        }

        Reset();
        var ready = new StartWindowProbe();
        ready.Change("running");
        var existing = await ready.Start(model, legacy);
        Check(existing.kind.EndsWith(legacy ? "_running" : "_already_running") && creates == 0 &&
            ready.Notices == 0 && ready.Remembered == 0,
            $"{name} existing window");

        if (!legacy)
        {
            foreach (var change in new[] { "expires", "web-lost", "no-window" })
            {
                Reset();
                var window = new StartWindowProbe();
                window.Change(change);
                var result = await window.Start(model, legacy);
                int confirmed = change == "web-lost" ? 1 : 0;
                Check(result.kind.EndsWith(change switch
                    {
                        "expires" => "conditions_changed",
                        "web-lost" => "_running",
                        _ => "start_unconfirmed"
                    }) && attempts == (change == "expires" ? 0 : 1) && fallbacks == 0 &&
                    window.Notices == confirmed && window.Remembered == confirmed, $"{name} {change} => {result.kind}");
            }
        }

        foreach (bool pcFirst in new[] { true, false })
        {
            Reset();
            var window = new StartWindowProbe();
            var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            preparing = () => { entered.SetResult(); return resume.Task; };
            var pc = pcFirst ? Software.StartSoftware(null!, model) : null;
            var remote = pcFirst ? null : window.Start(model, legacy);
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(2));
            pc ??= Software.StartSoftware(null!, model);
            remote ??= window.Start(model, legacy);
            resume.SetResult();
            var local = await pc;
            var result = await remote;
            var expected = pcFirst ? (legacy ? "simulator_busy" : "_already_running") : "_running";
            Check(local.status == (pcFirst ? MessageStatus.Ok : MessageStatus.Cancelled) && result.kind.EndsWith(expected) &&
                attempts == 1 && fallbacks == 0 && Watches == 1 && Minimizes == (pcFirst ? 1 : 0) &&
                window.Notices == (legacy || pcFirst ? 0 : 1) && window.Remembered == window.Notices &&
                (pcFirst || window.ObservedWhileReserved),
                $"{name} pcFirst={pcFirst} => {local.status}, {result.kind}");
        }
    }
}
