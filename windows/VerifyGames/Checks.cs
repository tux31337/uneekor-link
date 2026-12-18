internal static class Checks
{
    internal static int Run()
    {
        var passed = 0;
        void Check(bool condition, string label)
        {
            if (!condition)
            {
                Console.Error.WriteLine($"FAIL {label}");
                throw new InvalidOperationException();
            }
            Console.WriteLine($"PASS {label}");
            passed++;
        }

        var probe = new WindowsProbe();
        var first = probe.Identify(1, 10, 100);
        probe.EndBaseline();
        Check(first.Existing && first == probe.Identify(1, 10, 100), "baseline survives a window change");
        var second = probe.Identify(1, 10, 200);
        Check(!second.Existing && second.Number != first.Number, "PID reuse after restart");
        Check(second.Number != probe.Identify(2, 10, 200).Number, "different Windows session");

        static string Image(string product, string file) =>
            WindowsProbe.Image(product, file, @"C:\GameDay", @"C:\VIEW", @"C:\GSProV1");
        Check(Image("G3_Main", @"C:\GameDay\G3_Main.exe") == "root" &&
              Image("G3_Main-Win64-Shipping", @"C:\GameDay\Gameday_G\Binaries\Win64\G3_Main-Win64-Shipping.exe") == "shipping",
              "GameDay bootstrap and shipping process");
        Check(Image("VIEW", @"C:\VIEW-old\VIEW.exe") == "other" &&
              Image("SubVIEW", @"c:\view\subview\SubVIEW.exe") == "subview" &&
              WindowsProbe.Window("VIEW", "SubVIEW", "UnityWndClass") == "other", "separate VIEW and SubVIEW");
        Check(Image("GSPro", @"C:\GSProV1\Core\GSP\GSPro.exe") == "GSP" &&
              Image("GSPro", @"C:\GSProV1\Core\GSPv4\GSPro.exe") == "GSPv4" &&
              Image("GSPro", @"C:\GSProV1\GSPLauncher.exe") == "other", "GSPro builds and launcher");
        Check(WindowsProbe.Window("GSPLauncher", "GSPro", "UnityWndClass") == "other" &&
              WindowsProbe.Window("GSPconnect", "Uneekor Connect", "other") == "connector_window" &&
              WindowsProbe.Window("GSPro", "GSPro Configuration", "UnityWndClass") == "configuration",
              "connector and configuration windows are distinct from the game");
        Check(WindowsProbe.Window("G3_Main-Win64-Shipping", "G3_Main", "UnrealWindow") == "G3_Main/UnrealWindow" &&
              WindowsProbe.Window("G3_Main", "G3_Main", "UnityWndClass") == "other" &&
              WindowsProbe.Window("VIEW", "private title", "UnityWndClass") == "other", "title and class allowlist");

        var log = new LauncherLog();
        const string prefix = "2026-12-17 23:30:33Z 120 [DBG] [WS:AppServer] ";
        var game = Guid.NewGuid();
        var view = Guid.NewGuid();
        var request = Guid.NewGuid();
        LauncherLog.Entry? Read(string text) => log.Read(prefix + text + " (at test)");
        var menu = $"Received client={game}, id=\"private\", method=\"report_activity_menu\", type=null";
        Check(Read(menu) == null && Read($"Connected client={game}, software=Gameday")?.Product == "GameDay" &&
              Read($"Connected client={view}, software=View")?.Connection == 2 &&
              Read(menu) == new LauncherLog.Entry("2026-12-17T23:30:33.120Z", "GameDay", 1, "report_activity_menu"),
              "events require a known connection and omit request data");
        var response = $"Response received client={game}, id=\"{request}\", method=\"command\", success=False";
        Check(Read($"Request sent client={game}, id=\"{request}\", method=\"command\"")?.Signal == "command_sent" &&
              Read(response.Replace(game.ToString(), view.ToString())) == null &&
              Read(response.Replace(request.ToString(), Guid.NewGuid().ToString())) == null &&
              Read(response)?.Signal == "command_response_false" && Read(response) == null, "pair command result once");
        Check(Read($"Received client={game}, id=0, method=report_activity_exit, type=null")?.Signal == "report_activity_exit" &&
              Read($"Disconnected client={game}")?.Signal == "socket_disconnected" && Read(menu) == null,
              "activity report and socket close remain independent");
        Check(Read($"Received client={view}, id=0, method=private_field, type=null") == null &&
              Read($"Connected client={view}, software=UneekorAppMobile")?.Product == "other" &&
              Read($"Received client={view}, id=0, method=app_info, type=null") == null &&
              Read($"Disconnected client={view}")?.Product == "other", "retain only presence of other connections");
        LauncherLog.Entry? Connector(string text) => log.Read("2026-12-17 23:30:33Z [INF] [ThirdParty:GSPro] " + text);
        Check(Connector("App lookup found=False")?.Signal == "connector_window_missing" &&
              Connector("Connection result connected=True")?.Signal == "tcp_connected" &&
              Connector("Quit requested")?.Signal == "connector_quit_requested" &&
              Connector("Message received message=private") == null, "GSPro connection evidence without payloads");
        Console.WriteLine($"Passed {passed} checks");
        return 0;
    }
}
