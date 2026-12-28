#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;

namespace UneekorLauncher.Link.GameUpdates;

// A desktop cache entry can only be consumed by the corresponding explicit
// Install or Update action. It does not confer permission for a remote install.
internal sealed record DesktopPackage(bool View, Func<string, CancellationToken, Task> Copy)
{
    internal const string ViewRelease = ViewPackage.ViewRelease;
    internal const long ViewSize = ViewPackage.ViewSize;
    internal const string ViewHash = ViewPackage.ViewHash;
    internal string Version => View ? "2026.7.30" : "2.4.3";
    internal long Size => View ? ViewSize : RefinePackage.ImageSize + RefinePackage.DataSize;
    internal string Image => View ? "VIEW_Setup_2026.7.30.0.exe" : "RefineUpdate.exe";

    internal static bool Matches(StagingPlan plan, bool view, string url, string version) =>
        plan.Image.AbsoluteUri == url && PackageDownload.Allowed(plan.Image) &&
        (view ? version is "2026.7.30" or "2026.7.30.0" &&
            plan is { Id: ViewRelease, From: "", Version: "2026.7.30", Installer.Size: ViewSize, Data: null, Payload: null }
            : RefinePackage.MatchesVersion(version, true) && plan is { From: "2.4.2", Version: "2.4.3" } &&
                RefineClient.Pair(plan));

    internal async Task Verify(Stream image, Stream? payload, CancellationToken stop)
    {
        if (image.Length + (payload?.Length ?? 0) != Size || View != (payload == null) ||
            Convert.ToHexString(await SHA256.HashDataAsync(image, stop)) != (View ? ViewHash : RefinePackage.ImageHash) ||
            (payload != null && Convert.ToHexString(await SHA256.HashDataAsync(payload, stop)) != RefinePackage.Observed.PayloadHash))
            throw new InvalidDataException();
    }

    internal bool Ready()
    {
        if (!View) return RefinePackage.Registered(false) &&
            RefinePackage.Installed(false, RefinePackage.OldHash) && !RefinePackage.Busy();
        return ViewPackage.Ready();
    }

    internal bool Installed()
    {
        if (!View) return RefinePackage.Registered(true) && RefinePackage.Installed(true, RefinePackage.Observed.RunHash);
        return ViewPackage.Installed();
    }
}

internal sealed partial class GameDayDownload
{
    internal DesktopPackage? ManualPackage(bool view, string url, string version)
    {
        lock (gate)
        {
            if (unavailable || ended.IsCancellationRequested || Busy ||
                current?.Status.Phase == UpdatePhase.RepairRequired)
                return null;
            var cached = accepted.Values.FirstOrDefault(entry =>
                entry.Job.Plan is { } plan && DesktopPackage.Matches(plan, view, url, version) &&
                HasStagedSource(entry.Job)).Job;
            if (cached == null) return null;
            return new DesktopPackage(view, async (destination, stop) => {
                using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stop, ended);
                lock (gate)
                {
                    if (Busy || unavailable) throw new InvalidDataException();
                    journal.CheckRoot();
                }
                var source = RetainedPackage.Find(registration, cached.Plan!, root, RetainedRoot, cached.StagedFiles)?.Folder
                    ?? throw new InvalidDataException("Missing staged download");
                if (view) await RefineClient.CopyView(source, destination, lifetime.Token);
                else await RefineClient.CopyPair(source, destination, lifetime.Token);
            });
        }
    }
}

internal sealed class RefineClient : ICatalogInstaller
{
#if LINK_GAME_SERVICE
    internal RefineSetupParts? SetupParts { get; init; }

    internal static AimyPackage? Aimy(StagingPlan? plan)
    {
        if (plan?.Id is not (AimyPackage.SetupId or AimyPackage.UpdateId)) return null;
        var package = AimyPackage.Reviewed(plan.Id == AimyPackage.SetupId ? InstallProduct.AimySetup : InstallProduct.AimyUpdate);
        if (package == null || plan.From != (package.Previous?.Version ?? "") || plan.Version != AimyPackage.Target ||
            !PackageDownload.Allowed(plan.Image) || plan.Image.AbsoluteUri != package.Url ||
            plan.Payload?.AbsoluteUri != package.Url[..^4] + ".nsisbin" ||
            plan.Installer.Size != package.ImageSize || plan.Data?.Size != package.DataSize ||
            plan.Installer.ETag != package.ImageTag || plan.Data.ETag != package.DataTag) return null;
        return package;
    }

