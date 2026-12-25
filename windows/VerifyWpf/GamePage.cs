#if GAME_UPDATE_TRIAL
using System.IO;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using UneekorLauncher.Link.GameUpdates;

internal sealed class GamePage(Window window, string folder, CancellationToken stop) : IDisposable
{
    private const string Url = "https://app.local/launcher/";
    private readonly WebView2 view = new();
    private UpdateStatus? state;
    private object? job;
    private bool connected;
    private bool resumed;
    private string installed = "1.0.0";
    private string target = "1.1.0";
    private object[] monitors = [new { status = "activated", serialNumber = "fixture", model = "EYEMINI" }];
#if GAME_INSTALL_TRIAL
    private const bool signedTrial = true;
#else
    private const bool signedTrial = false;
#endif
    private int external, mutations;
    internal bool Ready { get; private set; }

    internal async Task Open()
    {
#if LAUNCHER_DOWNLOADS
        // The remote transfer page must work without the manual preview's simulated sensor.
        if (DownloadView != null) monitors = [];
        if (RemoteUpdaterTrial.Enabled || DownloadView != null)
        {
            installed = Fixture.Old;
            target = Fixture.New;
        }
#endif
        window.Title = "Uneekor Link · GameDay 025";
        window.ShowInTaskbar = true;
        window.Width = Math.Min(SystemParameters.WorkArea.Width, 1360);
        window.Height = Math.Min(SystemParameters.WorkArea.Height, 840);
        window.Left = (SystemParameters.WorkArea.Width - window.Width) / 2;
        window.Top = (SystemParameters.WorkArea.Height - window.Height) / 2;
        window.Content = view;
        window.Show();
        var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "home-profile"),
            new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-component-update " +
                "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows"));
        await view.EnsureCoreWebView2Async(env);
        var web = view.CoreWebView2;
        web.Settings.AreDevToolsEnabled = false;
        web.Settings.AreDefaultContextMenusEnabled = false;
        web.NavigationStarting += (_, e) => { e.Cancel = e.Uri != Url; connected = false; };
        web.NewWindowRequested += (_, e) => e.Handled = true;
        web.DownloadStarting += (_, e) => { e.Cancel = true; mutations++; };
        var files = JsonSerializer.Deserialize<Dictionary<string, string[]>>(
            File.ReadAllBytes(Path.Combine(folder, "home.json")))!;
        web.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
        web.WebResourceRequested += (_, e) =>
        {
            var uri = new Uri(e.Request.Uri);
            if (uri.GetLeftPart(UriPartial.Authority) != "https://app.local") external++;
            else if (e.Request.Method == "GET" && files.TryGetValue(uri.AbsolutePath, out var asset))
            {
                e.Response = env.CreateWebResourceResponse(File.OpenRead(Path.Combine(folder, asset[0])), 200, "OK",
                    "Content-Type: " + asset[1] + "\r\nCache-Control: no-store\r\nContent-Security-Policy: " +
                    "default-src 'self'; connect-src 'none'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'");
                return;
            }
            e.Response = env.CreateWebResourceResponse(null, 404, "Not found", "");
        };
        web.WebMessageReceived += (_, e) =>
        {
            if (e.Source != Url || web.Source != Url || !Ready) return;
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var input = doc.RootElement;
            if (!input.TryGetProperty("action", out var value)) return;
            var action = value.GetString();
#if LAUNCHER_DOWNLOADS
            if (action == "linkDownload" && DownloadView != null && connected &&
                input.TryGetProperty("param", out var dataElement) &&
                dataElement.Deserialize<ViewRequest>() is { } request && request.viewId != Guid.Empty)
            {
                DownloadView(request.viewId, request.operation, request.ownerUid, request.jobId, request.seq,
                    request.snapshot ? input.GetProperty("requestId").GetString() : null);
                return;
            }
#endif
            if (action == "gameTrialReady")
            {
                connected = true;
                Notify();
                return;
            }
            // No fallback to MainWebViewModel's manual update, setup, device or game handlers.
            object? data = action switch
            {
                "getHomeAdvancedSettings" => new { settings = Array.Empty<object>() },
                "commonSettings" => new { software = new[] { "View", "Gameday", "Aimy" }
                    .Select((name, index) => new { name, index }) },
                "refreshLaunchMonitor" => new { launchMonitorInfo = monitors },
                "getThirdPartySettings" => new { settings = new { common = new { }, software = Array.Empty<object>() } },
                "getSoftwareSettings" => Software(),
                _ => null
            };
            if (data == null) mutations++;
            if (input.TryGetProperty("requestId", out var requestId))
                Post(new { requestId, status = data == null ? "error" : "ok", message = action, data });
        };
        await web.AddScriptToExecuteOnDocumentCreatedAsync("""
            window.addEventListener('error', e => window.trialError = e.error?.name ?? 'ScriptError');
            """);
        Ready = true;
        web.Navigate(Url);
        await WaitForHome();
    }

    private object Software()
    {
        var complete = state?.Phase == UpdatePhase.Completed;
        return new { settings = new { softwareList = new[] { new {
            name = "Gameday", isInstalled = true, updateStatus = complete ? "none" : "required",
            additionalSoftware = "", withView = (string?)null, display = new { hasDualMonitor = true },
            version = new {
                installed = new { label = "current", version = installed, stage = "release", url = (string?)null },
                release = new { label = "latest", version = target, stage = "release", url = "mock:" + target },
                beta = (string?)null
            }
        } } } };
    }

    private void Post(object message) => view.CoreWebView2.PostWebMessageAsString(JsonSerializer.Serialize(message));

    internal void NotifyDownload(string message)
    {
        if (Ready && connected && view.CoreWebView2?.Source == Url) view.CoreWebView2.PostWebMessageAsString(message);
    }

