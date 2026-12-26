using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Windows;
using System.Windows.Interop;
using UneekorLauncher;
using UneekorLauncher.Models;
using UneekorLauncher.ViewModels;
using UneekorLauncher.Views;
using Ws = UneekorLauncher.Interface.AppServer.WebSocket;

internal static class Program
{
    private const BindingFlags Private = BindingFlags.Instance | BindingFlags.NonPublic;
    internal static string Required(string key) =>
        Environment.GetEnvironmentVariable(key) ?? throw new InvalidOperationException(key);

    [STAThread]
    private static int Main(string[] args)
    {
        if (args is not ([] or ["--phone"] or ["--game-replies"] or ["--focus"])) return 2;
        var home = Required("LINK_WPF_DIR");
        if (!Path.IsPathFullyQualified(home)) return 2;
        AssemblyLoadContext.Default.Resolving += (_, name) =>
        {
            var path = Path.Combine(home, name.Name + ".dll");
            return File.Exists(path) ? AssemblyLoadContext.Default.LoadFromAssemblyPath(path) : null;
        };
        if (args is ["--game-replies"]) return GameReplies.Measure().GetAwaiter().GetResult();
        if (args is ["--focus"])
        {
            // Use a missing test profile. The focus test never opens an Agent pipe.
            Environment.SetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG", Path.Combine(Path.GetTempPath(), Guid.NewGuid() + ".json"));
            return Start("", false, focus: true);
        }
        var config = Required("UNEEKOR_LINK_AGENT_CONFIG");
        var folder = Path.GetDirectoryName(config)!;
        if (!Path.IsPathFullyQualified(folder) ||
            !Path.GetFileName(folder).StartsWith("uneekor-link-smoke-") || !File.Exists(config)) return 2;
        Environment.SetEnvironmentVariable("PATH",
            Path.Combine(home, "runtimes/win-x64/native") + ";" + Environment.GetEnvironmentVariable("PATH"));
        return Start(folder, args.Length == 1);
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static int Start(string folder, bool phone, bool focus = false)
    {
        // MainWindow.xaml resolves relative resource URIs against the launcher's assembly.
        var native = typeof(MainWindow).Assembly;
        if (Environment.GetEnvironmentVariable("LINK_TEST_KIT") == "1" &&
            UneekorLauncher.Network.WebApiNew.RequestApiKey != "shared-pc-fixture")
            throw new InvalidDataException("Shared PC launcher did not load its sibling web configuration");
        typeof(Application).GetFields(BindingFlags.Static | BindingFlags.NonPublic)
            .Single(f => f.FieldType == typeof(Assembly) && f.Name.Contains("resource", StringComparison.OrdinalIgnoreCase))
            .SetValue(null, native);
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.Exit += (_, _) => Ws.Stop();
        app.Startup += async (_, _) =>
        {
            try
            {
                using var timeout = new CancellationTokenSource(phone || Environment.GetEnvironmentVariable("LINK_TEST_GAME_UPDATE") == "1"
                    || Environment.GetEnvironmentVariable("LINK_TEST_PHONE_PAIR") == "1"
                    ? TimeSpan.FromMinutes(30) : TimeSpan.FromMinutes(3));
                await Run(app, folder, phone, focus, timeout.Token);
                app.Shutdown(0);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"WPF check failed in {error.TargetSite?.Name} ({error.GetType().Name})");
#if GAME_UPDATE_TRIAL
                Console.Error.WriteLine(error.StackTrace);
#endif
                app.Shutdown(1);
            }
        };
        return app.Run();
    }

    private static T Blank<T>() => (T)RuntimeHelpers.GetUninitializedObject(typeof(T));

