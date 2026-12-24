using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    private static readonly DownloadFile Image = new(36, "\"image-1\"",
        "C43DA69D09927C54C1EDD6A64103E658DEEB8BAC1CE9D10C5924A5D9E61D2155");
    private static readonly DownloadFile Data = new(40, "\"data-1\"",
        "9A564AD17CCE8A38748C9CB243237819CFE2ED9D192090D9F9AA4551BED4EB30");
    private static int passed;

    private static void Check(bool ok, string name)
    {
        if (!ok) throw new InvalidOperationException(name);
        Console.WriteLine($"ok {++passed} {name}");
    }

    private static async Task Reject(string name, Func<Task> run)
    {
        try { await run(); }
        catch (InvalidDataException) { Check(true, name); return; }
        throw new InvalidOperationException($"Accepted {name}");
    }

    // A real short HTTP body must make the receiver persist only the delivered bytes.
    private static async Task Serve(TcpListener listener, string name, int offset, int count,
        bool corrupt = false, string? revision = null)
    {
        string body = "Mock update 1.1.0 GameDay_Update." + (name == "installer" ? "exe" : "nsisbin");
        if (corrupt) body = "X" + body[1..];
        await ServeBytes(listener, name, name == "installer" ? Image : Data, offset,
            Encoding.ASCII.GetBytes(body.Substring(offset, count)), revision);
    }

    private static async Task ServeBytes(TcpListener listener, string name, DownloadFile file,
        int offset, ReadOnlyMemory<byte> bytes, string? revision = null)
    {
        using var limit = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        using var socket = await listener.AcceptTcpClientAsync(limit.Token);
        using var stream = socket.GetStream();
        using var reader = new StreamReader(stream, Encoding.ASCII, leaveOpen: true);
        var headers = new HashSet<string>(StringComparer.Ordinal);
        while (await reader.ReadLineAsync(limit.Token) is { Length: > 0 } line) headers.Add(line);
        if (!headers.Contains($"GET /{name} HTTP/1.1") || !headers.Contains($"If-Range: {file.ETag}") ||
            !headers.Contains($"Range: bytes={offset}-{file.Size - 1}"))
            throw new InvalidOperationException("Unexpected HTTP range, release or path");
        string response = $"HTTP/1.1 206 Partial Content\r\nETag: {revision ?? file.ETag}\r\n" +
            $"Content-Range: bytes {offset}-{file.Size - 1}/{file.Size}\r\n" +
            $"Content-Length: {file.Size - offset}\r\nConnection: close\r\n\r\n";
        await stream.WriteAsync(Encoding.ASCII.GetBytes(response), limit.Token);
        await stream.WriteAsync(bytes, limit.Token);
    }

    private static async Task Resume(TcpListener listener, string root, int port)
    {
        var pc = new Trial();
        var key = pc.Key;
        var jobs = pc.Jobs;
        using var pause = new CancellationTokenSource();
        void Progress(long image, long data)
        {
            jobs.Progress(key, pc.Status.Seq, image, data);
            if (image == 16 && !pause.IsCancellationRequested)
            {
                jobs.Pause(key, pc.Status.Seq);
                pause.Cancel();
            }
        }
        Task Read(UpdateKey current, DownloadFile data) =>
            new PackageDownload(port, Image, data).ReceiveAsync(root, current, Progress, CancellationToken.None);

        var server = Serve(listener, "installer", 0, 16);
        try { await new PackageDownload(port, Image, Data).ReceiveAsync(root, key, Progress, pause.Token); }
        catch (OperationCanceledException) when (pause.IsCancellationRequested) { }
        await server;
        Check(pc.Status is { Phase: UpdatePhase.Paused, Received: 16 }, "pause in installer");
        foreach (var changed in new[] { key with { JobId = "other" }, key with { Session = "other" },
            key with { User = "other" }, key with { Registration = "other" }, key with { ReleaseId = "other" } })
            await Reject("wrong binding", () => Read(changed, Data));
        await Reject("changed revision", () => Read(key, Data with { ETag = "\"new\"" }));
        await Reject("changed length", () => Read(key, Data with { Size = 41 }));
        await Reject("changed hash", () => Read(key, Data with { Sha256 = Image.Sha256 }));
        await Reject("weak revision", () => Read(key, Data with { ETag = "W/\"old\"" }));
        await Reject("missing hash", () => Read(key, Data with { Sha256 = "" }));
        string file = Path.Combine(root, "installer.part");
        byte[] prefix = File.ReadAllBytes(file);
        File.WriteAllBytes(file, prefix[..^1]);
        await Reject("truncated prefix", () => Read(key, Data));
        File.WriteAllBytes(file, new byte[prefix.Length]);
        await Reject("modified prefix", () => Read(key, Data));
        File.WriteAllBytes(file, prefix);
        string record = Path.Combine(root, "download.json");
        var saved = File.ReadAllBytes(record);
        File.WriteAllBytes(record, saved[..^1]);
        await Reject("torn record", () => Read(key, Data));
        File.Delete(record);
        await Reject("partial without record", () => Read(key, Data));
        File.WriteAllBytes(record, saved);
        Check(!listener.Pending(), "all mismatches rejected before network access");

        server = Serve(listener, "installer", 16, 20, revision: "\"other\"");
        await Reject("HTTP revision changed on resume", () => Read(key, Data));
        await server;
        Check(File.ReadAllBytes(file).AsSpan().SequenceEqual(prefix) &&
            File.ReadAllBytes(record).AsSpan().SequenceEqual(saved), "rejected response preserved the original prefix");

        pc.Resume();
        async Task Remainder()
        {
            await Serve(listener, "installer", 16, 20);
            await Serve(listener, "data", 0, 4);
        }
        server = Remainder();
        try { await Read(key, Data); }
        catch (IOException) { jobs.Interrupt(key, pc.Status.Seq); }
        await server;
        Check(pc.Status is { Phase: UpdatePhase.Interrupted, Received: 40, Percent: 52 } &&
            DownloadCheckpoint.Read(root) is { InstallerBytes: 36, DataBytes: 4 }, "broken connection at 40/76");
        pc.Resume();
        server = Serve(listener, "data", 4, 36);
        await Read(key, Data);
        await server;
        Check(pc.Status is { Phase: UpdatePhase.Verifying, Received: 76 } &&
            pc.Status.JobId == key.JobId && pc.Server.Grants == 0, "same job, only missing bytes, no permit");
        await Read(key, Data);
        Check(!listener.Pending() && pc.Service.Starts == 0, "completed cache rechecked without a request");
    }

    private static async Task Cancel(TcpListener listener, string root, int port)
    {
        var pc = new Trial();
        var download = new PackageDownload(port, Image, Data);
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var transfer = download.ReceiveAsync(root, pc.Key,
            (image, data) => pc.Jobs.Progress(pc.Key, pc.Status.Seq, image, data), stop.Token);
        // Hold the response open to exercise cancellation during a pending network read.
        using var socket = await listener.AcceptTcpClientAsync(stop.Token);
        try
        {
            await download.ReceiveAsync(root, pc.Key, (_, _) => { }, stop.Token);
            throw new InvalidOperationException("Concurrent transfer accepted");
        }
        catch (InvalidDataException) { }
        catch (IOException) { }
        Check(!listener.Pending(), "concurrent writer blocked before a second HTTP request");
        pc.Jobs.Cancel(pc.Key);
        stop.Cancel();
        try { await transfer; throw new InvalidOperationException("Download ignored cancellation"); }
        catch (OperationCanceledException) { }
        pc.Jobs.Verified(pc.Key, true);
        pc.Jobs.Start(pc.Key);
        Check(pc.Status is { Phase: UpdatePhase.Stopped, Reason: "canceled", Received: 0 } &&
            pc.Server.Grants == 0 && pc.Service.Starts == 0, "canceled job ignores late verification");
    }

    private static async Task Corruption(TcpListener listener, string root, int port)
    {
        var pc = new Trial();
        async Task ServeDamaged()
        {
            await Serve(listener, "installer", 0, 36);
            await Serve(listener, "data", 0, 40, corrupt: true);
        }
        var server = ServeDamaged();
        var download = new PackageDownload(port, Image, Data);
        try
        {
            await download.ReceiveAsync(root, pc.Key,
                (image, data) => pc.Jobs.Progress(pc.Key, pc.Status.Seq, image, data), CancellationToken.None);
        }
        catch (InvalidDataException) { pc.Jobs.InvalidFiles(pc.Key); }
        await server;
        pc.Jobs.Start(pc.Key);
        Check(pc.Status is { Received: 76, Phase: UpdatePhase.Stopped, Reason: "file_corrupt" } &&
            pc.Server.Grants == 0 && pc.Service.Starts == 0 && DownloadCheckpoint.Read(root) == null,
            "corrupt at 100%, no start or reusable record");
    }

    private static void Ranges()
    {
        const long total = 7_681_818_592, start = total - 65536;
        var expected = Data with { Size = total };
        foreach (string test in new[] { "valid", "status", "offset", "total", "end", "etag", "length", "encoded" })
        {
            using var response = new HttpResponseMessage(test == "status" ? HttpStatusCode.OK : HttpStatusCode.PartialContent);
            response.Headers.ETag = new EntityTagHeaderValue(test == "etag" ? "\"other\"" : expected.ETag);
            var headers = response.Content.Headers;
            headers.ContentRange = new ContentRangeHeaderValue(test == "offset" ? start - 1 : start,
                test == "end" ? total - 2 : total - 1, test == "total" ? total + 1 : total);
            headers.ContentLength = test == "length" ? 65535 : 65536;
            if (test == "encoded") headers.ContentEncoding.Add("gzip");
            bool accepted = true;
            try { PackageDownload.ValidateRange(response, expected, start); }
            catch (InvalidDataException) { accepted = false; }
            Check(accepted == (test == "valid"), $"64-bit range {test}");
        }
    }

    internal static async Task Run()
    {
        Ranges();
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var root = Directory.CreateTempSubdirectory("Link025-download-");
        try
        {
            await Resume(listener, root.CreateSubdirectory("resume").FullName, port);
            await Cancel(listener, root.CreateSubdirectory("cancel").FullName, port);
            await Corruption(listener, root.CreateSubdirectory("corrupt").FullName, port);
#if GAME_INSTALL_TRIAL
            await SignedTransfers(listener, root, port);
#endif
        }
        finally { root.Delete(recursive: true); }
        Console.WriteLine($"PASS {passed} transfer checks");
    }
}
