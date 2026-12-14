using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace Uneekor.Link;

// Run off the WPF dispatcher. Only the host callback should marshal work to the UI thread.
public sealed class LinkClient(Func<Func<bool>, CancellationToken, Task<WindowResult>> openWindow)
{
    public async Task RunAsync(Uri origin, string deviceToken, string directory, CancellationToken stop)
    {
        if (origin.Scheme != "https" && !(origin.Scheme == "http" && origin.Host == "127.0.0.1")
            || origin.UserInfo != "" || origin.PathAndQuery != "/" || origin.Fragment != "")
            throw new ArgumentException("Expected HTTPS origin or local development server");
        var endpoint = new UriBuilder(origin) {
            Scheme = origin.Scheme == "https" ? "wss" : "ws", Path = "/v1/agent"
        }.Uri;
        Directory.CreateDirectory(directory);
        using var journal = new Journal(directory);
        var handler = new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false };
        // The local TLS smoke test has its own root. Never replace public server trust.
        if (origin.IsLoopback && Environment.GetEnvironmentVariable("LINK_AGENT_CA") is string ca)
        {
            handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
                TrustMode = X509ChainTrustMode.CustomRootTrust,
                CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(ca)) },
                RevocationMode = X509RevocationMode.NoCheck
            };
        }
        using var http = new HttpMessageInvoker(handler);
        int backoff = 1;
        while (!stop.IsCancellationRequested)
        {
            using var ws = new ClientWebSocket();
            ws.Options.CollectHttpResponseDetails = true;
            ws.Options.SetRequestHeader("Authorization", "Bearer " + deviceToken);
            var lifetime = Stopwatch.StartNew();
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                timeout.CancelAfter(TimeSpan.FromSeconds(5));
                await ws.ConnectAsync(endpoint, http, timeout.Token);
                await SessionAsync(ws, journal, stop);
            }
            catch (WebSocketException) when (ws.HttpStatusCode == HttpStatusCode.Unauthorized)
            {
                throw new UnauthorizedAccessException("Registration rejected. Pair the launcher again.");
            }
            catch (Exception e) when (e is WebSocketException or HttpRequestException or OperationCanceledException)
            {
                if (stop.IsCancellationRequested) return;
                Console.Error.WriteLine("Link disconnected. Reconnecting.");
            }
            ws.Abort();
            if (lifetime.Elapsed.TotalSeconds >= 20) backoff = 1;
            await Task.Delay(TimeSpan.FromSeconds(backoff), stop);
            backoff = Math.Min(20, backoff * 2);
        }
    }

    private static async Task<JsonElement> ReceiveAsync(ClientWebSocket ws, CancellationToken stop)
    {
        var buffer = new byte[4096];
        int offset = 0;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        while (offset < buffer.Length)
        {
            var part = await ws.ReceiveAsync(buffer.AsMemory(offset), timeout.Token);
            if (part.MessageType == WebSocketMessageType.Close) throw new WebSocketException();
            if (part.MessageType != WebSocketMessageType.Text) throw new InvalidDataException();
            offset += part.Count;
            if (part.EndOfMessage) return JsonSerializer.Deserialize<JsonElement>(buffer.AsSpan(0, offset));
        }
        throw new InvalidDataException("Oversized Link frame");
    }

    private async Task<WindowResult> ObserveAsync(Func<bool> canStart, CancellationToken stop)
    {
        // A UI exception or timeout is not proof that the window stayed hidden.
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            return await openWindow(() => !timeout.IsCancellationRequested && canStart(), timeout.Token)
                .WaitAsync(timeout.Token);
        }
        catch (Exception) when (!stop.IsCancellationRequested)
        {
            return new("interrupted");
        }
    }

    private async Task SessionAsync(ClientWebSocket ws, Journal journal, CancellationToken stop)
    {
        async Task Send(object frame)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            await ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(frame).AsMemory(),
                WebSocketMessageType.Text, true, timeout.Token);
        }

        Task Report(Guid id, WindowResult result) => Send(new { type = "finished", command_id = id, result });

        await Send(new { type = "hello", version = 1, mode = "launcher" });
        foreach (var (id, result) in journal.Unconfirmed()) await Report(id, result);

        Guid? offered = null;
        var elapsed = new Stopwatch();
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(20));
        var tick = timer.WaitForNextTickAsync(stop).AsTask();
        while (true)
        {
            var receive = ReceiveAsync(ws, stop);
            while (await Task.WhenAny(tick, receive) == tick)
            {
                await tick;
                await Send(new { type = "heartbeat" });
                tick = timer.WaitForNextTickAsync(stop).AsTask();
            }
            var frame = await receive;
            var type = frame.GetProperty("type").GetString();
            if (type == "heartbeat_ack") continue;
            Guid command_id = frame.GetProperty("command_id").GetGuid();
            switch (type)
            {
                case "offer" when frame.GetProperty("action").GetString() == "launcher.open":
                    offered = command_id;
                    elapsed.Restart();
                    await Send(new { type = "received", command_id });
                    break;
                case "start" when offered == command_id:
                    offered = null;
                    long deadline = frame.GetProperty("start_by_ms").GetInt64();
                    long remaining = frame.GetProperty("remaining_ms").GetInt64();
                    bool CanStart() => !stop.IsCancellationRequested && elapsed.ElapsedMilliseconds < remaining
                        && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() < deadline;
                    var result = journal.Begin(command_id);
                    if (result is null)
                    {
                        result = new("start_deadline_elapsed");
                        if (CanStart())
                        {
                            await Send(new { type = "started", command_id });
                            if (CanStart()) result = await ObserveAsync(CanStart, stop);
                        }
                        journal.Save(command_id, result);
                    }
                    await Report(command_id, result);
                    break;
                case "result_ack":
                    journal.Acknowledge(command_id);
                    Console.WriteLine($"Server acknowledged {command_id:D}");
                    break;
                default:
                    throw new InvalidDataException("Unexpected Link frame");
            }
        }
    }
}
