using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

internal static class LauncherBuild
{
    internal record Build(string State, string? Sha256 = null, bool? ChangedAfterStart = null);

    // The file on disk can be newer than the process. Never infer the in-memory build from its name.
    internal static Build Inspect(string? exe, DateTime? started = null)
    {
        if (exe == null || !Path.IsPathFullyQualified(exe) || !char.IsAsciiLetter(exe[0]) || exe[1] != ':' ||
            !Path.GetFileName(exe).Equals("UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase) ||
            new DriveInfo(exe).DriveType is not (DriveType.Fixed or DriveType.Removable))
            return new("unknown");
        var dll = Path.ChangeExtension(exe, ".dll");
        if (!File.Exists(exe) || !File.Exists(dll)) return new("missing");
        using var file = File.OpenRead(dll);
        return new("present", Convert.ToHexString(SHA256.HashData(file)),
            started.HasValue ? File.GetLastWriteTimeUtc(dll) > started : null);
    }

    internal static object Read()
    {
        var config = Environment.GetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG") ??
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Uneekor", "LinkAgent", "agent.json");
        string? launcher = null;
        if (File.Exists(config))
        {
            using var json = JsonDocument.Parse(File.ReadAllBytes(config));
            if (json.RootElement.TryGetProperty("Launcher", out var path)) launcher = path.GetString();
        }
        var configured = Inspect(launcher);
        var running = new List<object>();
        using var self = Process.GetCurrentProcess();
        foreach (var process in Process.GetProcessesByName("UneekorLauncher"))
        {
            using (process)
            {
                try
                {
                    if (process.SessionId != self.SessionId || process.HasExited) continue;
                    var exe = process.MainModule?.FileName;
                    var disk = Inspect(exe, process.StartTime.ToUniversalTime());
                    bool? samePath = configured.State == "present" && disk.State == "present"
                        ? string.Equals(Path.GetFullPath(launcher!), Path.GetFullPath(exe!), StringComparison.OrdinalIgnoreCase)
                        : null;
                    running.Add(new { samePath, disk });
                }
                catch (Exception error) when (error is InvalidOperationException or Win32Exception or IOException
                    or NotSupportedException or UnauthorizedAccessException)
                {
                    running.Add(new { observation = "unknown" });
                }
            }
        }
        return new { configured, running };
    }
}
