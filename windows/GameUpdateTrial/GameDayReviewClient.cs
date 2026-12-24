#nullable enable
using Microsoft.Win32.SafeHandles;
using System;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed class GameDayReviewClient
{
    private readonly string pipe;
    private readonly Func<int> serverPid;

    internal static GameDayReviewClient? Configured() =>
        Environment.GetEnvironmentVariable("UNEEKOR_LINK_GAMEDAY_REVIEW") == "1"
            ? new(GameDayReview.Pipe, RunningService) : null;

    private GameDayReviewClient(string name, Func<int> pid) => (pipe, serverPid) = (name, pid);

#if DEBUG
    internal static GameDayReviewClient Isolated(Guid id, int pid) =>
        new(GameDayReview.Pipe + "." + id.ToString("N"), () => pid);
#endif

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenSCManager(string? machine, string? database, uint access);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenService(IntPtr manager, string service, uint access);
    [DllImport("advapi32.dll")]
    private static extern bool QueryServiceStatusEx(IntPtr service, int level, [Out] int[] status, int size, out int needed);
    [DllImport("advapi32.dll")]
    private static extern bool CloseServiceHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafePipeHandle CreateFile(string path, PipeAccessRights rights, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    private static int RunningService()
    {
        var manager = OpenSCManager(null, null, 1); // SC_MANAGER_CONNECT
        if (manager == IntPtr.Zero) return 0;
        IntPtr service = IntPtr.Zero;
        try
        {
            service = OpenService(manager, GameDayReview.Service, 4); // SERVICE_QUERY_STATUS
            var status = new int[9];
            return service != IntPtr.Zero && QueryServiceStatusEx(service, 0, status, 36, out _) &&
                status[0] == 0x10 && status[1] == 4 ? status[7] : 0;
        }
        finally
        {
            if (service != IntPtr.Zero) CloseServiceHandle(service);
            CloseServiceHandle(manager);
        }
    }

    private async Task<NamedPipeClientStream> Connect(CancellationToken token)
    {
        // Generic write would also require the right to create pipe instances.
        const uint overlapped = 0x40000000, identification = 0x110000;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            var handle = CreateFile(@"\\.\pipe\" + pipe, GameDayReview.Access, 0, IntPtr.Zero, 3,
                overlapped | identification, IntPtr.Zero);
            if (!handle.IsInvalid) return new(PipeDirection.InOut, true, true, handle);
            int error = Marshal.GetLastWin32Error();
            handle.Dispose();
            if (error is not (2 or 121 or 231)) throw new IOException();
            await Task.Delay(25, token);
        }
    }

    internal Task<string> Submit(UpdateKey key, DownloadCheckpoint? receipt, CancellationToken token,
        Stream? image = null, Stream? data = null) =>
        Exchange(key, receipt == null ? "requirements" : "review", receipt == null ? null :
            new(receipt.InstallerBytes, receipt.DataBytes, receipt.InstallerHash, receipt.DataHash), token, image, data);

    internal Task<string> Lookup(UpdateKey key, CancellationToken token) => Exchange(key, "lookup", null, token);

    private async Task<string> Exchange(UpdateKey key, string action, ReviewFiles? files, CancellationToken token,
        Stream? image = null, Stream? data = null)
    {
        if (files is { Valid: false } || key.ReleaseId != GameDayReview.Release ||
            !Guid.TryParseExact(key.JobId, "D", out var job) || job == Guid.Empty) return "package_mismatch";
        string scope = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(key)));
        var request = new ReviewRequest(Guid.NewGuid(), action, job, scope, key.ReleaseId, files);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(1500);
        try
        {
            int pid = serverPid();
            if (pid <= 0) return "service_unavailable";
            using var client = await Connect(deadline.Token);
            if (!GetNamedPipeServerProcessId(client.SafePipeHandle, out int actual) ||
                pid != actual || serverPid() != actual) return "service_unavailable";
            async Task<string> Reply()
            {
                var reply = await GameDayReview.Read<ReviewReply>(client, deadline.Token);
                if (reply.Nonce != request.Nonce || reply.Scope != scope || reply.Job != job)
                    throw new InvalidDataException();
                return reply.Reason;
            }
            await GameDayReview.Write(client, request, deadline.Token);
            string reason = await Reply();
            if (reason == GameDayReview.SendInstaller)
            {
                if (action != "review" || files == null || image == null || data == null ||
                    image.Position != 0 || data.Position != 0 || image.Length != files.InstallerBytes ||
                    data.Length != files.DataBytes) throw new InvalidDataException();
                deadline.CancelAfter(GameDayReview.BodyLimit);
                await image.CopyToAsync(client, 128 * 1024, deadline.Token);
                reason = await Reply();
                if (reason == GameDayReview.SendData)
                {
                    await data.CopyToAsync(client, 256 * 1024, deadline.Token);
                    await GameDayReview.Write(client, request with { Action = GameDayReview.End }, deadline.Token);
                    reason = await Reply();
                }
            }
            return GameDayReview.Decision(reason) || reason == "review_missing" ? reason : "service_unavailable";
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or OperationCanceledException
            or InvalidDataException or JsonException)
        {
            token.ThrowIfCancellationRequested();
            return "service_unavailable";
        }
    }
}
