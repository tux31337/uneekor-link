using System;
using System.IdentityModel.Tokens.Jwt;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using UneekorLauncher.Link;
using UneekorLauncher.Models;
using UneekorLauncher.Network;
using UneekorLauncher.Software.Availability;
using UneekorLauncher.ViewModels;

namespace UneekorLauncher.Views;

// Compiled only into the disposable copy. Skip the launcher's normal startup and real account data.
public partial class MainWindow
{
    internal static void CheckLinkLifetime()
    {
        static void Check(bool passed, string scenario)
        {
            if (!passed) throw new InvalidOperationException(scenario);
        }

        var config = AgentPipe.Config;
        Check(config == System.IO.Path.GetFullPath("fixture-agent.json"), "temporary profile");
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_PILOT_SESSION", System.IO.Path.GetFullPath("absent.json"));
        foreach (var agent in new[] { false, true })
        {
            Environment.SetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG", agent ? config : null);
            Check(AgentPipe.Enabled == agent, "isolated agent mode");
            var main = new MainModel { AccountOwner = new AccountModel { Uid = "one" } };
            var session = new LinkSession();
            void Login(string uid, bool signIn = true, string token = "fixture") =>
                session.BeforeTokenUpdateAsync(uid, token, signIn).GetAwaiter().GetResult();
            Login("one");
            var login = session.Login;
            var pending = login.BeginScan(main, 1, "first");
            var scan = login.BeginScan(main, 1, "second");
            Login("one", false, "refreshed");
            Check(login == session.Login && login.ScanFor(main) == scan && pending != scan, "refresh or late scan");
            Check(login.ScanFor(new MainModel { AccountOwner = main.AccountOwner }) == null, "replacement model");
            Login("one", token: "refreshed");
            Check(login.Ended.IsCancellationRequested && login.ScanFor(main) == null &&
                session.Login.ScanFor(main) == null && session.Login.Revision != login.Revision, "same login");
            login = session.Login;
            login.BeginScan(main, 1, "cleared");
            login.ClearScan();
            Check(login.ScanFor(main) == null, "selection cleared");
            login.BeginScan(main, 1, "third");
            Login("two", false);
            Check(login.Ended.IsCancellationRequested && login.ScanFor(main) == null, "changed owner");
            Login("one");
            login = session.Login;
            login.BeginScan(main, 1, "fourth");
            var clearing = session.StopAsync().GetAwaiter().GetResult();
            Check(login.Ended.IsCancellationRequested && login.ScanFor(main) == null, "logout");
            Login("one");
            session.CompleteSignOut(clearing);
            Check(!agent || !session.SignedOut, "late logout");

            var vm = (MainViewModel)RuntimeHelpers.GetUninitializedObject(typeof(MainViewModel));
            typeof(MainViewModel).GetField("<RemoteLink>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic)!
                .SetValue(vm, session);
            vm.MainModel = main;
            var window = (MainWindow)RuntimeHelpers.GetUninitializedObject(typeof(MainWindow));
            typeof(Window).GetConstructor(Type.EmptyTypes)!.Invoke(window, []);
            window._mainViewModel = vm;
            window.StartLocalLink();
            if (!agent) ManualInstallProbe.Check(vm, null);
            if (agent)
            {
                // No monitor settings, scan or player runtime token. Only the
                // launcher's owner session is available to the download catalog.
                main.Settings = new SettingsModel { Devices = null! };
                main.AccountOwner.AccessToken = new JwtSecurityTokenHandler().WriteToken(
                    new JwtSecurityToken(expires: DateTime.UtcNow.AddMinutes(5)));
                var machine = new MachineModel { ClientId = "fixture", MachineCode = "fixture" };
                WebApiNew.Client = vm.WebApiClient = new(machine, main.AccountOwner);
                var catalog = DownloadCatalog.Begin(vm) ?? throw new InvalidOperationException("missing download session");
                ManualInstallProbe.Check(vm, catalog);
                session.Login.BeginScan(main, 1, "unconnected");
                Check(catalog.IsCurrent(), "monitor scan invalidated the download catalog");
                session.Login.ClearScan();
                machine.MachineCode = "other";
                Check(!catalog.IsCurrent(), "changed PC reused download credentials");
                machine.MachineCode = "fixture";
                Check(catalog.IsCurrent(), "clearing the scan invalidated the download catalog");

                // End the login before the dispatcher can inspect the selected device.
                var handler = new LinkCommandHandler(window);
                var request = new WindowRequest(LinkAction.DeviceStatus, long.MaxValue, true);
                var read = handler.Handle(request, default);
                Check(!read.IsCompleted && session.Login.Monitor != null, "pending device sample");
                Login("one");
                Check(!catalog.IsCurrent(), "previous login retained download access");
                WebApiNew.Client = vm.WebApiClient = null!;
                try
                {
                    read.WaitAsync(TimeSpan.FromSeconds(2)).GetAwaiter().GetResult();
                    throw new InvalidOperationException("previous login returned a device sample");
                }
                catch (OperationCanceledException) { }
                Check(session.Login.Monitor == null, "cached device sample");
            }
            login = session.Login;
            login.BeginScan(main, 1, "last");
            window.Hide();
            Check(!login.Ended.IsCancellationRequested, "tray");
            window.Close();
            Login("one");
            Check(login.Ended.IsCancellationRequested && login.ScanFor(main) == null &&
                session.Login.Uid == null, "closed window");
        }

        var test = new TestWindow();
        AvailabilityWindow.AddTo(test);
        test.RaiseEvent(new RoutedEventArgs(LoadedEvent));
        var buttons = test.StackPanelMain.Children.OfType<Button>().ToArray();
        Check(buttons.Count(b => (string)b.Content == "게임 이용 가능 여부 확인") == 1 &&
            buttons.Any(b => b.Name == "ButtonTest1") && buttons.Any(b => b.Name == "ButtonTest2") &&
            buttons.Any(b => b.Name == "ButtonViewDbImport"), "debug entry");
        test.Close();
        app.Shutdown();
        Console.WriteLine("Passed login, scan, tray and close checks in both modes and Debug button checks.");
    }
}
