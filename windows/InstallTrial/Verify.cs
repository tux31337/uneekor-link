using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;

namespace Link025
{
    internal sealed partial class Verify : IDisposable
    {
        private static int checks;
        private readonly ECDsaCng issuer = new ECDsaCng(256);
        private readonly Registration pc = new Registration();
        private readonly Guid run = Guid.NewGuid();
        private string root => Folder(run);
        private static string Folder(Guid id) => Path.Combine(Path.GetTempPath(), $"Link025-{id:N}");
        private Process host;

        private Verify()
        {
            Directory.CreateDirectory(Path.Combine(root, "state"));
            pc.PublicKey = issuer.Key.Export(CngKeyBlobFormat.EccPublicBlob);
            pc.Save(root);
            File.WriteAllText(Path.Combine(root, "enabled"), "trial");
        }

        internal static void Host(string root, string fault)
        {
            var pc = Registration.Load(root);
            if (pc.User != Registration.Identity || pc.Session != Process.GetCurrentProcess().SessionId)
                throw new UnauthorizedAccessException();
            var engine = new Engine(root, pc, false);
            engine.Checkpoint = point => {
                if (point != fault) return;
                if (point == "staged")
                {
                    File.WriteAllText(Path.Combine(root, "state", "1", "fixture.dat"), "Link025|1.9.0");
                    return;
                }
                Environment.Exit(25);
            };
            using var stop = new CancellationTokenSource();
            // Give the test token only client rights, even though both processes run as us.
            var listener = Channel.Listen(pc, engine, stop.Token,
                new SecurityIdentifier(WellKnownSidType.NullSid, null));
            if (listener.IsFaulted) listener.GetAwaiter().GetResult();
            Console.WriteLine("ready");
            Console.ReadLine();
            stop.Cancel();
            listener.GetAwaiter().GetResult();
        }

        private void Start(string fault = "none")
        {
            Stop();
            host = Process.Start(new ProcessStartInfo(Program.Self, $"console \"{root}\" {fault}") {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
                RedirectStandardOutput = true
            });
            var ready = host.StandardOutput.ReadLineAsync();
            if (!ready.Wait(10000) || ready.Result != "ready") throw new Exception("Host failed to start");
        }

        private void Stop()
        {
            if (host == null) return;
            if (!host.HasExited)
            {
                host.StandardInput.Close();
                if (!host.WaitForExit(15000)) throw new TimeoutException("Host did not drain");
            }
            if (host.ExitCode != 0 && host.ExitCode != 25) throw new Exception("Unexpected host failure");
            host.Dispose();
            host = null;
        }

        public void Dispose()
        {
            Stop();
            issuer.Dispose();
            Directory.Delete(root, true);
        }

        private Request Issue(int step = 1, int seconds = 15) =>
            Request.Issue(pc, issuer, step, Guid.NewGuid(), seconds);

        private string Send(Request request) =>
            Channel.Call(pc, host.Id, request.Encode(), () => true).GetAwaiter().GetResult();

        private string Calls() => string.Join(",", Directory.GetFiles(root, "calls.log", SearchOption.AllDirectories)
            .OrderBy(path => path).SelectMany(File.ReadAllLines));

        private static void Check(string name, string actual, string expected)
        {
            if (actual != expected) throw new Exception($"{name}: expected '{expected}', got '{actual}'");
            Console.WriteLine($"ok {++checks} {name} {actual}");
        }

