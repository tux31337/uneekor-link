#if GAME_INSTALL_TRIAL
using Link025;
using UneekorLauncher.Link;
using UneekorLauncher.Link.GameUpdates;

// The reviewed launcher DLL has one exclusive path. Use a non-product name in
// this fixture only. Never claim the reservation or dispatch a game start.
internal sealed class InstallActivity : IInstallReservation, IDisposable
{
    private readonly object gate = new();
    private int? generation;
    private UpdateKey? owner;
    private LauncherActivity? held;

    internal bool TryBeginDownload()
    {
        lock (gate)
        {
            if (held != null) return false;
            generation = LauncherActivity.Generation;
            return LauncherActivity.CheckExit(false) == null;
        }
    }

    public bool TryReserve(UpdateKey key)
    {
        lock (gate)
        {
            // A lookup may replace the client for the same unresolved installation.
            if (held != null) return owner == key;
#if LAUNCHER_DOWNLOADS
            var reservation = LauncherActivity.TryReserveGameUpdate(generation);
            if (reservation == null) return false;
#else
            var reservation = LauncherActivity.BeginStart("Link025", remote: true);
            if (reservation == null) return false;
            // BeginStart increments Generation once under the launcher's gate. Even a
            // manual action that finished during a pause invalidates the old download.
            if (generation is int before && LauncherActivity.Generation != unchecked(before + 1))
            {
                reservation.Dispose();
                return false;
            }
#endif
            owner = key;
            held = reservation;
            return true;
        }
    }

    public void Release(UpdateKey key)
    {
        lock (gate)
            if (owner == key) Clear();
    }

    public void Dispose()
    {
        lock (gate) Clear();
    }

    private void Clear()
    {
        held?.Dispose();
        held = null;
        owner = null;
        generation = null;
    }
}
#endif
