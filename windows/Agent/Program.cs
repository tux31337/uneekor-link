using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace UneekorLauncher.Link;

internal static class Program
{
    private sealed record Configuration(Uri Origin, string? Ca, bool AllowLaunch);
    private sealed record Enrollment(string agent_token);

    private static async Task<int> Main(string[] args)
    {
        try
        {
            var pipe = AgentPipe.Load();
            if (!string.Equals(Environment.ProcessPath, pipe.Agent, StringComparison.OrdinalIgnoreCase) ||
                !string.Equals(Path.GetFileName(pipe.Launcher), "UneekorLauncher.exe", StringComparison.OrdinalIgnoreCase))
                return 2;
            var config = JsonSerializer.Deserialize<Configuration>(File.ReadAllBytes(AgentPipe.Config))!;
            Uri origin = config.Origin;
            if (origin.Scheme != "https" || origin.UserInfo != "" || origin.PathAndQuery != "/" ||
                origin.Fragment != "" || (config.Ca != null && !origin.IsLoopback)) return 2;
            var folder = Path.GetDirectoryName(AgentPipe.Config)!;
            using var lease = File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None);
            using var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false };
            if (config.Ca != null)
                handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
                    TrustMode = X509ChainTrustMode.CustomRootTrust,
                    CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(config.Ca)) },
                    RevocationMode = X509RevocationMode.NoCheck
                };
            using var http = new HttpClient(handler, false) {
                BaseAddress = origin, Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096
            };
            using var socket = new HttpMessageInvoker(handler, false);
            var target = new LauncherTarget(pipe, config.AllowLaunch);
            var client = target.Client();
            var registration = new RegistrationPanel(http, client);
            var path = Path.Combine(folder, "pc.dpapi");
            if (!File.Exists(path) && args is not ["--initialize"]) return 3;
            var scope = SHA256.HashData(Encoding.UTF8.GetBytes("shared-pc\n" + origin.AbsoluteUri));
            string deviceToken;
            while (true)
            {
                try
                {
                    deviceToken = await Credential(http, path, scope);
                    break;
                }
                catch (Exception e) when (e is HttpRequestException or OperationCanceledException)
                {
                    await Task.Delay(5000);
                }
            }
            http.DefaultRequestHeaders.Authorization = new("Bearer", deviceToken);
            var settings = pipe.Listen<SettingsRequest, SettingsReply>(registration.Handle, CancellationToken.None);
            while (!settings.IsCompleted)
            {
                try
                {
                    var state = await registration.Read(CancellationToken.None);
                    if (state.device_id is Guid device)
                        await client.RunAsync(origin, socket, deviceToken, Path.Combine(folder, device.ToString("D")), CancellationToken.None);
                }
                catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException)
                {
                    // Server downtime or invalid credentials never authorize a fresh installation.
                }
                await Task.Delay(3000);
            }
            await settings;
            return 0;
        }
        catch (Exception) { return 1; }
    }

    private static async Task<string> Credential(HttpClient http, string path, byte[] scope)
    {
        if (File.Exists(path))
            return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(path), scope, DataProtectionScope.CurrentUser));
        using var response = await http.PostAsJsonAsync("v1/pc/enroll", new { });
        response.EnsureSuccessStatusCode();
        var token = (await response.Content.ReadFromJsonAsync<Enrollment>())?.agent_token;
        if (token == null || token.Length != 64 || !token.All(Uri.IsHexDigit)) throw new InvalidDataException();
        var encrypted = ProtectedData.Protect(Encoding.UTF8.GetBytes(token), scope, DataProtectionScope.CurrentUser);
        using var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        file.Write(encrypted);
        file.Flush(true);
        return token;
    }
}

internal sealed class RegistrationPanel(HttpClient http, LinkClient connection)
{
    internal sealed record Status(
        [property: JsonRequired] Guid? device_id, string? name, string? owner_hint,
        [property: JsonRequired] bool qr_active, Guid? claim_id, string? applicant_hint);
    private sealed record Issue(string qr, int expires_in);
    private sealed record Active(Guid View, string Qr, long Expires, Guid? Claim = null);
    private Active? active;

    internal async Task<Status> Read(CancellationToken stop)
    {
        using var result = await http.GetAsync("v1/pc", stop);
        result.EnsureSuccessStatusCode();
        var status = await result.Content.ReadFromJsonAsync<Status>(stop) ?? throw new InvalidDataException();
        if (status.device_id != null && (string.IsNullOrWhiteSpace(status.owner_hint) || string.IsNullOrWhiteSpace(status.name)))
            throw new InvalidDataException();
        return status;
    }

    // AgentPipe processes one settings request at a time. Never expose a QR or claim to another view.
    internal async Task<SettingsReply> Handle(SettingsRequest request, CancellationToken stop)
    {
        var view = request.View;
        if (view == Guid.Empty || http.DefaultRequestHeaders.Authorization == null) throw new InvalidDataException();
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (active?.Expires <= now) active = null;
        if (request.Operation == "cancel")
        {
            if (active?.View == view)
            {
                var qr = active.Qr;
                active = null;
                using var cancel = await http.PostAsJsonAsync("v1/pc/cancel", new { qr }, stop);
                if (cancel.StatusCode != HttpStatusCode.NotFound) cancel.EnsureSuccessStatusCode();
            }
            return new("checking", "", false);
        }
        var state = await Read(stop);
        var name = state.name ?? Environment.MachineName;
        if (!state.qr_active && state.claim_id == null) active = null;
        if (active != null && active.View != view) return new("busy", name, connection.IsConnected, state.owner_hint);
        switch (request.Operation)
        {
            case "create" when active == null:
                if (state.device_id != null && request.Name != name) throw new InvalidDataException();
                using (var response = await http.PostAsJsonAsync("v1/pc/qr", new { name = request.Name, state.device_id }, stop))
                {
                    response.EnsureSuccessStatusCode();
                    var qr = await response.Content.ReadFromJsonAsync<Issue>(stop) ?? throw new InvalidDataException();
                    active = new(view, qr.qr, now + qr.expires_in * 1000L);
                    return new("preparing", name, connection.IsConnected, state.owner_hint);
                }
            case "confirm" when active?.Claim != null && active.Claim == state.claim_id:
                using (var response = await http.PostAsJsonAsync("v1/pc/confirm", new { state.claim_id }, stop))
                {
                    response.EnsureSuccessStatusCode();
                    active = null;
                    return new("checking", name, false);
                }
            case "status":
                if (active != null)
                {
                    if (state.claim_id != null && state.applicant_hint != null)
                    {
                        active = active with { Claim = state.claim_id };
                        return new("claim", name, false, Applicant: state.applicant_hint);
                    }
                    if (state.qr_active)
                        return new("pending", name, connection.IsConnected, state.owner_hint, Qr: active.Qr, Expires: active.Expires);
                }
                return new(state.device_id == null ? "ready" : "registered", name, connection.IsConnected, state.owner_hint);
            default: throw new InvalidDataException();
        }
    }
}
