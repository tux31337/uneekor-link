#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace UneekorLauncher.Software.Updates;

internal sealed record Fingerprint(long Size, string Hash);
internal sealed record UpdateFile(string Relative, Fingerprint Expected);

// Pin the existing directory chain without delete sharing, including the
// staging area. An update may add files but never invent a new install tree.
internal sealed class UpdateFiles : IDisposable
{
    private const uint OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
    private const uint ReadAttributes = 0x80, Read = 0x80000000, Delete = 0x10000;
    private readonly Dictionary<string, SafeFileHandle> parents = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<FileStream> retained = new();
    private readonly byte[] buffer = new byte[1024 * 1024];
    private FileStream? exclusive;
    private string work = "";
    internal string[] Paths { get; private set; } = [];

    [StructLayout(LayoutKind.Explicit, Size = 52)]
    private struct FileInfoByHandle
    {
        [FieldOffset(0)] internal FileAttributes Attributes;
        [FieldOffset(28)] internal uint Volume;
        [FieldOffset(40)] internal uint Links;
        [FieldOffset(44)] internal uint High;
        [FieldOffset(48)] internal uint Low;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string name, uint access, FileShare share,
        IntPtr security, FileMode mode, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfoByHandle info);

    private static void Validate(SafeFileHandle file, bool directory)
    {
        if (!GetFileInformationByHandle(file, out var info) ||
            info.Attributes.HasFlag(FileAttributes.Directory) != directory ||
            info.Attributes.HasFlag(FileAttributes.ReparsePoint) ||
            (!directory && (info.Links != 1 || info.Attributes.HasFlag(FileAttributes.ReadOnly))))
            throw new InvalidDataException("Not a plain writable update path");
    }

    internal void Pin(string directory)
    {
        if (parents.ContainsKey(directory)) return;
        var handle = CreateFile(directory, ReadAttributes, FileShare.ReadWrite, IntPtr.Zero,
            FileMode.Open, OpenReparsePoint | BackupSemantics, IntPtr.Zero);
        if (handle.IsInvalid) throw new IOException("Missing or inaccessible update directory");
        parents.Add(directory, handle);
        Validate(handle, true);
    }

    internal string DirectoryId(string path)
    {
        Pin(path);
        if (!GetFileInformationByHandle(parents[path], out var info) || (info.High | info.Low) == 0)
            throw new InvalidDataException("No directory identity");
        return $"{info.Volume:X8}{info.High:X8}{info.Low:X8}";
    }

