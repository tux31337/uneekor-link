using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using UneekorLauncher.Link;
using Program = UneekorLauncher.Link.Program;
#if VERIFY_MANAGED_SETUP
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using Uneekor.Link.Updates;
#endif

internal static class SetupTests
{
    private static void Check(bool valid, string label)
    {
        if (!valid) throw new InvalidOperationException(label);
    }

    [STAThread]
    private static void Main(string[] args)
    {
#if VERIFY_MANAGED_SETUP
        if (args is ["--watch"] or ["--install-trial"])
        {
            Environment.ExitCode = UpdaterTests.Child(args);
            return;
        }
#endif
        if (args is ["--update"])
        {
            UpdateTests.Run();
            return;
        }
        if (args is ["--launcher", var directory])
        {
            var exe = Path.Combine(directory, LauncherDiscovery.FileName);
            var candidates = LauncherDiscovery.Collect([(exe, "fixture"), (exe, "duplicate")]);
            Check(candidates is [{ SupportsLink: true }], "launcher metadata");
            Console.WriteLine("PASS launcher discovery and embedded Link pipe");
            return;
        }
        if (args is ["--run"])
        {
            if (UpdateTests.IsTrial(AgentPipe.Config))
            {
                Environment.ExitCode = UpdateHost.RunAgent();
                return;
            }
            // The installer copied this single-file test executable. Hold the
            // real profile lock but never contact the deployment server.
            Check(Path.GetFileName(Path.GetDirectoryName(AgentPipe.Config))!.StartsWith("link017-"), "test profile");
            using var lease = File.Open(Path.Combine(Path.GetDirectoryName(AgentPipe.Config)!, "agent.lock"),
                FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            using var listener = new AgentRestart(stop);
            File.WriteAllText(AgentPipe.Config + ".pid", Environment.ProcessId.ToString());
            stop.Token.WaitHandle.WaitOne();
            return;
        }
        var temp = Directory.CreateTempSubdirectory("link017-");
        var config = Path.Combine(temp.FullName, "agent.json");
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_AGENT_CONFIG", config);
        Check(AgentPipe.Config == config, "profile isolation");
        try
        {
#if VERIFY_MANAGED_SETUP
            if (args is ["--updater", var scenario]) { UpdaterTests.Run(temp.FullName, scenario); return; }
#endif
            if (args is ["--review-lock"])
            {
                var review = Directory.CreateDirectory(Path.Combine(temp.FullName, "review")).FullName;
                File.WriteAllText(config, "{}");
                Check(Program.ReserveInstalledProfile(temp.FullName, temp.FullName) == null, "default already locked");
                using (var hold = Program.ReserveInstalledProfile(review, temp.FullName))
                {
                    Check(hold != null, "review lease");
                    try
                    {
                        using var watcher = File.Open(Path.Combine(temp.FullName, "agent.lock"),
                            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                        throw new InvalidOperationException("watcher allowed");
                    }
                    catch (IOException) { }
                }
                using var normal = File.Open(Path.Combine(temp.FullName, "agent.lock"),
                    FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
                try
                {
                    using var second = Program.ReserveInstalledProfile(review, temp.FullName);
                    throw new InvalidOperationException("review allowed during normal run");
                }
                catch (IOException) { }
                Console.WriteLine("PASS review / watcher exclusion and handback");
                return;
            }
            if (args is ["--ui"]) { VerifyDialog(config); return; }
            VerifyCompatibility(temp.FullName);
            VerifyInstall(temp.FullName, config);
        }
        finally
        {
            if (File.Exists(config + ".pid"))
            {
                using var lease = AgentRestart.Acquire(temp.FullName);
            }
            if (temp.Parent!.FullName == Path.TrimEndingDirectorySeparator(Path.GetTempPath()) &&
                temp.Name.StartsWith("link017-"))
            {
                // Windows can still deny deletion of the mapped EXE after the test process exits.
                var image = Path.Combine(temp.FullName, "app", "UneekorLinkAgent.exe");
                for (var retry = 0; File.Exists(image); retry++)
                {
                    try { File.Delete(image); break; }
                    catch (Exception e) when (retry < 50 && e is IOException or UnauthorizedAccessException)
                    {
                        Thread.Sleep(100);
                    }
                }
                temp.Delete(true);
            }
        }
    }

    private static void VerifyCompatibility(string dir)
    {
        Check(LinkClient.Protocol(null) == 4 && LinkClient.Protocol(["9"]) == 4 &&
            LinkClient.Protocol(["8"]) == 8 && LinkClient.Protocol(["7", "8", "6"]) == 8 &&
            LinkClient.Protocol(["5"]) == 5 && LinkClient.Protocol(["6"]) == 6 &&
            LinkClient.Protocol(["5", "7", "6"]) == 7, "protocol negotiation");
        var folder = Directory.CreateDirectory(Path.Combine(dir, "journal")).FullName;
        var old = Guid.NewGuid();
        var game = Guid.NewGuid();
        var query = Guid.NewGuid();
        File.WriteAllText(Path.Combine(folder, $"{old:D}.pending"), """{"kind":"window_visible","observed_at_ms":1}""");
        using (var journal = new Journal(folder))
        {
            Check(journal.Begin(old) is { kind: "window_visible", observed_at_ms: 1 }, "previous result");
            journal.Acknowledge(old);
            Check(journal.Begin(game, true) == null, "first start");
            journal.Save(query, new("software_checked", 2, products: [new("aimy", "licensed", "ready", null)]));
        }
        using (var reopened = new Journal(folder))
        {
            Check(reopened.Begin(old)?.kind == "window_visible" && reopened.Unconfirmed().Count() == 2,
                "acknowledged command not replayed");
            Check(reopened.Begin(game, true) is { kind: "interrupted", game_start: true }, "no second launch after interruption");
            Check(reopened.Begin(query) is { kind: "software_checked", products: null }, "private results not persisted");
        }
        Console.WriteLine("PASS v4-v7 negotiation, previous journal, interrupted game and private receipts");
    }

    private static void VerifyInstall(string dir, string config)
    {
        string Fixture(string name)
        {
            var path = Path.Combine(Directory.CreateDirectory(Path.Combine(dir, name)).FullName, LauncherDiscovery.FileName);
            File.WriteAllBytes(path, []);
            return path;
        }
        var first = Fixture("one");
        var second = Fixture("two");
        var found = LauncherDiscovery.Collect([(first, "first"), (first.ToUpperInvariant(), "duplicate"),
            (second, "second"), (@"\\invalid\share\UneekorLauncher.exe", "network"), ("relative.exe", "relative"),
            (Path.Combine(dir, LauncherDiscovery.FileName), "missing"), (config, "wrong name")]);
        Check(found.Count == 2 && found[0].Exe == first && found[1].Exe == second, "discovery");
        var active = Path.Combine(dir, PcCredential.Active);
        var pending = Path.Combine(dir, PcCredential.Pending);
        var initial = InstallProfile.Read(config);
        Check(!initial.Reinstall, "clean setup");
        AgentInstall.Install(initial, first, true);
        var settings = Path.Combine(dir, "updater.json");
        var managed = File.Exists(settings);
        if (managed)
        {
            var updater = Path.Combine(dir, "updater", "LinkUpdater.exe");
            Check(AgentBuild.Hash(updater) == AgentBuild.Hash(SeoulSetup.InstalledPath), "updater copy");
            Check(File.Exists(Path.Combine(dir, "Uneekor Link Updater.lnk")), "isolated login shortcut");
#if VERIFY_MANAGED_SETUP
            VerifyPolicySchedule();
            VerifyReleaseReplies();
            VerifyTrayPackage();
            VerifyJournalHold(dir);
            VerifyPendingStartup(dir, config, pending);
            var channel = ManagedSetup.Channel;
#else
            const string channel = "DEV";
#endif
            var content = File.ReadAllText(settings);
            Check(content.Contains(channel) && content.Contains(SeoulSetup.Origin), "update channel");
            File.WriteAllText(settings, content.Replace(channel, channel == "DEV" ? "QA" : "DEV"));
            try { AgentInstall.Install(InstallProfile.Read(config), second, false); throw new Exception("changed channel"); }
            catch (InvalidOperationException) { }
            File.WriteAllText(settings, content);
            var record = Path.Combine(Directory.CreateDirectory(Path.Combine(dir, "update")).FullName, "attempt.json");
            File.WriteAllText(record, """{"Phase":"Prepared"}""");
            try { AgentInstall.Install(InstallProfile.Read(config), second, false); throw new Exception("pending update"); }
            catch (InvalidOperationException) { }
            File.WriteAllText(record, """{"Phase":"Committed"}""");
        }
        var key = File.ReadAllBytes(pending);
        var process = File.ReadAllText(config + ".pid");
        Check(AgentPipe.Load().Launcher == first && AgentPipe.Load().Agent == SeoulSetup.InstalledPath, "installed paths");
        Check(!File.Exists(active) && InstallProfile.Read(config).AllowLaunch, "pending only");
        AgentInstall.Install(InstallProfile.Read(config), second, false);
        if (managed)
        {
            Check(Directory.GetDirectories(dir, "previous-update-*").Length == 1, "preserved update receipt");
            Console.WriteLine("PASS managed setup, isolated startup, channel conflict and reinstallation");
        }
        Check(process != File.ReadAllText(config + ".pid") && File.ReadAllBytes(pending).SequenceEqual(key), "restart and reuse");
        Check(AgentPipe.Load().Launcher == second && !InstallProfile.Read(config).AllowLaunch, "change folder");
        using (AgentRestart.Acquire(dir))
        {
            File.Move(pending, active);
            var previouslyRegistered = InstallProfile.Read(config);
            File.Delete(second);
            Check(LauncherDiscovery.LocalExe(second, LauncherDiscovery.FileName, requireFile: false) &&
                !LauncherDiscovery.LocalExe(second, LauncherDiscovery.FileName), "missing file allowed only for existing profile");
            previouslyRegistered.Save(config, SeoulSetup.InstalledPath, first, true);
            Check(AgentPipe.Load().Launcher == first && File.ReadAllBytes(active).SequenceEqual(key), "repair missing path");
            File.Move(config, config + ".disabled");
            InstallProfile.Read(config).Save(config, SeoulSetup.InstalledPath, first, false);
            Check(!File.Exists(config + ".disabled") && File.ReadAllBytes(active).SequenceEqual(key), "reactivation");
            var oldConfig = File.ReadAllText(config);
            File.Move(active, active + ".saved");
            try { InstallProfile.Read(config); throw new Exception("accepted missing key"); }
            catch (InvalidDataException) { }
            Check(!File.Exists(pending) && File.ReadAllText(config) == oldConfig, "no replacement key");
            File.Move(active + ".saved", active);
            var local = JsonSerializer.Serialize(new { Launcher = first, Origin = "https://localhost:18787/" });
            File.WriteAllText(config, local);
            var other = InstallProfile.Read(config);
            Check(other.OtherServer, "different origin");
            other.Save(config, SeoulSetup.InstalledPath, first, false);
            Check(Directory.GetDirectories(dir, "previous-*").Any(d =>
                File.Exists(Path.Combine(d, "agent.json")) &&
                File.ReadAllText(Path.Combine(d, "agent.json")) == local &&
                File.ReadAllBytes(Path.Combine(d, PcCredential.Active)).SequenceEqual(key)), "backup old pair");
            Check(File.Exists(pending) && !File.Exists(active), "separate key");
        }
        Console.WriteLine("PASS discovery, install, running Agent restart, key reuse, path repair, recovery, server switch");
    }

#if VERIFY_MANAGED_SETUP
    private static void VerifyTrayPackage()
    {
        using var key = System.Security.Cryptography.ECDsa.Create(System.Security.Cryptography.ECCurve.NamedCurves.nistP256);
        var point = key.ExportParameters(false).Q;
        var publicKey = "04" + Convert.ToHexString(point.X!) + Convert.ToHexString(point.Y!);
        const string notes = "연결 복구 개선\nFix <img> & restore";
        var target = new Release("1.0-dev", 10, new string('A', 64), 1800000000000, "test-build-signature");
        var data = System.Text.Encoding.UTF8.GetBytes($"UneekorLinkSetup/v1\n{target.Signature}\ndev\n{notes}");
        var signature = Convert.ToHexString(key.SignData(data, System.Security.Cryptography.HashAlgorithmName.SHA256));
        var package = new Package(target, "dev", notes, signature);
        package.Verify(target, publicKey);
        foreach (var altered in new[] { package with { Notes = notes + "!" }, package with { Audience = "qa" },
            package with { Build = target with { Id = "2.0-dev" } } })
        {
            try { altered.Verify(target, publicKey); throw new Exception("accepted mismatched notes"); }
            catch (InvalidDataException) { }
        }
        var offer = new UpdateOffer(Guid.NewGuid(), 7, target, notes, false);
        var policy = new Policy(7, target, true, [target]);
        Check(offer.Matches(policy) && !offer.Matches(policy with { Revision = 8 }) &&
            !offer.Matches(policy with { Required = true }) &&
            (offer with { Required = true }).Matches(policy with { Required = true }) &&
            !offer.Matches(policy with { Target = null }) &&
            !offer.Matches(policy with { Target = target with { Sha256 = new string('B', 64) } }), "tray selection");
        Console.WriteLine("PASS signed tray notes, audience, changed build, requirement and policy revision");
        var required = policy with { Required = true };
        foreach (var reason in new[] { "launcher", "game", "session" })
            Check(required.WatchActivity(7, reason) && !policy.WatchActivity(7, reason) &&
                !required.WatchActivity(6, reason) && !(required with { Target = null }).WatchActivity(7, reason),
                "only current required targets watch activity");
        foreach (var phase in new[] { "busy", "waiting", "storage", "failed", "blocked", "verified", "stopped" })
            Check(!required.WatchActivity(7, phase), "no local wake for " + phase);
        Console.WriteLine("PASS required activity holds, superseded policy, ordinary deployment and retry fallback");
    }

    private static void VerifyJournalHold(string dir)
    {
        var target = new Release("B", 10, new string('B', 64), 1800000000000, "test-build-signature");
        var required = new Policy(7, target, true, [target], Required: true);
        var device = Guid.NewGuid();
        var folder = Directory.CreateDirectory(Path.Combine(dir, device.ToString("D"))).FullName;
        using var watcher = new LocalHolds { Device = device };
        using var reporter = new LocalHolds();
        using var journal = new Journal(folder);
        var first = Guid.NewGuid();
        var last = Guid.NewGuid();
        journal.Save(first, new("device_connected", 1));
        journal.Save(last, new("device_connected", 2));
        reporter.Update(required, 7, "waiting", "A", pendingResult: true);
        journal.Acknowledge(first);
        Check(!watcher.ShouldCheckActivity(dir), "another result is still pending");
        var temp = Path.Combine(folder, $"{last:D}.pending.tmp");
        File.WriteAllText(temp, "");
        journal.Acknowledge(last);
        Check(!watcher.ShouldCheckActivity(dir), "journal write in progress");
        File.Delete(temp);
        Check(watcher.ShouldCheckActivity(dir), "last acknowledgement wakes the watcher");
        watcher.Reset();
        Check(!watcher.ShouldCheckActivity(dir), "consumed journal hold");
        foreach (var policy in new[] { required with { Required = false }, required with { Online = false },
            required with { Revision = 8 }, required with { Target = null } })
        {
            reporter.Update(policy, 7, "waiting", "A", pendingResult: true);
            Check(!watcher.ShouldCheckActivity(dir), "no current online required target");
        }
        reporter.Update(required, 7, "waiting", "A", pendingResult: false);
        Check(!watcher.ShouldCheckActivity(dir), "registration or connection wait");
        reporter.Update(required, 7, "waiting", "B", pendingResult: true);
        Check(!watcher.ShouldCheckActivity(dir), "already running B");
        reporter.Update(required, 7, "busy", "A", pendingResult: true);
        Check(!watcher.ShouldCheckActivity(dir), "server reservation refused");
        Console.WriteLine("PASS required journal hold, multiple results, superseded policy and unrelated waits");
    }

    private static void VerifyReleaseReplies()
    {
        var ticket = new Ticket(Guid.NewGuid(), Guid.NewGuid());
        bool Confirmed(HttpStatusCode status, object body)
        {
            using var response = new HttpResponseMessage(status) { Content = JsonContent.Create(body) };
            return Feed.ConfirmsRelease(response, ticket);
        }

        var permit = new Permit(ticket, 10000);
        var changed = new { error = "transition_changed" };
        Check(Confirmed(HttpStatusCode.OK, permit) && Confirmed(HttpStatusCode.Conflict, changed),
            "released or expired ticket");
        Check(!Confirmed(HttpStatusCode.OK, permit with { Ticket = ticket with { attempt_id = Guid.NewGuid() } }) &&
            !Confirmed(HttpStatusCode.OK, permit with { Ticket = ticket with { session_id = Guid.NewGuid() } }) &&
            !Confirmed(HttpStatusCode.OK, changed), "missing or different release ticket");
        Check(!Confirmed(HttpStatusCode.Conflict, new { error = "command_in_progress" }) &&
            !Confirmed(HttpStatusCode.ServiceUnavailable, changed) &&
            !Confirmed(HttpStatusCode.ServiceUnavailable, permit), "unconfirmed release must be retried");
        Console.WriteLine("PASS release replies, stale ticket, unrelated conflict and unavailable server");
    }

    private static void VerifyPolicySchedule()
    {
        const long start = 1_800_000_000_000;
        const long quarterHour = 15 * 60 * 1000;
        const long day = 24 * 60 * 60 * 1000;
        var device = Guid.NewGuid();
        var legacy = JsonSerializer.Deserialize<Receipt>(JsonSerializer.Serialize(new {
            Device = device, Channel = "QA", Revision = 3, Counter = 42, Failed = new[] { "bad" }
        }))!;
        Check(legacy.UntilPolicy(start, "user") == TimeSpan.Zero && legacy.Counter == 42 &&
            legacy.Failed.SequenceEqual(["bad"]), "first check with existing receipt");
        var saved = legacy with { LastCheck = new PolicyCheck(start, "A-user", "verified") };
        var dev = saved with { Channel = "DEV" };
        var installed = saved with { Channel = ManagedSetup.Channel };
        var expected = ManagedSetup.Audience == "user" ? day : quarterHour;
        Check(installed.UntilPolicy(start, ManagedSetup.Audience) == TimeSpan.FromMilliseconds(expected),
            "installation audience");
        Check(Receipt.ReportInterval == TimeSpan.FromMinutes(15), "recent status");
        Check(dev.UntilPolicy(start + quarterHour - 1, "dev") == TimeSpan.FromMilliseconds(1) &&
            dev.UntilPolicy(start + quarterHour, "dev") == TimeSpan.Zero &&
            saved.UntilPolicy(start + quarterHour, "qa") == TimeSpan.Zero, "internal cadence");
        for (var elapsed = quarterHour; elapsed < day; elapsed += quarterHour)
        {
            saved = saved with { Counter = saved.Counter + 1 };
            saved = JsonSerializer.Deserialize<Receipt>(JsonSerializer.Serialize(saved))!;
            Check(saved.UntilPolicy(start + elapsed, "user") == TimeSpan.FromMilliseconds(day - elapsed),
                "status after restart never postpones the daily check");
        }
        Check(saved.UntilPolicy(start + day - 1, "user") == TimeSpan.FromMilliseconds(1) &&
            saved.UntilPolicy(start + day, "user") == TimeSpan.Zero &&
            saved.UntilPolicy(start + day * 3, "user") == TimeSpan.Zero, "due and missed days");
        Check(saved.UntilPolicy(start - 1, "user") == TimeSpan.Zero &&
            (saved with { Retry = true }).UntilPolicy(start, "user") == TimeSpan.Zero &&
            (saved with { Pending = new Pending(new Ticket(Guid.NewGuid(), Guid.NewGuid()), 3, "B") })
                .UntilPolicy(start, "user") == TimeSpan.Zero, "clock correction, retry and recovery");
        Console.WriteLine($"PASS {ManagedSetup.Audience} installation, DEV/QA 15 min, user 24 h, 95 reports, restart and retry");
    }

    private static void VerifyPendingStartup(string dir, string config, string pending)
    {
        var key = File.ReadAllBytes(pending);
        using (AgentRestart.Acquire(dir)) { }
        var pid = config + ".pid";
        File.Delete(pid);
        var watch = new Uneekor.Link.Updates.AgentWatch(dir);
        foreach (var name in new[] { "agent.lock", "setup.lock", "updater.lock" })
        {
            using var held = File.Open(Path.Combine(dir, name), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            watch.Check();
            Check(!File.Exists(pid), "occupied " + name);
        }
        File.Move(config, config + ".disabled");
        watch.Check();
        Check(!File.Exists(pid), "disabled profile");
        File.Move(config + ".disabled", config);
        var update = Directory.CreateDirectory(Path.Combine(dir, "update"));
        watch.Check();
        Check(!File.Exists(pid), "incomplete replacement");
        update.Delete();
        watch.Check();
        Check(SpinWait.SpinUntil(() => File.Exists(pid), TimeSpan.FromSeconds(5)), "pending login");
        var first = File.ReadAllText(pid);
        new Uneekor.Link.Updates.AgentWatch(dir).Check();
        Check(File.ReadAllText(pid) == first && File.ReadAllBytes(pending).SequenceEqual(key), "pending kept");
        Console.WriteLine("PASS offline pending login, locks, disabled profile, interrupted replacement and single Agent");
    }
#endif

    private static void VerifyDialog(string config)
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var inspected = false;
        app.Dispatcher.BeginInvoke(DispatcherPriority.ApplicationIdle, () =>
        {
            var window = app.Windows.Cast<Window>().Single();
            var panel = (StackPanel)((ScrollViewer)window.Content).Content;
            var list = panel.Children.OfType<ListBox>().Single();
            foreach (ListBoxItem item in list.Items)
            {
                var choice = (LauncherChoice)item.Tag;
                Console.WriteLine($"{choice.Folder} {choice.Version} Link={choice.SupportsLink}");
            }
            Check(list.Items.Count == 0 || list.SelectedIndex == 0, "selection");
            Check(!panel.Children.OfType<PasswordBox>().Any(), "no token field");
            var save = panel.Children.OfType<Button>().Single();
            var choices = list.Items.Cast<ListBoxItem>().ToList();
            var incompatible = choices.FindIndex(item => ((LauncherChoice)item.Tag).SupportsLink == false);
            if (incompatible >= 0)
            {
                list.SelectedIndex = incompatible;
                Check(!save.IsEnabled, "incompatible launcher");
                list.SelectedIndex = 0;
            }
            if (choices.Any(item => ((LauncherChoice)item.Tag).SupportsLink == true))
                Check(((LauncherChoice)choices[0].Tag).SupportsLink == true && save.IsEnabled, "preferred launcher");
            window.UpdateLayout();
            var bitmap = new RenderTargetBitmap((int)window.ActualWidth, (int)window.ActualHeight, 96, 96, PixelFormats.Pbgra32);
            bitmap.Render(window);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bitmap));
            using var image = File.Create(Path.Combine(AppContext.BaseDirectory, "setup-preview.png"));
            encoder.Save(image);
            inspected = true;
            window.Close();
        });
        Check(!SeoulSetup.Configure() && inspected && !File.Exists(config) &&
            !File.Exists(Path.Combine(Path.GetDirectoryName(config)!, PcCredential.Pending)), "cancel");
        app.Shutdown();
        Console.WriteLine("PASS WPF selection and cancel");
    }
}
