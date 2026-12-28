#nullable enable
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace UneekorLauncher.Link.GameUpdates;

internal enum InstallProduct : byte
{
    View = 1,
    RefinePlus = 2,
#if LINK_GAME_SERVICE
    GameDay = 3,
    RefineSetup = 4,
    AimySetup = 5,
    AimyUpdate = 6,
#endif
}

// Shared with the fixed, same-user updater. Neither the cache nor a Link message
// selects the release, installation path, command line or publisher key.
internal sealed record RefinePackage(string PayloadHash, string RunHash)
{
    internal const string Release = "refine_plus-release-update-2.4.3";
    internal const long ImageSize = 299360, DataSize = 16571794151;
    internal const string ImageHash = "30FFA8E9B0995E6FD36FC47B408B0691AA9D007C825A631B48DA832FB150FC6A";
    internal const string OldHash = "D0A4CAEC7757CA320336965D8B2AB953891311B1DB1403B4F56DF8E1BF074450";
    // Local evidence constrains the decoder. Only Verify authenticates silent deployment.
    internal static readonly RefinePackage Observed = new(
        "EDFBB36B8434C2C6C0651DAC357B5A402406290DBD0386160FC05FF9A8DF9B82",
        "185A4C4AAB20130F7FAA7AD2B8926B4FC5EE53ECB99E1B08771B4A6625B9B65F");
    internal const string Game = @"C:\Uneekor\REFINE+";
    internal const string Executable = "REFINE+_Run.exe";
    internal const string RegistryPath = @"Software\Uneekor\Software\REFINE+";
#if LINK_GAME_SERVICE
    internal static readonly string Root = GameService.Root;
    internal static string Helper => GameService.Executable;
    internal static string Launcher => GameService.Registration.Read().Launcher;
    internal static string TaskName(InstallProduct product) => GameService.Name + (product switch {
        InstallProduct.View => ".VIEW",
        InstallProduct.RefinePlus => ".RefinePlus",
        InstallProduct.GameDay => ".GameDay",
        InstallProduct.RefineSetup => ".RefineSetup",
        InstallProduct.AimySetup => ".AimySetup",
        InstallProduct.AimyUpdate => ".AimyUpdate",
        _ => throw new InvalidDataException()
    });
#else
#if LINK_INTERNAL_DEMO
    internal static readonly string Root = Path.Combine(DemoLayout.Home, "RefineUpdater");
    private const string TaskPrefix = "UneekorLinkDemo025-";
#else
    internal static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
        "Uneekor", "RefineUpdater");
    private const string TaskPrefix = "";
#endif
    internal static string Helper => Path.Combine(Root, "UneekorRefineUpdater.exe");
    internal static string Launcher => Path.Combine(Path.GetDirectoryName(Root)!, "Launcher", "UneekorLauncher.exe");
    internal static string TaskName(InstallProduct product) =>
        TaskPrefix + (product == InstallProduct.View ? "UneekorViewSetup-" : "UneekorRefineUpdate-") + WindowsIdentity.GetCurrent().User!.Value;
