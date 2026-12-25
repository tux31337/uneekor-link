using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

internal sealed class WindowsProbe
{
    private static readonly string[] Names = [
        "UneekorLauncher", "UneekorLinkAgent", "G3_Main", "G3_Main-Win64-Shipping",
        "Gameday_G", "Gameday_G-Win64-Shipping", "VIEW", "SubVIEW", "GSPLauncher", "GSPro", "GSPconnect",
        "AIMY", "AIMY-Win64-Shipping", "AIMY-Win64-Development",
        "REFINE_Run", "REFINE", "REFINE_LCB", "REFINE_LCD",
        "REFINE+_Run", "REFINE+", "REFINE+_LCB", "REFINE+_LCD"
    ];
    private readonly Dictionary<(int Session, int Pid, long Creation), (int Number, bool Existing)> instances = new();
    private bool baseline = true;

    // PID reuse and an already open window must both be visible in the same observation.
    internal (int Number, bool Existing) Identify(int session, int pid, long creation)
    {
        var key = (session, pid, creation);
        if (!instances.TryGetValue(key, out var instance))
            instances.Add(key, instance = (instances.Count + 1, baseline));
        return instance;
    }

    internal void EndBaseline() => baseline = false;

    private static string? LocalDirectory(object? entry)
    {
        if (entry is not string path || !Path.IsPathFullyQualified(path) ||
            !char.IsAsciiLetter(path[0]) || path[1] != ':') return null;
        if (File.Exists(path)) return Path.GetDirectoryName(Path.GetFullPath(path));
        return Directory.Exists(path) ? Path.GetFullPath(path) : null;
    }

