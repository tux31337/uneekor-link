using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using UneekorLauncher.Link.GameUpdates;
#if LINK_INTERNAL_DEMO || LINK_GAME_SERVICE
using UneekorLauncher.Link;
using System.Text.Json;
#endif

namespace Uneekor.RefineUpdater;

// On-demand action of a separately approved per-user task, installed under
// Program Files. No paths, arguments or URLs are read from the caller.
internal static class Program
{
    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    private static void CheckPc(bool view)
    {
        using var process = Process.GetCurrentProcess();
        if (process.SessionId <= 0 || process.SessionId != WTSGetActiveConsoleSessionId() ||
            (view ? !ViewPackage.Ready() : !RefinePackage.Registered(false) ||
                !RefinePackage.Installed(false, RefinePackage.OldHash)))
            throw new UnauthorizedAccessException();
        // The reviewed NSIS image tries to terminate all six processes, including swing capture.
        if (!view && RefinePackage.Busy()) throw new InvalidOperationException();
    }

    private static async Task Stage(Stream input, string path, long size, string hash, CancellationToken stop)
    {
        using var output = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        await RefinePackage.Copy(input, output, size, hash, stop);
        output.Flush(true);
    }

#if LINK_GAME_SERVICE
    internal static async Task<int> RunWorker(string[] args)
#else
    private static async Task<int> Main(string[] args)
#endif
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            if (!Environment.UserInteractive || !Environment.Is64BitProcess ||
                !new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator) ||
                !string.Equals(Environment.ProcessPath, RefinePackage.Helper, StringComparison.OrdinalIgnoreCase)) return 2;
            RefinePackage.Plain(RefinePackage.Helper);
            bool view = args is ["--view"];
#if LINK_GAME_SERVICE
            if (!view && args.Length != 0) return 2;
#else
            if (!view && args.Length != 0) return Setup.Configure(args, identity.User!);
#endif
            var release = view ? null : RefinePackage.Load();
#if !LINK_GAME_SERVICE
            var claim = view ? ViewPackage.Claim : RefinePackage.Claim;
            if (File.Exists(claim)) return 5;
