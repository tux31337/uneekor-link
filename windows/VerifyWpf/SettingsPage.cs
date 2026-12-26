using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Newtonsoft.Json.Linq;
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
    private string? settingsView;

    internal async Task Load(bool offline = false)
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
                case "linkSettings":
                    settingsView = request.GetProperty("param").GetProperty("viewId").GetString();
                    receive(sender, e);
                    break;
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
        if (offline)
            await Wait("document.querySelector('[role=alert]') && !" + Qr);
        else
            await Wait(host == null ? Ready : $"({Ready}) || ({ExistingPc})");
    }

    // Hold the pipe continuation until the real WebView or account has changed.
    // Only the request uses this context. The dispatcher keeps processing navigation.
    private sealed class DeferredReply(SynchronizationContext ui) : SynchronizationContext
    {
        internal readonly TaskCompletionSource Resume = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override void Post(SendOrPostCallback callback, object? state) =>
            _ = Resume.Task.ContinueWith(_ => ui.Post(callback, state), TaskScheduler.Default);
    }

    internal async Task CheckSettingsReplies(Func<Task>? signInAgain = null)
    {
        const string otherPage = "https://app.local/settings/";
        const string otherOrigin = "https://other.invalid/settings/link/";
        var reply = typeof(MainWebViewModel).GetMethod("ReplyToLinkSettings", BindingFlags.Instance | BindingFlags.NonPublic)!
            .CreateDelegate<Func<string, Protocol.WebMessageReceived, Task>>(bridge);
        var model = bridge.MainViewModel.MainModel;
        var owner = model.AccountOwner;
        // A status request under a new ID would replace the Agent's last displayed view.
        var viewId = settingsView ?? throw new InvalidOperationException("Missing settings view");
        Task Request(string id, string source = Url, string? uid = null) =>
            reply(source, new Protocol.WebMessageReceived("advanced", "linkSettings",
                JObject.FromObject(new { ownerUid = uid ?? owner.Uid, viewId, operation = "status" }))
                { RequestId = "probe-" + id });

        async Task DuringRequest(string id, Func<Task> change)
        {
            var ui = SynchronizationContext.Current!;
            var held = new DeferredReply(ui);
            Task pending;
            SynchronizationContext.SetSynchronizationContext(held);
            try { pending = Request(id); }
            finally { SynchronizationContext.SetSynchronizationContext(ui); }
            if (pending.IsCompleted) throw new InvalidOperationException("Expected an in-flight settings request");
            try { await change(); }
            finally { held.Resume.SetResult(); }
            await pending.WaitAsync(stop);
        }

        await view.ExecuteScriptAsync("""
            window.probeReplies = [];
            window.chrome.webview.addEventListener('message', function record(e) {
                const {requestId, status, data} = JSON.parse(e.data);
                if (!requestId?.startsWith('probe-')) return;
                window.probeReplies.push([requestId, status, data != null, !!data?.qrPng]);
                if (requestId === 'probe-end') window.chrome.webview.removeEventListener('message', record);
            });
            """);
        if (signInAgain != null)
        {
            await DuringRequest("previous-login", signInAgain);
            await Request("end");
            await Wait("window.probeReplies.some(r => r[0] === 'probe-end')");
            if (await view.ExecuteScriptAsync("window.probeReplies") !=
                """[["probe-end","ok",true,false]]""")
                throw new InvalidOperationException("Unexpected reply across sign-in");
            return;
        }
        await Request("source", otherOrigin);
        try
        {
            WebViewStaticHost.CurrentServerUrl = otherOrigin;
            await Request("current-origin", otherOrigin);
        }
        finally { WebViewStaticHost.CurrentServerUrl = Url; }
        await Request("page", otherPage);
        await Request("owner", uid: "other");
        await DuringRequest("navigated", () => view.ExecuteScriptAsync($"history.replaceState(null, '', '{otherPage}')"));
        await Request("current-page");
        await view.ExecuteScriptAsync($"history.replaceState(null, '', '{Url}')");
        try
        {
            await DuringRequest("switched", () =>
            {
                model.AccountOwner = new UneekorLauncher.Models.AccountModel { Uid = "other" };
                return Task.CompletedTask;
            });
        }
        finally { model.AccountOwner = owner; }

        // Wait for a valid QR reply after all earlier posts. Never return its contents to the driver.
        await Request("end");
        await Wait("window.probeReplies.some(r => r[0] === 'probe-end')");
        if (await view.ExecuteScriptAsync("window.probeReplies") !=
            """[["probe-owner","error",false,false],["probe-end","ok",true,true]]""")
            throw new InvalidOperationException("Unexpected settings reply");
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
        // Select the scope by heading because several rows use the same button label.
        const string games = "Array.from(document.querySelectorAll('main h3')).find(h=>h.innerText.trim()==='게임 제어 공유')?.parentElement.parentElement.querySelector('button')";
        switch (step)
        {
            case "settingsGuards":
                await CheckSettingsReplies();
                break;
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
                await ClickButton("QR 코드 만들기");
                return await Scan(true);
            case "allowOwnerManagement":
                await ClickButton("원격 관리 승인");
                await Wait("document.body.innerText.includes('원격 관리 승인됨')");
                break;
            case "allowDownload" or "revokeDownload" or "allowInstall" or "revokeInstall" or "allowExit" or "revokeExit":
                var heading = step.EndsWith("Download") ? "Member 게임 다운로드" :
                    step.EndsWith("Install") ? "Member 설치·업데이트" : "Member 런처 완전 종료";
                var control = games.Replace("게임 제어 공유", heading);
                var prior = step.StartsWith("allow") ? "공유 승인" : "공유 회수";
                var expected = step.StartsWith("allow") ? "공유 회수" : "공유 승인";
                await Wait($"({control})?.innerText.trim()==='{prior}' && !({control}).disabled");
                await view.ExecuteScriptAsync($"({control}).click()");
                await Wait($"({control})?.innerText.trim()==='{expected}'");
                break;
            case "allowGames":
            case "revokeGames":
                var before = step == "allowGames" ? "공유 승인" : "공유 회수";
                var after = step == "allowGames" ? "공유 회수" : "공유 승인";
                await Wait($"({games})?.innerText.trim()==='{before}' && !({games}).disabled");
                await view.ExecuteScriptAsync($"({games}).click()");
                await Wait($"({games})?.innerText.trim()==='{after}'");
                break;
            case "registered": await Wait(Registered); break;
            default: throw new InvalidDataException();
        }
        return "ok";
    }

    private async Task ClickButton(string label)
    {
        var button = $"Array.from(document.querySelectorAll('main button')).find(b=>b.innerText.trim()==='{label}'&&!b.disabled)";
        await Wait($"Boolean({button})");
        await view.ExecuteScriptAsync($"({button}).click()");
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
