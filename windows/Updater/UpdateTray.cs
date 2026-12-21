using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Drawing = System.Drawing;
using Forms = System.Windows.Forms;

namespace Uneekor.Link.Updates;

// The watch lock owns the tray. No second watcher or Agent process is needed to open the window.
internal sealed partial class UpdateTray : IDisposable
{
    private readonly CancellationTokenSource stop = new();
    private readonly Thread thread;

    internal UpdateTray(string folder, EventWaitHandle retry)
    {
        thread = new Thread(() => Run(new ManualUpdate(folder, retry))) { IsBackground = true };
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
    }

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);

    private static Drawing.Icon LinkIcon()
    {
        using var image = new Drawing.Bitmap(32, 32);
        using var canvas = Drawing.Graphics.FromImage(image);
        canvas.SmoothingMode = Drawing.Drawing2D.SmoothingMode.AntiAlias;
        canvas.FillEllipse(Drawing.Brushes.RoyalBlue, 0, 0, 31, 31);
        using var pen = new Drawing.Pen(Drawing.Color.White, 3);
        canvas.TranslateTransform(15.5f, 15.5f);
        canvas.RotateTransform(-45);
        canvas.DrawEllipse(pen, -12, -5, 14, 10);
        canvas.DrawEllipse(pen, -2, -5, 14, 10);
        var handle = image.GetHicon();
        try { return (Drawing.Icon)Drawing.Icon.FromHandle(handle).Clone(); }
        finally { DestroyIcon(handle); }
    }

    private void Run(ManualUpdate updates)
    {
        try
        {
            var dispatcher = Dispatcher.CurrentDispatcher;
            var window = new UpdateWindow(updates);
            using var shutdown = stop.Token.Register(() => dispatcher.InvokeAsync(window.Shutdown));
#if VERIFY_MANAGED_SETUP
            window.Headless = true;
#endif
            using var menu = new Forms.ContextMenuStrip();
            var check = menu.Items.Add("업데이트 확인");
            using var icon = LinkIcon();
            using var tray = new Forms.NotifyIcon { Text = "Uneekor Link", Icon = icon, ContextMenuStrip = menu };
            check.Click += (_, _) => window.Open();
            tray.DoubleClick += (_, _) => window.Open();
            AttachProbe(window, check);
            tray.Visible = !window.Headless;
            Dispatcher.Run();
        }
        catch (Exception)
        {
            // A desktop without a notification area must still supervise the Agent.
            Console.Error.WriteLine("tray-unavailable");
        }
    }

    partial void AttachProbe(UpdateWindow window, Forms.ToolStripItem check);

    public void Dispose()
    {
        stop.Cancel();
        thread.Join();
        stop.Dispose();
    }
}

internal sealed partial class UpdateWindow : Window
{
    private readonly ManualUpdate updates;
    private readonly TextBlock running = Value();
    private readonly TextBlock target = Value();
    private readonly TextBlock last = Value();
    private readonly TextBlock notes = Value();
    private readonly TextBlock message = Value();
    private readonly Button refresh = ActionButton("다시 확인");
    private readonly Button apply = ActionButton("지금 업데이트");
    private UpdateView view = new("checking");
    private Task operation = Task.CompletedTask;
    private bool stopping;
    internal bool Headless { get; set; }

    private static TextBlock Value() => new() { TextWrapping = TextWrapping.Wrap, LineHeight = 22 };
    private static Button ActionButton(string text) => new() {
        Content = text, Padding = new Thickness(16, 8, 16, 8), Margin = new Thickness(8, 0, 0, 0)
    };

