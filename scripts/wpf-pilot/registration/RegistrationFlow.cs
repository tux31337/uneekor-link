using System;
using System.ComponentModel;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Views
{
    internal sealed class RegistrationFlow
    {
#if LINK_GAME_SERVICE
        internal const string Service = Link.GameUpdates.GameService.Name;
#else
        internal const string Service = "UneekorLauncherRegistrationTest";
#endif
        internal enum State { Missing, Registered, Conflict }
        internal enum Outcome { AlreadyChecked, AlreadyRegistered, Skipped, Canceled, Installed, Failed, Conflict }
        private int checkedOnce;

        internal static State Read(Func<bool> matchesTest)
        {
            using (var controller = new ServiceController(Service))
            {
                // Stopped is still registered. Access denied or an unavailable SCM is not "missing".
                try { _ = controller.Status; }
                catch (InvalidOperationException e) when (e.InnerException is Win32Exception w && w.NativeErrorCode == 1060)
                {
                    return State.Missing;
                }
            }
            return matchesTest() ? State.Registered : State.Conflict;
        }

        internal async Task<Outcome> CheckAsync(Func<State> read, Func<bool> confirm, Func<Task<int>> install)
        {
            if (Interlocked.Exchange(ref checkedOnce, 1) != 0) return Outcome.AlreadyChecked;
            var state = await Task.Run(read);
            if (state == State.Registered) return Outcome.AlreadyRegistered;
            if (state != State.Missing) return Outcome.Conflict;
            if (!confirm()) return Outcome.Skipped;

            // Another instance may have finished registration while the prompt was open.
            state = await Task.Run(read);
            if (state == State.Registered) return Outcome.AlreadyRegistered;
            if (state != State.Missing) return Outcome.Conflict;
            int exitCode;
            try { exitCode = await install(); }
            catch (Win32Exception e) when (e.NativeErrorCode == 1223) { return Outcome.Canceled; }
            if (exitCode == 2) return Outcome.Canceled;
            return exitCode == 0 && await Task.Run(read) == State.Registered ? Outcome.Installed : Outcome.Failed;
        }
    }
}
