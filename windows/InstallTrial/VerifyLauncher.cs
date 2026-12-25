using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link.GameUpdates;

namespace Link025
{
    internal sealed partial class Verify
    {
        private bool owner = true;
        private static string Profile(string folder) => Path.Combine(folder, "launcher-version");
        private static string Ticket(string folder, Guid job) => Path.Combine(folder, $"lookup-{job:N}");

        private TrialLauncher Launcher(string fault = "none")
        {
            Start(fault);
            File.WriteAllText(Profile(root), "1.0.0");
            return new TrialLauncher(pc, () => host.Id, () => owner,
                () => File.ReadAllText(Profile(root)), version => File.WriteAllText(Profile(root), version));
        }

        private InstallServiceClient Update(TrialLauncher launcher, int step = 1, Request files = null,
            Action beforeSend = null, Func<UpdateKey, long> check = null)
        {
            files ??= Request.Load(new Package(step), Guid.NewGuid());
            return new InstallServiceClient(launcher, files, new TrialOwner(pc, issuer, check), bytes => {
                Engine.Create(Ticket(root, files.Job), bytes);
                beforeSend?.Invoke();
            });
        }

        // A new launcher process gets no private key, package bytes or start grant.
        internal static void ReadResult(Guid run, int pid, Guid job, string digest, long seq)
        {
            string folder = Folder(run);
            var launcher = new TrialLauncher(Registration.Load(folder), () => pid, () => true,
                () => File.ReadAllText(Profile(folder)), _ => throw new Exception("Lookup wrote profile"));
            var expected = TrialLauncher.KeyFor(launcher.Pc, job, digest);
            var client = InstallServiceClient.Recover(launcher, expected, File.ReadAllBytes(Ticket(folder, job)), seq);
            if (client.Status.JobId != job.ToString("N") || client.Status.Phase != UpdatePhase.Unknown ||
                client.Status.CanCancel || client.Status.CanRetry || client.Status.Seq <= seq)
                throw new Exception("Unexpected recovery state");
            client.Jobs.Start(client.Key);
            client.Jobs.Lookup(client.Key);
            Console.WriteLine($"{client.Status.Phase}|{client.Status.Version}");
        }

        private string Reopen(InstallServiceClient client)
        {
            using var child = Process.Start(new ProcessStartInfo(Program.Self,
                $"verify-lookup {run:N} {host.Id} {client.Key.JobId} {client.Key.ReleaseId} {client.Status.Seq}") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true
            });
            if (!child.WaitForExit(25000) || child.ExitCode != 0) throw new Exception("Client recovery failed");
            return child.StandardOutput.ReadToEnd().Trim();
        }

        private void ResultQueries()
        {
            Start();
            var request = Issue();
            var query = request.ResultQuery(pc, issuer);
            byte[] bytes = query.Encode();
            string Call(byte[] message) => Channel.Call(pc, host.Id, message).GetAwaiter().GetResult();
            Check("query has no files or start grant", bytes.Length.ToString(), "82");
            Check("unknown job query", Call(bytes), "missing");
            Check("lookup creates no state", Directory.GetFileSystemEntries(Path.Combine(root, "state")).Length.ToString(), "0");
            Check("truncated query", Call(bytes.Take(81).ToArray()), "rejected");
            Check("query with injected payload", Call(bytes.Concat(request.Data).ToArray()), "rejected");
            var engine = new Engine(root, pc, false);
            Check("lookup wrong user", engine.Handle(query, "S-1-0-0", pc.Session), "wrong_user");
            Check("lookup wrong session", engine.Handle(query, pc.User, pc.Session + 1), "wrong_session");
            var changed = Request.Decode(bytes);
            changed.Job = Guid.NewGuid();
            Check("lookup changed job", Send(changed), "grant_invalid");
            changed = Request.Decode(bytes);
            changed.Release = new Package(2);
            Check("lookup changed package", Send(changed), "grant_invalid");
            Check("lookup wrong registration", Send(request.ResultQuery(new Registration(), issuer)), "grant_invalid");
            request.Grant = query.Grant;
            request.Expires = 0;
            Check("read signature cannot authorize installation", Send(request), "grant_invalid");
            Check("queries started nothing", Calls(), "");
        }

