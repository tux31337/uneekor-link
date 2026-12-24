#nullable enable
using System;
using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using Uneekor.GameInstaller;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Software.Updates;

// This decoder knows exactly one split NSIS build. Neither the caller nor the
// archive supplies the paths, offsets or sizes used to write staged files.
internal sealed class GameDayPayload
{
    internal sealed record Entry(string path, long offset, long size, string sha256);
    private const long Tail = 7681769950;
    private readonly Stream data;
    private readonly byte[] buffer = new byte[1024 * 1024];

    internal static Entry[] Inventory(bool setup = false)
    {
        using var manifest = typeof(GameDayPayload).Assembly.GetManifestResourceStream("GameDay20261109.json")
            ?? throw new InvalidDataException();
        var files = JsonSerializer.Deserialize<Entry[]>(manifest);
        if (files is not { Length: 40 } || files[0].offset != 7018 ||
            files.Select(x => x.path).Distinct(StringComparer.OrdinalIgnoreCase).Count() != files.Length)
            throw new InvalidDataException();
        // WriteUninstaller uses a separate, complete PE block after the game files.
        var removal = setup
            ? new Entry("Uninstall.exe", Tail, 67904, "C6AA76A5AA8FAA5E609A3E42318E9D2A9EDE3F0A088CDCC45D30EFC8F139599F")
            : new Entry("Uninstall.exe", Tail, 67344, "43427B9A0EE7913983660074FEDB367C3A7654B292BC8FAFEEF25A985335ED88");
        return [..files, removal];
    }

    private readonly Entry[] entries;
    private readonly long endOfPackage;
    private const long SetupLength = 7681818749;
    private GameDayPayload(Stream data, bool setup = false)
    {
        this.data = data;
        entries = Inventory(setup);
        endOfPackage = setup ? SetupLength : ReleaseReview.Update.DataBytes;
    }

    // Fixed observations from the existing Setup archive. Never substitute
    // this offline check for the missing publisher policy.
    internal static GameDayPayload InspectSetup(Stream image, Stream data, CancellationToken token)
    {
        var payload = new GameDayPayload(data, setup: true);
        image.Position = data.Position = 0;
        Verify(image, 70664, "0E63B6E8289077F0A2EF590E295206C3F12AC06D3DCB90947BEED0E7E057A494", payload.buffer, token);
        Verify(data, SetupLength, "653AF65919A3E39FA0C758C7A99C14E0EFBC0FE772C371292C030F29E23E0BAB", payload.buffer, token);
        return payload;
    }

    // Inspecting a local archive never grants permission to apply it.
    internal static GameDayPayload Inspect(Stream image, Stream data, CancellationToken token)
    {
        var expected = ReleaseReview.Update;
        var payload = new GameDayPayload(data);
        image.Position = data.Position = 0;
        Verify(image, expected.InstallerBytes, expected.InstallerHash, payload.buffer, token);
        Verify(data, expected.DataBytes, expected.DataHash, payload.buffer, token);
        return payload;
    }

    // The service already hashed both exclusive temporary copies. Preserve
    // its original 40-file in-memory review contract.
    internal static int InspectGameFiles(Stream data, CancellationToken token)
    {
        var payload = new GameDayPayload(data);
        for (int i = 0; i < payload.entries.Length - 1; ++i)
            payload.Extract(i, Stream.Null, token);
        return payload.entries.Length - 1;
    }

    internal void Extract(int index, Stream destination, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var file = entries[index];
        long end = index + 1 < entries.Length ? entries[index + 1].offset : endOfPackage;
        long compressed = end - file.offset - 8;
        if (file.offset < 7018 || end > data.Length || compressed <= 0 ||
            file.size is <= 0 or > 4294967296L || !ReviewFiles.Digest(file.sha256))
            throw new InvalidDataException();
        data.Position = file.offset;
        Span<byte> header = stackalloc byte[8];
        data.ReadExactly(header);
        if (BinaryPrimitives.ReadUInt64LittleEndian(header) != ((1UL << 63) | (ulong)compressed))
            throw new InvalidDataException();
        using var block = new Block(data, compressed);
        using var plain = new DeflateStream(block, CompressionMode.Decompress);
        Verify(plain, file.size, file.sha256, buffer, token, destination);
        if (data.Position != end) throw new InvalidDataException();
    }

    internal static void Verify(Stream source, long length, string expected, byte[] buffer,
        CancellationToken token, Stream? destination = null)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        while (true)
        {
            token.ThrowIfCancellationRequested();
            int count = source.Read(buffer);
            if (count == 0) break;
            if (count > length) throw new InvalidDataException();
            hash.AppendData(buffer, 0, count);
            destination?.Write(buffer, 0, count);
            length -= count;
        }
        if (length != 0 || Convert.ToHexString(hash.GetHashAndReset()) != expected)
            throw new InvalidDataException();
    }

    // Bound DeflateStream's read-ahead to one 64-bit NSIS block.
    private sealed class Block(Stream source, long remaining) : Stream
    {
        public override int Read(byte[] buffer, int offset, int count)
        {
            int read = source.Read(buffer, offset, (int)Math.Min(count, remaining));
            remaining -= read;
            return read;
        }

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
