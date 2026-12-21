using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using UneekorLauncher.Link;

namespace Uneekor.Link.Updates;

internal sealed record Release(string Id, long Size, string Sha256, long Expires, string Signature)
{
    internal AgentBuild Build => new(Id, Sha256);

    internal void Verify(string publicKey)
    {
        if (Size is <= 0 or > 268435456 || string.IsNullOrEmpty(Id) || Id.Length > 48 ||
            !char.IsAsciiLetterOrDigit(Id[0]) || !Id.All(c => char.IsAsciiLetterOrDigit(c) || "._-".Contains(c)) ||
            Sha256.Length != 64 || !Sha256.All(char.IsAsciiHexDigitUpper)) throw new InvalidDataException();
        var key = Convert.FromHexString(publicKey);
        if (key.Length != 65 || key[0] != 4) throw new InvalidDataException();
        using var signer = ECDsa.Create(new ECParameters {
            Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = key[1..33], Y = key[33..] }
        });
        var message = FormattableString.Invariant($"UneekorLinkAgent/win-x64\n{Id}\n{Size}\n{Sha256}\n{Expires}");
        if (!signer.VerifyData(Encoding.UTF8.GetBytes(message), Convert.FromHexString(Signature), HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) throw new InvalidDataException();
    }
}

internal sealed record Settings(string Origin, string Channel, string PublicKey);
internal sealed record Profile(string Origin, string? Ca, bool AllowLaunch);
internal sealed record Policy(long Revision, Release? Target, bool Online, Release[] Builds);
internal sealed record Ticket(Guid session_id, Guid attempt_id);
internal sealed record Permit(Ticket Ticket, int ttl_ms);
internal sealed record Registration(Guid? device_id, bool qr_active, string? claim_id);
internal sealed record Pending(Ticket Ticket, long Revision, string Release);
internal sealed record Receipt(Guid Device, string Channel, long Revision, long Counter, string[] Failed, Pending? Pending);

internal sealed class Feed : IDisposable
{
    private readonly HttpClient http;
    private readonly Settings settings;
    private readonly string state;
    private readonly string folder;
    private Receipt saved;
    private Ticket? ticket;
    private readonly Stopwatch lease = new();
    private int lifetime;
    internal string? Running { get; set; }
    internal long Revision => saved.Revision;
    internal bool Trial => http.BaseAddress!.IsLoopback;
    internal bool Blocked(string id) => saved.Failed.Contains(id);
    internal bool JournalClear => !Directory.EnumerateFiles(Path.Combine(folder, saved.Device.ToString("D")), "*.pending*").Any();

