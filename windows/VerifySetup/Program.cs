using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using UneekorLauncher.Link;

internal static class SetupTests
{
    private static void Check(bool valid, string label)
    {
        if (!valid) throw new InvalidOperationException(label);
    }

    [STAThread]
    private static void Main(string[] args)
    {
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
                temp.Name.StartsWith("link017-")) temp.Delete(true);
        }
    }

    private static void VerifyCompatibility(string dir)
    {
        Check(LinkClient.Protocol(null) == 4 && LinkClient.Protocol(["8"]) == 4 &&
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
            var content = File.ReadAllText(settings);
            Check(content.Contains("DEV") && content.Contains(SeoulSetup.Origin), "update channel");
            File.WriteAllText(settings, content.Replace("DEV", "QA"));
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