        private void InstallationGuards()
        {
            Start();
            string state = "idle";
            var safety = new InstallSafety(
                () => state == "session_unknown" ? null : state == "locked",
                () => state switch {
                    "busy" => true, "idle" => false, "error" => throw new IOException(), _ => null
                });
            var launcher = new TrialLauncher(pc, () => host.Id, () => true, () => "1.0.0",
                _ => throw new Exception("Unexpected installation"), safety: safety);
            foreach (var change in new[] { "busy", "unknown", "locked", "session_unknown", "error" })
            {
                var reason = change == "busy" ? "simulator_busy" :
                    change == "locked" ? "session_locked" : "occupancy_unknown";
                state = change;
                try { Update(launcher); throw new Exception("Unsafe download admitted"); }
                catch (InvalidOperationException e) { Check(change + " at admission", e.Message, "Update unavailable"); }
                state = "idle";
                var before = Update(launcher, check: _ => throw new Exception("Unexpected authorization"));
                state = change;
                before.Prepare();
                Check(change + " before permission", before.Status.Reason, reason);
                state = "idle";
                var files = Request.Load(new Package(1), Guid.NewGuid());
                var pending = Update(launcher, files: files, check: _ => { state = change; return long.MaxValue; });
                pending.Prepare();
                Check(change + " before signing", $"{pending.Status.Reason}|{files.Grant == null}", reason + "|True");
                state = "idle";
                var granted = Update(launcher);
                granted.Prepare();
                state = change;
                granted.Jobs.Start(granted.Key);
                Check(change + " after grant", granted.Status.Reason, reason);
                state = "idle";
                var late = Update(launcher, beforeSend: () => state = change);
                late.Prepare();
                late.Jobs.Start(late.Key);
                Check(change + " after durable write", late.Status.Reason, "start_rejected");
                state = "idle";
                var waiting = new TrialLauncher(pc, () => { state = change; return host.Id; },
                    () => true, () => "1.0.0", _ => throw new Exception("Unexpected installation"), safety: safety);
                var connected = Update(waiting);
                connected.Prepare();
                connected.Jobs.Start(connected.Key);
                Check(change + " after pipe connection", connected.Status.Reason, "start_rejected");
                Check(change + " calls", Calls(), "");
            }
            state = "idle";
            var final = Update(launcher);
            final.Prepare();
            Check("guard releases reservation", final.Status.Phase.ToString(), "Permitted");
        }

        private void BeforeProcessStart(string change)
        {
            Start();
            var request = Issue();
            bool Recorded() => File.Exists(Path.Combine(root, "state", "1", "start"));
            if (change == "missing")
            {
                Check("no final observation", Channel.Call(pc, host.Id, request.Encode()).GetAwaiter().GetResult(),
                    "start_rejected");
            }
            else
            {
                var safety = new InstallSafety(() => Recorded() && change == "locked",
                    () => !Recorded() ? false : change switch {
                        "busy" => true, "error" => throw new IOException(), _ => null
                    });
                var launcher = new TrialLauncher(pc, () => host.Id, () => true, () => "1.0.0",
                    _ => throw new Exception("Unexpected installation"), safety: safety);
                var client = Update(launcher);
                client.Prepare();
                client.Jobs.Start(client.Key);
                Check(change + " after protected staging", client.Status.Reason, "start_rejected");
            }
            Check(change + " final record", Recorded().ToString(), "True");
            Start();
            Check(change + " restart cannot apply", Send(request), "recovery_pending");
            Check(change + " final calls", Calls(), "");
        }

