using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace Link025.Approval;

internal static class Program
{
    private const int TokenElevationType = 18, Full = 2, Limited = 3;
    private static readonly int Session = Process.GetCurrentProcess().SessionId;

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int needed);
    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    internal static void Require(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    internal static byte[] Context(int? session = null, string profile = null)
    {
        profile ??= Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        Require(!string.IsNullOrWhiteSpace(profile) && !profile.Contains("\n") && !profile.Contains("\r"),
            "Missing Windows profile");
        return Encoding.Unicode.GetBytes($"\uFEFF[Trial]\r\nSession={session ?? Session}\r\nProfile={profile}\r\n");
    }

    internal static void CreateFile(string path, byte[] bytes)
    {
        using var file = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        file.Write(bytes, 0, bytes.Length);
        file.Flush(true);
    }

    private static byte[] ReadResource(string name)
    {
        using var stream = typeof(Program).Assembly.GetManifestResourceStream(name)
            ?? throw new InvalidOperationException("Missing embedded probe");
        using var output = new MemoryStream();
        stream.CopyTo(output);
        return output.ToArray();
    }

    private static int Run(string file, string args)
    {
        using var child = Process.Start(new ProcessStartInfo(file, args)
        {
            UseShellExecute = false, CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(file)
        });
        Require(child.WaitForExit(10000), "Probe timeout");
        return child.ExitCode;
    }

    private static void Compare(byte[] admin)
    {
        var dir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string ordinary = Path.Combine(dir, "Control.exe"), elevated = Path.Combine(dir, "Admin.exe");
        string context = Path.Combine(dir, "expected.ini");
        try
        {
            CreateFile(ordinary, ReadResource("control"));
            CreateFile(elevated, admin);
            void Expect(byte[] input, int expected, string args = "/S")
            {
                CreateFile(context, input);
                try
                {
                    int code = Run(ordinary, args);
                    Require(code == expected, $"Control returned {code}, expected {expected}");
                }
                finally { File.Delete(context); }
            }
            Expect(Context(), 0);
            Expect(Context(), 21, "");
            Expect(Context(0), 24);
            Expect(Context(profile: "wrong"), 25);
            Console.WriteLine("PASS NSIS control /S, missing /S, wrong session and wrong HKCU profile");
            // UseShellExecute=false never requests elevation.
            try { Run(elevated, "/S"); }
            catch (Win32Exception ex) when (ex.NativeErrorCode == 740)
            {
                Console.WriteLine("PASS requireAdministrator /S blocked before launch with Windows 740");
                return;
            }
            throw new InvalidOperationException("Unexpected elevated launch");
        }
        finally
        {
            File.Delete(ordinary);
            File.Delete(elevated);
            Directory.Delete(dir);
        }
    }

    private static EventWaitHandle Signal(string name)
    {
        var signal = new EventWaitHandle(false, EventResetMode.ManualReset, @"Local\" + name, out bool created);
        Require(created, "Existing session event");
        return signal;
    }

    private static void Trial(Guid id, SecurityIdentifier user, ApprovalTask task)
    {
        string exe = typeof(Program).Assembly.Location;
        using var locked = File.Open(exe, FileMode.Open, FileAccess.Read, FileShare.Read);
        using var ready = Signal(task.Name + "-ready");
        using var finish = Signal(task.Name + "-finish");
        Console.WriteLine("Temporary registration: " + task.Name);
        using var admin = Process.Start(new ProcessStartInfo(exe, $"--register {id:N} {user.Value} {Session}")
        {
            UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden,
            WorkingDirectory = Environment.SystemDirectory
        });
        try
        {
            var start = Stopwatch.StartNew();
            while (!ready.WaitOne(200))
            {
                Require(!admin.HasExited && start.Elapsed.TotalSeconds < 30, "Temporary registration failed");
            }
            task.RunTwice();
        }
        finally
        {
            finish.Set();
            Require(admin.WaitForExit(35000) && admin.ExitCode == 0, "Check temporary task cleanup: " + task.Name);
            task.EnsureAbsent();
            Console.WriteLine("PASS temporary task and protected directory absent");
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            var user = identity.User;
            Require(user != null && user.IsAccountSid() && Environment.Is64BitProcess && Environment.UserInteractive &&
                Session > 0 && Session == WTSGetActiveConsoleSessionId(), "Active local Windows user required");
            Require(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System",
                "EnableLUA", null) is 1, "UAC must be enabled");
            Require(GetTokenInformation(identity.Token, TokenElevationType, out var elevation, 4, out _),
                "Cannot check Windows token");
            bool admin = new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
            byte[] probe = ReadResource("admin");
            if (args.Length == 4 && args[0] == "--register")
            {
                Require(admin && elevation == Full && args[2] == user.Value && args[3] == Session.ToString(),
                    "Elevation must keep the same Windows user and session");
                var id = Guid.ParseExact(args[1], "N");
                Require(id != Guid.Empty, "Empty session");
                new ApprovalTask(id, user).RegisterTemporarily(probe);
                return 0;
            }
            Require(args.Length == 1 && args[0] is "--check" or "--temporary", "Use --check or --temporary");
            Require(!admin, "Use the ordinary launcher account");
            using var hash = SHA256.Create();
            Console.WriteLine("Fixture SHA-256 " + BitConverter.ToString(hash.ComputeHash(probe)).Replace("-", ""));
            Console.WriteLine($"UAC enabled, filtered administrator={elevation == Limited}, interactive session={Session}");
            Compare(probe);
            var trial = Guid.NewGuid();
            var task = new ApprovalTask(trial, user);
            task.CheckDefinition();
            task.EnsureAbsent();
#if REMOTE_UPDATER_TRIAL
            SetupChecks.Verify();
            if (args[0] == "--temporary")
                Require(Environment.GetEnvironmentVariable("LINK_TEST_DRY_RUN") is "0" or "1" &&
                    Environment.GetEnvironmentVariable("LINK_TEST_UPDATER_SHA256")?.Length == 64, "Missing test session");
            if (args[0] == "--temporary" && Environment.GetEnvironmentVariable("LINK_TEST_DRY_RUN") == "1")
            {
                using var requests = new UpdateRequests(task.Name, user);
                int count = Environment.GetEnvironmentVariable("LINK_TEST_ANDROID_UPDATE") == "1" ? 1 : 2;
                var managed = new GameDayTask(trial, user, Environment.GetEnvironmentVariable("LINK_TEST_UPDATER_SHA256"));
                managed.VerifyRequests(requests, count);
                task.EnsureAbsent();
                Console.WriteLine("PASS dry run, no task or elevation");
                return 0;
            }
#endif
            if (args[0] == "--check")
            {
                Console.WriteLine("No task registered or elevation requested. No game installation.");
                return 0;
            }
            Require(elevation == Limited, "A standard account cannot elevate as the same user");
            Trial(trial, user, task);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            return ex is Win32Exception { NativeErrorCode: 1223 } ? 1223 : 1;
        }
    }
}
