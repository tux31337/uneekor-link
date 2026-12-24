#if DEBUG && WINDOWS
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    private const string Cache = "target/qa-025/GameDay_Update_2026.11.9.0";

    // No fallback to HTTP. Exercise the launcher's normal full transfer and its held handles.
    private sealed class Archive : HttpMessageHandler
    {
        internal int Reads;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            var url = request.RequestUri!.AbsoluteUri;
            var path = url == PackageDownload.GameDayUrl ? Cache + ".exe.bin" :
                url == PackageDownload.GameDayUrl[..^4] + ".nsisbin" ? Cache + ".nsisbin.bin" :
                throw new InvalidDataException();
            var range = request.Headers.Range!.Ranges.Single();
            long length = new FileInfo(path).Length;
            if (++Reads > 2 || range.From != 0 || range.To != length - 1) throw new InvalidDataException();
            var response = new HttpResponseMessage(HttpStatusCode.PartialContent) {
                Content = new StreamContent(File.OpenRead(path))
            };
            response.Headers.ETag = request.Headers.IfRange!.EntityTag;
            response.Content.Headers.ContentRange = new ContentRangeHeaderValue(0, length - 1, length);
            response.Content.Headers.ContentLength = length;
            return Task.FromResult(response);
        }
    }

    // Change only the bytes written into the test pipe. The archive stays read-only.
    private sealed class ProbedBody(Action? interrupt = null)
        : FileStream(Cache + ".nsisbin.bin", FileMode.Open, FileAccess.Read, FileShare.Read)
    {
        public override async Task CopyToAsync(Stream destination, int bufferSize, CancellationToken token)
        {
            var first = new byte[1024 * 1024];
            await ReadExactlyAsync(first, token);
            if (interrupt == null) first[^1] ^= 1;
            await destination.WriteAsync(first, token);
            if (interrupt == null)
            {
                await base.CopyToAsync(destination, bufferSize, token);
                return;
            }
            interrupt();
            token.ThrowIfCancellationRequested();
            throw new IOException("Service stopped");
        }
    }

    internal static async Task Payload(string run)
    {
        var files = ReleaseReview.Update;
        var receipt = new DownloadCheckpoint("test", files.InstallerBytes, files.DataBytes,
            files.InstallerHash, files.DataHash);
        var key = new UpdateKey("pc", "user", "session", Guid.NewGuid().ToString(), GameDayReview.Release);
        var records = Path.Combine(run, "reviews");
        string Record(UpdateKey job) => Path.Combine(records, Guid.Parse(job.JobId).ToString("N") + ".json");
        bool Clean() => !Directory.EnumerateFiles(records, "*.part").Any();
        Process? host = null;
        void Stop()
        {
            if (host == null) return;
            if (!host.HasExited) host.Kill();
            host.WaitForExit();
            host.Dispose();
            host = null;
        }
        GameDayReviewClient Open(string build)
        {
            Stop();
            var id = Guid.NewGuid();
            var program = Path.Combine(run, build, "bin/UneekorGameInstaller/debug/UneekorGameInstaller.exe");
            host = Process.Start(new ProcessStartInfo(program, "--review " + id) {
                CreateNoWindow = true, UseShellExecute = false, WorkingDirectory = run
            })!;
            return GameDayReviewClient.Isolated(id, host.Id);
        }

        using var limit = new CancellationTokenSource(TimeSpan.FromMinutes(15));
        var token = limit.Token;
        using var source = new Archive();
        using var offline = new HttpClient(source);
        GameDayDownload? worker = null;
        try
        {
            using var image = new MemoryStream(File.ReadAllBytes(Cache + ".exe.bin"));
            using var data = File.OpenRead(Cache + ".nsisbin.bin");
            var client = Open("unsigned");
            Check(await client.Submit(key, receipt, token, image, data) == "publisher_missing" &&
                image.Position == 0 && data.Position == 0 && Clean(), "unsigned service reads no bytes");
            client = Open("signed");
            Check(await client.Submit(key, receipt, token, image, data) == "publisher_missing" &&
                image.Position == 0 && data.Position == 0, "previous denial remains immutable");
            UpdateKey Fresh() => key with { JobId = Guid.NewGuid().ToString() };
            Check(await client.Submit(Fresh(), null, token) == "installer_unsupported" && Clean(),
                "signed requirements have no body or permission");
            var corrupt = Fresh();
            image.WriteByte(0);
            image.Position = 0;
            Check(await client.Submit(corrupt, receipt, token, image, data) == "package_mismatch" &&
                image.Position == image.Length && data.Position == 0 && Clean(), "changed EXE stops before data");
            var pending = Fresh();
            using (var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(8)))
            using (var interrupted = new ProbedBody(cancel.Cancel))
            using (var valid = File.OpenRead(Cache + ".exe.bin"))
            {
                try { await client.Submit(pending, receipt, cancel.Token, valid, interrupted); }
                catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
                Check(interrupted.Position > 0 && await client.Lookup(pending, token) == "review_missing" &&
                    Clean(), "cancel during data removes both temporary copies");
            }
            using (var interrupted = new ProbedBody(Stop))
            using (var valid = File.OpenRead(Cache + ".exe.bin"))
            {
                Check(await client.Submit(pending, receipt, token, valid, interrupted) == "service_unavailable" &&
                    interrupted.Position > 0 && host == null && Clean(), "service process loss closes temporary copies");
            }
            client = Open("signed");
            Check(await client.Lookup(pending, token) == "review_missing" &&
                await client.Lookup(corrupt, token) == "package_mismatch", "restart recovers only committed decisions");
            using (var tampered = new ProbedBody())
            using (var valid = File.OpenRead(Cache + ".exe.bin"))
            {
                var changed = Fresh();
                Check(await client.Submit(changed, receipt, token, valid, tampered) == "package_mismatch" &&
                    tampered.Position == files.DataBytes && Clean() &&
                    JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(Record(changed)))
                        .GetProperty("CheckedFiles").GetInt32() == 0, "changed data rejected before decompression");
            }
            string root = Path.Combine(run, "jobs");
            var window = Guid.NewGuid();
            worker = new GameDayDownload(root, "pc", "user", window, token, () => null,
                _ => Task.FromResult<string?>(null), offline, client, () => true);
            var start = new DownloadCall(Guid.NewGuid(), "pc", window, "tag", long.MaxValue,
                new DownloadRequest("start", Guid.NewGuid(), release_id: GameDayReview.Release), true);
            Check(worker.Handle(start).GetProperty("new_job").GetBoolean(), "begin offline Update");
            while (worker.Current!.Phase is UpdatePhase.Downloading or UpdatePhase.Verifying)
                await Task.Delay(100, token);
            var job = new GameDayJournal(root, "pc", "user").Load().Single().Key;
            var result = await worker.HandleAsync(start, token);
            Console.WriteLine(result);
            Check(result.GetProperty("install_review").GetString() == "installer_unsupported" &&
                result.GetProperty("job").GetProperty("starts").GetInt32() == 0 &&
                worker.Current.Phase == UpdatePhase.Downloaded && source.Reads == 2, "review only, no install");
            var saved = File.ReadAllText(Record(job));
            Check(JsonSerializer.Deserialize<JsonElement>(saved).GetProperty("CheckedFiles").GetInt32() == 40 &&
                Clean(), "both outer hashes and all 40 decompressed files matched, copies removed");
            client = Open("signed");
            using var original = File.OpenRead(Cache + ".exe.bin");
            Check(await client.Submit(job, receipt, token, original, data) == "installer_unsupported" &&
                original.Position == 0 && data.Position == 0 && await client.Lookup(job, token) == "installer_unsupported" &&
                await client.Lookup(job with { User = "other" }, token) == "review_missing" &&
                File.ReadAllText(Record(job)) == saved && Clean(), "restart, replay and scoped lookup do not send bodies");
            Console.WriteLine($"PASS {passed} offline payload checks");
        }
        finally
        {
            Stop();
            worker?.EndSession();
            using var cleanup = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            while (worker?.Current is { } job && Directory.Exists(Path.Combine(run, "jobs", job.JobId)))
                await Task.Delay(50, cleanup.Token);
        }
    }
}
#endif
