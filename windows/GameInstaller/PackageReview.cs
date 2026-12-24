using UneekorLauncher.Software.Updates;
using System.Security.AccessControl;
using System.Security.Principal;
using UneekorLauncher.Link.GameUpdates;

namespace Uneekor.GameInstaller;

// Only the reviewed split Update build is understood. The launcher supplies
// neither a path nor a file table. Decompressed bytes never leave memory.
internal static class PackageReview
{
    private static FileStream Temporary(string root)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var security = new FileSecurity();
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new FileSystemAccessRule(identity.User!, FileSystemRights.FullControl,
            AccessControlType.Allow));
        // Windows closes these exclusive handles on process loss as well.
        var file = new FileInfo(Path.Combine(root, Guid.NewGuid().ToString("N") + ".part"));
        return file.Create(FileMode.CreateNew, FileSystemRights.FullControl, FileShare.None, 256 * 1024,
            FileOptions.DeleteOnClose | FileOptions.SequentialScan, security);
    }

    internal static async Task<int> Receive(string root, ReviewRequest request, Stream pipe, CancellationToken token)
    {
        var files = ReleaseReview.Update;
        if (request.Files != files) throw new InvalidDataException();
        if (new DriveInfo(Path.GetPathRoot(root)!).AvailableFreeSpace <
            files.InstallerBytes + files.DataBytes + 256L * 1024 * 1024) throw new IOException();

        using var image = Temporary(root);
        using var data = Temporary(root);
        var buffer = new byte[1024 * 1024];
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(token);
        async Task Copy(string challenge, FileStream target, long bytes)
        {
            idle.CancelAfter(15000);
            await GameDayReview.Write(pipe, new ReviewReply(request.Nonce, request.Job, request.Scope, challenge),
                idle.Token);
            while (bytes > 0)
            {
                idle.CancelAfter(15000);
                int count = await pipe.ReadAsync(buffer.AsMemory(0, (int)Math.Min(bytes, buffer.Length)), idle.Token);
                if (count == 0) throw new EndOfStreamException();
                target.Write(buffer, 0, count);
                bytes -= count;
            }
            target.Flush(true);
            target.Position = 0;
        }

        await Copy(GameDayReview.SendInstaller, image, files.InstallerBytes);
        GameDayPayload.Verify(image, files.InstallerBytes, files.InstallerHash, buffer, token);
        await Copy(GameDayReview.SendData, data, files.DataBytes);
        if (await GameDayReview.Read<ReviewRequest>(pipe, idle.Token) != (request with { Action = GameDayReview.End }))
            throw new InvalidDataException();

        // During the long local re-read there are no more valid client bytes.
        // Cancellation, a closed launcher or a trailing write aborts the review.
        using var checking = CancellationTokenSource.CreateLinkedTokenSource(token);
        var disconnected = Watch(pipe, checking);
        try
        {
            GameDayPayload.Verify(data, files.DataBytes, files.DataHash, buffer, checking.Token);
            int count = GameDayPayload.InspectGameFiles(data, checking.Token);
            checking.Token.ThrowIfCancellationRequested();
            return count;
        }
        finally
        {
            checking.Cancel();
            await disconnected;
        }
    }

    private static async Task Watch(Stream pipe, CancellationTokenSource checking)
    {
        try { await pipe.ReadAsync(new byte[1], checking.Token); }
        catch (OperationCanceledException) when (checking.IsCancellationRequested) { }
        finally { checking.Cancel(); }
    }
}
