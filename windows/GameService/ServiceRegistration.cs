using System.Diagnostics;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.RefineUpdater;

// The only elevated entry point outside Program Files. It can install only its own
// binary and the fixed per-product actions. No launcher or user-supplied program is copied.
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

    internal static int Register(int pid, string? renewFrom = null)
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
        if (renewFrom != null) return Renew(user, saved, source, renewFrom);
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        object folder = scheduler.GetFolder(@"\");
        var products = Enum.GetValues<InstallProduct>().Where(AimyPackage.CanRegister).ToArray();
        if (Path.Exists(GameService.Root) || products.Any(product => Setup.Find(folder, RefinePackage.TaskName(product)) != null))
            return 13;

        // SCM creation is exclusive. Never edit an existing registration, even on a race.
        ConfigureScm("create", GameService.Name, "type=", "own", "start=", "auto",
            "binPath=", GameService.Command, "obj=", "LocalSystem",
            "DisplayName=", "Uneekor Launcher - Game Installation (Internal 025)");
        int stage = 14;
        bool created = false;
        var attempted = new List<InstallProduct>();
        try
        {
            CreateRoot(user);
            created = true;
            Write(GameService.Executable, File.ReadAllBytes(source));
            Write(GameService.Receipt, JsonSerializer.SerializeToUtf8Bytes(saved));
            Deployment.Verify();
            stage = 15;
            foreach (var product in products)
            {
                attempted.Add(product);
                if (Setup.Apply((object)scheduler, folder, user, product, false, () => true) != 0)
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
            foreach (var product in attempted)
                if (Setup.Apply((object)scheduler, folder, user, product, true, () => false) != 0) return 17;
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

    internal static bool CanRenew(GameService.Registration old, GameService.Registration next,
        string receiptHash, string expected) =>
        old.Owner == next.Owner && string.Equals(old.Launcher, next.Launcher, StringComparison.OrdinalIgnoreCase) &&
        string.Equals(receiptHash, expected, StringComparison.OrdinalIgnoreCase) && old != next;

    // Only an explicit same-user elevation can approve a different build. The
    // SCM entry, existing actions, ACLs and every install claim stay in place.
    private static int Renew(SecurityIdentifier user, GameService.Registration next, string source, string expected)
    {
        using var key = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(
            @"SYSTEM\CurrentControlSet\Services\" + GameService.Name);
        if (key?.GetValue("ImagePath") as string != GameService.Command ||
            key.GetValue("ObjectName") as string != "LocalSystem" ||
            key.GetValue("Type") is not 16 || key.GetValue("Start") is not 2 ||
            GameService.RunningPid() <= 0) return 13;

        void CheckExisting()
        {
            Deployment.VerifyService();
            if (!CanRenew(GameService.Registration.Read(), next, GameService.Digest(GameService.Receipt), expected))
                throw new UnauthorizedAccessException();
            RefineTask.Approved(InstallProduct.View);
            RefineTask.Approved(InstallProduct.RefinePlus);
        }
        Deployment.VerifyService();
        using var exclusive = new FileStream(Path.Combine(GameService.Root, "renew.lock"), FileMode.CreateNew,
            FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
        CheckExisting();
        dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
        scheduler.Connect();
        object folder = scheduler.GetFolder(@"\");
        var actions = Enum.GetValues<InstallProduct>().Where(p =>
            p is not (InstallProduct.View or InstallProduct.RefinePlus) && AimyPackage.CanRegister(p));
        var missing = new List<InstallProduct>();
        foreach (var product in actions)
        {
            if (Setup.Find(folder, RefinePackage.TaskName(product)) == null) missing.Add(product);
            else RefineTask.Approved(product);
        }
        var added = new List<InstallProduct>();
        using var service = new ServiceController(GameService.Name);
        string suffix = "." + Guid.NewGuid().ToString("N");
        string image = GameService.Executable, receipt = GameService.Receipt;
        string staged = image + suffix, pending = receipt + suffix;
        string oldImage = staged + ".bak", oldReceipt = pending + ".bak";
        Write(staged, File.ReadAllBytes(source));
        Write(pending, JsonSerializer.SerializeToUtf8Bytes(next));
        if (GameService.Digest(staged) != next.ServiceHash) throw new InvalidDataException();
        void Start()
        {
            service.Start();
            service.WaitForStatus(ServiceControllerStatus.Running, Limit);
            if (GameService.RunningPid() <= 0) throw new InvalidOperationException();
        }
        service.Stop();
        try
        {
            service.WaitForStatus(ServiceControllerStatus.Stopped, Limit);
            CheckExisting();
            File.Replace(staged, image, oldImage);
            File.Replace(pending, receipt, oldReceipt);
            Deployment.Verify();
            next.Verify(user, next.Launcher);
            // Only an explicitly approved service renewal can add missing actions.
            foreach (var product in missing)
            {
                if (Setup.Apply((object)scheduler, folder, user, product, false, () => true, () => added.Add(product)) != 0)
                    throw new InvalidOperationException("setup_registration");
            }
            foreach (var product in actions) RefineTask.Approved(product);
            Start();
            return 0;
        }
        catch
        {
            service.Refresh();
            if (service.Status == ServiceControllerStatus.StartPending)
                service.WaitForStatus(ServiceControllerStatus.Running, Limit);
            if (service.Status == ServiceControllerStatus.Running) service.Stop();
            service.WaitForStatus(ServiceControllerStatus.Stopped, Limit);
            if (File.Exists(oldReceipt)) File.Replace(oldReceipt, receipt, null);
            if (File.Exists(oldImage)) File.Replace(oldImage, image, null);
            foreach (var product in added) Setup.Apply((object)scheduler, folder, user, product, true, () => false);
            Deployment.VerifyService();
            Start();
            return 18;
        }
    }
}
