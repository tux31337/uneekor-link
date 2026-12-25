using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    private sealed class Offline : HttpMessageHandler
    {
        internal int Calls;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            throw new InvalidOperationException("Unexpected source read");
        }
    }

    internal static async Task Recovery()
    {
        var tmp = Directory.CreateTempSubdirectory("Link025-journal-");
        using var source = new Offline();
        using var offline = new HttpClient(source);
        using var session = new CancellationTokenSource();
        string root = Path.Combine(tmp.FullName, "jobs"), device = Guid.NewGuid().ToString();
        var first = Guid.NewGuid();
        var next = Guid.NewGuid();
        const string owner = "owner";
        const string release = GameDayDownload.Release;
        var start = new DownloadRequest("start", Guid.NewGuid(), release_id: release);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task<string?> Checking(CancellationToken token)
        {
            entered.TrySetResult();
            await Task.Delay(Timeout.Infinite, token);
            return null;
        }
        GameDayDownload Open(Guid window, string user = owner, string? pc = null, bool initial = false) =>
            new(root, pc ?? device, user, window, initial ? session.Token : CancellationToken.None,
                () => null, initial ? Checking : _ => Task.FromResult<string?>("not_installed"), offline);
        JsonElement Call(GameDayDownload worker, Guid window, DownloadRequest? body = null, string? pc = null) =>
            worker.Handle(new(Guid.NewGuid(), pc ?? device, window, "checked", long.MaxValue, body));
        static string Phase(JsonElement value) => value.GetProperty("job").GetProperty("phase").GetString()!;
        try
        {
            var initial = Open(first, initial: true);
            var job = Call(initial, first, start).GetProperty("job");
            var id = job.GetProperty("job_id").GetGuid();
            await entered.Task.WaitAsync(TimeSpan.FromSeconds(4));
            var pause = new DownloadRequest("pause", Guid.NewGuid(), id, 1);
            var paused = Call(initial, first, pause);
            session.Cancel();
            initial.EndSession(shutdown: true);
            Check(Phase(paused) == "paused", "shutdown preserves a durable pause before the first byte");
            var other = Guid.NewGuid().ToString();
            Check(Call(Open(next, pc: other), next, pc: other).GetProperty("job").ValueKind == JsonValueKind.Null,
                "new PC registration cannot adopt the job");
            Check(Call(Open(next, "other"), next).GetProperty("job").ValueKind == JsonValueKind.Null,
                "account switch cannot adopt the job");
            var recovered = Open(next);
            Check(Call(recovered, first).GetProperty("error").GetString() == "unavailable", "old window refused");
            Check(Call(recovered, next, start).GetRawText() == paused.GetRawText() &&
                Call(recovered, next, pause).GetRawText() == paused.GetRawText(), "start and pause keys survive");
            Check(Call(recovered, next, pause with { seq = 2 }).GetProperty("error").GetString() == "request_key_conflict",
                "changed replay refused");
            var resume = new DownloadRequest("resume", Guid.NewGuid(), id, 2);
            Check(Phase(Call(recovered, next, resume)) == "downloading", "explicit resume checks current eligibility");
            using var limit = new CancellationTokenSource(5000);
            while (recovered.Current?.Phase != UpdatePhase.Stopped) await Task.Delay(10, limit.Token);
            Check(recovered.Current.Reason == "not_installed" && source.Calls == 0,
                "missing installation prevents source access");
            var again = Open(first);
            Check(Phase(Call(again, first, resume)) == "stopped", "rejected resume cannot restart");
            var journal = new GameDayJournal(root, device, owner);
            var saved = journal.Load().Single();
            journal.Save([saved with { Status = saved.Status with { Phase = UpdatePhase.Installing, Reason = null } }]);
            Check(Call(Open(next), next, start).GetProperty("error").GetString() == "state_changed",
                "no installation state accepted from staging");
            journal.Save([saved]);
            byte[] bytes = File.ReadAllBytes(Directory.GetFiles(root, "*.job").Single());
            bytes[bytes.Length / 2] ^= 1;
            File.WriteAllBytes(Directory.GetFiles(root, "*.job").Single(), bytes);
            Check(Call(Open(next), next, start).GetProperty("error").GetString() == "state_changed",
                "damaged protected journal fails closed");
            journal.Save([saved]);
            again.EndSession();
            var retained = journal.Load().Single();
            Check(retained.Key == saved.Key && retained.Status == saved.Status && source.Calls == 0 &&
                Call(Open(next, "other"), next).GetProperty("job").ValueKind == JsonValueKind.Null,
                "logout preserves the original account's history without exposing it to another login");
            await Tail(tmp.CreateSubdirectory("prefix").FullName);
            Console.WriteLine($"PASS {passed} recovery checks");
        }
        finally { tmp.Delete(recursive: true); }
    }

    private static async Task Tail(string folder)
    {
        var key = new Trial().Key;
        var bytes = "Mock update 1.1.0 GameDay_Update.exe"u8.ToArray();
        var path = Path.Combine(folder, "installer.part");
        File.WriteAllBytes(path, [.. bytes.AsSpan(0, 16), 0, 0, 0]);
        File.WriteAllBytes(Path.Combine(folder, "data.part"), []);
        static string Hash(byte[] value) => Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(value));
        new DownloadCheckpoint(DownloadCheckpoint.Bind(key, Image, Data), 16, 0, Hash(bytes[..16]), Hash([])).Save(folder);
        File.WriteAllText(Path.Combine(folder, "download.json.new"), "interrupted");
        using var listener = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var download = new PackageDownload(((IPEndPoint)listener.LocalEndpoint).Port, Image, Data);
        async Task ServeRest()
        {
            await Serve(listener, "installer", 16, 20);
            await Serve(listener, "data", 0, 40);
        }
        var server = ServeRest();
        long? first = null;
        await download.ReceiveAsync(folder, key, (i, _) => first ??= i, CancellationToken.None, durable: true);
        await server;
        Check(first == 16 && bytes.SequenceEqual(File.ReadAllBytes(path)), "uncommitted tail overwritten at proven offset");
        Check(!File.Exists(Path.Combine(folder, "download.json.new")), "abandoned temporary record superseded");
    }
}