    private static string? ProductDirectory(string product)
    {
        using var key = Registry.CurrentUser.OpenSubKey(@"Software\Uneekor\Software\" + product);
        return LocalDirectory(key?.GetValue("Path"));
    }

    private static string VersionOf(string? root, string file)
    {
        if (root == null) return "unknown";
        var path = Path.Combine(root, file);
        if (!File.Exists(path)) return "unknown";
        var info = FileVersionInfo.GetVersionInfo(path);
        return Version.TryParse(info.ProductVersion, out var version) ? version.ToString() : "unknown";
    }

    // VIEW.exe itself can be launched as a companion. Neither its title nor SubVIEW proves the pairing.
    internal sealed record Installations(string? GameDay, string? View, string? Gspro, string? Aimy,
        string? Refine, string? RefinePlus);

    internal static string Image(string name, string? file, Installations installed)
    {
        var root = name switch
        {
            "VIEW" or "SubVIEW" => installed.View,
            "GSPLauncher" or "GSPro" or "GSPconnect" => installed.Gspro,
            "AIMY" or "AIMY-Win64-Shipping" or "AIMY-Win64-Development" => installed.Aimy,
            "REFINE_Run" or "REFINE" or "REFINE_LCB" or "REFINE_LCD" => installed.Refine,
            "REFINE+_Run" or "REFINE+" or "REFINE+_LCB" or "REFINE+_LCD" => installed.RefinePlus,
            _ => installed.GameDay
        };
        if (root == null || file == null) return "unknown";
        var full = Path.GetFullPath(file);
        bool At(string relative) => string.Equals(Path.Combine(root, relative), full, StringComparison.OrdinalIgnoreCase);
        bool UnderRoot()
        {
            var relative = Path.GetRelativePath(root, full);
            return !relative.StartsWith(@"..\", StringComparison.Ordinal) && !Path.IsPathRooted(relative) &&
                Path.GetFileName(full).Equals(name + ".exe", StringComparison.OrdinalIgnoreCase);
        }
        return name switch
        {
            "AIMY-Win64-Shipping" => UnderRoot() ? "shipping" : "other",
            "AIMY-Win64-Development" => UnderRoot() ? "development" : "other",
            "REFINE+" or "REFINE+_LCB" or "REFINE+_LCD" or "REFINE" or "REFINE_LCB" or "REFINE_LCD" =>
                !UnderRoot() ? "other" : At(name + ".exe") ? "root" : "child",
            "GSPro" when At(@"Core\GSP\GSPro.exe") => "GSP",
            "GSPro" when At(@"Core\GSPv4\GSPro.exe") => "GSPv4",
            "GSPro" => "other",
            "GSPconnect" => At(@"Core\GSPC\GSPconnect.exe") ? "connector" : "other",
            "SubVIEW" => At(@"SubVIEW\SubVIEW.exe") ? "subview" : "other",
            "G3_Main-Win64-Shipping" or "Gameday_G-Win64-Shipping" =>
                At(@"Gameday_G\Binaries\Win64\" + name + ".exe") ? "shipping" : "other",
            _ => At(name + ".exe") ? "root" : "other"
        };
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);

    internal static string Window(string name, string title, string windowClass) => (name, title, windowClass) switch
    {
        ("G3_Main" or "G3_Main-Win64-Shipping" or "Gameday_G" or "Gameday_G-Win64-Shipping",
            "G3_Main" or "Gameday_G", "UnrealWindow") => title + "/UnrealWindow",
        ("VIEW", "VIEW", "UnityWndClass") => "VIEW/UnityWndClass",
        ("AIMY" or "AIMY-Win64-Shipping" or "AIMY-Win64-Development", _, "UnrealWindow")
            when title.TrimEnd() == "AIMY" => "AIMY/UnrealWindow",
        ("AIMY" or "AIMY-Win64-Shipping" or "AIMY-Win64-Development", _, "UnrealWindow")
            when title.TrimEnd() == "AIMY (64-bit Development PCD3D_SM6)" => "AIMY-development/UnrealWindow",
        ("REFINE+_Run" or "REFINE+" or "REFINE+_LCB" or "REFINE+_LCD", "REFINE+", "UnityWndClass" or "AppWindow")
            => "REFINE+/" + windowClass,
        ("REFINE_Run" or "REFINE" or "REFINE_LCB" or "REFINE_LCD", "REFINE", "UnityWndClass" or "AppWindow")
            => "REFINE/" + windowClass,
        ("SubVIEW", "SubVIEW", "UnityWndClass") => "SubVIEW/UnityWndClass",
        ("GSPro", "GSPro", "UnityWndClass") => "GSPro/UnityWndClass",
        ("GSPro" or "GSPLauncher", "GSPro Configuration", _) => "configuration",
        ("GSPconnect", "Uneekor Connect", _) => "connector_window",
        _ => "other"
    };

    private static string MainWindow(Process process, string name)
    {
        var handle = process.MainWindowHandle;
        if (handle == IntPtr.Zero) return "none";
        var cls = new StringBuilder(256);
        var title = process.MainWindowTitle;
        if (GetClassName(handle, cls, cls.Capacity) == 0 ||
            GetWindowThreadProcessId(handle, out var owner) == 0 || owner != process.Id) return "unknown";
        return Window(name, title, cls.ToString());
    }

    internal object Read()
    {
        using var current = Process.GetCurrentProcess();
        using var settings = Registry.CurrentUser.OpenSubKey(@"Software\Uneekor\Launcher");
        object? Setting(string key) => settings?.GetValue("Setting_Software_ThirdParty_" + key);
        string Flag(string key) => Setting(key) switch
        {
            1 => "on",
            0 => "off",
            null when settings != null => "unset",
            _ => "unknown"
        };
        var game = ProductDirectory("GameDay");
        var view = ProductDirectory("VIEW");
        var configured = Setting("Path_GSPro");
        var gspro = LocalDirectory(configured is null or "" ? @"C:\GSProV1" : configured);
        var installed = new Installations(game, view, gspro, ProductDirectory("AIMY"),
            ProductDirectory("REFINE"), ProductDirectory("REFINE+"));
        var additional = settings?.GetValue("Setting_Software_AdditionalSoftware_GSPro") switch
        {
            "View" => "VIEW",
            "Aimy" => "AIMY",
            "" => "none",
            null when settings != null => "unset",
            _ => "unknown"
        };
        var observed = new List<object>();
        foreach (var process in Process.GetProcesses().OrderBy(p => p.Id))
        {
            using (process)
            {
                string? name = null;
                try
                {
                    var processName = process.ProcessName;
                    name = Array.Find(Names, n => n.Equals(processName, StringComparison.OrdinalIgnoreCase));
                    if (name == null) continue;
                    if (process.SessionId != current.SessionId)
                    {
                        observed.Add(new { name, session = "other" });
                        continue;
                    }
                    var id = Identify(process.SessionId, process.Id, process.StartTime.ToFileTimeUtc());
                    var systemApp = name is "UneekorLauncher" or "UneekorLinkAgent";
                    var image = systemApp ? "name_only" : Image(name, process.MainModule?.FileName, installed);
                    var window = systemApp ? "not_checked" : MainWindow(process, name);
                    if (process.HasExited) continue;
                    observed.Add(new { name, instance = id.Number, existing = id.Existing, image, window });
                }
                catch (Exception e) when (e is InvalidOperationException or Win32Exception or NotSupportedException)
                {
                    observed.Add(new { name = name ?? "unidentified", observation = "unknown" });
                }
            }
        }
        EndBaseline();
        return new
        {
            gameDay = VersionOf(game, "G3_Main.exe"),
            view = VersionOf(view, "VIEW.exe"),
            aimy = VersionOf(installed.Aimy, "AIMY.exe"),
            refine = VersionOf(installed.Refine, "REFINE_Run.exe"),
            refinePlus = VersionOf(installed.RefinePlus, "REFINE+_Run.exe"),
            gspro = new
            {
                path = settings == null ? "unknown" : configured is null or "" ? "unset" : "configured",
                autoStart = Flag("AutoStart"),
                autoClose = Flag("AutoClose"),
                withView = Flag("WithView_GSPro"),
                additional
            },
            observed
        };
    }
}
