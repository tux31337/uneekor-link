using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace UneekorLauncher.Link;

internal sealed record AgentBuild(string Id, string Digest)
{
    internal static string Hash(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream));
    }

    internal bool Matches(string path) => File.Exists(path) && Hash(path) == Digest;
}

internal enum AgentStart { Ready, Failed, Crashed, Timeout, Stopped, Waiting, Rejected }

internal interface IUpdateHost
{
    FileStream StopAndLock();
    AgentStart Start(AgentBuild expected);
    AgentStart Probe(AgentBuild expected);
}

internal interface ITransitionCheck
{
    bool CanBegin();
    bool Unchanged();
}

[JsonConverter(typeof(JsonStringEnumConverter<UpdatePhase>))]
internal enum UpdatePhase { Manual, Prepared, Restoring, StartingPrevious, Committed, Reverted, Paused, WaitingForConnection, Deferred }

internal enum UpdatePoint { Checking, Prepared, Stopped, Replaced, Ready, Committed, Restored }

// One isolated A -> B attempt. The trusted pair comes from the caller, never from the recovery file.
internal sealed class AgentUpdate(string profile, AgentBuild previous, AgentBuild candidate,
    IUpdateHost host, Action<UpdatePoint>? checkpoint = null)
{
    private sealed record Attempt(AgentBuild Previous, AgentBuild Candidate, UpdatePhase Phase);

    private readonly string target = Path.Combine(profile, "app", "UneekorLinkAgent.exe");
    private readonly string folder = Path.Combine(profile, "update");
    private string State => Path.Combine(folder, "attempt.json");
    private string Backup => Path.Combine(folder, "previous.exe");
    private string Staged => Path.Combine(folder, "candidate.exe");

    private FileStream LockSetup() => File.Open(Path.Combine(profile, "setup.lock"),
        FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);

    private UpdatePhase Save(UpdatePhase phase)
    {
        var temp = Path.Combine(folder, Path.GetRandomFileName());
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(stream, new Attempt(previous, candidate, phase));
                stream.Flush(true);
            }
            File.Move(temp, State, overwrite: true);
            return phase;
        }
        finally { File.Delete(temp); }
    }

    internal UpdatePhase Apply(string source, ITransitionCheck? transition = null, Func<UpdatePoint, bool>? canReplace = null)
    {
        using var setup = LockSetup();
        // A new installation check must never resume a different attempt or stop A on a failed read.
        if (transition != null && (File.Exists(State) || !transition.CanBegin())) return UpdatePhase.Deferred;
        if (canReplace?.Invoke(UpdatePoint.Checking) == false) return UpdatePhase.Deferred;
        var createdFolder = !Directory.Exists(folder);
        Directory.CreateDirectory(folder);
        if (File.Exists(State)) return Resume();
        if (File.Exists(Backup) || previous.Id == candidate.Id || previous.Digest == candidate.Digest ||
            !previous.Matches(target)) return Save(UpdatePhase.Manual);

        using (var input = File.OpenRead(source))
        using (var output = File.Create(Staged))
        {
            input.CopyTo(output);
            output.Flush(true);
        }
        if (!candidate.Matches(Staged)) throw new InvalidDataException("Candidate digest mismatch");
        if (transition != null && !transition.Unchanged()) return Defer(prepared: false);
        // Persist before asking A to stop. After a crash the EXE and backup disambiguate the rename.
        Save(UpdatePhase.Prepared);
        checkpoint?.Invoke(UpdatePoint.Prepared);
        if (canReplace?.Invoke(UpdatePoint.Prepared) == false) return Defer(prepared: true);
        bool deferred;
        var replaced = false;
        using (host.StopAndLock())
        {
            checkpoint?.Invoke(UpdatePoint.Stopped);
            if (!previous.Matches(target) || !candidate.Matches(Staged) ||
                (transition != null && !transition.Unchanged())) return Save(UpdatePhase.Manual);
            deferred = canReplace?.Invoke(UpdatePoint.Stopped) == false;
            if (!deferred)
            {
                try
                {
                    File.Replace(Staged, target, Backup);
                    replaced = true;
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    // Replace can fail after moving a file. Restore inspects the pair before restarting.
                }
            }
        }
        if (deferred)
        {
            // A new session may have started while A was exiting. B was never installed.
            if (host.Start(previous) is not (AgentStart.Ready or AgentStart.Waiting)) return Save(UpdatePhase.Manual);
            return Defer(prepared: true);
        }
        if (!replaced || !candidate.Matches(target)) return Restore();
        checkpoint?.Invoke(UpdatePoint.Replaced);
        if (!previous.Matches(Backup)) return Save(UpdatePhase.Manual);

        var start = host.Start(candidate);
        if (start is AgentStart.Crashed or AgentStart.Timeout)
        {
            using (host.StopAndLock())
                if (!candidate.Matches(target)) return Save(UpdatePhase.Manual);
            start = host.Start(candidate);
        }
        return Confirm(start);

        UpdatePhase Defer(bool prepared)
        {
            File.Delete(Staged);
            if (prepared) File.Delete(State);
            // Login treats an update directory without an attempt as interrupted recovery.
            if (createdFolder) Directory.Delete(folder);
            return UpdatePhase.Deferred;
        }
    }

    private UpdatePhase Confirm(AgentStart start)
    {
        if (start == AgentStart.Stopped) return Save(UpdatePhase.Paused);
        if (start == AgentStart.Rejected)
        {
            host.StopAndLock().Dispose();
            return Save(UpdatePhase.Manual);
        }
        if (start is not (AgentStart.Ready or AgentStart.Waiting)) return Restore();
        if (start == AgentStart.Ready) checkpoint?.Invoke(UpdatePoint.Ready);
        if (!candidate.Matches(target) || !previous.Matches(Backup))
        {
            host.StopAndLock().Dispose();
            return Save(UpdatePhase.Manual);
        }
        if (start == AgentStart.Waiting) return Save(UpdatePhase.WaitingForConnection);
        Save(UpdatePhase.Committed);
        checkpoint?.Invoke(UpdatePoint.Committed);
        return UpdatePhase.Committed;
    }

    internal UpdatePhase Recover()
    {
        using var setup = LockSetup();
        return Resume();
    }

    private Attempt? ReadAttempt()
    {
        Attempt? attempt;
        try { attempt = JsonSerializer.Deserialize<Attempt>(File.ReadAllBytes(State)); }
        catch (Exception e) when (e is JsonException or IOException or UnauthorizedAccessException)
        {
            return null;
        }
        return attempt?.Previous == previous && attempt.Candidate == candidate ? attempt : null;
    }

    // Caller holds setup.lock. Login must never complete or undo an interrupted replacement.
    internal AgentBuild? LoginBuild()
    {
        if (!Directory.Exists(folder)) return previous.Matches(target) ? previous : null;
        return ReadAttempt()?.Phase switch
        {
            UpdatePhase.Committed when candidate.Matches(target) && previous.Matches(Backup) => candidate,
            UpdatePhase.Reverted when previous.Matches(target) => previous,
            _ => null
        };
    }

    private UpdatePhase Resume()
    {
        return ReadAttempt()?.Phase switch
        {
            UpdatePhase.Prepared or UpdatePhase.Restoring => Restore(),
            // A communication outage alone must neither replace B nor release its backup.
            UpdatePhase.WaitingForConnection when candidate.Matches(target) && previous.Matches(Backup)
                => Confirm(host.Probe(candidate)),
            UpdatePhase.Committed when candidate.Matches(target) => UpdatePhase.Committed,
            UpdatePhase.Reverted when previous.Matches(target) => UpdatePhase.Reverted,
            UpdatePhase.Paused when candidate.Matches(target) && previous.Matches(Backup) => UpdatePhase.Paused,
            // Includes an interruption during the one allowed recovery launch.
            _ => UpdatePhase.Manual
        };
    }

    private UpdatePhase Restore()
    {
        using (host.StopAndLock())
        {
            if (!previous.Matches(target))
            {
                if (!candidate.Matches(target) || !previous.Matches(Backup)) return Save(UpdatePhase.Manual);
                Save(UpdatePhase.Restoring);
                try { File.Replace(Backup, target, null); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                {
                    return Save(UpdatePhase.Manual);
                }
                checkpoint?.Invoke(UpdatePoint.Restored);
            }
            if (!previous.Matches(target)) return Save(UpdatePhase.Manual);
            Save(UpdatePhase.StartingPrevious);
        }
        if (host.Start(previous) == AgentStart.Ready) return Save(UpdatePhase.Reverted);
        host.StopAndLock().Dispose();
        return Save(UpdatePhase.Manual);
    }
}
