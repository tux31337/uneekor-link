#nullable disable
using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Threading;
using UneekorLauncher.Link.GameUpdates;

namespace Link025
{
    // The simulated issuer is separate from the launcher and absent during recovery.
    internal sealed class TrialOwner(Registration pc, ECDsaCng issuer, Func<UpdateKey, long> check = null)
    {
        private long approvedUntil;

        // Standalone guest tests have no Link connection. The signed WPF fixture
        // supplies a one-shot check, performed outside the coordinator lock.
        internal void Check(UpdateKey key) => approvedUntil = check == null ? long.MaxValue : check(key);

        internal Request Permit(UpdateKey key, Request files)
        {
            if (key != TrialLauncher.KeyFor(pc, files) || files.Release.Expired ||
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= approvedUntil) return null;
            approvedUntil = 0;
            files.Permit(pc, issuer);
            return files.ResultQuery(pc, issuer);
        }
    }

    internal interface IInstallReservation
    {
        bool TryReserve(UpdateKey key);
        void Release(UpdateKey key);
    }

    // One isolated launcher session. The test owner and user profile are supplied by the
    // harness. Neither the profile nor the private signing key is sent to the pipe server.
    internal sealed class TrialLauncher(Registration pc, Func<int> serverPid, Func<bool> owner,
        Func<string> readVersion, Action<string> register, IInstallReservation activity = null,
        InstallSafety safety = null)
    {
        private UpdateKey reservation;
        internal Registration Pc => pc;
        internal InstallSafety Safety => safety;
        internal static UpdateKey KeyFor(Registration registration, Request request) =>
            KeyFor(registration, request.Job, request.Release.Digest);
        internal static UpdateKey KeyFor(Registration registration, Guid job, string digest) =>
            new UpdateKey(registration.Id.ToString("N"), registration.User,
                registration.Session.ToString(CultureInfo.InvariantCulture), job.ToString("N"), digest);
        internal bool Current
        {
            get
            {
                using var process = Process.GetCurrentProcess();
                return Registration.Identity == pc.User && process.SessionId == pc.Session;
            }
        }
        internal bool Allowed => owner() && Current;
        internal string Version => readVersion();
        internal bool Reserve(UpdateKey key) =>
            activity?.TryReserve(key) ?? (Interlocked.CompareExchange(ref reservation, key, null) == null);
        internal void Release(UpdateKey key)
        {
            if (activity != null) activity.Release(key);
            else Interlocked.CompareExchange(ref reservation, null, key);
        }
        internal string Send(Request request, Func<bool> beforeSend = null) =>
            Channel.Call(pc, serverPid(), request.Encode(), beforeSend).GetAwaiter().GetResult();

        internal void Register(Package package)
        {
            if (Allowed && Version == package.Previous) register(package.Version);
        }
    }

    // A worker drives the same coordinator as the WPF trial. Only the two embedded,
    // signed fixture manifests can supply a release. No command line or URL is accepted.
    internal sealed class InstallServiceClient : IGameUpdateHost
    {
        private readonly TrialLauncher launcher;
        private readonly Request transfer;
        private readonly TrialOwner testOwner;
        private readonly Action<byte[]> remember;
        private Request query;
        internal readonly GameUpdateCoordinator Jobs;
        internal readonly UpdateKey Key;
        internal UpdateStatus Status => Jobs.Status(Key) ?? throw new InvalidOperationException("Session changed");

        private InstallServiceClient(TrialLauncher launcher, Request request)
        {
            this.launcher = launcher;
            var package = request.Release;
            Key = TrialLauncher.KeyFor(launcher.Pc, request);
            var release = new UpdateRelease(package.Digest, package.Previous, package.Version,
                package.ImageSize, package.DataSize, "Link025");
            Jobs = new GameUpdateCoordinator(release, this, launcher.Safety);
        }

        internal InstallServiceClient(TrialLauncher launcher, Request files, TrialOwner testOwner,
            Action<byte[]> remember) : this(launcher, files)
        {
            if (files.LookupOnly || files.Grant != null || files.Job == Guid.Empty ||
                !launcher.Allowed || launcher.Version != files.Release.Previous ||
                Jobs.Accept(Key) == null) throw new InvalidOperationException("Update unavailable");
            transfer = files;
            this.testOwner = testOwner;
            this.remember = remember;
        }