    private static void Segment(string part)
    {
        if (part.Length is 0 or > 255 || part.EndsWith('.') || !char.IsAsciiLetterOrDigit(part[0]) ||
            !Array.TrueForAll(part.ToCharArray(), c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-' or '.'))
            throw new InvalidDataException("Invalid update path");
        string stem = part.Split('.')[0].ToUpperInvariant();
        if (stem is "CON" or "AUX" or "PRN" or "NUL" ||
            (stem.Length == 4 && stem[..3] is "COM" or "LPT" && char.IsAsciiDigit(stem[3])))
            throw new InvalidDataException("Device name");
    }

    internal bool Open(string root, UpdateFile[] files, bool recoverOnly, bool setup = false)
    {
        if (root.Length <= 3 || !char.IsAsciiLetter(root[0]) || root[1..3] != @":\" ||
            root.AsSpan(2).Contains(':') || Path.GetFullPath(root) != root ||
            new DriveInfo(root[..3]).DriveType != DriveType.Fixed || files.Length is 0 or > 4096)
            throw new InvalidDataException("Invalid installation");
        string current = root[..3];
        foreach (string folder in root[3..].Split('\\'))
        {
            if (folder.Length == 0 || folder.EndsWith(' ') || folder.EndsWith('.'))
                throw new InvalidDataException();
            current = Path.Combine(current, folder);
            if (setup && current == root) Segment(folder);
            else Pin(current);
        }

        Paths = new string[files.Length];
        var unique = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 0; i < files.Length; i++)
        {
            var entry = files[i];
            if (!unique.Add(entry.Relative) || entry.Expected.Size < 0 || entry.Expected.Hash.Length != 64 ||
                !Array.TrueForAll(entry.Expected.Hash.ToCharArray(), char.IsAsciiHexDigit))
                throw new InvalidDataException("Invalid manifest");
            var parts = entry.Relative.Split('/');
            foreach (string part in parts) Segment(part);
            current = root;
            foreach (string part in parts[..^1])
            {
                current = Path.Combine(current, part);
                if (!setup) Pin(current);
            }
            Paths[i] = Path.Combine(current, parts[^1]);
        }

        work = setup ? Path.Combine(Path.GetDirectoryName(root)!, ".uneekor-setup-" + Path.GetFileName(root))
            : Path.Combine(root, ".uneekor-update");
        if (recoverOnly)
        {
            try { _ = File.GetAttributes(work); }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
        }
        else Directory.CreateDirectory(work);
        Pin(work);
        var handle = CreateFile(Work("lock"), Read, FileShare.None, IntPtr.Zero,
            FileMode.OpenOrCreate, OpenReparsePoint, IntPtr.Zero);
        if (handle.IsInvalid)
        {
            if (Marshal.GetLastWin32Error() == 32) throw new UpdateBlocked("update_in_progress");
            throw new UnauthorizedAccessException();
        }
        try
        {
            Validate(handle, false);
            exclusive = new FileStream(handle, FileAccess.Read);
        }
        catch { handle.Dispose(); throw; }
        return true;
    }

    internal bool HasOrphans()
    {
        foreach (string path in Directory.EnumerateFileSystemEntries(work, "*.part"))
            return true;
        return false;
    }

    internal string Work(string name) => Path.Combine(work, name);
    internal string Stage(int i) => Work($"new-{i}.part");
    internal string Backup(int i) => Work($"old-{i}.part");

    // Request DELETE as well as read access before changing any original.
    // A sharing violation or access denial is never evidence of a missing file.
    internal static FileStream? Existing(string path)
    {
        var handle = CreateFile(path, Read | Delete, FileShare.None, IntPtr.Zero, FileMode.Open,
            OpenReparsePoint | BackupSemantics, IntPtr.Zero);
        if (handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            if (error == 2) return null;
            if (error == 5) throw new UnauthorizedAccessException();
            if (error == 32) throw new UpdateBlocked("file_in_use");
            throw new IOException("Unable to open update file");
        }
        try
        {
            Validate(handle, false);
            return new FileStream(handle, FileAccess.Read, 128 * 1024);
        }
        catch { handle.Dispose(); throw; }
    }

    internal static FileStream Create(string path) =>
        new(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 128 * 1024, FileOptions.SequentialScan);

    internal Fingerprint? Measure(string path, CancellationToken token = default, string? backup = null, bool retain = false)
    {
        var stream = Existing(path);
        if (stream == null) return null;
        using var release = retain ? null : stream;
        if (retain) retained.Add(stream);
        using var copy = backup == null ? null : Create(backup);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        int count;
        while ((count = stream.Read(buffer)) != 0)
        {
            token.ThrowIfCancellationRequested();
            hash.AppendData(buffer, 0, count);
            copy?.Write(buffer, 0, count);
        }
        copy?.Flush(true);
        return new(stream.Length, Convert.ToHexString(hash.GetHashAndReset()));
    }

    internal static void Remove(string path)
    {
        using (var existing = Existing(path))
            if (existing == null) return;
        File.Delete(path);
    }

    public void Dispose()
    {
        foreach (var stream in retained) stream.Dispose();
        retained.Clear();
        exclusive?.Dispose();
        foreach (var handle in parents.Values) handle.Dispose();
        parents.Clear();
    }
}
