using System;
using Microsoft.Win32;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Threading;
using UneekorLauncher.Link.GameUpdates;

namespace Link025
{
    internal static partial class Guest
    {
        internal const string Name = "UneekorLinkLab025";
        internal static string Root => Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.ProgramFiles), "Link025Lab");
        private const string Profile = @"Software\Link025Lab";
        private static string LocalSid(string name) =>
            new NTAccount(Environment.MachineName, name).Translate(typeof(SecurityIdentifier)).Value;
        private static int Session => Process.GetCurrentProcess().SessionId;

        [DllImport("kernel32.dll")]
        private static extern int WTSGetActiveConsoleSessionId();
        internal static bool Active(int session) => session > 0 && session == WTSGetActiveConsoleSessionId();

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(IntPtr token, int kind, out int value,
            int size, out int needed);

        private static bool StandardUser()
        {
            using var identity = WindowsIdentity.GetCurrent();
            // A filtered administrator token also fails IsInRole(Administrator).
            const int TokenElevationType = 18, DefaultToken = 1;
            return !Program.Elevated &&
                GetTokenInformation(identity.Token, TokenElevationType, out int elevation, 4, out _) &&
                elevation == DefaultToken;
        }

        private static void RequireGuest()
        {
            if (Environment.MachineName != "LINK025-VM" ||
                new DriveInfo(Path.GetPathRoot(Program.Self)).DriveType != DriveType.CDRom)
                throw new InvalidOperationException("Use only the LINK025-VM guest and read-only ISO.");
            Expect(Active(Session), "Use the active console");
            Expect(!NetworkInterface.GetAllNetworkInterfaces().Any(adapter =>
                adapter.NetworkInterfaceType != NetworkInterfaceType.Loopback &&
                adapter.OperationalStatus == OperationalStatus.Up) &&
                !DriveInfo.GetDrives().Any(drive => drive.DriveType == DriveType.Network),
                "Disconnect guest network adapters and mapped drives");
            Expect(Registry.GetValue(
                @"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System",
                "EnableLUA", null) is int enabled && enabled == 1, "UAC required");
            Expect(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full",
                "Release", null) is int release && release >= 528040, ".NET Framework 4.8 required");
            using var query = new ManagementObjectSearcher("SELECT Model FROM Win32_ComputerSystem");
            using var machines = query.Get();
            foreach (ManagementObject machine in machines)
                if (machine["Model"] is string model &&
                    (model == "Virtual Machine" || model == "VirtualBox" || model.StartsWith("VMware")))
                    return;
            throw new InvalidOperationException("Expected a lab VM.");
        }

        private static void Expect(bool condition, string message)
        {
            if (!condition) throw new InvalidOperationException(message);
        }

        private static void WaitFor(Func<bool> ready, string phase)
        {
            var watch = Stopwatch.StartNew();
            while (!ready())
            {
                if (watch.Elapsed > TimeSpan.FromMinutes(10)) throw new TimeoutException(phase);
                Thread.Sleep(250);
            }
        }

        private static bool EmptyProfile()
        {
            using var profile = Registry.CurrentUser.OpenSubKey(Profile);
            return profile == null;
        }

        private static string Marker => Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Link025Lab.restore");

        private static Baseline ReadBaseline(bool removed = false)
        {
            Expect(Absent() && !Directory.Exists(Root) && !File.Exists(Root), "Lab service or path present");
            Expect(removed || EmptyProfile(), "Unexpected user registration");
            var baseline = new Baseline(LocalSid("LinkLabA"), LocalSid("LinkLabB"));
            baseline.Describe();
            return baseline;
        }

        private static Baseline CheckBaseline(string code, bool removed = false)
        {
            var baseline = ReadBaseline(removed);
            baseline.Compare(code, Marker);
            Console.WriteLine($"Baseline matched. {(removed ? "A registration retained" : "Current user key absent")}.");
            return baseline;
        }

        private static void Denied(string relative, FileAccess access)
        {
            try
            {
                // Only request a handle. Never create, truncate or write the file.
                using var handle = File.Open(Path.Combine(Root, relative), FileMode.Open, access,
                    FileShare.ReadWrite | FileShare.Delete);
            }
            catch (UnauthorizedAccessException) { return; }
            throw new InvalidOperationException($"Unexpected {access} access to {relative}");
        }

        private static void OtherUser()
        {
            Expect(EmptyProfile(), "Unexpected B registration");
            var pc = Registration.Load(Root);
            var pid = RunningPid();
            Expect(pid != 0, "Service unavailable");
            Denied("registration", FileAccess.Write);
            Denied(@"state\1\done", FileAccess.Read);
            Denied(@"state\2\done", FileAccess.Read);
            // Try the real endpoint with B's token, before any client-side SID check.
            try
            {
                Channel.Call(pc, pid, new byte[] { 0 }).GetAwaiter().GetResult();
                throw new InvalidOperationException("B connected to A's service");
            }
            catch (UnauthorizedAccessException)
            {
                Expect(RunningPid() == pid && EmptyProfile(), "B test inconclusive");
                Console.WriteLine("B denied by pipe and file ACLs. B profile absent.");
            }
        }

        private static string ProfileVersion()
        {
            using var profile = Registry.CurrentUser.OpenSubKey(Profile);
            return profile == null ? "1.0.0" : profile.GetValue("Version") as string;
        }

        private static Request Apply(TrialLauncher launcher, ECDsaCng issuer, int step)
        {
            var tampered = Request.Issue(launcher.Pc, issuer, step, Guid.NewGuid());
            if (step == 1) tampered.Exe[100] ^= 1;
            else tampered.Data[0] ^= 1;
            Expect(launcher.Send(tampered) == "file_corrupt" &&
                Engine.Status(Root, step, out _) == "missing", "Tamper test failed");
            Console.WriteLine($"Step {step} tamper rejected, no start.");
            var request = Request.Load(new Package(step), Guid.NewGuid());
            Request query = null;
            var client = new InstallServiceClient(launcher, request, new TrialOwner(launcher.Pc, issuer),
                bytes => query = Request.Decode(bytes));
            client.Prepare();
            client.Jobs.Start(client.Key);
            client.Jobs.Check(client.Key);
            client.Jobs.Lookup(client.Key);
            string expected = "applied:" + request.Release.Version;
            Expect(client.Status.Phase == UpdatePhase.Completed && client.Status.Version == request.Release.Version &&
                query?.LookupOnly == true && launcher.Send(request) == expected &&
                Engine.Status(Root, step, out var id) == expected && id == request.Job, "Apply/replay failed");
            Denied(Path.Combine("state", step.ToString(), "done"), FileAccess.Write);
            Console.WriteLine($"A {request.Job:N} {expected}, exit 0, 1 call, HKCU reread OK");
            return query;
        }

        private static void Pair(string code, string confirmation)
        {
            CheckBaseline(code).RequirePair(code, confirmation);
            using var issuer = new ECDsaCng(256);
            var pc = new Registration { PublicKey = issuer.Key.Export(CngKeyBlobFormat.EccPublicBlob) };
            string args = $"manage {pc.Id:N} {Convert.ToBase64String(pc.PublicKey)} {code} {confirmation}";
            Process admin;
            try
            {
                admin = Process.Start(new ProcessStartInfo(Program.Self, args) {
                    UseShellExecute = true, Verb = "runas"
                });
            }
            catch (Win32Exception e) when (e.NativeErrorCode == 1223)
            {
                CheckBaseline(code);
                Console.WriteLine("Cancelled. No service, fixture directory or A registration.");
                return;
            }
            using (admin)
            {
                WaitFor(() => RunningPid() != 0, "setup");
                int pid = RunningPid();
                Expect(pid > 0 && Registration.Load(Root).Id == pc.Id, "Setup failed");
                Denied("registration", FileAccess.Write);
                Denied("enabled", FileAccess.Write);
                Console.WriteLine($"Service PID {pid}, A write denied.");
                var launcher = new TrialLauncher(pc, () => pid, () => Active(pc.Session), ProfileVersion,
                    version => {
                        using var profile = Registry.CurrentUser.CreateSubKey(Profile);
                        profile.SetValue("Version", version);
                    });
                var one = Apply(launcher, issuer, 1);
                var two = Apply(launcher, issuer, 2);
                Console.WriteLine("Pair finished. Check B, return to A and restart in the admin console.");
                WaitFor(() => { int next = RunningPid(); return next > 0 && next != pid; }, "restart");
                int previous = pid;
                pid = RunningPid();
                Expect(pid > 0 && pid != previous && Registration.Load(Root).Id == pc.Id, "Restart failed");
                foreach (var request in new[] { one, two })
                {
                    string expected = "applied:" + request.Release.Version;
                    string reply = launcher.Send(request);
                    string stored = Engine.Status(Root, request.Release.Step, out var id);
                    Expect(request.ReadResult(reply) != null && stored == expected && id == request.Job, "Lookup failed");
                    Console.WriteLine($"PID {pid} recovered {id:N} {expected}, 1 call.");
                }
                Console.WriteLine("Both results recovered. Disable in the admin console.");
                WaitFor(() => !File.Exists(Path.Combine(Root, "enabled")), "disable");
                Expect(Channel.Call(pc, pid, Request.Issue(pc, issuer, 2, Guid.NewGuid()).Encode())
                    .GetAwaiter().GetResult() == "disabled", "New request not blocked");
                Console.WriteLine("Disabled request blocked. Remove in the admin console.");
                WaitFor(() => Absent() && !Directory.Exists(Root), "removal");
                Expect(Absent() && !Directory.Exists(Root), "Removal incomplete");
                using (var profile = Registry.CurrentUser.OpenSubKey(Profile))
                    Expect(profile?.GetValue("Version") as string == "1.2.0", "A registration changed");
                CheckBaseline(code, removed: true);
                Console.WriteLine("Service and files removed. A still reads 1.2.0. Restore the snapshot.");
            }
        }

        internal static void Run(string[] args)
        {
            RequireGuest();
            Package.VerifyKit(Program.Self);
            if (StandardUser())
            {
                bool a = Registration.Identity == LocalSid("LinkLabA");
                bool b = Registration.Identity == LocalSid("LinkLabB");
                if (a && args.Length == 1 && args[0] == "guest-mark")
                {
                    string saved = ReadBaseline().Mark(Marker);
                    Console.WriteLine($"Record {saved} and the snapshot ID outside the guest. Restore now.");
                }
                else if (a && args.Length == 2 && args[0] == "guest-check")
                    CheckBaseline(args[1]);
                else if (b && args.Length == 2 && args[0] == "guest-check")
                {
                    string confirmation = ReadBaseline().CheckUserB(args[1], Marker);
                    Console.WriteLine($"Baseline matched. Current user key absent. B confirmation {confirmation}");
                }
                else if (a && args.Length == 4 && args[0] == "guest-pair" && args[1] == "--snapshot-restored")
                    Pair(args[2], args[3]);
                else if (b && args.Length == 1 && args[0] == "guest-b")
                    OtherUser();
                else throw new ArgumentException("Unexpected standard user or trial mode.");
                return;
            }
            if (args.Length == 5 && args[0] == "manage" && Program.Elevated && Active(Session))
            {
                // Elevation can change HKCU. Recheck the machine baseline here and leave
                // each user's marker and profile checks to their own standard-user session.
                new Baseline(LocalSid("LinkLabA"), LocalSid("LinkLabB")).RequirePair(args[3], args[4]);
                Manage(new Registration { Id = Guid.ParseExact(args[1], "N"),
                    User = LocalSid("LinkLabA"), PublicKey = Convert.FromBase64String(args[2]) });
                return;
            }
            throw new ArgumentException("Unknown trial mode.");
        }
    }
}
