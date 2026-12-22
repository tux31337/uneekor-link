#nullable enable
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;

namespace UneekorLauncher.Software.Updates;

internal interface ISetupProduct : IInstallProduct
{
    void CheckEmpty();
    void Register(Guid job, Version version, Action checkpoint);
    void Rollback(Guid job, Version version);
    void Commit(Guid job);
}

internal sealed partial class UpdateTransaction
{
    private static bool Exists(string path)
    {
        try { _ = File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    private static void Empty(ISetupProduct setup)
    {
        if (Exists(setup.Root)) throw new UpdateBlocked("already_installed");
        setup.CheckEmpty();
    }

    private string TreePath(Guid job) => disk.Work(job.ToString("N") + ".part");

    private UpdateOutcome ApplySetup(ISetupProduct setup, Guid job, string origin,
        Action<int, Stream, CancellationToken> extract, Func<bool> authorize, CancellationToken token)
    {
        Empty(setup);
        long required = checked(plan.Files.Sum(file => file.Expected.Size) + 256L * 1024 * 1024);
        if (new DriveInfo(setup.Root[..3]).AvailableFreeSpace < required) throw new UpdateBlocked("disk_full");
        var state = new Record(job, origin, [Target]);
        Save(Pending, state);
        try
        {
            for (int i = 0; i < plan.Files.Length; ++i)
            {
                Check(token);
                using (var output = UpdateFiles.Create(disk.Stage(i)))
                {
                    extract(i, output, token);
                    output.Flush(true);
                }
                Require(disk.Measure(disk.Stage(i), token) == plan.Files[i].Expected);
            }

            // Record the identity before adding files or publishing the directory.
            // A competing setup at the same path must never become a rollback target.
            var path = TreePath(job);
            Require(!Exists(path));
            Directory.CreateDirectory(path);
            using (var stage = new UpdateFiles())
            {
                state = state with { Tree = stage.DirectoryId(path) };
                Save(Pending, state, overwrite: true);
                for (int i = 0; i < plan.Files.Length; ++i)
                {
                    Check(token);
                    var parts = plan.Files[i].Relative.Split('/');
                    var parent = path;
                    foreach (var part in parts[..^1])
                    {
                        parent = Path.Combine(parent, part);
                        Directory.CreateDirectory(parent);
                        stage.Pin(parent);
                    }
                    File.Move(disk.Stage(i), Path.Combine(parent, parts[^1]));
                }
                // Keep every verified file and directory open while the Owner
                // decision is pending. A late addition must not be published.
                var verified = VerifyTree(stage, path, state.Tree, complete: true, token, retain: true);
                report?.Invoke("prepared");
                Check(token);
                Empty(setup);
                if (!authorize()) throw new UpdateBlocked("permit_denied");
                Check(token);
                Empty(setup);
                Require(verified.folders.Sum(dir => Directory.EnumerateFileSystemEntries(dir).Count()) ==
                    verified.files.Count + verified.folders.Count - 1);
                report?.Invoke("applying");
            }
            Directory.Move(path, setup.Root);
            report?.Invoke("published");
            using (var installed = new UpdateFiles())
            {
                VerifyTree(installed, setup.Root, state.Tree, complete: true, token);
                Check(token);
                setup.Register(job, plan.Target, () => { report?.Invoke("registered"); Check(token); });
                report?.Invoke("checking");
                setup.Confirm(plan.Target);
                Check(token);
                return Finish(state, "completed", plan.Target);
            }
        }
        catch (Exception error)
        {
            try { return Resolve(Load(Pending) ?? throw new InvalidDataException(), Failure(error)); }
            catch (Exception) { return new(job, "repair_required"); }
        }
    }

    // Only traverse directories accounted for by the local manifest. Pin every
    // directory before inspecting its children. Never recursively delete a tree.
    private (List<string> files, List<string> folders) VerifyTree(UpdateFiles tree, string root,
        string id, bool complete, CancellationToken token, bool retain = false)
    {
        Require(tree.DirectoryId(root) == id);
        var allowed = plan.Files.ToDictionary(x => Path.GetFullPath(Path.Combine(root, x.Relative)),
            x => x.Expected, StringComparer.OrdinalIgnoreCase);
        var dirs = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var file in allowed.Keys)
            for (string parent = Path.GetDirectoryName(file)!; parent != root; parent = Path.GetDirectoryName(parent)!)
                dirs.Add(parent);
        var files = new List<string>();
        var folders = new List<string> { root };
        for (int i = 0; i < folders.Count; ++i)
        {
            foreach (string path in Directory.EnumerateFileSystemEntries(folders[i]))
            {
                token.ThrowIfCancellationRequested();
                if (dirs.Contains(path))
                {
                    tree.Pin(path);
                    folders.Add(path);
                }
                else
                {
                    Require(allowed.TryGetValue(path, out var expected) && tree.Measure(path, token, retain: retain) == expected);
                    files.Add(path);
                }
            }
        }
        Require(!complete || files.Count == allowed.Count);
        return (files, folders);
    }

    private void RestoreSetup(ISetupProduct setup, Record state)
    {
        var stage = TreePath(state.Job);
        bool staged = Exists(stage);
        if (state.Tree == null)
        {
            // A crash can occur between creating the empty staging directory
            // and saving its ID. Never touch a live tree in this case.
            if (staged)
            {
                using (var check = new UpdateFiles()) check.Pin(stage);
                Directory.Delete(stage, false);
            }
            return;
        }
        var root = staged ? stage : setup.Root;
        if (!Exists(root))
        {
            setup.Rollback(state.Job, plan.Target);
            return;
        }
        List<string> folders;
        using (var tree = new UpdateFiles())
        {
            var entries = VerifyTree(tree, root, state.Tree, complete: false, default);
            if (!staged) setup.Rollback(state.Job, plan.Target);
            foreach (var file in entries.files)
            {
                UpdateFiles.Remove(file);
                report?.Invoke("restored");
            }
            folders = entries.folders;
        }
        for (int i = folders.Count - 1; i >= 0; --i) Directory.Delete(folders[i], false);
    }
}
