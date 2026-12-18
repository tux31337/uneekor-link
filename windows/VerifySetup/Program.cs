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
        if (args is ["--run"])
        {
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
        var key = File.ReadAllBytes(pending);
        var process = File.ReadAllText(config + ".pid");
        Check(AgentPipe.Load().Launcher == first && AgentPipe.Load().Agent == SeoulSetup.InstalledPath, "installed paths");
        Check(!File.Exists(active) && InstallProfile.Read(config).AllowLaunch, "pending only");
        AgentInstall.Install(InstallProfile.Read(config), second, false);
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
