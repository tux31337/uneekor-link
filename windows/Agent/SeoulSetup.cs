#if SEOUL_RELEASE
using Microsoft.Win32;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;

namespace UneekorLauncher.Link;

internal static class SeoulSetup
{
    internal const string Origin = "https://54.180.163.150/shared/";
    internal static string InstalledPath => Path.Combine(Path.GetDirectoryName(AgentPipe.Config)!, "app", "UneekorLinkAgent.exe");
    internal static bool IsInstalledAgent() =>
        string.Equals(Environment.ProcessPath, InstalledPath, StringComparison.OrdinalIgnoreCase) &&
        File.Exists(AgentPipe.Config);

    private static TextBlock Label(string text, double size = 14) => new() {
        Text = text, FontSize = size, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3, 0, 4)
    };

    internal static bool Configure()
    {
        var folder = Path.GetDirectoryName(AgentPipe.Config)!;
        Directory.CreateDirectory(folder);
        using var lease = File.Open(Path.Combine(folder, "setup.lock"), FileMode.OpenOrCreate,
            FileAccess.ReadWrite, FileShare.None);
        InstallProfile profile;
        try { profile = InstallProfile.Read(AgentPipe.Config); }
        catch (Exception)
        {
            MessageBox.Show("기존 PC 설정 또는 암호화된 인증 정보를 읽을 수 없습니다. 처음 설치한 Windows 사용자로 실행하거나 기존 설정을 복구하세요. 등록 정보는 유지됩니다.", "Uneekor Link");
            return false;
        }

        var panel = new StackPanel { Margin = new Thickness(26) };
        var window = new Window {
            Title = "Uneekor Link 설치", Width = 580, SizeToContent = SizeToContent.Height,
            MaxHeight = SystemParameters.WorkArea.Height * 0.92, WindowStartupLocation = WindowStartupLocation.CenterScreen,
            ResizeMode = ResizeMode.CanMinimize, FontSize = 14, Background = SystemColors.WindowBrush,
            Content = new ScrollViewer { Content = panel, VerticalScrollBarVisibility = ScrollBarVisibility.Auto }
        };
        var title = Label(profile.Reinstall ? "Uneekor Link 다시 설치" : "Uneekor Link 설치", 23);
        title.FontWeight = FontWeights.SemiBold;
        panel.Children.Add(title);
        panel.Children.Add(Label("연결할 런처 폴더를 선택하세요. 휴대폰은 설치 후 런처에서 등록합니다."));
#if MANAGED_SETUP
        panel.Children.Add(Label($"Windows 로그인 시 자동으로 시작하고 {ManagedSetup.Channel} 채널에서 업데이트합니다."));
#if MANAGED_GAME_INSTALL
        panel.Children.Add(Label("게임 파일 다운로드는 연결 후 사용할 수 있습니다. 게임 자동 설치는 런처에서 따로 승인하세요."));
#endif
#endif
        var list = new ListBox {
            HorizontalContentAlignment = HorizontalAlignment.Stretch, MinHeight = 78, MaxHeight = 216,
            Margin = new Thickness(0, 14, 0, 8), BorderBrush = SystemColors.ControlLightBrush
        };
        ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
        panel.Children.Add(list);
        var browse = new Button { Content = "다른 폴더 선택…", Padding = new Thickness(12, 5, 12, 5) };
        var refresh = new Button { Content = "다시 찾기", Padding = browse.Padding, Margin = new Thickness(0, 0, 8, 0) };
        var row = new StackPanel { Orientation = Orientation.Horizontal };
        row.Children.Add(refresh);
        row.Children.Add(browse);
        panel.Children.Add(row);
        var launch = new CheckBox {
            Content = "런처가 종료된 경우 원격 열기로 실행 허용", Margin = new Thickness(0, 20, 0, 6)
        };
        panel.Children.Add(launch);
        if (profile.OtherServer)
            panel.Children.Add(Label("다른 서버의 설정이 있습니다. 기존 설정과 인증을 별도로 보관한 뒤 서울 서버용으로 설치합니다."));
        else if (profile.Reinstall)
            panel.Children.Add(Label(profile.Disabled ? "기존 PC 인증을 유지하고 Link를 다시 활성화합니다." :
                "기존 PC 인증과 등록 권한을 유지합니다. 실행 중인 Link Agent는 다시 시작됩니다."));
        var status = Label("");
        void SetStatus(string text)
        {
            status.Text = text;
            status.Visibility = text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        }
        panel.Children.Add(status);
        var save = new Button {
            Content = profile.Reinstall ? "다시 설치" : "설치", IsDefault = true, Padding = new Thickness(10), Margin = new Thickness(0, 15, 0, 0),
            Background = new SolidColorBrush(Color.FromRgb(17, 73, 139)), Foreground = Brushes.White,
            BorderThickness = new Thickness(0), FontWeight = FontWeights.SemiBold
        };
        panel.Children.Add(save);
        LauncherChoice? Selected() => (list.SelectedItem as ListBoxItem)?.Tag as LauncherChoice;
        void Add(LauncherChoice choice)
        {
            var item = new StackPanel { Margin = new Thickness(8, 4, 8, 4) };
            var path = Label(choice.Folder);
            path.FontFamily = new FontFamily("Segoe UI");
            path.FontWeight = FontWeights.SemiBold;
            item.Children.Add(path);
            var support = choice.SupportsLink switch { true => "Link 지원", false => "Link 미지원", null => "Link 지원 여부 미확인" };
            item.Children.Add(Label(string.Join("   ·   ", new[] { choice.Source, choice.Version, support }
                .Where(s => !string.IsNullOrWhiteSpace(s))), 12));
            list.Items.Add(new ListBoxItem { Tag = choice, Content = item, ToolTip = choice.Exe });
        }

        void SelectionChanged()
        {
            var choice = Selected();
            save.IsEnabled = choice != null && choice.SupportsLink != false;
            launch.IsChecked = profile.AllowLaunch && string.Equals(choice?.Exe, profile.Launcher, StringComparison.OrdinalIgnoreCase);
            SetStatus(choice?.SupportsLink switch {
                true => "",
                false => "이 버전에서 Link 연결 기능을 찾지 못했습니다. Link 지원 런처를 선택하세요.",
                _ when choice == null => "런처를 찾지 못했습니다. UneekorLauncher.exe가 있는 폴더를 선택하세요.",
                _ => "런처에 설정 → Uneekor Link 메뉴가 있는지 확인하세요."
            });
        }
        void Discover()
        {
            list.Items.Clear();
            foreach (var choice in LauncherDiscovery.Find(profile.Launcher)) Add(choice);
            if (list.Items.Count > 0) list.SelectedIndex = 0;
            else SelectionChanged();
        }
        list.SelectionChanged += (_, _) => SelectionChanged();
        refresh.Click += (_, _) => Discover();
        browse.Click += (_, _) =>
        {
            var picker = new OpenFolderDialog { Title = "UneekorLauncher.exe가 있는 폴더 선택" };
            if (picker.ShowDialog(window) != true) return;
            var exe = Path.Combine(picker.FolderName, LauncherDiscovery.FileName);
            var choice = LauncherDiscovery.Collect([(exe, "직접 선택")]).FirstOrDefault();
            if (choice == null)
            {
                list.SelectedIndex = -1;
                SetStatus("선택한 폴더에 UneekorLauncher.exe가 없습니다. 로컬 폴더를 다시 선택하세요.");
                return;
            }
            var item = list.Items.Cast<ListBoxItem>().FirstOrDefault(i =>
                string.Equals(((LauncherChoice)i.Tag).Exe, choice.Exe, StringComparison.OrdinalIgnoreCase));
            if (item == null) Add(choice);
            list.SelectedItem = item ?? list.Items[list.Items.Count - 1];
            list.ScrollIntoView(list.SelectedItem);
            SelectionChanged();
        };
        bool installing = false, complete = false;
        window.Closing += (_, e) => e.Cancel = installing;
        save.Click += async (_, _) =>
        {
            if (complete) { window.DialogResult = true; return; }
            if (Selected() is not { } choice || choice.SupportsLink == false) return;
            if (profile.OtherServer && MessageBox.Show(window,
                "다른 서버의 PC 설정을 백업하고 서울 서버용으로 전환하시겠습니까? 기존 등록은 이전 서버에 남습니다.",
                "서버 변경", MessageBoxButton.YesNo, MessageBoxImage.Question, MessageBoxResult.No) != MessageBoxResult.Yes) return;
            var allow = launch.IsChecked == true;
            installing = true;
            panel.IsEnabled = false;
            SetStatus("선택한 런처에 Link Agent를 연결하고 있습니다.");
            try
            {
                await Task.Run(() => AgentInstall.Install(profile, choice.Exe, allow));
                var connected = await Program.CheckInstallation() == 0;
                complete = true;
                panel.Children.Clear();
                title.Text = "Uneekor Link 설치 완료";
                panel.Children.Add(title);
                panel.Children.Add(Label(choice.Folder));
                if (!connected)
                    panel.Children.Add(Label("서버 연결을 확인하지 못했습니다. Agent가 자동으로 다시 시도합니다. 새 PC를 등록하려면 0.17 인증을 지원하는 서버가 필요합니다."));
                panel.Children.Add(Label("런처가 열려 있다면 다시 시작하세요. 새 PC는 설정 → Uneekor Link에서 QR 코드를 만들어 휴대폰을 등록하세요."));
                save.Content = "닫기";
                save.Margin = new Thickness(0, 18, 0, 0);
                panel.Children.Add(save);
            }
            catch (InvalidOperationException e) { SetStatus(e.Message); }
            catch (Exception) { SetStatus("런처 파일과 설정 폴더의 권한을 확인한 뒤 다시 시도하세요."); }
            finally { installing = false; panel.IsEnabled = true; }
        };
        Discover();
        window.ShowDialog();
        return complete;
    }
}
#endif
