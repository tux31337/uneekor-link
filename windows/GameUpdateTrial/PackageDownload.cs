#nullable enable
using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

internal sealed record DownloadFile(long Size, string ETag, string? Sha256)
{
    internal void Validate(bool observed = false)
    {
        if (Size <= 0 || !EntityTagHeaderValue.TryParse(ETag, out var tag) || tag.IsWeak ||
            tag.Tag == "*" || tag.Tag != ETag ||
            (!(observed && Sha256 == null) && (Sha256 is not { Length: 64 } ||
            !Array.TrueForAll(Sha256.ToCharArray(), char.IsAsciiHexDigit))))
            throw new InvalidDataException("Missing file identity");
    }
}

// Sources are fixed by the build or resolved locally by the signed-in launcher.
internal sealed class PackageDownload
{
    private readonly object commit;
    private readonly DownloadFile installer;
    private readonly DownloadFile? data;
    private readonly bool observed;
    private readonly Uri imageUri, dataUri;

    internal PackageDownload(int port, DownloadFile installer, DownloadFile data, object? writeGate = null)
        : this(new Uri($"http://127.0.0.1:{port}/installer"), new Uri($"http://127.0.0.1:{port}/data"),
            installer, data, writeGate) { }

    private PackageDownload(Uri imageUri, Uri dataUri, DownloadFile installer, DownloadFile? data, object? writeGate, bool observed = false)
    {
        this.observed = observed;
        this.imageUri = imageUri;
        this.dataUri = dataUri;
        this.installer = installer;
        this.data = data;
        commit = writeGate ?? new();
    }