        private void Reject()
        {
            Start();
            var engine = new Engine(root, pc, false);
            Check("SID mismatch (injected)", engine.Handle(Issue(), "S-1-0-0", pc.Session), "wrong_user");
            Check("session mismatch (injected)", engine.Handle(Issue(), pc.User, pc.Session + 1), "wrong_session");
            try
            {
                Channel.Call(pc, -1, Issue().Encode()).GetAwaiter().GetResult();
                throw new Exception("accepted wrong server");
            }
            catch (InvalidOperationException e) { Check("pipe peer", e.Message, "wrong_service"); }
            Check("out of order", Send(Issue(2)), "target_changed");
            Check("expired", Send(Issue(seconds: 0)), "expired");
            Check("long grant", Send(Issue(seconds: 60)), "expired");
            var other = new Registration();
            Check("wrong PC", Send(Request.Issue(other, issuer, 1, Guid.NewGuid())), "grant_invalid");
            using var foreign = new ECDsaCng(256);
            Check("wrong issuer", Send(Request.Issue(pc, foreign, 1, Guid.NewGuid())), "grant_invalid");
            var changed = Issue();
            changed.Job = Guid.NewGuid();
            Check("changed job", Send(changed), "grant_invalid");
            var swapped = Issue();
            swapped.Release = new Package(2);
            Check("changed release", Send(swapped), "grant_invalid");
            var exe = Issue();
            exe.Exe[100] ^= 1;
            Check("changed EXE", Send(exe), "file_corrupt");
            var data = Issue();
            data.Data[0] ^= 1;
            Check("changed content", Send(data), "file_corrupt");
            var malformed = Issue().Encode();
            malformed[0] = 3;
            Check("third package", Channel.Call(pc, host.Id, malformed).GetAwaiter().GetResult(), "rejected");
            var truncated = Issue().Encode();
            Check("missing data", Channel.Call(pc, host.Id, truncated.Take(truncated.Length - 1).ToArray())
                .GetAwaiter().GetResult(), "rejected");
            Check("partial job id", Channel.Call(pc, host.Id, truncated.Take(9).ToArray())
                .GetAwaiter().GetResult(), "rejected");
            File.Delete(Path.Combine(root, "enabled"));
            Check("disabled", Send(Issue()), "disabled");
            Check("rejected calls", Calls(), "");
        }

        private void Pair()
        {
            Start();
            var one = Issue();
            var calls = Enumerable.Range(0, 4).Select(_ => Channel.Call(pc, host.Id, one.Encode(), () => true)).ToArray();
            Task.WaitAll(calls);
            foreach (var call in calls) Check("concurrent duplicate", call.Result, "applied:1.1.0");
            Check("first invocation", Calls(), "1.1.0");
            Check("second key", Send(Issue()), "target_changed");
            Check("same job other package", Send(Request.Issue(pc, issuer, 2, one.Job)), "job_conflict");
            Check("first user reread", Register(1), "Link025|1.1.0");
            Start();
            Check("restart replay", Send(one), "applied:1.1.0");
            Check("expired replay reads only", Send(Request.Issue(pc, issuer, 1, one.Job, 0)), "applied:1.1.0");
            Check("second release", Send(Issue(2)), "applied:1.2.0");
            Check("second user reread", Register(2), "Link025|1.2.0");
            Check("two invocations", Calls(), "1.1.0,1.2.0");
            Stop();
            string copy = Path.Combine(root, "state", "1", "fixture.dat");
            File.WriteAllText(copy, "Link025|1.9.0");
            Start();
            Check("changed data after restart", Send(one), "recovery_pending");
            Check("changed data blocks newer result", Send(Issue(2)), "recovery_pending");
            File.WriteAllBytes(copy, one.Data);
            string image = Path.Combine(root, "state", "2", "fixture.exe");
            byte[] original = File.ReadAllBytes(image);
            File.WriteAllBytes(image, one.Exe);
            Check("changed staged image", Send(one), "recovery_pending");
            File.WriteAllBytes(image, original);
            Check("restored evidence", Send(one), "applied:1.1.0");
            File.WriteAllText(Path.Combine(root, "state", "2", "applied.txt"), "wrong");
            Check("inconsistent result", Send(one), "recovery_pending");
            Check("no reinstall", Calls(), "1.1.0,1.2.0");
        }

        private string Register(int step)
        {
            string profile = Path.Combine(root, "test-profile.txt");
            File.Copy(Path.Combine(root, "state", step.ToString(), "applied.txt"), profile, true);
            return File.ReadAllText(profile);
        }

