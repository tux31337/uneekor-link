using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace UneekorLauncher.Link;

internal static class Program
{
    private sealed record Configuration(Uri Origin, string? Ca, bool AllowLaunch);
    private sealed record Enrollment(string agent_token);

    [STAThread]
    private static int Main(string[] args)
    {
#if MANAGED_GAME_INSTALL
        if (args is ["--check-game-package"])
        {
            try { ManagedGamePackage.Verify(); return 0; }
            catch { return 2; }
        }
#endif
#if MANAGED_SETUP
        if (args is ["--watch"] or ["--once"])
            return Uneekor.Link.Updates.Program.Main(args);
        if (args is ["--update-watcher"])
        {
            try { ManagedSetup.UpdateWatcher(); return 0; }
            catch (Exception) { return 2; }
        }
#endif
#if SEOUL_RELEASE
        if (args is not ([] or ["--check"] or ["--setup"] or ["--run"])) return 2;
        if (args is ["--setup"] || (args.Length == 0 && !SeoulSetup.IsInstalledAgent()))
        {
            try
            {
                return SeoulSetup.Configure() ? 0 : 3;
            }
            catch (Exception)
            {
                System.Windows.MessageBox.Show("다른 설치 창이 열려 있는지, 설정 폴더에 쓸 수 있는지 확인하세요.", "Uneekor Link");
                return 2;
            }
        }
#endif
        return Run(args).GetAwaiter().GetResult();
    }

    internal static Task<int> CheckInstallation() => Run(["--check"]);