    internal static bool UnifiedSetup(StagingPlan? plan) => plan is {
        Id: RefineSetupPackage.Basic or RefineSetupPackage.Plus, From: "", Version: RefineSetupPackage.Version,
        Installer.Size: RefineSetupPackage.ImageSize, Data.Size: RefineSetupPackage.DataSize
    } && PackageDownload.Allowed(plan.Image) &&
        (plan.Image.AbsoluteUri == RefineSetupPackage.Url || plan.Image.AbsoluteUri == RefineSetupPackage.Url.Replace("%2B", "+")) &&
        plan.Payload?.AbsoluteUri == plan.Image.AbsoluteUri[..^4] + ".nsisbin";

    internal static string? SetupBlock(StagingPlan plan)
    {
        if (!UnifiedSetup(plan)) return "release_changed";
        try
        {
            if (!GameService.Ready || !string.Equals(Environment.ProcessPath, RefinePackage.Launcher, StringComparison.OrdinalIgnoreCase))
                return "service_unavailable";
            RefinePackage.Plain(RefinePackage.Helper);
            RefineTask.Approved(InstallProduct.RefineSetup);
            if (InstallClaims.Next(InstallProduct.RefineSetup) == null) return "previous_install";
            return RefineSetupPackage.Blocked();
        }
        catch (Exception) { return "service_unavailable"; }
    }

    internal static bool GameDaySetup(StagingPlan? plan) => plan is {
        Id: GameDayPackage.Release, From: "", Version: GameDayPackage.Version,
        Installer.Size: GameDayPackage.ImageSize, Data.Size: GameDayPackage.DataSize
    } && PackageDownload.Allowed(plan.Image) &&
        plan.Image.AbsolutePath.EndsWith("/" + GameDayPackage.Image, StringComparison.Ordinal) &&
        plan.Payload?.AbsoluteUri == plan.Image.AbsoluteUri[..^4] + ".nsisbin";
#endif

    private static InstallProduct Product(StagingPlan plan) => plan.Id switch {
        ViewPackage.ViewRelease => InstallProduct.View,
        RefinePackage.Release => InstallProduct.RefinePlus,
#if LINK_GAME_SERVICE
        GameDayPackage.Release => InstallProduct.GameDay,
        AimyPackage.SetupId or AimyPackage.UpdateId when Aimy(plan) is { } aimy => aimy.Product,
        RefineSetupPackage.Basic or RefineSetupPackage.Plus => InstallProduct.RefineSetup,
#endif
        _ => throw new InvalidDataException()
    };

    internal static bool Pair(StagingPlan plan) =>
        plan.Id == RefinePackage.Release && plan.Installer.Size == RefinePackage.ImageSize &&
        plan.Data?.Size == RefinePackage.DataSize && PackageDownload.Allowed(plan.Image) &&
        plan.Image.AbsoluteUri.EndsWith(".exe", StringComparison.Ordinal) &&
        plan.Payload?.AbsoluteUri == plan.Image.AbsoluteUri[..^4] + ".nsisbin";

    public bool Available(StagingPlan plan)
    {
#if LINK_PRODUCT_TRIAL
        if (ProductTrial.Matches(plan)) return false;
#endif
        if (!GameUpdateJob.Supported(plan)) return false;
        var product = Product(plan);
        bool view = product == InstallProduct.View;
#if LINK_GAME_SERVICE
        if (product == InstallProduct.RefineSetup) return SetupBlock(plan) == null;
        if (!GameService.Ready || InstallClaims.Next(product) == null) return false;
#elif LINK_INTERNAL_DEMO
        if (!ViewSetupConsent.Desktop) return false;
#else
        if (!(view ? ViewSetupConsent.Enabled : Environment.GetEnvironmentVariable("UNEEKOR_LINK_REFINE_UPDATE") == "1")) return false;
#endif
#if !LINK_GAME_SERVICE
        if (File.Exists(view ? ViewPackage.Claim : RefinePackage.Claim)) return false;
#endif
        try
        {
            if (!string.Equals(Environment.ProcessPath, RefinePackage.Launcher, StringComparison.OrdinalIgnoreCase))
                return false;
            RefinePackage.Plain(RefinePackage.Helper);
#if LINK_GAME_SERVICE
            if (product == InstallProduct.GameDay) return GameDayPackage.Ready();
            if (Aimy(plan) is { } aimy)
            {
                RefineTask.Approved(product);
                return aimy.Ready();
            }
#endif
            if (!DesktopPackage.Matches(plan, view, plan.Image.AbsoluteUri, plan.Version)) return false;
            if (!view) RefinePackage.Load();
#if !LINK_GAME_SERVICE
            RefineTask.Approved(product);
#endif
            return view ? ViewPackage.Ready() : RefinePackage.Registered(false);
        }
        catch (Exception) { return false; }
    }

