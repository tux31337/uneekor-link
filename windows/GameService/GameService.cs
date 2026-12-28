#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace UneekorLauncher.Link.GameUpdates;

// Compiled into the internal 3.0.4 launcher and the single-file service only.
internal static class GameService
{
    internal const string Name = "UneekorLauncherGameInstall025";
    internal const string Pipe = Name + ".request.v1", Worker = Name + ".worker.v1";
    internal const string FileName = "UneekorGameService.exe";
    internal sealed class SpaceRequired : IOException { }
    internal static bool FitsAfterStaging(long required, long image, long data, long free) =>
        image > 0 && data >= 0 && required > image && required - image > data && free >= required - image - data;
    internal static readonly string Root = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Name);
    internal static string Executable => Path.Combine(Root, FileName);
    internal static string Command => "\"" + Executable + "\" --service";
    internal static string Receipt => Path.Combine(Root, "registration.json");
    internal const PipeAccessRights Access = PipeAccessRights.ReadData | PipeAccessRights.WriteData |
        PipeAccessRights.ReadAttributes | PipeAccessRights.Synchronize;

    internal static string Digest(string path)
    {
        RefinePackage.Plain(path);
        using var file = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(file));
    }

    internal sealed record Registration(string Owner, string Launcher, string HostHash, string AssemblyHash,
        string RuntimeHash, string DependenciesHash, string ServiceHash)
    {
        internal static Registration Capture(SecurityIdentifier owner, string launcher, string service)
        {
            string dll = Path.ChangeExtension(launcher, ".dll");
            if (!Path.IsPathFullyQualified(launcher) || launcher.StartsWith(@"\\", StringComparison.Ordinal) ||
                new DriveInfo(Path.GetPathRoot(launcher)!).DriveType != DriveType.Fixed ||
                !string.Equals(Path.GetFileName(launcher), "UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase) ||
                FileVersionInfo.GetVersionInfo(dll).FileVersion != "3.0.4.0") throw new UnauthorizedAccessException();
            return new(owner.Value, launcher, Digest(launcher), Digest(dll), Digest(Path.ChangeExtension(launcher, ".runtimeconfig.json")),
                Digest(Path.ChangeExtension(launcher, ".deps.json")), Digest(service));
        }

        internal static Registration Read()
        {
            RefinePackage.Plain(Receipt);
            if (new FileInfo(Receipt).Length is < 1 or > 8192) throw new InvalidDataException();
            return JsonSerializer.Deserialize<Registration>(File.ReadAllBytes(Receipt)) ?? throw new InvalidDataException();
        }

        internal void Verify(SecurityIdentifier owner, string path)
        {
            if (owner.Value != Owner || !string.Equals(path, Launcher, StringComparison.OrdinalIgnoreCase) ||
                Capture(owner, Launcher, Executable) != this) throw new UnauthorizedAccessException("registration_changed");
        }
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenSCManager(string? machine, string? database, uint access);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr OpenService(IntPtr manager, string name, uint access);
    [DllImport("advapi32.dll")]
    private static extern bool QueryServiceStatusEx(IntPtr service, int level, [Out] int[] info, int size, out int needed);
    [DllImport("advapi32.dll")]
    private static extern bool CloseServiceHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern SafePipeHandle CreateFile(string path, PipeAccessRights rights, uint share,
        IntPtr security, uint disposition, uint flags, IntPtr template);

    internal static int RunningPid()
    {
        var manager = OpenSCManager(null, null, 1);
        if (manager == IntPtr.Zero) return 0;
        IntPtr service = IntPtr.Zero;
        try
        {
            service = OpenService(manager, Name, 4);
            var info = new int[9];
            return service != IntPtr.Zero && QueryServiceStatusEx(service, 0, info, 36, out _) &&
                info[0] == 0x10 && info[1] == 4 ? info[7] : 0;
        }
        finally
        {
            if (service != IntPtr.Zero) CloseServiceHandle(service);
            CloseServiceHandle(manager);
        }
    }

    // Neither endpoint accepts a filename, arguments, a URL or an arbitrary release.
    internal static byte[] Frame(InstallProduct product, Guid job, int launcher)
    {
        if (!Enum.IsDefined(product) || job == Guid.Empty || launcher <= 0) throw new InvalidDataException();
        return [(byte)product, .. job.ToByteArray(), .. BitConverter.GetBytes(launcher)];
    }

    internal static Task Exchange(string name, byte[] frame, CancellationToken stop) =>
        Exchange(name, frame, RunningPid, stop);

    internal static async Task Exchange(string name, byte[] frame, Func<int> runningPid, CancellationToken stop)
    {
        int pid = runningPid();
        if (pid <= 0) throw new InvalidOperationException("service_stopped");
        // Identification only. Generic write also grants the right to create a pipe instance.
        using var file = CreateFile(@"\\.\pipe\" + name, Access, 0, IntPtr.Zero, 3, 0x40110000, IntPtr.Zero);
        if (file.IsInvalid || !GetNamedPipeServerProcessId(file, out int actual) || pid != actual || pid != runningPid())
            throw new UnauthorizedAccessException("service_unavailable");
        using var pipe = new NamedPipeClientStream(PipeDirection.InOut, true, true, file);
        await pipe.WriteAsync(frame, stop);
        var echo = new byte[frame.Length];
        await pipe.ReadExactlyAsync(echo, stop);
        if (!echo.AsSpan().SequenceEqual(frame)) throw new InvalidDataException();
    }

#if !GAME_SERVICE_HOST
    private static volatile bool approved;
    internal static bool Ready => approved && RunningPid() > 0;
    internal static void Activate()
    {
        using var user = WindowsIdentity.GetCurrent();
        var saved = Registration.Read();
        saved.Verify(user.User!, Environment.ProcessPath!);
        if (saved.ServiceHash != GameServicePin.Sha256) throw new UnauthorizedAccessException();
        approved = true;
    }

    internal static Task Request(InstallProduct product, Guid job, CancellationToken stop) =>
        Exchange(Pipe, Frame(product, job, Environment.ProcessId), stop);
#endif
}