    internal UpdateWindow(ManualUpdate updates)
    {
        this.updates = updates;
        Title = "Uneekor Link 업데이트";
        Width = Math.Min(490, SystemParameters.WorkArea.Width);
        MaxHeight = SystemParameters.WorkArea.Height * 0.92;
        SizeToContent = SizeToContent.Height;
        ResizeMode = ResizeMode.CanMinimize;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        FontSize = 14;
        FontFamily = new FontFamily("Segoe UI, Malgun Gothic");
        TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
        var root = new DockPanel();
        var actions = new StackPanel {
            Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 20, 0, 0)
        };
        DockPanel.SetDock(actions, Dock.Bottom);
        root.Children.Add(actions);
        var body = new StackPanel();
        root.Children.Add(new ScrollViewer { Content = body, VerticalScrollBarVisibility = ScrollBarVisibility.Auto });
        Content = new Border { Child = root, Padding = new Thickness(24), Background = SystemColors.WindowBrush };
        body.Children.Add(new TextBlock {
            Text = Title, FontSize = 22, FontWeight = FontWeights.SemiBold, Margin = new Thickness(0, 0, 0, 16)
        });
        void Row(string label, TextBlock text)
        {
            var row = new DockPanel { Margin = new Thickness(0, 2, 0, 2) };
            row.Children.Add(new TextBlock { Text = label, Width = 140, LineHeight = 22, Foreground = SystemColors.GrayTextBrush });
            row.Children.Add(text);
            body.Children.Add(row);
        }
        Row("실행 버전", running);
        Row("이 PC의 대상 버전", target);
        Row("마지막 확인", last);
        body.Children.Add(new TextBlock { Text = "변경 사항", FontWeight = FontWeights.SemiBold,
            Margin = new Thickness(0, 18, 0, 6) });
        body.Children.Add(new Border {
            Child = new ScrollViewer { Content = notes, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, MaxHeight = 132 },
            Padding = new Thickness(12), CornerRadius = new CornerRadius(5), Background = SystemColors.ControlBrush
        });
        message.Margin = new Thickness(0, 16, 0, 0);
        body.Children.Add(message);
        actions.Children.Add(refresh);
        actions.Children.Add(apply);
        apply.Background = new SolidColorBrush(Color.FromRgb(23, 80, 166));
        apply.IsEnabledChanged += (_, _) => apply.Foreground = apply.IsEnabled ? Brushes.White : SystemColors.GrayTextBrush;
        apply.BorderThickness = new Thickness(0);
        refresh.Click += (_, _) => Start(null);
        apply.Click += (_, _) => { if (view.Offer is { } offer) Start(offer); };
        Closing += (_, e) => {
            if (Dispatcher.HasShutdownStarted) return;
            e.Cancel = true;
            Hide();
        };
    }

    internal void Open()
    {
        if (stopping) return;
        if (!Headless)
        {
            Show();
            WindowState = WindowState.Normal;
            Activate();
        }
        Start(null);
    }

    private void Start(UpdateOffer? offer)
    {
        if (!stopping && operation.IsCompleted) operation = Perform(offer);
    }

    internal async Task Shutdown()
    {
        // Disabling the standalone watcher can remove its settings during a manual update.
        // Keep watch.lock and the retry event alive until the replacement has finished.
        stopping = true;
        await operation;
        Dispatcher.BeginInvokeShutdown(DispatcherPriority.Send);
    }

    private async Task Perform(UpdateOffer? offer)
    {
        refresh.IsEnabled = apply.IsEnabled = false;
        message.Text = offer == null ? "이 PC의 업데이트를 확인하고 있습니다." :
            "배포 정보를 다시 확인하고 업데이트합니다. 새 버전의 정상 작동 확인에 약 2분이 걸릴 수 있습니다.";
        view = await Task.Run(() => updates.Run(offer));
        running.Text = view.Running ?? "확인 불가";
        target.Text = view.Target ?? (view.Checked == null ? "확인 불가" : "없음");
        if (view.Target != null && view.Required) target.Text += " · 필수 배포";
        if (view.Checked is { } time) last.Text = time.ToString("yyyy-MM-dd HH:mm:ss");
        else if (last.Text.Length == 0) last.Text = "확인 기록 없음";
        notes.Text = view.Notes ?? "등록된 변경 사항이 없습니다.";
        message.Text = Message(view.State, view.Required);
        refresh.IsEnabled = true;
        apply.IsEnabled = view.Offer != null;
    }

    private static string Message(string state, bool required) => state switch {
        "available" => "업데이트 중에는 원격 제어가 잠시 중단됩니다.",
        "current" => "이 PC에 지정된 버전을 사용 중입니다.",
        "verified" => "업데이트를 마쳤습니다. 새 버전의 정상 작동을 확인했습니다.",
        "unassigned" or "ready" => "이 PC에 지정된 업데이트가 없습니다.",
        "stopped" => "현재 배포가 중지되었습니다.",
        "changed" => "배포 대상이나 PC 상태가 바뀌었습니다. 다시 확인한 뒤 진행해 주세요.",
        "launcher" when required => "런처가 실행 중입니다.\n트레이에서도 런처를 종료하면 필수 배포를 다시 확인해 자동 적용합니다.",
        "launcher" => "런처가 실행 중입니다.\n트레이에서도 런처를 종료하면 1분마다 확인해 자동 적용합니다.",
        "game" when required => "게임을 종료하면 필수 배포를 다시 확인해 자동 적용합니다.",
        "game" => "게임을 종료하면 1분 간격으로 확인해 자동 적용합니다.",
        "session" => "Windows 잠금을 해제하면 자동으로 다시 확인합니다.",
        "storage" => "설치 공간이 부족합니다. 디스크 공간을 확보하면 자동으로 다시 확인합니다.",
        "busy" => "PC 사용이 끝나고 교체가 가능해지면 자동으로 다시 시도합니다.",
        "waiting" => "Agent 연결과 실행 상태를 확인한 뒤 자동으로 다시 시도합니다.",
        "unregistered" => "런처의 Uneekor Link 설정에서 먼저 이 PC를 등록해 주세요.",
        "reverted" => "새 버전을 시작하지 못해 이전 버전으로 복구했습니다.",
        "manual" or "blocked" => "이 버전을 적용할 수 없습니다. 관리자에게 설치 상태를 문의해 주세요.",
        "in_use" => "다른 확인이나 설치가 진행 중입니다. 잠시 후 다시 확인해 주세요.",
        "unsupported" => "서버가 수동 조회를 지원하지 않습니다. 자동 업데이트는 계속됩니다.",
        "offline" => "서버에 연결하지 못했습니다. 네트워크 연결을 확인한 뒤 다시 시도해 주세요.",
        "failed" => "업데이트를 완료하지 못했습니다. 자동으로 다시 확인합니다.",
        _ => "설정이나 업데이트 정보를 검증하지 못했습니다. 관리자에게 문의해 주세요."
    };
}
