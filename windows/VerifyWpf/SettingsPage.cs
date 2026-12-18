using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using UneekorLauncher.ViewModels;
using UneekorLauncher.WebViewModule;
using ZXing;

internal sealed class SettingsPage(MainWebViewModel bridge, string folder, CancellationToken stop, Window? host = null) : IDisposable
{
    private const string Url = "https://app.local/settings/link/";
    private const string Qr = "document.querySelector('main img[src^=\"data:image/png\"]')";
    private const string Owner = "document.body.innerText.includes('on****@example.com')";
    private const string Ready = "document.querySelector('#link-pc-name')";
    private const string ExistingPc = "!document.querySelector('form') && document.body.innerText.includes('Link Owner') && document.querySelector('main section button')";
    private const string Registered = "!document.querySelector('[role=timer]') && document.body.innerText.includes('Link Owner')" +
        " && document.body.innerText.includes('Link QA') && document.body.innerText.includes('연결됨') && " + Owner;
    private readonly Window panel = host ?? new Window {
        ShowActivated = false, ShowInTaskbar = false, Opacity = 0, Width = 1440, Height = 810
    };
    private readonly WebView2 view = new();
    private int messages;

    internal async Task Load()
    {
        panel.Content = view;
        panel.Show();
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "profile"),
            new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-component-update " +
                "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"));
        await view.EnsureCoreWebView2Async(env);
        var web = view.CoreWebView2;
        bridge.WebViewMain = view;
        WebViewStaticHost.CurrentServerUrl = Url;
        web.Settings.AreDevToolsEnabled = false;
        web.NavigationStarting += (_, e) => e.Cancel = e.Uri != Url;
        web.NewWindowRequested += (_, e) => e.Handled = true;
        web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        web.WebResourceRequested += (_, e) =>
        {
            // Only this test bundle is served. No dev server, external accounts or network assets.
            string? file = e.Request.Uri switch { Url => "index.html", Url + "app.js" => "app.js", _ => null };
            var mime = file == "app.js" ? "text/javascript" : "text/html";
            e.Response = file == null ? env.CreateWebResourceResponse(null, 404, "Not found", "") :
                env.CreateWebResourceResponse(File.OpenRead(Path.Combine(folder, file)), 200, "OK",
                    "Content-Type: " + mime + "; charset=utf-8\r\nCache-Control: no-store");
        };
        var receive = typeof(MainWebViewModel).GetMethod("CoreWebView2_WebMessageReceived",
            BindingFlags.Instance | BindingFlags.NonPublic)!
            .CreateDelegate<EventHandler<CoreWebView2WebMessageReceivedEventArgs>>(bridge);
        web.WebMessageReceived += (sender, e) =>
        {
            messages++;
            using var message = JsonDocument.Parse(e.WebMessageAsJson);
            var request = message.RootElement;
            if (request.GetProperty("module").GetString() != "advanced") return;
            switch (request.GetProperty("action").GetString())
            {
                case "linkSettings": receive(sender, e); break;
                case "getLauncherInfo":
                    web.PostWebMessageAsString(JsonSerializer.Serialize(new {
                        requestId = request.GetProperty("requestId").GetString(), status = "ok",
                        message = "getLauncherInfo", data = new Protocol.LauncherInfo { Version = "Test" }
                    }, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
                    break;
            }
        };
        await web.AddScriptToExecuteOnDocumentCreatedAsync("""
            window.addEventListener('error', e => window.testError = e.error?.name ?? 'ScriptError');
            """);
        web.Navigate(Url);
        await Wait(host == null ? Ready : $"({Ready}) || ({ExistingPc})");
    }

    private async Task Wait(string condition)
    {
        using var retry = CancellationTokenSource.CreateLinkedTokenSource(stop);
        retry.CancelAfter(TimeSpan.FromSeconds(15));
        while (await view.ExecuteScriptAsync("Boolean(" + condition + ")") != "true")
        {
            if (retry.IsCancellationRequested)
            {
                var state = await view.ExecuteScriptAsync("""
                    ({ error: window.testError, loaded: !!document.querySelector('main'), form: !!document.querySelector('form'),
                       rendered: !!document.querySelector('section'), alert: !!document.querySelector('[role=alert]'),
                       qr: !!document.querySelector('main img'), timer: !!document.querySelector('[role=timer]') })
                    """);
                Console.Error.WriteLine($"WebView2 timeout. Messages={messages}, state={state}");
                throw new TimeoutException();
            }
            await Task.Delay(100, stop);
        }
    }

    internal async Task CheckGameNavigation(Window window)
    {
        // Enter at the verified-window boundary, without starting a game or accessing a monitor.
        var confirm = window.GetType().GetMethod("ConfirmGameForLink", BindingFlags.NonPublic | BindingFlags.Instance)!;
        async Task Confirm(string product, bool existing)
        {
            var task = (Task)confirm.Invoke(window, [product, existing])!;
            await task;
            var result = task.GetType().GetProperty("Result")!.GetValue(task)!;
            var kind = (string)result.GetType().GetProperty("kind")!.GetValue(result)!;
            if (kind != product + (existing ? "_already_running" : "_running") ||
                UneekorLauncher.Software.Application.Running == existing)
                throw new InvalidOperationException($"Unexpected game observation for {product}");
        }

        var starts = 0;
        foreach (var (product, model) in new[] {
            ("gameday", "Gameday"), ("view", "View"), ("refine_plus", "RefinePlus"), ("aimy", "Aimy") })
        {
            await Confirm(product, true);
            await Wait($"window.starts.length === {starts} && window.gameRoutes.length === {2 * starts} && window.runningGame() === null");
            await Confirm(product, false);
            starts++;
            await Wait($"""
                window.starts.length === {starts} && window.starts.at(-1).event === 'turnOn'
                && window.starts.at(-1).result === 'ok' && window.starts.at(-1).software === '{model}'
                && window.runningGame() === '{model}' && window.gameRoutes.length === {2 * starts - 1}
                && window.gameRoutes.at(-1) === 'push /running?software={model}'
                """);

            UneekorLauncher.Software.Application.Running = false;
            bridge.LauncherUpdateNotification(new Protocol.UpdateNotificationInfo { Name = model, status = "exit" });
            await Wait($"window.runningGame() === null && window.gameRoutes.length === {2 * starts} && window.gameRoutes.at(-1) === 'replace /home'");
        }
    }

    internal async Task SwitchAccount(string uid)
    {
        await view.ExecuteScriptAsync($"window.switchLauncherAccount({JsonSerializer.Serialize(uid)})");
        await Wait(Registered + " && !" + Qr);
    }

    internal async Task ShowRegistration()
    {
        // An external trial keeps its PC registration between sessions. Let the owner
        // request a new sharing QR explicitly instead of repeating initial registration.
        if (host != null && await view.ExecuteScriptAsync($"Boolean({ExistingPc})") == "true") return;
        await Wait(Ready);
        await view.ExecuteScriptAsync("""
            (() => {
                const input = document.querySelector('#link-pc-name');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Link QA');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()
            """);
        await view.ExecuteScriptAsync("document.querySelector('form button[type=submit]').click()");
        await Wait(Qr + "?.naturalWidth > 0 && document.querySelector('[role=timer]')");
    }

    internal async Task<string> Step(string step)
    {
        switch (step)
        {
            case "register":
                await ShowRegistration();
                return await Scan(false);
            case "cancel":
                await view.ExecuteScriptAsync("document.querySelector('main section button').click()");
                await Wait(Ready + " && !" + Qr);
                break;
            case "claim":
                await Wait("!" + Qr + " && document.body.innerText.includes('Link Owner 등록 확인') && " +
                    "document.body.innerText.includes('Link QA') && " + Owner);
                break;
            case "confirm":
                await view.ExecuteScriptAsync("Array.from(document.querySelectorAll('main button')).find(b=>b.innerText.trim()==='Owner로 등록').click()");
                await Wait(Registered);
                break;
            case "share":
                await Wait(Registered);
                await view.ExecuteScriptAsync("document.querySelector('main section button').click()");
                return await Scan(true);
            case "registered": await Wait(Registered); break;
            default: throw new InvalidDataException();
        }
        return "ok";
    }

    private async Task<string> Scan(bool shared)
    {
        await Wait(Qr + "?.naturalWidth > 0 && document.querySelector('[role=timer]') && " +
            "document.body.innerText.includes('Link QA') && " + (shared ? Owner : "!(" + Owner + ")"));
        var encoded = JsonSerializer.Deserialize<string>(await view.ExecuteScriptAsync(Qr + ".src.split(',')[1]"));
        using var stream = new MemoryStream(Convert.FromBase64String(encoded!));
        var frame = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
        var bitmap = new FormatConvertedBitmap(frame, PixelFormats.Bgra32, null, 0);
        var pixels = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
        bitmap.CopyPixels(pixels, bitmap.PixelWidth * 4, 0);
        var reader = new BarcodeReaderGeneric { Options = { PureBarcode = true } };
        return reader.Decode(pixels, bitmap.PixelWidth, bitmap.PixelHeight, RGBLuminanceSource.BitmapFormat.BGRA32).Text;
    }

    public void Dispose()
    {
        if (!panel.IsLoaded) return;
        view.Dispose();
        panel.Close();
    }
}
