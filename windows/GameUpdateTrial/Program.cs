using System;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Threading.Tasks;
using GameUpdateTrial;
using UneekorLauncher.Link.GameUpdates;
using static UneekorLauncher.Link.GameUpdates.UpdatePhase;

#if WINDOWS
#if DEBUG
if (args is ["--payload", var run])
{
    await DownloadChecks.Payload(run);
    return;
}
#endif

if (args is ["--review"])
{
    DownloadChecks.Review();
    return;
}

if (args is ["--installation"])
{
    DownloadChecks.Installation();
    return;
}

if (args is ["--recovery"])
{
    await DownloadChecks.Recovery();
    return;
}
#endif

if (args is ["--download"])
{
    await DownloadChecks.Run();
    return;
}

if (args is ["--trace"])
{
    var json = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
    foreach (var scenario in Enum.GetValues<Scenario>())
    {
        var pc = new Trial(scenario);
        for (int ms = 0; ms <= 16000; ms += 50)
        {
            var state = pc.At(ms);
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                scenario = scenario.ToString().ToLowerInvariant(), ms, state.JobId, state.ReleaseId,
                stage = state.Phase.ToString().ToLowerInvariant(), state.Received, state.Total,
                state.Reason, state.Version, pc.Service.Starts
            }, json));
            if (state.Phase == Interrupted) pc.Resume();
            if (state.Phase == Unknown)
            {
                pc.Service.HideResult = false;
                pc.Jobs.Lookup(pc.Key);
            }
        }
    }
    return;
}

int passed = 0;
void Test(string name, Action test)
{
    test();
    Console.WriteLine($"ok {++passed} - {name}");
}

static void Expect(bool condition, [CallerArgumentExpression(nameof(condition))] string? expression = null)
{
    if (!condition) throw new InvalidOperationException($"Expected {expression}");
}

Test("normal: permission, start, observation and completion are separate", () =>
{
    var pc = new Trial();
    var key = pc.Key;
    Expect(pc.Status is { Phase: Downloading, Received: 0, Total: 76, Seq: 1 });
    Expect(pc.At(1350) is { Received: 12, Percent: 15 });
    pc.Jobs.Verified(key, true);
    pc.Jobs.Start(key);
    Expect(pc.Server.Grants == 0 && pc.Service.Requests == 0);
    Expect(pc.At(8550) is { Phase: Verifying, Received: 76, Seq: 20 } && pc.Package.Matches());
    Expect(pc.At(10750) is { Phase: Permitted, Seq: 21, CanCancel: false });
    Expect(pc.Server.Grants == 1 && pc.Service.Starts == 0 && pc.Reservation == key);
    pc.Jobs.Cancel(key);
    Expect(pc.At(11550) is { Phase: Installing, Seq: 22 } && pc.Service.Starts == 1);
    Expect(pc.At(13950) is { Phase: Checking, Seq: 23, Version: null });
    var done = pc.At(15350);
    Expect(done is { Phase: Completed, Seq: 24, Version: "1.1.0", ObservedAtMs: 11550 });
    Expect(pc.Reservation == null && pc.Jobs.Accept(pc.Server.Issue(), key) == null);
    Expect(pc.At(120000) == done && pc.Jobs.Accept(key) == done && pc.Service.Starts == 1);
});

Test("paused for 120s, resume ignores stale callbacks and preserves both files", () =>
{
    var pc = new Trial();
    var before = pc.At(6750);
    pc.Jobs.Pause(pc.Key, before.Seq - 1);
    var paused = pc.Status;
    Expect(paused is { Phase: Paused, Received: 60 } && paused.Seq == before.Seq + 1);
    Expect(pc.At(126750) == paused && pc.Jobs.Accept(pc.Key) == paused);
    Expect(pc.Package.InstallerBytes == 36 && pc.Package.DataBytes == 24);
    pc.Resume();
    pc.Jobs.Pause(pc.Key, before.Seq);
    pc.Jobs.Progress(pc.Key, before.Seq, 36, 40);
    Expect(pc.Status is { Phase: Downloading, Received: 60 } && pc.Status.Seq == paused.Seq + 1);
    Expect(pc.At(127200).Received == 64);
    Expect(pc.At(145000).Phase == Completed && pc.Package.Matches());
});

