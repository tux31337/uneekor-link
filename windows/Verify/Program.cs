using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using UneekorLauncher.Link;
using ZXing;

static string Required(string key) => Environment.GetEnvironmentVariable(key) ?? throw new InvalidOperationException(key);
static void Check(bool condition, string label)
{
    if (!condition) throw new InvalidOperationException(label);
}

var folder = Path.GetDirectoryName(AgentPipe.Config)!;
if (args is ["--update" or "--login" or "--hold-candidate" or "--hold-policy" or "--hold-withdrawal"
    or "--lock-policy" or "--lock-pending" or "--lock-pending-withdrawal" or "--deny-create"])
{
    await ConnectionTrial.Run(folder, args[0]);
    return;
}
var pipe = AgentPipe.Load();
var countActions = File.Exists(Path.Combine(folder, "count-actions"));
using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(countActions ? 180 : 55));
var token = stop.Token;
var session = new LinkSession();
var view = Guid.NewGuid();
var cold = args.Length == 0;
if (cold) Check(File.Exists(Path.Combine(folder, "test-management-cold")), "isolated cold launch");
var reclaim = !cold && args[0] == "reclaim";
var owner = cold || args[0] == "owner" || reclaim;
var ownerHint = reclaim ? "tw****@example.com" : "on****@example.com";
if (args is ["--pending"])
{
    var origin = new Uri(Required("LINK_TEST_ORIGIN") + "/");
    Check(origin.IsLoopback && Required("UNEEKOR_LINK_AGENT_CONFIG") == AgentPipe.Config, "isolated local setup");
    PcCredential.CreatePending(folder, origin);
    return;
}
var instance = Guid.NewGuid();
var revision = Guid.NewGuid();
var changedRevision = Guid.NewGuid();
string? runningGame = null;
var exitTest = Path.Combine(folder, "test-exit");
var management = File.Exists(Path.Combine(folder, "test-management")) ? new RemoteManagement(instance) : null;
var sharedGames = File.Exists(Path.Combine(folder, "test-management-games"));
var queue = File.Exists(Path.Combine(folder, "test-member-queue"));
if (queue)
{
    Check(management != null && owner && !cold, "isolated Member queue");
    stop.CancelAfter(TimeSpan.FromMinutes(10));
}
// The parent routes frames to the isolated WPF product host. Never pass a real
// account, installer path or an external URL through this fixture.
using var relay = new SemaphoreSlim(1);
async Task<JsonElement> ProductFrame(object frame, CancellationToken cancellation)
{
    await relay.WaitAsync(cancellation);
    try
    {
        Console.WriteLine(JsonSerializer.Serialize(frame));
        var line = await Console.In.ReadLineAsync(cancellation) ?? throw new EndOfStreamException();
        return JsonSerializer.Deserialize<JsonElement>(line);
    }
    finally { relay.Release(); }
}
var pairedPhones = sharedGames && countActions && args is ["--registered-launcher"];
// Two cold emulators also exercise the permissions editor after the game races.
if (pairedPhones) stop.CancelAfter(TimeSpan.FromMinutes(10));
bool KnownController(SoftwareRequest software) => software.Matches("one") || (pairedPhones && software.Matches("two"));
if (cold) Check(management != null, "management fixture");
if (management != null)
{
    Check((owner || pairedPhones) && new Uri(Required("LINK_TEST_ORIGIN")).IsLoopback &&
        Required("UNEEKOR_LINK_AGENT_CONFIG") == AgentPipe.Config, "isolated management PC");
    // Keep the same launcher account as the WebView2 approval when substituting only the game.
    if (!cold) await session.BeforeTokenUpdateAsync(pairedPhones ? "three" : "player", "", true);
}
_ = Task.Run(() => pipe.Listen<WindowRequest, WindowResult>(async (request, cancellation) =>
{
    if (management != null)
    {
        if (request.Sample && request.Action == LinkAction.LauncherStatus && request.ManagementDevice is Guid device)
        {
            var jobs = queue ? (await ProductFrame(new { type = "jobs" }, cancellation)).Deserialize<string[]>() : null;
            return new("window_normal", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), instance,
                sharedGames ? revision : null, game_start: sharedGames, game_stop: sharedGames,
                management: management.Sample(device, session.Login, true, null, jobs));
        }
        if (sharedGames && (request.Action == LinkAction.SoftwareStatus || request.Action.Product() != null))
        {
            var software = request.Software ?? throw new InvalidOperationException("missing software");
            var proof = software.GameControl ?? throw new InvalidOperationException("missing game permit");
            bool Allowed(GameControlPermit? value) =>
                management.AllowsGame(software with { GameControl = value }, request.Action, session.Login);
            Check(request.Management == null && !software.Matches(session.Login.Uid!) && Allowed(proof), "delegated game");
            Check(!Allowed(null) && !Allowed(proof with { login = Guid.NewGuid() }) &&
                !Allowed(proof with { device_id = Guid.NewGuid() }) && !Allowed(proof with { instance = Guid.NewGuid() }) &&
                !Allowed(proof with { action = "launcher.exit" }) && !Allowed(proof with { account_tag = "" }) &&
                !Allowed(proof with { grant_id = Guid.Empty }), "wrong game permit");
        }
        if (request.Action == LinkAction.Open)
            Check(request.Management is { } permit && management.AllowsWindow(permit, session.Login, true), "open permit");
        if (request.Action == LinkAction.Exit)
        {
            Check(!request.Sample && request.Instance == instance && request.Management is { } exitPermit &&
                management.AllowsWindow(exitPermit, session.Login, false), "exit permit");
            return new("exit_accepted");
        }
        if (request.Action == LinkAction.GameDownload && request.Download is { } frame)
        {
            if (queue && frame.GetProperty("type").GetString() is "management_renewal" or "game_install_poll" or "game_install_decision")
                return new("game_download", download: await ProductFrame(frame, cancellation));
            var caller = new SoftwareRequest(frame.GetProperty("call_id").GetGuid(), Guid.Empty,
                frame.GetProperty("requester_tag").GetString()!);
            Check(caller.Matches(queue ? "two" : "one") && management.AllowsDownload(frame, frame.GetProperty("device_id").GetGuid(),
                session.Login, caller), "management permit");
            if (queue) return new("game_download", download: await ProductFrame(frame, cancellation));
            return new("game_download", download: JsonSerializer.SerializeToElement(new { job = (string?)null }));
        }
    }
    if (!request.Sample && countActions)
        await File.AppendAllTextAsync(Path.Combine(folder, "actions"), request.Action + "\n", cancellation);
    if (sharedGames || File.Exists(Path.Combine(folder, "test-games")))
    {
        if (request.Sample && request.Action == LinkAction.LauncherStatus)
            return new("window_normal", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), instance, revision, game_start: true, game_stop: true);
        if (request.Action == LinkAction.SoftwareStatus)
        {
            Check(request.Software?.Revision == revision && KnownController(request.Software), "controller check");
            Check(request.Software?.IncludeOccupancy == true, "private v8 observation");
            return new("software_checked", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), products:
                new[] { "gameday", "view", "refine_plus", "aimy" }
                    .Select(name => new SoftwareProduct(name, "valid", name == runningGame ? "running" : "ready", null)).ToArray(),
                occupancy: runningGame == null ? JsonSerializer.SerializeToElement(new { state = "free" }) :
                    JsonSerializer.SerializeToElement(new { state = "busy", product = runningGame,
                        players = new[] { "Selected player" }, stoppable = true }));
        }
        if (request.Action.Product() is { } product)
        {
            Check(!request.Sample && request.Instance == instance && request.Software?.Revision == revision
                && KnownController(request.Software) && request.ObserveBy > request.Deadline, "game binding");
            if (sharedGames) revision = Guid.NewGuid();
            if (request.Action.IsStop())
            {
                Check(product == runningGame, "close only the confirmed game");
                await File.AppendAllTextAsync(Path.Combine(folder, "stops"), product + "\n", cancellation);
                runningGame = null;
                return new("game_stopped", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            }
            Check(runningGame == null, "no other game");
            await File.AppendAllTextAsync(Path.Combine(folder, "starts"), product + "\n", cancellation);
            runningGame = product;
            return new(product + "_running", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
    }
    if (File.Exists(Path.Combine(folder, "test-software")))
    {
        var current = File.Exists(Path.Combine(folder, "changed-software")) ? changedRevision : revision;
        if (request.Sample && request.Action == LinkAction.LauncherStatus)
            return new("window_normal", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), instance,
                request.WatchSoftware ? current : null);
        if (request.Action == LinkAction.SoftwareStatus)
        {
            Check(!request.Sample && request.Software?.Revision == current, "software revision");
            Check(request.Software!.Matches("two") && !request.Software.Matches("one"), "verified caller");
            return new("software_checked", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), products: [
                new("gameday", "valid", "ready", null),
                new("view", "valid", "blocked", "update_required"),
                new("refine_plus", "refine_only", "blocked", "refine_only"),
                new("aimy", "unknown", "unknown", "check_failed")
            ]);
        }
    }
    if (File.Exists(exitTest))
    {
        if (request.Sample && request.Action == LinkAction.LauncherStatus)
            return new("window_normal", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), instance);
        if (request.Action == LinkAction.Exit)
        {
            Check(!request.Sample && request.Instance == instance, "exit target");
            var scenario = await File.ReadAllTextAsync(exitTest, cancellation);
            if (scenario == "locked") return new("session_locked");
            if (scenario == "lost") throw new IOException("drop reply");
            if (scenario == "tray") return new("window_tray", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            if (scenario == "abnormal") return new("exit_accepted");
        }
    }
    if (request.Sample && request.Action == LinkAction.DeviceStatus && File.Exists(Path.Combine(folder, "hold-sample")))
    {
        // Keep the single WPF listener busy for longer than the Agent's 400 ms connect timeout.
        File.Move(Path.Combine(folder, "hold-sample"), Path.Combine(folder, "sampling"));
        await Task.Delay(1800, cancellation);
    }
    var kind = request.Action switch
    {
        LinkAction.Open => "window_visible",
        LinkAction.LauncherStatus => "window_normal",
        LinkAction.Minimize => "window_minimized",
        LinkAction.Maximize => "window_maximized",
        LinkAction.DeviceStatus => "device_connected",
        _ => throw new InvalidOperationException()
    };
    Check(request.Deadline > Environment.TickCount64, "deadline");
    return new WindowResult(kind, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
}, token, async (_, reply, cancellation) =>
{
    // The abnormal-exit fixture fails after acknowledging Exit. The management fixture exits normally.
    if (reply.kind != "exit_accepted") return;
    await Task.Delay(200, cancellation);
    Environment.Exit(management == null ? 7 : 0);
}));
if (args is ["--registered-launcher"])
{
    // Reopen the mock window on an enrolled PC without starting another QR flow.
    Check(countActions && new Uri(Required("LINK_TEST_ORIGIN")).IsLoopback &&
        Required("UNEEKOR_LINK_AGENT_CONFIG") == AgentPipe.Config, "isolated registered PC");
    Console.WriteLine("launcher ready");
    Check(await Console.In.ReadLineAsync().WaitAsync(token) == "exit", "normal launcher exit");
    return;
}
async Task<LinkSettings> Wait(string state)
{
    while (true)
    {
        token.ThrowIfCancellationRequested();
        var result = await session.SharedSettingsAsync(view, "status");
        if (result?.state == state) return result;
        await Task.Delay(750, token);
    }
}
if (cold)
{
    // Exercise the real Agent's wait for a login restored after the window pipe opens.
    await Task.Delay(1000, token);
    await session.BeforeTokenUpdateAsync("player", "", true);
    while (!File.Exists(Path.Combine(folder, "revokeManagement"))) await Task.Delay(50, token);
    Check((await Wait("registered")).management == "approved", "approval survived cold launch");
    Check(await session.SharedSettingsAsync(view, "revokeManagement") != null, "cold revoke");
    while (File.Exists(Path.Combine(folder, "test-management-cold"))) await Task.Delay(50, token);
    return;
}
var first = await Wait(owner ? "ready" : "registered");
Check(first.shared && (owner ? first.ownerHint == null : first.ownerHint == "on****@example.com"), "masked owner");
if (owner) Check(!first.online && first.qrPng == null, "ready has no old connection or QR");
string name = owner ? "Demo PC" : first.pcName;
Check(await session.SharedSettingsAsync(view, "create", name) != null, "create");
var qr = await Wait("pending");
Check(qr.ownerHint == first.ownerHint, "owner on QR");
Check((await session.SharedSettingsAsync(Guid.NewGuid(), "status"))?.state == "busy", "separate view");

