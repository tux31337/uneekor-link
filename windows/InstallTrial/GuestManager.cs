#nullable disable
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
#if !GAME_INSTALL_TRIAL
using System.ServiceProcess;
#endif

namespace Link025
{
    // The WPF client can only query SCM. Management belongs to the signed test kit.
    internal static partial class Guest
    {
#if GAME_INSTALL_TRIAL
        internal const string Name = "UneekorLinkLab025";
        internal static string Root => Path.Combine(Environment.GetFolderPath(
            Environment.SpecialFolder.ProgramFiles), "Link025Lab");
#else
        private const string Account = @"NT SERVICE\" + Name;
#endif

        [DllImport("advapi32.dll")]
        private static extern bool CloseServiceHandle(IntPtr handle);

        private sealed class SafeServiceHandle : Microsoft.Win32.SafeHandles.SafeHandleZeroOrMinusOneIsInvalid
        {
            public SafeServiceHandle() : base(true) { }
            protected override bool ReleaseHandle() => CloseServiceHandle(handle);
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ServiceStatus
        {
            public uint Type, State, Controls, Exit, SpecificExit, Checkpoint, WaitHint;
            public int Pid;
            public uint Flags;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeServiceHandle OpenSCManager(string machine, string database, int access);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeServiceHandle OpenService(SafeServiceHandle manager, string name, int access);
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool QueryServiceStatusEx(SafeServiceHandle service, int level,
            out ServiceStatus status, int size, out int needed);

        private static int ServicePid()
        {
            using var manager = OpenSCManager(null, null, 1); // SC_MANAGER_CONNECT
            if (manager.IsInvalid) throw new Win32Exception();
            using var service = OpenService(manager, Name, 4); // SERVICE_QUERY_STATUS
            if (service.IsInvalid)
            {
                int error = Marshal.GetLastWin32Error();
                if (error == 1060) return -1;
                throw new Win32Exception(error);
            }
            if (!QueryServiceStatusEx(service, 0, out var status, Marshal.SizeOf<ServiceStatus>(), out _))
                throw new Win32Exception();
            return status.State == 4 ? status.Pid : 0;
        }

        internal static int RunningPid() => Math.Max(0, ServicePid());
        internal static bool Absent() => ServicePid() == -1;

#if !GAME_INSTALL_TRIAL
        private static void ServiceCommand(string arguments)
        {
            using var command = Process.Start(new ProcessStartInfo(
                Path.Combine(Environment.SystemDirectory, "sc.exe"), arguments) {
                UseShellExecute = false, CreateNoWindow = true
            });
            Expect(command.WaitForExit(10000) && command.ExitCode == 0, "SCM operation failed");
        }

        private static void Allow(DirectorySecurity security, SecurityIdentifier sid, FileSystemRights rights)
        {
            security.AddAccessRule(new FileSystemAccessRule(sid, rights,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                PropagationFlags.None, AccessControlType.Allow));
        }

        private static DirectorySecurity Permissions(Registration pc, bool state)
        {
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            Allow(security, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                FileSystemRights.FullControl);
            Allow(security, new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                FileSystemRights.FullControl);
            Allow(security, new SecurityIdentifier(pc.User), FileSystemRights.ReadAndExecute);
#if !PC_SERVICE_CHECK
            if (!state) Allow(security, new SecurityIdentifier(LocalSid("LinkLabB")), FileSystemRights.ReadAndExecute);
#endif
            var service = (SecurityIdentifier)new NTAccount(Account).Translate(typeof(SecurityIdentifier));
            Allow(security, service, state ? FileSystemRights.Modify : FileSystemRights.ReadAndExecute);
            return security;
        }

        private static void Prepare(Registration pc, Action created = null)
        {
            Expect(Absent() && !Directory.Exists(Root) && !File.Exists(Root), "Expected clean guest");
            using var key = CngKey.Import(pc.PublicKey, CngKeyBlobFormat.EccPublicBlob);
            Expect(pc.Id != Guid.Empty && key.KeySize == 256 && key.AlgorithmGroup == CngAlgorithmGroup.ECDsa,
                "Unexpected test issuer");
            string path = Path.Combine(Root, "Trial.exe");
            // The virtual account is scoped to this service. No password, startup task or boot start.
            ServiceCommand($"create {Name} type= own start= demand " +
                $"binPath= \"\\\"{path}\\\" service\" obj= \"{Account}\"");
            created?.Invoke();
            Directory.CreateDirectory(Root, Permissions(pc, false));
            pc.Save(Root);
            Directory.CreateDirectory(Path.Combine(Root, "state"), Permissions(pc, true));
            Engine.Create(path, File.ReadAllBytes(Program.Self));
            Package.VerifyService(path);
            Engine.Create(Path.Combine(Root, "enabled"), new byte[] { 1 });
        }

        private static void Confirm(string action)
        {
            Console.WriteLine($"Type {action} only after the corresponding observation in the QA checklist.");
            Expect(Console.ReadLine() == action, "Stopped. Preserve evidence and restore the snapshot.");
        }

        private static void CheckResults(string root)
        {
            Expect(Engine.Status(root, 1, out var one) == "applied:1.1.0" &&
                Engine.Status(root, 2, out var two) == "applied:1.2.0" && one != two, "Incomplete results");
        }

        private static void Manage(Registration pc)
        {
            // On an unexpected condition leave evidence intact for the snapshot operator.
            Prepare(pc);
            using (var controller = new ServiceController(Name))
            {
                var limit = TimeSpan.FromSeconds(20);
                controller.Start();
                controller.WaitForStatus(ServiceControllerStatus.Running, limit);
                Confirm("restart");
                CheckResults(Root);
                controller.Stop();
                controller.WaitForStatus(ServiceControllerStatus.Stopped, limit);
                controller.Start();
                controller.WaitForStatus(ServiceControllerStatus.Running, limit);
                Confirm("disable");
                CheckResults(Root);
                File.Delete(Path.Combine(Root, "enabled"));
                Confirm("remove");
                controller.Stop();
                controller.WaitForStatus(ServiceControllerStatus.Stopped, limit);
            }
            CheckRemoval(Root, pc.Id);
            ServiceCommand("delete " + Name);
            WaitFor(Absent, "service deletion");
            RemoveFiles(Root, pc.Id);
        }

        private static readonly string[] StepFiles =
            { "start", "fixture.exe", "fixture.dat", "calls.log", "applied.txt", "done" };

        private static void CheckFolder(string folder, string[] files, params string[] directories)
        {
            const FileAttributes mask = FileAttributes.Directory | FileAttributes.ReparsePoint;
            const string error = "Unexpected installation files";
            Expect((File.GetAttributes(folder) & mask) == FileAttributes.Directory &&
                Directory.GetFileSystemEntries(folder).Length == files.Length + directories.Length, error);
            foreach (string file in files)
                Expect((File.GetAttributes(Path.Combine(folder, file)) & (mask | FileAttributes.ReadOnly)) == 0, error);
            foreach (string child in directories)
                Expect((File.GetAttributes(Path.Combine(folder, child)) & mask) == FileAttributes.Directory, error);
        }

        private static void CheckRemoval(string root, Guid registration)
        {
            string state = Path.Combine(root, "state");
            Expect(!File.Exists(Path.Combine(root, "enabled")), "Unexpected removal state");
            // Inspect the entire tree before deleting even the first piece of evidence.
            CheckFolder(root, new[] { "Trial.exe", "registration" }, "state");
            CheckFolder(state, new[] { "lock" }, "1", "2");
            CheckFolder(Path.Combine(state, "1"), StepFiles);
            CheckFolder(Path.Combine(state, "2"), StepFiles);
            Expect(Registration.Load(root).Id == registration, "Unexpected removal state");
            CheckResults(root);
            Package.VerifyService(Path.Combine(root, "Trial.exe"));
        }

        internal static void RemoveFiles(string root, Guid registration)
        {
            Expect(Absent(), "Unexpected removal state");
            CheckRemoval(root, registration);
            string state = Path.Combine(root, "state");
            // Only the known files in this fresh lab installation may be removed.
            foreach (string step in new[] { "1", "2" })
            {
                string folder = Path.Combine(state, step);
                foreach (string file in StepFiles)
                    File.Delete(Path.Combine(folder, file));
                Directory.Delete(folder);
            }
            File.Delete(Path.Combine(state, "lock"));
            Directory.Delete(state);
            File.Delete(Path.Combine(root, "Trial.exe"));
            File.Delete(Path.Combine(root, "registration"));
            Directory.Delete(root);
        }
#endif
    }
}
