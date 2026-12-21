using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Text.Json.Serialization;
using UneekorLauncher.Link;

// Read-only admission for the loopback trial. Only the Agent may finish a pending key rename.
internal sealed class InstallationCheck(string folder, Uri origin, string ca, Guid? expected) : ITransitionCheck
{
    private sealed record Settings(string Agent, string Launcher, Uri Origin, string Ca,
        [property: JsonRequired] bool AllowLaunch);
    private sealed record Status([property: JsonRequired] Guid? device_id, [property: JsonRequired] string? name,
        [property: JsonRequired] string? owner_hint, [property: JsonRequired] bool qr_active,
        [property: JsonRequired] Guid? claim_id, [property: JsonRequired] string? applicant_hint,
        bool setup_complete = false);

    private readonly string config = Path.Combine(folder, "agent.json");
    private readonly string pending = Path.Combine(folder, PcCredential.Pending);
    private readonly string active = Path.Combine(folder, PcCredential.Active);
    private string? configHash, keyHash;
    private bool awaiting;
    internal string Result { get; private set; } = "Unchecked";

    internal CommandReservation Reservation() => new(folder, origin, ca, expected);

    internal bool CheckProfile() => CheckProfile(out _);

    private bool CheckProfile(out string secret)
    {
        secret = "";
        try
        {
            Result = "InvalidProfile";
            if (File.Exists(config + ".disabled")) return Reject("Disabled");
            configHash = AgentBuild.Hash(config);
            var settings = JsonSerializer.Deserialize<Settings>(File.ReadAllBytes(config));
            if (settings?.Origin is not { IsAbsoluteUri: true } server) return false;
            if (server.AbsoluteUri != origin.AbsoluteUri) return Reject("OtherServer");
            if (settings.Ca != ca || settings.AllowLaunch || settings.Launcher != Environment.ProcessPath ||
                settings.Agent != Path.Combine(folder, "app", "UneekorLinkAgent.exe")) return false;

            awaiting = File.Exists(pending);
            if (awaiting == File.Exists(active)) return Reject(awaiting ? "BothKeys" : "MissingKey");
            Result = "InvalidKey";
            var path = awaiting ? pending : active;
            keyHash = AgentBuild.Hash(path);
            secret = PcCredential.Read(path, PcCredential.Scope(origin));
            return true;
        }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException
            or CryptographicException or JsonException) { return false; }
    }

    public bool CanBegin()
    {
        if (!CheckProfile(out var secret)) return false;
        try
        {
            Result = "InvalidStatus";
            var status = ReadStatus(secret).GetAwaiter().GetResult();
            if (status.device_id == Guid.Empty ||
                (status.device_id == null && status.owner_hint != null) ||
                (status.device_id != null && (string.IsNullOrWhiteSpace(status.owner_hint) ||
                                              string.IsNullOrWhiteSpace(status.name))) ||
                (status.setup_complete && (!awaiting || status.device_id != null))) return false;
            if (status.qr_active || status.claim_id != null || status.applicant_hint != null)
                return Reject("RegistrationBusy");
            if (status.device_id != expected) return Reject("DeviceMismatch");
            if (!Unchanged()) return false;
            Result = (awaiting, status.device_id, status.setup_complete) switch
            {
                (true, not null, _) => "Approved",
                (true, null, true) => "UnlinkedAfterApproval",
                (true, null, false) => "Pending",
                (false, not null, _) => "Registered",
                _ => "Unregistered"
            };
            return true;
        }
        catch (HttpRequestException e) when (e.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
        {
            return Reject("Unauthorized");
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException)
        {
            return Reject("Unavailable");
        }
        catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException
            or CryptographicException or JsonException) { return false; }
    }

    public bool Unchanged()
    {
        try
        {
            if (!File.Exists(config + ".disabled") && !File.Exists(awaiting ? active : pending) &&
                AgentBuild.Hash(config) == configHash && AgentBuild.Hash(awaiting ? pending : active) == keyHash)
                return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
        return Reject("ProfileChanged");
    }

    private bool Reject(string reason)
    {
        Result = reason;
        return false;
    }

    internal static SocketsHttpHandler LoopbackHandler(X509Certificate2 root)
    {
        var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false };
        handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
            TrustMode = X509ChainTrustMode.CustomRootTrust, CustomTrustStore = { root },
            RevocationMode = X509RevocationMode.NoCheck
        };
        return handler;
    }

    private async Task<Status> ReadStatus(string secret)
    {
        using var root = X509Certificate2.CreateFromPem(File.ReadAllText(ca));
        using var handler = LoopbackHandler(root);
        using var http = new HttpClient(new SetupAuthorization(handler, folder, awaiting)) {
            BaseAddress = origin, Timeout = TimeSpan.FromSeconds(3), MaxResponseContentBufferSize = 4096
        };
        http.DefaultRequestHeaders.Authorization = new("Bearer", secret);
        using var response = await http.GetAsync("v1/pc");
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<Status>() ?? throw new InvalidDataException();
    }
}