Test("interrupted: 40 to 44 bytes on the same job and partial package", () =>
{
    var pc = new Trial(Scenario.Interrupted);
    var key = pc.Key;
    var partial = pc.Package;
    Expect(pc.At(30000) is { Phase: Interrupted, Received: 40 } && partial.DataBytes == 4);
    pc.Resume();
    Expect(pc.At(30450).Received == 44 && partial.InstallerBytes == 36 && partial.DataBytes == 8);
    Expect(pc.At(60000).Phase == Completed && pc.Key == key && pc.Package == partial);
    Expect(pc.Service.Starts == 1 && partial.Matches());
});

foreach (var phase in new[] { Downloading, Paused, Interrupted, Verifying })
{
    Test($"cancel during {phase} wins before the permit, late events cannot affect retry", () =>
    {
        var pc = new Trial(phase == Interrupted ? Scenario.Interrupted : Scenario.Normal);
        var old = pc.Key;
        pc.At(phase == Verifying ? 10749 : 5000);
        if (phase == Paused) pc.Jobs.Pause(old, pc.Status.Seq);
        Expect(pc.Status.Phase == phase);
        pc.Jobs.Cancel(old);
        pc.Jobs.Verified(old, true);
        var stopped = pc.At(60000);
        Expect(stopped is { Phase: Stopped, Reason: "canceled", CanRetry: true });
        Expect(pc.Service.Starts == 0 && pc.Server.Grants == 0 && pc.Reservation == null);
        pc.Retry();
        pc.Jobs.Cancel(old);
        Expect(pc.Key != old && pc.Status is { Phase: Downloading, Received: 0 });
        Expect(pc.Jobs.Accept(old) == stopped && pc.Jobs.Accept(pc.Server.Issue(), old) == null);
    });
}

foreach (var scenario in new[] { Scenario.Corrupt, Scenario.Failed })
{
    Test($"{scenario}: intact original, explicit retry only, no duplicate start", () =>
    {
        var pc = new Trial(scenario);
        var old = pc.Key;
        var failed = pc.At(20000);
        int starts = scenario == Scenario.Corrupt ? 0 : 1;
        Expect(failed.CanRetry && failed.Version == null && pc.Service.Installed == "1.0.0");
        Expect(starts == 0 ? failed is { Phase: Stopped, Reason: "file_corrupt" }
            : failed is { Phase: Failed, Reason: "installer_failed" });
        Expect(pc.Server.Grants == starts && pc.Service.Starts == starts && pc.Reservation == null);
        Expect(pc.Jobs.Accept(old) == failed && pc.Jobs.Accept(pc.Server.Issue()) == null);
        pc.Retry();
        var retry = pc.Status;
        Expect(pc.Key != old && retry.Received == 0 && pc.Jobs.Accept(pc.Key, old) == retry);
        Expect(pc.At(41000).Phase == Completed && pc.Service.Starts == starts + 1);
        Expect(pc.Jobs.Accept(old) == failed && pc.Jobs.Accept(pc.Server.Issue(), old) == null);
    });
}

foreach (bool lostStart in new[] { false, true })
{
    Test(lostStart ? "start reply lost after journal entry" : "delayed: result lookup after reconnect", () =>
    {
        var pc = new Trial(Scenario.Delayed);
        pc.Service.LoseStartReply = lostStart;
        var key = pc.Key;
        var unknown = pc.At(30000);
        Expect(unknown is { Phase: Unknown, Version: null, CanRetry: false, CanCancel: false });
        Expect(pc.Reservation == key && pc.Jobs.Accept(key) == unknown);
        Expect(pc.Jobs.Accept(pc.Server.Issue()) == null);
        pc.Retry();
        pc.Resume();
        pc.Jobs.Cancel(key);
        pc.Jobs.Start(key);
        pc.Jobs.Lookup(key);
        Expect(pc.Status == unknown && pc.Reservation == key && pc.Service.Requests == 1);
        pc.Service.HideResult = false;
        pc.Jobs.Lookup(key);
        var done = pc.Status;
        Expect(done is { Phase: Completed, Version: "1.1.0" } && done.JobId == key.JobId);
        int reads = pc.Service.Lookups;
        pc.Jobs.Lookup(key);
        Expect(pc.Status == done && pc.Service.Lookups == reads && pc.Reservation == null);
        Expect(pc.Service.Requests == 1 && pc.Service.Starts == 1);
    });
}