        private void Interrupt(string fault)
        {
            Start(fault);
            var one = Issue();
            if (fault == "staged") Check("tampered protected copy", Send(one), "rejected");
            else
            {
                try { Send(one); throw new Exception("reply unexpectedly received"); }
                catch (IOException) { }
                if (!host.WaitForExit(10000) || host.ExitCode != 25) throw new Exception("missing crash");
            }
            Start();
            string expected = fault == "saved" ? "applied:1.1.0" : "recovery_pending";
            Check(fault + " replay", Send(one), expected);
            Check(fault + " new key", Send(Issue()), fault == "saved" ? "target_changed" : "recovery_pending");
            Check(fault + " invocations", Calls(), fault == "saved" || fault == "exited" ? "1.1.0" : "");
        }

        private void Removal()
        {
            string folder = Path.Combine(root, "installation");
            Directory.CreateDirectory(Path.Combine(folder, "state"));
            pc.Save(folder);
            File.Copy(Program.Self, Path.Combine(folder, "Trial.exe"));
            string enabled = Path.Combine(folder, "enabled");
            File.WriteAllText(enabled, "trial");
            var engine = new Engine(folder, pc, false);
            foreach (int step in new[] { 1, 2 })
                Check("removal fixture", engine.Handle(Issue(step), pc.User, pc.Session), $"applied:1.{step}.0");
            string profile = Path.Combine(root, "user.txt");
            File.Copy(Path.Combine(folder, "state", "2", "applied.txt"), profile);
            try { Guest.RemoveFiles(folder, pc.Id); throw new Exception("removed enabled installation"); }
            catch (InvalidOperationException e) { Check("enabled removal", e.Message, "Unexpected removal state"); }
            File.Delete(enabled);
            try { Guest.RemoveFiles(folder, Guid.NewGuid()); throw new Exception("removed wrong registration"); }
            catch (InvalidOperationException e) { Check("mismatched removal", e.Message, "Unexpected removal state"); }
            string extra = Path.Combine(folder, "state", "2", "unexpected");
            File.WriteAllText(extra, "evidence");
            try { Guest.RemoveFiles(folder, pc.Id); throw new Exception("removed unexpected tree"); }
            catch (InvalidOperationException e) { Check("unknown file prevents removal", e.Message, "Unexpected installation files"); }
            Check("unknown file preserved", File.ReadAllText(extra), "evidence");
            File.Delete(extra);
            Check("calls preserved", Calls(), "1.1.0,1.2.0");
            Guest.RemoveFiles(folder, pc.Id);
            Check("installation files remain", Directory.Exists(folder).ToString(), "False");
            Check("preserved profile", File.ReadAllText(profile), "Link025|1.2.0");
        }

        private void LocalBoundaries()
        {
            var other = new Registration { User = "S-1-0-0" };
            // Exercise the kernel DACL with the actual current token excluded. The second
            // user and virtual service account themselves are reserved for guest testing.
            var service = new SecurityIdentifier(WellKnownSidType.NullSid, null);
            using (var denied = Channel.Open(other, service))
            {
                try
                {
                    Channel.Call(other, Process.GetCurrentProcess().Id, Issue().Encode()).GetAwaiter().GetResult();
                    throw new Exception("Pipe ACL admitted an unlisted identity");
                }
                catch (UnauthorizedAccessException)
                {
                    Check("unlisted token, pipe ACL", denied.IsConnected.ToString(), "False");
                }
            }
            byte[] modified = File.ReadAllBytes(Program.Self);
            modified[200] ^= 1;
            string copy = Path.Combine(root, "copy.bin");
            File.WriteAllBytes(copy, modified);
            try { Package.VerifyService(copy); throw new Exception("Modified service accepted"); }
            catch (InvalidDataException e) { Check("changed service", e.Message, "service_signature"); }

            var engine = new Engine(root, pc, false);
            engine.Checkpoint = point => {
                if (point != "recorded") return;
                string exe = Path.Combine(root, "state", "1", "fixture.exe");
                try
                {
                    using var writer = File.OpenWrite(exe);
                    throw new Exception("Staged image writable after verification");
                }
                catch (IOException error) { Check("image locked", (error.HResult & 0xffff).ToString(), "32"); }
                File.Delete(Path.Combine(root, "enabled"));
            };
            Check("disable before launch", engine.Handle(Issue(), pc.User, pc.Session), "disabled");
            Check("disabled invocations", Calls(), "");
            File.WriteAllText(Path.Combine(root, "enabled"), "trial");
            Check("restore without retry", engine.Handle(Issue(), pc.User, pc.Session), "recovery_pending");
        }