#endif
            using var pipe = new NamedPipeClientStream(".", RefinePackage.Pipe(view), PipeDirection.InOut,
                PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
            await pipe.ConnectAsync(5000);
            int launcher = RefinePackage.CheckPeer(pipe, helper: true);
            if (!Deployment.ConsoleOwner(identity.User!)) return 2;
            RefineTask.Approved(view, running: true);
            Deployment.Verify();
#if LINK_GAME_SERVICE
            // A scheduled action has no independent authority. Match the live SCM
            // dispatch to the exact desktop process, product and job before staging.
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var job = new byte[16];
            await pipe.ReadExactlyAsync(job, timeout.Token);
            var id = new Guid(job);
            await GameService.Exchange(GameService.Worker, GameService.Frame(view, id, launcher), timeout.Token);
            var claim = InstallClaims.Next(view, id);
            if (claim == null) return 5;
            timeout.CancelAfter(TimeSpan.FromMinutes(20));
#endif
            CheckPc(view);
            var drive = new DriveInfo(Path.GetPathRoot(RefinePackage.Root)!);
#if LINK_GAME_SERVICE
            using var layout = typeof(Program).Assembly.GetManifestResourceStream("refine-space.json")!;
            if (!string.Equals(drive.Name, @"C:\", StringComparison.OrdinalIgnoreCase)) return 3;
            var required = DemoStorage.Required(view, layout);
            if (drive.AvailableFreeSpace < required)
            {
                await pipe.WriteAsync(new byte[] { 3 }, timeout.Token);
                return 3;
            }
            if (!view) DemoStorage.CheckTree(RefinePackage.Game);
            await pipe.WriteAsync(new byte[] { 1 }, timeout.Token);
#elif LINK_INTERNAL_DEMO
            if (!string.Equals(drive.Name, @"C:\", StringComparison.OrdinalIgnoreCase) ||
                drive.AvailableFreeSpace < DemoStorage.Required(view, Path.Combine(RefinePackage.Root, "demo-space.json")))
                return 3;
            if (!view) DemoStorage.CheckTree(RefinePackage.Game);
#else
            if (drive.AvailableFreeSpace < (view ? ViewPackage.ViewSize + 4L * 1024 * 1024 * 1024 :
                RefinePackage.ImageSize + RefinePackage.DataSize + 20L * 1024 * 1024 * 1024))
                return 3;
#endif
#if !LINK_GAME_SERVICE
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(20));
            var job = new byte[16];
            await pipe.ReadExactlyAsync(job, timeout.Token);
            var id = new Guid(job);
            if (id == Guid.Empty) return 4;
#endif
            string directory = Path.Combine(RefinePackage.Root, id.ToString("N"));
            if (Directory.Exists(directory)) return 5;
            Directory.CreateDirectory(directory);
            RefinePackage.Plain(directory);
            string image = Path.Combine(directory, view ? ViewPackage.Image : "RefineUpdate.exe");
            string data = Path.ChangeExtension(image, ".nsisbin");
            try
            {
                if (view) await Stage(pipe, image, ViewPackage.ViewSize, ViewPackage.ViewHash, timeout.Token);
                else
                {
                    await Stage(pipe, image, RefinePackage.ImageSize, RefinePackage.ImageHash, timeout.Token);
                    await Stage(pipe, data, RefinePackage.DataSize, release!.PayloadHash, timeout.Token);
                }
                using var imageLock = File.Open(image, FileMode.Open, FileAccess.Read, FileShare.Read);
                using var dataLock = view ? null : File.Open(data, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (FileVersionInfo.GetVersionInfo(image).FileDescription !=
                    (view ? "Uneekor VIEW Setup" : "Uneekor REFINE+ Update")) return 6;
                InstallerTrust.Verify(image);
                CheckPc(view);
#if LINK_INTERNAL_DEMO || LINK_GAME_SERVICE
                if (!view) DemoStorage.CheckTree(RefinePackage.Game);
#endif
                await pipe.WriteAsync(job, timeout.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(30));
                var bytes = new byte[8];
                await pipe.ReadExactlyAsync(bytes, timeout.Token);
                var expires = BitConverter.ToInt64(bytes);
                CheckPc(view);
                long remaining = expires - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                if (remaining is <= 0 or > 4000) return 7;
                // A crash after this marker always requires inspection on the PC.
                using (var marker = File.Open(claim,
                    FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    marker.Write(job);
                    marker.Flush(true);
                }
                if (expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()) return 7;
                using var child = Process.Start(new ProcessStartInfo(image, view ? "/S /D=" + ViewPackage.Game : "/S") {
                    WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true
                }) ?? throw new InvalidOperationException();
                try { await pipe.WriteAsync(job); }
                finally
                {
                    await child.WaitForExitAsync();
#if LINK_INTERNAL_DEMO || LINK_GAME_SERVICE
                    // Keep evidence independent of the phone connection. A
                    // missing or invalid result never authorizes another run.
                    bool installed = child.ExitCode == 0 && (view ? ViewPackage.Installed() :
                        RefinePackage.Registered(true) && RefinePackage.Installed(true, release!.RunHash));
                    if (installed) InstallerTrust.Verify(view ? Path.Combine(ViewPackage.Game, "VIEW.exe") :
                        Path.Combine(RefinePackage.Game, RefinePackage.Executable));
                    using var result = File.Open(claim, FileMode.Append, FileAccess.Write, FileShare.None);
                    JsonSerializer.Serialize(result, new { id, pid = child.Id, exit = child.ExitCode, installed,
                        start = child.StartTime.ToUniversalTime(), end = child.ExitTime.ToUniversalTime() });
                    result.Flush(true);
                    if (child.ExitCode == 0 && !installed) throw new InvalidDataException("installed_files");
#endif
                }
                await pipe.WriteAsync(BitConverter.GetBytes(child.ExitCode));
                return child.ExitCode;
            }
            finally
            {
                File.Delete(image);
                if (!view) File.Delete(data);
                Directory.Delete(directory, false);
            }
        }
        catch (Exception) { return 1; }
    }
}