    internal Feed(string folder, Profile config, Settings settings)
    {
        this.folder = folder;
        this.settings = settings;
        var uri = new Uri(config.Origin);
        var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false };
        if (uri.Scheme != "https" || uri.UserInfo != "" || uri.Fragment != "" || uri.AbsoluteUri != settings.Origin ||
            settings.Channel is not ("DEV" or "QA") || File.Exists(Path.Combine(folder, PcCredential.Pending)) ||
            File.Exists(AgentPipe.Config + ".disabled")) throw new InvalidDataException();
        if (uri.IsLoopback)
        {
            if (config.AllowLaunch || config.Ca == null || uri.PathAndQuery != "/" ||
                !Path.GetFullPath(folder).StartsWith(Path.Combine(Path.GetTempPath(), "uneekor-link-smoke-"),
                    StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
                TrustMode = X509ChainTrustMode.CustomRootTrust,
                CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(config.Ca)) },
                RevocationMode = X509RevocationMode.NoCheck
            };
        }
        else if (!uri.IsDefaultPort || uri.PathAndQuery != "/shared/" || config.Ca != null) throw new InvalidDataException();

        http = new HttpClient(handler) { BaseAddress = uri, Timeout = TimeSpan.FromSeconds(8), MaxResponseContentBufferSize = 131072 };
        http.DefaultRequestHeaders.Authorization = new("Bearer",
            PcCredential.Read(Path.Combine(folder, PcCredential.Active), PcCredential.Scope(uri)));
        var id = ReadRegistration().device_id ?? throw new InvalidDataException();
        state = Path.Combine(folder, "update-" + id.ToString("D") + ".json");
        saved = File.Exists(state) ? JsonSerializer.Deserialize<Receipt>(File.ReadAllBytes(state)) ?? throw new InvalidDataException()
            : new Receipt(id, settings.Channel, 0, 0, [], null);
        if (saved.Device != id || saved.Channel != settings.Channel || id == Guid.Empty) throw new InvalidDataException();
    }

    private Registration ReadRegistration() =>
        http.GetFromJsonAsync<Registration>("v1/pc").GetAwaiter().GetResult() ?? throw new InvalidDataException();

    internal bool Registered()
    {
        var pc = ReadRegistration();
        return pc.device_id == saved.Device && !pc.qr_active && pc.claim_id == null;
    }

    private void Persist(Receipt next)
    {
        var temp = state + ".tmp";
        using (var stream = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(stream, next);
            stream.Flush(true);
        }
        File.Move(temp, state, true);
        saved = next;
    }

    internal void Block(string id)
    {
        if (!Blocked(id)) Persist(saved with { Failed = [..saved.Failed, id] });
    }

    internal Policy Report(string phase)
    {
        Persist(saved with { Counter = checked(saved.Counter + 1) });
        using var response = http.PostAsJsonAsync("v1/pc/updates", new {
            device_id = saved.Device, channel = saved.Channel, counter = saved.Counter,
            revision = saved.Revision, running = Running, state = phase
        }).GetAwaiter().GetResult();
        response.EnsureSuccessStatusCode();
        var policy = response.Content.ReadFromJsonAsync<Policy>().GetAwaiter().GetResult() ?? throw new InvalidDataException();
        if (policy.Revision < saved.Revision || policy.Builds is not { Length: > 0 and <= 64 }) throw new InvalidDataException();
        foreach (var build in policy.Builds) build.Verify(settings.PublicKey);
        if (policy.Target is { } b && (!policy.Builds.Contains(b) || b.Expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))
            throw new InvalidDataException();
        if (saved.Revision != policy.Revision) Persist(saved with { Revision = policy.Revision });
        return policy;
    }

    internal string Download(Release b)
    {
        var file = Path.Combine(folder, "release-" + b.Sha256 + ".verified");
        if (b.Build.Matches(file)) return file;
        var temp = file + ".part";
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        using var response = http.GetAsync("v1/pc/updates/" + b.Id, HttpCompletionOption.ResponseHeadersRead, timeout.Token)
            .GetAwaiter().GetResult();
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength != b.Size) throw new InvalidDataException();
        using (var dest = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            response.Content.CopyToAsync(dest, timeout.Token).GetAwaiter().GetResult();
            dest.Flush(true);
        }
        if (!b.Build.Matches(temp)) throw new InvalidDataException();
        File.Move(temp, file, true);
        return file;
    }

    internal bool Reserve(UpdatePoint point, Release build, long revision)
    {
        if (point == UpdatePoint.Checking) lease.Restart();
        else if (ticket == null || lease.ElapsedMilliseconds >= lifetime) return false;
        var operation = point switch {
            UpdatePoint.Checking => "reserve", UpdatePoint.Prepared => "check",
            UpdatePoint.Stopped => "stopped", _ => throw new InvalidOperationException()
        };
        var permit = Transition(operation, build.Id, revision);
        if (permit == null || (ticket != null && permit.Ticket != ticket) ||
            permit.Ticket.attempt_id == Guid.Empty || permit.Ticket.session_id == Guid.Empty) return false;
        ticket = permit.Ticket;
        lifetime = permit.ttl_ms;
        if (point == UpdatePoint.Stopped)
            Persist(saved with { Pending = new Pending(ticket, revision, build.Id) });
        return JournalClear && lease.ElapsedMilliseconds < lifetime;
    }

    internal void ReleasePending()
    {
        if (saved.Pending is not { } pending) return;
        ticket = pending.Ticket;
        Release(pending.Release, pending.Revision);
    }

    internal void Release(string id, long revision)
    {
        if (ticket == null) return;
        try {
            Transition("release", id, revision);
            if (saved.Pending?.Ticket == ticket) Persist(saved with { Pending = null });
        }
        catch (Exception) { /* The server expires the exact ticket even when the response is lost. */ }
        finally { ticket = null; }
    }

    private Permit? Transition(string operation, string release, long revision)
    {
        using var response = http.PostAsJsonAsync("v1/pc/transition", new {
            release, revision, request = new { device_id = saved.Device, operation, ticket }
        }).GetAwaiter().GetResult();
        if (!response.IsSuccessStatusCode) return null;
        return response.Content.ReadFromJsonAsync<Permit>().GetAwaiter().GetResult();
    }

    public void Dispose() => http.Dispose();
}
