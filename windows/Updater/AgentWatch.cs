using System.Diagnostics;
using System.IO;
using System.Text.Json;
using UneekorLauncher.Link;

namespace Uneekor.Link.Updates;

// Local supervision has no network dependency and cannot finish a replacement.
internal sealed class AgentWatch(string folder)
{
    private sealed record Startup(Release Previous, Release? Candidate, string Running);
    private readonly Stopwatch lastStart = new();

    // Cache only the signed descriptions needed to validate the installed files.
    // A failed cache write must not change an already committed update result.
    internal static void Remember(string folder, Release[] builds, string running)
    {
        var path = Path.Combine(folder, "startup.json");
        var update = Path.Combine(folder, "update");
        try
        {
            var current = builds.Single(b => b.Id == running);
            var startup = new Startup(current, null, running);
            if (Directory.Exists(update))
            {
                var record = JsonSerializer.Deserialize<AgentUpdate.Attempt>(
                    File.ReadAllBytes(Path.Combine(update, "attempt.json")));
                if (record == null || record.Phase is not (UpdatePhase.Committed or UpdatePhase.Reverted) ||
                    current.Build != (record.Phase == UpdatePhase.Committed ? record.Candidate : record.Previous)) return;
                startup = new Startup(builds.Single(b => b.Build == record.Previous),
                    builds.Single(b => b.Build == record.Candidate), running);
            }
            var bytes = JsonSerializer.SerializeToUtf8Bytes(startup);
            if (File.Exists(path) && bytes.SequenceEqual(File.ReadAllBytes(path))) return;
            using (var file = File.Open(path + ".tmp", FileMode.Create, FileAccess.Write, FileShare.None))
            {
                file.Write(bytes);
                file.Flush(true);
            }
            File.Move(path + ".tmp", path, true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException)
        {
            Console.Error.WriteLine("startup-cache-unavailable");
        }
    }

    internal static string? VerifiedBuild(string folder, Settings settings)
    {
        try
        {
            var startup = JsonSerializer.Deserialize<Startup>(File.ReadAllBytes(Path.Combine(folder, "startup.json")))
                ?? throw new InvalidDataException();
            startup.Previous.Verify(settings.PublicKey);
            startup.Candidate?.Verify(settings.PublicKey);
#if MANAGED_SETUP
            if (!ManagedSetup.Accepts(startup.Running)) return null;
#endif
            var build = AgentUpdate.LoginBuild(folder, startup.Previous.Build, startup.Candidate?.Build);
            return build != null && build.Id == startup.Running ? build.Id : null;
        }
        catch (Exception) { return null; } // Missing or invalid local proof requires a full policy check.
    }

    private bool Trusted(AgentPipe pipe, Settings settings)
    {
#if MANAGED_SETUP
        // Before QR enrollment the installed Agent and the login tool are copies
        // of the same installer. A partial replacement must never use this fallback.
        if (!Directory.Exists(Path.Combine(folder, "update")) &&
            AgentBuild.Hash(pipe.Agent) == AgentBuild.Hash(Environment.ProcessPath!)) return true;
#endif
        return VerifiedBuild(folder, settings) != null;
    }

    internal void Check()
    {
        if (lastStart.IsRunning && lastStart.Elapsed < TimeSpan.FromMinutes(1)) return;
        try
        {
            var pipe = Program.LoadPipe(folder);
            if (Host.IsRunning(pipe)) return;
            using var updater = File.Open(Path.Combine(folder, "updater.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            using var setup = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            var settings = Program.LoadSettings(folder);
            var config = JsonSerializer.Deserialize<Profile>(File.ReadAllBytes(AgentPipe.Config)) ?? throw new InvalidDataException();
            var origin = Feed.CheckProfile(folder, config, settings);
            var active = Path.Combine(folder, PcCredential.Active);
            var pending = Path.Combine(folder, PcCredential.Pending);
            if (File.Exists(active) == File.Exists(pending)) return;
            PcCredential.Read(File.Exists(active) ? active : pending, PcCredential.Scope(origin));
            using var executable = File.OpenRead(pipe.Agent);
            if (!Trusted(pipe, settings) || pipe != AgentPipe.Load() || Host.IsRunning(pipe)) return;
            // Never use AgentRestart.Acquire for a liveness check. It signals the owner to exit.
            using (File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) { }
            lastStart.Restart();
            Host.Launch(pipe);
        }
        catch (Exception)
        {
            // A busy installer, missing proof or invalid profile must not stop normal policy recovery.
        }
    }
}
