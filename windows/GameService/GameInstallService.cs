using Microsoft.Win32.SafeHandles;
using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.RefineUpdater;

internal sealed class GameInstallService : ServiceBase
{
    private readonly CancellationTokenSource stop = new();
    private Task? listener;

    private GameInstallService()
    {
        ServiceName = GameService.Name;
        AutoLog = false;
        CanShutdown = true;
    }

    private static int Main(string[] args)
    {
        try
        {
            if (args is ["--service"])
            {
                using var service = new GameInstallService();
                Run(service);
                return 0;
            }
            if (args is ["--register", var value] && int.TryParse(value, out int pid) && pid > 0)
                return ServiceRegistration.Register(pid);
            if (args is ["--renew", var process, var previous] && int.TryParse(process, out int caller) && caller > 0 &&
                previous.Length == 64 && previous.All(Uri.IsHexDigit))
                return ServiceRegistration.Register(caller, previous);
            return Program.RunWorker(args).GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"{ex.GetType().Name} 0x{ex.HResult:X8}");
            return 10;
        }
    }

    protected override void OnStart(string[] args)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!identity.IsSystem || args.Length != 0 ||
            !string.Equals(Environment.ProcessPath, GameService.Executable, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        Deployment.VerifyService();
        var registration = GameService.Registration.Read();
        listener = Listen(registration, stop.Token);
        if (listener.IsCompleted) listener.GetAwaiter().GetResult();
    }

    protected override void OnStop()
    {
        stop.Cancel();
        listener?.GetAwaiter().GetResult();
    }

    protected override void OnShutdown() => OnStop();

    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle handle, out int pid);
    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    internal static NamedPipeServerStream Open(string name, SecurityIdentifier owner)
    {
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
            PipeAccessRights.FullControl, AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
            PipeAccessRights.FullControl, AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(owner, GameService.Access, AccessControlType.Allow));
        return NamedPipeServerStreamAcl.Create(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.FirstPipeInstance, 4096, 4096, acl);
    }

    internal static async Task<byte[]> Read(NamedPipeServerStream pipe, SecurityIdentifier owner, string expected,
        CancellationToken token)
    {
        var frame = new byte[21];
        await pipe.ReadExactlyAsync(frame, token);
        if (!Enum.IsDefined((InstallProduct)frame[0]) || new Guid(frame.AsSpan(1, 16)) == Guid.Empty ||
            !GetNamedPipeClientProcessId(pipe.SafePipeHandle, out int pid) || pid <= 0)
            throw new InvalidDataException();
        using var peer = Process.GetProcessById(pid);
        if (peer.SessionId <= 0 || peer.SessionId != WTSGetActiveConsoleSessionId() ||
            !string.Equals(peer.MainModule?.FileName, expected, StringComparison.OrdinalIgnoreCase) ||
            (expected != GameService.Executable && pid != BitConverter.ToInt32(frame, 17)))
            throw new UnauthorizedAccessException();
        bool sameUser = false;
        pipe.RunAsClient(() => {
            using var client = WindowsIdentity.GetCurrent(true);
            sameUser = client?.User == owner;
        });
        if (!sameUser) throw new UnauthorizedAccessException();
        return frame;
    }

    internal static async Task Acknowledge(NamedPipeServerStream pipe, byte[] frame, CancellationToken token)
    {
        await pipe.WriteAsync(frame, token);
        // Disconnect discards pending data. Wait until the client has read its echo.
        if (await pipe.ReadAsync(new byte[1], token) != 0) throw new InvalidDataException();
    }

    private static async Task Listen(GameService.Registration registration, CancellationToken stop)
    {
        var owner = new SecurityIdentifier(registration.Owner);
        using var requests = Open(GameService.Pipe, owner);
        while (!stop.IsCancellationRequested)
        {
            try
            {
                await requests.WaitForConnectionAsync(stop);
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                timeout.CancelAfter(TimeSpan.FromSeconds(14));
                var token = timeout.Token;
                var request = await Read(requests, owner, registration.Launcher, token);
                registration.Verify(owner, registration.Launcher);
                var product = (InstallProduct)request[0];
                if (InstallClaims.Next(product, new Guid(request.AsSpan(1, 16))) == null) continue;

                // Session 0 must never run NSIS. Only dispatch the protected action
                // in the consenting user's interactive session, without credentials.
                using var worker = Open(GameService.Worker, new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null));
                dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service", true)!)!;
                scheduler.Connect();
                object task = scheduler.GetFolder(@"\").GetTask(RefinePackage.TaskName(product));
                RefineTask.Demand(task, product, owner);
                await Acknowledge(requests, request, token);
                await worker.WaitForConnectionAsync(token);
                var proof = await Read(worker, owner, GameService.Executable, token);
                if (!request.AsSpan().SequenceEqual(proof)) throw new UnauthorizedAccessException();
                await Acknowledge(worker, proof, token);
            }
            catch (Exception) when (!stop.IsCancellationRequested)
            {
                // A refused, malformed or abandoned request cannot authorize a retry.
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { break; }
            finally
            {
                // IsConnected may already be false after a client closes.
                try { requests.Disconnect(); } catch (InvalidOperationException) { }
            }
        }
    }
}
