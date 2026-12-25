#if PC_SERVICE_CHECK
using System.Diagnostics;
using System.IO;
using Link025;

internal sealed partial class InstallSession
{
    // Created locally by a separate QA build before any remote command can arrive.
    // The verified setup image remains open against replacement through UAC.
    private sealed class PcService : ITestService
    {
        private readonly Process manager;
        private readonly EventWaitHandle restart, finish;
        private readonly Registration pc;
        public string Root => Guest.Root;
        public int Pid => Guest.RunningPid() is > 0 and var pid && Registration.Load(Root).Id == pc.Id
            ? pid : throw new IOException("Test service unavailable");

        internal PcService(string setup, Registration registration)
        {
            pc = registration;
            if (!Guest.Absent() || Directory.Exists(Root) || File.Exists(Root) ||
                Program.Required("LINK_TEST_PC_SERVICE") != "register-restart-remove")
                throw new InvalidOperationException("Expected explicit local PC check");
            restart = new EventWaitHandle(false, EventResetMode.AutoReset, $"Local\\Link025-restart-{pc.Id:N}", out var fresh);
            finish = new EventWaitHandle(false, EventResetMode.ManualReset, $"Local\\Link025-finish-{pc.Id:N}", out var unused);
            if (!fresh || !unused) throw new InvalidOperationException("Unexpected service check");
            manager = Process.Start(new ProcessStartInfo(setup) {
                ArgumentList = { "pc-service-check", pc.Id.ToString("N"), pc.User, Convert.ToBase64String(pc.PublicKey) },
                UseShellExecute = true, Verb = "runas", WindowStyle = ProcessWindowStyle.Hidden
            }) ?? throw new IOException("Setup not started");
            try { WaitForPid(0); }
            catch { Dispose(); throw; }
        }

        private void WaitForPid(int previous)
        {
            var watch = Stopwatch.StartNew();
            while (!manager.HasExited && watch.Elapsed < TimeSpan.FromSeconds(30))
            {
                int pid = Guest.RunningPid();
                if (pid > 0 && pid != previous && pid == Pid) return;
                Thread.Sleep(150);
            }
            throw new IOException("Service setup or restart failed");
        }

        public void Restart()
        {
            int previous = Pid;
            restart.Set();
            WaitForPid(previous);
        }

        public void Dispose()
        {
            using (manager)
            using (finish)
            using (restart)
            {
                finish.Set();
                if (!manager.WaitForExit(30000) || !Guest.Absent() || Directory.Exists(Root))
                    throw new IOException("Check the test service and its installation directory");
                if (manager.ExitCode != 0) throw new IOException("Service check incomplete");
            }
        }
    }
}
#endif
