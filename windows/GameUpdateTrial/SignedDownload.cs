#if GAME_INSTALL_TRIAL
using System;
using System.IO;
using Link025;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

// The expected bytes come exclusively from the signed manifest, never from the HTTP responder.
internal sealed class SignedDownload(Package release)
{
    internal DownloadFile Image { get; } = new(release.ImageSize, $"\"probe-{release.Step}\"", release.ImageHash);
    internal DownloadFile Data { get; } = new(release.DataSize, $"\"payload-{release.Step}\"", release.DataHash);
    internal PackageDownload Receiver(int port, object? writeGate = null) => new(port, Image, Data, writeGate);

    internal void HandOff(string folder, Request files)
    {
        string image = Path.Combine(folder, "installer.part");
        string data = Path.Combine(folder, "data.part");
        if (release.Expired || files.Release != release || files.Grant != null || files.LookupOnly)
            throw new InvalidDataException("Invalid trial release");
        // Keep both copies stable through Authenticode, version, hash checks and the final read.
        using var exe = File.OpenRead(image);
        using var payload = File.OpenRead(data);
        release.VerifyCopy(image, data);
        var bytes = new byte[release.ImageSize];
        var content = new byte[release.DataSize];
        exe.ReadExactly(bytes);
        payload.ReadExactly(content);
        if (!release.Matches(bytes, content)) throw new InvalidDataException("Signed download changed");
        files.Exe = bytes;
        files.Data = content;
    }
}
#endif
