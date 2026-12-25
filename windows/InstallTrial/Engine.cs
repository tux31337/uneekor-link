#nullable disable
using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.Text;

namespace Link025
{
    internal sealed class Registration
    {
        internal Guid Id = Guid.NewGuid();
        internal string User = Identity;
        internal int Session = Process.GetCurrentProcess().SessionId;
        internal byte[] PublicKey;
        internal string Pipe => "Link025-" + Id.ToString("N");
        internal static string Identity
        {
            get
            {
                using var identity = WindowsIdentity.GetCurrent();
                return identity.User.Value;
            }
        }

        internal void Save(string root)
        {
            Engine.Create(Path.Combine(root, "registration"), Encoding.ASCII.GetBytes(
                $"{Id:N}|{User}|{Session}|{Convert.ToBase64String(PublicKey)}"));
        }

        internal static Registration Load(string root)
        {
            string[] parts = File.ReadAllText(Path.Combine(root, "registration")).Split('|');
            return new Registration {
                Id = Guid.ParseExact(parts[0], "N"), User = new SecurityIdentifier(parts[1]).Value,
                Session = int.Parse(parts[2]), PublicKey = Convert.FromBase64String(parts[3])
            };
        }
    }

    internal sealed class Engine
    {
        internal static void Create(string path, byte[] bytes)
        {
            using var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            file.Write(bytes, 0, bytes.Length);
            file.Flush(true);
        }

#if !GAME_INSTALL_TRIAL
        private readonly string root;
        private readonly Registration pc;
        private readonly bool service;
        internal Action<string> Checkpoint; // Only the process test host sets a fault injector.

        internal Engine(string root, Registration pc, bool service)
        {
            this.root = root;
            this.pc = pc;
            this.service = service;
        }

        private static bool Plain(string path) =>
            (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0;

        private string Blocked(string user, int session, bool lookupOnly = false)
        {
            if (user != pc.User) return "wrong_user";
            if (session != pc.Session || (service && !Guest.Active(session))) return "wrong_session";
            if (!lookupOnly && !File.Exists(Path.Combine(root, "enabled"))) return "disabled";
            return null;
        }

        private static string Applied(string folder, Package release)
        {
            string calls = Path.Combine(folder, "calls.log");
            string output = Path.Combine(folder, "applied.txt");
            string image = Path.Combine(folder, "fixture.exe");
            string data = Path.Combine(folder, "fixture.dat");
            // The journal alone cannot attest to the files left on disk after a restart.
            if (!Plain(calls) || !Plain(output) || !Plain(image) || !Plain(data) ||
                !release.MatchesFiles(image, data, out var dataHash) || File.ReadAllText(calls) != release.Version + "\n")
                return null;
            string version = FileVersionInfo.GetVersionInfo(image).FileVersion;
            string marker = File.ReadAllText(output);
            if (version != release.Version + ".0" || marker != "Link025|" + release.Version) return null;
            return $"{version}|{marker}|{dataHash}";
        }

        internal static string Status(string root, int step, out Guid job) =>
            Status(root, step, out job, out _);

        private static string Status(string root, int step, out Guid job, out string receipt)
        {
            job = Guid.Empty;
            receipt = null;
            string folder = Path.Combine(root, "state", step.ToString());
            if (!Directory.Exists(folder)) return File.Exists(folder) ? "recovery_pending" : "missing";
            try
            {
                var release = new Package(step);
                if (!Plain(folder) || !Plain(Path.Combine(folder, "start")) || !Plain(Path.Combine(folder, "done")))
                    return "recovery_pending";
                string start = File.ReadAllText(Path.Combine(folder, "start"));
                string done = File.ReadAllText(Path.Combine(folder, "done"));
                if (!Guid.TryParseExact(start, "N", out job) || job == Guid.Empty ||
                    done != $"{job:N}|{release.Digest}|0") return "recovery_pending";
                string evidence = Applied(folder, release);
                if (evidence == null) return "recovery_pending";
                receipt = $"result|{done}|{evidence}";
                return "applied:" + release.Version;
            }
            catch (IOException) { return "recovery_pending"; }
        }

        private string Existing(Request request)
        {
            string first = Status(root, 1, out var one, out var firstReceipt);
            string second = Status(root, 2, out var two, out var secondReceipt);
            if (first == "recovery_pending" || second == "recovery_pending" ||
                (second != "missing" && (first == "missing" || one == two))) return "recovery_pending";
            var release = request.Release;
            if (request.Job == one || request.Job == two)
            {
                if (release.Step != (request.Job == one ? 1 : 2)) return "job_conflict";
                if (request.LookupOnly) return release.Step == 1 ? firstReceipt : secondReceipt;
                // An authenticated replay only reads the stored result, even after expiry.
                return release.Step == 1 ? first : second;
            }
            if (request.LookupOnly) return "missing";
            if (request.Expired) return "expired";
            if (release.Step != (first == "missing" ? 1 : 2) || second != "missing") return "target_changed";
            return null;
        }

        internal string Handle(Request request, string user, int session, Func<bool> confirm = null)
        {
            string blocked = Blocked(user, session, request.LookupOnly);
            if (blocked != null) return blocked;
            if (!request.Authorized(pc)) return "grant_invalid";
            string state = Path.Combine(root, "state");
            if (!Plain(root) || !Plain(state)) return "unsafe_path";
            // Reading a lost result must not create even a reservation or staging directory.
            if (request.LookupOnly) return Existing(request);
            var release = request.Release;
            if (!release.Matches(request.Exe, request.Data)) return "file_corrupt";
            using var reservation = new FileStream(Path.Combine(state, "lock"), FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None);
            string existing = Existing(request);
            if (existing != null) return existing;

            string folder = Path.Combine(state, release.Step.ToString());
            Directory.CreateDirectory(folder);
            if (!Plain(folder)) return "unsafe_path";
            string exe = Path.Combine(folder, "fixture.exe");
            string data = Path.Combine(folder, "fixture.dat");
            Create(exe, request.Exe);
            Create(data, request.Data);
            Checkpoint?.Invoke("staged");
            // Keep both files locked against replacement through verification and execution.
            using var image = File.Open(exe, FileMode.Open, FileAccess.Read, FileShare.Read);
            using var payload = File.Open(data, FileMode.Open, FileAccess.Read, FileShare.Read);
            release.VerifyCopy(exe, data);
            blocked = Blocked(user, session);
            if (blocked != null || request.Expired) return blocked ?? "expired";

            // Persist BEFORE starting. Any partial directory blocks both releases on recovery.
            Create(Path.Combine(folder, "start"), Encoding.ASCII.GetBytes(request.Job.ToString("N")));
            Checkpoint?.Invoke("recorded");
            // Never launch on a missing or late acknowledgement. The durable
            // record prevents a lost response from starting this job again.
            if (confirm == null ? service : !confirm()) return "start_rejected";
            blocked = Blocked(user, session);
            if (blocked != null || request.Expired) return blocked ?? "expired";
            using var child = Process.Start(new ProcessStartInfo(exe) {
                WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true
            });
            if (!child.WaitForExit(10000)) return "recovery_pending";
            Checkpoint?.Invoke("exited");
            if (child.ExitCode != 0 || Applied(folder, release) == null) return "recovery_pending";
            Create(Path.Combine(folder, "done"),
                Encoding.ASCII.GetBytes($"{request.Job:N}|{release.Digest}|{child.ExitCode}"));
            Checkpoint?.Invoke("saved");
            return Status(root, release.Step, out _);
        }
#endif
    }
}
