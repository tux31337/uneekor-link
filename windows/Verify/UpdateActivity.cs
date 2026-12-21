using System.IO;
using System.Text.Json;

// The loopback parent simulates the session and bay in this profile only. Unknown values,
// missing fields and a stale "free" reading must never authorize an Agent restart.
internal sealed record UpdateActivity(long ObservedAt, string? Session, string? Launcher, string? Game,
    string? LiveRange, string? Bay, string? Registration, string? Command)
{
    internal static string? BlockedBy(string profile, long now)
    {
        UpdateActivity? sample;
        try
        {
            sample = JsonSerializer.Deserialize<UpdateActivity>(File.ReadAllBytes(Path.Combine(profile, "activity.json")));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException)
        {
            return "Unknown";
        }

        if (sample == null || sample.ObservedAt > now || sample.ObservedAt <= now - 60_000) return "Unknown";
        if (sample.Session != "Active") return nameof(Session);
        if (sample.Launcher != "Stopped") return nameof(Launcher);
        if (sample.Game != "Stopped") return nameof(Game);
        if (sample.LiveRange != "Disconnected") return nameof(LiveRange);
        if (sample.Bay != "Free") return nameof(Bay);
        if (sample.Registration != "Idle") return nameof(Registration);
        if (sample.Command != "Idle") return nameof(Command);
        return null;
    }
}
