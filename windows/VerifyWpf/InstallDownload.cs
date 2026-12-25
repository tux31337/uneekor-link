#if GAME_INSTALL_TRIAL
using System.IO;
using System.Net.Http;
using GameUpdateTrial;
using Link025;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

internal sealed partial class InstallSession
{
    private readonly int port = int.Parse(Program.Required("LINK_TEST_DOWNLOAD_PORT"),
        System.Globalization.CultureInfo.InvariantCulture);
    private CancellationTokenSource? receiving;
    private readonly object writeGate = new();
    private string Cache(UpdateKey key) => Path.Combine(root, "download-" + key.JobId);

    // Commands are serialized by the dispatcher. Drain the old writer before a resume,
    // including when the phone resumes immediately after seeing the pause response.
    private bool ControlDownload(GameRequest request)
    {
        lock (writeGate) return ChangeDownload(request);
    }

    private bool ChangeDownload(GameRequest request)
    {
        if (Key is not { } key || request.job_id != Guid.Parse(key.JobId).ToString() ||
            checkpoint?.Key != key || transfer == null || sending != null) return false;
        var client = clients[key];
        var before = client.Status;
        switch (request.action)
        {
            case "pause" when request.seq is long seq:
                client.Jobs.Pause(key, seq);
                if (client.Status.Phase != UpdatePhase.Paused || before.Phase != UpdatePhase.Downloading) return false;
                break;
            case "resume" when request.seq == before.Seq &&
                before.Phase is UpdatePhase.Paused or UpdatePhase.Interrupted:
                client.Jobs.Resume(key, before.Seq);
                checkpoint = WithControl(checkpoint, request);
                BeginDownload(client, transfer, checkpoint);
                return true;
            case "cancel":
                client.Jobs.Cancel(key);
                if (!before.CanCancel || client.Status.Reason != "canceled") return false;
                break;
            default: return false;
        }
        receiving?.Cancel();
        if (request.action == "pause") checkpoint = WithControl(checkpoint, request);
        var job = checkpoint;
        var status = client.Status;
        var previous = worker;
        worker = Task.Run(async () => {
            await previous;
            if (status.Phase == UpdatePhase.Paused)
                Remember(job, status, DownloadCheckpoint.Read(Cache(key)));
            else Discard(key);
        });
        return true;
    }

    private static InstallCheckpoint WithControl(InstallCheckpoint job, GameRequest request) =>
        job with { Controls = [.. job.Controls ?? [], request] };

    private void Remember(InstallCheckpoint job, UpdateStatus state, DownloadCheckpoint? prefix)
    {
        if (prefix == null || prefix.InstallerBytes + prefix.DataBytes != state.Received)
            throw new InvalidDataException("Download observation differs from disk");
        (job with { Seq = state.Seq, Download = state, Prefix = prefix }).Save(root);
    }

    private void Discard(UpdateKey key)
    {
        var folder = Cache(key);
        File.Delete(Path.Combine(root, "current"));
        if (!Directory.Exists(folder) || File.GetAttributes(folder).HasFlag(FileAttributes.ReparsePoint)) return;
        foreach (var name in new[] { "download.json", "installer.part", "data.part" })
            File.Delete(Path.Combine(folder, name));
    }

    private void BeginDownload(InstallServiceClient client, Request files, InstallCheckpoint job)
    {
        var previous = receiving;
        receiving = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        worker = Download(worker, previous, client, files, job, receiving.Token);
    }

    private async Task Download(Task previous, CancellationTokenSource? prior, InstallServiceClient client,
        Request files, InstallCheckpoint job, CancellationToken token)
    {
        var key = client.Key;
        await previous;
        prior?.Dispose();
        await Task.Run(async () =>
        {
            string folder = Cache(key);
            var signed = new SignedDownload(files.Release);
            try
            {
                Directory.CreateDirectory(folder);
                void Progress(long image, long data)
                {
                    client.Jobs.Progress(key, client.Status.Seq, image, data);
                }
                void Persist(DownloadCheckpoint prefix)
                {
                    var status = client.Status;
                    if (!token.IsCancellationRequested && status.Phase == UpdatePhase.Downloading)
                        Remember(job, status, prefix);
                }
                await signed.Receiver(port, writeGate).ReceiveAsync(folder, key, Progress, token, Persist);
                if (!await captured.WaitAsync(30000, token)) throw new TimeoutException("Missing verification capture");
                token.ThrowIfCancellationRequested();
                signed.HandOff(folder, files);
                token.ThrowIfCancellationRequested();
                client.PrepareDownloaded();
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
            catch (Exception error) when (error is IOException or HttpRequestException or OperationCanceledException)
            {
                // Only a fully accounted prefix is resumable. Never treat local damage as a retry.
                var status = client.Status;
                var prefix = DownloadCheckpoint.Read(folder);
                if (status.Phase == UpdatePhase.Downloading && prefix != null &&
                    prefix.InstallerBytes + prefix.DataBytes == status.Received)
                {
                    client.Jobs.Interrupt(key, status.Seq);
                    if (client.Status.Phase == UpdatePhase.Interrupted) Remember(job, client.Status, prefix);
                    return;
                }
                client.Jobs.InvalidFiles(key);
            }
            catch (Exception error) when (InvalidRecord(error)) { client.Jobs.InvalidFiles(key); }
            if (!token.IsCancellationRequested) Discard(key);
        });
        if (client.Status.Phase == UpdatePhase.Permitted && !token.IsCancellationRequested)
            await Apply(client, files.Release, job);
    }

    private async Task RestoreTransfer(InstallCheckpoint saved, LinkLogin login)
    {
        try
        {
            var key = saved.Key;
            var files = new Request { Job = Guid.ParseExact(key.JobId, "N"), Release = new Package(saved.Step) };
            var client = await Task.Run(async () =>
            {
                // A new window can finish validating the download, but it has neither
                // the original instance nor an issuer. It can never request a start.
                var restored = new InstallServiceClient(Launcher(login, true), files, null, null);
                var folder = Cache(key);
                if (files.Release.Expired || restored.Key != key || saved.Download == null || saved.Prefix == null ||
                    File.Exists(Ticket(key)) ||
                    DownloadCheckpoint.Read(folder) != saved.Prefix ||
                    !restored.Jobs.RestoreDownload(key, saved.Download))
                    throw new InvalidDataException("Stale download");
                await new SignedDownload(files.Release).Receiver(port).ReceiveAsync(folder, key, (image, data) => {
                    if (image + data != restored.Status.Received) throw new InvalidDataException("Stale prefix");
                }, stop.Token, inspectOnly: true);
                Remember(saved, restored.Status, saved.Prefix);
                return restored;
            });
            if (login.Ended.IsCancellationRequested || stop.IsCancellationRequested) return;
            checkpoint = saved with { Download = null, Prefix = null };
            transfer = files;
            clients.Add(key, client);
            Key = key;
        }
        catch (Exception error) when (InvalidRecord(error)) { Blocked = true; }
    }
}
#endif
