using System;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link;
using UneekorLauncher.Software.Availability;
using Model = UneekorLauncher.Software.Define.SoftwareModel;

namespace UneekorLauncher.Views;

// The other partials are the actual Game and Legacy methods from the isolated launcher.
internal partial class StartWindowProbe
{
    private sealed record Selection(int ModelId, string SerialNumber);
    private Selection selected = new((int)Device.Define.LaunchMonitorModel.EYE_MINI_CORE, "fixture");
    private string owner;
    private bool allowed = true, running, loseWeb, noWindow;
    private long Now;
    private readonly long Expires = 30_000;
    private readonly Guid Revision;
    private readonly object Conditions;
    private AvailabilityQuery? LastCheck;
    private StartWindowProbe Login => this;
    internal static readonly Readiness ReadyStation = new(Occupied: false, Connected: true,
        Registered: true, Calibrated: true, DualDisplay: true);
    internal Readiness Station { get; init; } = ReadyStation;
    internal int Notices, Remembered;
    internal bool ObservedWhileReserved;

    internal StartWindowProbe(string uid = "fixture", Guid? revision = null)
    {
        owner = uid;
        Revision = revision ?? Guid.NewGuid();
        Conditions = SoftwareConditions();
        LastCheck = new(this);
    }

    internal void Change(string change)
    {
        switch (change)
        {
            case "owner": owner = "other"; break;
            case "device": selected = selected with { SerialNumber = "other" }; break;
            case "deadline": allowed = false; break;
            case "expires": Now = Expires; break;
            case "running": running = true; break;
            case "web-lost": loseWeb = true; break;
            case "no-window": noWindow = true; break;
            default: throw new ArgumentOutOfRangeException(nameof(change));
        }
    }

    internal Task<WindowResult> Start(Model model, bool legacy, SoftwareRequest? software = null)
    {
        if (legacy)
            return StartGameForLinkAsync(() => allowed ? null : new("start_deadline_elapsed"), () => null, default);
        var action = Enum.GetValues<LinkAction>().Single(a =>
            !a.IsStop() && a.Product() is { } p && LinkSoftware.ModelFor(p) == model);
        if (software == null)
        {
            var id = Guid.NewGuid();
            var tag = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{id:D}\naccount:{owner}")));
            software = new(id, Revision, tag);
        }
        var request = new WindowRequest(action, Expires, false, Software: software, ObserveBy: 90_000);
        return StartProductForLink(request, () => allowed, default);
    }

    private GamePresence Presence()
    {
        if (StartProbe.Started)
        {
            ObservedWhileReserved = LauncherActivity.CheckExit(false)?.kind == "simulator_busy";
            if (noWindow)
            {
                Now = 90_000;
                return GamePresence.Starting;
            }
            return GamePresence.Ready;
        }
        return running ? GamePresence.Ready : GamePresence.Absent;
    }

    private WindowResult ReadGameForLink() => Observed(Presence() == GamePresence.Ready ? "gameday_running" : "gameday_stopped");
    private static WindowResult Observed(string kind) => new(kind, 1);
    private static Task<WindowResult> ReadMonitorForLinkAsync() => Task.FromResult(Observed("device_reachable"));
    private static Task<bool?> ProbeMonitorAsync(int model, string serial, Func<bool> permit, CancellationToken stop) =>
        Task.FromResult<bool?>(true);
    private static WindowResult? CheckLinkSession(string? uid, CancellationToken stop) => null;
    private object SoftwareConditions() => (owner, selected, LauncherActivity.Generation);

    private StartWindowProbe _mainViewModel => this;
    private StartWindowProbe MainModel => this;
    private StartWindowProbe RemoteLink => this;
    private StartWindowProbe AccountOwner => this;
    private string? Uid => owner;
    private bool SignedOut => false;
    private bool IsExiting => false;
    private object DeviceLaunchMonitor => selected;
    private StartWindowProbe Settings => this;
    private StartWindowProbe Devices => this;
    private Selection LaunchMonitor => selected;
    private StartWindowProbe MainWebViewModel => this;
    private Task NotifyLinkGameStarted(Model model)
    {
        Notices++;
        if (loseWeb) throw new InvalidOperationException("Fixture WebView disconnected");
        return Task.CompletedTask;
    }

    private sealed class AvailabilityQuery(StartWindowProbe window)
    {
        private readonly Selection monitor = window.selected;
        internal bool IsCurrent() => monitor == window.selected;
        internal Task<bool> StillAppliesAsync(CancellationToken stop) => Task.FromResult(IsCurrent());
        internal string? StartBlock(Model model) => window.running ? "simulator_busy" : null;
        internal static AvailabilityQuery Begin(StartWindowProbe window, out string error)
        {
            error = "";
            return new(window);
        }

        internal Task<GameResult[]> ReadAsync(CancellationToken stop, Func<bool> permit) =>
            Task.FromResult(window.EvaluateProducts());
    }

    // Substitute only the observations. Apply the launcher's own decision and projection rules.
    internal GameResult[] EvaluateProducts(bool current = true, Model selectedProduct = Model.Gameday) =>
        AvailabilityRules.Products.Select(p => AvailabilityRules.Evaluate(p, Access.Granted,
            p == selectedProduct && !current && p != Model.RefinePlus
                ? new LocalGame(InstallState.Missing, null, false, false)
                : new LocalGame(InstallState.Installed, p switch
                {
                    Model.RefinePlus => new Version(2, 4, current || p != selectedProduct ? 3 : 2),
                    Model.View => new Version(2026, 7, 30),
                    _ => new Version(2026, 11, 9)
                }, false, false),
            p == selectedProduct && !current && p == Model.RefinePlus ? UpdateState.Required : UpdateState.Current,
            Station)).ToArray();
}
