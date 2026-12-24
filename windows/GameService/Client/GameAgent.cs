#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Text.Json;

namespace UneekorLauncher.Link;

// Normal user process. The SCM service never reads QR credentials, agent.json or a phone token.
internal static class GameAgent
{
    internal static readonly Uri Origin = new("https://54.180.163.150/shared/");
    private static readonly string Home = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Uneekor");
    private static readonly string Installed = Path.Combine(Home, "LinkAgent", "agent.json");
    internal static readonly string Config = File.Exists(Installed) ? Installed :
        Path.Combine(Home, "LinkGame025", "Agent", "agent.json");
#if GAME_AGENT_HOST
    private static readonly string DirectoryName = Directory.GetParent(Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory))!.FullName;
#else
    private static readonly string DirectoryName = AppContext.BaseDirectory;
#endif
    internal static string Agent => Path.Combine(DirectoryName, "LinkAgent", "UneekorLinkAgent.exe");
    internal static string Launcher => Path.Combine(DirectoryName, "UneekorLauncher.exe");
    internal static string Downloads => Path.Combine(Home, "LinkGame025", "Downloads");

#if GAME_AGENT_HOST
    internal static Process Parent(string[] args)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!Environment.UserInteractive || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
            !string.Equals(Agent, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase) ||
            args is not ["--launcher", var value] || !int.TryParse(value, out int pid))
            throw new UnauthorizedAccessException();
        using var self = Process.GetCurrentProcess();
        var parent = Process.GetProcessById(pid);
        if (parent.SessionId != self.SessionId ||
            !string.Equals(parent.MainModule?.FileName, Launcher, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        return parent;
    }

    private sealed record Profile(Uri Origin, string Agent, string? Ca);

    internal static FileStream Acquire(Process parent)
    {
        string folder = Path.GetDirectoryName(Config)!;
        if (Config == Installed)
        {
            using var setup = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            var profile = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(Config))!;
            if (profile.Origin != Origin || profile.Ca != null || parent.HasExited ||
                !string.Equals(profile.Agent, Path.Combine(folder, "app", "UneekorLinkAgent.exe"), StringComparison.OrdinalIgnoreCase))
                throw new UnauthorizedAccessException();
            var active = Path.Combine(folder, PcCredential.Active);
            var pending = Path.Combine(folder, PcCredential.Pending);
            if (File.Exists(active) == File.Exists(pending)) throw new InvalidDataException();
            PcCredential.Read(File.Exists(active) ? active : pending, PcCredential.Scope(Origin));
            // The installed watcher observes this same lease. No copy of the credential,
            // no second session and no replacement of the installed executable or config.
            return AgentRestart.Acquire(folder);
        }
        if (File.Exists(Installed + ".disabled") || File.Exists(Installed)) throw new UnauthorizedAccessException();
        Directory.CreateDirectory(folder);
        var lease = File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        if (!File.Exists(Path.Combine(folder, PcCredential.Active)) && !File.Exists(Path.Combine(folder, PcCredential.Pending)))
            PcCredential.CreatePending(folder, Origin);
        return lease;
    }
#endif
}