    // Observed bytes identify the reviewed payload for download only. They cannot
    // authorize installation in place of a publisher-signed manifest.
    internal const string GameDayUrl = "https://download.uneekor.com/dist/Uneekor/Gameday/GameDay_Update_2026.11.9.0.exe";
    internal static readonly UpdateRelease LegacyTarget = new("gameday-release-update-2026.11.9", "", "2026.11.9", 69864, GameDayTotal - 69864);
    internal const long GameDayTotal = 69864L + 7681818592L;
    internal static PackageDownload GameDay(object gate) => new(new Uri(GameDayUrl),
        new Uri(GameDayUrl[..^4] + ".nsisbin"),
        new(69864, "\"fbccf14bc65729504eb6c8edab1f4833\"", "9834A79637C0A9E9D45EE492AB3EF2FFA62D012DFFD87965C0C31CEDFF00AD39"),
        new(7681818592, "\"059987b8f918f1529b24ddb323ab6998-147\"", "04E0B9EFA1B75552ED8A9B19CA6BA36E3A2BF55E980FFAA61E8E8C5229A827F7"), gate);
    private static readonly HttpClient Client = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false, UseProxy = false, UseCookies = false
    }) { Timeout = TimeSpan.FromSeconds(10) };

    internal static PackageDownload ForPlan(StagingPlan plan, object gate)
    {
        if (!Allowed(plan.Image) || (plan.Payload != null && !Allowed(plan.Payload)) ||
            (plan.Payload == null) != (plan.Data == null)) throw new InvalidDataException();
        if (plan.Id == LegacyTarget.Id)
        {
            if (plan.Image.AbsoluteUri != GameDayUrl) throw new InvalidDataException();
            return GameDay(gate);
        }
        return new(plan.Image, plan.Payload ?? plan.Image, plan.Installer, plan.Data, gate, observed: true);
    }

    internal static bool Allowed(Uri uri) => uri.IsAbsoluteUri && uri.Scheme == "https" && uri.IsDefaultPort &&
        uri.Host == "download.uneekor.com" && uri.UserInfo == "" && uri.Fragment == "" && uri.Query == "" &&
        uri.AbsolutePath.StartsWith("/dist/", StringComparison.Ordinal) &&
        (uri.AbsolutePath.EndsWith(".exe", StringComparison.Ordinal) ||
         uri.AbsolutePath.EndsWith(".nsisbin", StringComparison.Ordinal));

    internal static async Task<DownloadFile> Describe(Uri uri, CancellationToken token)
    {
        if (!Allowed(uri)) throw new InvalidDataException();
        using var request = new HttpRequestMessage(HttpMethod.Head, uri);
        using var response = await Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentLength is not long length ||
            response.Headers.ETag is not { IsWeak: false } tag || response.Content.Headers.ContentEncoding.Count != 0)
            throw new InvalidDataException();
        var file = new DownloadFile(length, tag.ToString(), null);
        file.Validate(observed: true);
        return file;
    }

    private sealed class Part : IDisposable
    {
        private readonly FileStream file;
        private readonly IncrementalHash digest;
        internal long Length { get; private set; }
        internal string Hash => Convert.ToHexString(digest.GetCurrentHash());

        internal Part(string path, bool resume)
        {
            if (resume && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException("Unexpected file link");
            file = File.Open(path, resume ? FileMode.Open : FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
            digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        }

        internal async Task Inspect(byte[] buffer, long prefix, long size, int maxTail, CancellationToken token)
        {
            // Power loss may leave one uncommitted chunk. Never hash it as a
            // verified prefix or send its end as the next HTTP Range offset.
            if (prefix < 0 || file.Length < prefix || file.Length > size || file.Length - prefix > maxTail)
                throw new InvalidDataException("Unexpected partial length");
            while (Length < prefix)
            {
                int count = await file.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, prefix - Length)), token);
                if (count == 0) throw new InvalidDataException("Truncated prefix");
                digest.AppendData(buffer, 0, count);
                Length += count;
            }
        }

        internal void Append(byte[] buffer, int count)
        {
            file.Write(buffer, 0, count);
            digest.AppendData(buffer, 0, count);
            Length += count;
        }

        internal void Flush() => file.Flush(true);

        internal Stream Rewind()
        {
            file.Position = 0;
            return file;
        }

        internal async Task Verify(DownloadFile expected, CancellationToken token)
        {
            file.Position = 0;
            string actual = Convert.ToHexString(await SHA256.HashDataAsync(file, token));
            if (Length != expected.Size || file.Length != expected.Size ||
                !actual.Equals(expected.Sha256 ?? Hash, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Package hash mismatch");
        }

        public void Dispose()
        {
            digest.Dispose();
            file.Dispose();
        }
    }

    private static async Task<HttpResponseMessage> OpenRange(HttpClient? transport, Uri uri, DownloadFile expected,
        long offset, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Range = new RangeHeaderValue(offset, expected.Size - 1);
        request.Headers.IfRange = new RangeConditionHeaderValue(new EntityTagHeaderValue(expected.ETag));
        return await (transport ?? Client).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
    }

#if LINK_GAME_SERVICE
    internal static async Task<byte[]> ReadSmallRange(HttpClient? transport, Uri uri, DownloadFile expected,
        long offset, string digest, CancellationToken token)
    {
        expected.Validate(observed: true);
        long length = expected.Size - offset;
        if (!Allowed(uri) || offset < 0 || length is <= 0 or > 512 * 1024) throw new InvalidDataException();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        using var response = await OpenRange(transport, uri, expected, offset, deadline.Token);
        ValidateRange(response, expected, offset);
        using var input = await response.Content.ReadAsStreamAsync(deadline.Token);
        var bytes = new byte[(int)length];
        await input.ReadExactlyAsync(bytes, deadline.Token);
        if (Convert.ToHexString(SHA256.HashData(bytes)) != digest) throw new InvalidDataException("Incorrect Setup range");
        return bytes;
    }
#endif

    internal static void ValidateRange(HttpResponseMessage response, DownloadFile expected, long offset)
    {
        var headers = response.Content.Headers;
        var range = headers.ContentRange;
        if (offset < 0 || offset >= expected.Size || response.StatusCode != HttpStatusCode.PartialContent ||
            response.Headers.ETag?.ToString() != expected.ETag || range?.Unit != "bytes" ||
            range.From != offset || range.To != expected.Size - 1 || range.Length != expected.Size ||
            headers.ContentLength != expected.Size - offset || headers.ContentEncoding.Count != 0 ||
            response.Headers.TransferEncoding.Count != 0)
            throw new InvalidDataException("Unexpected download range or revision");
    }

    internal const int CheckpointBytes = 4 * 1024 * 1024;

    // The legacy GameDay update uses the built-in file descriptors, including
    // their hashes, even if the catalog returned only lengths and ETags.
    internal string Binding(UpdateKey key) => DownloadCheckpoint.Bind(key, installer, data);

    internal bool Complete(DownloadCheckpoint receipt)
    {
        installer.Validate(observed);
        data?.Validate(observed);
        static bool Matches(DownloadFile file, long size, string hash) => size == file.Size &&
            hash is { Length: 64 } && Array.TrueForAll(hash.ToCharArray(), char.IsAsciiHexDigit) &&
            (file.Sha256 == null || hash.Equals(file.Sha256, StringComparison.OrdinalIgnoreCase));
        return Matches(installer, receipt.InstallerBytes, receipt.InstallerHash) &&
            (data == null ? receipt.DataBytes == 0 && receipt.DataHash == "" :
                Matches(data, receipt.DataBytes, receipt.DataHash));
    }

    internal sealed record LocalPrefix(string Path, long SourceSize, long Bytes, string Sha256);

    internal async Task<DownloadCheckpoint> ReceiveAsync(string root, UpdateKey key, Action<long, long> progress, CancellationToken token,
        Action<DownloadCheckpoint>? persisted = null, bool inspectOnly = false, bool durable = false,
        HttpClient? transport = null,
        Func<DownloadCheckpoint, Stream, Stream, Task>? verified = null, LocalPrefix? prefix = null)
    {
        // A pause can arrive before the first read. For a durable transfer, prepare
        // the empty prefix as well so that it can be reopened at byte zero.
        if (persisted == null) token.ThrowIfCancellationRequested();
        installer.Validate(observed);
        data?.Validate(observed);
        long dataSize = data?.Size ?? 0;
        if (observed && verified != null) throw new InvalidDataException("Staging only");
        if (string.IsNullOrWhiteSpace(key.JobId) || string.IsNullOrWhiteSpace(key.ReleaseId) ||
            installer.Size > long.MaxValue - dataSize || imageUri.Port < 1 ||
            File.GetAttributes(root).HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("Invalid transfer");

        string binding = Binding(key);
        var saved = DownloadCheckpoint.Read(root);
        if ((inspectOnly && saved == null) || (saved != null && saved.Binding != binding))
            throw new InvalidDataException("Transfer belongs to another job or release");
        string imagePath = Path.Combine(root, "installer.part");
        string dataPath = Path.Combine(root, "data.part");
        if (File.Exists(imagePath) != (saved != null) || File.Exists(dataPath) != (saved != null && data != null))
            throw new InvalidDataException("Incomplete transfer cache");
        using var image = new Part(imagePath, saved != null);
        using var payload = data == null ? null : new Part(dataPath, saved != null);
        long DataLength() => payload?.Length ?? 0;
        DownloadCheckpoint Snapshot() => new(binding, image.Length, DataLength(), image.Hash, payload?.Hash ?? "");
        var buffer = new byte[64 * 1024];
        if (saved != null)
        {
            if (saved.InstallerBytes != installer.Size && saved.DataBytes != 0)
                throw new InvalidDataException("Unexpected partial lengths");
            int tail = durable ? CheckpointBytes + buffer.Length : 0;
            await image.Inspect(buffer, saved.InstallerBytes, installer.Size, tail, token);
            if (payload != null) await payload.Inspect(buffer, saved.DataBytes, dataSize, tail, token);
            if (Snapshot() != saved || (image.Length == installer.Size && installer.Sha256 != null &&
                !image.Hash.Equals(installer.Sha256, StringComparison.OrdinalIgnoreCase)) ||
                (data?.Sha256 != null && DataLength() == dataSize && !payload!.Hash.Equals(data.Sha256, StringComparison.OrdinalIgnoreCase)))
                throw new InvalidDataException("Partial file changed");
            lock (commit)
            {
                token.ThrowIfCancellationRequested();
                progress(image.Length, DataLength());
            }
            persisted?.Invoke(saved);
        }
        else if (persisted != null || durable) Save();
        if (inspectOnly) return saved!;

        async Task Receive(Part part, DownloadFile expected, Uri uri)
        {
            token.ThrowIfCancellationRequested();
            long start = part.Length;
            if (start == expected.Size) return;
            using var response = await OpenRange(transport, uri, expected, start, token);
            ValidateRange(response, expected, start);
            using var stream = await response.Content.ReadAsStreamAsync(token);
            await Append(part, stream, expected.Size);
        }

        async Task Append(Part part, Stream stream, long end, bool bounded = false)
        {
            using var idle = CancellationTokenSource.CreateLinkedTokenSource(token);
            while (part.Length < end)
            {
                idle.CancelAfter(TimeSpan.FromSeconds(10));
                int size = bounded ? (int)Math.Min(buffer.Length, end - part.Length) : buffer.Length;
                int count = await stream.ReadAsync(buffer.AsMemory(0, size), idle.Token);
                if (count == 0) throw new EndOfStreamException();
                if (count > end - part.Length) throw new InvalidDataException("Excess data");
                // A pause must see either the previous count or the entire new chunk.
                // Network reads, durable flushes and the permission check stay outside.
                lock (commit)
                {
                    token.ThrowIfCancellationRequested();
                    part.Append(buffer, count);
                    if (!durable) progress(image.Length, DataLength());
                }
                if (durable)
                {
                    if (part.Length == end ||
                        image.Length + DataLength() - saved!.InstallerBytes - saved.DataBytes >= CheckpointBytes)
                        Save();
                }
                else if (persisted != null && image.Length + DataLength() < installer.Size + dataSize) Save();
            }
        }

        void Save()
        {
            var current = Snapshot();
            if (current == saved) return;
            image.Flush();
            payload?.Flush();
            current.Save(root);
            saved = current;
            if (durable)
            {
                lock (commit)
                    if (!token.IsCancellationRequested) progress(image.Length, DataLength());
            }
            persisted?.Invoke(current);
        }

        try
        {
            await Receive(image, installer, imageUri);
            if (prefix != null && payload != null && payload.Length < prefix.Bytes)
            {
                if (prefix.Bytes <= 0 || prefix.Bytes >= dataSize || prefix.Bytes > prefix.SourceSize ||
                    File.GetAttributes(prefix.Path).HasFlag(FileAttributes.ReparsePoint))
                    throw new InvalidDataException("Invalid payload prefix");
                using var input = File.Open(prefix.Path, FileMode.Open, FileAccess.Read, FileShare.Read);
                if (input.Length != prefix.SourceSize) throw new InvalidDataException("Changed prefix source");
                input.Position = payload.Length;
                await Append(payload, input, prefix.Bytes, bounded: true);
                if (!string.Equals(payload.Hash, prefix.Sha256, StringComparison.Ordinal))
                    throw new InvalidDataException("Payload prefix mismatch");
            }
            if (data != null) await Receive(payload!, data, dataUri);
            // Re-read both complete files while still holding the exclusive handles.
            await image.Verify(installer, token);
            if (data != null) await payload!.Verify(data, token);
            token.ThrowIfCancellationRequested();
        }
        catch (Exception error) when (error is OperationCanceledException or HttpRequestException or IOException)
        {
            // Save a resumable prefix on pause or a broken connection. An abrupt
            // process exit without a matching record must never guess the offset.
            if (!durable || !token.IsCancellationRequested) Save();
            throw;
        }
        Save();
        // Do not reopen cache paths between verification and the pipe transfer.
        // Both handles remain exclusive until the reviewer returns.
        if (verified != null) await verified(saved!, image.Rewind(), payload!.Rewind());
        return saved!;
    }
}
