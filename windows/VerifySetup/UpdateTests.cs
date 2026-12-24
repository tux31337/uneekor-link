using System.Diagnostics;
using System.IO;
using System.Text.Json;
using UneekorLauncher.Link;
using Fault = UpdateHost.Fault;

internal static class UpdateTests
{
    private sealed class PowerLoss : Exception { }

    internal static bool IsTrial(string config)
    {
        var folder = new DirectoryInfo(Path.GetDirectoryName(config)!);
        return folder.Parent?.FullName == Path.TrimEndingDirectorySeparator(Path.GetTempPath()) &&
            folder.Name.StartsWith("link023-", StringComparison.Ordinal) && Path.GetFileName(config) == "agent.json";
    }

    private static void Check(bool ok, string label)
    {
        if (!ok) throw new InvalidOperationException(label);
    }

    internal static void Run()
    {
        var temp = Directory.CreateTempSubdirectory("link023-");
        var config = Path.Combine(temp.FullName, "agent.json");
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG", config);
        try
        {
            Check(AgentPipe.Config == config && IsTrial(config), "profile isolation");
            Verify(temp.FullName);
        }
        finally
        {
            if (IsTrial(config)) temp.Delete(true);
        }
    }

    private static void Verify(string folder)
    {
        var a = Environment.ProcessPath!;
        var b = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "B", "VerifySetup.exe"));
        AgentBuild Build(string file, string version)
        {
            var info = FileVersionInfo.GetVersionInfo(file);
            Check(info.OriginalFilename == "VerifySetup.dll" && info.FileVersion == version, "expected fixture build");
            return new(version, AgentBuild.Hash(file));
        }
        var old = Build(a, "1.0.0.0");
        var next = Build(b, "2.0.0.0");
        var target = SeoulSetup.InstalledPath;
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        var update = Path.Combine(folder, "update");
        var backup = Path.Combine(update, "previous.exe");
        var state = Path.Combine(update, "attempt.json");
        var config = AgentPipe.Config;
        File.WriteAllBytes(config, JsonSerializer.SerializeToUtf8Bytes(new {
            Agent = target, Launcher = a, SeoulSetup.Origin, AllowLaunch = true
        }));
        PcCredential.CreatePending(folder, new(SeoulSetup.Origin));
        var key = Path.Combine(folder, PcCredential.Pending);
        var journal = Directory.CreateDirectory(Path.Combine(folder, Guid.NewGuid().ToString("D"))).FullName;
        var done = Guid.NewGuid();
        var pending = Guid.NewGuid();
        using (var log = new Journal(journal))
        {
            log.Save(done, new("window_visible", 123));
            log.Acknowledge(done);
            log.Begin(pending, true);
        }
        string[] Snapshot() => new[] { config, key, Path.Combine(journal, $"{done:D}.done"),
            Path.Combine(journal, $"{pending:D}.pending"), a, b }.Select(AgentBuild.Hash).ToArray();
        var original = Snapshot();

        void Preserved()
        {
            Check(Snapshot().SequenceEqual(original), "profile, key, journal and fixtures unchanged");
            Check(Directory.GetFiles(folder, "*.dpapi").Single() == key, "exactly one unchanged key");
            using var log = new Journal(journal);
            Check(log.Begin(done)?.kind == "window_visible" && log.Begin(pending, true) is
                { kind: "interrupted", game_start: true }, "no replay after replacement");
        }

        void Prepare()
        {
            if (Directory.Exists(update)) Directory.Delete(update, true);
            File.Copy(a, target, overwrite: true);
        }

        void Trial(string name, UpdatePhase expected, string launches, Fault fault = Fault.None,
            Fault recovery = Fault.None, UpdatePoint? interrupt = null, bool invalidExe = false)
        {
            Prepare();
            var source = b;
            var build = next;
            if (invalidExe)
            {
                source = Path.Combine(folder, "invalid.exe");
                File.WriteAllText(source, "not a Windows executable");
                build = next with { Digest = AgentBuild.Hash(source) };
            }
            using var host = new UpdateHost(folder) { CandidateFault = fault, PreviousFault = recovery };
            if (recovery == Fault.None)
            {
                Check(host.Start(old) == AgentStart.Ready, "A initially running");
                host.Starts.Clear();
            }
            var action = new AgentUpdate(folder, old, build, host, point =>
            {
                if (point is UpdatePoint.Replaced or UpdatePoint.Ready or UpdatePoint.Committed)
                    Check(old.Matches(backup) && build.Matches(target), "A retained while B is under observation");
                if (point == interrupt) throw new PowerLoss();
            });
            UpdatePhase result;
            try
            {
                result = action.Apply(source);
                Check(interrupt == null, "interruption reached");
            }
            catch (PowerLoss)
            {
                host.StopAndLock().Dispose();
                Check(action.LoginBuild() == (interrupt == UpdatePoint.Committed ? build : null),
                    $"{name} login before recovery");
                result = new AgentUpdate(folder, old, build, host).Recover();
            }
            Check(result == expected, $"{name} returned {result}");
            var installed = expected is UpdatePhase.Committed or UpdatePhase.Paused ? build : old;
            Check(installed.Matches(target), "installed EXE");
            var afterRestart = new AgentUpdate(folder, old, build, host);
            Check(afterRestart.LoginBuild() == (expected is UpdatePhase.Committed or UpdatePhase.Reverted ? installed : null),
                $"{name} login after recovery");
            Check(afterRestart.Apply(source) == expected, "same deployment must not run again");
            var actual = string.Concat(host.Starts.Select(id => id == old.Id ? 'A' : 'B'));
            Check(actual == launches, $"{name} starts {actual}");
            Preserved();
            Console.WriteLine($"PASS {name}: {result} ({actual})");
        }

        Trial("pending profile", UpdatePhase.Committed, "B");
        var active = Path.Combine(folder, PcCredential.Active);
        File.Move(key, active);
        key = active;
        Trial("registered profile", UpdatePhase.Committed, "B");
        Trial("cannot start", UpdatePhase.Reverted, "BA", invalidExe: true);
        Trial("unexpected build", UpdatePhase.Reverted, "BA", Fault.WrongBuild);
        Trial("two crashes", UpdatePhase.Reverted, "BBA", Fault.Crash);
        Trial("two readiness timeouts", UpdatePhase.Reverted, "BBA", Fault.Timeout);
        Trial("clean exit", UpdatePhase.Paused, "B", Fault.Stop);
        Trial("both unhealthy", UpdatePhase.Manual, "BA", Fault.WrongBuild, Fault.Crash);
        Trial("before replace", UpdatePhase.Reverted, "A", interrupt: UpdatePoint.Prepared);
        Trial("after replace", UpdatePhase.Reverted, "A", interrupt: UpdatePoint.Replaced);
        Trial("before commit", UpdatePhase.Reverted, "BA", interrupt: UpdatePoint.Ready);
        Trial("after commit", UpdatePhase.Committed, "B", interrupt: UpdatePoint.Committed);
        Trial("during recovery", UpdatePhase.Reverted, "BA", Fault.WrongBuild, interrupt: UpdatePoint.Restored);

        Prepare();
        using (var host = new UpdateHost(folder))
        {
            var interrupted = new AgentUpdate(folder, old, next, host, point =>
            {
                if (point == UpdatePoint.Ready) throw new PowerLoss();
            });
            try { interrupted.Apply(b); throw new Exception("expected interruption with B running"); }
            catch (PowerLoss) { }

            var retry = new AgentUpdate(folder, old, next, host);
            var record = AgentBuild.Hash(state);
            void RejectResume(string? pending)
            {
                Check(retry.Recover(pending) == UpdatePhase.Manual &&
                    AgentBuild.Hash(state) == record && host.Running && retry.LoginBuild() == null,
                    "ambiguous live replacement must remain untouched");
            }
            RejectResume(null);
            RejectResume(old.Id);
            File.WriteAllText(backup, "damaged");
            RejectResume(next.Id);
            File.Copy(a, backup, overwrite: true);
            Check(retry.Recover(next.Id) == UpdatePhase.Committed && retry.LoginBuild() == next,
                "resume confirmation with matching ticket, running B and A backup");
            Check(host.Running && host.Starts.SequenceEqual([next.Id]), "no restart during confirmation");
            Preserved();
            Console.WriteLine("PASS live B confirmation requires the pending release and intact backup, one B start");
        }

        Prepare();
        using (var host = new UpdateHost(folder))
        {
            Directory.CreateDirectory(update);
            File.Move(target, backup);
            File.Copy(b, target);
            var waiting = new AgentUpdate.Attempt(old, next, UpdatePhase.WaitingForConnection);
            File.WriteAllBytes(state, JsonSerializer.SerializeToUtf8Bytes(waiting));
            var record = AgentBuild.Hash(state);
            var retry = new AgentUpdate(folder, old, next, host);
            Check(retry.Recover() == UpdatePhase.Manual && retry.Recover(old.Id) == UpdatePhase.Manual,
                "cold restart requires a ticket for B");
            File.WriteAllText(backup, "damaged");
            Check(retry.Recover(next.Id) == UpdatePhase.Manual && host.Starts.Count == 0 &&
                AgentBuild.Hash(state) == record, "check A backup before starting B");
            File.Copy(a, backup, overwrite: true);
            Check(retry.Recover(next.Id) == UpdatePhase.Committed && retry.LoginBuild() == next &&
                host.Running && host.Starts.SequenceEqual([next.Id]) && host.ProbeCount == 1,
                "start and confirm waiting B once");
            Preserved();
            Console.WriteLine("PASS cold B recovery checks the ticket and A backup before launch");
        }

        void OccupiedDuringUpdate(bool afterStop)
        {
            Prepare();
            using var host = new UpdateHost(folder);
            Check(host.Start(old) == AgentStart.Ready, "A running before occupancy change");
            host.Starts.Clear();
            var occupied = false;
            var action = new AgentUpdate(folder, old, next, host, point =>
            {
                if (point == (afterStop ? UpdatePoint.Stopped : UpdatePoint.Prepared)) occupied = true;
                Check(point != UpdatePoint.Replaced, "occupied bay must prevent replacement");
            });
            var result = action.Apply(b, canReplace: _ => !occupied);
            Check(occupied && result == UpdatePhase.Deferred, "late occupancy deferred");
            Check(host.Running && host.Starts.SequenceEqual(afterStop ? [old.Id] : Array.Empty<string>()),
                "only restart A if already stopped");
            Check(!Directory.Exists(update) && old.Matches(target), "no interrupted attempt on deferral");
            var retry = new AgentUpdate(folder, old, next, host);
            Check(retry.LoginBuild() == old, "A still available for login");
            Check(retry.Apply(b, canReplace: _ => true) == UpdatePhase.Committed, "apply after bay cleared");
            Check(retry.Recover() == UpdatePhase.Committed && host.Starts.Count(id => id == next.Id) == 1,
                "one B after bay cleared");
            Preserved();
            Console.WriteLine("PASS occupancy change " + (afterStop ? "during" : "before") + " A shutdown, one B after release");
        }
        OccupiedDuringUpdate(afterStop: false);
        OccupiedDuringUpdate(afterStop: true);

        Prepare();
        using (var host = new UpdateHost(folder))
        {
            Check(host.Start(old) == AgentStart.Ready, "A running before first swap");
            var first = new AgentUpdate(folder, old, next, host);
            Check(first.Apply(b) == UpdatePhase.Committed, "B committed before rollback");
            var prior = new AgentUpdate.Attempt(old, next, UpdatePhase.Committed);
            var record = AgentBuild.Hash(state);
            var rollback = new AgentUpdate(folder, next, old, host);
            foreach (var denied in new[] { UpdatePoint.Checking, UpdatePoint.Prepared, UpdatePoint.Stopped })
            {
                host.Starts.Clear();
                var result = rollback.Apply(a, canReplace: point => point != denied, prior: prior);
                Check(result == UpdatePhase.Deferred && host.Running, "rollback deferred at " + denied);
                Check(host.Starts.SequenceEqual(denied == UpdatePoint.Stopped ? [next.Id] : Array.Empty<string>()),
                    "only restart B if stopped");
                Check(AgentBuild.Hash(state) == record && first.LoginBuild() == next, "B and A backup preserved");
                Preserved();
                Console.WriteLine("PASS prior record, backup and login after deferral at " + denied);
            }
            File.WriteAllText(state, "{");
            Check(rollback.Apply(a, canReplace: _ => throw new Exception("reserved with changed record"), prior: prior)
                == UpdatePhase.Manual && File.ReadAllText(state) == "{" && old.Matches(backup) && next.Matches(target),
                "a changed record must not be archived");
            Console.WriteLine("PASS changed prior record prevents reservation");
        }

        Prepare();
        using var guard = new UpdateHost(folder);
        var guarded = new AgentUpdate(folder, old, next, guard);
        try { guarded.Apply(a); throw new Exception("invalid candidate accepted"); }
        catch (InvalidDataException) { }
        using (File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            try { guarded.Apply(b); throw new Exception("concurrent setup accepted"); }
            catch (IOException) { }
        }
        Check(old.Matches(target) && guard.Starts.Count == 0 && !File.Exists(state), "preflight unchanged");
        using (File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
        {
            try { guarded.Apply(b); throw new Exception("busy profile replaced"); }
            catch (IOException) { }
        }
        Check(old.Matches(target) && guard.Starts.Count == 0 && !File.Exists(backup), "busy Agent unchanged");
        Check(guarded.Recover() == UpdatePhase.Reverted, "A available after lock release");
        guard.StopAndLock().Dispose();
        Prepare();
        using (File.OpenRead(target))
            Check(guarded.Apply(b) == UpdatePhase.Reverted && old.Matches(target), "locked target");
        guard.StopAndLock().Dispose();
        Check(guard.Starts.SequenceEqual([old.Id, old.Id]), "only previous Agent after lock release");
        guard.Starts.Clear();
        Console.WriteLine("PASS candidate digest, setup and Agent locks, locked target");

        Prepare();
        var damaged = new AgentUpdate(folder, old, next, guard, point =>
        {
            if (point == UpdatePoint.Replaced) File.WriteAllText(backup, "damaged");
        });
        Check(damaged.Apply(b) == UpdatePhase.Manual && next.Matches(target), "damaged backup");
        Check(guarded.Recover() == UpdatePhase.Manual, "no second attempt after damaged backup");
        File.WriteAllText(state, "{");
        Check(guarded.Recover() == UpdatePhase.Manual && guard.Starts.Count == 0, "damaged state");
        File.Delete(state);
        Check(guarded.Recover() == UpdatePhase.Manual && guarded.Apply(b) == UpdatePhase.Manual, "missing state");
        Preserved();
        Console.WriteLine("PASS corrupted backup and state stop automatic starts");
    }
}
