using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.GameInstallerSetup;

// One development session only. No persistent registration, caller-provided
// executable, path, service name, script, user selection or arbitrary command.
internal static class Program
{
    private const string Name = GameDayReview.Service;
    private const string Account = @"NT SERVICE\" + Name;
    private static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Name);
    private static readonly string Reviews = Path.Combine(Root, "Reviews");
    private static readonly string Image = Path.Combine(Root, Name + ".exe");
    private static readonly string SidFile = Path.Combine(Root, "user.sid");
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

    private static void Require(bool ok)
    {
        if (!ok) throw new InvalidOperationException("Unexpected review environment");
    }

    private static void ServiceCommand(params string[] args)
    {
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe")) {
            UseShellExecute = false, CreateNoWindow = true
        };
        foreach (string arg in args) info.ArgumentList.Add(arg);
        using var cmd = Process.Start(info) ?? throw new IOException();
        Require(cmd.WaitForExit(15000) && cmd.ExitCode == 0);
    }

    private static void CreateFolder(string path, SecurityIdentifier user, bool state)
    {
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        void Allow(SecurityIdentifier who, FileSystemRights rights) => acl.AddAccessRule(new FileSystemAccessRule(
            who, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        Allow(new(WellKnownSidType.BuiltinAdministratorsSid, null), FileSystemRights.FullControl);
        Allow(new(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl);
        Allow(user, FileSystemRights.ReadAndExecute);
        Allow((SecurityIdentifier)new NTAccount(Account).Translate(typeof(SecurityIdentifier)),
            state ? FileSystemRights.Modify : FileSystemRights.ReadAndExecute);
        Require(!Path.Exists(path));
        new DirectoryInfo(path).Create(acl);
    }

    private static void Write(string path, byte[] bytes)
    {
        using var file = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        file.Write(bytes);
        file.Flush(true);
    }

    private static void Clean()
    {
        if (!Directory.Exists(Root)) return;
        Require(!File.GetAttributes(Root).HasFlag(FileAttributes.ReparsePoint));
        if (Directory.Exists(Reviews))
        {
            Require(!File.GetAttributes(Reviews).HasFlag(FileAttributes.ReparsePoint));
            var records = Directory.GetFileSystemEntries(Reviews);
            foreach (string path in records)
            {
                var name = Path.GetFileName(path);
                Require(name.Length >= 32 && Guid.TryParseExact(name[..32], "N", out _) &&
                    name[32..] is ".json" or ".json.new" && File.Exists(path) &&
                    !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint));
            }
            foreach (string path in records) File.Delete(path);
            Directory.Delete(Reviews);
        }
        File.Delete(SidFile);
        File.Delete(Image);
        Directory.Delete(Root);
    }

    private static void Session(Guid id, SecurityIdentifier user, byte[] payload)
    {
        EventWaitHandle Open(string key) => EventWaitHandle.OpenExisting($@"Local\{Name}-{id:N}-{key}");
        using var ready = Open("ready");
        using var finish = Open("finish");
        using var pause = Open("stop");
        using var resume = Open("start");
        bool created = false, ownsFolder = false;
        try
        {
            ServiceCommand("create", Name, "type=", "own", "start=", "demand",
                "binPath=", $"\"{Image}\"", "obj=", Account);
            created = true;
            CreateFolder(Root, user, false);
            ownsFolder = true;
            CreateFolder(Reviews, user, true);
            Write(SidFile, Encoding.ASCII.GetBytes(user.Value));
            Write(Image, payload);
            using var service = new ServiceController(Name);
            void Start()
            {
                Require(SHA256.HashData(File.ReadAllBytes(Image)).SequenceEqual(SHA256.HashData(payload)));
                service.Start();
                service.WaitForStatus(ServiceControllerStatus.Running, Limit);
                ready.Set();
            }
            Start();
            // Always roll back, including when the launcher or supervisor is killed.
            if (WaitHandle.WaitAny([finish, pause], 150000) != 1) return;
            service.Stop();
            service.WaitForStatus(ServiceControllerStatus.Stopped, Limit);
            ready.Set();
            if (WaitHandle.WaitAny([finish, resume], 30000) != 1) return;
            Start();
            finish.WaitOne(120000);
        }
        finally
        {
            if (created)
            {
                using (var service = new ServiceController(Name))
                {
                    if (service.Status is ServiceControllerStatus.StartPending)
                        service.WaitForStatus(ServiceControllerStatus.Running, Limit);
                    if (service.Status == ServiceControllerStatus.Running) service.Stop();
                    service.WaitForStatus(ServiceControllerStatus.Stopped, Limit);
                }
                ServiceCommand("delete", Name);
                if (ownsFolder) Clean();
            }
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            var user = identity.User ?? throw new InvalidOperationException();
            using var resource = typeof(Program).Assembly.GetManifestResourceStream("service") ??
                throw new InvalidOperationException("Build with a release image");
            var payload = new byte[resource.Length];
            resource.ReadExactly(payload);
            Require(Environment.Is64BitProcess && user.IsAccountSid() && !Path.Exists(Root) &&
                !ServiceController.GetServices().Any(s => s.ServiceName.Equals(Name, StringComparison.OrdinalIgnoreCase)));
            if (args is ["--check"])
            {
                Console.WriteLine(Convert.ToHexString(SHA256.HashData(payload)));
                return 0;
            }
            if (args is not ["--temporary", var token, var sid] || sid != user.Value ||
                !Guid.TryParseExact(token, "N", out var id) || id == Guid.Empty ||
                !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator)) return 2;
            Session(id, user, payload);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.Message); return 1; }
    }
}
