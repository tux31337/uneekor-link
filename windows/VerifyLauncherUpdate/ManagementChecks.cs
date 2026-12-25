using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

internal static class ManagementChecks
{
    private static void Require(bool passed, string name)
    {
        if (!passed) throw new InvalidDataException("Management: " + name);
    }

    private static string Tag(Guid nonce, string uid) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{nonce:D}\naccount:{uid}"))).ToLowerInvariant();

    internal static async Task Run()
    {
        var device = Guid.NewGuid();
        var window = Guid.NewGuid();
        var call = Guid.NewGuid();
        var login = new LinkLogin("player");
        var gate = new RemoteManagement(window);
        var sample = gate.Sample(device, login, true, null).GetProperty("context");
        var tag = sample.GetProperty("account_tag").GetString();
        Require(tag == Tag(device, "player") && !sample.ToString().Contains("player"), "private login");
        var owner = new SoftwareRequest(call, Guid.Empty, Tag(call, "operator"));
        var same = owner with { RequesterTag = Tag(call, "player") };
        var permit = new RemotePermit(1, device, login.ManagementLogin, window, tag!, true);
        JsonElement Frame(RemotePermit management) => JsonSerializer.SerializeToElement(new { management });
        var legacy = JsonSerializer.SerializeToElement(new { });
        Require(new RemoteManagement(window).AllowsDownload(legacy, device, login, same), "legacy same account");
        Require(!gate.AllowsDownload(legacy, device, login, same), "no downgrade after negotiation");
        Require(!gate.AllowsDownload(legacy, device, login, owner), "old agent");
        Require(gate.AllowsDownload(Frame(permit), device, login, owner), "approved");
        Require(!gate.AllowsDownload(Frame(permit with { delegated = false }), device, login, owner), "strict");
        Require(!gate.AllowsDownload(Frame(permit with { version = 2 }), device, login, owner), "unknown version");
        Require(!gate.AllowsDownload(Frame(permit), Guid.NewGuid(), login, owner), "other PC");
        Require(!gate.AllowsDownload(Frame(permit), device, new LinkLogin("player"), owner), "old login");
        Require(!gate.AllowsDownload(Frame(permit with { instance = Guid.NewGuid() }), device, login, owner), "other WPF");
        Require(!owner.Matches(login.Uid!), "no game start privilege");
        Require(gate.AllowsWindow(JsonSerializer.SerializeToElement(permit), login, false), "exit");
        var cold = JsonSerializer.SerializeToElement(permit with { instance = null, login = null });
        Require(gate.AllowsWindow(cold, login, true) && !gate.AllowsWindow(cold, login, false), "cold open only");
        Require(!gate.AllowsWindow(cold, new LinkLogin("other"), true), "changed cold login");
        login.End();
        Require(!gate.AllowsDownload(Frame(permit), device, login, owner), "ended login");

        foreach (var reason in new[] { "switch", "revoke", "timeout" })
            await Transfer(reason);
        Console.WriteLine("WPF management: device, login, strict/legacy, cold open, transfer revocation, timeout and switch OK");
    }

    private static async Task Transfer(string reason)
    {
        var root = Directory.CreateTempSubdirectory("link-management-");
        var login = new LinkLogin("player");
        var device = Guid.NewGuid().ToString();
        var instance = Guid.NewGuid();
        using var source = new ProductDownloads.Source { Hold = true };
        using var http = new HttpClient(source);
        const string url = "https://download.uneekor.com/dist/test";
        var plan = new StagingPlan(RefinePackage.Release, "2.4.2", "2.4.3", new(url + ".exe"), new(url + ".nsisbin"),
            new(1000, "\"ok\"", null), new(12000, "\"ok\"", null));
        var pc = new GameDayDownload(root.FullName, device, login.Uid!, instance, login.Ended, () => null,
            _ => throw new InvalidOperationException(), http, resolve: _ => plan, recheck: (_, _) => Task.FromResult<string?>(null));
        login.Ended.Register(() => pc.EndSession());
        try
        {
            var request = new DownloadRequest("start", Guid.NewGuid(), release_id: plan.Id);
            var result = pc.Handle(new(Guid.NewGuid(), device, instance, "operator", long.MaxValue, request, true, catalog: true));
            var id = result.GetProperty("job").GetProperty("job_id").GetGuid();
            pc.Supervise(true);
            using var limit = new CancellationTokenSource(5000);
            while (pc.Current?.Received != 1000)
            {
                if (pc.WhenIdle.IsCompleted || limit.IsCancellationRequested)
                    throw new InvalidDataException($"Transfer {reason}: {pc.Current} reads={source.Reads}");
                await Task.Delay(10);
            }
            long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            pc.Renew(Guid.NewGuid(), false, now + 5000);
            Require(pc.ManagedJob == id.ToString() && pc.CanResumeLocally, "wrong job ignored");
            if (reason == "switch") login.End();
            else pc.Renew(id, reason == "timeout", now + 100);
            await pc.WhenIdle.WaitAsync(limit.Token);
            var expected = reason == "revoke" ? UpdatePhase.Stopped : UpdatePhase.Interrupted;
            Require(pc.Current?.Phase == expected, reason);
            Require(!pc.CanResumeLocally || login.Ended.IsCancellationRequested, "no local resume");
            Require(!pc.Current!.InstallingOrChecking, "installer blocked");
        }
        finally
        {
            login.End();
            await pc.WhenIdle;
            root.Delete(true);
        }
    }
}
