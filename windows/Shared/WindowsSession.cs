using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;

namespace UneekorLauncher.Link;

internal static class WindowsSession
{
    // The Agent and the signed-out launcher must protect the same simulator processes.
    private static readonly string[] Games = {
        "G3_Main", "G3_Main-Win64-Shipping", "Gameday_G", "Gameday_G-Win64-Shipping", "GameDay",
        "Uneekor_Range", "VIEW", "REFINE", "REFINE_Run", "REFINE+", "REFINE+_Run",
        "QED_Ignite", "QED_Ignite_SO", "GSPro", "E6Connect", "AIMY", "G-Vision",
        "AIMY-Win64-Shipping", "AIMY-Win64-Development", "SubVIEW", "REFINE_LCB", "REFINE_LCD", "REFINE+_LCB", "REFINE+_LCD", "MinigameWedgeChallenge"
    };

    internal static bool Running(string name)
    {
        using var current = Process.GetCurrentProcess();
        var processes = Process.GetProcessesByName(name);
        try { return processes.Any(p => p.SessionId == current.SessionId && !p.HasExited); }
        finally { foreach (var p in processes) p.Dispose(); }
    }

    internal static bool? SimulatorRunning()
    {
        try { return Games.Any(Running); }
        catch (Exception) { return null; }
    }

    // WTSINFOEXW level 1 prefix on x64. The union is aligned to 8 bytes (LARGE_INTEGER).
    [StructLayout(LayoutKind.Explicit)]
    private struct SessionInfo
    {
        [FieldOffset(0)] public uint Level;
        [FieldOffset(12)] public int State;
        [FieldOffset(16)] public int Flags;
    }

    [DllImport("wtsapi32.dll")]
    private static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass,
        out IntPtr buffer, out int bytes);

    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(IntPtr buffer);

    internal static bool? Locked()
    {
        const int currentSession = -1, sessionInfoEx = 25, active = 0;
        if (!WTSQuerySessionInformationW(IntPtr.Zero, currentSession, sessionInfoEx, out var buffer, out var bytes))
            return null;
        try
        {
            if (buffer == IntPtr.Zero || bytes < Marshal.SizeOf<SessionInfo>()) return null;
            var info = Marshal.PtrToStructure<SessionInfo>(buffer);
            if (info.Level != 1) return null;
            if (info.Flags == 0) return true;
            return info.State == active && info.Flags == 1 ? false : null;
        }
        finally { WTSFreeMemory(buffer); }
    }
}
