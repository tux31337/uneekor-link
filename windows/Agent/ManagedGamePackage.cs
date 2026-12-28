#if MANAGED_GAME_INSTALL
using System.IO;
using System.Security.Cryptography;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Link;

// A managed Agent can be rolled back while a different launcher still pins the old service.
// Retain images by digest. Never register or launch a service from the Agent profile.
internal static class ManagedGamePackage
{
    private const string FileName = "UneekorGameService.exe";

    private static Stream Resource() =>
        typeof(ManagedGamePackage).Assembly.GetManifestResourceStream(FileName) ?? throw new InvalidDataException();

    private static void Verify(Stream source)
    {
        if (Convert.ToHexString(SHA256.HashData(source)) != GameServicePin.Sha256)
            throw new InvalidDataException("Unexpected game installation service");
    }

    internal static void Verify()
    {
        using var source = Resource();
        Verify(source);
    }

    private static void Plain(string path)
    {
        if ((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("Unexpected game service path");
    }

    internal static void Stage(string profile)
    {
        Plain(profile);
        var root = Directory.CreateDirectory(Path.Combine(profile, "GameService"));
        Plain(root.FullName);
        var directory = root.CreateSubdirectory(GameServicePin.Sha256).FullName;
        Plain(directory);
        var image = Path.Combine(directory, FileName);
        if (!File.Exists(image))
        {
            var temp = Path.Combine(directory, Path.GetRandomFileName());
            using var source = Resource();
            var output = new FileStream(temp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None);
            try
            {
                using (output)
                {
                    source.CopyTo(output);
                    output.Flush(true);
                    output.Position = 0;
                    Verify(output);
                }
                File.Move(temp, image);
            }
            finally { File.Delete(temp); }
        }
        Plain(image);
        using var file = File.OpenRead(image);
        Verify(file);
    }
}
#endif