Test("concurrent replays share one job, permit, service request and result", () =>
{
    var pc = new Trial();
    var verified = pc.At(8550);
    Parallel.For(0, 16, _ => Expect(pc.Jobs.Accept(pc.Key) == verified));
    Parallel.For(0, 16, _ => pc.Jobs.Verified(pc.Key, true));
    Parallel.For(0, 16, _ => pc.Jobs.Start(pc.Key));
    pc.Jobs.Check(pc.Key);
    Parallel.For(0, 16, _ => pc.Jobs.Lookup(pc.Key));
    Expect(pc.Status.Phase == Completed && pc.Server.Grants == 1);
    Expect(pc.Service.Requests == 1 && pc.Service.Starts == 1 && pc.Service.Lookups == 1);
});

Test("concurrent cancellation and permission produce exactly one decision", () =>
{
    var pc = new Trial();
    pc.At(8550);
    Parallel.Invoke(() => pc.Jobs.Cancel(pc.Key), () => pc.Jobs.Verified(pc.Key, true));
    var decision = pc.Status;
    pc.At(20000);
    if (decision.Phase == Stopped)
        Expect(pc.Server.Grants == 0 && pc.Service.Starts == 0 && pc.Status == decision);
    else
        Expect(decision.Phase == Permitted && pc.Server.Grants == 1 && pc.Service.Starts == 1 && pc.Status.Phase == Completed);
});

Test("service journal independently suppresses a replay after a lost reply", () =>
{
    var pc = new Trial();
    pc.Service.LoseStartReply = true;
    Expect(pc.At(11550).Phase == Unknown);
    Expect(pc.Start(pc.Key) == StartReply.Unconfirmed);
    Expect(pc.Service.Requests == 2 && pc.Service.Starts == 1);
    pc.Jobs.Lookup(pc.Key);
    Expect(pc.Status.Phase == Completed);
});

Test("wrong job, release, registration, user and session cannot control the active job", () =>
{
    var pc = new Trial();
    var key = pc.Key;
    var original = pc.Status;
    foreach (var other in new[] { pc.Server.Issue(), key with { ReleaseId = "other" },
        key with { Registration = "other" }, key with { User = "other" }, key with { Session = "other" } })
    {
        Expect(pc.Jobs.Accept(other) == null && pc.Jobs.Status(other) == null);
        pc.Jobs.Cancel(other);
        Expect(pc.Status == original);
    }
});

Test("64-bit totals, wrong file order, stale and out-of-range offsets", () =>
{
    var pc = new Trial();
    const long size = 7_681_818_592;
    var jobs = new GameUpdateCoordinator(TrialPackage.Release with { DataSize = size }, pc);
    var key = pc.Key;
    var first = jobs.Accept(key)!;
    Expect(first.Total == 36 + size);
    jobs.Progress(key, first.Seq, 35, 1);
    jobs.Progress(key, first.Seq, -1, 0);
    jobs.Progress(key, first.Seq, 37, 0);
    jobs.Progress(key, first.Seq, 36, size + 1);
    Expect(jobs.Status(key) == first);
    jobs.Progress(key, first.Seq, 36, 1L << 32);
    var progress = jobs.Status(key)!;
    Expect(progress.Received == 4_294_967_332 && progress.Percent == 55);
    jobs.Progress(key, progress.Seq, 36, 12);
    Expect(jobs.Status(key) == progress);
    jobs.Progress(key, progress.Seq, 36, size);
    Expect(jobs.Status(key) is { Phase: Verifying, Percent: 100 });
});

Test("no reservation or no permission prevents start", () =>
{
    var busy = new Trial { Busy = true };
    busy.At(8550);
    busy.Jobs.Verified(busy.Key, true, () => throw new Exception("Owner contacted without a reservation"));
    Expect(busy.At(20000).Reason == "reserved" && busy.Server.Grants == 0 && busy.Service.Starts == 0);
    var denied = new Trial();
    denied.Server.Reply = PermitReply.Denied;
    Expect(denied.At(20000).Reason == "permit_denied" && denied.Reservation == null && denied.Service.Starts == 0);
});