        private void LauncherGuards()
        {
            var launcher = Launcher();
            owner = false;
            try { Update(launcher); throw new Exception("Non-owner admitted"); }
            catch (InvalidOperationException e) { Check("non-owner", e.Message, "Update unavailable"); }
            owner = true;
            try { Update(launcher, 2); throw new Exception("Skipped previous release"); }
            catch (InvalidOperationException e) { Check("prior version", e.Message, "Update unavailable"); }
            var canceled = Update(launcher);
            canceled.Jobs.Cancel(canceled.Key);
            canceled.Prepare();
            canceled.Jobs.Start(canceled.Key);
            Check("launcher cancel", canceled.Status.Reason, "canceled");
            var release = new Package(1);
            var missing = Update(launcher, files: new Request { Release = release, Job = Guid.NewGuid() });
            missing.Jobs.Progress(missing.Key, 1, release.ImageSize, release.DataSize);
            missing.PrepareDownloaded();
            Check("missing network files cannot fall back to kit", missing.Status.Reason, "file_corrupt");
            var fetched = Request.Load(new Package(1), Guid.NewGuid());
            var resumed = new InstallServiceClient(launcher, fetched, null, null);
            var partial = resumed.Status with { Seq = 2, Received = 2048 };
            foreach (var invalid in new[] { partial with { JobId = "other" }, partial with { ReleaseId = "other" },
                partial with { Phase = UpdatePhase.Permitted }, partial with { Received = partial.Total } })
                Check("reject invalid transfer state", resumed.Jobs.RestoreDownload(resumed.Key, invalid).ToString(), "False");
            Check("restore transfer", resumed.Jobs.RestoreDownload(resumed.Key, partial).ToString(), "True");
            Check("restart requires explicit resume", $"{resumed.Status.Phase}|{resumed.Status.Seq}", "Interrupted|3");
            resumed.Jobs.Resume(resumed.Key, 3);
            resumed.Jobs.Progress(resumed.Key, 4, fetched.Exe.Length, fetched.Data.Length);
            resumed.PrepareDownloaded();
            resumed.Jobs.Start(resumed.Key);
            Check("restoring transfer cannot restore permission", $"{resumed.Status.Reason}|{fetched.Grant == null}", "permit_denied|True");
            using var waiting = new ManualResetEventSlim();
            using var resume = new ManualResetEventSlim();
            var candidate = Request.Load(new Package(1), Guid.NewGuid());
            int checks = 0;
            var inFlight = Update(launcher, files: candidate, check: _ => {
                Interlocked.Increment(ref checks);
                waiting.Set();
                if (!resume.Wait(5000)) throw new TimeoutException("Permission check blocked controls");
                return long.MaxValue;
            });
            var pendingCheck = Task.Run(() => inFlight.Prepare());
            if (!waiting.Wait(5000)) throw new Exception("Missing permission check");
            InstallServiceClient replacement;
            try
            {
                Check("read during permission check", inFlight.Status.Phase.ToString(), "Verifying");
                var conflict = Update(launcher, check: _ => throw new Exception("Competing permission check"));
                conflict.Prepare();
                Check("reserved before contacting owner", conflict.Status.Reason, "reserved");
                inFlight.PrepareDownloaded();
                Check("one pending permission check", checks.ToString(), "1");
                inFlight.Jobs.Cancel(inFlight.Key);
                replacement = Update(launcher);
                replacement.Prepare();
                Check("cancel releases before late reply", replacement.Status.Phase.ToString(), "Permitted");
            }
            finally { resume.Set(); }
            pendingCheck.GetAwaiter().GetResult();
            inFlight.Jobs.Start(inFlight.Key);
            Check("late approval ignored", $"{inFlight.Status.Reason}|{candidate.Grant == null}", "canceled|True");
            var competing = Update(launcher);
            competing.Prepare();
            Check("late reply preserves newer reservation", competing.Status.Reason, "reserved");
            owner = false;
            replacement.Jobs.Start(replacement.Key);
            Check("rejected start releases reservation", replacement.Status.Reason, "start_rejected");
            owner = true;
            var revoked = Update(launcher);
            owner = false;
            revoked.Prepare();
            Check("owner revoked before grant", revoked.Status.Reason, "permit_denied");
            owner = true;
            foreach (var expiry in new[] { 0L, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() })
            {
                var pending = Request.Load(new Package(1), Guid.NewGuid());
                var refused = Update(launcher, files: pending, check: _ => expiry);
                refused.Prepare();
                refused.Jobs.Start(refused.Key);
                Check($"server permission {expiry}", refused.Status.Reason, "permit_denied");
                Check("no signed grant after denial or expiry", (pending.Grant == null).ToString(), "True");
            }
            var late = Update(launcher, beforeSend: () => owner = false);
            late.Prepare();
            late.Jobs.Start(late.Key);
            Check("owner revoked before send", late.Status.Reason, "start_rejected");
            owner = true;
            var files = Request.Load(new Package(1), Guid.NewGuid());
            files.Data[0] ^= 1;
            var damaged = Update(launcher, files: files);
            damaged.Prepare();
            Check("launcher hash mismatch", damaged.Status.Reason, "file_corrupt");
            Check("no grant for damaged files", (files.Grant == null).ToString(), "True");
            files.Data = Array.Empty<byte>();
            var truncated = Update(launcher, files: files);
            truncated.Prepare();
            Check("launcher length mismatch", truncated.Status.Reason, "file_corrupt");
            var swapped = Request.Load(new Package(1), Guid.NewGuid());
            var wrongJob = Update(launcher, files: swapped);
            swapped.Job = Guid.NewGuid();
            wrongJob.Prepare();
            Check("job swapped before grant", wrongJob.Status.Reason, "permit_denied");
            var changed = Request.Load(new Package(1), Guid.NewGuid());
            var staged = Update(launcher, files: changed);
            staged.Prepare();
            changed.Exe[100] ^= 1;
            staged.Jobs.Start(staged.Key);
            Check("service rechecks image", staged.Status.Reason, "start_rejected");
            var stale = Update(launcher, beforeSend: () => File.WriteAllText(Profile(root), "1.9.0"));
            stale.Prepare();
            stale.Jobs.Start(stale.Key);
            Check("version changed before send", stale.Status.Reason, "start_rejected");
            File.WriteAllText(Profile(root), "1.0.0");
            var noTicket = Update(launcher, beforeSend: () => throw new IOException("checkpoint failed"));
            noTicket.Prepare();
            noTicket.Jobs.Start(noTicket.Key);
            Check("checkpoint failure", noTicket.Status.Reason, "start_rejected");
            InstallServiceClient ended = null;
            ended = Update(launcher, beforeSend: () => ended.Jobs.EndSession(ended.Key));
            ended.Prepare();
            ended.Jobs.Start(ended.Key);
            Check("session ended at send", ended.Status.Phase.ToString(), "Unknown");
            Check("blocked launcher calls", Calls(), "");
        }

