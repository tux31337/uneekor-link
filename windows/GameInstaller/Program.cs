using Microsoft.Win32.SafeHandles;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.GameInstaller;

internal sealed class InstallerService : ServiceBase
{
    private readonly CancellationTokenSource lifetime = new();
    private Task? listener;

    private InstallerService()
    {
        ServiceName = GameDayReview.Service;
        AutoLog = false;
        CanShutdown = true;
    }

    protected override void OnStart(string[] args)
    {
        var home = AppContext.BaseDirectory;
        var user = new SecurityIdentifier(File.ReadAllText(Path.Combine(home, "user.sid")).Trim());
        var root = Path.Combine(home, "Reviews");
        if (args.Length != 0 || !user.IsAccountSid() || !Directory.Exists(root) ||
            File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
        listener = Listen(GameDayReview.Pipe, user, root, lifetime.Token);
        if (listener.IsCompleted) listener.GetAwaiter().GetResult();
    }

    protected override void OnStop()
    {
        lifetime.Cancel();
        listener?.GetAwaiter().GetResult();
    }

    protected override void OnShutdown() => OnStop();

    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle handle, out int session);

    private static async Task Listen(string name, SecurityIdentifier user, string root, CancellationToken stop)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null),
            PipeAccessRights.FullControl, AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(identity.User!, PipeAccessRights.FullControl, AccessControlType.Allow));
        acl.AddAccessRule(new PipeAccessRule(user, GameDayReview.Access, AccessControlType.Allow));
        var store = new ReviewStore(root, user.Value);
        using var pipe = NamedPipeServerStreamAcl.Create(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.FirstPipeInstance, 256 * 1024, 4096, acl);
        while (!stop.IsCancellationRequested)
        {
            bool connected = false;
            try
            {
                await pipe.WaitForConnectionAsync(stop);
                connected = true;
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                timeout.CancelAfter(2000);
                var request = await GameDayReview.Read<ReviewRequest>(pipe, timeout.Token);
                if (!GetNamedPipeClientSessionId(pipe.SafePipeHandle, out int session) || session <= 0) continue;
                bool allowed = false;
                pipe.RunAsClient(() => {
                    using var client = WindowsIdentity.GetCurrent(true);
                    allowed = client?.User == user;
                });
                if (!allowed) continue;
                var result = await store.Handle(request, pipe, timeout);
                await GameDayReview.Write(pipe, new ReviewReply(request.Nonce, request.Job,
                    request.Scope, result), timeout.Token);
                // Disconnect discards unread data. Wait for client close with a bounded timeout.
                timeout.CancelAfter(2000);
                await pipe.ReadAsync(new byte[1], timeout.Token);
            }
            catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException
                or OperationCanceledException or JsonException or System.Security.SecurityException)
            {
                // A malformed or abandoned request never triggers a second submission.
            }
            finally { if (connected) pipe.Disconnect(); }
        }
    }

    private static int Main(string[] args)
    {
#if DEBUG
        if (args is ["--review", var name] && Guid.TryParseExact(name, "D", out var id) && id != Guid.Empty)
        {
            using var current = WindowsIdentity.GetCurrent();
            if (new WindowsPrincipal(current).IsInRole(WindowsBuiltInRole.Administrator)) return 3;
            var root = Directory.CreateDirectory(Path.Combine(Environment.CurrentDirectory, "reviews")).FullName;
            Listen(GameDayReview.Pipe + "." + id.ToString("N"), current.User!, root, CancellationToken.None)
                .GetAwaiter().GetResult();
            return 0;
        }
#endif
        if (args.Length != 0 || Environment.UserInteractive) return 2;
        using var service = new InstallerService();
        Run(service);
        return 0;
    }
}
