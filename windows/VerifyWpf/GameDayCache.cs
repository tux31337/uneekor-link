#if LAUNCHER_DOWNLOADS
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Availability;

// Only the isolated QA launcher gets this transport. There is no network fallback.
internal sealed class GameDayCache(string directory) : HttpMessageHandler
{
    private static bool RegistrationOnly => Environment.GetEnvironmentVariable("LINK_TEST_GAMEDAY_SOURCE") == "registration";

    internal static GameDayReviewClient? Reviewer() =>
        RegistrationOnly && Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_PIPE") is string id
            ? GameDayReviewClient.Isolated(Guid.ParseExact(id, "D"),
                int.Parse(Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_PID")!))
            : RegistrationOnly ? GameDayReviewClient.Configured() : null;

    // The historical receipt belongs to a separate job. It must never hydrate a current download.
    internal static async Task ReviewArchive(CancellationToken token)
    {
        if (Reviewer() is not { } reviewer || Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_EMPTY") == "1") return;
        var receipt = JsonSerializer.Deserialize<DownloadCheckpoint>(await File.ReadAllTextAsync(
            Path.Combine(AppContext.BaseDirectory, "archive.json"), token))!;
        var key = new UpdateKey("archive", "offline", "receipt", "0c4c7c29-f16f-4b1b-88fe-b17f5b5ff361",
            GameDayDownload.Release);
        string result;
        if (Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_LOOKUP") == "1")
            result = await reviewer.Lookup(key, token);
        else
        {
            result = await reviewer.Submit(key, receipt, token);
            if (await reviewer.Submit(key, receipt with { DataHash = new string('0', 64) }, token) != "package_mismatch" ||
                await reviewer.Lookup(key with { User = "other" }, token) != "review_missing" ||
                await reviewer.Lookup(key, token) != result) throw new InvalidDataException("Unbound review");
        }
        File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "archive-results.txt"), result + "\n");
    }

    private static int held;

    private static async Task<string?> WaitForCancel(CancellationToken token)
    {
        File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "cancel-check.txt"), "waiting");
        await Task.Delay(Timeout.Infinite, token);
        return "check_failed";
    }

    internal static Task<string?> Eligibility(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (!RegistrationOnly) return Task.FromResult<string?>(null);
        if (Environment.GetEnvironmentVariable("LINK_TEST_REVIEW_CANCEL") == "1" &&
            Interlocked.Exchange(ref held, 1) == 0) return WaitForCancel(token);
        // No publisher or license request even if the PC later has an eligible installation.
        var result = AvailabilityQuery.CheckGameDayFiles(out _);
        if (Reviewer() != null && AvailabilityQuery.CheckGameDayResult(null) != "not_installed")
            throw new InvalidDataException("Unexpected GameDay registration");
        File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "registration-check.txt"), (result ?? "eligible") + "\n");
        return Task.FromResult<string?>(result ?? "check_failed");
    }

    private sealed class NoSource : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "unexpected-read.txt"), "blocked");
            throw new InvalidOperationException("No transfer during registration check");
        }
    }

    internal static HttpClient? Open()
    {
        if (Environment.GetEnvironmentVariable("UNEEKOR_LINK_GAMEDAY_DOWNLOAD") != "1") return null;
        if (RegistrationOnly) return new HttpClient(new NoSource());
        if (Environment.GetEnvironmentVariable("LINK_TEST_GAMEDAY_CACHE") is string cache)
            return new HttpClient(new GameDayCache(cache));
        if (Environment.GetEnvironmentVariable("LINK_TEST_GAMEDAY_SOURCE") == "release") return null;
        throw new InvalidOperationException("Missing explicit QA source");
    }

    private sealed class CachedStream(string file, bool hold)
        : FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, 65536, true)
    {
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            // Leave a real, open transfer for the driver to interrupt by terminating VerifyWpf.
            if (Environment.GetEnvironmentVariable("LINK_TEST_ANDROID_DOWNLOAD") == "1")
            {
                if (!File.Exists(Path.Combine(AppContext.BaseDirectory, "full-speed")))
                    await Task.Delay(10, token);
            }
            else if (hold && Position >= PackageDownload.CheckpointBytes)
                await Task.Delay(Timeout.Infinite, token);
            return await base.ReadAsync(buffer, token);
        }
    }

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        const string url = PackageDownload.GameDayUrl;
        var image = request.RequestUri?.AbsoluteUri == url;
        if (request.Method != HttpMethod.Get || (!image && request.RequestUri?.AbsoluteUri != url[..^4] + ".nsisbin"))
            throw new InvalidDataException();
        var range = request.Headers.Range?.Ranges.Single() ?? throw new InvalidDataException();
        long offset = range.From ?? throw new InvalidDataException();
        var path = Path.Combine(directory, Path.GetFileName(request.RequestUri!.LocalPath) + ".bin");
        var length = new FileInfo(path).Length;
        if (range.To != length - 1 || offset < 0 || offset >= length) throw new InvalidDataException();
        File.AppendAllText(Path.Combine(AppContext.BaseDirectory, "cache-reads.txt"),
            (image ? "exe " : "data ") + offset + "\n");
        var stream = new CachedStream(path, !image && offset == 0) { Position = offset };
        var response = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new StreamContent(stream) };
        response.Headers.ETag = request.Headers.IfRange!.EntityTag;
        response.Content.Headers.ContentRange = new ContentRangeHeaderValue(offset, length - 1, length);
        response.Content.Headers.ContentLength = length - offset;
        return Task.FromResult(response);
    }
}
#endif