    private static async Task<int> Run(string[] args)
    {
        try
        {
            var folder = Path.GetDirectoryName(AgentPipe.Config)!;
#if LINK_GAME_SERVICE
            using var parent = GameAgent.Parent(args);
            bool first = true;
            using var resident = GameAgent.Resident ? GameAgent.ReserveResident(out first) : null;
            if (!first) return 0;
            bool check = false;
            using var lease = await AcquireGameProfile(parent);
            resident?.Set();
#else
#if LINK_INTERNAL_DEMO
            using var parent = ViewSetupConsent.Parent(args);
            Directory.CreateDirectory(folder);
#endif
            bool check = args is ["--check"];
            using var lease = check ? null : File.Open(Path.Combine(folder, "agent.lock"), FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None);
#endif
            var pipe = AgentPipe.Load();
#if !LINK_INTERNAL_DEMO && !LINK_GAME_SERVICE && !MANAGED_GAME_INSTALL
            pipe = pipe with { Launcher = ViewSetupConsent.Resolve(pipe.Launcher) };
#endif
            var sameAgent = string.Equals(Environment.ProcessPath, pipe.Agent, StringComparison.OrdinalIgnoreCase);
#if SEOUL_RELEASE
            if (check && string.Equals(pipe.Agent, SeoulSetup.InstalledPath, StringComparison.OrdinalIgnoreCase))
                sameAgent = File.Exists(pipe.Agent);
#endif
#if VERIFY_WPF && !SEOUL_RELEASE
            const string launcherName = "VerifyWpf.exe";
#else
            const string launcherName = "UneekorLauncher.exe";
#endif
            if (!sameAgent || !string.Equals(Path.GetFileName(pipe.Launcher), launcherName, StringComparison.OrdinalIgnoreCase)) return 2;
#if LINK_GAME_SERVICE
            var config = new Configuration(GameAgent.Origin, null, GameAgent.Resident);
#elif LINK_INTERNAL_DEMO
            var config = new Configuration(new Uri(DemoLayout.Origin), null, false);
#else
            var config = JsonSerializer.Deserialize<Configuration>(File.ReadAllBytes(AgentPipe.Config))!;
#endif
            Uri origin = config.Origin;
#if GAME_UPDATE_TRIAL
            if (!origin.IsLoopback || config.AllowLaunch || config.Ca == null ||
                !Path.GetFileName(folder).StartsWith("uneekor-link-smoke-") ||
                Environment.GetEnvironmentVariable("LINK_TEST_GAME_UPDATE") != "1") return 2;
#endif
#if VERIFY_UPDATE
            if (!origin.IsLoopback || config.AllowLaunch || config.Ca == null || args is not ["--run"]) return 2;
#endif
#if SEOUL_RELEASE
            if (origin.AbsoluteUri != SeoulSetup.Origin || config.Ca != null ||
                !LauncherDiscovery.LocalExe(pipe.Launcher, LauncherDiscovery.FileName, requireFile: check)) return 2;
#endif
            var shared = origin.PathAndQuery == "/shared/" && !origin.IsLoopback && origin.IsDefaultPort;
            if (origin.Scheme != "https" || origin.UserInfo != "" || (!shared && origin.PathAndQuery != "/") ||
                origin.Fragment != "" || (config.Ca != null && !origin.IsLoopback)) return 2;
#if LINK_GAME_SERVICE
            var scope = PcCredential.Scope(origin);
#elif LINK_INTERNAL_DEMO
            // A new PC identity, not a review of the installed Agent. Never copy
            // its key or take its lock. A different DPAPI scope prevents reuse.
            var scope = PcCredential.Scope(new Uri(origin, "demo-025/"));
            if (!File.Exists(Path.Combine(folder, PcCredential.Active)) &&
                !File.Exists(Path.Combine(folder, PcCredential.Pending)))
                PcCredential.CreatePending(folder, new Uri(origin, "demo-025/"));
#else
            // A review build uses its own config but the installed watcher probes
            // the default agent.lock. Hold both for the entire shared connection.
            var installed = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Uneekor", "LinkAgent");
            using var installedLease = !check && shared ? ReserveInstalledProfile(folder, installed) : null;
            var scope = PcCredential.Scope(origin);
#endif
            var path = Path.Combine(folder, PcCredential.Active);
            var pending = File.Exists(Path.Combine(folder, PcCredential.Pending));
            if (pending && File.Exists(path)) return 2;
            if (pending) path = Path.Combine(folder, PcCredential.Pending);
            var initialize = !shared && !pending && args is ["--initialize"];
            if (!File.Exists(path) && !initialize) return 3;
#if MANAGED_GAME_INSTALL
            // Do this on each installed version's first run, including automatic upgrades.
            // Only WPF may request registration, after consent and its own image check.
            if (!check)
            {
                try { ManagedGamePackage.Stage(folder); }
                // A missing or damaged optional image must not disable pairing or PC control.
                catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException) { }
            }
#endif
            using var lifetime = new CancellationTokenSource();
#if LINK_GAME_SERVICE
            // Releasing the opt-in hands the original profile back to its installed watcher.
            using var monitor = resident == null ? null : new System.Threading.Timer(_ => {
                try { if (GameAgent.StillEnabled()) return; }
                catch (Exception) { }
                try { lifetime.Cancel(); } catch (ObjectDisposedException) { }
            }, null, 3000, 3000);
            if (resident == null)
            {
                parent!.Exited += (_, _) => lifetime.Cancel();
                parent.EnableRaisingEvents = true;
                if (parent.HasExited) return 0;
            }
#elif LINK_INTERNAL_DEMO
            parent.Exited += (_, _) => lifetime.Cancel();
            parent.EnableRaisingEvents = true;
            if (parent.HasExited) return 0;
#endif
#if SEOUL_RELEASE || VERIFY_UPDATE
            using var restart = check ? null : new AgentRestart(lifetime);
#endif
            var stop = lifetime.Token;
            using var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false };
            if (config.Ca != null)
                handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
                    TrustMode = X509ChainTrustMode.CustomRootTrust,
                    CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(config.Ca)) },
                    RevocationMode = X509RevocationMode.NoCheck
                };
            using var authorization = new SetupAuthorization(handler, folder, pending);
            using var http = new HttpClient(authorization, false) {
                BaseAddress = origin, Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096
            };
            using var socket = new HttpMessageInvoker(handler, false);
            var target = new LauncherTarget(pipe, config.AllowLaunch);
            var client = new LinkClient(target);
            var registration = new RegistrationPanel(http, client, check ? null : authorization);
            string deviceToken;
            while (true)
            {
                try
                {
                    deviceToken = await Credential(http, path, scope, initialize);
                    break;
                }
                catch (Exception e) when (e is HttpRequestException or OperationCanceledException)
                {
                    await Task.Delay(5000, stop);
                }
            }
            http.DefaultRequestHeaders.Authorization = new("Bearer", deviceToken);
            if (check)
            {
                await registration.Read(CancellationToken.None);
                return 0;
            }
            var settings = pipe.Listen<SettingsRequest, SettingsReply>(registration.Handle, stop);
            try
            {
                while (!settings.IsCompleted)
                {
                    try
                    {
                        var state = await registration.Read(stop);
                        if (state.device_id is Guid device)
                            await registration.RunCommands(origin, socket, deviceToken, folder, device, stop);
                    }
                    catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException or InvalidDataException)
                    {
                        // Server downtime or invalid credentials never authorize a fresh installation.
                    }
                    await Task.Delay(3000, stop);
                }
                await settings;
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested)
            {
                try { await settings; }
                catch (OperationCanceledException) { }
            }
            return 0;
        }
        catch (Exception) { return 1; }
    }