    private static async Task Transfer(string folder, string name, Stream output, long size, string hash, CancellationToken stop)
    {
        var path = Path.Combine(folder, name);
        if (!File.Exists(path)) throw new InvalidDataException("Missing installation file");
        RefinePackage.Plain(path);
        using var input = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (input.Length != size) throw new InvalidDataException();
        await RefinePackage.Copy(input, output, size, hash, stop);
    }

    internal static async Task CopyView(string folder, string image, CancellationToken stop)
    {
        using var exe = File.Open(image, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        await Transfer(folder, "installer.part", exe, DesktopPackage.ViewSize, DesktopPackage.ViewHash, stop);
    }

    internal static async Task CopyPair(string folder, string image, CancellationToken stop)
    {
        var data = Path.ChangeExtension(image, ".nsisbin");
        using var payload = File.Open(data, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        await Transfer(folder, "data.part", payload, RefinePackage.DataSize, RefinePackage.Observed.PayloadHash, stop);
        using var exe = File.Open(image, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        await Transfer(folder, "installer.part", exe, RefinePackage.ImageSize, RefinePackage.ImageHash, stop);
    }

    public async Task<int> Execute(StagingPlan plan, string folder, Guid job, Func<Task<long>> permit, Action started, CancellationToken stop)
    {
        if (!Available(plan)) throw new UnauthorizedAccessException();
        var product = Product(plan);
        var release = product == InstallProduct.RefinePlus ? RefinePackage.Load() : null;
        using var pipe = new NamedPipeServerStream(RefinePackage.Pipe(product), PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        stop.ThrowIfCancellationRequested();
#if LINK_GAME_SERVICE
        await GameService.Request(product, job, timeout.Token);
#else
        RefineTask.Approved(product, start: true);
#endif
        await pipe.WaitForConnectionAsync(timeout.Token);
        RefinePackage.CheckPeer(pipe, helper: false);
        timeout.CancelAfter(TimeSpan.FromMinutes(20));
        await pipe.WriteAsync(job.ToByteArray(), timeout.Token);
#if LINK_GAME_SERVICE
        var ready = new byte[1];
        await pipe.ReadExactlyAsync(ready, timeout.Token);
        if (ready[0] == 3) throw new GameService.SpaceRequired();
        if (ready[0] != 1) throw new UnauthorizedAccessException();
#endif
        if (product == InstallProduct.View)
            await Transfer(folder, "installer.part", pipe, ViewPackage.ViewSize, ViewPackage.ViewHash, timeout.Token);
#if LINK_GAME_SERVICE
        else if (Aimy(plan) is { } aimy)
        {
            await Transfer(folder, "installer.part", pipe, aimy.ImageSize, aimy.ImageHash, timeout.Token);
            await Transfer(folder, "data.part", pipe, aimy.DataSize, aimy.DataHash, timeout.Token);
        }
        else if (product == InstallProduct.GameDay)
        {
            await Transfer(folder, "installer.part", pipe, GameDayPackage.ImageSize, GameDayPackage.ImageHash, timeout.Token);
            await Transfer(folder, "data.part", pipe, GameDayPackage.DataSize, GameDayPackage.DataHash, timeout.Token);
        }
        else if (product == InstallProduct.RefineSetup && SetupParts != null)
            await SetupParts.Send(pipe, timeout.Token);
        else if (product == InstallProduct.RefineSetup)
        {
            await Transfer(folder, "installer.part", pipe, RefineSetupPackage.ImageSize, RefineSetupPackage.ImageHash, timeout.Token);
            await Transfer(folder, "data.part", pipe, RefineSetupPackage.DataSize, RefineSetupPackage.DataHash, timeout.Token);
        }
#endif
        else
        {
            await Transfer(folder, "installer.part", pipe, RefinePackage.ImageSize, RefinePackage.ImageHash, timeout.Token);
            await Transfer(folder, "data.part", pipe, RefinePackage.DataSize, release!.PayloadHash, timeout.Token);
        }
        var receipt = new byte[16];
        await pipe.ReadExactlyAsync(receipt, timeout.Token);
#if LINK_GAME_SERVICE
        if (new Guid(receipt) == Guid.Empty) throw new GameService.SpaceRequired();
#endif
        if (new Guid(receipt) != job) throw new InvalidDataException();
        var deadline = await permit();
        if (deadline <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return -1;
        await pipe.WriteAsync(BitConverter.GetBytes(deadline), stop);
        // Cancellation after the permit cannot unwind an external installer.
        await pipe.ReadExactlyAsync(receipt, CancellationToken.None);
#if LINK_GAME_SERVICE
        if (new Guid(receipt) == Guid.Empty) throw new GameService.SpaceRequired();
#endif
        if (new Guid(receipt) != job) throw new InvalidDataException();
        started();
        var code = new byte[4];
        await pipe.ReadExactlyAsync(code, CancellationToken.None);
        return BitConverter.ToInt32(code);
    }
}
