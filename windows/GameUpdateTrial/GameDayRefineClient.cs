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
            if (unavailable || ended.IsCancellationRequested || current?.Status.Busy == true ||
                current?.Status.Phase == UpdatePhase.RepairRequired)
                return null;
            var cached = accepted.Values.FirstOrDefault(entry =>
                entry.Job.Status.Phase == UpdatePhase.Downloaded &&
                entry.Job.Plan is { } plan && DesktopPackage.Matches(plan, view, url, version)).Job;
            if (cached == null) return null;
            return new DesktopPackage(view, async (destination, stop) => {
                using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stop, ended);
                lock (gate)
                {
                    if (current?.Status.Busy == true || unavailable) throw new InvalidDataException();
                    journal.CheckRoot();
                }
                var source = Path.Combine(root, cached.Key.JobId);
                if (view) await RefineClient.CopyView(source, destination, lifetime.Token);
                else await RefineClient.CopyPair(source, destination, lifetime.Token);
            });
        }
    }
}

internal sealed class RefineClient : ICatalogInstaller
{
    internal static bool Pair(StagingPlan plan) =>
        plan.Id == RefinePackage.Release && plan.Installer.Size == RefinePackage.ImageSize &&
        plan.Data?.Size == RefinePackage.DataSize && PackageDownload.Allowed(plan.Image) &&
        plan.Image.AbsoluteUri.EndsWith(".exe", StringComparison.Ordinal) &&
        plan.Payload?.AbsoluteUri == plan.Image.AbsoluteUri[..^4] + ".nsisbin";

    public bool Available(StagingPlan plan)
    {
        bool view = plan.Id == DesktopPackage.ViewRelease;
#if LINK_GAME_SERVICE
        if (!GameService.Ready || InstallClaims.Next(view) == null) return false;
#elif LINK_INTERNAL_DEMO
        if (!ViewSetupConsent.Desktop) return false;
#else
        if (!(view ? ViewSetupConsent.Enabled : Environment.GetEnvironmentVariable("UNEEKOR_LINK_REFINE_UPDATE") == "1")) return false;
#endif
#if !LINK_GAME_SERVICE
        if (File.Exists(view ? ViewPackage.Claim : RefinePackage.Claim)) return false;
#endif
        if (!DesktopPackage.Matches(plan, view, plan.Image.AbsoluteUri, plan.Version)) return false;
        try
        {
            if (!string.Equals(Environment.ProcessPath, RefinePackage.Launcher, StringComparison.OrdinalIgnoreCase))
                return false;
            RefinePackage.Plain(RefinePackage.Helper);
            if (!view) RefinePackage.Load();
#if !LINK_GAME_SERVICE
            RefineTask.Approved(view);
#endif
            return view ? ViewPackage.Ready() : RefinePackage.Registered(false);
        }
        catch (Exception) { return false; }
    }

    private static async Task Transfer(string folder, string name, Stream output, long size, string hash, CancellationToken stop)
    {
        var path = Path.Combine(folder, name);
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
        bool view = plan.Id == ViewPackage.ViewRelease;
        var release = view ? null : RefinePackage.Load();
        using var pipe = new NamedPipeServerStream(RefinePackage.Pipe(view), PipeDirection.InOut, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | PipeOptions.FirstPipeInstance);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        stop.ThrowIfCancellationRequested();
#if LINK_GAME_SERVICE
        await GameService.Request(view, job, timeout.Token);
#else
        RefineTask.Approved(view, start: true);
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
        if (view) await Transfer(folder, "installer.part", pipe, ViewPackage.ViewSize, ViewPackage.ViewHash, timeout.Token);
        else
        {
            await Transfer(folder, "installer.part", pipe, RefinePackage.ImageSize, RefinePackage.ImageHash, timeout.Token);
            await Transfer(folder, "data.part", pipe, RefinePackage.DataSize, release!.PayloadHash, timeout.Token);
        }
        var receipt = new byte[16];
        await pipe.ReadExactlyAsync(receipt, timeout.Token);
        if (new Guid(receipt) != job) throw new InvalidDataException();
        var deadline = await permit();
        if (deadline <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return -1;
        await pipe.WriteAsync(BitConverter.GetBytes(deadline), stop);
        // Cancellation after the permit cannot unwind an external installer.
        await pipe.ReadExactlyAsync(receipt, CancellationToken.None);
        if (new Guid(receipt) != job) throw new InvalidDataException();
        started();
        var code = new byte[4];
        await pipe.ReadExactlyAsync(code, CancellationToken.None);
        return BitConverter.ToInt32(code);
    }
}