#if LAUNCHER_DOWNLOADS
    private sealed record ViewRequest(Guid viewId, string? operation, string? ownerUid, string? jobId, long? seq,
        bool snapshot = false);
    internal Action<Guid, string?, string?, string?, long?, string?>? DownloadView { get; set; }

    internal async Task ClickTransfer(string step)
    {
        var (panel, label) = step switch
        {
            "transferPause" => ("home", "다운로드 일시정지"),
            "transferResume" => ("settings", "다운로드 재개"),
            "transferCancel" => ("settings", "다운로드 취소"),
            _ => throw new InvalidOperationException()
        };
        var clicked = await view.ExecuteScriptAsync($$"""
            (() => {
                const buttons = document.querySelectorAll('[data-native-{{panel}}] button[aria-label="{{label}}"]');
                if (buttons.length !== 1 || buttons[0].disabled || !buttons[0].getClientRects().length) return false;
                buttons[0].click();
                return true;
            })()
            """);
        if (clicked != "true") throw new InvalidOperationException("Missing transfer control: " + step);
    }

    private int installReads;
    private readonly List<string> installActions = new();
    private readonly System.Windows.Threading.DispatcherTimer refresh = new() { Interval = TimeSpan.FromMilliseconds(180) };
    private Func<DownloadCall, Guid, JsonElement>? readCurrent;
    private (DownloadCall Call, Guid Session)? watched;

    // The phone can sleep after sending start. Read only the local journal owner,
    // never submit a second action or poll for an installation decision here.
    internal void Watch(UneekorLauncher.Software.Updates.LauncherInstall install, CancellationToken ended)
    {
        refresh.Stop();
        refresh.Tick -= ShowCurrent;
        watched = null;
        readCurrent = (call, session) => ended.IsCancellationRequested ? default : install.Handle(call, session);
        refresh.Tick += ShowCurrent;
    }

    private void ShowCurrent(object? sender, EventArgs args)
    {
        if (watched is not { } target || readCurrent == null || stop.IsCancellationRequested || !Ready)
        {
            refresh.Stop();
            return;
        }
        if (!connected) return;
        var read = target.Call with { call_id = Guid.NewGuid(), request = null,
            expires_at_ms = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 1000 };
        var result = readCurrent(read, target.Session);
        if (result.ValueKind == JsonValueKind.Object && result.TryGetProperty("job", out var current)
            && current.ValueKind == JsonValueKind.Object) ShowInstall(current);
        else refresh.Stop();
    }

    internal void ObserveInstall(DownloadCall call, JsonElement snapshot, Guid session)
    {
        if (!Ready || !connected || view.CoreWebView2?.Source != Url) return;
        if (call.request == null) installReads++;
        else installActions.Add(call.request.action);
        if (snapshot.ValueKind != JsonValueKind.Object || call.replay_job_id.HasValue) return;
        if (readCurrent != null)
        {
            watched = (call, session);
            refresh.Start();
            ShowCurrent(null, EventArgs.Empty);
            return;
        }
        ShowInstall(snapshot);
    }

    private void ShowInstall(JsonElement snapshot)
    {
        var id = snapshot.GetProperty("job_id").GetString()!;
        var release = snapshot.GetProperty("release_id").GetString()!;
        var seq = snapshot.GetProperty("seq").GetInt64();
        var phase = Enum.Parse<UpdatePhase>(snapshot.GetProperty("phase").GetString()!.Replace("_", ""), true);
        if (phase is UpdatePhase.Completed or UpdatePhase.Failed or UpdatePhase.Stopped or UpdatePhase.RepairRequired)
            refresh.Stop();
        if (state?.JobId == id && state.Seq >= seq) return;
        if (state == null)
        {
            installed = release.StartsWith("fixture-gameday-setup-", StringComparison.Ordinal)
                ? "미설치" : Fixture.Old;
            target = Fixture.New;
        }
        Update(new(id, release, seq, phase, snapshot.GetProperty("received").GetInt64(),
            snapshot.GetProperty("total").GetInt64(), snapshot.GetProperty("reason").GetString(),
            snapshot.GetProperty("version").GetString()), snapshot);
    }