    private static async Task Run(Application app, string folder, bool phone, bool focus, CancellationToken stop)
    {
        // Skip the normal launcher startup, account network calls, update checks and saved desktop preferences.
        // Device settings read the registry on every access. Point this process at an absent key.
        UneekorLauncher.Common.Registry.Path = @"Software\UneekorLinkTest\" + Guid.NewGuid().ToString("N");
        var vm = Blank<MainViewModel>();
        MainViewModel.Dispatcher = app.Dispatcher;
        vm.launcherJobScheduler = new();
        var tray = typeof(MainViewModel).GetProperty("NotifyIcon")!;
        tray.SetValue(vm, Activator.CreateInstance(tray.PropertyType));
        vm.MainModel = new MainModel { Settings = new SettingsModel() };
        var session = Activator.CreateInstance(typeof(MainWindow).Assembly.GetType("UneekorLauncher.Link.LinkSession", true)!, true)!;
        typeof(MainViewModel).GetField("<RemoteLink>k__BackingField", Private)!.SetValue(vm, session);
        Task<long> StopLogin() => (Task<long>)session.GetType().GetMethod("StopAsync", Private)!.Invoke(session, [false])!;
        void CompleteSignOut(long generation) =>
            session.GetType().GetMethod("CompleteSignOut", Private)!.Invoke(session, [generation]);
        var bridge = Blank<MainWebViewModel>();
        bridge.MainViewModel = vm;
        app.Resources.MergedDictionaries.Add(new ResourceDictionary {
            Source = new Uri("pack://application:,,,/UneekorLauncher;component/Styles.xaml")
        });
        var window = Blank<MainWindow>();
        typeof(Window).GetConstructor(Type.EmptyTypes)!.Invoke(window, []);
        window.InitializeComponent();
        window.Loaded -= typeof(MainWindow).GetMethod("Window_Loaded", Private)!.CreateDelegate<RoutedEventHandler>(window);
        window.Closing -= typeof(MainWindow).GetMethod("Window_Closing", Private)!.CreateDelegate<CancelEventHandler>(window);
        typeof(MainWindow).GetField("_mainViewModel", Private)!.SetValue(window, vm);
        window.Title = "Uneekor Link QA";
        window.ShowActivated = phone;
        window.ShowInTaskbar = phone;
#if GAME_UPDATE_TRIAL
        System.Windows.Shell.WindowChrome.SetWindowChrome(window, null);
#else
        if (phone) System.Windows.Shell.WindowChrome.SetWindowChrome(window, null);
#endif
        window.Width = phone ? Math.Min(960, SystemParameters.WorkArea.Width) : 810;
        window.Height = phone ? Math.Min(740, SystemParameters.WorkArea.Height) : 460;
        app.MainWindow = App.WindowMainNew = window;
        var interop = new WindowInteropHelper(window);
        var handle = interop.EnsureHandle();
        bool Native(string name) => (bool)typeof(MainWindow).GetMethod(name,
            BindingFlags.Static | BindingFlags.NonPublic)!.Invoke(null, [handle])!;

        static void StartInterface()
        {
            using var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            var port = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            var server = new Fleck.WebSocketServer("ws://127.0.0.1:" + port);
            Ws.Port = port;
            server.Start(socket =>
            {
                socket.OnOpen = () =>
                {
                    var client = Activator.CreateInstance(typeof(Ws).GetNestedType("Client", BindingFlags.NonPublic)!, socket);
                    typeof(Ws).GetMethod("AddClient", BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, [client]);
                    _ = socket.Send("connected");
                };
                socket.OnMessage = data => _ = socket.Send(data);
            });
            // Ws.Stop disposes this listener, just as it does on launcher sign-out.
            typeof(Ws).GetField("server", BindingFlags.NonPublic | BindingFlags.Static)!.SetValue(null, server);
        }
        if (focus)
        {
            await FocusCheck.Run(window, handle, stop);
            return;
        }
#if GAME_UPDATE_TRIAL
        if (phone || Required("LINK_TEST_GAME_UPDATE") != "1") throw new InvalidOperationException();
        using var gamePage = new GamePage(window, folder, stop);
        await using var game = new GameTrial(window, gamePage);
        await game.Listen();
#else
        typeof(MainWindow).GetMethod("StartLocalLink", Private)!.Invoke(window, null);
#endif

        using var page = new SettingsPage(bridge, folder, stop, phone ? window : null);
        async Task SignIn(string uid)
        {
            var previous = await StopLogin();
            Ws.Stop();
            await (Task)session.GetType().GetMethod("BeforeTokenUpdateAsync", Private)!
                .Invoke(session, [uid, "fixture", true])!;
            // A late completion of the previous logout must not mark the new login as signed out.
            CompleteSignOut(previous);
            vm.MainModel.AccountOwner = new AccountModel { Uid = uid, AccessToken = "fixture" };
        }
        async Task OpenSettings(bool offline = false)
        {
            await SignIn("three");
            StartInterface();
            await page.Load(offline);
        }

        if (phone)
        {
            // No automation pipe in an interactive session. Only the person at the PC can approve the owner.
            var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            window.Closed += (_, _) => closed.TrySetResult();
            await OpenSettings();
            await page.ShowRegistration();
            Console.WriteLine("QR ready");
            await closed.Task.WaitAsync(stop);
            return;
        }

        // The driver reads the decoded, single-use QR over a private pipe. Never print or persist it.
        await using var control = new NamedPipeServerStream(Required("LINK_TEST_PIPE"), PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        await control.WaitForConnectionAsync(stop);
        using var input = new StreamReader(control);
        using var output = new StreamWriter(control) { AutoFlush = true };
        IDisposable? update = null;
        while (await input.ReadLineAsync(stop) is { } step)
        {
            string reply = "ok";
            switch (step)
            {
#if GAME_UPDATE_TRIAL
#if LAUNCHER_DOWNLOADS
                case "gameInstallPc":
                    reply = await Task.Run(() => LauncherInstallFixture.Desktop(stop), stop);
                    break;
                case "gameCaptureSettings" when RemoteUpdaterTrial.Enabled:
                    reply = await gamePage.Capture(settings: true);
                    break;
                case "transferPause" or "transferResume" or "transferCancel" when gamePage.DownloadView != null:
                    await gamePage.ClickTransfer(step);
                    break;
                // These local verification commands cannot arrive from Link or the WebView.
                case "updaterInstall" or "updaterUpdate" or "updaterEnable" or
                    "updaterDisable" or "updaterRemove" or "updaterRepair" when RemoteUpdaterTrial.Enabled:
                    var change = Enum.Parse<Link025.Approval.Change>(step["updater".Length..]);
                    reply = new TrialRegistration().Apply(change);
                    break;
#endif
                case "gameHome":
                    page.Dispose();
                    await SignIn("one");
                    StartInterface();
                    await gamePage.Open();
                    break;
#if GAME_INSTALL_TRIAL
                case "gameObserveLock":
                    game.ObserveLock();
                    break;
                case "gameReservationKind":
#if LAUNCHER_DOWNLOADS
                    reply = "update_in_progress";
#else
                    reply = "simulator_busy";
#endif
                    break;
                case "gameActivity":
                    // Exercise the same entry points as the launcher without dispatching
                    // any UI action, game, download or installer.
                    var busy = UneekorLauncher.Link.LauncherActivity.CheckExit(false)?.kind;
                    bool manual, start;
                    using (var reservation = UneekorLauncher.Link.LauncherActivity.Begin(update: true))
                        manual = reservation != null;
                    using (var reservation = UneekorLauncher.Link.LauncherActivity.BeginStart("Gameday"))
                        start = reservation != null;
                    reply = System.Text.Json.JsonSerializer.Serialize(new { busy, manual, start });
                    break;
                case "gamePermission":
                    reply = System.Text.Json.JsonSerializer.Serialize(game.Permission);
                    break;
                case "gameHostPid":
                    reply = game.HostPid.ToString(System.Globalization.CultureInfo.InvariantCulture);
                    break;
                case "gameCaptured":
                    game.Captured();
                    break;
                case "gameOther":
                    await SignIn("two");
                    break;
#endif
                case "gameReload":
                    await gamePage.Reload();
                    break;
                case "gameCard":
                    reply = await gamePage.ReadCard();
                    break;
                case string frame when frame.StartsWith("gameProgress ", StringComparison.Ordinal):
                    gamePage.NotifyDownload(System.Text.Json.JsonSerializer.Serialize(new {
                        requestId = "", status = "notification", message = "gameDayDownloadNotification",
                        data = System.Text.Json.JsonSerializer.Deserialize<System.Text.Json.JsonElement>(frame[13..])
                    }));
                    break;
                case "gameCapture":
                    reply = await gamePage.Capture();
                    break;
#endif
                case "settings":
                    await OpenSettings();
                    break;
                case "settingsOffline":
                    await OpenSettings(offline: true);
                    break;
                case "switchAccount":
                case "otherLauncher":
                case "originalLauncher":
                    string nextAccount = step switch { "otherLauncher" => "four", "originalLauncher" => "three", _ => "two" };
                    await SignIn(nextAccount);
                    if (step != "switchAccount") StartInterface();
                    await page.SwitchAccount(nextAccount);
                    break;
                case "sameAccount":
                    await page.CheckSettingsReplies(async () =>
                    {
                        await SignIn("three");
                        StartInterface();
                    });
                    break;
                case "startInterface":
                    StartInterface();
                    break;
                case "stopInterface":
                    Ws.Stop();
                    break;
                case "interfacePort":
                    reply = Ws.Port.ToString();
                    break;
                case "update":
                    if (update != null) throw new InvalidOperationException("Manual update already held");
                    update = (IDisposable)typeof(MainWindow).Assembly.GetType("UneekorLauncher.Link.LauncherActivity", true)!
                        .GetMethod("Begin", BindingFlags.NonPublic | BindingFlags.Static)!.Invoke(null, [true])!;
                    if (update == null) reply = "blocked";
                    break;
                case "updated":
                    update!.Dispose();
                    update = null;
                    break;
                case "tray":
                    window.Hide();
                    break;
                case "delayExit":
                    app.Exit += (_, _) => Thread.Sleep(2000);
                    break;
                case "logout":
                    var clearing = await StopLogin();
                    Ws.Stop();
                    page.Dispose();
                    CompleteSignOut(clearing);
                    break;
                case "busy":
                case "idle":
                    UneekorLauncher.Software.Application.Running = step == "busy";
                    break;
                case "gameNavigation":
                    // The test panel has its own window. Only attach it to the shell for the game callbacks.
                    var tracked = typeof(MainWebViewModel).GetField("trackedMessages", Private)!;
                    tracked.SetValue(bridge, Activator.CreateInstance(tracked.FieldType));
                    vm._mainWebViewModel = bridge;
                    try { await page.CheckGameNavigation(window); }
                    finally { vm._mainWebViewModel = null!; }
                    break;
                case "observe":
                    // The settings panel has its own test window. All controls must target the original launcher.
                    if (app.MainWindow != window || app.Windows.OfType<MainWindow>().Single() != window ||
                        interop.Handle != handle)
                        throw new InvalidOperationException("Unexpected launcher window");
                    reply = !Native("IsWindowVisible") ? "tray" : Native("IsIconic") ? "minimized" :
                        !Native("HasExposedArea") ? "covered" : Native("IsZoomed") ? "maximized" : "normal";
                    break;
                case "exit": return;
                default: reply = await page.Step(step); break;
            }
            await output.WriteLineAsync(reply);
        }
    }
}
