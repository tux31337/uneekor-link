#nullable disable
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;

namespace Link025
{
    // Only the two fixture builds signed alongside this exact service are accepted.
    internal sealed class Package
    {
        internal readonly int Step;
        internal readonly string Digest;
        internal readonly string Version;
        internal string Previous => fields[3];
        internal int ImageSize => int.Parse(fields[7], CultureInfo.InvariantCulture);
        internal string ImageHash => fields[8];
        internal int DataSize => int.Parse(fields[9], CultureInfo.InvariantCulture);
        internal string DataHash => fields[10];
        private readonly string[] fields;
        private readonly long expires;

        internal static long Now => DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        internal static string Hash(byte[] bytes)
        {
            using var hash = SHA256.Create();
            return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "");
        }

        private static byte[] Resource(string name)
        {
            using var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            using var buffer = new MemoryStream();
            stream.CopyTo(buffer);
            return buffer.ToArray();
        }

        internal Package(int step)
        {
            if (step != 1 && step != 2) throw new InvalidDataException();
            Step = step;
            Version = $"1.{step}.0";
            byte[] body = Resource("release" + step);
            using var publisher = new X509Certificate2(Resource("publisher"));
            using var key = publisher.GetRSAPublicKey();
            if (!key.VerifyData(body, Resource("signature" + step), HashAlgorithmName.SHA256,
                    RSASignaturePadding.Pkcs1)) throw new InvalidDataException("release_signature");
            Digest = Hash(body);
            string manifest = Encoding.ASCII.GetString(body);
            fields = manifest.Split('|');
            if (fields.Length != 11 || !manifest.StartsWith(
                $"Link025|trial|update|1.{step - 1}.0|{Version}|fixture-v1|", StringComparison.Ordinal))
                throw new InvalidDataException("unsupported_release");
            expires = long.Parse(fields[6], CultureInfo.InvariantCulture);
        }

        internal bool Expired => Now >= expires;
        internal bool Matches(byte[] exe, byte[] data) => Matches(exe, data, out _);

        private bool Matches(byte[] exe, byte[] data, out string dataHash)
        {
            dataHash = null;
            if (exe.Length != ImageSize || data.Length != DataSize || Hash(exe) != ImageHash) return false;
            dataHash = Hash(data);
            return dataHash == DataHash;
        }

        internal bool MatchesFiles(string path, string data, out string dataHash)
        {
            dataHash = null;
            return new FileInfo(path).Length == ImageSize && new FileInfo(data).Length == DataSize &&
                Matches(File.ReadAllBytes(path), File.ReadAllBytes(data), out dataHash);
        }

        internal void VerifyCopy(string path, string data)
        {
            if (!MatchesFiles(path, data, out _) ||
                FileVersionInfo.GetVersionInfo(path).FileVersion != Version + ".0")
                throw new InvalidDataException("staged_files");
            CheckSigner(path);
        }

