using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using UneekorLauncher.Link;
using ZXing;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.Resources.Add(typeof(FirstPcWindow), new Style(typeof(FirstPcWindow))
        {
            Setters =
            {
                new Setter(Window.ShowInTaskbarProperty, false),
                new Setter(Window.ShowActivatedProperty, false),
                new Setter(UIElement.OpacityProperty, 0d)
            }
        });
        app.Startup += async (_, _) =>
        {
            try { await Check(app); app.Shutdown(0); }
            catch (Exception error)
            {
                Console.Error.WriteLine($"WPF check failed ({error.GetType().Name} {(error as HttpRequestException)?.StatusCode})");
                app.Shutdown(1);
            }
        };
        return app.Run();
    }

    private static async Task Until(Func<Task<bool>> check, string step)
    {
        Console.WriteLine(step);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        // The loopback phone shares a read budget with command lookups.
        while (!await check()) await Task.Delay(400, deadline.Token);
    }

    private static string Env(string key) => Environment.GetEnvironmentVariable(key) ?? throw new InvalidOperationException();

    private static async Task CheckMonitor()
    {
        var barcode = Convert.ToHexString("TEST-A"u8);
        string? Kind(string serial, int model, bool? connected, long age = 0) =>
            MonitorEvidence.FromSensor(4251, serial, model, barcode, connected, age).Kind;
        if (Kind(" test-a ", 4251, true) != "device_connected" ||
            Kind("TEST-A", 4251, false) != "device_disconnected" ||
            Kind("TEST-B", 4251, true) != "device_status_unknown" ||
            Kind("TEST-A", 4221, true) != "device_status_unknown" ||
            Kind("TEST-A", 4251, true, 3001) != null ||
            Kind("TEST-A", 4251, false, 3001) != null ||
            Kind("TEST-A", 4251, false, 3000) != "device_disconnected" ||
            Kind("TEST-B", 4251, false, 3001) != "device_status_unknown" ||
            Kind("TEST-A", 4251, null) != "device_status_unknown") throw new InvalidDataException();

        var selected = new MonitorEvidence(4251, "TEST-A", null);
        var frames = new List<JsonElement>();
        var watcher = new MonitorWatcher(new MonitorSource(
            (allowed, _) => Task.FromResult(allowed() ? selected : new MonitorEvidence(0, null, "start_deadline_elapsed")),
            (_, _, _, _) =>
            {
                selected = selected with { Serial = "TEST-B" };
                return Task.FromResult<bool?>(true);
            }), frame =>
            {
                frames.Add(JsonSerializer.SerializeToElement(frame));
                return Task.CompletedTask;
            });
        if ((await watcher.RefreshAsync(() => false, default)).kind != "start_deadline_elapsed" || frames.Count != 0 ||
            (await watcher.RefreshAsync(() => true, default)).kind != "device_status_unknown" ||
            (await watcher.RefreshAsync(() => true, default)).kind != "device_reachable" ||
            frames.Count != 2 || frames[0].GetProperty("state").GetString() != "unknown" ||
            frames[1].GetProperty("state").GetString() != "reachable" ||
            frames.Any(f => f.EnumerateObject().Count() != 3)) throw new InvalidDataException();

        var locked = new MonitorWatcher(new MonitorSource(
            (_, _) => Task.FromResult(selected),
            (_, _, _, _) =>
            {
                selected = new MonitorEvidence(0, null, "session_locked");
                return Task.FromResult<bool?>(true);
            }), frame =>
            {
                frames.Add(JsonSerializer.SerializeToElement(frame));
                return Task.CompletedTask;
            });
        if ((await locked.RefreshAsync(() => true, default)).kind != "session_locked" ||
            frames.Last().GetProperty("state").GetString() != "unknown") throw new InvalidDataException();
        Console.WriteLine("Checked sensor identity, staleness, deadlines and replacement during a probe");
    }

    private static async Task Check(Application app)
    {
        await CheckMonitor();
        var origin = new Uri(Env("UNEEKOR_LINK_FIRST_PC_ORIGIN"));
        if (origin.Host != "localhost" || !LinkSession.FirstPcEnabled) throw new InvalidOperationException();
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_TEST_ORIGIN", origin.AbsoluteUri);
        if (LinkSession.FirstPcEnabled) throw new InvalidOperationException();
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_TEST_ORIGIN", null);
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_FIRST_PC_ORIGIN", "https://example.invalid");
        if (LinkSession.FirstPcEnabled) throw new InvalidOperationException();
        Environment.SetEnvironmentVariable("UNEEKOR_LINK_FIRST_PC_ORIGIN", origin.AbsoluteUri);
        using var handler = new SocketsHttpHandler { AllowAutoRedirect = false, UseProxy = false };
        handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy
        {
            TrustMode = X509ChainTrustMode.CustomRootTrust,
            CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(Env("UNEEKOR_LINK_FIRST_PC_CA"))) },
            RevocationMode = X509RevocationMode.NoCheck
        };
        using var phone = new HttpClient(handler) { BaseAddress = origin, Timeout = TimeSpan.FromSeconds(5) };
        phone.DefaultRequestHeaders.Add("Authorization", "Bearer " + Env("LINK_PHONE"));
        phone.DefaultRequestHeaders.Add("Client-Id", Env("LINK_PHONE_ID"));
        var session = new LinkSession();
        var uid = Guid.NewGuid().ToString();
        var client = Env("LINK_PC_ID");
        var token = Env("LINK_PC");
        var store = new FirstPc(origin, uid, new OwnerLogin(client, token), phone);
        var calls = 0;
        var cases = new (LinkAction action, string wire, string kind, string state)[]
        {
            (LinkAction.Open, "launcher.open", "occupancy_unknown", "failed"),
            (LinkAction.Minimize, "launcher.minimize", "window_minimized", "succeeded"),
            (LinkAction.Maximize, "launcher.maximize", "window_maximized", "succeeded"),
            (LinkAction.DeviceStatus, "device.status", "device_disconnected", "succeeded"),
            (LinkAction.GamedayStatus, "gameday.status", "gameday_stopped", "succeeded"),
            (LinkAction.GamedayStart, "gameday.start", "device_unreachable", "failed"),
            (LinkAction.GamedayStart, "gameday.start", "gameday_running", "succeeded"),
        };
        var callbacks = cases.Where(c => c.action != LinkAction.DeviceStatus).ToArray();
        var reading = new MonitorEvidence(0, null, "device_not_configured");
        var monitor = new MonitorSource((allowed, _) => Task.FromResult(allowed()
            ? Volatile.Read(ref reading) : new MonitorEvidence(0, null, "start_deadline_elapsed")),
            (_, _, _, _) => Task.FromResult<bool?>(false));
        async Task Login(string account, string id, string access, bool signIn = true)
        {
            var generation = await session.BeforeTokenUpdateAsync(account, access, signIn);
            session.SignedIn(generation, account, id, access, app.Dispatcher, (action, allowed, stop) =>
            {
                if (account != uid || !allowed()) throw new InvalidOperationException();
                var expected = callbacks[Interlocked.Increment(ref calls) - 1];
                if (action != expected.action) throw new InvalidOperationException();
                return Task.FromResult(new WindowResult(expected.kind,
                    action == LinkAction.Open ? null : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
            }, monitor);
        }

        async Task<(FirstPcWindow, string)> Scan()
        {
            if (!session.ShowSettings()) throw new InvalidOperationException();
            var window = app.Windows.OfType<FirstPcWindow>().Single();
            var children = ((StackPanel)window.Content).Children;
            var button = children.OfType<Button>().Single();
            await Until(() => Task.FromResult(button.IsVisible), "Waiting for the registration button");
            children.OfType<TextBox>().Single().Text = "WPF Test";
            button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            var image = children.OfType<Image>().Single();
            await Until(() => Task.FromResult(image.Source != null), "Reading the rendered QR");
            return (window, Decode((BitmapSource)image.Source));
        }

        static string Decode(BitmapSource source)
        {
            var bitmap = new FormatConvertedBitmap(source, PixelFormats.Bgra32, null, 0);
            var pixels = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
            bitmap.CopyPixels(pixels, bitmap.PixelWidth * 4, 0);
            // The source is the full PNG, with no perspective or surrounding window to detect.
            var reader = new BarcodeReaderGeneric { Options = { PureBarcode = true } };
            var result = reader.Decode(pixels, bitmap.PixelWidth, bitmap.PixelHeight,
                RGBLuminanceSource.BitmapFormat.BGRA32);
            return result?.Text ?? throw new InvalidDataException("Unreadable registration image");
        }

        const string webName = "연습실 PC";
        var view = Guid.NewGuid();
        LinkSettings Status() => session.WebSettings(uid, view, "status") ?? throw new InvalidOperationException();
        async Task<string> WebQr()
        {
            await Until(() => Task.FromResult(Status().state == "ready"), "Waiting for web registration");
            if (session.WebSettings("other", view, "status") != null ||
                session.WebSettings(uid, view, "create", "   ") != null ||
                session.WebSettings(uid, view, "create", new string('a', 65)) != null ||
                session.WebSettings(uid, view, "create", webName)?.state != "preparing" ||
                session.WebSettings(uid, view, "create", webName) != null) throw new InvalidDataException();
            await Until(() => Task.FromResult(Status().state == "pending"), "Reading the web registration QR");
            var other = session.WebSettings(uid, Guid.NewGuid(), "cancel");
            var panel = Status();
            if (other?.state != "busy" || other.qrPng != null || panel.pcName != webName ||
                panel.qrPng == null || panel.online || panel.expiresAtMs == null ||
                panel.expiresAtMs <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() ||
                panel.expiresAtMs > DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds())
                throw new InvalidDataException();
            using var png = new MemoryStream(Convert.FromBase64String(panel.qrPng));
            return Decode(BitmapFrame.Create(png));
        }

        async Task Rejected(string qr)
        {
            using var response = await phone.PostAsJsonAsync("/v1/first-pc/preview", new { qr });
            if (response.StatusCode != HttpStatusCode.NotFound) throw new InvalidDataException();
        }

        async Task<JsonElement> Device()
        {
            var snapshot = await phone.GetFromJsonAsync<JsonElement>("/v1/devices");
            return snapshot.GetProperty("devices")[0];
        }

        async Task<bool> Online()
        {
            var device = await Device();
            var online = device.GetProperty("online").GetBoolean();
            if (!online && device.GetProperty("monitor").ValueKind != JsonValueKind.Null) throw new InvalidDataException();
            return online;
        }

        async Task<bool> MonitorIs(string state)
        {
            var value = (await Device()).GetProperty("monitor");
            return value.ValueKind == JsonValueKind.Object && value.GetProperty("state").GetString() == state;
        }

        try
        {
            await Login(uid, client, token);
            var (first, closed) = await Scan();
            if (Status().state != "busy" || Status().qrPng != null) throw new InvalidDataException();
            first.Close();
            await Until(async () =>
            {
                using var response = await phone.PostAsJsonAsync("/v1/first-pc/preview", new { qr = closed });
                return response.StatusCode == HttpStatusCode.NotFound;
            }, "Checking cancellation on close");

            var cancelled = await WebQr();
            session.WebSettings(uid, view, "cancel");
            await Until(() => Task.FromResult(Status().state == "ready"), "Checking Settings cancellation");
            await Rejected(cancelled);

            var (_, switched) = await Scan();
            await Login("other", Env("LINK_OTHER_ID"), Env("LINK_OTHER"));
            await Rejected(switched);
            await Login(uid, client, token);
            var qr = await WebQr();
            using var preview = await phone.PostAsJsonAsync("/v1/first-pc/preview", new { qr });
            var data = await preview.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
            if (data.GetProperty("name").GetString() != webName || Status().state != "pending")
                throw new InvalidDataException();
            var controller_token = data.GetProperty("controller_token").GetString();
            using var confirm = await phone.PostAsJsonAsync("/v1/first-pc/confirm", new { qr, controller_token });
            var result = await confirm.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
            var device_id = result.GetProperty("default_device_id").GetGuid();
            await Until(Online, "Confirming owner-authenticated WSS");
            if (Status() is not { state: "registered", online: true, qrPng: null, pcName: webName })
                throw new InvalidDataException();
            session.WebNavigating();
            await Until(() => MonitorIs("not_configured"), "Checking the initial monitor sample");
            Volatile.Write(ref reading, new MonitorEvidence(4251, "TEST-A", "device_connected"));
            await Until(() => MonitorIs("connected"), "Checking automatic connection");
            Volatile.Write(ref reading, new MonitorEvidence(4251, "TEST-A", "device_disconnected"));
            await Until(() => MonitorIs("disconnected"), "Checking automatic disconnect");
            Volatile.Write(ref reading, new MonitorEvidence(4251, "TEST-B", null));
            await Until(() => MonitorIs("unreachable"), "Checking selection replacement without a command");
            session.Refreshed(uid, client, Guid.NewGuid().ToString());
            await Until(async () => !await Online(), "Rejecting an invalid refreshed login");
            if (!session.ShowSettings()) throw new InvalidOperationException();
            var panel = app.Windows.OfType<FirstPcWindow>().Single();
            await Until(() => Task.FromResult(((StackPanel)panel.Content).Children.OfType<TextBlock>()
                .Any(t => t.Text.Contains("Sign in again"))), "Verifying 401 does not drop the PC credential");
            Volatile.Write(ref reading, new MonitorEvidence(4251, "TEST-B", "device_disconnected"));
            await Login(uid, client, Env("LINK_REFRESHED"), false);
            await Until(Online, "Recovering the saved credential after refresh");
            if (Status() is not { state: "registered", online: true, pcName: webName })
                throw new InvalidDataException();
            await Until(() => MonitorIs("disconnected"), "Checking a fresh sample on reconnect");
            phone.DefaultRequestHeaders.Add("Link-Controller-Token", controller_token);
            var online = await phone.GetFromJsonAsync<JsonElement>("/v1/devices");
            var supported = online.GetProperty("devices")[0].GetProperty("supported_actions")
                .EnumerateArray().Select(item => item.GetString()).ToArray();
            foreach (var test in cases)
            {
                if (!supported.Contains(test.wire)) throw new InvalidDataException();
                var request = new { device_id, action = test.wire, args = new { }, request_key = Guid.NewGuid() };
                using var submit = await phone.PostAsJsonAsync("/v1/commands", request);
                var command = await submit.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
                var id = command.GetProperty("id").GetGuid();
                await Until(async () =>
                {
                    var saved = await phone.GetFromJsonAsync<JsonElement>("/v1/commands/" + id);
                    return saved.GetProperty("outcome").GetString() == test.kind &&
                           saved.GetProperty("state").GetString() == test.state;
                }, $"Checking simulated {test.wire} / {test.kind}");
                if (test.action == LinkAction.DeviceStatus)
                {
                    var sample = (await Device()).GetProperty("monitor");
                    var saved = await phone.GetFromJsonAsync<JsonElement>("/v1/commands/" + id);
                    if (sample.GetProperty("observed_at_ms").GetInt64() != saved.GetProperty("observed_at_ms").GetInt64())
                        throw new InvalidDataException();
                }
                // Stay within the 12-submission window and retry both GameDay outcomes.
                if (test.action != LinkAction.GamedayStart) continue;
                using var retry = await phone.PostAsJsonAsync("/v1/commands", request);
                var same = await retry.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
                if (same.GetProperty("id").GetGuid() != id || same.GetProperty("outcome").GetString() != test.kind)
                    throw new InvalidDataException();
            }
            if (calls != callbacks.Length) throw new InvalidOperationException();
            await session.StopAsync();
            await Login(uid, client, token, false);
            if (session.CanShowSettings || session.WebSettings(uid, view, "status") != null)
                throw new InvalidOperationException();
            await Until(async () => !await Online(), "Checking logout");
        }
        finally
        {
            await session.StopAsync(shutdown: true);
            var directory = Path.GetDirectoryName(store.Credential)!;
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
        }
    }
}