        private void RestoreCheck()
        {
            string path = Path.Combine(root, "Link025Lab.restore");
            var before = new Baseline(pc.User, "test-B");
            string code = before.Mark(path);
            Check("marker readback", (File.ReadAllText(path) == code).ToString(), "True");
            try { before.Compare(code, path); throw new Exception("Accepted unremoved marker"); }
            catch (InvalidOperationException e) { Check("restore required", e.Message, "Restore marker still present"); }
            try { before.CheckUserB(code, path); throw new Exception("B confirmed with a marker"); }
            catch (InvalidOperationException e) { Check("B marker present", e.Message, "Restore marker still present"); }
            try { before.Mark(path); throw new Exception("Existing marker overwritten"); }
            catch (IOException) { Check("preserved marker", (File.ReadAllText(path) == code).ToString(), "True"); }
            // Only the ordinary process test simulates the rollback in its private temp folder.
            File.Delete(path);
            var after = new Baseline(pc.User, "test-B");
            after.Compare(code, path);
            Check("baseline reread", File.Exists(path).ToString(), "False");
            string confirmation = after.CheckUserB(code, path);
            before.RequirePair(code, confirmation);
            Check("paired baseline reread", confirmation.Length.ToString(), "12");
            Check("B confirmation is read-only", File.Exists(path).ToString(), "False");
            string next = after.Mark(path);
            File.Delete(path);
            foreach (string invalid in new[] { "", code, after.CheckUserB(next, path),
                confirmation.Substring(0, 11) + (confirmation[11] == 'A' ? "B" : "A") })
            {
                try { after.RequirePair(code, invalid); throw new Exception("Invalid B confirmation accepted"); }
                catch (InvalidOperationException e) { Check("wrong B confirmation", e.Message,
                    "Expected LinkLabB guest-check confirmation for this restore"); }
            }
            try { new Baseline("changed-A", "test-B").RequirePair(code, confirmation);
                throw new Exception("Changed A accepted at registration"); }
            catch (InvalidOperationException e) { Check("changed A before registration", e.Message, "Baseline mismatch"); }
            foreach (string invalid in new[] { "", "bad", code.Substring(0, 24) + (code[24] == 'A' ? "B" : "A") })
            {
                try { after.Compare(invalid, path); throw new Exception("Invalid code accepted"); }
                catch (InvalidOperationException e) { Check("wrong baseline code", e.Message, "Baseline mismatch"); }
            }
            try { new Baseline(pc.User, "changed-B").Compare(code, path); throw new Exception("Changed B accepted"); }
            catch (InvalidOperationException e) { Check("changed B binding", e.Message, "Baseline mismatch"); }
        }

        internal static void Run()
        {
            Check("lab service absent before", Guest.Absent().ToString(), "True");
            Package.VerifyKit(Program.Self);
            Console.WriteLine("Verified pinned test signer, signed manifests and both payloads");
            using (var baseline = new Verify()) baseline.RestoreCheck();
            using (var boundaries = new Verify()) boundaries.LocalBoundaries();
            using (var rejects = new Verify()) rejects.Reject();
            using (var pair = new Verify()) pair.Pair();
            using (var cleanup = new Verify()) cleanup.Removal();
            foreach (string point in new[] { "staged", "recorded", "exited", "saved" })
                using (var probe = new Verify()) probe.Interrupt(point);
            using (var queries = new Verify()) queries.ResultQueries();
            using (var guards = new Verify()) guards.LauncherGuards();
            using (var safety = new Verify()) safety.InstallationGuards();
            foreach (string change in new[] { "busy", "unknown", "locked", "error", "missing" })
                using (var safety = new Verify()) safety.BeforeProcessStart(change);
            using (var client = new Verify()) client.LauncherPair();
            foreach (string point in new[] { "recorded", "exited", "saved" })
                using (var probe = new Verify()) probe.LauncherRecovery(point);
            Check("lab service absent after", Guest.Absent().ToString(), "True");
            Console.WriteLine($"PASS {checks} process checks. No SCM registration or guest acceptance implied.");
        }
    }
}