        internal static void VerifyKit(string service)
        {
            VerifyService(service);
            foreach (int step in new[] { 1, 2 })
            {
                var release = new Package(step);
                if (release.Expired) throw new InvalidDataException("release_expired");
                string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "probe" + step);
                release.VerifyCopy(file + ".exe", file + ".dat");
            }
        }

        internal static void VerifyService(string path)
        {
            string signature = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Trial.sig");
            using var publisher = new X509Certificate2(Resource("publisher"));
            using var key = publisher.GetRSAPublicKey();
            if (!key.VerifyData(File.ReadAllBytes(path), File.ReadAllBytes(signature),
                HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                throw new InvalidDataException("service_signature");
            CheckSigner(path);
        }

        private static void CheckSigner(string path)
        {
            using var actual = new X509Certificate2(X509Certificate.CreateFromSignedFile(path));
            if (Hash(actual.RawData) != Hash(Resource("publisher")) ||
                DateTime.Now < actual.NotBefore || DateTime.Now >= actual.NotAfter)
                throw new InvalidDataException("signer");

            // This private fixture certificate must remain untrusted system-wide. The pinned
            // key and the separate signed full-file hashes above establish trial-only trust.
            var subject = new FileSubject { Size = (uint)Marshal.SizeOf<FileSubject>(), Path = path };
            IntPtr file = Marshal.AllocHGlobal((int)subject.Size);
            try
            {
                Marshal.StructureToPtr(subject, file, false);
                var data = new TrustData {
                    Size = (uint)Marshal.SizeOf<TrustData>(), Ui = 2, Type = 1, File = file,
                    Flags = 0x1000 // WTD_CACHE_ONLY_URL_RETRIEVAL
                };
                var action = new Guid("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");
                const int UntrustedRoot = unchecked((int)0x800B0109);
                int status = WinVerifyTrust(new IntPtr(-1), ref action, ref data);
                if (status != UntrustedRoot) throw new InvalidDataException($"trust_status_{status:X8}");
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

    internal sealed record FixtureResult(int ExitCode, string Image, string Product, string Applied, string DataHash);

    // The test issuer stands in for the server. Only its public key reaches the service.
    internal sealed class Request
    {
        internal Package Release;
        internal Guid Job;
        internal long Expires;
        internal byte[] Grant, Exe, Data;
        internal bool LookupOnly { get; private set; }

        private byte[] Body(Registration pc)
        {
            string purpose = LookupOnly ? "025-result" : "025";
            return Encoding.ASCII.GetBytes(FormattableString.Invariant(
                $"{purpose}|{pc.Id:N}|{pc.User}|{pc.Session}|{Job:N}|{Release.Digest}|{Expires}"));
        }

        internal static Request Load(Package release, Guid job)
        {
            var request = new Request { Job = job, Release = release };
            request.ReadFiles();
            return request;
        }

        internal void ReadFiles(Action<int, int> progress = null)
        {
            if (LookupOnly || Grant != null || Exe != null || Data != null) throw new InvalidOperationException();
            string prefix = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "probe" + Release.Step);
            Exe = ReadFixture(prefix + ".exe", Release.ImageSize, count => progress?.Invoke(count, 0));
            Data = ReadFixture(prefix + ".dat", Release.DataSize, count => progress?.Invoke(Exe.Length, count));
        }

        private static byte[] ReadFixture(string path, int expected, Action<int> received)
        {
            using var file = File.OpenRead(path);
            if (file.Length != expected) throw new InvalidDataException("fixture_length");
            var bytes = new byte[expected];
            for (int offset = 0; offset < expected;)
            {
                int count = file.Read(bytes, offset, Math.Min(2048, expected - offset));
                if (count == 0) throw new EndOfStreamException();
                offset += count;
                received(offset);
            }
            return bytes;
        }

        internal static Request Issue(Registration pc, ECDsaCng issuer, int step, Guid job, int seconds = 15)
        {
            var request = Load(new Package(step), job);
            request.Permit(pc, issuer, seconds);
            return request;
        }

        internal void Permit(Registration pc, ECDsaCng issuer, int seconds = 15)
        {
            if (LookupOnly || Grant != null) throw new InvalidOperationException();
            Expires = Package.Now + seconds;
            Grant = issuer.SignData(Body(pc), HashAlgorithmName.SHA256);
        }

        // This is the only message the launcher may persist. Its signature cannot start a job.
        internal Request ResultQuery(Registration pc, ECDsaCng issuer)
        {
            var query = new Request { LookupOnly = true, Job = Job, Release = Release };
            query.Grant = issuer.SignData(query.Body(pc), HashAlgorithmName.SHA256);
            return query;
        }

        internal FixtureResult ReadResult(string reply)
        {
            string[] fields = reply.Split('|');
            if (!LookupOnly || fields.Length != 8 || fields[0] != "result" || fields[1] != Job.ToString("N") ||
                fields[2] != Release.Digest || fields[3] != "0" || fields[4] != Release.Version + ".0" ||
                fields[5] != "Link025" || fields[6] != Release.Version || fields[7] != Release.DataHash) return null;
            return new FixtureResult(0, fields[4].Substring(0, fields[4].Length - 2), fields[5], fields[6], fields[7]);
        }

        internal bool Authorized(Registration pc)
        {
            using var key = CngKey.Import(pc.PublicKey, CngKeyBlobFormat.EccPublicBlob);
            using var issuer = new ECDsaCng(key);
            return Job != Guid.Empty && Grant.Length == 64 &&
                issuer.VerifyData(Body(pc), Grant, HashAlgorithmName.SHA256);
        }

        internal bool Expired
        {
            get
            {
                long now = Package.Now;
                return Expires <= now || Expires > now + 15 || Release.Expired;
            }
        }

        internal byte[] Encode()
        {
            using var bytes = new MemoryStream();
            using var writer = new BinaryWriter(bytes);
            if (LookupOnly) writer.Write((byte)0);
            writer.Write((byte)Release.Step);
            writer.Write(Job.ToByteArray());
            if (LookupOnly)
            {
                writer.Write(Grant);
                return bytes.ToArray();
            }
            writer.Write(Expires);
            writer.Write(Grant);
            writer.Write(Exe.Length);
            writer.Write(Exe);
            writer.Write(Data.Length);
            writer.Write(Data);
            return bytes.ToArray();
        }

        internal static Request Decode(byte[] bytes)
        {
            using var reader = new BinaryReader(new MemoryStream(bytes));
            if (bytes.Length > 0 && bytes[0] == 0)
            {
                if (bytes.Length != 2 + 16 + 64) throw new InvalidDataException();
                reader.ReadByte();
                return new Request {
                    LookupOnly = true, Release = new Package(reader.ReadByte()),
                    Job = new Guid(reader.ReadBytes(16)), Grant = reader.ReadBytes(64)
                };
            }
            // Step, job, expiry, grant and two length-prefixed non-empty files.
            // In particular, a partial Guid would otherwise terminate the listener.
            const int minimum = 1 + 16 + 8 + 64 + 2 * (4 + 1);
            if (bytes.Length < minimum) throw new InvalidDataException();
            var request = new Request {
                Release = new Package(reader.ReadByte()), Job = new Guid(reader.ReadBytes(16)),
                Expires = reader.ReadInt64(), Grant = reader.ReadBytes(64),
                Exe = ReadFile(reader, 32768), Data = ReadFile(reader, 256)
            };
            if (reader.BaseStream.Position != bytes.Length) throw new InvalidDataException();
            return request;
        }

        private static byte[] ReadFile(BinaryReader reader, int max)
        {
            if (reader.BaseStream.Length - reader.BaseStream.Position < sizeof(int))
                throw new InvalidDataException();
            int size = reader.ReadInt32();
            if (size < 1 || size > max) throw new InvalidDataException();
            byte[] bytes = reader.ReadBytes(size);
            if (bytes.Length != size) throw new InvalidDataException();
            return bytes;
        }
    }
}
