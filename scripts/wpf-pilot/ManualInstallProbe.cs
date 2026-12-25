using System;
using System.Threading.Tasks;
using UneekorLauncher.Models;
using UneekorLauncher.Software.Availability;
using UneekorLauncher.ViewModels;
using static UneekorLauncher.WebViewModule.Protocol;
using Module = UneekorLauncher.WebViewModule.Module.Software;
using Monitor = UneekorLauncher.Device.Define.LaunchMonitorModel;
using Product = UneekorLauncher.Software.Define.SoftwareModel;

// Only compiled by check_starts.py in the headless launcher copy.
internal static class ManualInstallProbe
{
    internal static int ModelId;
    internal static string Serial = "";
    internal static bool Reachable;
    private static int reads, accepts;
    private static Action? afterRead;

    internal static Task Refresh()
    {
        reads++;
        afterRead?.Invoke();
        return Task.CompletedTask;
    }

    internal static bool Accept()
    {
        accepts++;
        return true;
    }

    internal static void Check(MainViewModel vm, DownloadCatalog? catalog)
    {
        var main = vm.MainModel;
        var login = vm.RemoteLink.Login;
        var settings = main.Settings;
        main.Settings = new SettingsModel();
        int cases = 0;
        void Scan(DeviceStatus status, MessageStatus result = MessageStatus.Ok)
        {
            var scan = login.BeginScan(main, ModelId, Serial);
            scan.Complete(result, [new LaunchMonitorInfo { ModelId = ModelId, SerialNumber = Serial, Status = status }],
                Environment.TickCount64, LocalChecks.ConnectionLosses((Monitor)ModelId), (_, _) => null);
        }
        foreach (var product in new[] { Product.Gameday, Product.View, Product.RefinePlus, Product.Refine })
        foreach (var intent in new[] { "install", "reinstall", "update" })
        {
            void Send(string name, bool allow = false, bool read = false)
            {
                reads = accepts = 0;
                var app = new SoftwareAppModel(product) { IsReinstall = intent == "reinstall", Stage = "release" };
                var response = Module.InstallSoftware(vm, new SoftwareDownloadModel(), app,
                    _ => throw new InvalidOperationException("unexpected notification"), default, intent == "update")
                    .GetAwaiter().GetResult();
                if (response.status != (allow ? MessageStatus.Ok : MessageStatus.Error) ||
                    reads != (allow || read ? 1 : 0) || accepts != (allow ? 1 : 0) ||
                    catalog?.IsCurrent() == false)
                    throw new InvalidOperationException($"{product} {intent} {name} reads={reads} accepts={accepts}");
                cases++;
            }
            login.ClearScan();
            ModelId = 0;
            Serial = "";
            Send("not selected");
            ModelId = (int)Monitor.EYEMINI;
            Serial = "simulated";
            Send("no scan");
            Scan(DeviceStatus.NotFound);
            Send("not found");
            Scan(DeviceStatus.DuplicateConnect);
            Send("other PC");
            Scan(DeviceStatus.Activated, MessageStatus.Error);
            Send("failed scan");
            Scan(DeviceStatus.Activated);
            Serial = "changed";
            Send("changed device");
            Serial = "simulated";
            Reachable = false;
            Send("lost before transfer", read: true);
            Reachable = true;
            afterRead = login.ClearScan;
            Send("scan changed", read: true);
            afterRead = null;
            Scan(DeviceStatus.Activated);
            Send("connected", allow: true);
        }
        login.ClearScan();
        main.Settings = settings;
        Console.WriteLine($"Manual install: {cases} checks, Link catalog {(catalog == null ? "disabled" : "unchanged")}");
    }
}
