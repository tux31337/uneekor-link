#nullable enable
using System;
using System.IO;

namespace UneekorLauncher.Link.GameUpdates;

// For the standalone DEV launcher. Only a user-approved registration may put
// the pinned service beside WPF. The user profile is never the elevated host.
internal static class InstalledGameService
{
    internal static string Downloads => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Uneekor", "LinkGame025", "Downloads");

    private static string Image(string profile) =>
        Path.Combine(profile, "GameService", GameServicePin.Sha256, GameService.FileName);

    private static bool Selected() => AgentPipe.Enabled &&
        string.Equals(AgentPipe.Load().Launcher, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase);

    internal static bool Available() => Selected() &&
        (File.Exists(GameService.Receipt) || File.Exists(Image(Path.GetDirectoryName(AgentPipe.Config)!)));

    internal static string Prepare()
    {
        if (!Selected()) throw new UnauthorizedAccessException();
        return Stage(Path.GetDirectoryName(AgentPipe.Config)!, AppContext.BaseDirectory);
    }

    internal static string Stage(string profile, string launcherDirectory)
    {
        string source = Image(profile);
        if (GameService.Digest(source) != GameServicePin.Sha256) throw new InvalidDataException("service_image_changed");
        RefinePackage.Plain(launcherDirectory);
        string directory = Directory.CreateDirectory(Path.Combine(launcherDirectory, "GameService")).FullName;
        RefinePackage.Plain(directory);
        string target = Path.Combine(directory, GameService.FileName);
        if (!File.Exists(target))
        {
            string temp = Path.Combine(directory, Path.GetRandomFileName());
            File.Copy(source, temp, overwrite: false);
            try
            {
                if (GameService.Digest(temp) != GameServicePin.Sha256) throw new InvalidDataException("service_image_changed");
                File.Move(temp, target);
            }
            finally { File.Delete(temp); }
        }
        if (GameService.Digest(target) != GameServicePin.Sha256) throw new InvalidDataException("service_image_changed");
        return target;
    }
}
