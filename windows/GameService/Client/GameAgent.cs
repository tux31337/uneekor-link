#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Threading;
using Microsoft.Win32;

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

    private static string ResidentEvent => @"Local\Uneekor.Link.Game025." +
        Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(Agent.ToUpperInvariant())));

    internal static bool ResidentRunning()
    {
        if (!EventWaitHandle.TryOpenExisting(ResidentEvent, out var signal)) return false;
        using (signal) return signal.WaitOne(0);
    }

#if GAME_AGENT_HOST
    // Only a separate, explicit per-user startup opt-in enables this host.
    // A pre-existing AllowLaunch for the Debug launcher is insufficient.
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string RunName = "Uneekor Link 025";
    private static string? runCommand;
    private static string? Startup()
    {
        using var key = Registry.CurrentUser.OpenSubKey(RunKey);
        return key?.GetValue(RunName, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
    }

    private static string PinnedCommand()
    {
        static string Hash(string file)
        {
            using var stream = File.OpenRead(file);
            return Convert.ToHexString(SHA256.HashData(stream));
        }
        return $"\"{Agent}\" --resident {Hash(Launcher)} {Hash(Path.ChangeExtension(Launcher, ".dll"))}";
    }

    internal static bool Resident => runCommand != null;
    internal static bool StillEnabled() => Resident && Startup() == runCommand &&
        File.Exists(Installed) && !File.Exists(Installed + ".disabled");

    internal static bool CanLaunch(bool verifyFiles = false)
    {
        try
        {
            return StillEnabled() && ReadProfile().AllowLaunch && (!verifyFiles || PinnedCommand() == runCommand);
        }
        catch (Exception) { return false; }
    }

    internal static EventWaitHandle ReserveResident(out bool first)
        => new(false, EventResetMode.ManualReset, ResidentEvent, out first);

    internal static Process? Parent(string[] args)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!Environment.UserInteractive || new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
            !string.Equals(Agent, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        if (Config == Installed && Startup() is string command && command == PinnedCommand())
            runCommand = command;
        if (args is ["--resident", var host, var dll] && Resident &&
            runCommand == $"\"{Agent}\" --resident {host} {dll}") return null;
        if (args is not ["--launcher", var value] || !int.TryParse(value, out int pid))
            throw new UnauthorizedAccessException();
        using var self = Process.GetCurrentProcess();
        var parent = Process.GetProcessById(pid);
        if (parent.SessionId != self.SessionId ||
            !string.Equals(parent.MainModule?.FileName, Launcher, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        return parent;
    }

    private sealed record Profile(Uri Origin, string Agent, string? Ca, bool AllowLaunch);

    private static Profile ReadProfile()
    {
        var profile = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(Installed))!;
        if (profile.Origin != Origin || profile.Ca != null || File.Exists(Installed + ".disabled") ||
            !string.Equals(profile.Agent, Path.Combine(Path.GetDirectoryName(Installed)!, "app",
                "UneekorLinkAgent.exe"), StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        return profile;
    }

    internal static FileStream Acquire(Process? parent)
    {
        string folder = Path.GetDirectoryName(Config)!;
        if (Config == Installed)
        {
            using var setup = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            ReadProfile();
            if (parent == null ? !StillEnabled() : parent.HasExited)
                throw new UnauthorizedAccessException();
            var active = Path.Combine(folder, PcCredential.Active);
            var pending = Path.Combine(folder, PcCredential.Pending);
            if (File.Exists(active) == File.Exists(pending) || (Resident && !File.Exists(active)))
                throw new InvalidDataException();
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
