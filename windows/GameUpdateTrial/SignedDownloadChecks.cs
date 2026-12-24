#if GAME_INSTALL_TRIAL
using System;
using System.IO;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Link025;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal static partial class DownloadChecks
{
    private static async Task SignedTransfers(TcpListener listener, DirectoryInfo root, int port)
    {
        Package.VerifyKit(Path.Combine(AppContext.BaseDirectory, "Trial.exe"));
        foreach (var (step, scenario) in new[] { (1, "first"), (2, "second"), (1, "revoked"), (1, "tampered") })
        {
            var release = new Package(step);
            var original = Request.Load(release, Guid.NewGuid());
            if (release.Expired || !release.Matches(original.Exe, original.Data))
                throw new InvalidDataException("Expected the signed test fixtures");
            var download = new SignedDownload(release);
            var image = download.Image;
            var data = download.Data;
            string folder = root.CreateSubdirectory(scenario).FullName;
            using var issuer = new ECDsaCng(256);
            var pc = new Registration { PublicKey = issuer.Key.Export(CngKeyBlobFormat.EccPublicBlob) };
            var files = new Request { Release = release, Job = original.Job };
            var launcher = new TrialLauncher(pc, () => throw new Exception("Unexpected service request"),
                () => true, () => release.Previous, _ => throw new Exception("Unexpected profile write"));
            int decisions = 0;
            var owner = new TrialOwner(pc, issuer, _ =>
            {
                decisions++;
                return scenario == "revoked" ? 0 : DateTimeOffset.UtcNow.AddSeconds(4).ToUnixTimeMilliseconds();
            });
            var client = new InstallServiceClient(launcher, files, owner,
                _ => throw new Exception("Unexpected start ticket"));
            var key = client.Key;
            void Progress(long received, long payload)
            {
                client.Jobs.Progress(key, client.Status.Seq, received, payload);
            }
            Task Receive() => download.Receiver(port)
                .ReceiveAsync(folder, key, Progress, CancellationToken.None);
            var server = ServeBytes(listener, "installer", image, 0, original.Exe.AsMemory(0, 2048));
            try { await Receive(); }
            catch (IOException) { client.Jobs.Interrupt(key, client.Status.Seq); }
            await server;
            Check(client.Status is { Phase: UpdatePhase.Interrupted, Received: 2048 } &&
                decisions == 0 && files.Grant == null, $"{scenario} no early permit");

            async Task Remainder()
            {
                await ServeBytes(listener, "installer", image, 2048, original.Exe.AsMemory(2048));
                await ServeBytes(listener, "data", data, 0, original.Data);
            }
            client.Jobs.Resume(key, client.Status.Seq);
            server = Remainder();
            await Receive();
            await server;
            download.HandOff(folder, files);
            Check(release.Matches(files.Exe, files.Data) && decisions == 0 && files.Grant == null,
                $"{scenario} signed files rechecked before permission");
            if (scenario == "tampered") files.Data[0] ^= 1;
            client.PrepareDownloaded();
            client.PrepareDownloaded();
            bool valid = scenario switch
            {
                "tampered" => client.Status.Reason == "file_corrupt" && decisions == 0 && files.Grant == null,
                "revoked" => client.Status.Reason == "permit_denied" && decisions == 1 && files.Grant == null,
                _ => client.Status.Phase == UpdatePhase.Permitted && decisions == 1 && files.Authorized(pc)
            };
            Check(valid && client.Status.Received == image.Size + data.Size && client.Key == key,
                $"{scenario} final permission decision");
        }
    }
}
#endif
