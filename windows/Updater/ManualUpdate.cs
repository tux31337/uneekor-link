using System.IO;
using System.Net.Http;
using System.Text.Json;
using UneekorLauncher.Link;

namespace Uneekor.Link.Updates;

internal sealed record UpdateOffer(Guid Device, long Revision, Release Target, string? Notes, bool Required)
{
    internal bool Matches(Policy policy) =>
        policy.Revision == Revision && policy.Target == Target && policy.Required == Required;
}

internal sealed record UpdateView(string State, string? Running = null, string? Target = null,
    string? Notes = null, DateTimeOffset? Checked = null, bool Required = false, UpdateOffer? Offer = null);

internal sealed class ManualUpdate(string folder, EventWaitHandle retry)
{
    private UpdateView Inspect(AgentPipe pipe, Host host, Feed feed)
    {
        var policy = feed.Preview();
        var digest = AgentBuild.Hash(pipe.Agent);
        var installed = policy.Builds.SingleOrDefault(b => b.Sha256 == digest);
        var target = policy.Target;
        var running = host.IsRunning() ? installed?.Id : null;
        var view = new UpdateView("current", running, target?.Id, policy.Package?.Notes, DateTimeOffset.Now, policy.Required);
        if (installed == null || feed.Blocked(installed.Id)) return view with { State = "manual" };
        // Only the watcher can resume an interrupted swap. A click must not approve its old candidate.
        var update = Path.Combine(folder, "update");
        if (Directory.Exists(update))
        {
            var attempt = JsonSerializer.Deserialize<AgentUpdate.Attempt>(File.ReadAllBytes(Path.Combine(update, "attempt.json")));
            if (attempt?.Phase is not (UpdatePhase.Committed or UpdatePhase.Reverted))
                return view with { State = "waiting" };
        }
        if (running == null || !policy.Online) return view with { State = "waiting" };
        if (target == null) return view with { State = policy.Revision == 0 ? "unassigned" : "stopped" };
        if (running == target.Id) return view;
#if MANAGED_SETUP
        if (!ManagedSetup.Accepts(target.Id)) return view with { State = "blocked" };
#endif
        if (feed.Blocked(target.Id)) return view with { State = "blocked" };
        return view with {
            State = "available",
            Offer = new UpdateOffer(feed.Device, policy.Revision, target, policy.Package?.Notes, policy.Required)
        };
    }

    internal UpdateView Run(UpdateOffer? selected)
    {
        var retryPolicy = false;
        try
        {
            using var lease = File.Open(Path.Combine(folder, "updater.lock"),
                FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            if (File.Exists(Path.Combine(folder, PcCredential.Pending))) return new("unregistered");
            var pipe = Program.LoadPipe(folder);
            var profile = File.ReadAllBytes(AgentPipe.Config);
            var config = JsonSerializer.Deserialize<Profile>(profile) ?? throw new InvalidDataException();
            using var feed = new Feed(folder, config, Program.LoadSettings(folder));
            var host = new Host(folder, pipe, feed);
            var view = Inspect(pipe, host, feed);
            if (selected == null) return view;
            // A stale click must not acknowledge a different deployment or wake the automatic installer.
            if (selected != view.Offer) return view with { State = "changed", Offer = null };
            retryPolicy = true;
            var result = Program.CheckPolicy(folder, pipe, profile, feed, host, selected);
            retryPolicy = !PolicyCheck.Completed(result);
            return view with { State = result, Running = host.IsRunning() ? feed.Running : null, Offer = null };
        }
        catch (IOException e) when ((e.HResult & 0xffff) == 32) { return new("in_use"); }
        catch (NotSupportedException) { return new("unsupported"); }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException) { return new("offline"); }
        catch (Exception) { return new("invalid"); }
        finally { if (retryPolicy) retry.Set(); }
    }
}
