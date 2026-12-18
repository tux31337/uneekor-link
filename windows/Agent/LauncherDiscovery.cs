#if SEOUL_RELEASE
using Microsoft.Win32;
using System.Diagnostics;
using System.IO;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Security;

namespace UneekorLauncher.Link;

internal sealed record LauncherChoice(string Exe, string Source, string? Version, bool? SupportsLink)
{
    internal string Folder => Path.GetDirectoryName(Exe)!;
}

internal static class LauncherDiscovery
{
    internal const string FileName = "UneekorLauncher.exe";
    private const string Key = @"Software\Uneekor\Software\Launcher";

    internal static bool LocalExe(string? path, string name, bool requireFile = true)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) ||
            path.StartsWith(@"\\") || path.StartsWith("//") ||
            !string.Equals(Path.GetFileName(path), name, StringComparison.OrdinalIgnoreCase)) return false;
        try
        {
            return new DriveInfo(path).DriveType is DriveType.Fixed or DriveType.Removable && (!requireFile || File.Exists(path));
        }
        catch (Exception e) when (Unavailable(e)) { return false; }
    }

    private static bool Unavailable(Exception e) => e is IOException or UnauthorizedAccessException or
        ArgumentException or SecurityException or NotSupportedException or System.ComponentModel.Win32Exception;

    // Only read metadata. Discovery must never run code from a candidate installation.
    private static bool? SupportsLink(string exe)
    {
        try
        {
            using var file = File.OpenRead(Path.ChangeExtension(exe, ".dll"));
            using var pe = new PEReader(file);
            if (!pe.HasMetadata) return null;
            var metadata = pe.GetMetadataReader();
            foreach (var handle in metadata.TypeDefinitions)
            {
                var type = metadata.GetTypeDefinition(handle);
                if (metadata.StringComparer.Equals(type.Name, "AgentPipe") &&
                    metadata.StringComparer.Equals(type.Namespace, "UneekorLauncher.Link")) return true;
            }
            return false;
        }
        catch (Exception e) when (Unavailable(e) || e is BadImageFormatException) { return null; }
    }

    internal static List<LauncherChoice> Find(string? previous) => Collect(Candidates(previous));

    internal static List<LauncherChoice> Collect(IEnumerable<(string? Path, string Source)> candidates)
    {
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var choices = new List<LauncherChoice>();
        foreach (var (path, source) in candidates)
        {
            if (!LocalExe(path, FileName)) continue;
            var exe = Path.GetFullPath(path!);
            if (!seen.Add(exe)) continue;
            string? version = null;
            try { version = FileVersionInfo.GetVersionInfo(exe).FileVersion; }
            catch (Exception e) when (Unavailable(e)) { }
            choices.Add(new(exe, source, version, SupportsLink(exe)));
        }
        return choices.OrderBy(choice => choice.SupportsLink switch { true => 0, null => 1, false => 2 }).ToList();
    }

    private static IEnumerable<(string?, string)> Candidates(string? previous)
    {
        yield return (previous, "기존 설정");
        using var current = Process.GetCurrentProcess();
        foreach (var process in Process.GetProcessesByName("UneekorLauncher"))
        {
            using (process)
            {
                string? path = null;
                try
                {
                    if (process.SessionId == current.SessionId) path = process.MainModule?.FileName;
                }
                catch (Exception e) when (Unavailable(e) || e is InvalidOperationException) { }
                yield return (path, "실행 중");
            }
        }
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            string? path = null;
            try
            {
                using var root = RegistryKey.OpenBaseKey(hive, view);
                using var key = root.OpenSubKey(Key);
                if (key?.GetValue("Path") is string folder) path = Path.Combine(folder.Trim().Trim('"'), FileName);
            }
            catch (Exception e) when (Unavailable(e)) { }
            yield return (path, "Windows 등록");
        }
        // Check known locations only, without walking drives or following network shares.
        foreach (var drive in DriveInfo.GetDrives())
            if (drive.DriveType == DriveType.Fixed)
                yield return (Path.Combine(drive.Name, "Uneekor", "Launcher", FileName), "기본 설치 위치");
        foreach (var location in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86,
                     Environment.SpecialFolder.LocalApplicationData })
            yield return (Path.Combine(Environment.GetFolderPath(location), "Uneekor", "Launcher", FileName), "기본 설치 위치");
        var here = AppContext.BaseDirectory;
        yield return (Path.Combine(here, FileName), "설치 파일 위치");
        yield return (Path.Combine(here, "Launcher", FileName), "설치 파일 위치");
        for (var dir = new DirectoryInfo(here); dir != null; dir = dir.Parent)
        {
            if (!dir.Name.Equals("uneekor-link", StringComparison.OrdinalIgnoreCase) || dir.Parent == null) continue;
            foreach (var build in new[] { "Debug", "Release" })
                yield return (Path.Combine(dir.Parent.FullName, "uneekor-launcher", "Build", build, FileName), build);
            break;
        }
    }
}
#endif
