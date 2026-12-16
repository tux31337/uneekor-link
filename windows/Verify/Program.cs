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

using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(55));
var token = stop.Token;
var session = new LinkSession();
var view = Guid.NewGuid();
var owner = args[0] == "owner";
var pipe = AgentPipe.Load();
_ = Task.Run(() => pipe.Listen<WindowRequest, WindowResult>((request, _) =>
{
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
    return Task.FromResult(new WindowResult(kind, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
}, token));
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
var first = await Wait(owner ? "ready" : "registered");
Check(first.shared && (owner ? first.ownerHint == null : first.ownerHint == "on****@example.com"), "masked owner");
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
var preview = await Post("v1/access/preview", new { qr = value });
Check(preview.GetProperty("intent").GetString() == (owner ? "claim" : "request"), "intent");
var controller = preview.GetProperty("controller_token").GetString()!;
await Post("v1/access/request", new { qr = value, controller_token = controller });
if (owner)
{
    var claim = await Wait("claim");
    Check(claim.applicantHint == "on****@example.com" && claim.qrPng == null, "claim");
    Check(await session.SharedSettingsAsync(view, "confirm") != null, "pc approval");
}
var registered = await Wait("registered");
Check(registered.pcName == name && registered.ownerHint == "on****@example.com", "registered");
// The parent harness owns this ephemeral directory. No credentials or QR on stdout.
File.WriteAllText(Path.Combine(Path.GetDirectoryName(AgentPipe.Config)!, args[0] + ".test"), controller);
await Task.Delay(Timeout.Infinite, token);
