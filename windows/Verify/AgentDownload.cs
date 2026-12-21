using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using UneekorLauncher.Link;

internal enum DownloadStatus
{
    Verified, PolicyOnly, Stopped, TargetChanged, CandidateLocked, PolicySaveBlocked, PolicyReadBlocked,
    WithdrawalSaveBlocked, PolicyStorageBlocked, PolicyRecoveryRequired
}

// Trial only. The parent supplies the trust anchors and pins the local B build independently of HTTPS.
internal sealed class AgentDownload(string profile, string ca, DownloadFeed feed, AgentBuild build,
    TimeProvider? clock = null)
{
    private sealed record Signed(byte[] Payload, byte[] Signature);
    private sealed record Policy(string Channel, Guid Installation, long Sequence, long Expires,
        string? Release, string? ManifestHash, bool Stopped = false);
    private sealed record Manifest(string Release, string Product, string Platform, string Version,
        long Size, string Sha256, byte[] FileSignature, long Expires);

    private readonly string cache = Path.Combine(profile, "download");
    private string Latest => Path.Combine(cache, "policy.json");
    private string Pending => Path.Combine(cache, "policy.pending");
    private string Withdrawal => Path.Combine(cache, "policy.withdrawal");
    private string PendingWithdrawal => Path.Combine(cache, "policy.withdrawal.pending");
    private string Receiving => Path.Combine(cache, "policy.receiving");
    private string Partial => Path.Combine(cache, build.Digest + ".part");
    private string Verified => Path.Combine(cache, build.Digest + ".verified");
    private long Now => (clock ?? TimeProvider.System).GetUtcNow().ToUnixTimeMilliseconds();
    private sealed record Candidate(Policy Policy, long Expires);
    private Candidate? staged;
    private CommandReservation? waiting;
    internal void ConfirmConnection()
    {
        waiting?.Release();
        waiting = null;
    }
    internal string? DeferredBy { get; private set; }
    internal Action<PolicyPoint>? PolicyCheckpoint { get; set; }

    private static void Require(bool valid, string reason)
    {
        if (!valid) throw new InvalidDataException(reason);
    }

    private static void Verify(byte[] key, byte[] hash, byte[] signature, string reason)
    {
        using var verifier = ECDsa.Create();
        verifier.ImportSubjectPublicKeyInfo(key, out var used);
        Require(used == key.Length && signature is { Length: 64 } && verifier.VerifyHash(hash, signature), reason);
    }

    private static T Read<T>(byte[] bytes, byte[] key, string reason)
    {
        try
        {
            var signed = JsonSerializer.Deserialize<Signed>(bytes);
            if (signed?.Payload == null) throw new InvalidDataException(reason);
            Verify(key, SHA256.HashData(signed.Payload), signed.Signature, reason);
            return JsonSerializer.Deserialize<T>(signed.Payload) ?? throw new InvalidDataException(reason);
        }
        catch (JsonException e) { throw new InvalidDataException(reason, e); }
    }

    private Policy ReadPolicy(byte[] bytes)
    {
        var policy = Read<Policy>(bytes, feed.PolicyKey, "PolicySignature");
        Require(policy.Channel == "DEV" && policy.Installation == feed.Installation &&
            policy.Installation != Guid.Empty, "PolicyScope");
        Require(policy.Sequence > 0 && (policy.Stopped
            ? policy.Release == null && policy.ManifestHash == null
            : !string.IsNullOrWhiteSpace(policy.Release) && policy.ManifestHash is { Length: 64 }
                && policy.ManifestHash.All(char.IsAsciiHexDigitUpper)), "InvalidPolicy");
        return policy;
    }

    private bool OffersCandidate(Policy policy) => !policy.Stopped && policy.Release == feed.CandidateRelease;

    private static void CheckOrder(Policy? previous, Policy next)
    {
        if (previous == null) return;
        Require(next.Sequence >= previous.Sequence, "OlderPolicy");
        if (next.Sequence == previous.Sequence) Require(next == previous, "ConflictingPolicy");
    }

    private bool TryReadStoredPolicy(string path, out Policy? policy)
    {
        // File.Exists can hide access failures. Only a missing file has no sequence to enforce.
        policy = null;
        byte[] bytes;
        try { bytes = File.ReadAllBytes(path); }
        catch (FileNotFoundException) { return true; }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException) { return false; }
        policy = ReadPolicy(bytes);
        return true;
    }

    private DownloadStatus? CheckWithdrawal(Policy policy, PolicyReservation receipt, bool historyReady, out Policy? withdrawal)
    {
        var readable = TryReadStoredPolicy(Withdrawal, out withdrawal);
        if (!TryReadStoredPolicy(PendingWithdrawal, out var incoming))
        {
            // The unreadable record may predate B. Keep this withdrawal separately until both
            // sequences can be compared, even if the server never sends this response again.
            if (!OffersCandidate(policy)) receipt.KeepForRecovery();
            return DownloadStatus.PolicyReadBlocked;
        }
        if (withdrawal != null) Require(!OffersCandidate(withdrawal), "InvalidPolicy");
        if (incoming != null) Require(!OffersCandidate(incoming), "InvalidPolicy");
        if (historyReady && readable)
        {
            // With no outstanding withdrawal, the normal policy commit can proceed directly.
            if (withdrawal == null && incoming == null) return null;
            CheckOrder(withdrawal, policy);
            CheckOrder(incoming, policy);
        }

        // Keep the flushed response under a known name if Windows denies the final rename.
        // A second withdrawal may arrive while the first rename is still blocked.
        try
        {
            var newest = Math.Max(withdrawal?.Sequence ?? 0, incoming?.Sequence ?? 0);
            if (!OffersCandidate(policy) && policy.Sequence > newest)
            {
                receipt.SaveTo(PendingWithdrawal);
                incoming = policy;
            }
            if (!readable) return DownloadStatus.PolicyReadBlocked;
            if (incoming == null) return null;
            if (incoming.Sequence > (withdrawal?.Sequence ?? 0))
            {
                File.Move(PendingWithdrawal, Withdrawal, overwrite: true);
                withdrawal = incoming;
            }
            else File.Delete(PendingWithdrawal);
            return null;
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException)
        {
            return DownloadStatus.WithdrawalSaveBlocked;
        }
    }

    private DownloadStatus? CheckHistory(Policy policy, PolicyReservation receipt, out Policy? last, out Policy? pending)
    {
        pending = null;
        var historyReady = TryReadStoredPolicy(Latest, out last) && TryReadStoredPolicy(Pending, out pending);
        var recorded = pending ?? last;
        if (historyReady)
        {
            if (pending != null) CheckOrder(last, pending);
            CheckOrder(recorded, policy);
        }
        if (CheckWithdrawal(policy, receipt, historyReady, out var withdrawal) is { } blocked) return blocked;
        if (!historyReady) return DownloadStatus.PolicyReadBlocked;
        if (withdrawal != null)
        {
            // A fresh response must satisfy all sequence checks before either policy file changes.
            if (withdrawal.Sequence > (recorded?.Sequence ?? 0))
            {
                File.Move(Withdrawal, Pending, overwrite: true);
                pending = withdrawal;
            }
            else File.Delete(Withdrawal);
        }
        return null;
    }

    private DownloadStatus? RecoverReceipt()
    {
        // A crash can leave a signed response, a prefix, or just the reservation. Never
        // infer the missing sequence from the next server response or the old policy.
        try
        {
            if (!TryReadStoredPolicy(Receiving, out var interrupted)) return DownloadStatus.PolicyStorageBlocked;
            if (interrupted == null) return null;
            var offered = OffersCandidate(interrupted);
            var path = offered ? Pending : PendingWithdrawal;
            if (!TryReadStoredPolicy(path, out var previous)) return DownloadStatus.PolicyStorageBlocked;
            if (previous != null && OffersCandidate(previous) != offered) return DownloadStatus.PolicyRecoveryRequired;
            // A locked pending withdrawal could already have a higher signed sequence.
            if (!offered && previous != null && previous.Sequence > interrupted.Sequence)
            {
                File.Delete(Receiving);
                return null;
            }
            CheckOrder(previous, interrupted);
            // Restore only a pending record. A fresh policy must still pass the full history check.
            File.Move(Receiving, path, overwrite: true);
            return null;
        }
        catch (InvalidDataException) { return DownloadStatus.PolicyRecoveryRequired; }
    }

    private async Task<(Policy? Policy, DownloadStatus? Blocked)> LatestPolicy(HttpClient http, CancellationToken token)
    {
        try
        {
            Directory.CreateDirectory(cache);
            if (RecoverReceipt() is { } blocked)
            {
                staged = null;
                return (null, blocked);
            }
            using var receipt = new PolicyReservation(Receiving, PolicyCheckpoint);
            receipt.Reserve();
            receipt.Bytes = await http.GetByteArrayAsync("policy", token);
            return RecordPolicy(receipt);
        }
        catch (Exception e) when (e is UnauthorizedAccessException || e is IOException and not HttpIOException)
        {
            staged = null;
            return (null, DownloadStatus.PolicyStorageBlocked);
        }
    }

    private (Policy Policy, DownloadStatus? Blocked) RecordPolicy(PolicyReservation receipt)
    {
        var policy = ReadPolicy(receipt.Bytes);
        Require(policy.Expires > Now, "PolicyExpired");
        Policy? last, pending;
        try
        {
            if (CheckHistory(policy, receipt, out last, out pending) is { } blocked)
            {
                staged = null;
                return (policy, blocked);
            }
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException)
        {
            staged = null;
            return (policy, DownloadStatus.PolicySaveBlocked);
        }

        // A reissue must not hide a withdrawal that was blocked at the final rename.
        // Only a fresh, authenticated response can advance recovery past this point.
        var offered = OffersCandidate(policy);
        if (offered && pending != null && !OffersCandidate(pending))
        {
            if (!TryCommitPolicy()) return (policy, DownloadStatus.PolicySaveBlocked);
            last = pending;
        }

        // A withdrawal is the durable cleanup instruction. Save it before deleting B,
        // and never overwrite it with a reissue until both stale files are gone.
        if (offered && last != null && !OffersCandidate(last) && !TryDiscardCandidate())
            return (policy, DownloadStatus.CandidateLocked);
        if (policy != last && !TryCommitPolicy(policy == pending ? null : receipt))
            return (policy, DownloadStatus.PolicySaveBlocked);
        if (offered) return (policy, null);
        if (!TryDiscardCandidate()) return (policy, DownloadStatus.CandidateLocked);
        return (policy, policy.Stopped ? DownloadStatus.Stopped : DownloadStatus.TargetChanged);
    }

    private bool TryCommitPolicy(PolicyReservation? receipt = null)
    {
        try
        {
            // Keep the signed sequence across restarts if Windows denies replacement of policy.json.
            receipt?.SaveTo(Pending);
            File.Move(Pending, Latest, overwrite: true);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or IOException)
        {
            staged = null;
            return false;
        }
        PolicyCheckpoint?.Invoke(PolicyPoint.Saved);
        return true;
    }

    private bool TryDiscardCandidate()
    {
        staged = null;
        try
        {
            File.Delete(Partial);
            File.Delete(Verified);
            return true;
        }
        catch (IOException e) when (e.HResult == unchecked((int)0x80070020)) // ERROR_SHARING_VIOLATION
        {
            return false;
        }
    }

    internal async Task<DownloadStatus> Stage(Func<long, bool>? shouldStage = null)
    {
        staged = null;
        using var root = X509Certificate2.CreateFromPem(File.ReadAllText(ca));
        using var http = Client(root);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var token = timeout.Token;
        var (latest, blocked) = await LatestPolicy(http, token);
        if (blocked is { } status) return status;
        var policy = latest ?? throw new InvalidOperationException("Missing download policy");
        // A periodic policy check may fall inside the backoff for this same release.
        if (shouldStage != null && !shouldStage(policy.Sequence)) return DownloadStatus.PolicyOnly;
        var bytes = await http.GetByteArrayAsync("manifest", token);
        var manifest = Read<Manifest>(bytes, feed.ManifestKey, "ManifestSignature");
        Require(Convert.ToHexString(SHA256.HashData(bytes)) == policy.ManifestHash &&
            manifest.Release == policy.Release, "ManifestMismatch");
        Require(manifest.Expires > Now, "ManifestExpired");
        Require(manifest.Product == "UneekorLinkAgent" && manifest.Platform == "win-x64" &&
            manifest.Version == build.Id && manifest.Sha256 == build.Digest &&
            manifest.Size is > 0 and <= 128 * 1024 * 1024, "WrongBuild");
        Verify(feed.FileKey, Convert.FromHexString(build.Digest), manifest.FileSignature, "FileSignature");
        try
        {
            if (!File.Exists(Verified))
            {
                await Transfer(http, manifest.Size, token);
                Require(build.Matches(Partial), "FileDigest");
                File.Move(Partial, Verified);
            }
            else Require(new FileInfo(Verified).Length == manifest.Size && build.Matches(Verified), "FileDigest");
        }
        catch (InvalidDataException)
        {
            TryDiscardCandidate();
            throw;
        }
        var expires = Math.Min(policy.Expires, manifest.Expires);
        Require(expires > Now, "ExpiredDuringTransfer");
        staged = new(policy, expires);
        return DownloadStatus.Verified;
    }

    internal async Task<UpdatePhase> Apply(AgentUpdate update, InstallationCheck installation)
    {
        DeferredBy = null;
        if (staged == null) throw new InvalidDataException("NotVerified");
        DeferredBy = UpdateActivity.BlockedBy(profile, Now);
        if (DeferredBy != null) return UpdatePhase.Deferred;
        using var root = X509Certificate2.CreateFromPem(File.ReadAllText(ca));
        using var http = Client(root);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var (latest, blocked) = await LatestPolicy(http, timeout.Token);
        if (blocked is { } status) throw new InvalidDataException(status.ToString());
        if (!build.Matches(Verified))
        {
            TryDiscardCandidate();
            throw new InvalidDataException("FileDigest");
        }
        if (staged.Policy != latest || staged.Expires <= Now)
        {
            staged = null;
            throw new InvalidDataException("TargetChanged");
        }
        // The policy request, profile check, file copy and Agent exit may each outlive a free bay.
        var expires = staged.Expires;
        var reservation = installation.Reservation();
        var phase = update.Apply(Verified, installation, point =>
        {
            var now = Now;
            DeferredBy = expires <= now ? "Expired" : UpdateActivity.BlockedBy(profile, now);
            if (DeferredBy != null) return false;
            DeferredBy = reservation.Check(point);
            if (DeferredBy != null) return false;
            // The HTTPS check may itself have waited while the bay or profile changed.
            if (!installation.Unchanged()) return false;
            now = Now;
            DeferredBy = expires <= now ? "Expired" : UpdateActivity.BlockedBy(profile, now);
            return DeferredBy == null;
        });
        if (phase == UpdatePhase.WaitingForConnection) waiting = reservation;
        else if (phase is UpdatePhase.Deferred or UpdatePhase.Committed or UpdatePhase.Reverted) reservation.Release();
        return phase;
    }

    private HttpClient Client(X509Certificate2 root) => new(InstallationCheck.LoopbackHandler(root)) {
        BaseAddress = new Uri($"https://127.0.0.1:{feed.Port}/"), MaxResponseContentBufferSize = PolicyReservation.Capacity
    };

    private async Task Transfer(HttpClient http, long size, CancellationToken token)
    {
        var offset = File.Exists(Partial) ? new FileInfo(Partial).Length : 0;
        Require(offset <= size, "InvalidPartial");
        if (offset == size) return;
        using var request = new HttpRequestMessage(HttpMethod.Get, "agent.exe");
        var tag = new EntityTagHeaderValue($"\"{build.Digest}\"");
        if (offset > 0)
        {
            request.Headers.Range = new(offset, null);
            request.Headers.IfRange = new(tag);
        }
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        // An unavailable server says nothing about the identity of the bytes already saved.
        response.EnsureSuccessStatusCode();
        var headers = response.Content.Headers;
        Require(tag.Equals(response.Headers.ETag) && headers.ContentEncoding.Count == 0, "FileIdentity");
        var range = headers.ContentRange;
        Require(offset == 0
            ? response.StatusCode == HttpStatusCode.OK && range == null
            : response.StatusCode == HttpStatusCode.PartialContent && range?.Unit == "bytes" &&
                range.From == offset && range.To == size - 1 && range.Length == size, "InvalidRange");
        Require(headers.ContentLength == size - offset, "FileSize");
        await using var input = await response.Content.ReadAsStreamAsync(token);
        // CopyToAsync already buffers the response. Keep short trailing writes out of a second
        // process-local buffer so a new updater can resume from the bytes handed to Windows.
        using var output = new FileStream(Partial, FileMode.Append, FileAccess.Write, FileShare.None, bufferSize: 1);
        Require(output.Length == offset, "InvalidPartial");
        await input.CopyToAsync(output, token);
        output.Flush(true);
        Require(output.Length == size, "FileSize");
    }
}

internal sealed record DownloadFeed(ushort Port, Guid Installation, string CandidateRelease,
    byte[] PolicyKey, byte[] ManifestKey, byte[] FileKey);
