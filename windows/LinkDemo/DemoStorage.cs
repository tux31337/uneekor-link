using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;
using UneekorLauncher.Link.GameUpdates;

namespace UneekorLauncher.Link;

internal static class DemoStorage
{
    private const long GiB = 1024L * 1024 * 1024;

    [StructLayout(LayoutKind.Sequential)]
    private struct StandardInfo
    {
        public long Allocated, Length;
        public uint Links;
        public byte DeletePending, Directory;
    }

    [DllImport("kernel32.dll")]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind,
        out StandardInfo information, int size);

    internal static void CheckTree(string directory)
    {
        foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos())
        {
            if (entry.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new InvalidDataException("game_link");
            if (entry is DirectoryInfo child) CheckTree(child.FullName);
        }
    }

    // Only the reviewed in-place 2.4.2 -> 2.4.3 pair may count space already
    // allocated to the same large target files, never a cache or backup.
    internal static long Required(bool view, string layout)
    {
        if (view) return ViewPackage.ViewSize + 4 * GiB;
        using var input = File.OpenRead(layout);
        return Required(view, input);
    }

    internal static long Required(bool view, Stream layout)
    {
        if (view) return ViewPackage.ViewSize + 4 * GiB;
        var files = JsonSerializer.Deserialize<Dictionary<string, long>>(layout)!;
        long reuse = 0;
        foreach (var (relative, size) in files)
        {
            if (Path.IsPathRooted(relative) || relative.Split('\\', '/').Contains("..") || size <= 0)
                throw new InvalidDataException();
            string file = Path.Combine(RefinePackage.Game, relative);
            if (!File.Exists(file)) continue;
            RefinePackage.Plain(file);
            using var stream = File.OpenRead(file);
            if (GetFileInformationByHandleEx(stream.SafeFileHandle, 1, out var info, Marshal.SizeOf<StandardInfo>()) &&
                info.Links == 1 && info.DeletePending == 0)
                reuse = checked(reuse + Math.Min(size, Math.Min(info.Length, info.Allocated)));
        }
#if LINK_GAME_SERVICE
        // The 2.4.3 reference tree totals 19,110,024,317 B. Credit only single-link,
        // allocated files matching its embedded layout. Reserve the entire staging
        // pair and another 2 GiB (larger than any one overwritten file).
        const long installed = 19_110_024_317;
        return RefinePackage.ImageSize + RefinePackage.DataSize + installed - Math.Min(reuse, 17 * GiB) + 2 * GiB;
#else
        return RefinePackage.ImageSize + RefinePackage.DataSize + 20 * GiB - Math.Min(reuse, 14 * GiB) + 2 * GiB;
#endif
    }
}
