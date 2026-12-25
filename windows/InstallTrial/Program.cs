using System;
using System.Diagnostics;
using System.IO;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;

// The isolated .NET Framework 4.8 kit shares the launcher's record types.
namespace System.Runtime.CompilerServices
{
    internal static class IsExternalInit { }
}

namespace Link025
{
    internal sealed class TrialService : ServiceBase
    {
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private Task listener;

        internal TrialService()
        {
            ServiceName = Guest.Name;
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            var pc = Registration.Load(Guest.Root);
            listener = Channel.Listen(pc, new Engine(Guest.Root, pc, true), stop.Token);
            if (listener.IsFaulted) listener.GetAwaiter().GetResult();
            listener.ContinueWith(_ => Stop(), TaskContinuationOptions.OnlyOnFaulted);
        }

        protected override void OnStop()
        {
            stop.Cancel();
            if (!listener.IsFaulted) listener.GetAwaiter().GetResult();
        }
    }

    internal static class Program
    {
        internal static string Self => Process.GetCurrentProcess().MainModule.FileName;
        internal static bool Elevated => new WindowsPrincipal(WindowsIdentity.GetCurrent())
            .IsInRole(WindowsBuiltInRole.Administrator);

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length == 1 && args[0] == "service" && !Environment.UserInteractive &&
                    Self.Equals(Path.Combine(Guest.Root, "Trial.exe"), StringComparison.OrdinalIgnoreCase))
                {
                    ServiceBase.Run(new TrialService());
                    return 0;
                }
                if (args.Length == 1 && args[0] == "verify" && !Elevated)
                    Verify.Run();
                else if (args.Length == 6 && args[0] == "verify-lookup" && !Elevated && Console.IsOutputRedirected)
                    Verify.ReadResult(Guid.ParseExact(args[1], "N"), int.Parse(args[2]),
                        Guid.ParseExact(args[3], "N"), args[4], long.Parse(args[5]));
                else if (args.Length == 3 && args[0] == "console" && !Elevated)
                    Verify.Host(args[1], args[2]);
#if PC_SERVICE_CHECK
                else if (args.Length == 4 && args[0] == "pc-service-check" && Elevated)
                    Guest.CheckLocalService(Guid.ParseExact(args[1], "N"), args[2], Convert.FromBase64String(args[3]));
#endif
                else
                    Guest.Run(args);
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                return 1;
            }
        }
    }
}
