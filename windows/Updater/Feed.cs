using System.Diagnostics;
using System.IO;
using System.Net;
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
        var message = FormattableString.Invariant($"UneekorLinkAgent/win-x64\n{Id}\n{Size}\n{Sha256}\n{Expires}");
        VerifySignature(publicKey, message, Signature);
    }

    internal static void VerifySignature(string publicKey, string message, string signature)
    {
        var key = Convert.FromHexString(publicKey);
        if (key.Length != 65 || key[0] != 4) throw new InvalidDataException();
        using var signer = ECDsa.Create(new ECParameters {
            Curve = ECCurve.NamedCurves.nistP256, Q = new ECPoint { X = key[1..33], Y = key[33..] }
        });
        if (!signer.VerifyData(Encoding.UTF8.GetBytes(message), Convert.FromHexString(signature), HashAlgorithmName.SHA256,
            DSASignatureFormat.IeeeP1363FixedFieldConcatenation)) throw new InvalidDataException();
    }
}

internal sealed record Settings(string Origin, string Channel, string PublicKey);
internal sealed record Profile(string Origin, string? Ca, bool AllowLaunch);
internal sealed record Package(Release Build, string Audience, string Notes, string Signature)
{
    internal void Verify(Release? target, string publicKey)
    {
        if (target == null || Build != target || Audience is not ("dev" or "qa" or "user") ||
            !target.Id.EndsWith("-" + Audience, StringComparison.Ordinal) ||
            string.IsNullOrWhiteSpace(Notes) || Notes.Contains('\0') || Encoding.UTF8.GetByteCount(Notes) > 2048)
            throw new InvalidDataException();
        Release.VerifySignature(publicKey, $"UneekorLinkSetup/v1\n{target.Signature}\n{Audience}\n{Notes}", Signature);
    }
}
internal sealed record Policy(long Revision, Release? Target, bool Online, Release[] Builds, Package? Package = null,
    bool Required = false)
{
    internal bool WatchActivity(long revision, string phase) =>
        Required && Target != null && Revision == revision && phase is "launcher" or "game" or "session";

    internal bool WatchJournal(long revision, string? running, bool pendingResult) =>
        pendingResult && Required && Online && Revision == revision && Target != null && running != null && Target.Id != running;
}

// The watcher keeps both events alive across checks made by the tray or --once.
internal sealed class LocalHolds : IDisposable
{
    private readonly EventWaitHandle activity = UpdateSignals.ActivityHold();
    private readonly EventWaitHandle journal = UpdateSignals.JournalHold();
    internal Guid? Device { get; set; }

    internal void Reset()
    {
        activity.Reset();
        journal.Reset();
    }

    internal void Update(Policy policy, long revision, string phase, string? running, bool pendingResult)
    {
        Reset();
        if (policy.WatchActivity(revision, phase)) activity.Set();
        else if (phase == "waiting" && policy.WatchJournal(revision, running, pendingResult)) journal.Set();
    }

    internal bool ShouldCheckActivity(string folder) => activity.WaitOne(0) ||
        (journal.WaitOne(0) && Device is Guid device && Feed.IsJournalClear(folder, device));

    public void Dispose()
    {
        activity.Dispose();
        journal.Dispose();
    }
}

internal sealed record Ticket(Guid session_id, Guid attempt_id);
internal sealed record Permit(Ticket Ticket, int ttl_ms);
internal sealed record Registration(Guid? device_id, bool qr_active, string? claim_id);
internal sealed record Pending(Ticket Ticket, long Revision, string Release);
internal sealed record PolicyCheck(long AtMs, string Running, string State)
{
    internal static bool Completed(string phase) => phase is "ready" or "verified" or "stopped";
}
internal sealed record Receipt(Guid Device, string Channel, long Revision, long Counter, string[] Failed, Pending? Pending,
    PolicyCheck? LastCheck = null, bool Retry = false)
{
    internal static readonly TimeSpan ReportInterval = TimeSpan.FromMinutes(15);

    internal TimeSpan UntilPolicy(long nowMs, string audience)
    {
        if (Retry || Pending != null || LastCheck is not { AtMs: > 0, Running.Length: > 0 } check ||
            !PolicyCheck.Completed(check.State) || check.AtMs > nowMs || Failed.Contains(check.Running))
            return TimeSpan.Zero;
        // Internal QA and general installations share the QA channel.
        var interval = Channel == "QA" && audience == "user" ? TimeSpan.FromDays(1) : ReportInterval;
        var remaining = (long)interval.TotalMilliseconds - (nowMs - check.AtMs);
        return remaining > 0 ? TimeSpan.FromMilliseconds(remaining) : TimeSpan.Zero;
    }
}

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
    internal Guid Device => saved.Device;
    internal long Revision => saved.Revision;
    internal string? PendingRelease => saved.Pending?.Release;
    internal bool Trial => http.BaseAddress!.IsLoopback;
    internal bool Blocked(string id) => saved.Failed.Contains(id);
    internal bool JournalClear => IsJournalClear(folder, Device);
    internal static bool IsJournalClear(string folder, Guid device) =>
        !Directory.EnumerateFiles(Path.Combine(folder, device.ToString("D")), "*.pending*").Any();
    internal PolicyCheck? LastCheck => saved.LastCheck;
