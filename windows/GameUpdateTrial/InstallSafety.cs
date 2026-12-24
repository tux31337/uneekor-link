#nullable enable
using System;

namespace UneekorLauncher.Link.GameUpdates;

// A fresh observation is required at every boundary. Never cache "idle" across
// an Owner round trip, a disk write or a change of Windows session.
internal sealed class InstallSafety(Func<bool?> locked, Func<bool?> occupied)
{
    internal string? Blocked()
    {
        try
        {
            return locked() switch
            {
                true => "session_locked",
                false => occupied() switch
                {
                    true => "simulator_busy",
                    false => null,
                    null => "occupancy_unknown"
                },
                null => "occupancy_unknown"
            };
        }
        catch (Exception) { return "occupancy_unknown"; }
    }
}
