using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using UneekorLauncher.Link.GameUpdates;

namespace GameUpdateTrial;

internal enum Scenario { Normal, Interrupted, Corrupt, Failed, Delayed }

// Same payloads and independent expected digests as scripts/game-install/package.mjs.
internal sealed class TrialPackage
{
    private static readonly byte[] Installer = Encoding.ASCII.GetBytes("Mock update 1.1.0 GameDay_Update.exe");
    private static readonly byte[] Data = Encoding.ASCII.GetBytes("Mock update 1.1.0 GameDay_Update.nsisbin");
    internal static readonly UpdateRelease Release = new("mock-1.1.0", "1.0.0", "1.1.0", 36, 40);
    internal readonly byte[] InstallerCopy = new byte[Installer.Length];
    internal readonly byte[] DataCopy = new byte[Data.Length];
    internal int InstallerBytes { get; private set; }
    internal int DataBytes { get; private set; }

    internal void Receive()
    {
        if (InstallerBytes < Installer.Length)
        {
            Array.Copy(Installer, InstallerBytes, InstallerCopy, InstallerBytes, 4);
            InstallerBytes += 4;
        }
        else
        {
            Array.Copy(Data, DataBytes, DataCopy, DataBytes, 4);
            DataBytes += 4;
        }
    }

    internal bool Matches() =>
        InstallerBytes == Release.InstallerSize && DataBytes == Release.DataSize &&
        Convert.ToHexString(SHA256.HashData(InstallerCopy)) == "C43DA69D09927C54C1EDD6A64103E658DEEB8BAC1CE9D10C5924A5D9E61D2155" &&
        Convert.ToHexString(SHA256.HashData(DataCopy)) == "9A564AD17CCE8A38748C9CB243237819CFE2ED9D192090D9F9AA4551BED4EB30";
}

internal sealed class TrialServer(string registration, string user, string session)
{
    private readonly Dictionary<UpdateKey, long> permits = new();
    internal int Grants => permits.Count;
    internal PermitReply Reply = PermitReply.Granted;

    internal UpdateKey Issue() => new(registration, user, session, Guid.NewGuid().ToString(), TrialPackage.Release.Id);
    internal bool Matches(UpdateKey key) =>
        key.Registration == registration && key.User == user && key.Session == session;

    internal PermitReply Authorize(UpdateKey key, long now)
    {
        if (Reply != PermitReply.Denied) permits.TryAdd(key, now + 15_000);
        return Reply;
    }

    internal bool Valid(UpdateKey key, long now) => permits.TryGetValue(key, out long expires) && now < expires;
}

internal sealed class TrialService
{
    private readonly Dictionary<UpdateKey, InstallationReport?> journal = new();
    internal int Requests { get; private set; }
    internal int Starts { get; private set; }
    internal int StartsFor(UpdateKey key) => journal.GetValueOrDefault(key) == null ? 0 : 1;
    internal int Lookups { get; private set; }
    internal bool LoseStartReply { get; set; }
    internal bool HideResult;
    internal Func<InstallationReport, InstallationReport> Observe = report => report;
    internal string Installed { get; private set; } = TrialPackage.Release.From;

    internal StartReply Start(UpdateKey key, long now, bool allowed, bool fail)
    {
        Requests++;
        // Commit the start marker even if the reply will be lost. Count actual calls independently.
        if (!journal.TryAdd(key, null)) return StartReply.Unconfirmed;
        if (!allowed) return StartReply.Rejected;
        Starts++;
        if (!fail) Installed = TrialPackage.Release.Target;
        journal[key] = Observe(new(key, fail ? 1 : 0, "GameDay", Installed, Installed, true,
            key.User, Installed, fail, now));
        return LoseStartReply ? StartReply.Unconfirmed : StartReply.Started;
    }

    internal InstallationReport? Lookup(UpdateKey key)
    {
        Lookups++;
        return HideResult ? null : journal.GetValueOrDefault(key);
    }
}

// A single PC owns the clock. Reading a snapshot or reconnecting never advances the download.
internal sealed class Trial : IGameUpdateHost
{
    internal readonly TrialServer Server;
    internal readonly TrialService Service = new();
    internal readonly GameUpdateCoordinator Jobs;
    internal UpdateKey Key { get; private set; }
    internal TrialPackage Package { get; private set; } = new();
    internal UpdateStatus Status => Jobs.Status(Key) ?? throw new InvalidOperationException("Missing job");
    internal UpdateKey? Reservation { get; private set; }
    internal bool Busy { get; set; }
    internal long Now { get; private set; }
    private Scenario scenario;
    private long next = 450;

    internal Trial(Scenario scenario = Scenario.Normal, string registration = "reg-1",
        string user = "user-1", string session = "session-1")
    {
        Server = new(registration, user, session);
        this.scenario = scenario;
        Service.HideResult = scenario == Scenario.Delayed;
        Jobs = new(TrialPackage.Release, this);
        Key = Server.Issue();
        Jobs.Accept(Key);
    }

    public bool IsCurrent(UpdateKey key) => Server.Matches(key);

    public bool TryReserve(UpdateKey key)
    {
        if (Busy || Reservation != null) return false;
        Reservation = key;
        return true;
    }

    public void Release(UpdateKey key)
    {
        if (Reservation == key) Reservation = null;
    }

    public PermitReply Authorize(UpdateKey key) => Server.Authorize(key, Now);

    public StartReply Start(UpdateKey key) => Service.Start(key, Now,
        Reservation == key && !Busy && Server.Valid(key, Now) && Package.Matches(), scenario == Scenario.Failed);

    public InstallationReport? Lookup(UpdateKey key) => Service.Lookup(key);

    internal void Resume()
    {
        var before = Status;
        Jobs.Resume(Key, before.Seq);
        if (Status != before) next = Now + 450;
    }

    internal void Retry(Scenario nextScenario = Scenario.Normal)
    {
        var fresh = Server.Issue();
        if (Jobs.Accept(fresh, Key) == null) return;
        Key = fresh;
        scenario = nextScenario;
        Service.HideResult = scenario == Scenario.Delayed;
        Package = new();
        next = Now + 450;
    }

    internal UpdateStatus At(long ms)
    {
        if (ms < Now) throw new ArgumentOutOfRangeException(nameof(ms));
        while (next <= ms)
        {
            var state = Status;
            Now = Math.Max(Now, next);
            switch (state.Phase)
            {
                case UpdatePhase.Downloading:
                    Package.Receive();
                    Jobs.Progress(Key, state.Seq, Package.InstallerBytes, Package.DataBytes);
                    if (scenario == Scenario.Interrupted && Status.Received == 40)
                        Jobs.Interrupt(Key, Status.Seq);
                    if (scenario == Scenario.Corrupt && Status.Phase == UpdatePhase.Verifying)
                        Package.DataCopy[0] ^= 1;
                    next += Status.Phase == UpdatePhase.Verifying ? 2200 : 450;
                    break;
                case UpdatePhase.Verifying:
                    Jobs.Verified(Key, Package.Matches());
                    next += 800;
                    break;
                case UpdatePhase.Permitted:
                    Jobs.Start(Key);
                    next += 2400;
                    break;
                case UpdatePhase.Installing:
                    Jobs.Check(Key);
                    next += 1400;
                    break;
                case UpdatePhase.Checking:
                    Jobs.Lookup(Key);
                    break;
                default:
                    Now = ms;
                    return state;
            }
        }
        Now = ms;
        return Status;
    }
}
