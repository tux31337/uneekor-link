#nullable enable
using System;
using System.IO;
using System.IO.Pipes;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;

namespace UneekorLauncher.Link.GameUpdates;

// Only a signed release can elicit a body challenge. No paths, URLs or commands.
internal sealed record ReviewFiles(long InstallerBytes, long DataBytes, string InstallerHash, string DataHash)
{
    internal static bool Digest(string? value) =>
        value is { Length: 64 } && Array.TrueForAll(value.ToCharArray(), c => char.IsAsciiHexDigit(c) && !char.IsLower(c));

    internal bool Valid => InstallerBytes == 69864 && DataBytes == 7681818592 &&
        Digest(InstallerHash) && Digest(DataHash);
}

internal sealed record ReviewRequest(Guid Nonce, string Action, Guid Job, string Scope, string Release,
    ReviewFiles? Files);
internal sealed record ReviewReply(Guid Nonce, Guid Job, string Scope, string Reason);

internal static class GameDayReview
{
    internal const string Service = "UneekorGameInstaller";
    internal const string Pipe = Service + ".GameDay.v1";
    internal const string Release = "gameday-release-update-2026.11.9";
    internal const string SendInstaller = "send_installer";
    internal const string SendData = "send_data";
    internal const string End = "package_end";
    internal static readonly TimeSpan BodyLimit = TimeSpan.FromMinutes(10);
    internal const PipeAccessRights Access = PipeAccessRights.ReadData | PipeAccessRights.WriteData |
        PipeAccessRights.ReadAttributes | PipeAccessRights.Synchronize;

    internal static bool Decision(string? value) =>
        value is "publisher_missing" or "package_mismatch" or "installer_unsupported";

    private const int Limit = 2048;
    private static readonly JsonSerializerOptions Wire = new() {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        IgnoreReadOnlyProperties = true, MaxDepth = 4
    };

    internal static async Task<T> Read<T>(Stream stream, CancellationToken token)
    {
        var prefix = new byte[4];
        await stream.ReadExactlyAsync(prefix, token);
        int length = BitConverter.ToInt32(prefix);
        if (length is < 1 or > Limit) throw new InvalidDataException();
        var bytes = new byte[length];
        await stream.ReadExactlyAsync(bytes, token);
        return JsonSerializer.Deserialize<T>(bytes, Wire) ?? throw new InvalidDataException();
    }

    internal static async Task Write<T>(Stream stream, T value, CancellationToken token)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value, Wire);
        if (bytes.Length > Limit) throw new InvalidDataException();
        await stream.WriteAsync(BitConverter.GetBytes(bytes.Length), token);
        await stream.WriteAsync(bytes, token);
    }
}
