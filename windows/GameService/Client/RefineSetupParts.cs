#nullable enable
using System;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

// The worker consumes the same two complete Setup files in both modes. Keep
// the small differences in memory only for this job, never in the old cache.
internal sealed class RefineSetupParts
{
    private const string TailHash = "6B15A5F6751E18276611F1852569754746DD021C7BD79B1FD02D774A3B56AD22";
    private readonly string source;
    private readonly byte[] exe, tail;

    private RefineSetupParts(string path, byte[] image, byte[] end) => (source, exe, tail) = (path, image, end);

    // The release API currently returns the Update pair even for a clean
    // 2.4.3 setup. Only that exact response can select the reviewed Setup.
    internal static async Task<StagingPlan> ResolveSetup(StagingPlan offered,
        Func<Uri, CancellationToken, Task<DownloadFile>> describe, CancellationToken stop)
    {
        if (offered.Id is not (RefineSetupPackage.Basic or RefineSetupPackage.Plus) ||
            offered.From != "" || offered.Version != RefineSetupPackage.Version) return offered;

        var update = RetainedPackage.RefineUpdateSource();
        if (offered.Image != update.Image) return offered;
        if (offered != (update with { Id = offered.Id, From = "" })) throw new InvalidDataException();

        var image = new Uri(RefineSetupPackage.Url);
        var payload = new Uri(RefineSetupPackage.Url[..^4] + ".nsisbin");
        var setup = offered with
        {
            Image = image, Payload = payload,
            Installer = await describe(image, stop),
            Data = await describe(payload, stop)
        };
        if (!RefineClient.UnifiedSetup(setup) ||
            setup.Installer.ETag != "\"a9e395a3cede1c9a5072c21f3ac12412\"" ||
            setup.Data!.ETag != "\"2ecc64df1da4d7f146c6472b2b58f72b-317\"") throw new InvalidDataException();
        return setup;
    }

    internal static async Task<RefineSetupParts> Read(StagingPlan plan, PackageDownload.LocalPrefix prefix,
        HttpClient? transport, CancellationToken stop)
    {
        if (!RefineClient.UnifiedSetup(plan) || prefix.SourceSize != RefinePackage.DataSize ||
            prefix.Bytes != RetainedPackage.SharedBytes || prefix.Sha256 != RetainedPackage.SharedHash)
            throw new InvalidDataException();
        var image = await PackageDownload.ReadSmallRange(transport, plan.Image, plan.Installer, 0,
            RefineSetupPackage.ImageHash, stop);
        var end = await PackageDownload.ReadSmallRange(transport, plan.Payload!, plan.Data!, prefix.Bytes, TailHash, stop);
        return new(prefix.Path, image, end);
    }

    internal async Task Send(Stream pipe, CancellationToken stop)
    {
        RefinePackage.Plain(source);
        using var input = File.Open(source, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (input.Length != RefinePackage.DataSize) throw new InvalidDataException("Changed Refine source");
        await pipe.WriteAsync(exe, stop);
        await RefinePackage.Copy(input, pipe, RetainedPackage.SharedBytes, RetainedPackage.SharedHash, stop);
        // The worker verifies the complete Setup SHA-256 before requesting permission.
        await pipe.WriteAsync(tail, stop);
    }
}