#endif

    internal void Update(UpdateStatus status, object snapshot)
    {
        if (state?.JobId != status.JobId)
        {
            resumed = false;
            if (signedTrial && installed == "1.1.0") target = "1.2.0";
        }
        else if (state.Phase is UpdatePhase.Paused or UpdatePhase.Interrupted &&
                 status.Phase == UpdatePhase.Downloading) resumed = true;
        state = status;
        if (status.Phase == UpdatePhase.Completed && status.Version != null) installed = status.Version;
        job = snapshot;
        Notify();
    }

    private void Notify()
    {
        if (!connected || !Ready || view.CoreWebView2.Source != Url) return;
        Post(new { status = "notification", message = "gameTrial", data = job, resumed, signedTrial, installed });
        if (state == null) return;
        string status = state.Phase switch
        {
            UpdatePhase.Downloading or UpdatePhase.Paused or UpdatePhase.Interrupted => "Downloading",
            UpdatePhase.Verifying or UpdatePhase.Permitted => "Initializing",
            UpdatePhase.Installing or UpdatePhase.Checking or UpdatePhase.Unknown => "Installing",
            UpdatePhase.Completed => "Completed",
            UpdatePhase.Stopped when state.Reason == "canceled" => "Canceled",
            _ => "Failed",
        };
        string? installPhase = state.Phase switch
        {
            UpdatePhase.Installing => "installing",
            UpdatePhase.Checking => "checking",
            UpdatePhase.Failed or UpdatePhase.RepairRequired => "failed",
            _ => null
        };
        Post(new { requestId = "", status = "notification", message = "downloadNotification", data = new {
            name = "Gameday", status, text = "", percentage = state.Percent,
            downloadedData = state.Received + " B", totalData = state.Total + " B", installPhase
        } });
    }

    private async Task WaitForHome()
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
        timeout.CancelAfter(15000);
        while (!connected || await view.ExecuteScriptAsync("!!document.querySelector('[aria-label=\"코스 플레이 시작\"]')") != "true")
        {
            if (timeout.IsCancellationRequested)
            {
                Console.Error.WriteLine(await ReadCard());
                throw new TimeoutException();
            }
            await Task.Delay(100, stop);
        }
    }

    internal async Task Reload()
    {
        connected = false;
        view.Reload();
        await WaitForHome();
    }

    internal async Task<string> ReadCard()
    {
        var result = await view.ExecuteScriptAsync("""
            (() => {
                const start = document.querySelector('[aria-label="코스 플레이 시작"]');
                const card = start?.closest('[data-slot="software-card"]') ?? document.querySelector('[data-native-home] [data-slot="software-card"]');
                const rect = card?.getBoundingClientRect();
                const software = document.querySelector('[data-native-settings]');
                return { ...document.querySelector('.trial-home')?.dataset, text: card?.innerText,
                    settingsText: software?.textContent,
                    settingsPercent: software?.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'),
                    footer: document.querySelector('footer')?.innerText, disabled: start?.disabled,
                    remote: { ...card?.querySelector('[data-link-phase]')?.dataset },
                    percent: card?.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow'),
                    visible: !!rect?.width && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 &&
                        rect.bottom <= innerHeight && card.querySelector('img')?.naturalWidth > 0,
                    cards: document.querySelectorAll('[data-slot="software-card"]').length,
                    error: window.trialError };
            })()
            """);
        return JsonSerializer.Serialize(new {
            card = JsonSerializer.Deserialize<JsonElement>(result), external, mutations,
#if LAUNCHER_DOWNLOADS
            installReads, installActions,
#endif
        });
    }

    internal async Task<string> Capture(bool settings = false)
    {
        if (settings)
        {
            await view.ExecuteScriptAsync("document.querySelector('[data-native-home]').hidden = true; document.querySelector('[data-native-settings]').hidden = false");
            await Task.Delay(250, stop);
        }
        try
        {
            using var stream = File.Create(Path.Combine(folder, "home.png"));
            await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, stream);
            return await ReadCard();
        }
        finally
        {
            if (settings)
                await view.ExecuteScriptAsync("document.querySelector('[data-native-settings]').hidden = true; document.querySelector('[data-native-home]').hidden = false");
        }
    }

    internal void CloseSession()
    {
        Ready = connected = false;
        view.Visibility = Visibility.Hidden;
    }

    public void Dispose()
    {
#if LAUNCHER_DOWNLOADS
        refresh.Stop();
        refresh.Tick -= ShowCurrent;
#endif
        view.Dispose();
    }
}
#endif