        internal static InstallServiceClient Recover(TrialLauncher launcher, UpdateKey expected, byte[] ticket, long lastSeq)
        {
            var query = Request.Decode(ticket);
            if (!query.LookupOnly || TrialLauncher.KeyFor(launcher.Pc, query) != expected ||
                !query.Authorized(launcher.Pc) || !launcher.Allowed)
                throw new InvalidDataException("Invalid result ticket");
            var client = new InstallServiceClient(launcher, query) { query = query };
            if (!client.Jobs.RestoreForLookup(client.Key, lastSeq))
                throw new InvalidOperationException("Recovery unavailable");
            return client;
        }

        internal void Prepare(Action<UpdateStatus> onProgress = null)
        {
            if (Status.Phase != UpdatePhase.Downloading) return;
            var release = transfer.Release;
            if (transfer.Exe == null && transfer.Data == null)
            {
                try
                {
                    transfer.ReadFiles((image, data) => {
                        Jobs.Progress(Key, Status.Seq, image, data);
                        onProgress?.Invoke(Status);
                    });
                }
                catch (Exception e) when (e is IOException or InvalidDataException or UnauthorizedAccessException)
                {
                    Jobs.InvalidFiles(Key);
                    return;
                }
            }
            if (transfer.Exe?.Length != release.ImageSize || transfer.Data?.Length != release.DataSize)
            {
                Jobs.InvalidFiles(Key);
                return;
            }
            if (Status.Phase == UpdatePhase.Downloading)
            {
                Jobs.Progress(Key, Status.Seq, transfer.Exe.Length, 0);
                Jobs.Progress(Key, Status.Seq, transfer.Exe.Length, transfer.Data.Length);
            }
            PrepareDownloaded();
        }

        // Network transfers must never fall back to reading a local kit.
        internal void PrepareDownloaded()
        {
            if (Status.Phase != UpdatePhase.Verifying) return;
            bool matches = transfer.Exe != null && transfer.Data != null &&
                !transfer.Release.Expired && transfer.Release.Matches(transfer.Exe, transfer.Data);
            Jobs.Verified(Key, matches, () => {
                if (launcher.Allowed) testOwner?.Check(Key);
            });
        }

        bool IGameUpdateHost.IsCurrent(UpdateKey key) => Key == key && launcher.Current;
        bool IGameUpdateHost.TryReserve(UpdateKey key) => launcher.Reserve(Key);
        void IGameUpdateHost.Release(UpdateKey key) => launcher.Release(Key);

        PermitReply IGameUpdateHost.Authorize(UpdateKey key)
        {
            // Restoring a download does not restore the original WPF instance or issuer.
            if (!launcher.Allowed || testOwner == null) return PermitReply.Denied;
            query = testOwner.Permit(key, transfer);
            return query == null ? PermitReply.Denied : PermitReply.Granted;
        }

        StartReply IGameUpdateHost.Start(UpdateKey key)
        {
            bool Ready() => launcher.Allowed && launcher.Version == transfer.Release.Previous &&
                !transfer.Expired && Jobs.Status(key)?.Phase == UpdatePhase.Permitted &&
                launcher.Safety?.Blocked() == null;
            try
            {
                if (transfer == null || !launcher.Allowed) return StartReply.Rejected;
                // Persist only the read capability before the first byte of the start request.
                remember(query.Encode());
                if (!Ready()) return StartReply.Rejected;
            }
            catch (Exception) { return StartReply.Rejected; }
            try
            {
                string reply = launcher.Send(transfer, Ready);
                if (reply == "applied:" + transfer.Release.Version)
                {
                    launcher.Register(transfer.Release);
                    return StartReply.Started;
                }
                return reply is "start_rejected" or "grant_invalid" or "file_corrupt" or "expired" or "disabled" or
                    "wrong_user" or "wrong_session" or "target_changed" or "job_conflict"
                    ? StartReply.Rejected : StartReply.Unconfirmed;
            }
            catch (Exception e) when (Unavailable(e)) { return StartReply.Unconfirmed; }
        }

        InstallationReport IGameUpdateHost.Lookup(UpdateKey key)
        {
            if (!launcher.Allowed || query == null) return null;
            try
            {
                var result = query.ReadResult(launcher.Send(query));
                if (result == null || !launcher.Allowed) return null;
                // The probe image and its applied marker stand in for the two GameDay versions.
                return new InstallationReport(key, result.ExitCode, result.Product, result.Image, result.Applied,
                    result.DataHash == query.Release.DataHash, Registration.Identity, launcher.Version,
                    false, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            }
            catch (Exception e) when (Unavailable(e)) { return null; }
        }

        private static bool Unavailable(Exception e) => e is IOException or TimeoutException or
            OperationCanceledException or UnauthorizedAccessException or InvalidOperationException;
    }
}
