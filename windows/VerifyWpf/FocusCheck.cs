using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using UneekorLauncher.Views;

internal static class FocusCheck
{
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    internal static async Task Run(MainWindow launcher, IntPtr handle, CancellationToken stop)
    {
        var execute = typeof(MainWindow).GetMethod("ExecuteForLinkAsync", BindingFlags.NonPublic | BindingFlags.Instance)!;
        var actionType = execute.GetParameters()[1].ParameterType;
        var other = new Window { Width = 180, Height = 95, Title = "Link focus test", ShowInTaskbar = false };
        other.Show();
        var foreground = new WindowInteropHelper(other).Handle;
        launcher.ShowActivated = true;
        int activations = 0;
        launcher.Activated += (_, _) => activations++;
        async Task Check(string action, string expected)
        {
            if (GetForegroundWindow() != foreground) throw new InvalidOperationException("Test window is not active");
            var pending = (Task)execute.Invoke(launcher, [null, Enum.Parse(actionType, action),
                (Func<bool>)(() => true), stop])!;
            await pending.WaitAsync(TimeSpan.FromSeconds(8), stop);
            var result = pending.GetType().GetProperty("Result")!.GetValue(pending)!;
            var kind = (string)result.GetType().GetProperty("kind")!.GetValue(result)!;
            await Task.Delay(300, stop);
            var retained = GetForegroundWindow() == foreground;
            Console.WriteLine($"{action} {kind} state={launcher.WindowState} foregroundRetained={retained} activations={activations}");
            if (kind != expected || !retained || activations != 0 || !launcher.ShowActivated ||
                new WindowInteropHelper(launcher).Handle != handle)
                throw new InvalidOperationException("Unexpected window or activation");
        }
        await Check("Open", "window_visible");
        await Check("Minimize", "window_minimized");
        await Check("Maximize", "window_maximized");
        await Check("Minimize", "window_minimized");
        await Check("Open", "window_visible");
        if (launcher.WindowState != WindowState.Maximized) throw new InvalidOperationException("Lost maximized state");
        launcher.Hide();
        await Check("Maximize", "window_maximized");
        await Check("Maximize", "window_maximized");
        if (!launcher.Activate() || GetForegroundWindow() != handle || activations != 1)
            throw new InvalidOperationException("Normal activation is blocked");
        Console.WriteLine("Normal activation restored");
        other.Close();
    }
}