static string Decode(string encoded)
{
    using var stream = new MemoryStream(Convert.FromBase64String(encoded));
    var bitmap = BitmapFrame.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
    var data = new FormatConvertedBitmap(bitmap, PixelFormats.Bgra32, null, 0);
    var pixels = new byte[data.PixelWidth * data.PixelHeight * 4];
    data.CopyPixels(pixels, data.PixelWidth * 4, 0);
    var reader = new BarcodeReaderGeneric { Options = { PureBarcode = true } };
    return reader.Decode(pixels, data.PixelWidth, data.PixelHeight, RGBLuminanceSource.BitmapFormat.BGRA32).Text;
}
var value = Decode(qr.qrPng!);
using var handler = new SocketsHttpHandler { AllowAutoRedirect = false, UseProxy = false };
handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
    TrustMode = X509ChainTrustMode.CustomRootTrust,
    CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(Required("LINK_TEST_CA"))) },
    RevocationMode = X509RevocationMode.NoCheck
};
using var http = new HttpClient(handler) { BaseAddress = new Uri(Required("LINK_TEST_ORIGIN")) };
Check(http.BaseAddress.IsLoopback, "local test only");
http.DefaultRequestHeaders.Authorization = new("Bearer", Required("LINK_TEST_LOGIN"));
http.DefaultRequestHeaders.Add("Client-Id", Required("LINK_TEST_CLIENT"));
async Task<JsonElement> Post(string route, object body)
{
    using var response = await http.PostAsJsonAsync(route, body, token);
    response.EnsureSuccessStatusCode();
    return await response.Content.ReadFromJsonAsync<JsonElement>(token);
}
var existingController = reclaim ? Required("LINK_TEST_CONTROLLER") : Environment.GetEnvironmentVariable("LINK_TEST_CONTROLLER");
if (existingController != null) http.DefaultRequestHeaders.Add("Link-Controller-Token", existingController);
var preview = await Post("v1/access/preview", new { qr = value });
Check(preview.GetProperty("intent").GetString() == (owner ? "claim" : "request"), "intent");
var issued = preview.GetProperty("controller_token").GetString();
Check((existingController != null) == (issued == null), "controller preserved");
var controller = issued ?? Required("LINK_TEST_CONTROLLER");
await Post("v1/access/request", new { qr = value, controller_token = controller });
if (owner)
{
    var claim = await Wait("claim");
    Check(claim.applicantHint == ownerHint && claim.qrPng == null, "claim");
    Check(await session.SharedSettingsAsync(view, "confirm") != null, "pc approval");
}
var registered = await Wait("registered");
Check(registered.pcName == name && registered.ownerHint == ownerHint, "registered");
// The parent harness owns this ephemeral directory. No credentials or QR on stdout.
File.WriteAllText(Path.Combine(Path.GetDirectoryName(AgentPipe.Config)!, args[0] + ".test"), controller);
if (management != null)
{
    if (queue)
    {
        while ((await Wait("registered")).management != "required") await Task.Delay(300, token);
        Check(await session.SharedSettingsAsync(view, "approveManagement") != null, "management");
        Check((await Wait("registered")).memberDownload == "required", "download permission");
        Check(await session.SharedSettingsAsync(view, "approveMemberDownload") != null, "approve download");
        Check((await Wait("registered")).memberInstall == "required", "install permission");
        Check(await session.SharedSettingsAsync(view, "approveMemberInstall") != null, "approve install");
        Check((await Wait("registered")).memberInstall == "approved", "approved install");
        Check(await session.SharedSettingsAsync(view, "create", name) != null, "Member invitation");
        var invite = await Wait("pending");
        File.WriteAllText(Path.Combine(folder, "invite.test"), Decode(invite.qrPng!));
        await Task.Delay(Timeout.Infinite, token);
    }
    foreach (var (state, operation) in new[] { ("required", "approveManagement"), ("approved", "revokeManagement") })
    {
        while (!File.Exists(Path.Combine(folder, operation))) await Task.Delay(50, token);
        Check((await Wait("registered")).management == state, state);
        Check(await session.SharedSettingsAsync(Guid.NewGuid(), operation) == null, "unseen settings view");
        Check(await session.SharedSettingsAsync(view, operation) != null, operation);
    }
    if (sharedGames)
    {
        foreach (var (state, operation) in new[] { ("required", "approveGameControl"), ("approved", "revokeGameControl") })
        {
            while (!File.Exists(Path.Combine(folder, operation))) await Task.Delay(50, token);
            Check((await Wait("registered")).gameControl == state, state);
            Check(await session.SharedSettingsAsync(Guid.NewGuid(), operation) == null, "unseen game settings");
            Check(await session.SharedSettingsAsync(view, operation) != null, operation);
        }
    }
}
await Task.Delay(Timeout.Infinite, token);