Test("session end during the permission check releases the reservation and ignores approval", () =>
{
    var pc = new Trial();
    pc.At(8550);
    pc.Jobs.Verified(pc.Key, true, () => {
        Expect(pc.Reservation == pc.Key && pc.Server.Grants == 0);
        pc.Jobs.EndSession(pc.Key);
        Expect(pc.Reservation == null);
    });
    Expect(pc.At(20000) is { Phase: Stopped, Reason: "session_ended" });
    Expect(pc.Server.Grants == 0 && pc.Service.Requests == 0);
});

Test("failed permission check releases the reservation before retry", () =>
{
    var pc = new Trial();
    pc.At(8550);
    pc.Jobs.Verified(pc.Key, true, () => throw new TimeoutException());
    Expect(pc.Reservation == null && pc.Status.Reason == "permit_denied" && pc.Server.Grants == 0);
    pc.Retry();
    Expect(pc.At(30000).Phase == Completed && pc.Service.Starts == 1);
});

Test("missing permission reply keeps the reservation without execution", () =>
{
    var pc = new Trial();
    pc.Server.Reply = PermitReply.Unconfirmed;
    Expect(pc.At(20000).Phase == Unknown && pc.Server.Grants == 1);
    pc.Jobs.Lookup(pc.Key);
    pc.Jobs.Start(pc.Key);
    Expect(pc.Status.Phase == Unknown && pc.Reservation == pc.Key && pc.Service.Requests == 0);
});

Test("both files are checked and the service rechecks before start", () =>
{
    var pc = new Trial();
    pc.At(8550);
    pc.Package.InstallerCopy[0] ^= 1;
    Expect(pc.At(20000).Reason == "file_corrupt" && pc.Server.Grants == 0);
    var late = new Trial();
    late.At(10750);
    late.Package.DataCopy[1] ^= 1;
    Expect(late.At(20000).Reason == "start_rejected" && late.Service.Starts == 0 && late.Reservation == null);
});

Test("session end before permission stops, after start allows result recovery only", () =>
{
    var early = new Trial();
    early.At(8550);
    early.Jobs.EndSession(early.Key);
    Expect(early.At(20000).Reason == "session_ended" && early.Server.Grants == 0);
    Expect(early.Jobs.Accept(early.Server.Issue(), early.Key) == null);
    var late = new Trial();
    late.At(11550);
    late.Jobs.EndSession(late.Key);
    Expect(late.At(20000).Phase == Unknown && late.Reservation == late.Key);
    late.Jobs.Lookup(late.Key);
    Expect(late.Status.Phase == Completed && late.Service.Starts == 1);
});

void CheckReport(string name, Func<InstallationReport, InstallationReport> change, UpdatePhase expected)
{
    Test(name, () =>
    {
        var pc = new Trial();
        pc.Service.Observe = change;
        var result = pc.At(20000);
        Expect(result.Phase == expected && result.Version == null && !result.CanRetry);
        Expect(pc.Reservation == pc.Key && pc.Jobs.Accept(pc.Server.Issue(), pc.Key) == null);
        Expect(pc.Service.Starts == 1);
    });
}

CheckReport("wrong job report", r => r with { Key = r.Key with { JobId = "other" } }, Unknown);
CheckReport("missing exit code", r => r with { ExitCode = null }, Unknown);
CheckReport("reboot pending", r => r with { ExitCode = 3010 }, RebootRequired);
CheckReport("failed without previous version evidence", r => r with { ExitCode = 1 }, RepairRequired);
CheckReport("wrong product", r => r with { Product = "other" }, RepairRequired);
CheckReport("old main file", r => r with { Main = "1.0.0" }, RepairRequired);
CheckReport("old shipping file", r => r with { Shipping = "1.0.0" }, RepairRequired);
CheckReport("missing content", r => r with { ContentMatches = false }, RepairRequired);
CheckReport("another user's launcher", r => r with { LauncherUser = "other" }, RepairRequired);
CheckReport("stale launcher version", r => r with { LauncherVersion = "1.0.0" }, RepairRequired);

Console.WriteLine($"GameUpdateTrial: {passed} passed");
