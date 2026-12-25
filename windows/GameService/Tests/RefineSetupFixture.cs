using System.Net;
using System.Security.Cryptography;
using UneekorLauncher.Link.GameUpdates;

internal static class RefineSetupFixture
{
    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes));
    private static void Check(bool ok)
    {
        if (!ok) throw new InvalidDataException("Unexpected Refine Setup file or range");
    }

    // No fallback to the network, including after a failed range or a restart.
    private sealed class Parts(StagingPlan plan, byte[] exe, byte[] tail) : HttpMessageHandler
    {
        internal int Requests;
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
        {
            stop.ThrowIfCancellationRequested();
            bool image = request.RequestUri == plan.Image;
            var bytes = image ? exe : tail;
            var file = image ? plan.Installer : plan.Data!;
            var range = request.Headers.Range!.Ranges.Single();
            long offset = file.Size - bytes.Length;
            Check((image || request.RequestUri == plan.Payload) && request.Method == HttpMethod.Get &&
                range.From == offset && range.To == file.Size - 1 && request.Headers.IfRange?.ToString() == file.ETag);
            Requests++;
            var result = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new ByteArrayContent(bytes) };
            result.Headers.ETag = new(file.ETag);
            result.Content.Headers.ContentRange = new(offset, file.Size - 1, file.Size);
            return Task.FromResult(result);
        }
    }

    private static StagingPlan Setup() => new(RefineSetupPackage.Plus, "", RefineSetupPackage.Version,
        new(RefineSetupPackage.Url), new(RefineSetupPackage.Url[..^4] + ".nsisbin"),
        new(RefineSetupPackage.ImageSize, "\"a9e395a3cede1c9a5072c21f3ac12412\"", null),
        new(RefineSetupPackage.DataSize, "\"2ecc64df1da4d7f146c6472b2b58f72b-317\"", null));

    private static UpdateKey Key(string id) =>
        new(Guid.NewGuid().ToString(), "fixture", Guid.NewGuid().ToString(), Guid.NewGuid().ToString(), id);

    internal static async Task CheckDistribution()
    {
        var update = RetainedPackage.RefineUpdateSource();
        var setup = Setup();
        int reads = 0;
        Task<DownloadFile> Describe(Uri uri, CancellationToken stop)
        {
            stop.ThrowIfCancellationRequested();
            Check(uri == setup.Image || uri == setup.Payload);
            reads++;
            return Task.FromResult(uri == setup.Image ? setup.Installer : setup.Data!);
        }

        foreach (string id in new[] { RefineSetupPackage.Basic, RefineSetupPackage.Plus })
        {
            var alias = update with { Id = id, From = "" };
            Check(!RefineClient.UnifiedSetup(alias));
            Check(await RefineSetupParts.ResolveSetup(alias, Describe, default) == (setup with { Id = id }));
        }
        var response = update with { Id = setup.Id, From = "" };
        foreach (var other in new[] { update, setup, response with { Version = "2.4.4" },
            response with { From = "2.4.2" }, response with { Id = GameDayPackage.Release },
            response with { Image = new("https://download.uneekor.com/dist/other.exe") } })
            Check(await RefineSetupParts.ResolveSetup(other, Describe, default) == other);
        Check(reads == 4);

        async Task Reject(StagingPlan plan, Func<Uri, CancellationToken, Task<DownloadFile>> lookup)
        {
            try { await RefineSetupParts.ResolveSetup(plan, lookup, default); }
            catch (InvalidDataException) { return; }
            throw new InvalidDataException("Changed package accepted");
        }
        await Reject(response with { Payload = null }, Describe);
        await Reject(response with { Installer = update.Installer with { ETag = "\"changed\"" } }, Describe);
        await Reject(response with { Data = update.Data! with { Size = 1 } }, Describe);
        Check(reads == 4);
        await Reject(response, (u, _) => Task.FromResult(u == setup.Image ? update.Installer : setup.Data!));
        await Reject(response, (u, _) => Task.FromResult(u == setup.Image ? setup.Installer :
            setup.Data! with { ETag = "\"replaced\"" }));
        Console.WriteLine("Refine 2.4.3 setup lookup OK (both grants, exact Update alias only)");
    }

    internal static async Task CheckPrefix()
    {
        var temp = Directory.CreateTempSubdirectory("uneekor-refine-prefix-");
        try
        {
            var old = RetainedPackage.RefineUpdateSource();
            var setup = Setup();
            Check(RefineClient.UnifiedSetup(setup) && !GameDayDownload.SamePackage(old, setup) &&
                !RefineClient.UnifiedSetup(setup with { Image = old.Image, Payload = old.Payload }) &&
                !RefineClient.UnifiedSetup(setup with { Installer = old.Installer, Data = old.Data }));
            var key = Key(old.Id);
            var staged = new GameUpdateJob(key, old.Target);
            staged.Progress(old.Installer.Size, old.Data!.Size);
            staged.Downloaded();
            var request = new DownloadRequest("start", Guid.NewGuid(), release_id: old.Id);
            new GameDayJournal(temp.FullName, key.Registration, key.User)
                .Save([new(key, staged.Status, [request], Plan: old)]);
            string folder = temp.CreateSubdirectory(key.JobId).FullName;
            new DownloadCheckpoint(DownloadCheckpoint.Bind(key, old.Installer, old.Data), old.Installer.Size,
                old.Data.Size, RefinePackage.ImageHash, RefinePackage.Observed.PayloadHash).Save(folder);
            string path = Path.Combine(folder, "data.part");
            byte[] shared = [3, 4, 5], exe = [1, 2], tail = [6, 7];
            File.WriteAllBytes(path, [..shared, 8]);
            Check(RetainedPackage.SetupPrefix(key.Registration, temp.FullName, null)?.Path == path &&
                RetainedPackage.SetupPrefix(Guid.NewGuid().ToString(), temp.FullName, null) == null &&
                RetainedPackage.Find(key.Registration, setup, temp.FullName) == null);
            var tiny = setup with { Installer = new(exe.Length, "\"i\"", Hash(exe)),
                Data = new(shared.Length + tail.Length, "\"p\"", Hash([..shared, ..tail])) };
            var prefix = new PackageDownload.LocalPrefix(path, 4, shared.Length, Hash(shared));
            var handler = new Parts(tiny, exe, tail);
            using var http = new HttpClient(handler);
            var package = PackageDownload.ForPlan(tiny, new object());
            string dest = temp.CreateSubdirectory("new").FullName;
            var target = Key(tiny.Id);
            var receipt = await package.ReceiveAsync(dest, target, (_, _) => { }, default, durable: true, transport: http, prefix: prefix);
            Check(package.Complete(receipt) && handler.Requests == 2 && File.ReadAllBytes(path).SequenceEqual(new byte[] { 3, 4, 5, 8 }));
            await package.ReceiveAsync(dest, target, (_, _) => { }, default, durable: true, transport: http, prefix: prefix);
            Check(handler.Requests == 2);
            File.WriteAllBytes(path, [1, 4, 5, 8]);
            try
            {
                await package.ReceiveAsync(temp.CreateSubdirectory("corrupt").FullName, Key(tiny.Id),
                    (_, _) => { }, default, durable: true, transport: http, prefix: prefix);
                throw new Exception("Modified common block accepted");
            }
            catch (InvalidDataException e) when (e.Message == "Payload prefix mismatch") { }
            Check(handler.Requests == 3);
            Console.WriteLine("Refine Setup: verified shared prefix, exact tail range, no replay or changed source");
        }
        finally { temp.Delete(true); }
    }

    // Optional read-only source. Write the complete setup to a disposable
    // directory, never to the launcher's cache or the registration directory.
    internal static async Task FullPair(string source, string parts, bool streamOnly)
    {
        var plan = Setup();
        byte[] exe = File.ReadAllBytes(Path.Combine(parts, "refine-setup.exe"));
        byte[] tail = File.ReadAllBytes(Path.Combine(parts, "setup-tail.bin"));
        Check(exe.Length == RefineSetupPackage.ImageSize && Hash(exe) == RefineSetupPackage.ImageHash &&
            tail.Length == RefineSetupPackage.DataSize - RetainedPackage.SharedBytes);
        string input = Path.Combine(source, "data.part");
        RefinePackage.Plain(input);
        var prefix = new PackageDownload.LocalPrefix(input, RefinePackage.DataSize,
            RetainedPackage.SharedBytes, RetainedPackage.SharedHash);
        var handler = new Parts(plan, exe, tail);
        using var http = new HttpClient(handler);
        if (streamOnly)
        {
            var files = await RefineSetupParts.Read(plan, prefix, http, default);
            using var pipe = new System.IO.Pipes.AnonymousPipeServerStream(System.IO.Pipes.PipeDirection.Out);
            using var inputPipe = new System.IO.Pipes.AnonymousPipeClientStream(System.IO.Pipes.PipeDirection.In, pipe.ClientSafePipeHandle);
            var receive = Task.Run(async () =>
            {
                await RefinePackage.Copy(inputPipe, Stream.Null, RefineSetupPackage.ImageSize, RefineSetupPackage.ImageHash, default);
                await RefinePackage.Copy(inputPipe, Stream.Null, RefineSetupPackage.DataSize, RefineSetupPackage.DataHash, default);
            });
            await files.Send(pipe, default);
            await receive;
            Check(handler.Requests == 2);
            Console.WriteLine("Refine Setup direct stream: both worker hashes OK, no duplicate file, installer starts 0.");
            return;
        }
        var temp = Directory.CreateTempSubdirectory("uneekor-refine-setup-");
        try
        {
            var package = PackageDownload.ForPlan(plan, new object());
            var result = await package.ReceiveAsync(temp.FullName, Key(plan.Id), (_, _) => { },
                default, durable: true, transport: http, prefix: prefix);
            Check(package.Complete(result) && RetainedPackage.ApprovedHashes(plan, result) && handler.Requests == 2);
            Console.WriteLine($"Refine Setup SHA-256 OK. Local {prefix.Bytes}, fixture {exe.Length + tail.Length}, installer starts 0.");
        }
        finally { temp.Delete(true); }
    }
}
