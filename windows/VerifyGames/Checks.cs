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

        Check(LauncherBuild.Inspect(null).State == "unknown" &&
              LauncherBuild.Inspect(@"\\other\share\UneekorLauncher.exe").State == "unknown" &&
              LauncherBuild.Inspect(@"C:\private\Other.exe").State == "unknown", "local launcher paths only");
        var folder = Directory.CreateTempSubdirectory("link-build-test-");
        var exe = Path.Combine(folder.FullName, "UneekorLauncher.exe");
        var dll = Path.ChangeExtension(exe, ".dll");
        try
        {
            File.WriteAllText(exe, "test");
            Check(LauncherBuild.Inspect(exe).State == "missing", "missing DLL");
            File.WriteAllText(dll, "abc");
            var checkedBuild = LauncherBuild.Inspect(exe, DateTime.UnixEpoch);
            Check(checkedBuild.Sha256 == "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD" &&
                checkedBuild.ChangedAfterStart == true && LauncherBuild.Inspect(exe, DateTime.MaxValue).ChangedAfterStart == false &&
                !checkedBuild.ToString().Contains(folder.Name), "disk digest and possible change after start without path");
        }
        finally
        {
            File.Delete(dll);
            File.Delete(exe);
            folder.Delete();
        }
        var probe = new WindowsProbe();
        var first = probe.Identify(1, 10, 100);
        probe.EndBaseline();
        Check(first.Existing && first == probe.Identify(1, 10, 100), "baseline survives a window change");
        var second = probe.Identify(1, 10, 200);
        Check(!second.Existing && second.Number != first.Number, "PID reuse after restart");
        Check(second.Number != probe.Identify(2, 10, 200).Number, "different Windows session");

        var installs = new WindowsProbe.Installations(@"C:\GameDay", @"C:\VIEW", @"C:\GSProV1", @"C:\AIMY",
            @"C:\REFINE", @"C:\REFINE+");
        string Image(string product, string file) => WindowsProbe.Image(product, file, installs);
        Check(Image("AIMY", @"C:\AIMY\AIMY.exe") == "root" &&
              Image("AIMY-Win64-Development", @"C:\AIMY\Binaries\Win64\AIMY-Win64-Development.exe") == "development" &&
              Image("AIMY-Win64-Shipping", @"C:\AIMY\build\AIMY-Win64-Shipping.exe") == "shipping" &&
              Image("AIMY-Win64-Shipping", @"C:\AIMY-old\AIMY-Win64-Shipping.exe") == "other",
              "AIMY installation and child builds");
        Check(WindowsProbe.Window("AIMY", "AIMY", "UnrealWindow") == "AIMY/UnrealWindow" &&
              WindowsProbe.Window("AIMY-Win64-Development", "AIMY (64-bit Development PCD3D_SM6)  ", "UnrealWindow")
                  == "AIMY-development/UnrealWindow" &&
              WindowsProbe.Window("AIMY", "AIMY", "UnityWndClass") == "other" &&
              WindowsProbe.Window("AIMY", "AIMY private", "UnrealWindow") == "other", "AIMY window allowlist");
        Check(Image("REFINE+_Run", @"C:\REFINE+\REFINE+_Run.exe") == "root" &&
              Image("REFINE+_LCB", @"C:\REFINE+\x\REFINE+_LCB.exe") == "child" &&
              Image("REFINE+_LCD", @"C:\REFINE\REFINE+_LCD.exe") == "other" &&
              WindowsProbe.Window("REFINE+", "REFINE+", "AppWindow") == "REFINE+/AppWindow" &&
              WindowsProbe.Window("REFINE_LCD", "REFINE+", "UnityWndClass") == "other" &&
              WindowsProbe.Window("REFINE", "REFINE", "UnityWndClass") == "REFINE/UnityWndClass",
              "Refine and Refine+ never confirm each other");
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
        Check(Read($"Connected client={game}, software=Aimy")?.Product == "AIMY" &&
              Read($"Connected client={view}, software=RefinePlus")?.Product == "Refine+" &&
              Read($"Received client={game}, id=private, method=app_info, type=null")?.Product == "AIMY" &&
              Read($"Connected client={game}, software=Refine")?.Product == "Refine",
              "AIMY and both Refine connections keep separate labels");
        LauncherLog.Entry? Connector(string text) => log.Read("2026-12-17 23:30:33Z [INF] [ThirdParty:GSPro] " + text);
        Check(Connector("App lookup found=False")?.Signal == "connector_window_missing" &&
              Connector("Connection result connected=True")?.Signal == "tcp_connected" &&
              Connector("Quit requested")?.Signal == "connector_quit_requested" &&
              Connector("Message received message=private") == null, "GSPro connection evidence without payloads");
        Console.WriteLine($"Passed {passed} checks");
        return 0;
    }
}