        private void LauncherPair()
        {
            var launcher = Launcher();
            using var waiting = new ManualResetEventSlim();
            using var resume = new ManualResetEventSlim();
            var one = Update(launcher, beforeSend: () => {
                waiting.Set();
                if (!resume.Wait(5000)) throw new Exception("Coordinator held its lock during I/O");
            });
            one.Prepare();
            Check("launcher release and bytes", $"{one.Status.Phase}|{one.Status.Percent}", "Permitted|100");
            var start = Task.Run(() => one.Jobs.Start(one.Key));
            if (!waiting.Wait(5000)) throw new Exception("Missing launcher ticket");
            try
            {
                Check("snapshot during send", one.Status.Phase.ToString(), "Permitted");
                one.Jobs.Start(one.Key);
                var conflict = Update(launcher);
                conflict.Prepare();
                Check("competing launcher job", conflict.Status.Reason, "reserved");
                Check("ticket exists before launch", Calls(), "");
            }
            finally { resume.Set(); }
            start.GetAwaiter().GetResult();
            Check("no completion from start response", one.Status.Phase.ToString(), "Installing");
            one.Jobs.Check(one.Key);
            owner = false;
            one.Jobs.Lookup(one.Key);
            Check("no result for revoked owner", one.Status.Phase.ToString(), "Unknown");
            owner = true;
            Start();
            Check("reopen launcher and service", Reopen(one), "Completed|1.1.0");
            one.Jobs.Lookup(one.Key);
            Check("same job after reconnect", one.Status.Version, "1.1.0");
            var query = Request.Decode(File.ReadAllBytes(Ticket(root, Guid.ParseExact(one.Key.JobId, "N"))));
            string receipt = Send(query);
            Check("verified receipt", query.ReadResult(receipt)?.Applied, "1.1.0");
            for (int i = 0; i < 8; i++)
            {
                var fields = receipt.Split('|');
                fields[i] = i == 3 ? "1" : "other";
                Check("receipt field " + i, (query.ReadResult(string.Join("|", fields)) == null).ToString(), "True");
            }
            Check("no completion from an apply reply", (query.ReadResult("applied:1.1.0") == null).ToString(), "True");
            var two = Update(launcher, 2);
            two.Prepare();
            Parallel.For(0, 4, _ => two.Jobs.Start(two.Key));
            two.Jobs.Check(two.Key);
            two.Jobs.Lookup(two.Key);
            Check("second launcher update", two.Status.Version, "1.2.0");
            Check("profile reread", launcher.Version, "1.2.0");
            var ticket = File.ReadAllBytes(Ticket(root, Guid.ParseExact(two.Key.JobId, "N")));
            void RejectTicket(string reason, UpdateKey expected, byte[] candidate)
            {
                try
                {
                    InstallServiceClient.Recover(launcher, expected, candidate, two.Status.Seq);
                    throw new Exception("Bad ticket");
                }
                catch (InvalidDataException e) { Check(reason, e.Message, "Invalid result ticket"); }
            }
            RejectTicket("another valid job ticket", two.Key with { JobId = one.Key.JobId }, ticket);
            RejectTicket("another release ticket", two.Key with { ReleaseId = one.Key.ReleaseId }, ticket);
            RejectTicket("start submitted for recovery", two.Key,
                Request.Issue(pc, issuer, 2, Guid.ParseExact(two.Key.JobId, "N")).Encode());
            owner = false;
            RejectTicket("revoked owner recovery", two.Key, ticket);
            owner = true;
            ticket[20] ^= 1;
            RejectTicket("changed recovery ticket", two.Key, ticket);
            File.Delete(Path.Combine(root, "enabled"));
            Check("read saved result while disabled", Reopen(two), "Completed|1.2.0");
            File.WriteAllText(Path.Combine(root, "state", "2", "fixture.dat"), "bad");
            Check("missing evidence after restart", Reopen(two), "Unknown|");
            Check("launcher pair actual calls", Calls(), "1.1.0,1.2.0");
        }

        private void LauncherRecovery(string point)
        {
            var launcher = Launcher(point);
            var client = Update(launcher);
            client.Prepare();
            client.Jobs.Start(client.Key);
            if (!host.WaitForExit(10000) || host.ExitCode != 25) throw new Exception("Missing service interruption");
            Check(point + " lost reply", client.Status.Phase.ToString(), "Unknown");
            Start();
            client.Jobs.Start(client.Key);
            Check(point + " read-only restart", Reopen(client), point == "saved" ? "RepairRequired|" : "Unknown|");
            Check(point + " profile unchanged", launcher.Version, "1.0.0");
            Check(point + " actual starts", Calls(), point == "recorded" ? "" : "1.1.0");
        }
    }
}
