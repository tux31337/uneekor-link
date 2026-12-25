using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using UneekorLauncher.Link;
using UneekorLauncher.Software.Updates;
using static Fixture;

internal static class Checks
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CreateHardLink(string path, string existing, IntPtr reserved);

    private static void Verify(bool condition, object? actual = null)
    {
        if (!condition) throw new InvalidOperationException($"Unexpected result {actual}");
    }

    internal static void Run()
    {
        int passed = 0;
        void Test(string name, Action<Fixture> check)
        {
            var f = new Fixture(Guid.NewGuid());
            try
            {
                f.Expect(Old);
                check(f);
                Console.WriteLine($"ok {++passed} {name}");
            }
            catch
            {
                Console.Error.WriteLine($"Failed {name}: {f.DirectoryName}");
                throw;
            }
            // Only a newly created GUID fixture owned by this test is removed.
            Directory.Delete(f.DirectoryName, recursive: true);
        }

        Test("private Windows registry hive, commit and reopen", f =>
        {
            using (var registry = new PrivateRegistry(f, create: true))
            {
                registry.Expect(Old);
                using var session = new LauncherUpdate(f.Plan, registry.Product, new(() => false, () => false));
                var result = f.Apply(session);
                Verify(result.Reason == "completed", result);
                registry.Expect(New);
            }
            using var reopened = new PrivateRegistry(f, create: false);
            reopened.Expect(New);
        });
        Test("process loss between two registry writes in a private Windows hive", f =>
        {
            using (var fresh = new PrivateRegistry(f, create: true)) fresh.Expect(Old);
            f.KillAt("hive");
            using var hive = new PrivateRegistry(f, create: false);
            Verify(hive.Product.ReadVersions().SequenceEqual(new[] { New, Old }));
            using var recovered = new LauncherUpdate(f.Plan, hive.Product, new(() => false, () => false));
            Verify(recovered.Recovery?.Reason == "interrupted" && f.Apply(recovered) == recovered.Recovery &&
                f.Extracted == 0 && f.Permits == 0, recovered.Recovery);
            hive.Expect(Old);
            f.Expect(Old);
        });
        Test("all 41 reviewed paths with inert version fixtures and private registry", f =>
        {
            // Copy names only. The archive bytes and their digests never
            // become trusted inputs for the isolated replacement fixture.
            var names = GameDayProduct.Plan().Files.Select(file => file.Relative).ToArray();
            Verify(names.Length == 41);
            foreach (string name in names)
            {
                Verify(!Path.IsPathRooted(name) && !name.Contains("..") && !name.Contains(':'));
                Directory.CreateDirectory(Path.GetDirectoryName(f.FileAt(name))!);
                File.WriteAllBytes(f.FileAt(name), Data(name, Old));
            }
            f.Plan = f.Plan with { Files = names.Select(name => new UpdateFile(name, Digest(Data(name, New)))).ToArray() };
            using var hive = new PrivateRegistry(f, create: true);
            using var session = new LauncherUpdate(f.Plan, hive.Product, new(() => false, () => false));
            int writes = 0;
            var outcome = session.FromPc(f.Job, (i, stream, _) =>
            {
                stream.Write(Data(names[i], New));
                ++writes;
            }, () => true, default);
            Verify(outcome.Reason == "completed" && writes == names.Length, outcome);
            foreach (string name in names)
                Verify(File.ReadAllBytes(f.FileAt(name)).SequenceEqual(Data(name, New)), name);
            Verify(File.ReadAllBytes(f.FileAt(@"Gameday_G\Saved\test.save"))
                .SequenceEqual(Data(@"Gameday_G\Saved\test.save", Old)));
            hive.Expect(New);
        });
        foreach (bool remote in new[] { false, true })
        {
            Test((remote ? "Owner" : "PC") + " commit and replay", f =>
            {
                using var session = f.Open();
                Verify(session.Recovery == null, session.Recovery);
                var done = f.Apply(session, remote);
                Verify(done == new UpdateOutcome(f.Job, "completed", Version.Parse(New)), done);
                f.Expect(New);
                using var reopened = f.Open();
                Verify(f.Apply(reopened, !remote).Reason == "state_changed");
                Verify(reopened.FromLink(f.Key with { User = "other" }, f.Extract, _ => true, default).Reason == "state_changed");
                Verify(f.Apply(reopened, remote) == done && f.Permits == 1 && f.Extracted == 5 && f.Replaced == 5);
                f.Expect(New);
            });
        }

        void Denied(string name, string expected, Action<Fixture> prepare, bool allow = true,
            CancellationToken token = default)
        {
            Test(name, f =>
            {
                prepare(f);
                using var session = f.Open();
                var result = f.Apply(session, allowed: allow, token: token);
                Verify(result.Reason == expected && f.Replaced == 0, result);
                f.Expect(Old);
            });
        }
        Denied("busy", "simulator_busy", f => f.Busy = true);
        Denied("session locked", "session_locked", f => f.Locked = true);
        Denied("unknown occupancy", "occupancy_unknown", f => f.Busy = null);
        Denied("canceled", "canceled", _ => { }, token: new CancellationToken(true));
        Denied("late occupancy", "simulator_busy", f => f.Moment = p => { if (p == "prepared") f.Busy = true; });
        Denied("revoked permission", "permit_denied", _ => { }, false);
        Denied("altered output", "file_corrupt", f => f.Corrupt = Shipping);
        Denied("tamper after extraction", "file_corrupt", f => f.Moment = p =>
        {
            if (p == "prepared") File.AppendAllText(Path.Combine(f.Work, "new-4.part"), "x");
        });
        Denied("same version", "release_changed", f => f.Plan = f.Plan with { Target = Version.Parse(Old) });
        Test("manual reservation", f =>
        {
            using var session = f.Open();
            using var manual = LauncherActivity.Begin(true);
            Verify(manual != null && f.Apply(session).Reason == "update_in_progress" && f.Extracted == 0);
            f.Expect(Old);
        });
        Test("publisher release mismatch", f =>
        {
            using var session = f.Open();
            var changed = f.Key with { ReleaseId = "setup" };
            Verify(session.FromLink(changed, f.Extract, _ => true, default).Reason == "state_changed" && f.Extracted == 0);
        });
        Test("file held open", f =>
        {
            using var session = f.Open();
            using (var held = File.Open(f.FileAt(Shipping), FileMode.Open, FileAccess.Read, FileShare.None))
            {
                var result = f.Apply(session);
                Verify(result.Reason == "file_in_use" && f.Replaced == 0 && f.Extracted == 0, result);
            }
            f.Expect(Old);
        });
        Test("delete access denied", f =>
        {
            using var session = f.Open();
            var file = new FileInfo(f.FileAt(Shipping));
            var changed = file.GetAccessControl();
            using var user = WindowsIdentity.GetCurrent();
            var denial = new FileSystemAccessRule(user.User!,
                FileSystemRights.Delete | FileSystemRights.ReadData, AccessControlType.Deny);
            changed.AddAccessRule(denial);
            file.SetAccessControl(changed);
            try
            {
                var result = f.Apply(session);
                Verify(result.Reason == "permission_denied" && f.Extracted == 0 && f.Replaced == 0, result);
            }
            finally
            {
                changed.RemoveAccessRuleSpecific(denial);
                file.SetAccessControl(changed);
            }
            f.Expect(Old);
        });
        Test("hard-linked target", f =>
        {
            string external = Path.Combine(f.DirectoryName, "external");
            Verify(CreateHardLink(external, f.FileAt(Main), IntPtr.Zero), Marshal.GetLastWin32Error());
            using var session = f.Open();
            Verify(f.Apply(session).Reason == "file_corrupt" && f.Replaced == 0);
            Verify(File.ReadAllBytes(external).SequenceEqual(Data(Main, Old)));
            f.Expect(Old);
        });
        Test("directory junction", f =>
        {
            string external = Path.Combine(f.DirectoryName, "external");
            string link = f.FileAt("Escape");
            Directory.CreateDirectory(external);
            using var proc = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(
                "cmd.exe", $"/d /c mklink /J \"{link}\" \"{external}\"") { UseShellExecute = false, CreateNoWindow = true })!;
            proc.WaitForExit();
            Verify(proc.ExitCode == 0);
            try
            {
                f.Plan.Files[0] = f.Plan.Files[0] with { Relative = "Escape/unsafe.exe" };
                using var session = f.Open();
                Verify(f.Apply(session).Reason == "file_corrupt" && !Directory.EnumerateFileSystemEntries(external).Any());
            }
            finally { Directory.Delete(link); }
            f.Expect(Old);
        });
        foreach (string relative in new[] { "../victim", "C:/overwrite", "a/b:stream", "NUL.exe", "G3_Main.exe.", "g3_MAIN.EXE" })
            Denied("invalid path " + relative, "file_corrupt",
                f => f.Plan.Files[1] = f.Plan.Files[1] with { Relative = relative });

        Test("registration write failure", f =>
        {
            f.FailDisplay = true;
            using var session = f.Open();
            var failed = f.Apply(session);
            Verify(failed.Reason == "permission_denied" && f.Replaced == 5 && f.Apply(session) == failed && f.Permits == 1, failed);
            f.Expect(Old);
        });
        Test("launcher still reports old version", f =>
        {
            f.StaleLauncher = true;
            using var session = f.Open();
            var failed = f.Apply(session);
            Verify(failed.Reason == "user_registration" && f.Replaced == 5, failed);
            f.Expect(Old);
        });
        Test("shipping version mismatch", f =>
        {
            f.Contents[Shipping] = Data(Shipping, Old);
            f.Plan.Files[2] = f.Plan.Files[2] with { Expected = Digest(f.Contents[Shipping]) };
            using var session = f.Open();
            var failed = f.Apply(session);
            Verify(failed.Reason == "check_failed" && f.Replaced == 5, failed);
            f.Expect(Old);
        });
        Test("failure during replacement and launcher reservation", f =>
        {
            bool protectedActivity = false;
            f.Moment = p =>
            {
                if (p == "replaced" && f.Replaced == 2)
                {
                    protectedActivity = LauncherActivity.Begin(true) == null && LauncherActivity.BeginStart("View") == null;
                    throw new IOException();
                }
            };
            using var session = f.Open();
            var failed = f.Apply(session);
            Verify(failed.Reason == "check_failed" && protectedActivity && LauncherActivity.CheckExit(false) == null, failed);
            f.Expect(Old);
        });

        foreach (string phase in new[] { "prepared", "applying", "replaced", "registered", "restored", "recorded" })
        {
            Test("process loss at " + phase, f =>
            {
                if (phase == "restored") f.KillAt("registered");
                f.KillAt(phase);
                using var session = f.Open();
                var saved = session.Recovery;
                Verify(saved?.Job == f.Job && saved.Reason == (phase == "recorded" ? "completed" : "interrupted"), saved);
                Verify(f.Apply(session) == saved && f.Permits == 0 && f.Extracted == 0);
                f.Expect(phase == "recorded" ? New : Old);
                using var second = f.Open();
                Verify(second.Recovery == null && f.Apply(second) == saved && f.Permits == 0);
            });
        }
        Test("production inventory denied without a signed policy, no workspace created", f =>
        {
            f.Plan = GameDayProduct.Plan();
            using var session = f.Open();
            Verify(f.Apply(session, remote: false).Reason == "publisher_missing" && !Directory.Exists(f.Work));
            Verify(session.FromLink(f.Key with { ReleaseId = f.Plan.Release }, f.Extract, _ => true, default)
                .Reason == "publisher_missing" && f.Extracted == 0);
        });
        Test("no request is queued behind an ongoing update", f =>
        {
            using var session = f.Open();
            bool refused = false;
            f.Moment = point =>
            {
                if (point == "prepared")
                    refused = Task.Run(() => f.Apply(session)).WaitAsync(TimeSpan.FromSeconds(3))
                        .GetAwaiter().GetResult().Reason == "update_in_progress";
            };
            Verify(f.Apply(session).Reason == "completed" && refused && f.Extracted == 5 && f.Permits == 1);
            f.Expect(New);
        });
        Test("missing journal, backups retained", f =>
        {
            f.KillAt("replaced");
            File.Delete(Path.Combine(f.Work, "pending"));
            using var session = f.Open();
            Verify(session.Recovery?.Reason == "repair_required" &&
                File.Exists(Path.Combine(f.Work, "old-0.part")) && f.Apply(session).Reason == "repair_required");
        });
        foreach (string bad in new[] { "pending", "old-0.part", "foreign" })
        {
            Test("repair required after altered " + bad, f =>
            {
                f.KillAt("replaced");
                string path = bad == "foreign" ? f.FileAt(Main) : Path.Combine(f.Work, bad);
                File.AppendAllText(path, "unexpected");
                byte[] before = File.ReadAllBytes(path);
                using var session = f.Open();
                Verify(session.Recovery?.Reason == "repair_required" && f.Apply(session).Reason == "repair_required",
                    session.Recovery);
                Verify(f.Extracted == 0 && LauncherActivity.Begin(true) == null &&
                    File.ReadAllBytes(path).SequenceEqual(before) && File.Exists(Path.Combine(f.Work, "pending")));
            });
        }
        Console.WriteLine($"PASS {passed} WPF update and recovery checks");
    }
}
