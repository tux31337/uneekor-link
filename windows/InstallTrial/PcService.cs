#if PC_SERVICE_CHECK
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.ServiceProcess;
using System.Threading;

namespace Link025
{
    // Only the explicit PC kit contains this entry point. No guest account, HKCU
    // write, network port, arbitrary package, target path or installation argument.
    internal static partial class Guest
    {
        internal static void CheckLocalService(Guid id, string user, byte[] publicKey)
        {
            Expect(Program.Elevated && Active(Session) && user == Registration.Identity &&
                id != Guid.Empty && Absent() && !Directory.Exists(Root) && !File.Exists(Root),
                "Expected the same elevated user and a clean test location");
            Package.VerifyService(Program.Self);
            using var restart = EventWaitHandle.OpenExisting($"Local\\Link025-restart-{id:N}");
            using var finish = EventWaitHandle.OpenExisting($"Local\\Link025-finish-{id:N}");
            var pc = new Registration { Id = id, User = user, PublicKey = publicKey };
            bool created = false;
            var limit = TimeSpan.FromSeconds(20);
            try
            {
                Prepare(pc, () => created = true);
                using var service = new ServiceController(Name);
                service.Start();
                service.WaitForStatus(ServiceControllerStatus.Running, limit);
                // Restart after each signed update. Only a lookup may follow a restart.
                for (int step = 1; step <= 2; step++)
                {
                    Expect(WaitHandle.WaitAny(new WaitHandle[] { restart, finish }, 120000) == 0,
                        "Update not completed");
                    Expect(Engine.Status(Root, step, out _) == $"applied:1.{step}.0", "No saved result");
                    service.Stop();
                    service.WaitForStatus(ServiceControllerStatus.Stopped, limit);
                    service.Start();
                    service.WaitForStatus(ServiceControllerStatus.Running, limit);
                }
                Expect(finish.WaitOne(90000), "No final lookup");
                CheckResults(Root);
            }
            finally
            {
                if (created)
                {
                    using (var service = new ServiceController(Name))
                    {
                        service.Refresh();
                        if (service.Status == ServiceControllerStatus.Running) service.Stop();
                        service.WaitForStatus(ServiceControllerStatus.Stopped, limit);
                    }
                    ServiceCommand("delete " + Name);
                    Expect(SpinWait.SpinUntil(Absent, limit), "Service deletion pending");
                    if (Directory.Exists(Root)) CleanLocalCheck(id);
                }
            }
        }

        // Failed tests can have a partial step. Validate every path before cleanup,
        // including the registration and any unexpected links or unrelated files.
        private static void CleanLocalCheck(Guid id)
        {
            string state = Path.Combine(Root, "state");
            string[] dirs = { Root, state, Path.Combine(state, "1"), Path.Combine(state, "2") };
            var files = new[] { "Trial.exe", "registration", "enabled" }.Select(name => Path.Combine(Root, name))
                .Append(Path.Combine(state, "lock"))
                .Concat(dirs.Skip(2).SelectMany(dir => StepFiles.Select(file => Path.Combine(dir, file)))).ToArray();
            foreach (string dir in dirs.Where(Directory.Exists))
            {
                Expect(!File.GetAttributes(dir).HasFlag(FileAttributes.ReparsePoint), "Unexpected link");
                foreach (string entry in Directory.GetFileSystemEntries(dir))
                {
                    var attr = File.GetAttributes(entry);
                    Expect(!attr.HasFlag(FileAttributes.ReparsePoint) &&
                        (attr.HasFlag(FileAttributes.Directory) ? dirs.Contains(entry) : files.Contains(entry)),
                        "Unexpected test contents");
                }
            }
            Expect(Registration.Load(Root).Id == id && Absent(), "Different test registration");
            foreach (string file in files.Where(File.Exists)) File.Delete(file);
            foreach (string dir in dirs.Reverse().Where(Directory.Exists)) Directory.Delete(dir);
        }
    }
}
#endif