#if MANAGED_SETUP
    private static string Audience => ManagedSetup.Audience;
#else
    // Standalone Updater is only distributed for internal DEV and QA trials.
    private const string Audience = "internal";
#endif
    internal TimeSpan UntilPolicy => saved.UntilPolicy(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Audience);
    internal TimeSpan NextReport
    {
        get
        {
            var due = UntilPolicy;
            return due < Receipt.ReportInterval ? due : Receipt.ReportInterval;
        }
    }

    internal static Uri CheckProfile(string folder, Profile config, Settings settings)
    {
        var uri = new Uri(config.Origin);
        if (uri.Scheme != "https" || uri.UserInfo != "" || uri.Fragment != "" || uri.AbsoluteUri != settings.Origin ||
            settings.Channel is not ("DEV" or "QA") ||
            File.Exists(AgentPipe.Config + ".disabled")) throw new InvalidDataException();
        if (uri.IsLoopback)
        {
            if (config.AllowLaunch || config.Ca == null || uri.PathAndQuery != "/" ||
                !Path.GetFullPath(folder).StartsWith(Path.Combine(Path.GetTempPath(), "uneekor-link-smoke-"),
                    StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
        }
        else if (!uri.IsDefaultPort || uri.PathAndQuery != "/shared/" || config.Ca != null) throw new InvalidDataException();
        return uri;
    }

    internal Feed(string folder, Profile config, Settings settings)
    {
        this.folder = folder;
        this.settings = settings;
        var uri = CheckProfile(folder, config, settings);
#if VERIFY_MANAGED_SETUP
        // Temporary installation profiles can exercise an active credential offline.
        if (!uri.IsLoopback) throw new InvalidDataException();
#endif
        if (File.Exists(Path.Combine(folder, PcCredential.Pending))) throw new InvalidDataException();
        var handler = new SocketsHttpHandler { UseProxy = false, AllowAutoRedirect = false, UseCookies = false };
        if (uri.IsLoopback)
        {
            handler.SslOptions.CertificateChainPolicy = new X509ChainPolicy {
                TrustMode = X509ChainTrustMode.CustomRootTrust,
                CustomTrustStore = { X509Certificate2.CreateFromPem(File.ReadAllText(config.Ca!)) },
                RevocationMode = X509RevocationMode.NoCheck
            };
        }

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

    private HttpResponseMessage Post(string phase, bool statusOnly)
    {
        // A crash or a lost response during a policy check must not leave the
        // previous successful check suppressing recovery for another day.
        Persist(saved with { Counter = checked(saved.Counter + 1), Retry = saved.Retry || !statusOnly });
        var path = statusOnly ? "v1/pc/updates?status_only=true" : "v1/pc/updates";
        return http.PostAsJsonAsync(path, new {
            device_id = saved.Device, channel = saved.Channel, counter = saved.Counter,
            revision = saved.Revision, running = Running, state = phase
        }).GetAwaiter().GetResult();
    }

    internal bool Refresh(PolicyCheck check)
    {
        Running = check.Running;
        using var response = Post(check.State, statusOnly: true);
        if (response.StatusCode == HttpStatusCode.Conflict)
        {
            Running = null;
            return false;
        }
        // Older servers return the full policy. Never acknowledge its revision
        // or schedule a replacement from a status-only response.
        response.EnsureSuccessStatusCode();
        return true;
    }

    private Policy ReadPolicy(HttpResponseMessage response)
    {
        response.EnsureSuccessStatusCode();
        var policy = response.Content.ReadFromJsonAsync<Policy>().GetAwaiter().GetResult() ?? throw new InvalidDataException();
        if (policy.Revision < saved.Revision || policy.Builds is not { Length: > 0 and <= 64 }) throw new InvalidDataException();
        foreach (var build in policy.Builds) build.Verify(settings.PublicKey);
        if (policy.Target is { } b && (!policy.Builds.Contains(b) || b.Expires <= DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))
            throw new InvalidDataException();
        policy.Package?.Verify(policy.Target, settings.PublicKey);
        return policy;
    }

    internal Policy Preview()
    {
        // Never fall back to POST. Even a "waiting" report changes the receipt and the retry schedule.
        using var response = http.GetAsync("v1/pc/updates").GetAwaiter().GetResult();
        if (response.StatusCode is HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotFound)
            throw new NotSupportedException();
        return ReadPolicy(response);
    }

    internal Policy Report(string phase)
    {
        using var response = Post(phase, statusOnly: false);
        var policy = ReadPolicy(response);
        if (saved.Revision != policy.Revision) Persist(saved with { Revision = policy.Revision });
        return policy;
    }

    internal string Complete(string phase, bool pendingResult = false)
    {
        var revision = saved.Revision;
        var policy = Report(phase);
        // The hold report itself may already return a stop, rollback or a different assignment.
        using var holds = new LocalHolds();
        holds.Update(policy, revision, phase, Running, pendingResult);
        if (!PolicyCheck.Completed(phase)) return phase;
        if (!policy.Online || Running == null || policy.Revision != revision ||
            (phase == "verified" ? policy.Target?.Id != Running : policy.Target != null)) return "waiting";
        Persist(saved with {
            LastCheck = new PolicyCheck(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), Running, phase),
            Retry = false
        });
        return phase;
    }

    internal string? Download(Release b)
    {
        var file = Path.Combine(folder, "release-" + b.Sha256 + ".verified");
        if (b.Build.Matches(file)) return file;
        var temp = file + ".part";
        using var changed = UpdateSignals.ListenForChanges();
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(4));
        using var transfer = DownloadToFile(b, temp, timeout.Token);
        // A stalled response must not delay a stop until the four-minute HTTP timeout.
        if (WaitHandle.WaitAny([((IAsyncResult)transfer).AsyncWaitHandle, changed]) == 1) timeout.Cancel();
        try { transfer.GetAwaiter().GetResult(); }
        catch (OperationCanceledException) when (changed.WaitOne(0))
        {
            File.Delete(temp);
            return null;
        }
        if (!b.Build.Matches(temp)) throw new InvalidDataException();
        File.Move(temp, file, true);
        return file;
    }

    private async Task DownloadToFile(Release b, string temp, CancellationToken stop)
    {
        using var response = await http.GetAsync("v1/pc/updates/" + b.Id, HttpCompletionOption.ResponseHeadersRead, stop);
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength != b.Size) throw new InvalidDataException();
        using (var dest = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None))
        {
            await response.Content.CopyToAsync(dest, stop);
            dest.Flush(true);
        }
    }

    internal bool Reserve(UpdatePoint point, Release build, long revision, out bool pendingResult)
    {
        pendingResult = !JournalClear;
        if (pendingResult) return false;
        if (point == UpdatePoint.Checking) lease.Restart();
        else if (ticket == null || lease.ElapsedMilliseconds >= lifetime) return false;
        var operation = point switch {
            UpdatePoint.Checking => "reserve", UpdatePoint.Prepared => "check",
            UpdatePoint.Stopped => "stopped", _ => throw new InvalidOperationException()
        };
        using var response = PostTransition(operation, build.Id, revision);
        if (!response.IsSuccessStatusCode) return false;
        var permit = response.Content.ReadFromJsonAsync<Permit>().GetAwaiter().GetResult();
        if (permit == null || (ticket != null && permit.Ticket != ticket) ||
            permit.Ticket.attempt_id == Guid.Empty || permit.Ticket.session_id == Guid.Empty) return false;
        ticket = permit.Ticket;
        lifetime = permit.ttl_ms;
        if (point == UpdatePoint.Stopped)
            Persist(saved with { Pending = new Pending(ticket, revision, build.Id) });
        // A result can arrive while the server is granting the reservation.
        var clear = JournalClear;
        if (lease.ElapsedMilliseconds >= lifetime) return false;
        pendingResult = !clear;
        return clear;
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
            using var response = PostTransition("release", id, revision);
            if (saved.Pending?.Ticket == ticket && ConfirmsRelease(response, ticket))
                Persist(saved with { Pending = null });
        }
        catch (Exception) { /* Keep the persisted ticket for retry when the reply or local write fails. */ }
        finally { ticket = null; }
    }

    private sealed record TransitionError(string Error);

    // A transient failure can leave the original admission fence active on the server.
    internal static bool ConfirmsRelease(HttpResponseMessage response, Ticket expected) => response.StatusCode switch
    {
        HttpStatusCode.OK => response.Content.ReadFromJsonAsync<Permit>().GetAwaiter().GetResult()?.Ticket == expected,
        HttpStatusCode.Conflict => response.Content.ReadFromJsonAsync<TransitionError>().GetAwaiter().GetResult()?.Error == "transition_changed",
        _ => false
    };

    private HttpResponseMessage PostTransition(string operation, string release, long revision) =>
        http.PostAsJsonAsync("v1/pc/transition", new {
            release, revision, request = new { device_id = saved.Device, operation, ticket }
        }).GetAwaiter().GetResult();

    public void Dispose() => http.Dispose();
}