#endif
    internal static string Claim => Path.Combine(Root, "refine-2.4.3.claim");
    internal static string Pipe(InstallProduct product) => TaskName(product) + "-" + Process.GetCurrentProcess().SessionId;
    internal static bool Busy()
    {
        foreach (var name in new[] { "REFINE+", "REFINE+_Run", "REFINE+_LCD", "QED_SwingHD", "QED_SwingMotion", "IP_SwingMotion" })
        {
            var found = Process.GetProcessesByName(name);
            foreach (var item in found) item.Dispose();
            if (found.Length != 0) return true;
        }
        return false;
    }

    internal byte[] Inventory() => JsonSerializer.SerializeToUtf8Bytes(new {
        release_id = Release, from = "2.4.2", target = "2.4.3", silent = true,
        installer_bytes = ImageSize, installer_sha256 = ImageHash,
        data_bytes = DataSize, data_sha256 = PayloadHash, installed_sha256 = RunHash
    });

    internal static RefinePackage Verify(byte[] key, byte[] body, byte[] signature)
    {
        if (key.Length != 65 || key[0] != 4 || signature.Length != 64 || body.Length is < 1 or > 2048)
            throw new InvalidDataException();
        using var publisher = ECDsa.Create(new ECParameters {
            Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = key[1..33], Y = key[33..] }
        });
        if (!publisher.VerifyData(body, signature, HashAlgorithmName.SHA256, DSASignatureFormat.IeeeP1363FixedFieldConcatenation))
            throw new InvalidDataException();
        using var doc = JsonDocument.Parse(body);
        string Hash(string name)
        {
            var value = doc.RootElement.GetProperty(name).GetString();
            return value is { Length: 64 } && Convert.ToHexString(Convert.FromHexString(value)) == value
                ? value : throw new InvalidDataException();
        }
        var result = new RefinePackage(Hash("data_sha256"), Hash("installed_sha256"));
        if (result != Observed || !body.AsSpan().SequenceEqual(result.Inventory())) throw new InvalidDataException();
        return result;
    }

    internal static void Plain(string path)
    {
        for (string? part = path; part != null; part = Path.GetDirectoryName(part))
            if (File.GetAttributes(part).HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException();
    }

    internal static RefinePackage Load()
    {
#if LINK_GAME_SERVICE
        // This public point signs only the internal 2.4.3 inventory, never a production release.
        return Verify(Convert.FromBase64String("BFfJWIDiyTtVphk6Z2GQNT5NIgCpBeHrAZFCH86je+hVDXf2OY2SlIiAJ7dcmm+uImjoKWmctJOyRKoxMSe7ik4="),
            Observed.Inventory(), Convert.FromBase64String("XaG+5MwUY+U7/uwEwHzACjxRZMdcMjLAxQGYxlsMinU6FgU57kzhjXJbZqYchKKp2/dBldfkCkh6nCbQUYOnMQ=="));
#else
        byte[] Read(string name)
        {
            var file = Path.Combine(Root, name);
            Plain(file);
            if (new FileInfo(file).Length > 2048) throw new InvalidDataException();
            return File.ReadAllBytes(file);
        }
#if LINK_INTERNAL_DEMO
        var key = Read("demo.p256");
        if (Convert.ToHexString(SHA256.HashData(key)) != DemoLayout.ApprovedKey())
            throw new UnauthorizedAccessException();
        return Verify(key, Read("demo-refine.json"), Read("demo-refine.sig"));
#else
        return Verify(Read("publisher.p256"), Read("refine.json"), Read("refine.sig"));
#endif
#endif
    }

    internal static bool MatchesVersion(string? value, bool updated) =>
        updated ? value is "2.4.3" or "2.4.3.0" : value is "2.4.2" or "2.4.2.0";

    internal static bool Registered(bool updated)
    {
        using var key = Registry.CurrentUser.OpenSubKey(RegistryPath, false);
        if (key?.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames) is not string path) return false;
        return (string.Equals(Path.TrimEndingDirectorySeparator(path), Game, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(path, Path.Combine(Game, Executable), StringComparison.OrdinalIgnoreCase)) &&
            MatchesVersion(key.GetValue("Version") as string, updated);
    }

    internal static bool Installed(bool updated, string hash)
    {
        var file = Path.Combine(Game, Executable);
        Plain(file);
        using var input = File.Open(file, FileMode.Open, FileAccess.Read, FileShare.Read);
        var version = FileVersionInfo.GetVersionInfo(file);
        return version.ProductName == "Uneekor REFINE+" && MatchesVersion(version.ProductVersion, updated) &&
            Convert.ToHexString(SHA256.HashData(input)) == hash;
    }

    internal static async Task Copy(Stream input, Stream output, long size, string expected, CancellationToken stop)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[1024 * 1024];
        while (size > 0)
        {
            int length = await input.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, size)), stop);
            if (length == 0) throw new InvalidDataException();
            hash.AppendData(buffer, 0, length);
            await output.WriteAsync(buffer.AsMemory(0, length), stop);
            size -= length;
        }
        if (Convert.ToHexString(hash.GetHashAndReset()) != expected) throw new InvalidDataException();
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool QueryFullProcessImageName(SafeProcessHandle process, int flags, System.Text.StringBuilder name, ref int count);
    [DllImport("kernel32.dll")]
    private static extern SafeProcessHandle OpenProcess(uint access, bool inherit, int pid);

    internal static int CheckPeer(PipeStream pipe, bool helper)
    {
        int pid;
        if (!(helper ? GetNamedPipeServerProcessId(pipe.SafePipeHandle, out pid)
                    : GetNamedPipeClientProcessId(pipe.SafePipeHandle, out pid))) throw new UnauthorizedAccessException();
        using var process = Process.GetProcessById(pid);
        using var handle = OpenProcess(0x1000, false, pid);
        var path = new System.Text.StringBuilder(1024);
        int capacity = path.Capacity;
        if (process.SessionId != Process.GetCurrentProcess().SessionId ||
            !QueryFullProcessImageName(handle, 0, path, ref capacity) ||
            !string.Equals(path.ToString(), helper ? Launcher : Helper, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        Plain(path.ToString());
        return pid;
    }
}

// VIEW has one signed image. Refine+ also requires the signed inventory for its external data.
internal static class ViewPackage
{
    internal const string ViewRelease = "view-release-setup-2026.7.30";
    internal const long ViewSize = 1380713424;
    internal const string ViewHash = "4D8C8AF3DE67EFF00D1A3B362BA160942D5B01503983A6E42D320DEFCC26100A";
    private const string ViewRunHash = "0F53B2DEAE4F869ECD2AAE3790CA9B189BEE6638F7F2EC708D6951750BA0AE34";
    private const string ViewKey = @"Software\Uneekor\Software\VIEW";

    internal const string Version = "2026.7.30";
    internal const string Game = @"C:\Uneekor\VIEW";
    internal const string Image = "VIEW_Setup_2026.7.30.0.exe";
    internal static string Claim => Path.Combine(RefinePackage.Root, "view-2026.7.30.claim");

    internal static bool Ready()
    {
        RefinePackage.Plain(@"C:\Uneekor");
        // This specific setup removes its target directory and terminates capture processes.
        using var key = Registry.CurrentUser.OpenSubKey(ViewKey);
        if (key != null || Directory.EnumerateFileSystemEntries(@"C:\Uneekor", "VIEW").Any()) return false;
        foreach (var name in new[] { "VIEW", "SubVIEW", "SwingMx" })
        {
            var running = Process.GetProcessesByName(name);
            foreach (var process in running) process.Dispose();
            if (running.Length != 0) return false;
        }
        return true;
    }

    internal static bool Installed()
    {
        using var key = Registry.CurrentUser.OpenSubKey(ViewKey);
        if (key?.GetValue("Version") as string != Version ||
            key.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames) is not string path ||
            !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal) ||
            !string.Equals(path, Path.Combine(Game, "VIEW.exe"), StringComparison.OrdinalIgnoreCase)) return false;
        RefinePackage.Plain(path);
        using var image = File.OpenRead(path);
        var info = FileVersionInfo.GetVersionInfo(path);
        return info.ProductName == "Uneekor VIEW" && info.ProductVersion == Version &&
            Convert.ToHexString(SHA256.HashData(image)) == ViewRunHash;
    }
}

internal static class InstallerTrust
{
    // Keep the hash-checked file locked from verification through process exit.
    internal static void Verify(string path)
    {
        var subject = new FileSubject { Size = (uint)Marshal.SizeOf<FileSubject>(), Path = path };
        var file = Marshal.AllocHGlobal((int)subject.Size);
        try
        {
            Marshal.StructureToPtr(subject, file, false);
            var data = new TrustData {
                Size = (uint)Marshal.SizeOf<TrustData>(), Ui = 2, Revocation = 1, Type = 1, File = file
            };
            var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
            if (WinVerifyTrust(new IntPtr(-1), ref action, ref data) != 0)
                throw new InvalidDataException("installer_signature");
        }
        finally
        {
            Marshal.DestroyStructure<FileSubject>(file);
            Marshal.FreeHGlobal(file);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct FileSubject
    {
        public uint Size;
        public string Path;
        public IntPtr Handle, Subject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TrustData
    {
        public uint Size;
        public IntPtr Policy, Sip;
        public uint Ui, Revocation, Type;
        public IntPtr File;
        public uint StateAction;
        public IntPtr State, Url;
        public uint Flags, UiContext;
        public IntPtr SignatureSettings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(IntPtr window, ref Guid policy, ref TrustData data);
}
