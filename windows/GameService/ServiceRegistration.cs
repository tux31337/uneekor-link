using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.RefineUpdater;

// The only elevated entry point outside Program Files. It can install only its own
// binary and the two fixed actions. No launcher or user-supplied program is copied.
internal static class ServiceRegistration
{
    private static readonly SecurityIdentifier Admin = new(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

    private static void ConfigureScm(params string[] args)
    {
        var info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "sc.exe")) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Environment.SystemDirectory
        };
        foreach (var arg in args) info.ArgumentList.Add(arg);
        using var child = Process.Start(info) ?? throw new IOException();
        if (!child.WaitForExit(15000) || child.ExitCode != 0) throw new InvalidOperationException("SCM");
    }

    private static void CreateRoot(SecurityIdentifier user)
    {
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.SetOwner(Admin);
        void Allow(SecurityIdentifier who, FileSystemRights rights) => acl.AddAccessRule(new FileSystemAccessRule(
            who, rights, InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
            PropagationFlags.None, AccessControlType.Allow));
        Allow(Admin, FileSystemRights.FullControl);
        Allow(new(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl);
        Allow(user, FileSystemRights.ReadAndExecute);
        RefinePackage.Plain(Path.GetDirectoryName(GameService.Root)!);
        if (Path.Exists(GameService.Root)) throw new IOException("existing_service_folder");
        new DirectoryInfo(GameService.Root).Create(acl);
    }

    private static void Write(string path, byte[] bytes)
    {
        using (var file = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            file.Write(bytes);
            file.Flush(true);
        }
        var access = new FileSecurity();
        access.SetOwner(Admin);
        new FileInfo(path).SetAccessControl(access);
    }

    internal static int Register(int pid)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var user = identity.User!;
        if (!Environment.UserInteractive || !Environment.Is64BitProcess ||
            !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
            !Deployment.ConsoleOwner(user)) return 11;
        using var launcher = Process.GetProcessById(pid);
        using var self = Process.GetCurrentProcess();
        string path = launcher.MainModule?.FileName ?? throw new UnauthorizedAccessException();
        string source = Path.Combine(Path.GetDirectoryName(path)!, "GameService", GameService.FileName);
        if (launcher.SessionId != self.SessionId ||
            !string.Equals(source, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase)) return 12;
        var saved = GameService.Registration.Capture(user, path, source);
        RefinePackage.Load();
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        object folder = scheduler.GetFolder(@"\");
        bool[] products = [true, false];
        if (Path.Exists(GameService.Root) || products.Any(view => Setup.Find(folder, RefinePackage.TaskName(view)) != null))
            return 13;

        // SCM creation is exclusive. Never edit an existing registration, even on a race.
        ConfigureScm("create", GameService.Name, "type=", "own", "start=", "auto",
            "binPath=", GameService.Command, "obj=", "LocalSystem",
            "DisplayName=", "Uneekor Launcher - Game Installation (Internal 025)");
        int stage = 14;
        bool created = false;
        var attempted = new List<bool>();
        try
        {
            CreateRoot(user);
            created = true;
            Write(GameService.Executable, File.ReadAllBytes(source));
            Write(GameService.Receipt, JsonSerializer.SerializeToUtf8Bytes(saved));
            Deployment.Verify();
            stage = 15;
            foreach (bool view in products)
            {
                attempted.Add(view);
                if (Setup.Apply((object)scheduler, folder, user, view, false, () => true) != 0)
                    throw new InvalidOperationException("action_registration");
            }
            stage = 16;
            using var service = new ServiceController(GameService.Name);
            service.Start();
            service.WaitForStatus(ServiceControllerStatus.Running, Limit);
            if (GameService.RunningPid() <= 0) throw new InvalidOperationException("service_not_running");
            return 0;
        }
        catch (Exception)
        {
            // Roll back only items created by this invocation, before accepting phone requests.
            using (var service = new ServiceController(GameService.Name))
            {
                if (service.Status == ServiceControllerStatus.StartPending)
                    service.WaitForStatus(ServiceControllerStatus.Running, Limit);
                if (service.Status == ServiceControllerStatus.Running) service.Stop();
                service.WaitForStatus(ServiceControllerStatus.Stopped, Limit);
            }
            foreach (bool view in attempted)
                if (Setup.Apply((object)scheduler, folder, user, view, true, () => false) != 0) return 17;
            ConfigureScm("delete", GameService.Name);
            if (created)
            {
                File.Delete(GameService.Receipt);
                File.Delete(GameService.Executable);
                Directory.Delete(GameService.Root, false);
            }
            return stage;
        }
    }
}
