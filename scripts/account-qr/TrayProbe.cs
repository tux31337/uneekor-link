using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using UneekorLauncher.Link;
using Forms = System.Windows.Forms;

namespace Uneekor.Link.Updates;

// Only linked into the standalone Debug tool. Exercise the actual menu and WPF buttons
// without opening test windows or sending desktop input to another user's applications.
internal sealed partial class UpdateTray
{
    partial void AttachProbe(UpdateWindow window, Forms.ToolStripItem check)
    {
        if (!AgentPipe.Config.StartsWith(Path.Combine(Path.GetTempPath(), "uneekor-link-smoke-"),
                StringComparison.OrdinalIgnoreCase)) return;
        var mode = Environment.GetEnvironmentVariable("LINK_TEST_TRAY");
        window.Headless = mode != "preview";
        if (mode != "1") return;
        _ = Task.Run(async () => {
            try
            {
                while (Console.ReadLine() is { } action)
                    await (await window.Dispatcher.InvokeAsync(() => window.Click(action, check)));
            }
            catch (Exception e) { Console.WriteLine("tray " + JsonSerializer.Serialize(new { error = e.Message })); }
        });
    }
}

internal sealed partial class UpdateWindow
{
    internal async Task Click(string action, Forms.ToolStripItem check)
    {
        if (action == "check") check.PerformClick();
        else if (action == "apply" && apply.IsEnabled) apply.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        else throw new InvalidOperationException(action);
        if (apply.IsEnabled || refresh.IsEnabled) throw new InvalidOperationException("buttons active during request");
        await operation;
        RenderPreview();
        var agents = Process.GetProcessesByName("UneekorLinkAgent");
        try
        {
            var path = AgentPipe.Load().Agent;
            var pid = agents.Single(p => !p.HasExited && string.Equals(p.MainModule?.FileName, path,
                StringComparison.OrdinalIgnoreCase)).Id;
            Console.WriteLine("tray " + JsonSerializer.Serialize(new {
                state = view.State, running = running.Text, target = target.Text, notes = notes.Text,
                @checked = last.Text, enabled = apply.IsEnabled, message = message.Text, pid
            }));
        }
        finally { foreach (var agent in agents) agent.Dispose(); }
    }

    private void RenderPreview()
    {
        var panel = (Border)Content;
        panel.Measure(new Size(Width, MaxHeight));
        panel.Arrange(new Rect(0, 0, Width, panel.DesiredSize.Height));
        panel.UpdateLayout();
        var image = new RenderTargetBitmap((int)Math.Ceiling(panel.ActualWidth), (int)Math.Ceiling(panel.ActualHeight),
            96, 96, PixelFormats.Pbgra32);
        image.Render(panel);
        var png = new PngBitmapEncoder();
        png.Frames.Add(BitmapFrame.Create(image));
        using var stream = File.Create(Path.Combine(AppContext.BaseDirectory, $"tray-{view.State}.png"));
        png.Save(stream);
    }
}
