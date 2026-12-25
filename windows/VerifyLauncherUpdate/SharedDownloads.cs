using System.Security.Cryptography;
using System.Text.Json;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;
using UneekorLauncher.Software.Availability;

internal sealed partial class ProductTrialHost
{
    internal static async Task CheckSharedDownloads()
    {
        foreach (var product in DownloadCatalog.Downloads.Keys)
        foreach (var state in new[] { "missing", "old" })
        foreach (bool stageFirst in new[] { false, true })
        {
            await using var host = new ProductTrialHost();
            await host.Share(product, state, stageFirst);
        }
        Console.WriteLine("Shared files: 5 products x setup/update x direct/stage and restart OK, no extra reads");
    }

    private async Task Share(string product, string state, bool stageFirst)
    {
        var device = Guid.NewGuid().ToString();
        var window = Guid.NewGuid();
        var session = Guid.NewGuid();
        var original = state == "old" ? root.CreateSubdirectory("legacy") : root;
        var login = new LinkLogin("original");
        void Check(bool ok, string name)
        {
            if (!ok) throw new InvalidDataException($"{product}/{state}/{stageFirst}: {name}, {pc?.Current}");
        }
        void Open(DirectoryInfo cache)
        {
            var worker = pc = new(cache.FullName, device, login.Uid!, window, login.Ended, () => null,
                _ => throw new InvalidOperationException(), http, reserved: () => true,
                resolve: id => choices.FirstOrDefault(c => c.Plan?.Id == id)?.Plan,
                recheck: Recheck, updater: this, confirm: Confirm)
            {
                RetainedRoot = original == root ? null : original.FullName
            };
            login.Ended.Register(() => worker.EndSession());
        }
        JsonElement Call(DownloadRequest? request = null, bool enabled = true, Guid? replay = null) =>
            pc!.Handle(new(Guid.NewGuid(), device, window, "operator", long.MaxValue, request, true, replay,
                catalog: true, trial_session: enabled ? session : null));
        async Task Expect(UpdatePhase phase, string? reason = null)
        {
            await pc!.WhenIdle.WaitAsync(TimeSpan.FromSeconds(5));
            Check(pc.Current?.Phase == phase && pc.Current.Reason == reason, "expected " + (reason ?? phase.ToString()));
        }

        // Refine-only and Plus-only logins select different IDs for the unified pair.
        var other = product switch { "refine" => "refine_plus", "refine_plus" => "refine", _ => product };
        await Init(other, state, other == "refine_plus" ? 2 : 1);
        var saved = choices.Single(c => c.Offer.product == other).Plan!;
        Open(original);
        var first = new DownloadRequest("start", Guid.NewGuid(), release_id: saved.Id);
        var id = Call(first).GetProperty("job").GetProperty("job_id").GetGuid();
        await Expect(UpdatePhase.Downloaded, "hash_unverified");
        login.End();
        var reads = saved.Data == null ? 1 : 2;
        Check(source.Reads == reads && starts == 0, "original transfer");
        var journal = original.EnumerateFiles("*.job").Single().FullName;
        var history = File.ReadAllBytes(journal);
        var folder = Path.Combine(original.FullName, id.ToString());
        var receipt = DownloadCheckpoint.Read(folder)!;

        grants.Clear();
        await Init(product, state, product == "refine_plus" ? 2 : 1);
        var plan = choices.Single(c => c.Offer.product == product).Plan!;
        login = new LinkLogin("current");
        session = Guid.NewGuid();
        window = Guid.NewGuid();
        Open(root);
        Check(Call().GetProperty("job").ValueKind == JsonValueKind.Null && pc!.LauncherStatus == null &&
            Call(first, replay: id).TryGetProperty("error", out _) &&
            Call(new("cancel", Guid.NewGuid(), id)).TryGetProperty("error", out _), "foreign history or controls");
        Check(RetainedPackage.Find(Guid.NewGuid().ToString(), plan, original.FullName) == null &&
            RetainedPackage.Find(device, plan with { Installer = plan.Installer with { ETag = "\"new\"" } }, original.FullName) == null &&
            RetainedPackage.Find(device, plan with { Version = "9.9.9" }, original.FullName) == null &&
            RetainedPackage.Find(device, plan with { Image = new Uri("https://download.uneekor.com/dist/other.exe") },
                original.FullName) == null, "wrong PC or revision");

        DownloadRequest Install() => new(state == "missing" ? "setup" : "update", Guid.NewGuid(), release_id: plan.Id);
        DownloadRequest Stage() => new("start", Guid.NewGuid(), release_id: plan.Id);
        Check(Call(Install(), enabled: false).TryGetProperty("error", out _), "missing session");
        revoked = true;
        Call(Install());
        await Expect(UpdatePhase.Stopped, "license_required");
        revoked = false;

        if (stageFirst)
        {
            var file = Path.Combine(folder, plan.Data == null ? "installer.part" : "data.part");
            var bytes = File.ReadAllBytes(file);
            bytes[0] ^= 1;
            File.WriteAllBytes(file, bytes);
            Call(Stage());
            await Expect(UpdatePhase.Stopped, "file_corrupt");
            var digest = Convert.ToHexString(SHA256.HashData(bytes));
            (plan.Data == null ? receipt with { InstallerHash = digest } : receipt with { DataHash = digest }).Save(folder);
            Call(Stage());
            await Expect(UpdatePhase.Stopped, "file_corrupt");
            bytes[0] ^= 1;
            File.WriteAllBytes(file, bytes);
            receipt.Save(folder);
            var staged = Call(Stage()).GetProperty("job").GetProperty("job_id").GetGuid();
            await Expect(UpdatePhase.Downloaded, "hash_unverified");
            Check(staged != id && source.Reads == reads && starts == 0, "staging only");
            login.End();
            login = new LinkLogin("current");
            window = Guid.NewGuid();
            Open(root);
            Check(Call().GetProperty("job").GetProperty("job_id").GetGuid() == staged, "shared download recovery");
            await Expect(UpdatePhase.Downloaded, "hash_unverified");
            Check(pc!.LauncherStatus == null, "no automatic install on GET");
        }
        else
        {
            var file = Path.Combine(folder, "installer.part");
            var bytes = File.ReadAllBytes(file);
            File.WriteAllBytes(file, bytes[..^1]);
            Call(Install());
            await Expect(UpdatePhase.Stopped, "file_corrupt");
            File.WriteAllBytes(file, bytes);
            (receipt with { Binding = "wrong" }).Save(folder);
            Call(Install());
            await Expect(UpdatePhase.Stopped, "file_corrupt");
            receipt.Save(folder);
        }

        revokeAtPermit = true;
        Call(Install());
        await Expect(UpdatePhase.Stopped, "license_required");
        revokeAtPermit = revoked = false;
        var poll = JsonSerializer.SerializeToElement(new { type = "game_install_poll", expires_at_ms = long.MaxValue });
        async Task<(DownloadRequest Request, JsonElement Target)> Pending()
        {
            var request = Install();
            var job = Call(request).GetProperty("job").GetProperty("job_id").GetGuid();
            pc!.Supervise(true);
            using var timeout = new CancellationTokenSource(5000);
            while (true)
            {
                var target = pc.Permission(poll).GetProperty("target");
                if (target.ValueKind == JsonValueKind.Object)
                {
                    Check(job != id && target.GetProperty("job_id").GetGuid() == job &&
                        target.GetProperty("instance").GetGuid() == window && target.GetProperty("session").GetGuid() == session &&
                        target.GetProperty("release_id").GetString() == plan.Id &&
                        target.GetProperty("request_key").GetGuid() == request.request_key, "fresh permit binding");
                    return (request, target);
                }
                Check(!pc.WhenIdle.IsCompleted, "permit not requested");
                await Task.Delay(5, timeout.Token);
            }
        }
        void Approve(JsonElement target) => pc!.Permission(JsonSerializer.SerializeToElement(new {
            type = "game_install_decision", target, approved = true, expires_at_ms = DateTimeOffset.UtcNow.AddSeconds(5).ToUnixTimeMilliseconds()
        }));
        var stale = await Pending();
        pc!.Renew(stale.Target.GetProperty("job_id").GetGuid(), false, 0);
        await Expect(UpdatePhase.Stopped, "session_ended");
        var before = checks;
        var fresh = await Pending();
        Approve(stale.Target);
        Check(pc.Current?.Phase == UpdatePhase.Verifying && starts == 0 && checks == before + 2, "license and old grant");
        finish.TrySetResult();
        confirm.TrySetResult();
        Approve(fresh.Target);
        await Expect(UpdatePhase.Completed);
        Check(Call(fresh.Request).GetProperty("job").GetProperty("starts").GetInt32() == 1 &&
            starts == 1 && source.Reads == reads && applied == Name(Physical(plan)), "one install, no refetch");
        Check(File.ReadAllBytes(journal).SequenceEqual(history) && DownloadCheckpoint.Read(folder) == receipt &&
            root.EnumerateFiles("*.part", SearchOption.AllDirectories).Count() == reads, "original files and journal intact");
    }
}