#if LINK_GAME_SERVICE
    private static async Task<FileStream> AcquireGameProfile(System.Diagnostics.Process? parent)
    {
        // Windows may start the existing updater and this opt-in at the same logon.
        for (int attempt = 0; ; attempt++)
        {
            try { return GameAgent.Acquire(parent); }
            catch (Exception error) when (GameAgent.Resident && attempt < 10 &&
                error is IOException or InvalidOperationException)
            {
                await Task.Delay(500);
            }
        }
    }
#endif

    internal static FileStream? ReserveInstalledProfile(string folder, string installed)
    {
        if (string.Equals(folder, installed, StringComparison.OrdinalIgnoreCase) ||
            !File.Exists(Path.Combine(installed, "agent.json"))) return null;
        return File.Open(Path.Combine(installed, "agent.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    private static async Task<string> Credential(HttpClient http, string path, byte[] scope, bool initialize)
    {
        if (File.Exists(path)) return PcCredential.Read(path, scope);
        // The public shared endpoint never issues installation credentials.
        if (!initialize) throw new InvalidDataException();
        using var response = await http.PostAsJsonAsync("v1/pc/enroll", new { });
        response.EnsureSuccessStatusCode();
        var token = (await response.Content.ReadFromJsonAsync<Enrollment>())?.agent_token;
        if (token == null || token.Length != 64 || !token.All(Uri.IsHexDigit)) throw new InvalidDataException();
        PcCredential.Save(path, scope, token);
        return token;
    }
}

internal sealed class RegistrationPanel(HttpClient http, LinkClient connection, SetupAuthorization? authorization)
{
    internal sealed record Status(
        [property: JsonRequired] Guid? device_id, [property: JsonRequired] string? name,
        [property: JsonRequired] string? owner_hint, [property: JsonRequired] bool qr_active,
        [property: JsonRequired] Guid? claim_id, [property: JsonRequired] string? applicant_hint, bool setup_complete = false, string? management = null,
        string? game_control = null, string? member_management = null,
        string? member_download = null, string? member_install = null, string? member_exit = null);
    private sealed record Issue(string qr, int expires_in);
    private sealed record Active(Guid View, Guid? Device, string Qr, long Expires, Guid? Claim = null);
    private Active? active;
    private (Guid View, Guid? Device)? displayed;
    private (Guid View, Guid Device, Guid Login, Status Sample)? managementView;
    private volatile string? commandDevice;

    internal async Task<Status> Read(CancellationToken stop, Guid? login = null)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "v1/pc");
        if (login.HasValue) request.Headers.Add("Link-Management-Login", login.Value.ToString("D"));
        using var result = await http.SendAsync(request, stop);
        result.EnsureSuccessStatusCode();
        var status = await result.Content.ReadFromJsonAsync<Status>(stop) ?? throw new InvalidDataException();
        if (status.device_id == Guid.Empty || (status.device_id == null && status.owner_hint != null) ||
            (status.device_id != null && (string.IsNullOrWhiteSpace(status.owner_hint) || string.IsNullOrWhiteSpace(status.name))))
            throw new InvalidDataException();
        if (status.device_id != null || status.setup_complete) authorization?.Confirm();
        return status;
    }

    internal async Task RunCommands(Uri origin, HttpMessageInvoker socket, string token, string folder,
        Guid device, CancellationToken stop)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stop);
        using var bound = new HttpMessageInvoker(new RegistrationSocket(socket, this, device, lifetime));
        var id = device.ToString("D");
        commandDevice = id;
        try { await connection.RunAsync(origin, bound, token, Path.Combine(folder, id), lifetime.Token, device); }
        finally { commandDevice = null; }
    }

    // LinkClient retries inside the lifetime of one open journal. A new registration
    // must leave that loop before any old pending reports can reach the new socket.
    private sealed class RegistrationSocket(HttpMessageInvoker socket, RegistrationPanel panel, Guid device,
        CancellationTokenSource lifetime) : HttpMessageHandler
    {
        private bool attempted;

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken stop)
        {
            if (attempted && (await panel.Read(stop)).device_id != device)
            {
                lifetime.Cancel();
                throw new OperationCanceledException(lifetime.Token);
            }
            attempted = true;
            request.Headers.Add("Link-Device-Id", device.ToString("D"));
            return await socket.SendAsync(request, stop);
        }
    }

    // AgentPipe processes one settings request at a time. Never expose a QR or claim to another view.
    internal async Task<SettingsReply> Handle(SettingsRequest request, CancellationToken stop)
    {
        var view = request.View;
        if (view == Guid.Empty || http.DefaultRequestHeaders.Authorization == null) throw new InvalidDataException();
#if VERIFY_UPDATE && !SEOUL_RELEASE
        // Only the isolated mock launcher can probe this build. Never change the active settings view.
        if (request.Operation == "probe")
        {
            var build = typeof(Program).Assembly.GetName().Version!.ToString();
            Status current;
            try { current = await Read(stop); }
            catch (HttpRequestException e) when (e.StatusCode is null or >= HttpStatusCode.InternalServerError)
            {
                return new("waiting", build, false);
            }
            catch (OperationCanceledException) when (!stop.IsCancellationRequested)
            {
                return new("waiting", build, false);
            }
            catch (HttpRequestException) { return new("rejected", build, false); }
            var device = current.device_id?.ToString("D");
            if (device != request.Name) return new("mismatch", build, false);
            if (device == null) return new("ready", build, false);
            return new("registered", build, commandDevice == device && connection.IsConnected);
        }
#endif
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (active?.Expires <= now) active = null;
        if (request.Operation == "cancel")
        {
            if (displayed?.View == view) displayed = null;
            if (managementView?.View == view) managementView = null;
            if (active?.View == view)
            {
                var qr = active.Qr;
                active = null;
                using var cancel = await http.PostAsJsonAsync("v1/pc/cancel", new { qr }, stop);
                if (cancel.StatusCode != HttpStatusCode.NotFound) cancel.EnsureSuccessStatusCode();
            }
            return new("checking", "", false);
        }
        var state = await Read(stop, request.Login);
        var name = state.name ?? Environment.MachineName;
        var online = state.device_id is Guid id && commandDevice == id.ToString("D") && connection.IsConnected;
        if (active?.Device != state.device_id || (!state.qr_active && state.claim_id == null)) active = null;
        if (active != null && active.View != view) return new("busy", name, online, state.owner_hint);
        switch (request.Operation)
        {
            case "approveManagement" or "revokeManagement" or "approveGameControl" or "revokeGameControl"
                or "approveMemberManagement" or "revokeMemberManagement"
                or "approveMemberDownload" or "revokeMemberDownload" or "approveMemberInstall" or "revokeMemberInstall"
                or "approveMemberExit" or "revokeMemberExit" when active == null:
                bool approve = request.Operation.StartsWith("approve", StringComparison.Ordinal);
                var (permission, current) = request.Operation switch
                {
                    "approveManagement" or "revokeManagement" => ("management", state.management),
                    "approveGameControl" or "revokeGameControl" => ("game_control", state.game_control),
                    "approveMemberManagement" or "revokeMemberManagement" => ("member_management", state.member_management),
                    "approveMemberDownload" or "revokeMemberDownload" => ("member_download", state.member_download),
                    "approveMemberInstall" or "revokeMemberInstall" => ("member_install", state.member_install),
                    "approveMemberExit" or "revokeMemberExit" => ("member_exit", state.member_exit),
                    _ => throw new InvalidDataException()
                };
                if (!online || state.device_id is not Guid deviceId || request.Login is not Guid login ||
                    (approve ? current != "required" : current is not ("approved" or "inactive")) ||
                    managementView != (view, deviceId, login, state))
                    throw new InvalidDataException();
                managementView = null;
                using (var change = new HttpRequestMessage(HttpMethod.Post, "v1/pc/management"))
                {
                    change.Headers.Add("Link-Management", "1");
                    change.Content = permission != "management"
                        ? JsonContent.Create(new { device_id = deviceId, login, approve, scope = permission })
                        : JsonContent.Create(new { device_id = deviceId, login, approve });
                    using var response = await http.SendAsync(change, stop);
                    response.EnsureSuccessStatusCode();
                    return new("checking", name, online);
                }
            case "create" when active == null:
                // A late share click from a retired PC must not create an Owner QR.
                if (displayed != (view, state.device_id)) return new("checking", name, false);
                if (state.device_id != null && request.Name != name) throw new InvalidDataException();
                using (var response = await http.PostAsJsonAsync("v1/pc/qr", new { name = request.Name, state.device_id }, stop))
                {
                    response.EnsureSuccessStatusCode();
                    var qr = await response.Content.ReadFromJsonAsync<Issue>(stop) ?? throw new InvalidDataException();
                    active = new(view, state.device_id, qr.qr, now + qr.expires_in * 1000L);
                    return new("preparing", name, online, state.owner_hint);
                }
            case "confirm" when active?.Claim != null && active.Claim == state.claim_id:
                using (var response = await http.PostAsJsonAsync("v1/pc/confirm", new { state.claim_id }, stop))
                {
                    response.EnsureSuccessStatusCode();
                    active = null;
                    return new("checking", name, false);
                }
            case "status":
                displayed = (view, state.device_id);
                managementView = active == null && online && state.device_id is Guid registered &&
                    request.Login is Guid scope
                    ? (view, registered, scope, state) : null;
                if (active != null)
                {
                    if (state.claim_id != null && state.applicant_hint != null)
                    {
                        active = active with { Claim = state.claim_id };
                        return new("claim", name, false, Applicant: state.applicant_hint);
                    }
                    if (state.qr_active)
                        return new("pending", name, online, state.owner_hint, Qr: active.Qr, Expires: active.Expires);
                }
                return new(state.device_id == null ? "ready" : "registered", name, online, state.owner_hint, Management: managementView?.Sample.management,
                    GameControl: managementView?.Sample.game_control, MemberManagement: managementView?.Sample.member_management,
                    MemberDownload: managementView?.Sample.member_download, MemberInstall: managementView?.Sample.member_install,
                    MemberExit: managementView?.Sample.member_exit);
            default: throw new InvalidDataException();
        }
    }
}
