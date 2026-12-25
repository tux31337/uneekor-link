using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace Uneekor.GameUpdater;

// Non-elevated trial action. Only the embedded, inert NSIS control can run.
// A fixture key belongs to one loopback test and is never a product trust root.
internal static class Program
{
    private const string Release = "fixture-gameday-update-2026.11.9";
    private static readonly int Session = Process.GetCurrentProcess().SessionId;

    [DllImport("kernel32.dll")]
    private static extern int WTSGetActiveConsoleSessionId();

    private static byte[] Probe()
    {
        using var resource = typeof(Program).Assembly.GetManifestResourceStream("Control")!;
        var bytes = new byte[checked((int)resource.Length)];
        resource.ReadExactly(bytes);
        return bytes;
    }

    private static Guid Verify(Stream input, byte[] probe)
    {
        using var reader = new BinaryReader(input);
        var job = new Guid(reader.ReadBytes(16));
        using var identity = WindowsIdentity.GetCurrent();
        if (job == Guid.Empty || reader.ReadInt32() != Session || reader.ReadString() != identity.User!.Value)
            throw new InvalidDataException();
        var manifest = reader.ReadBytes(16384);
        var data = reader.ReadBytes(262144);
        if (manifest.Length != 16384 || data.Length != 262144 || input.ReadByte() != -1)
            throw new InvalidDataException();
        var key = Convert.FromBase64String(Environment.GetEnvironmentVariable("LINK_TEST_INSTALL_PUBLIC") ?? "");
        using var publisher = ECDsa.Create();
        publisher.ImportSubjectPublicKeyInfo(key, out int used);
        if (used != key.Length || publisher.KeySize != 256 ||
            !publisher.VerifyData(manifest.AsSpan(64), manifest.AsSpan(0, 64), HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) throw new InvalidDataException();
        using var parsed = JsonDocument.Parse(manifest.AsMemory(64));
        var fields = parsed.RootElement;
        string? expected = Environment.GetEnvironmentVariable("LINK_TEST_DRY_RUN") == "0"
            ? Environment.GetEnvironmentVariable("LINK_TEST_ADMIN_PROBE") : Convert.ToHexString(SHA256.HashData(probe));
        if (expected?.Length != 64 || fields.GetProperty("release").GetString() != Release ||
            fields.GetProperty("sha256").GetString() != Convert.ToHexString(SHA256.HashData(data)) ||
            fields.GetProperty("probe_sha256").GetString() != expected)
            throw new InvalidDataException();
        return job;
    }

    private static void Request(Guid job)
    {
        var session = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "session"));
        if (!Guid.TryParseExact(session, "N", out var id) || id == Guid.Empty) throw new InvalidDataException();
        using var pipe = new NamedPipeClientStream(".", "UneekorLink025Approval-" + id.ToString("N"),
            PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
        pipe.Connect(3000);
        pipe.Write(job.ToByteArray());
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(28));
        var bytes = new byte[16];
        pipe.ReadExactlyAsync(bytes, deadline.Token).AsTask().GetAwaiter().GetResult();
        if (new Guid(bytes) != job) throw new InvalidDataException();
        pipe.WriteByte(1);
    }

    private static int Run(Guid job, byte[] probe)
    {
        string root = Path.Combine(AppContext.BaseDirectory, job.ToString("D"));
        Directory.CreateDirectory(root);
        if (File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint)) return 3;
        // A crash after this durable claim must never turn a retry into another launch.
        using (var marker = File.Open(Path.Combine(root, "started"), FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            marker.Write(job.ToByteArray());
            marker.Flush(true);
        }
        // The scheduled probe is locked by the registrar in Program Files.
        // Never fall back to a local launch when the scheduler is unavailable.
        Request(job);
        if (Environment.GetEnvironmentVariable("LINK_TEST_DRY_RUN") == "0")
        {
            Console.WriteLine(job.ToString("D"));
            return 0;
        }
        string exe = Path.Combine(root, "Control.exe");
        string ini = Path.Combine(root, "expected.ini");
        using (var image = File.Open(exe, FileMode.CreateNew, FileAccess.Write, FileShare.None)) image.Write(probe);
        using (var context = File.Open(ini, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            context.Write(Encoding.Unicode.GetBytes($"\uFEFF[Trial]\r\nSession={Session}\r\nProfile={profile}\r\n"));
        }
        using var locked = File.Open(exe, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (!SHA256.HashData(locked).SequenceEqual(SHA256.HashData(probe))) return 4;
        using var child = Process.Start(new ProcessStartInfo(exe, "/S") {
            UseShellExecute = false, WorkingDirectory = root, CreateNoWindow = true
        }) ?? throw new InvalidOperationException();
        if (!child.WaitForExit(10000) || child.ExitCode != 0) return 5;
        Console.WriteLine(job.ToString("D"));
        return 0;
    }

    private static int Main(string[] args)
    {
        try
        {
            using var user = WindowsIdentity.GetCurrent();
            if (new WindowsPrincipal(user).IsInRole(WindowsBuiltInRole.Administrator) ||
                !Environment.Is64BitProcess || !Environment.UserInteractive ||
                Session <= 0 || Session != WTSGetActiveConsoleSessionId()) return 2;
            byte[] probe = Probe();
            if (args is ["--self-check"])
            {
                Console.WriteLine(Convert.ToHexString(SHA256.HashData(probe)));
                return 0;
            }
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            if (args.Length != 0 || directory.Name != "updater" ||
                directory.Parent?.Name.StartsWith("uneekor-link-smoke-", StringComparison.Ordinal) != true ||
                directory.Attributes.HasFlag(FileAttributes.ReparsePoint) ||
                Environment.GetEnvironmentVariable("LINK_TEST_REMOTE_UPDATER") != "1" ||
                Environment.GetEnvironmentVariable("LINK_TEST_DRY_RUN") is not ("0" or "1") ||
                !Console.IsInputRedirected) return 2;
            return Run(Verify(Console.OpenStandardInput(), probe), probe);
        }
        catch (Exception e)
        {
            Console.Error.WriteLine(e.GetType().Name);
            return 1;
        }
    }
}
